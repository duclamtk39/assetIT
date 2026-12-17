export type AnnexTheme = 'ORGANIZATIONAL' | 'PEOPLE' | 'PHYSICAL' | 'TECHNOLOGICAL'
export type SoaDecision = 'APPLICABLE' | 'EXCLUDED'
export type Implementation = 'NOT_STARTED' | 'PLANNED' | 'PARTIAL' | 'IMPLEMENTED'
export type SoaStatus = 'DRAFT' | 'ISSUED' | 'SUPERSEDED'
export type DocumentType = 'POLICY' | 'PROCEDURE' | 'REGULATION' | 'GUIDELINE' | 'FORM' | 'RECORD'
export type DocumentStatus = 'DRAFT' | 'ISSUED' | 'SUPERSEDED' | 'WITHDRAWN'

export interface RecordPermissions {
  canEdit: boolean
  canDelete: boolean
  editReason?: string
  deleteReason?: string
}

export interface Lookup {
  id: string
  fullName?: string
  name?: string
  role?: string
  complianceAccess?: boolean
}

export type EvidenceModuleKey =
  'assets' | 'assignments' | 'barcode' | 'vendors' | 'maintenance' | 'settings' | 'audit' | 'disposals' | 'discovery'
export interface EvidenceSourceInput {
  moduleKey: EvidenceModuleKey
  description: string
}
export interface EvidenceSource extends Omit<EvidenceSourceInput, 'moduleKey'> {
  moduleKey: string
  module: string
  route: string
  description: string
}
export interface EvidenceDetail {
  control: ControlMetadata & { evidenceSource: EvidenceSource | null }
  modules: Array<Omit<EvidenceSource, 'description'>>
  permissions: { canEditSource: boolean; editSourceReason?: string; canManageDocuments: boolean }
  documents: {
    data: Array<
      Pick<ComplianceDocument, 'id' | 'documentCode' | 'title' | 'status'> & {
        fileCount: number
        permissions: RecordPermissions
      }
    >
    total: number
    page: number
    limit: number
  }
}

export interface ControlMetadata {
  id: string
  code: string
  theme: AnnexTheme
  title: string
  titleVi: string
  sortOrder: number
  revision: number
}

export interface CreateControlPayload {
  code: string
  theme: AnnexTheme
  title: string
  titleVi: string
}

export interface UpdateControlPayload {
  expectedRevision: number
  evidenceSource?: EvidenceSourceInput | null
  theme?: AnnexTheme
  title?: string
  titleVi?: string
}

export interface ControlReferences {
  soaEntries: number
  soaSnapshots: number
  documents: number
  riskControls: number
  total: number
}

export interface ControlDetail extends ControlMetadata {
  references: ControlReferences
  permissions: RecordPermissions
  evidenceSource: EvidenceSource | null
}

interface CatalogueSnapshotBase {
  provenance: { source: 'RUNTIME' | 'MIGRATION_STATIC_20261205'; capturedAt: string }
  themes: Array<{ key: AnnexTheme; clause: string; name: string; nameVi: string }>
}
export type CatalogueControl = ControlMetadata & { evidenceSource: EvidenceSource | null }
export type CatalogueSnapshot =
  | (CatalogueSnapshotBase & { version: 1; controls: ControlMetadata[] })
  | (CatalogueSnapshotBase & { version: 2; controls: CatalogueControl[] })

export interface ControlSummary extends ControlDetail {
  decision: SoaDecision | null
  justification: string | null
  implementation: Implementation | null
  evidenceSource: EvidenceSource | null
  documents: Array<{ id: string; documentCode: string; title: string; status: DocumentStatus }>
}

export interface Catalogue {
  standard: string
  themes: Array<{ key: AnnexTheme; clause: string; name: string; nameVi: string }>
  soa: { id: string; version: string; issuedAt: string | null; status: SoaStatus } | null
  controls: ControlSummary[]
  permissions?: { canCreate: boolean; createReason?: string }
}

export interface SoaEntry {
  id: string
  controlCode: string
  decision: SoaDecision
  justification: string
  implementation: Implementation
  implementationNote: string | null
}

export interface SoaVersion {
  id: string
  version: string
  status: SoaStatus
  scope: string
  note: string | null
  issuedAt: string | null
  approvedAt: string | null
  approver?: Lookup | null
  creator?: Lookup
  _count?: { entries: number }
  catalogueSnapshot?: CatalogueSnapshot | null
  permissions?: RecordPermissions
}

export interface SoaDetail extends SoaVersion {
  themes: CatalogueSnapshot['themes']
  entries: Array<
    ControlMetadata & {
      entry: SoaEntry | null
      evidenceSource?: EvidenceSource | null
    }
  >
}

export interface DocumentFile {
  id: string
  originalName: string
  mimeType: string
  fileSize: number
  checksumSha256: string
  createdAt: string
  uploader: Lookup
}

export interface ComplianceDocument {
  id: string
  documentCode: string
  title: string
  type: DocumentType
  status: DocumentStatus
  version: string
  summary: string | null
  issuedAt: string | null
  effectiveFrom: string | null
  nextReviewAt: string | null
  approvedAt: string | null
  ownerId?: string
  departmentId?: string | null
  owner: Lookup
  permissions?: RecordPermissions
  approver?: Lookup | null
  department?: { id: string; name: string } | null
  controls: Array<{ controlCode: string }>
  controlLinksRevision: number
  controlMetadata?: Array<
    ControlMetadata & { evidenceSource?: EvidenceSource | null; evidenceSourceUnavailable?: string }
  >
  catalogueSnapshot?: CatalogueSnapshot | null
  files: DocumentFile[]
}

export interface ComplianceSummary {
  totalControls: number
  documentsIssued: number
  documentsByStatus: Array<{ label: string; count: number }>
  reviewDue: number
  soa: {
    version: string
    issuedAt: string | null
    totalControls: number
    applicable: number
    excluded: number
    implemented: number
  } | null
  linkedEvidence: number
}

export const themeLabels: Record<AnnexTheme, string> = {
  ORGANIZATIONAL: 'Tổ chức',
  PEOPLE: 'Con người',
  PHYSICAL: 'Vật lý',
  TECHNOLOGICAL: 'Công nghệ',
}

export const decisionLabels: Record<SoaDecision, string> = {
  APPLICABLE: 'Áp dụng',
  EXCLUDED: 'Loại trừ',
}

export const implementationLabels: Record<Implementation, string> = {
  NOT_STARTED: 'Chưa bắt đầu',
  PLANNED: 'Đã lên kế hoạch',
  PARTIAL: 'Một phần',
  IMPLEMENTED: 'Đã triển khai',
}

export const soaStatusLabels: Record<SoaStatus, string> = {
  DRAFT: 'Bản nháp',
  ISSUED: 'Đang hiệu lực',
  SUPERSEDED: 'Đã thay thế',
}

export const documentTypeLabels: Record<DocumentType, string> = {
  POLICY: 'Chính sách',
  PROCEDURE: 'Quy trình',
  REGULATION: 'Quy định',
  GUIDELINE: 'Hướng dẫn',
  FORM: 'Biểu mẫu',
  RECORD: 'Hồ sơ',
}

export const documentStatusLabels: Record<DocumentStatus, string> = {
  DRAFT: 'Bản nháp',
  ISSUED: 'Đang hiệu lực',
  SUPERSEDED: 'Đã thay thế',
  WITHDRAWN: 'Đã thu hồi',
}

export const fileSize = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`

export const viDate = (value?: string | null) => (value ? new Date(value).toLocaleDateString('vi-VN') : '—')
