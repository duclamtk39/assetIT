export type Level = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'
export type RiskStatus =
  'IDENTIFIED' | 'ASSESSED' | 'TREATMENT_PLANNED' | 'TREATING' | 'MONITORING' | 'ACCEPTED' | 'CLOSED'
export type AssessmentStatus = 'DRAFT' | 'IN_REVIEW' | 'APPROVED' | 'TREATMENT' | 'MONITORING' | 'CLOSED' | 'CANCELLED'
export type TreatmentStrategy = 'AVOID' | 'MITIGATE' | 'TRANSFER' | 'ACCEPT'
export interface Lookup {
  id: string
  name?: string
  fullName?: string
  email?: string
  role?: string
  department?: { id: string; name: string }
}
export interface RecordPermissions {
  canEdit: boolean
  canDelete: boolean
  editReason?: string
  deleteReason?: string
  canManageRisks?: boolean
  canReassign?: boolean
}
export interface Review {
  id: string
  decision: string
  note: string
  createdAt: string
  reviewer: Lookup
}
export interface LinkOption {
  id: string
  label: string
}
export interface Assessment {
  permissions?: RecordPermissions
  description?: string | null
  submittedAt?: string | null
  approvedAt?: string | null
  closedAt?: string | null
  createdAt?: string
  updatedAt?: string
  risks?: Risk[]
  reviews?: Review[]
  id: string
  assessmentNo: string
  title: string
  scope: string
  methodology: string
  status: AssessmentStatus
  startDate: string
  targetDate?: string
  nextReviewAt?: string
  owner: Lookup
  approver?: Lookup
  department?: Lookup
  _count?: { risks: number }
}
export interface Control {
  permissions?: RecordPermissions
  description?: string | null
  id: string
  controlCode?: string | null
  title: string
  framework?: string
  status: string
  effectiveness?: number
  evidence?: string
}
export interface Treatment {
  permissions?: RecordPermissions
  completedAt?: string | null
  id: string
  title: string
  description?: string
  status: string
  progress: number
  dueDate: string
  outcome?: string
  assignee: Lookup
}
export interface Risk {
  permissions?: RecordPermissions
  reviews?: Review[]
  id: string
  riskNo: string
  title: string
  category: string
  scenario: string
  threat: string
  vulnerability: string
  existingControls?: string
  status: RiskStatus
  likelihood: number
  impact: number
  inherentScore: number
  inherentLevel: Level
  residualLikelihood?: number
  residualImpact?: number
  residualScore?: number
  residualLevel?: Level
  treatmentStrategy: TreatmentStrategy
  acceptanceRationale?: string
  dueDate?: string
  nextReviewAt?: string
  owner: Lookup
  department?: Lookup
  assessment: Pick<Assessment, 'id' | 'assessmentNo' | 'title' | 'status' | 'permissions'>
  assets: Array<{ asset: { id: string; assetTag: string; name: string; serialNumber?: string } }>
  incidents: Array<{ incident: { id: string; incidentNo: string; title: string; status: string } }>
  controls: Control[]
  treatments: Treatment[]
}
export interface MatrixCell {
  impact: number
  likelihood: number
  count: number
}
export interface Summary {
  totalOpen: number
  critical: number
  high: number
  overdue: number
  reviewDue: number
  treatments: number
  byCategory: Array<{ label: string; count: number }>
  byLevel: Array<{ label: string; count: number }>
  byStatus: Array<{ label: string; count: number }>
  residualMissing: number
  matrix: MatrixCell[]
  residualMatrix: MatrixCell[]
}

/**
 * The documented risk criteria of ISO/IEC 27001:2022 §6.1.2(a). The server owns them and this screen
 * renders whatever it is told, so the scale definitions, the matrix and the acceptance rules cannot
 * drift away from the levels the API actually stores.
 */
export interface ScaleLevel {
  value: number
  label: string
  definition: string
}
export interface ImpactLevel extends ScaleLevel {
  dimensions: Record<string, string>
}
export interface AcceptanceRule {
  level: Level
  label: string
  treatmentRequired: boolean
  acceptable: boolean
  approver: string
  reviewMonths: number
  rule: string
}
export interface ProcessStep {
  key: string
  name: string
  clause: string
  summary: string
}
export interface Criteria {
  methodology: string
  likelihoodScale: ScaleLevel[]
  impactScale: ImpactLevel[]
  impactDimensions: string[]
  matrix: Array<{ impact: number; likelihood: number; level: Level }>
  acceptanceCriteria: AcceptanceRule[]
  processSteps: ProcessStep[]
}
