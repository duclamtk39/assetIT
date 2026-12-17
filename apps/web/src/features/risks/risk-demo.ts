import type { Assessment, RecordPermissions, Risk, RiskStatus, Treatment } from './risk-types'

type DemoAssessment = {
  status: string
  _count?: { risks: number }
  risks?: unknown[]
  reviews?: unknown[]
  submittedAt?: string | null
  approvedAt?: string | null
  closedAt?: string | null
}
type DemoTreatment = { status: string; progress: number; outcome?: string | null; completedAt?: string | null }
type DemoRisk = { status: string; assessment: { status: string }; reviews?: unknown[]; treatments: DemoTreatment[] }

/** The demo represents an Admin. Production always consumes the service's permissions instead. */
export function demoAssessmentPermissions(item: DemoAssessment): RecordPermissions {
  const canEdit = item.status === 'DRAFT'
  const count = item.risks?.length ?? item._count?.risks ?? 0
  const canDelete =
    canEdit && !count && !item.reviews?.length && !item.submittedAt && !item.approvedAt && !item.closedAt
  return {
    canEdit,
    canDelete,
    canManageRisks: !['IN_REVIEW', 'CLOSED', 'CANCELLED'].includes(item.status),
    editReason: canEdit ? undefined : 'Chỉ được sửa đợt đánh giá ở trạng thái nháp.',
    deleteReason: canDelete
      ? undefined
      : !canEdit
        ? 'Chỉ được xóa đợt nháp.'
        : count
          ? 'Đợt còn rủi ro liên quan.'
          : 'Đợt đã có lịch sử trình duyệt hoặc rà soát.',
  }
}

const unstarted = (item: DemoTreatment) =>
  item.status === 'PLANNED' && item.progress === 0 && !item.outcome && !item.completedAt

export function mergeDemoTreatment(
  current: DemoTreatment | undefined,
  body: Partial<DemoTreatment> & Record<string, unknown>,
  completedAt: string,
) {
  const previous = current ?? { status: 'PLANNED', progress: 0 }
  const status = body.status ?? previous.status
  const outcome = body.outcome === undefined ? (previous.outcome ?? null) : body.outcome?.trim() || null
  const progress = body.status === 'COMPLETED' ? 100 : (body.progress ?? previous.progress)
  if (status === 'COMPLETED' && !outcome) throw new Error('Hoàn tất hành động xử lý phải ghi nhận kết quả')
  if (previous.outcome && !outcome) throw new Error('Không được xóa kết quả đã ghi nhận của hành động xử lý')
  if (status === 'COMPLETED' && progress !== 100) throw new Error('Hành động hoàn tất phải đạt tiến độ 100')
  if (
    status === 'PLANNED' &&
    !unstarted(previous) &&
    (previous.status !== 'PLANNED' || (progress === 0 && outcome === null && previous.completedAt == null))
  )
    throw new Error('Hành động đã bắt đầu không được đặt lại thành kế hoạch chưa thực hiện')
  return {
    ...current,
    ...body,
    status,
    progress,
    outcome: outcome ?? undefined,
    completedAt:
      body.status === 'COMPLETED' && previous.status !== 'COMPLETED' && previous.completedAt == null
        ? completedAt
        : previous.completedAt,
  }
}

export function demoRiskPermissions(item: DemoRisk): RecordPermissions {
  const canEdit =
    !['ACCEPTED', 'CLOSED'].includes(item.status) &&
    !['IN_REVIEW', 'CLOSED', 'CANCELLED'].includes(item.assessment.status)
  const canDelete =
    canEdit && item.assessment.status === 'DRAFT' && !item.reviews?.length && item.treatments.every(unstarted)
  return {
    canEdit,
    canDelete,
    editReason: canEdit ? undefined : 'Rủi ro đã chốt hoặc đợt đánh giá đang khóa chỉnh sửa.',
    deleteReason: canDelete
      ? undefined
      : 'Chỉ xóa rủi ro trong đợt nháp, chưa có rà soát hoặc hành động bắt đầu/kết quả.',
  }
}

export function demoRiskStatusAfterTreatments(
  status: RiskStatus,
  treatments: Array<Pick<Treatment, 'status' | 'progress'>>,
): RiskStatus {
  if (status === 'ACCEPTED' || status === 'CLOSED') return status
  const active = treatments.filter(item => item.status === 'PLANNED' || item.status === 'IN_PROGRESS')
  if (!active.length) return treatments.length ? 'MONITORING' : 'ASSESSED'
  return active.some(item => item.status === 'IN_PROGRESS' || item.progress > 0) ? 'TREATING' : 'TREATMENT_PLANNED'
}

export function decorateDemoRisk(risk: Risk): Risk {
  const permissions = demoRiskPermissions(risk)
  return {
    ...risk,
    permissions,
    controls: risk.controls.map(control => ({
      ...control,
      permissions: {
        canEdit: permissions.canEdit,
        canDelete: permissions.canEdit,
        editReason: permissions.editReason,
        deleteReason: permissions.editReason,
      },
    })),
    treatments: risk.treatments.map(treatment => ({
      ...treatment,
      permissions: {
        canEdit: permissions.canEdit,
        canDelete: permissions.canEdit && unstarted(treatment),
        canReassign: permissions.canEdit,
        editReason: permissions.editReason,
        deleteReason:
          permissions.canEdit && unstarted(treatment)
            ? undefined
            : permissions.editReason || 'Hành động đã bắt đầu hoặc có kết quả. Dùng trạng thái Đã hủy nếu cần dừng.',
      },
    })),
  }
}

export function decorateDemoAssessment(assessment: Assessment, risks: Risk[]): Assessment {
  const linked = risks.filter(risk => risk.assessment.id === assessment.id)
  return {
    ...assessment,
    risks: linked,
    _count: { risks: linked.length },
    permissions: demoAssessmentPermissions({ ...assessment, risks: linked }),
  }
}
