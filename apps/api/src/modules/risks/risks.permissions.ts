import type { RiskAssessmentStatus, RiskItemStatus, RiskTreatmentStatus } from '@prisma/client'

export type RiskActor = { id: string; role: string; departmentId: string | null }
export type RiskPermissions = {
  canEdit: boolean
  canDelete: boolean
  editReason?: string
  deleteReason?: string
  canManageRisks?: boolean
  canReassign?: boolean
}
type AssessmentState = {
  status: RiskAssessmentStatus
  submittedAt?: Date | null
  approvedAt?: Date | null
  closedAt?: Date | null
  reviews?: unknown[]
  risks?: unknown[]
  _count?: { risks?: number; reviews?: number }
}
type TreatmentState = {
  status: RiskTreatmentStatus
  progress: number
  outcome: string | null
  completedAt: Date | null
  assigneeId: string
}
type RiskState = {
  status: RiskItemStatus
  assessment: { status: RiskAssessmentStatus }
  reviews: unknown[]
  treatments: TreatmentState[]
}
export const isOperator = (actor: RiskActor) => ['ADMIN', 'IT'].includes(actor.role)
export const assessmentLockReason = (status: RiskAssessmentStatus) =>
  ['IN_REVIEW', 'CLOSED', 'CANCELLED'].includes(status)
    ? 'Đợt đánh giá đang trình duyệt, đã đóng hoặc đã hủy'
    : undefined
export const riskLockReason = (risk: Pick<RiskState, 'status' | 'assessment'>) =>
  assessmentLockReason(risk.assessment.status) ||
  (['ACCEPTED', 'CLOSED'].includes(risk.status)
    ? 'Rủi ro đã chấp nhận hoặc đóng chỉ được phép đọc và rà soát lịch sử'
    : undefined)
export const isPristineTreatment = (action: Pick<TreatmentState, 'status' | 'progress' | 'outcome' | 'completedAt'>) =>
  action.status === 'PLANNED' && action.progress === 0 && action.outcome === null && action.completedAt === null
export const assessmentDeleteReason = (assessment: AssessmentState) => {
  if (assessment.status !== 'DRAFT') return 'Chỉ được xóa đợt đánh giá nháp'
  if ((assessment._count?.risks ?? assessment.risks?.length ?? 0) > 0)
    return 'Đợt đánh giá đang có rủi ro, cần xử lý từng hồ sơ đủ điều kiện trước'
  if (
    (assessment._count?.reviews ?? assessment.reviews?.length ?? 0) > 0 ||
    assessment.submittedAt ||
    assessment.approvedAt ||
    assessment.closedAt
  )
    return 'Đợt đánh giá đã có lịch sử trình duyệt hoặc rà soát'
  return undefined
}
export const riskDeleteReason = (risk: RiskState) => {
  const locked = riskLockReason(risk)
  if (locked) return locked
  if (risk.assessment.status !== 'DRAFT') return 'Chỉ được xóa rủi ro thuộc đợt đánh giá nháp'
  if (risk.reviews.length) return 'Rủi ro đã có quyết định rà soát'
  if (risk.treatments.some(action => !isPristineTreatment(action)))
    return 'Rủi ro có hành động đã bắt đầu hoặc đã ghi nhận kết quả'
  return undefined
}
function permissions(actor: RiskActor, editReason?: string, deleteReason?: string): RiskPermissions {
  const edit = isOperator(actor) ? editReason : 'Chỉ Admin hoặc IT được chỉnh sửa'
  const remove = actor.role === 'ADMIN' ? deleteReason : 'Chỉ Admin được xóa'
  return {
    canEdit: !edit,
    canDelete: !remove,
    ...(edit ? { editReason: edit } : {}),
    ...(remove ? { deleteReason: remove } : {}),
  }
}
export function assessmentPermissions(assessment: AssessmentState, actor: RiskActor): RiskPermissions {
  return {
    ...permissions(
      actor,
      assessment.status === 'DRAFT' ? undefined : 'Chỉ được sửa metadata đợt đánh giá nháp',
      assessmentDeleteReason(assessment),
    ),
    canManageRisks: isOperator(actor) && !assessmentLockReason(assessment.status),
  }
}
export function riskPermissions(risk: RiskState, actor: RiskActor): RiskPermissions {
  return permissions(actor, riskLockReason(risk), riskDeleteReason(risk))
}
export function controlPermissions(risk: Pick<RiskState, 'status' | 'assessment'>, actor: RiskActor): RiskPermissions {
  return permissions(actor, riskLockReason(risk), riskLockReason(risk))
}
export function treatmentPermissions(
  action: TreatmentState,
  risk: Pick<RiskState, 'status' | 'assessment'>,
  actor: RiskActor,
): RiskPermissions {
  const lock = riskLockReason(risk)
  const edit =
    lock ||
    (actor.role !== 'ADMIN' && actor.id !== action.assigneeId
      ? 'Chỉ người được giao hoặc Admin được sửa hành động'
      : undefined)
  return {
    ...permissions(
      actor,
      edit,
      lock || (isPristineTreatment(action) ? undefined : 'Chỉ được xóa hành động chưa bắt đầu và chưa có kết quả'),
    ),
    canReassign: actor.role === 'ADMIN' && !lock,
  }
}
