import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { Prisma, RiskAssessmentStatus, RiskItemStatus, RiskReviewDecision } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { PrismaService } from '../../database/prisma.service'
import { lockControlCatalogue } from '../compliance/control-catalogue'
import {
  CreateRiskAssessmentDto,
  CreateRiskControlDto,
  CreateRiskItemDto,
  CreateRiskTreatmentDto,
  ListRiskAssessmentsQuery,
  ListRisksQuery,
  ReviewRiskDto,
  UpdateRiskAssessmentDto,
  UpdateRiskControlDto,
  UpdateRiskItemDto,
  UpdateRiskTreatmentDto,
} from './risks.dto'
import {
  assessmentDeleteReason,
  assessmentLockReason,
  assessmentPermissions,
  controlPermissions,
  isPristineTreatment,
  riskDeleteReason,
  riskLockReason,
  riskPermissions,
  treatmentPermissions,
} from './risks.permissions'
import { assessmentStatusAfterDecision, calculateRiskScore } from './risks.rules'
import { acceptanceRuleFor, riskCriteria } from './risk-criteria'

type Actor = { id: string; role: string; departmentId: string | null }

const riskInclude = {
  assessment: { select: { id: true, assessmentNo: true, title: true, status: true } },
  owner: { select: { id: true, employeeCode: true, fullName: true, email: true } },
  department: { select: { id: true, code: true, name: true } },
  assets: { include: { asset: { select: { id: true, assetTag: true, name: true, serialNumber: true } } } },
  incidents: { include: { incident: { select: { id: true, incidentNo: true, title: true, status: true } } } },
  controls: { orderBy: { createdAt: 'asc' as const } },
  treatments: {
    include: { assignee: { select: { id: true, fullName: true, email: true } } },
    orderBy: { dueDate: 'asc' as const },
  },
  reviews: { include: { reviewer: { select: { id: true, fullName: true } } }, orderBy: { createdAt: 'desc' as const } },
} as const

@Injectable()
export class RisksService {
  constructor(private readonly db: PrismaService) {}

  private assertOperator(actor: Actor) {
    if (!['ADMIN', 'IT'].includes(actor.role))
      throw new ForbiddenException('Chỉ Admin hoặc IT được quản lý đánh giá rủi ro CNTT')
  }

  private reference(prefix: 'DGRR' | 'RR') {
    return `${prefix}-${new Date().getFullYear()}-${randomUUID().slice(0, 8).toUpperCase()}`
  }

  private clean(value?: string | null) {
    const text = value?.trim()
    return text || null
  }
  private date(value: string): Date
  private date(value?: string | null): Date | null
  private date(value?: string | null) {
    if (value === undefined || value === null) return null
    const parsed = new Date(value)
    if (!Number.isFinite(parsed.getTime())) throw new BadRequestException('Ngày không hợp lệ')
    return parsed
  }

  private definedPatch<T extends object>(patch: T): T {
    // Transformed DTOs own omitted fields with undefined values; explicit null remains a clear request.
    return Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined)) as T
  }

  private async assertUser(id: string, label: string, tx: Prisma.TransactionClient = this.db) {
    const user = await tx.user.findFirst({
      where: { id, status: 'ACTIVE', role: { in: ['ADMIN', 'IT'] } },
      select: { id: true },
    })
    if (!user) throw new BadRequestException(`${label} phải là tài khoản Admin/IT đang hoạt động`)
  }

  private assertAdmin(actor: Actor) {
    if (actor.role !== 'ADMIN') throw new ForbiddenException('Chỉ Admin được xóa hồ sơ')
  }

  private assertMutable(
    risk: Pick<Prisma.RiskItemGetPayload<{ include: typeof riskInclude }>, 'status' | 'assessment'>,
  ) {
    const reason = riskLockReason(risk)
    if (reason) throw new BadRequestException(reason)
  }

  private async lockAssessment(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM risk_assessments WHERE id = ${id}::uuid FOR UPDATE`
    const assessment = await tx.riskAssessment.findUnique({
      where: { id },
      include: { _count: { select: { risks: true, reviews: true } } },
    })
    if (!assessment) throw new NotFoundException('Không tìm thấy đợt đánh giá rủi ro')
    return assessment
  }

  private async lockRisk(tx: Prisma.TransactionClient, id: string) {
    // The first read only locates the parent. Every state check follows both locks and a fresh read.
    const reference = await tx.riskItem.findUnique({ where: { id }, select: { assessmentId: true } })
    if (!reference) throw new NotFoundException('Không tìm thấy hồ sơ rủi ro')
    await this.lockAssessment(tx, reference.assessmentId)
    await tx.$queryRaw`SELECT id FROM risk_items WHERE id = ${id}::uuid FOR UPDATE`
    const risk = await tx.riskItem.findUnique({ where: { id }, include: riskInclude })
    if (!risk || risk.assessmentId !== reference.assessmentId)
      throw new NotFoundException('Không tìm thấy hồ sơ rủi ro')
    return risk
  }

  private async lockControl(tx: Prisma.TransactionClient, id: string) {
    const reference = await tx.riskControl.findUnique({ where: { id }, select: { riskId: true } })
    if (!reference) throw new NotFoundException('Không tìm thấy biện pháp kiểm soát rủi ro')
    const risk = await this.lockRisk(tx, reference.riskId)
    await tx.$queryRaw`SELECT id FROM risk_controls WHERE id = ${id}::uuid FOR UPDATE`
    const control = await tx.riskControl.findUnique({ where: { id } })
    if (!control || control.riskId !== risk.id) throw new NotFoundException('Không tìm thấy biện pháp kiểm soát rủi ro')
    return { risk, control }
  }

  private async lockTreatment(tx: Prisma.TransactionClient, id: string) {
    const reference = await tx.riskTreatmentAction.findUnique({ where: { id }, select: { riskId: true } })
    if (!reference) throw new NotFoundException('Không tìm thấy hành động xử lý rủi ro')
    const risk = await this.lockRisk(tx, reference.riskId)
    await tx.$queryRaw`SELECT id FROM risk_treatment_actions WHERE id = ${id}::uuid FOR UPDATE`
    const treatment = await tx.riskTreatmentAction.findUnique({ where: { id } })
    if (!treatment || treatment.riskId !== risk.id) throw new NotFoundException('Không tìm thấy hành động xử lý rủi ro')
    return { risk, treatment }
  }

  private presentRisk<T extends Prisma.RiskItemGetPayload<{ include: typeof riskInclude }>>(risk: T, actor: Actor) {
    return {
      ...risk,
      permissions: riskPermissions(risk, actor),
      controls: risk.controls.map(control => ({ ...control, permissions: controlPermissions(risk, actor) })),
      treatments: risk.treatments.map(action => ({
        ...action,
        permissions: treatmentPermissions(action, risk, actor),
      })),
    }
  }

  private snapshot(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue
  }

  private async audit(
    tx: Prisma.TransactionClient,
    actor: Actor,
    action: string,
    entityType: string,
    entityId: string,
    before: unknown,
    after: unknown,
  ) {
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        action,
        entityType,
        entityId,
        ...(before === undefined ? {} : { oldValues: this.snapshot(before) }),
        ...(after === undefined ? {} : { newValues: this.snapshot(after) }),
      },
    })
  }

  private async syncTreatmentStatus(tx: Prisma.TransactionClient, risk: { id: string; status: RiskItemStatus }) {
    if (['ACCEPTED', 'CLOSED'].includes(risk.status)) return risk.status
    const actions = await tx.riskTreatmentAction.findMany({
      where: { riskId: risk.id },
      select: { status: true, progress: true },
    })
    const active = actions.filter(action => action.status === 'PLANNED' || action.status === 'IN_PROGRESS')
    const status: RiskItemStatus = active.some(action => action.status === 'IN_PROGRESS' || action.progress > 0)
      ? 'TREATING'
      : active.length
        ? 'TREATMENT_PLANNED'
        : actions.length
          ? 'MONITORING'
          : 'ASSESSED'
    if (status !== risk.status) await tx.riskItem.update({ where: { id: risk.id }, data: { status } })
    return status
  }

  /** ISO/IEC 27001:2022 §6.1.2(a) — the documented risk criteria every consumer must read from. */
  criteria(actor: Actor) {
    this.assertOperator(actor)
    return riskCriteria
  }

  async operators(actor: Actor) {
    this.assertOperator(actor)
    return this.db.user.findMany({
      where: { status: 'ACTIVE', role: { in: ['ADMIN', 'IT'] } },
      select: {
        id: true,
        employeeCode: true,
        fullName: true,
        email: true,
        role: true,
        department: { select: { id: true, code: true, name: true } },
      },
      orderBy: { fullName: 'asc' },
    })
  }

  private async validateAssessmentReferences(
    body: {
      ownerId: string
      approverId?: string | null
      departmentId?: string | null
      startDate: string | Date
      targetDate?: string | Date | null
      nextReviewAt?: string | Date | null
    },
    tx: Prisma.TransactionClient,
  ) {
    await this.assertUser(body.ownerId, 'Chủ sở hữu đợt đánh giá', tx)
    if (body.approverId) {
      await this.assertUser(body.approverId, 'Người phê duyệt', tx)
      if (body.approverId === body.ownerId)
        throw new BadRequestException('Người phê duyệt phải độc lập với chủ sở hữu đợt đánh giá')
    }
    if (
      body.departmentId &&
      !(await tx.department.findFirst({ where: { id: body.departmentId, status: 'ACTIVE' }, select: { id: true } }))
    )
      throw new BadRequestException('Phòng ban trong phạm vi đánh giá không hợp lệ')
    const start = new Date(body.startDate),
      target = body.targetDate ? new Date(body.targetDate) : null,
      review = body.nextReviewAt ? new Date(body.nextReviewAt) : null
    if (
      !Number.isFinite(start.getTime()) ||
      (target && !Number.isFinite(target.getTime())) ||
      (review && !Number.isFinite(review.getTime()))
    )
      throw new BadRequestException('Ngày đánh giá không hợp lệ')
    if (target && target < start) throw new BadRequestException('Ngày hoàn thành dự kiến không được trước ngày bắt đầu')
    if (review && review < start) throw new BadRequestException('Ngày rà soát tiếp theo không được trước ngày bắt đầu')
  }

  async summary(actor: Actor) {
    this.assertOperator(actor)
    const now = new Date()
    const openStatuses: RiskItemStatus[] = ['IDENTIFIED', 'ASSESSED', 'TREATMENT_PLANNED', 'TREATING', 'MONITORING']
    const risks = await this.db.riskItem.findMany({
      where: { status: { in: openStatuses } },
      select: {
        likelihood: true,
        impact: true,
        inherentLevel: true,
        residualLikelihood: true,
        residualImpact: true,
        residualLevel: true,
        status: true,
        dueDate: true,
        nextReviewAt: true,
        category: true,
      },
    })
    const countBy = (values: Array<string | null>) =>
      Object.entries(
        values.reduce(
          (acc, value) => {
            if (value) acc[value] = (acc[value] || 0) + 1
            return acc
          },
          {} as Record<string, number>,
        ),
      )
        .map(([label, count]) => ({ label, count }))
        .sort((a, b) => b.count - a.count)
    // Two grids, because inherent and residual answer different questions: what the risk would be
    // without the controls, and what is left once they are in place. Reporting only the first and
    // then filtering by the second is what made the old matrix disagree with its own cells.
    const grid = (pick: (item: (typeof risks)[number]) => { likelihood: number | null; impact: number | null }) =>
      Array.from({ length: 5 }, (_, impactIndex) =>
        Array.from({ length: 5 }, (_, likelihoodIndex) => {
          const impact = 5 - impactIndex,
            likelihood = likelihoodIndex + 1
          return {
            impact,
            likelihood,
            count: risks.filter(item => {
              const value = pick(item)
              return value.impact === impact && value.likelihood === likelihood
            }).length,
          }
        }),
      ).flat()
    const matrix = grid(item => ({ likelihood: item.likelihood, impact: item.impact }))
    const residualMatrix = grid(item => ({ likelihood: item.residualLikelihood, impact: item.residualImpact }))
    return {
      totalOpen: risks.length,
      critical: risks.filter(item => (item.residualLevel || item.inherentLevel) === 'CRITICAL').length,
      high: risks.filter(item => (item.residualLevel || item.inherentLevel) === 'HIGH').length,
      overdue: risks.filter(item => item.dueDate && item.dueDate < now).length,
      reviewDue: risks.filter(item => item.nextReviewAt && item.nextReviewAt < now).length,
      treatments: risks.filter(item => item.status === 'TREATMENT_PLANNED' || item.status === 'TREATING').length,
      byCategory: countBy(risks.map(item => item.category)),
      byLevel: countBy(risks.map(item => item.residualLevel || item.inherentLevel)),
      byStatus: countBy(risks.map(item => item.status)),
      /** Treated but with no residual figure yet, so §8.3 sign-off cannot even be requested. */
      residualMissing: risks.filter(item => item.status !== 'IDENTIFIED' && item.residualLevel === null).length,
      matrix,
      residualMatrix,
    }
  }

  async list(query: ListRiskAssessmentsQuery, actor: Actor) {
    this.assertOperator(actor)
    const term = query.search?.trim(),
      text = term ? { contains: term, mode: 'insensitive' as const } : undefined
    const where: Prisma.RiskAssessmentWhereInput = {
      status: query.status,
      departmentId: query.departmentId,
      OR: text ? [{ assessmentNo: text }, { title: text }, { scope: text }] : undefined,
    }
    const [data, total] = await this.db.$transaction([
      this.db.riskAssessment.findMany({
        where,
        include: {
          owner: { select: { id: true, fullName: true } },
          approver: { select: { id: true, fullName: true } },
          department: { select: { id: true, code: true, name: true } },
          _count: { select: { risks: true, reviews: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.db.riskAssessment.count({ where }),
    ])
    return {
      data: data.map(assessment => ({ ...assessment, permissions: assessmentPermissions(assessment, actor) })),
      meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
    }
  }

  async getAssessment(id: string, actor: Actor) {
    this.assertOperator(actor)
    const assessment = await this.db.riskAssessment.findUnique({
      where: { id },
      include: {
        owner: { select: { id: true, fullName: true, email: true } },
        approver: { select: { id: true, fullName: true, email: true } },
        department: { select: { id: true, code: true, name: true } },
        risks: { include: riskInclude, orderBy: [{ inherentScore: 'desc' }, { createdAt: 'desc' }] },
        reviews: { include: { reviewer: { select: { id: true, fullName: true } } }, orderBy: { createdAt: 'desc' } },
      },
    })
    if (!assessment) throw new NotFoundException('Không tìm thấy đợt đánh giá rủi ro')
    return {
      ...assessment,
      permissions: assessmentPermissions(assessment, actor),
      risks: assessment.risks.map(risk => this.presentRisk(risk, actor)),
    }
  }

  async createAssessment(body: CreateRiskAssessmentDto, actor: Actor) {
    this.assertOperator(actor)
    if (typeof body.methodology !== 'string' || !body.methodology.trim())
      throw new BadRequestException('Phương pháp đánh giá không được để trống')
    return this.db.$transaction(async tx => {
      await this.validateAssessmentReferences(body, tx)
      const assessment = await tx.riskAssessment.create({
        data: {
          assessmentNo: this.reference('DGRR'),
          title: body.title.trim(),
          description: this.clean(body.description),
          scope: body.scope.trim(),
          methodology: body.methodology.trim(),
          ownerId: body.ownerId,
          approverId: body.approverId,
          departmentId: body.departmentId,
          startDate: new Date(body.startDate),
          targetDate: this.date(body.targetDate),
          nextReviewAt: this.date(body.nextReviewAt),
          createdBy: actor.id,
        },
      })
      await tx.auditLog.create({
        data: {
          userId: actor.id,
          action: 'RISK_ASSESSMENT_CREATED',
          entityType: 'RiskAssessment',
          entityId: assessment.id,
          newValues: {
            assessmentNo: assessment.assessmentNo,
            ownerId: assessment.ownerId,
            approverId: assessment.approverId,
          } as Prisma.InputJsonValue,
        },
      })
      return { ...assessment, permissions: assessmentPermissions(assessment, actor) }
    })
  }

  async listRisks(query: ListRisksQuery, actor: Actor) {
    this.assertOperator(actor)
    const term = query.search?.trim(),
      text = term ? { contains: term, mode: 'insensitive' as const } : undefined
    const where: Prisma.RiskItemWhereInput = {
      assessmentId: query.assessmentId,
      departmentId: query.departmentId,
      ownerId: query.ownerId,
      status: query.statuses?.length ? { in: query.statuses } : query.status,
      AND: [
        text
          ? {
              OR: [
                { riskNo: text },
                { title: text },
                { category: text },
                { scenario: text },
                { threat: text },
                { vulnerability: text },
                { assets: { some: { asset: { OR: [{ assetTag: text }, { name: text }, { serialNumber: text }] } } } },
              ],
            }
          : {},
        query.level
          ? { OR: [{ residualLevel: query.level }, { residualLevel: null, inherentLevel: query.level }] }
          : {},
        // A matrix cell must return exactly the risks it counted, so the filter reads the same pair
        // of columns the grid was built from rather than falling back to the level.
        query.likelihood && query.impact
          ? query.basis === 'RESIDUAL'
            ? { residualLikelihood: query.likelihood, residualImpact: query.impact }
            : { likelihood: query.likelihood, impact: query.impact }
          : {},
      ],
    }
    const [data, total] = await this.db.$transaction([
      this.db.riskItem.findMany({
        where,
        include: riskInclude,
        orderBy: [{ inherentScore: 'desc' }, { createdAt: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.db.riskItem.count({ where }),
    ])
    return {
      data: data.map(risk => this.presentRisk(risk, actor)),
      meta: { page: query.page, limit: query.limit, total, totalPages: Math.ceil(total / query.limit) },
    }
  }

  async getRisk(id: string, actor: Actor) {
    this.assertOperator(actor)
    const risk = await this.db.riskItem.findUnique({ where: { id }, include: riskInclude })
    if (!risk) throw new NotFoundException('Không tìm thấy hồ sơ rủi ro')
    return this.presentRisk(risk, actor)
  }

  async updateAssessment(id: string, body: UpdateRiskAssessmentDto, actor: Actor) {
    this.assertOperator(actor)
    return this.db.$transaction(async tx => {
      const current = await this.lockAssessment(tx, id)
      if (current.status !== 'DRAFT') throw new BadRequestException('Chỉ được sửa metadata đợt đánh giá nháp')
      const merged = { ...current, ...this.definedPatch(body) }
      await this.validateAssessmentReferences(merged, tx)
      const updated = await tx.riskAssessment.update({
        where: { id },
        data: {
          title: body.title?.trim(),
          description: body.description === undefined ? undefined : this.clean(body.description),
          scope: body.scope?.trim(),
          methodology: body.methodology?.trim(),
          ownerId: body.ownerId,
          approverId: body.approverId,
          departmentId: body.departmentId,
          startDate: body.startDate === undefined ? undefined : new Date(body.startDate),
          targetDate: body.targetDate === undefined ? undefined : this.date(body.targetDate),
          nextReviewAt: body.nextReviewAt === undefined ? undefined : this.date(body.nextReviewAt),
        },
      })
      await this.audit(tx, actor, 'RISK_ASSESSMENT_UPDATED', 'RiskAssessment', id, current, updated)
      return { ...updated, permissions: assessmentPermissions({ ...updated, _count: current._count }, actor) }
    })
  }

  async deleteAssessment(id: string, actor: Actor) {
    this.assertAdmin(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const current = await this.lockAssessment(tx, id)
      const reason = assessmentDeleteReason(current)
      if (reason) throw new BadRequestException(reason)
      await this.audit(tx, actor, 'RISK_ASSESSMENT_DELETED', 'RiskAssessment', id, current, {
        deleted: true,
        assessmentNo: current.assessmentNo,
        affectedRisks: 0,
        affectedReviews: 0,
      })
      await tx.riskAssessment.delete({ where: { id } })
      return { deleted: true as const }
    })
  }

  private async validateRiskReferences(body: CreateRiskItemDto | UpdateRiskItemDto, tx: Prisma.TransactionClient) {
    if (body.assetIds !== undefined && !Array.isArray(body.assetIds))
      throw new BadRequestException('Danh sách tài sản liên quan phải là một mảng')
    if (body.incidentIds !== undefined && !Array.isArray(body.incidentIds))
      throw new BadRequestException('Danh sách sự cố liên quan phải là một mảng')
    if (body.ownerId) await this.assertUser(body.ownerId, 'Chủ sở hữu rủi ro', tx)
    if (
      body.departmentId &&
      !(await tx.department.findFirst({ where: { id: body.departmentId, status: 'ACTIVE' }, select: { id: true } }))
    )
      throw new BadRequestException('Phòng ban chịu ảnh hưởng không hợp lệ')
    if (body.assetIds?.length) {
      const count = await tx.asset.count({ where: { id: { in: body.assetIds }, deletedAt: null } })
      if (count !== new Set(body.assetIds).size)
        throw new BadRequestException('Danh sách tài sản liên quan có dữ liệu không hợp lệ')
    }
    if (body.incidentIds?.length) {
      const count = await tx.incident.count({ where: { id: { in: body.incidentIds } } })
      if (count !== new Set(body.incidentIds).size)
        throw new BadRequestException('Danh sách sự cố liên quan có dữ liệu không hợp lệ')
    }
  }

  private scoreRisk(body: {
    likelihood: number
    impact: number
    residualLikelihood?: number | null
    residualImpact?: number | null
    treatmentStrategy: string
    acceptanceRationale?: string | null
  }) {
    let inherent: ReturnType<typeof calculateRiskScore>, residual: ReturnType<typeof calculateRiskScore> | null
    try {
      inherent = calculateRiskScore(body.likelihood, body.impact)
      const likelihood = body.residualLikelihood ?? null,
        impact = body.residualImpact ?? null
      if ((likelihood === null) !== (impact === null)) throw new Error('incomplete residual pair')
      residual = likelihood !== null && impact !== null ? calculateRiskScore(likelihood, impact) : null
    } catch {
      throw new BadRequestException('Điểm rủi ro phải từ 1 đến 5 và điểm còn lại phải đủ cặp khả năng/tác động')
    }
    if (body.treatmentStrategy === 'ACCEPT' && (!this.clean(body.acceptanceRationale) || !residual))
      throw new BadRequestException('Chấp nhận rủi ro phải có lý do và điểm rủi ro còn lại')
    return { inherent, residual }
  }

  async createRisk(assessmentId: string, body: CreateRiskItemDto, actor: Actor) {
    this.assertOperator(actor)
    return this.db.$transaction(async tx => {
      const assessment = await this.lockAssessment(tx, assessmentId)
      const reason = assessmentLockReason(assessment.status)
      if (reason) throw new BadRequestException(reason)
      await this.validateRiskReferences(body, tx)
      const { inherent, residual } = this.scoreRisk(body)
      const risk = await tx.riskItem.create({
        data: {
          riskNo: this.reference('RR'),
          assessmentId,
          title: body.title.trim(),
          category: body.category.trim(),
          scenario: body.scenario.trim(),
          threat: body.threat.trim(),
          vulnerability: body.vulnerability.trim(),
          existingControls: this.clean(body.existingControls),
          source: body.source,
          likelihood: body.likelihood,
          impact: body.impact,
          inherentScore: inherent.score,
          inherentLevel: inherent.level,
          residualLikelihood: body.residualLikelihood ?? null,
          residualImpact: body.residualImpact ?? null,
          residualScore: residual?.score ?? null,
          residualLevel: residual?.level ?? null,
          treatmentStrategy: body.treatmentStrategy,
          acceptanceRationale: this.clean(body.acceptanceRationale),
          ownerId: body.ownerId,
          departmentId: body.departmentId,
          dueDate: this.date(body.dueDate),
          nextReviewAt: this.date(body.nextReviewAt),
          createdBy: actor.id,
        },
      })
      if (body.assetIds?.length)
        await tx.riskAsset.createMany({
          data: [...new Set(body.assetIds)].map(assetId => ({ riskId: risk.id, assetId })),
        })
      if (body.incidentIds?.length)
        await tx.riskIncident.createMany({
          data: [...new Set(body.incidentIds)].map(incidentId => ({ riskId: risk.id, incidentId })),
        })
      const created = await tx.riskItem.findUniqueOrThrow({ where: { id: risk.id }, include: riskInclude })
      await this.audit(tx, actor, 'RISK_CREATED', 'RiskItem', risk.id, undefined, created)
      return this.presentRisk(created, actor)
    })
  }

  async updateRisk(id: string, body: UpdateRiskItemDto, actor: Actor) {
    this.assertOperator(actor)
    if (body.status === 'ACCEPTED' || body.status === 'CLOSED')
      throw new BadRequestException('Phải dùng chức năng rà soát /reviews để chấp nhận hoặc đóng hồ sơ rủi ro')
    return this.db.$transaction(async tx => {
      const current = await this.lockRisk(tx, id)
      this.assertMutable(current)
      await this.validateRiskReferences(body, tx)
      const merged = { ...current, ...this.definedPatch(body) },
        { inherent, residual } = this.scoreRisk(merged)
      await tx.riskItem.update({
        where: { id },
        data: {
          title: body.title?.trim(),
          category: body.category?.trim(),
          scenario: body.scenario?.trim(),
          threat: body.threat?.trim(),
          vulnerability: body.vulnerability?.trim(),
          existingControls: body.existingControls === undefined ? undefined : this.clean(body.existingControls),
          source: body.source,
          status: body.status,
          likelihood: merged.likelihood,
          impact: merged.impact,
          inherentScore: inherent.score,
          inherentLevel: inherent.level,
          residualLikelihood: merged.residualLikelihood,
          residualImpact: merged.residualImpact,
          residualScore: residual?.score ?? null,
          residualLevel: residual?.level ?? null,
          treatmentStrategy: merged.treatmentStrategy,
          acceptanceRationale:
            body.acceptanceRationale === undefined ? undefined : this.clean(body.acceptanceRationale),
          ownerId: body.ownerId,
          departmentId: body.departmentId,
          dueDate: body.dueDate === undefined ? undefined : this.date(body.dueDate),
          nextReviewAt: body.nextReviewAt === undefined ? undefined : this.date(body.nextReviewAt),
        },
      })
      if (body.assetIds !== undefined) {
        await tx.riskAsset.deleteMany({ where: { riskId: id } })
        if (body.assetIds.length)
          await tx.riskAsset.createMany({ data: [...new Set(body.assetIds)].map(assetId => ({ riskId: id, assetId })) })
      }
      if (body.incidentIds !== undefined) {
        await tx.riskIncident.deleteMany({ where: { riskId: id } })
        if (body.incidentIds.length)
          await tx.riskIncident.createMany({
            data: [...new Set(body.incidentIds)].map(incidentId => ({ riskId: id, incidentId })),
          })
      }
      const updated = await tx.riskItem.findUniqueOrThrow({ where: { id }, include: riskInclude })
      await this.audit(tx, actor, 'RISK_UPDATED', 'RiskItem', id, current, updated)
      return this.presentRisk(updated, actor)
    })
  }

  async deleteRisk(id: string, actor: Actor) {
    this.assertAdmin(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const current = await this.lockRisk(tx, id)
      const reason = riskDeleteReason(current)
      if (reason) throw new BadRequestException(reason)
      await this.audit(tx, actor, 'RISK_DELETED', 'RiskItem', id, current, {
        deleted: true,
        riskNo: current.riskNo,
        controlIds: current.controls.map(control => control.id),
        treatmentIds: current.treatments.map(action => action.id),
        assetIds: current.assets.map(link => link.assetId),
        incidentIds: current.incidents.map(link => link.incidentId),
      })
      await tx.riskItem.delete({ where: { id } })
      return { deleted: true as const }
    })
  }

  async addControl(riskId: string, body: CreateRiskControlDto, actor: Actor) {
    this.assertOperator(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const risk = await this.lockRisk(tx, riskId)
      this.assertMutable(risk)
      const control = await tx.riskControl.create({
        data: {
          riskId,
          controlCode: this.clean(body.controlCode),
          title: body.title.trim(),
          description: this.clean(body.description),
          framework: this.clean(body.framework),
          status: body.status,
          effectiveness: body.effectiveness,
          evidence: this.clean(body.evidence),
        },
      })
      await this.audit(tx, actor, 'RISK_CONTROL_ADDED', 'RiskItem', riskId, undefined, {
        ...control,
        riskNo: risk.riskNo,
        controlId: control.id,
      })
      return { ...control, permissions: controlPermissions(risk, actor) }
    })
  }

  async updateControl(id: string, body: UpdateRiskControlDto, actor: Actor) {
    this.assertOperator(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const { risk, control } = await this.lockControl(tx, id)
      this.assertMutable(risk)
      const updated = await tx.riskControl.update({
        where: { id },
        data: {
          title: body.title?.trim(),
          controlCode: body.controlCode === undefined ? undefined : this.clean(body.controlCode),
          description: body.description === undefined ? undefined : this.clean(body.description),
          framework: body.framework === undefined ? undefined : this.clean(body.framework),
          status: body.status,
          effectiveness: body.effectiveness,
          evidence: body.evidence === undefined ? undefined : this.clean(body.evidence),
        },
      })
      await this.audit(
        tx,
        actor,
        'RISK_CONTROL_UPDATED',
        'RiskItem',
        risk.id,
        { ...control, riskNo: risk.riskNo },
        { ...updated, riskNo: risk.riskNo },
      )
      return { ...updated, permissions: controlPermissions(risk, actor) }
    })
  }

  async deleteControl(id: string, actor: Actor) {
    this.assertAdmin(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const { risk, control } = await this.lockControl(tx, id)
      this.assertMutable(risk)
      await this.audit(
        tx,
        actor,
        'RISK_CONTROL_DELETED',
        'RiskItem',
        risk.id,
        { ...control, riskNo: risk.riskNo },
        { deleted: true, controlId: id, riskNo: risk.riskNo },
      )
      await tx.riskControl.delete({ where: { id } })
      return { deleted: true as const }
    })
  }

  async addTreatment(riskId: string, body: CreateRiskTreatmentDto, actor: Actor) {
    this.assertOperator(actor)
    return this.db.$transaction(async tx => {
      const risk = await this.lockRisk(tx, riskId)
      this.assertMutable(risk)
      await this.assertUser(body.assigneeId, 'Người chịu trách nhiệm xử lý', tx)
      const action = await tx.riskTreatmentAction.create({
        data: {
          riskId,
          title: body.title.trim(),
          description: this.clean(body.description),
          assigneeId: body.assigneeId,
          dueDate: this.date(body.dueDate),
          createdBy: actor.id,
        },
      })
      const status = await this.syncTreatmentStatus(tx, risk)
      await this.audit(
        tx,
        actor,
        'RISK_TREATMENT_CREATED',
        'RiskItem',
        riskId,
        { riskStatus: risk.status, riskNo: risk.riskNo },
        { ...action, treatmentId: action.id, riskStatus: status, riskNo: risk.riskNo },
      )
      return { ...action, permissions: treatmentPermissions(action, { ...risk, status }, actor) }
    })
  }

  async updateTreatment(id: string, body: UpdateRiskTreatmentDto, actor: Actor) {
    this.assertOperator(actor)
    return this.db.$transaction(async tx => {
      const { risk, treatment: current } = await this.lockTreatment(tx, id)
      if (actor.role !== 'ADMIN' && current.assigneeId !== actor.id)
        throw new ForbiddenException('Chỉ người được giao hoặc Admin được cập nhật hành động xử lý')
      if (body.assigneeId !== undefined && actor.role !== 'ADMIN' && body.assigneeId !== current.assigneeId)
        throw new ForbiddenException('Chỉ Admin được đổi người chịu trách nhiệm xử lý')
      this.assertMutable(risk)
      if (body.assigneeId !== undefined) await this.assertUser(body.assigneeId, 'Người chịu trách nhiệm xử lý', tx)
      const status = body.status ?? current.status
      const outcome = body.outcome === undefined ? current.outcome : this.clean(body.outcome)
      const progress = body.status === 'COMPLETED' ? 100 : (body.progress ?? current.progress)
      if (status === 'COMPLETED' && !outcome)
        throw new BadRequestException('Hoàn tất hành động xử lý phải ghi nhận kết quả')
      if (current.outcome && !outcome)
        throw new BadRequestException('Không được xóa kết quả đã ghi nhận của hành động xử lý')
      if (status === 'COMPLETED' && progress !== 100)
        throw new BadRequestException('Hành động hoàn tất phải đạt tiến độ 100')
      if (
        status === 'PLANNED' &&
        !isPristineTreatment(current) &&
        (current.status !== 'PLANNED' || (progress === 0 && outcome === null && current.completedAt === null))
      )
        throw new BadRequestException('Hành động đã bắt đầu không được đặt lại thành kế hoạch chưa thực hiện')
      const workflowChanged = status !== current.status || progress !== current.progress || outcome !== current.outcome
      const updated = await tx.riskTreatmentAction.update({
        where: { id },
        data: {
          title: body.title?.trim(),
          description: body.description === undefined ? undefined : this.clean(body.description),
          assigneeId: body.assigneeId,
          dueDate: body.dueDate === undefined ? undefined : this.date(body.dueDate),
          status: body.status,
          progress: body.progress === undefined && body.status !== 'COMPLETED' ? undefined : progress,
          outcome: body.outcome === undefined ? undefined : outcome,
          completedAt:
            body.status === 'COMPLETED' && current.status !== 'COMPLETED' && current.completedAt === null
              ? new Date()
              : undefined,
        },
      })
      const riskStatus = workflowChanged ? await this.syncTreatmentStatus(tx, risk) : risk.status
      await this.audit(
        tx,
        actor,
        'RISK_TREATMENT_UPDATED',
        'RiskItem',
        risk.id,
        { ...current, treatmentId: id, riskNo: risk.riskNo, riskStatus: risk.status },
        { ...updated, treatmentId: id, riskNo: risk.riskNo, riskStatus },
      )
      return { ...updated, permissions: treatmentPermissions(updated, { ...risk, status: riskStatus }, actor) }
    })
  }

  async deleteTreatment(id: string, actor: Actor) {
    this.assertAdmin(actor)
    return this.db.$transaction(async tx => {
      const { risk, treatment } = await this.lockTreatment(tx, id)
      this.assertMutable(risk)
      if (!isPristineTreatment(treatment))
        throw new BadRequestException('Chỉ được xóa hành động chưa bắt đầu và chưa có kết quả')
      await this.audit(
        tx,
        actor,
        'RISK_TREATMENT_DELETED',
        'RiskItem',
        risk.id,
        { ...treatment, treatmentId: id, riskNo: risk.riskNo, riskStatus: risk.status },
        { deleted: true, treatmentId: id, riskNo: risk.riskNo },
      )
      await tx.riskTreatmentAction.delete({ where: { id } })
      const riskStatus = await this.syncTreatmentStatus(tx, risk)
      // Record the resulting workflow in the same transaction, after the audit precedes deletion.
      await this.audit(
        tx,
        actor,
        'RISK_TREATMENT_STATUS_SYNCED',
        'RiskItem',
        risk.id,
        { riskNo: risk.riskNo, status: risk.status },
        { riskNo: risk.riskNo, status: riskStatus },
      )
      return { deleted: true as const }
    })
  }

  async reviewAssessment(id: string, body: ReviewRiskDto, actor: Actor) {
    this.assertOperator(actor)
    return this.db.$transaction(async tx => {
      const current = await this.lockAssessment(tx, id)
      if (body.decision === RiskReviewDecision.APPROVE && current.status === 'IN_REVIEW') {
        if (current.approverId && current.approverId !== actor.id)
          throw new ForbiddenException('Đợt đánh giá phải được người phê duyệt đã chỉ định xử lý')
        if (current.ownerId === actor.id)
          throw new ForbiddenException('Chủ sở hữu đợt đánh giá không được tự phê duyệt')
      }
      let status: RiskAssessmentStatus
      try {
        status = assessmentStatusAfterDecision(current.status, body.decision)
      } catch {
        throw new BadRequestException('Quyết định phê duyệt không phù hợp với trạng thái hiện tại')
      }
      const now = new Date()
      const updated = await tx.riskAssessment.update({
        where: { id },
        data: {
          status,
          submittedAt: body.decision === 'SUBMIT' ? now : undefined,
          approvedAt: body.decision === 'APPROVE' ? now : undefined,
          closedAt: body.decision === 'CLOSE' ? now : undefined,
        },
      })
      const review = await tx.riskReview.create({
        data: { assessmentId: id, decision: body.decision, note: body.note.trim(), reviewedBy: actor.id },
      })
      await this.audit(tx, actor, 'RISK_ASSESSMENT_REVIEWED', 'RiskAssessment', id, current, {
        ...updated,
        decision: body.decision,
        reviewId: review.id,
      })
      return {
        ...updated,
        permissions: assessmentPermissions(
          { ...updated, _count: { ...current._count, reviews: current._count.reviews + 1 } },
          actor,
        ),
      }
    })
  }

  async reviewRisk(id: string, body: ReviewRiskDto, actor: Actor) {
    this.assertOperator(actor)
    return this.db.$transaction(async tx => {
      const current = await this.lockRisk(tx, id)
      const assessmentReason = assessmentLockReason(current.assessment.status)
      if (assessmentReason) throw new BadRequestException(assessmentReason)
      if (current.status === 'CLOSED')
        throw new BadRequestException('Hồ sơ rủi ro đã đóng, không thể thêm quyết định rà soát')
      const allowedDecisions: RiskReviewDecision[] = [RiskReviewDecision.ACCEPT_RESIDUAL, RiskReviewDecision.CLOSE]
      if (!allowedDecisions.includes(body.decision))
        throw new BadRequestException('Quyết định rà soát rủi ro không hợp lệ')
      if (actor.role !== 'ADMIN')
        throw new ForbiddenException('Chỉ Admin được chấp nhận rủi ro còn lại hoặc đóng hồ sơ')
      if (current.ownerId === actor.id)
        throw new ForbiddenException('Chủ sở hữu rủi ro không được tự chấp nhận rủi ro còn lại')
      if (body.decision === RiskReviewDecision.ACCEPT_RESIDUAL) {
        if (!current.residualScore || !current.residualLevel || !current.acceptanceRationale)
          throw new BadRequestException('Chưa có điểm rủi ro còn lại hoặc lý do chấp nhận')
        const rule = acceptanceRuleFor(current.residualLevel)
        if (!rule.acceptable)
          throw new BadRequestException(
            `Rủi ro còn lại đang ở mức ${rule.label} nên không được chấp nhận. ${rule.rule}`,
          )
      }
      const status =
        body.decision === RiskReviewDecision.ACCEPT_RESIDUAL ? RiskItemStatus.ACCEPTED : RiskItemStatus.CLOSED
      await tx.riskItem.update({ where: { id }, data: { status } })
      await tx.riskReview.create({
        data: { riskId: id, decision: body.decision, note: body.note.trim(), reviewedBy: actor.id },
      })
      const updated = await tx.riskItem.findUniqueOrThrow({ where: { id }, include: riskInclude })
      await this.audit(tx, actor, 'RISK_REVIEWED', 'RiskItem', id, current, { ...updated, decision: body.decision })
      return this.presentRisk(updated, actor)
    })
  }
}
