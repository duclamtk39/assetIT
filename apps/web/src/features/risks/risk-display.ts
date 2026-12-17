import type { AssessmentStatus, Criteria, Level, RiskStatus, TreatmentStrategy } from './risk-types'

export const levelLabels: Record<Level, string> = {
  LOW: 'Thấp',
  MEDIUM: 'Trung bình',
  HIGH: 'Cao',
  CRITICAL: 'Nghiêm trọng',
}
export const statusLabels: Record<RiskStatus, string> = {
  IDENTIFIED: 'Đã nhận diện',
  ASSESSED: 'Đã đánh giá',
  TREATMENT_PLANNED: 'Đã lập kế hoạch',
  TREATING: 'Đang xử lý',
  MONITORING: 'Đang theo dõi',
  ACCEPTED: 'Đã chấp nhận',
  CLOSED: 'Đã đóng',
}
export const assessmentLabels: Record<AssessmentStatus, string> = {
  DRAFT: 'Bản nháp',
  IN_REVIEW: 'Chờ phê duyệt',
  APPROVED: 'Đã phê duyệt',
  TREATMENT: 'Đang xử lý',
  MONITORING: 'Đang theo dõi',
  CLOSED: 'Đã đóng',
  CANCELLED: 'Đã hủy',
}
export const strategyLabels: Record<TreatmentStrategy, string> = {
  AVOID: 'Tránh',
  MITIGATE: 'Giảm thiểu',
  TRANSFER: 'Chuyển giao',
  ACCEPT: 'Chấp nhận',
}

export const date = (value?: string | null) => (value ? new Date(value).toLocaleDateString('vi-VN') : '—')
export const cellLevel = (criteria: Criteria | undefined, likelihood: number, impact: number): Level | undefined =>
  criteria?.matrix.find(cell => cell.likelihood === likelihood && cell.impact === impact)?.level
