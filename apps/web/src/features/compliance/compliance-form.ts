import type {
  AnnexTheme,
  ComplianceDocument,
  ControlDetail,
  CreateControlPayload,
  DocumentType,
  EvidenceModuleKey,
  EvidenceSource,
  RecordPermissions,
  SoaVersion,
  UpdateControlPayload,
} from './types'
import { themeLabels } from './types'

export interface ControlForm {
  code: string
  theme: AnnexTheme
  title: string
  titleVi: string
}

export const controlForm = (record?: ControlDetail): ControlForm => ({
  code: record?.code || '',
  theme: record?.theme || 'ORGANIZATIONAL',
  title: record?.title || '',
  titleVi: record?.titleVi || '',
})

export function normalizeControlCode(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(value.trim()))
    throw new Error('Mã kiểm soát phải có 1–80 ký tự ASCII gồm chữ, số, dấu chấm, gạch dưới hoặc gạch ngang.')
  return value.trim().toUpperCase()
}

export function controlTitle(value: unknown): string {
  if (typeof value !== 'string' || value.includes('\u0000') || !value.trim() || Array.from(value.trim()).length > 250)
    throw new Error('Tên kiểm soát phải có 1–250 ký tự.')
  return value.trim()
}

export function controlTheme(value: unknown): AnnexTheme {
  if (typeof value !== 'string' || !Object.hasOwn(themeLabels, value)) throw new Error('Nhóm kiểm soát không hợp lệ.')
  return value as AnnexTheme
}

export function controlPayload(form: ControlForm, record?: ControlDetail): CreateControlPayload | UpdateControlPayload {
  if (record && (!Number.isInteger(record.revision) || record.revision < 1))
    throw new Error('Chưa có revision từ bản ghi mới nhất. Hãy tải lại chi tiết.')
  const values = {
    theme: controlTheme(form.theme),
    title: controlTitle(form.title),
    titleVi: controlTitle(form.titleVi),
  }
  return record
    ? { ...values, expectedRevision: record.revision }
    : { ...values, code: normalizeControlCode(form.code) }
}

export interface EvidenceSourceForm {
  moduleKey: EvidenceModuleKey | ''
  description: string
}

export const evidenceSourceForm = (source?: EvidenceSource | null): EvidenceSourceForm => ({
  moduleKey: (source?.moduleKey as EvidenceModuleKey | undefined) || '',
  description: source?.description || '',
})

export function evidenceSourcePayload(form: EvidenceSourceForm, expectedRevision: number) {
  if (!Number.isInteger(expectedRevision) || expectedRevision < 1)
    throw new Error('Chưa có revision từ bản ghi mới nhất. Hãy tải lại chi tiết.')
  const description = form.description.trim()
  if (!form.moduleKey) return { expectedRevision, evidenceSource: null }
  if (
    !description ||
    description.includes('\u0000') ||
    Array.from(description).length > 1000 ||
    /[<>]|\b(?:[a-z][a-z\d+.-]*:\/\/|(?:javascript|data|mailto):|www\.)/iu.test(description)
  )
    throw new Error('Nhập mô tả bằng văn bản từ 1 đến 1.000 ký tự')
  return { expectedRevision, evidenceSource: { moduleKey: form.moduleKey, description } }
}

export interface DocumentForm {
  documentCode: string
  title: string
  type: DocumentType
  version: string
  summary: string
  ownerId: string
  departmentId: string
  issuedAt: string
  effectiveFrom: string
  nextReviewAt: string
  controlCodes: string[]
}

const inputDate = (value?: string | null) => value?.slice(0, 10) || ''
const optional = (value: string, editing: boolean) => value.trim() || (editing ? null : undefined)

export function documentForm(record?: ComplianceDocument): DocumentForm {
  return {
    documentCode: record?.documentCode || '',
    title: record?.title || '',
    type: record?.type || 'PROCEDURE',
    version: record?.version || '1.0',
    summary: record?.summary || '',
    ownerId: record?.ownerId || record?.owner.id || '',
    departmentId: record?.departmentId || record?.department?.id || '',
    issuedAt: inputDate(record?.issuedAt),
    effectiveFrom: inputDate(record?.effectiveFrom),
    nextReviewAt: inputDate(record?.nextReviewAt),
    controlCodes: record?.controls.map(control => control.controlCode) || [],
  }
}

export function documentPayload(form: DocumentForm, editing: boolean, original?: ComplianceDocument) {
  if (editing && !original) throw new Error('Hãy tải lại chi tiết tài liệu trước khi lưu.')
  const codes = [...new Set(form.controlCodes)]
  const linksChanged =
    !editing ||
    codes.length !== original!.controls.length ||
    original!.controls.some(link => !codes.includes(link.controlCode))
  if (
    editing &&
    linksChanged &&
    (!Number.isInteger(original!.controlLinksRevision) || original!.controlLinksRevision < 1)
  )
    throw new Error('Chưa có phiên bản liên kết từ máy chủ. Hãy tải lại tài liệu.')
  return {
    ...(editing ? {} : { documentCode: form.documentCode.trim().toUpperCase() }),
    title: form.title.trim(),
    type: form.type,
    version: form.version.trim(),
    summary: optional(form.summary, editing),
    ownerId: form.ownerId,
    departmentId: optional(form.departmentId, editing),
    issuedAt: optional(form.issuedAt, editing),
    effectiveFrom: optional(form.effectiveFrom, editing),
    nextReviewAt: optional(form.nextReviewAt, editing),
    ...(linksChanged
      ? { controlCodes: codes, ...(editing ? { expectedControlLinksRevision: original!.controlLinksRevision } : {}) }
      : {}),
  }
}

export const soaForm = (record?: SoaVersion) => ({
  version: record?.version || '',
  scope: record?.scope || 'Cung cấp các giải pháp phần mềm và các dịch vụ liên quan',
  note: record?.note || '',
})

export const soaPayload = (form: ReturnType<typeof soaForm>, editing: boolean) => ({
  version: form.version.trim(),
  scope: form.scope.trim(),
  note: optional(form.note, editing),
})

export function permissionsFor(record: { permissions?: RecordPermissions; status?: string }): RecordPermissions {
  return (
    record.permissions || {
      canEdit: false,
      canDelete: false,
      editReason: 'Chưa có quyền sửa từ máy chủ.',
      deleteReason: 'Chưa có quyền xóa từ máy chủ.',
    }
  )
}
