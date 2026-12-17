import { BadRequestException, ServiceUnavailableException } from '@nestjs/common'
import type { ComplianceControl, ComplianceControlTheme, Prisma } from '@prisma/client'
import { annexThemes } from './annex-a'
import { resolveEvidenceSource, validHistoricalSource, type EvidenceSource } from './evidence-source'

export type ControlMetadata = Pick<
  ComplianceControl,
  'id' | 'code' | 'theme' | 'title' | 'titleVi' | 'sortOrder' | 'revision'
>
export type CatalogueControl = ControlMetadata & { evidenceSource: EvidenceSource | null }
type CatalogueSnapshotBase = {
  provenance: { source: 'RUNTIME' | 'MIGRATION_STATIC_20261205'; capturedAt: string }
  themes: typeof annexThemes
}
type CatalogueSnapshotV1 = CatalogueSnapshotBase & { version: 1; controls: ControlMetadata[] }
export type CatalogueSnapshotV2 = CatalogueSnapshotBase & { version: 2; controls: CatalogueControl[] }
export type CatalogueSnapshot = CatalogueSnapshotV1 | CatalogueSnapshotV2
export type ControlReferences = {
  soaEntries: number
  soaSnapshots: number
  documents: number
  riskControls: number
  total: number
}

const codePattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const themeOrder = new Map(annexThemes.map((theme, index) => [theme.key, index]))
const validTitle = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && !value.includes('\0') && [...value.trim()].length <= 250

export function normalizeControlCode(value: unknown): string {
  if (typeof value !== 'string' || !codePattern.test(value.trim()))
    throw new BadRequestException(
      'Mã kiểm soát phải gồm 1–80 ký tự chữ Latin không dấu, số, dấu chấm, gạch dưới hoặc gạch ngang và bắt đầu bằng chữ hoặc số',
    )
  return value.trim().toUpperCase()
}

export function requiredControlTitle(value: unknown): string {
  if (!validTitle(value)) throw new BadRequestException('Tên kiểm soát phải có từ 1 đến 250 ký tự hợp lệ')
  return value.trim()
}

export function orderCatalogue<T extends ControlMetadata>(controls: T[]): T[] {
  return [...controls].sort(
    (a, b) =>
      themeOrder.get(a.theme)! - themeOrder.get(b.theme)! ||
      a.sortOrder - b.sortOrder ||
      a.code.localeCompare(b.code, 'en'),
  )
}

export function nextControlSortOrder(controls: ControlMetadata[], theme: ComplianceControlTheme): number {
  return (
    controls.reduce(
      (maximum, control) => (control.theme === theme ? Math.max(maximum, control.sortOrder) : maximum),
      -1,
    ) + 1
  )
}

const controlSelect = {
  id: true,
  code: true,
  theme: true,
  title: true,
  titleVi: true,
  sortOrder: true,
  revision: true,
  evidenceModuleKey: true,
  evidenceDescription: true,
} satisfies Prisma.ComplianceControlSelect

export function presentControl(
  row: Prisma.ComplianceControlGetPayload<{ select: typeof controlSelect }>,
): CatalogueControl {
  const { id, code, theme, title, titleVi, sortOrder, revision } = row
  return { id, code, theme, title, titleVi, sortOrder, revision, evidenceSource: resolveEvidenceSource(row) }
}

export async function readCatalogue(tx: Prisma.TransactionClient): Promise<CatalogueControl[]> {
  const rows = await tx.complianceControl.findMany({ select: controlSelect })
  return orderCatalogue(rows.map(presentControl))
}

export async function lockControlCatalogue(tx: Prisma.TransactionClient, mode: 'shared' | 'exclusive'): Promise<void> {
  // Select an integer, not PostgreSQL's void return type. The two-int namespace
  // is deliberately distinct from the existing one-bigint SoA issue lock.
  if (mode === 'exclusive') await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(27001, 20221205)`
  else await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(27001, 20221205)`
}

export type RecordPermissions = {
  canEdit: boolean
  canDelete: boolean
  editReason?: string
  deleteReason?: string
}

export const catalogueReadOnly = () => process.env.COMPLIANCE_CATALOGUE_READ_ONLY === 'true'

export function catalogueCreatePermissions(actor: { role: string }) {
  const createReason =
    actor.role !== 'ADMIN'
      ? 'Chỉ Admin được quản trị danh mục kiểm soát'
      : catalogueReadOnly()
        ? 'Danh mục kiểm soát đang ở chế độ chỉ đọc'
        : undefined
  return { canCreate: !createReason, ...(createReason ? { createReason } : {}) }
}

export function controlPermissions(actor: { role: string }, references: ControlReferences): RecordPermissions {
  const editReason = catalogueCreatePermissions(actor).createReason
  const deleteReason =
    editReason || (references.total > 0 ? 'Kiểm soát đang được hồ sơ nghiệp vụ tham chiếu' : undefined)
  return {
    canEdit: !editReason,
    canDelete: !deleteReason,
    ...(editReason ? { editReason } : {}),
    ...(deleteReason ? { deleteReason } : {}),
  }
}

/** Aggregate by code, then scan immutable history in bounded keyset batches. */
export async function readControlReferences(
  tx: Prisma.TransactionClient,
  codes: string[],
): Promise<Map<string, ControlReferences>> {
  const result = new Map(
    codes.map(code => [code, { soaEntries: 0, soaSnapshots: 0, documents: 0, riskControls: 0, total: 0 }]),
  )
  if (!codes.length) return result
  const [entries, documents, risks] = await Promise.all([
    tx.soaEntry.groupBy({ by: ['controlCode'], where: { controlCode: { in: codes } }, _count: { _all: true } }),
    tx.complianceDocumentControl.groupBy({
      by: ['controlCode'],
      where: { controlCode: { in: codes } },
      _count: { _all: true },
    }),
    tx.riskControl.groupBy({ by: ['controlCode'], where: { controlCode: { in: codes } }, _count: { _all: true } }),
  ])
  for (const entry of entries) result.get(entry.controlCode)!.soaEntries = entry._count._all
  for (const document of documents) result.get(document.controlCode)!.documents = document._count._all
  for (const risk of risks) if (risk.controlCode !== null) result.get(risk.controlCode)!.riskControls = risk._count._all
  let after: string | undefined
  while (true) {
    const versions = await tx.soaVersion.findMany({
      where: { status: { in: ['ISSUED', 'SUPERSEDED'] }, ...(after ? { id: { gt: after } } : {}) },
      select: { id: true, catalogueSnapshot: true },
      orderBy: { id: 'asc' },
      take: 50,
    })
    for (const version of versions) {
      const snapshot = parseCatalogueSnapshot(version.catalogueSnapshot)
      if (!snapshot.controls.length) throw new ServiceUnavailableException('Snapshot danh mục SoA không hợp lệ')
      for (const control of snapshot.controls) {
        const refs = result.get(control.code)
        if (refs) refs.soaSnapshots++
      }
    }
    if (versions.length < 50) break
    after = versions[versions.length - 1].id
  }
  for (const refs of result.values())
    refs.total = refs.soaEntries + refs.soaSnapshots + refs.documents + refs.riskControls
  return result
}

const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function parseCatalogueSnapshot(value: Prisma.JsonValue | null): CatalogueSnapshot {
  const invalid = (): never => {
    throw new ServiceUnavailableException(
      'Bản chụp danh mục lịch sử thiếu hoặc không hợp lệ. Vui lòng liên hệ quản trị viên.',
    )
  }
  if (
    !record(value) ||
    (value.version !== 1 && value.version !== 2) ||
    !record(value.provenance) ||
    !['RUNTIME', 'MIGRATION_STATIC_20261205'].includes(String(value.provenance.source)) ||
    typeof value.provenance.capturedAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.provenance.capturedAt) ||
    !Number.isFinite(Date.parse(value.provenance.capturedAt)) ||
    !Array.isArray(value.themes) ||
    value.themes.length !== 4 ||
    !Array.isArray(value.controls)
  )
    return invalid()
  const themes = new Set<string>()
  for (const theme of value.themes) {
    if (
      !record(theme) ||
      !themeOrder.has(theme.key as ComplianceControlTheme) ||
      themes.has(String(theme.key)) ||
      !['clause', 'name', 'nameVi'].every(
        field => typeof theme[field] === 'string' && String(theme[field]).trim().length > 0,
      )
    )
      return invalid()
    themes.add(String(theme.key))
  }
  const codes = new Set<string>()
  const ids = new Set<string>()
  for (const control of value.controls) {
    if (
      !record(control) ||
      typeof control.id !== 'string' ||
      !uuidPattern.test(control.id) ||
      ids.has(control.id) ||
      typeof control.code !== 'string' ||
      !codePattern.test(control.code) ||
      control.code !== control.code.toUpperCase() ||
      codes.has(control.code) ||
      !themeOrder.has(control.theme as ComplianceControlTheme) ||
      !validTitle(control.title) ||
      !validTitle(control.titleVi) ||
      !Number.isSafeInteger(control.sortOrder) ||
      Number(control.sortOrder) < 0 ||
      !Number.isSafeInteger(control.revision) ||
      Number(control.revision) < 1 ||
      (value.version === 2 && !validHistoricalSource(control.evidenceSource))
    )
      return invalid()
    codes.add(control.code)
    ids.add(control.id)
  }
  return structuredClone(value) as CatalogueSnapshot
}

export function captureCatalogueSnapshot(controls: CatalogueControl[], capturedAt = new Date()): CatalogueSnapshotV2 {
  return parseCatalogueSnapshot({
    version: 2,
    provenance: { source: 'RUNTIME', capturedAt: capturedAt.toISOString() },
    themes: structuredClone(annexThemes),
    controls: controls.map(({ id, code, theme, title, titleVi, sortOrder, revision, evidenceSource }) => ({
      id,
      code,
      theme,
      title,
      titleVi,
      sortOrder,
      revision,
      evidenceSource,
    })),
  }) as CatalogueSnapshotV2
}
