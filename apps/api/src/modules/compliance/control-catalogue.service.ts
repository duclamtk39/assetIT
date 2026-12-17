import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { ComplianceControlTheme, Prisma, type ComplianceControl } from '@prisma/client'
import { PrismaService } from '../../database/prisma.service'
import { evidenceColumns } from './evidence-source'
import type { Actor } from './compliance.service'
import type { CreateControlDto, UpdateControlDto } from './compliance.dto'
import {
  catalogueReadOnly,
  controlPermissions,
  lockControlCatalogue,
  nextControlSortOrder,
  normalizeControlCode,
  presentControl,
  readCatalogue,
  readControlReferences,
  requiredControlTitle,
  type CatalogueControl,
  type ControlMetadata,
  type ControlReferences,
  type RecordPermissions,
} from './control-catalogue'

export type ControlDetail = CatalogueControl & {
  references: ControlReferences
  permissions: RecordPermissions
}

@Injectable()
export class ControlCatalogueService {
  constructor(private readonly db: PrismaService) {}

  private authorize(actor: Actor, write = false) {
    if (write && actor.role !== 'ADMIN') throw new ForbiddenException('Chỉ Admin được quản trị danh mục kiểm soát')
    if (actor.role !== 'ADMIN' && !actor.complianceAccess)
      throw new ForbiddenException('Tài khoản chưa được phân quyền truy cập hồ sơ ISO')
    if (write && catalogueReadOnly()) throw new ServiceUnavailableException('Danh mục kiểm soát đang ở chế độ chỉ đọc')
  }

  private keys(body: object, allowed: string[]) {
    if (
      !body ||
      typeof body !== 'object' ||
      Array.isArray(body) ||
      Object.keys(body).some(key => !allowed.includes(key))
    )
      throw new BadRequestException('Yêu cầu chứa trường không được phép')
  }

  private theme(value: unknown): ComplianceControlTheme {
    if (!Object.values(ComplianceControlTheme).includes(value as ComplianceControlTheme))
      throw new BadRequestException('Nhóm kiểm soát không hợp lệ')
    return value as ComplianceControlTheme
  }

  private revision(value: unknown): number {
    if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 2147483647)
      throw new BadRequestException('expectedRevision phải là số nguyên dương hợp lệ')
    return value as number
  }

  private async find(tx: Prisma.TransactionClient, id: string): Promise<ComplianceControl> {
    const row = await tx.complianceControl.findUnique({ where: { id } })
    if (!row) throw new NotFoundException('Không tìm thấy kiểm soát. Hãy tải lại dữ liệu.')
    return row
  }

  private async detail(tx: Prisma.TransactionClient, row: ComplianceControl, actor: Actor): Promise<ControlDetail> {
    const references = (await readControlReferences(tx, [row.code])).get(row.code)!
    return {
      ...presentControl(row),
      references,
      permissions: controlPermissions(actor, references),
    }
  }

  private stale(row: ControlMetadata, expectedRevision: number) {
    if (row.revision !== expectedRevision)
      throw new ConflictException('Kiểm soát đã thay đổi. Hãy tải lại trước khi lưu hoặc xóa.')
  }

  private constraintError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') throw new ConflictException('Mã kiểm soát đã tồn tại')
      if (error.code === 'P2003') throw new ConflictException('Kiểm soát đang được hồ sơ nghiệp vụ tham chiếu')
      if (error.code === 'P2025') throw new NotFoundException('Không tìm thấy kiểm soát. Hãy tải lại dữ liệu.')
    }
    throw error
  }

  private async audit(
    tx: Prisma.TransactionClient,
    actor: Actor,
    action: string,
    row: CatalogueControl,
    old?: CatalogueControl,
    deleted = false,
  ) {
    await tx.auditLog.create({
      data: {
        userId: actor.id,
        action,
        entityType: 'ComplianceControl',
        entityId: row.id,
        newValues: deleted ? { deleted: true } : { ...row },
        oldValues: old ? { ...old } : undefined,
      },
    })
  }

  async get(id: string, actor: Actor): Promise<ControlDetail> {
    this.authorize(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      return this.detail(tx, await this.find(tx, id), actor)
    })
  }

  async create(body: CreateControlDto, actor: Actor): Promise<ControlDetail> {
    this.authorize(actor, true)
    this.keys(body, ['code', 'theme', 'title', 'titleVi', 'evidenceSource'])
    const data = {
      code: normalizeControlCode(body.code),
      theme: this.theme(body.theme),
      title: requiredControlTitle(body.title),
      titleVi: requiredControlTitle(body.titleVi),
      ...evidenceColumns(body.evidenceSource ?? null),
    }
    return this.db
      .$transaction(async tx => {
        await lockControlCatalogue(tx, 'exclusive')
        const controls = await readCatalogue(tx)
        const row = await tx.complianceControl.create({
          data: { ...data, sortOrder: nextControlSortOrder(controls, data.theme) },
        })
        await this.audit(tx, actor, 'COMPLIANCE_CONTROL_CREATED', presentControl(row))
        return this.detail(tx, row, actor)
      })
      .catch(error => this.constraintError(error))
  }

  async update(id: string, body: UpdateControlDto, actor: Actor): Promise<ControlDetail> {
    this.authorize(actor, true)
    this.keys(body, ['theme', 'title', 'titleVi', 'expectedRevision', 'evidenceSource'])
    const expectedRevision = this.revision(body.expectedRevision)
    const data = {
      ...(body.theme !== undefined ? { theme: this.theme(body.theme) } : {}),
      ...(body.title !== undefined ? { title: requiredControlTitle(body.title) } : {}),
      ...(body.titleVi !== undefined ? { titleVi: requiredControlTitle(body.titleVi) } : {}),
      ...(body.evidenceSource !== undefined ? evidenceColumns(body.evidenceSource) : {}),
    }
    return this.db
      .$transaction(async tx => {
        await lockControlCatalogue(tx, 'exclusive')
        const previous = await this.find(tx, id)
        this.stale(previous, expectedRevision)
        const changed = Object.entries(data).some(([key, value]) => previous[key as keyof ComplianceControl] !== value)
        if (!changed) return this.detail(tx, previous, actor)
        const sortOrder =
          data.theme && data.theme !== previous.theme
            ? nextControlSortOrder(await readCatalogue(tx), data.theme)
            : previous.sortOrder
        const row = await tx.complianceControl.update({
          where: { id },
          data: { ...data, sortOrder, revision: { increment: 1 } },
        })
        await this.audit(tx, actor, 'COMPLIANCE_CONTROL_UPDATED', presentControl(row), presentControl(previous))
        return this.detail(tx, row, actor)
      })
      .catch(error => this.constraintError(error))
  }

  async delete(id: string, expected: number, actor: Actor): Promise<{ deleted: true }> {
    this.authorize(actor, true)
    const expectedRevision = this.revision(expected)
    return this.db
      .$transaction(async tx => {
        await lockControlCatalogue(tx, 'exclusive')
        const previous = await this.find(tx, id)
        this.stale(previous, expectedRevision)
        const references = (await readControlReferences(tx, [previous.code])).get(previous.code)!
        if (references.total > 0)
          throw new ConflictException('Kiểm soát đang được hồ sơ nghiệp vụ tham chiếu nên không thể xóa')
        await tx.complianceControl.delete({ where: { id } })
        await this.audit(
          tx,
          actor,
          'COMPLIANCE_CONTROL_DELETED',
          presentControl(previous),
          presentControl(previous),
          true,
        )
        return { deleted: true as const }
      })
      .catch(error => this.constraintError(error))
  }
}
