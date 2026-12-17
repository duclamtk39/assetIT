import { annexControls, annexThemes, evidenceSources } from '../../../../api/src/modules/compliance/annex-a'
import { ApiError } from '../../services/api-client'
import { controlTheme, controlTitle, normalizeControlCode } from './compliance-form'
import { evidenceModules, sourceInput } from './evidence-links'
import type {
  CatalogueSnapshot,
  CatalogueControl,
  EvidenceSourceInput,
  ComplianceDocument,
  ControlDetail,
  ControlMetadata,
  ControlReferences,
  DocumentFile,
  DocumentType,
  Implementation,
  RecordPermissions,
  SoaDecision,
  SoaDetail,
} from './types'

type Body = {
  code?: string
  titleVi?: string
  theme?: string
  expectedRevision?: number
  evidenceSource?: EvidenceSourceInput | null
  expectedControlLinksRevision?: number
  documentCode?: string
  title?: string
  type?: DocumentType
  version?: string
  scope?: string
  note?: string | null
  summary?: string | null
  ownerId?: string
  departmentId?: string | null
  issuedAt?: string | null
  effectiveFrom?: string | null
  nextReviewAt?: string | null
  controlCodes?: string[]
  cloneFromId?: string
  decision?: SoaDecision
  justification?: string
  implementation?: Implementation
  implementationNote?: string | null
  supersedesId?: string
}

/** Each instance owns only in-memory demo records. It never uses fetch or the real API. */
export function createComplianceDemo({
  admin: initialAdmin = true,
  complianceAccess: initialAccess = true,
  getRiskReferenceCount = () => 0,
}: { admin?: boolean; complianceAccess?: boolean; getRiskReferenceCount?: (code: string) => number } = {}) {
  let admin = initialAdmin
  let complianceAccess = initialAccess
  const controls: CatalogueControl[] = annexControls.map((control, sortOrder) => ({
    ...control,
    id: crypto.randomUUID(),
    sortOrder,
    revision: 1,
    evidenceSource: evidenceSources[control.code]
      ? {
          ...evidenceModules.find(module => module.route === evidenceSources[control.code].route)!,
          description: evidenceSources[control.code].description,
        }
      : null,
  }))
  const owner = { id: 'demo-owner', fullName: 'Quản trị minh họa' }
  const department = { id: 'demo-department', name: 'Công nghệ thông tin (demo)' }
  const versions: SoaDetail[] = []
  const documents: ComplianceDocument[] = []
  const supersedes = new Map<string, string>()
  const bytes = new Map<string, { blob: Blob; url?: string }>()
  const id = () => crypto.randomUUID()
  const clone = <T>(value: T): T => structuredClone(value)
  const fail = (status: number, message: string): never => {
    throw new ApiError(status, 'DEMO', message)
  }
  const authorize = () => {
    if (!admin && !complianceAccess) fail(403, 'Bạn không có quyền truy cập ISO.')
  }
  const authorizeControlWrite = () => {
    authorize()
    if (!admin) fail(403, 'Chỉ Admin được sửa danh mục kiểm soát.')
  }
  const catalogue = () =>
    [...controls].sort(
      (a, b) =>
        annexThemes.findIndex(theme => theme.key === a.theme) - annexThemes.findIndex(theme => theme.key === b.theme) ||
        a.sortOrder - b.sortOrder ||
        a.code.localeCompare(b.code),
    )
  const appendOrder = (theme: ControlMetadata['theme']) =>
    Math.max(-1, ...controls.filter(item => item.theme === theme).map(item => item.sortOrder)) + 1
  const snapshot = (items: CatalogueControl[]): CatalogueSnapshot =>
    clone({
      version: 2,
      provenance: { source: 'RUNTIME', capturedAt: new Date().toISOString() },
      themes: annexThemes,
      controls: items,
    })
  const references = (code: string): ControlReferences => {
    const counts = {
      soaEntries: versions.reduce(
        (count, version) => count + version.entries.filter(item => item.code === code && item.entry).length,
        0,
      ),
      soaSnapshots: versions.filter(
        version => version.status !== 'DRAFT' && version.catalogueSnapshot?.controls.some(item => item.code === code),
      ).length,
      documents: documents.filter(document => document.controls.some(item => item.controlCode === code)).length,
      riskControls: getRiskReferenceCount(code),
    }
    return { ...counts, total: Object.values(counts).reduce((sum, count) => sum + count, 0) }
  }
  const controlView = (item: CatalogueControl): ControlDetail => {
    const refs = references(item.code)
    return {
      ...item,
      references: refs,
      evidenceSource: item.evidenceSource,
      permissions: {
        canEdit: admin,
        canDelete: admin && refs.total === 0,
        ...(!admin
          ? { editReason: 'Chỉ Admin được sửa.', deleteReason: 'Chỉ Admin được xóa.' }
          : refs.total
            ? { deleteReason: 'Kiểm soát đang được tham chiếu.' }
            : {}),
      },
    }
  }
  const controlValues = (body: Body, record?: CatalogueControl) => {
    const allowed = record
      ? ['theme', 'title', 'titleVi', 'expectedRevision', 'evidenceSource']
      : ['code', 'theme', 'title', 'titleVi', 'evidenceSource']
    if (Object.keys(body).some(key => !allowed.includes(key)))
      fail(400, 'Trường kiểm soát không hợp lệ; mã không được thay đổi.')
    try {
      return {
        evidenceSource:
          body.evidenceSource === undefined && record
            ? record.evidenceSource
            : (() => {
                const input = sourceInput(body.evidenceSource ?? null)
                return input
                  ? {
                      ...evidenceModules.find(module => module.moduleKey === input.moduleKey)!,
                      description: input.description,
                    }
                  : null
              })(),
        code: record ? record.code : normalizeControlCode(body.code),
        theme: controlTheme(body.theme === undefined && record ? record.theme : body.theme),
        title: controlTitle(body.title === undefined && record ? record.title : body.title),
        titleVi: controlTitle(body.titleVi === undefined && record ? record.titleVi : body.titleVi),
      }
    } catch (error) {
      return fail(400, error instanceof Error ? error.message : 'Thông tin kiểm soát không hợp lệ.')
    }
  }
  const expectedRevision = (value: unknown): number => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1)
      fail(400, 'expectedRevision phải là số nguyên dương.')
    return value as number
  }
  const liveEntries = (record: SoaDetail) =>
    catalogue().map(control => ({
      ...control,
      evidenceSource: control.evidenceSource,
      entry: record.entries.find(item => item.code === control.code)?.entry || null,
    }))
  const captureDocument = (record: ComplianceDocument) => {
    if (record.status === 'DRAFT')
      record.catalogueSnapshot = snapshot(
        catalogue().filter(item => record.controls.some(link => link.controlCode === item.code)),
      )
    else if (!record.catalogueSnapshot) fail(503, 'Snapshot tài liệu không hợp lệ.')
  }
  const required = (body: Body, keys: (keyof Body)[]) => {
    for (const key of keys) {
      const value = body[key]
      if (value !== undefined && (typeof value !== 'string' || !value.trim()))
        fail(400, 'Thông tin bắt buộc không được để trống.')
    }
  }
  const documentValues = (body: Body, record?: ComplianceDocument) => {
    required(body, ['title', 'version', 'ownerId'])
    if (
      body.controlCodes !== undefined &&
      (!Array.isArray(body.controlCodes) ||
        body.controlCodes.length > 1000 ||
        body.controlCodes.some(code => !controls.some(control => control.code === code)))
    )
      fail(400, 'Mã kiểm soát không tồn tại.')
    for (const key of ['issuedAt', 'effectiveFrom', 'nextReviewAt'] as const) {
      const value = body[key]
      if (value != null && (!value || Number.isNaN(Date.parse(value)))) fail(400, 'Ngày không hợp lệ.')
    }
    const effective = body.effectiveFrom === undefined ? record?.effectiveFrom : body.effectiveFrom
    const review = body.nextReviewAt === undefined ? record?.nextReviewAt : body.nextReviewAt
    if (effective && review && new Date(review) < new Date(effective))
      fail(400, 'Ngày soát xét không được trước ngày hiệu lực.')
  }
  const permissions = (status: string, referenced = false): RecordPermissions => ({
    canEdit: (admin || complianceAccess) && status === 'DRAFT',
    canDelete: admin && status === 'DRAFT' && !referenced,
    ...(status !== 'DRAFT' ? { editReason: 'Chỉ sửa được bản nháp. Hãy tạo phiên bản mới.' } : {}),
    ...(!admin
      ? { deleteReason: 'Chỉ Admin được xóa.' }
      : status !== 'DRAFT'
        ? { deleteReason: 'Chỉ xóa được bản nháp.' }
        : referenced
          ? { deleteReason: 'Tài liệu đang được phiên bản khác tham chiếu.' }
          : {}),
  })
  const documentView = (record: ComplianceDocument) => ({
    ...record,
    permissions: permissions(record.status, [...supersedes.values()].includes(record.id)),
    controlMetadata:
      record.status === 'DRAFT'
        ? catalogue().filter(item => record.controls.some(link => link.controlCode === item.code))
        : record.catalogueSnapshot?.controls || fail(503, 'Snapshot tài liệu không hợp lệ.'),
  })
  const versionView = (record: SoaDetail) => ({
    ...record,
    entries: record.status === 'DRAFT' ? liveEntries(record) : record.entries,
    themes:
      record.status === 'DRAFT'
        ? clone(annexThemes)
        : record.catalogueSnapshot?.themes || fail(503, 'Snapshot SoA không hợp lệ.'),
    _count: {
      entries: (record.status === 'DRAFT' ? liveEntries(record) : record.entries).filter(item => item.entry).length,
    },
    permissions: permissions(record.status),
  })
  const findSoa = (recordId: string) =>
    versions.find(item => item.id === recordId) || fail(404, 'Không tìm thấy phiên bản SoA.')
  const findDocument = (recordId: string) =>
    documents.find(item => item.id === recordId) || fail(404, 'Không tìm thấy tài liệu.')
  const draft = (record: { status: string }) => {
    if (record.status !== 'DRAFT') fail(400, 'Chỉ thay đổi được bản nháp. Hãy tạo phiên bản mới.')
  }
  const mayDelete = (record: { status: string }) => {
    if (!admin) fail(403, 'Chỉ Admin được xóa.')
    draft(record)
  }
  const newSoa = (body: Body): SoaDetail => {
    if (!body.version?.trim() || !body.scope?.trim()) fail(400, 'Phiên bản và phạm vi không được để trống.')
    if (versions.some(item => item.version === body.version!.trim())) fail(409, 'Phiên bản SoA đã tồn tại.')
    const source = body.cloneFromId ? findSoa(body.cloneFromId) : undefined
    const record: SoaDetail = {
      id: id(),
      version: body.version!.trim(),
      scope: body.scope!.trim(),
      note: body.note || null,
      status: 'DRAFT',
      issuedAt: null,
      approvedAt: null,
      creator: owner,
      themes: clone(annexThemes),
      catalogueSnapshot: null,
      entries: catalogue().map(control => ({
        ...control,
        evidenceSource: control.evidenceSource,
        entry: source?.entries.find(item => item.code === control.code)?.entry
          ? { ...clone(source.entries.find(item => item.code === control.code)!.entry!), id: id() }
          : null,
      })),
    }
    versions.unshift(record)
    return record
  }
  const newDocument = (body: Body): ComplianceDocument => {
    documentValues(body)
    if (body.supersedesId) findDocument(body.supersedesId)
    const code = body.documentCode?.trim().toUpperCase()
    if (!code || !body.title?.trim() || !body.ownerId || !body.version?.trim()) fail(400, 'Thiếu thông tin bắt buộc.')
    if (documents.some(item => item.documentCode === code)) fail(409, 'Mã tài liệu đã tồn tại.')
    const record: ComplianceDocument = {
      id: id(),
      documentCode: code!,
      title: body.title!.trim(),
      type: body.type || 'PROCEDURE',
      version: body.version!.trim(),
      summary: body.summary || null,
      status: 'DRAFT',
      ownerId: body.ownerId,
      owner: { ...owner, id: body.ownerId! },
      departmentId: body.departmentId || null,
      department: body.departmentId ? { ...department, id: body.departmentId } : null,
      issuedAt: body.issuedAt || null,
      effectiveFrom: body.effectiveFrom || null,
      nextReviewAt: body.nextReviewAt || null,
      approvedAt: null,
      catalogueSnapshot: null,
      controlLinksRevision: 1,
      controls: [...new Set(body.controlCodes || [])].map(controlCode => ({ controlCode })),
      files: [],
    }
    if (body.supersedesId) supersedes.set(record.id, body.supersedesId)
    documents.unshift(record)
    return record
  }
  const removeBytes = (fileId: string) => {
    const stored = bytes.get(fileId)
    if (stored?.url) URL.revokeObjectURL(stored.url)
    bytes.delete(fileId)
  }
  const addFile = async (record: ComplianceDocument, blob: Blob, name: string) => {
    const checksum = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
    const file: DocumentFile = {
      id: id(),
      originalName: name,
      mimeType: blob.type || 'text/plain',
      fileSize: blob.size,
      checksumSha256: Array.from(new Uint8Array(checksum), value => value.toString(16).padStart(2, '0')).join(''),
      createdAt: new Date().toISOString(),
      uploader: owner,
    }
    bytes.set(file.id, { blob })
    record.files.push(file)
    return file
  }
  const seed = newSoa({ version: '1.0-demo', scope: 'Phạm vi ISMS minh họa — dữ liệu trong bộ nhớ' })
  seed.entries[0].entry = {
    id: id(),
    controlCode: seed.entries[0].code,
    decision: 'APPLICABLE',
    justification: 'Quyết định minh họa.',
    implementation: 'PLANNED',
    implementationNote: null,
  }
  const seedDraft = newDocument({
    documentCode: 'DEMO-QT-01',
    title: 'Quy trình minh họa',
    type: 'PROCEDURE',
    version: '1.0',
    ownerId: owner.id,
    departmentId: department.id,
    controlCodes: ['A.5.1'],
  })
  const seedIssued = newDocument({
    documentCode: 'DEMO-CS-01',
    title: 'Chính sách minh họa đã ban hành',
    type: 'POLICY',
    version: '1.0',
    ownerId: owner.id,
    controlCodes: ['A.5.1', 'A.8.15'],
    effectiveFrom: '2026-12-01',
  })
  captureDocument(seedIssued)
  seedIssued.status = 'ISSUED'
  seedIssued.issuedAt = '2026-12-01'
  const ready = Promise.all([
    addFile(seedDraft, new Blob(['AssetFlow demo draft\n'], { type: 'text/plain' }), 'quy-trinh-demo.txt'),
    addFile(seedIssued, new Blob(['AssetFlow demo issued\n'], { type: 'text/plain' }), 'chinh-sach-demo.txt'),
  ])

  const request = async <T>(method: string, path: string, value?: unknown): Promise<T> => {
    await ready
    authorize()
    const body = (value || {}) as Body
    const url = new URL(path, 'https://demo.invalid')
    const parts = url.pathname.split('/').filter(Boolean)
    let result: unknown
    const current = versions.find(item => item.status === 'ISSUED')
    if (method === 'GET' && path === '/compliance/operators') result = [owner]
    else if (method === 'GET' && path === '/departments') result = [department]
    else if (method === 'GET' && url.pathname === '/compliance/controls')
      result = {
        standard: 'ISO/IEC 27001:2022',
        permissions: { canCreate: admin, ...(!admin ? { createReason: 'Chỉ Admin được thêm kiểm soát.' } : {}) },
        themes: annexThemes,
        soa: current
          ? { id: current.id, version: current.version, issuedAt: current.issuedAt, status: current.status }
          : null,
        controls: catalogue().map(control => {
          const entry = current?.entries.find(item => item.code === control.code)?.entry
          return {
            ...controlView(control),
            decision: entry?.decision || null,
            justification: entry?.justification || null,
            implementation: entry?.implementation || null,
            evidenceSource: control.evidenceSource,
            documents: documents
              .filter(
                record =>
                  ['DRAFT', 'ISSUED'].includes(record.status) &&
                  record.controls.some(item => item.controlCode === control.code),
              )
              .map(({ id: documentId, documentCode, title, status }) => ({
                id: documentId,
                documentCode,
                title,
                status,
              })),
          }
        }),
      }
    else if (parts[0] === 'compliance' && parts[1] === 'controls') {
      if (!parts[2]) {
        if (method === 'POST') {
          authorizeControlWrite()
          const values = controlValues(body)
          if (controls.some(item => item.code === values.code)) fail(409, 'Mã kiểm soát đã tồn tại.')
          const created = { ...values, id: crypto.randomUUID(), revision: 1, sortOrder: appendOrder(values.theme) }
          controls.push(created)
          result = controlView(created)
        }
      } else {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(parts[2]))
          fail(400, 'UUID không hợp lệ.')
        const item = controls.find(control => control.id === parts[2]) || fail(404, 'Không tìm thấy kiểm soát.')
        if (parts[3] === 'evidence' && method === 'GET') {
          const page = Number(url.searchParams.get('page') || 1)
          const limit = Number(url.searchParams.get('limit') || 20)
          if (
            !Number.isInteger(page) ||
            page < 1 ||
            page > 21474836 ||
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > 100
          )
            fail(400, 'Phân trang không hợp lệ.')
          const linked = documents
            .filter(doc => doc.controls.some(link => link.controlCode === item.code))
            .sort((a, b) => a.documentCode.localeCompare(b.documentCode) || a.id.localeCompare(b.id))
          result = {
            control: item,
            modules: evidenceModules,
            permissions: {
              canEditSource: admin,
              ...(!admin ? { editSourceReason: 'Chỉ Admin được sửa nguồn.' } : {}),
              canManageDocuments: true,
            },
            documents: {
              data: linked.slice((page - 1) * limit, page * limit).map(doc => ({
                id: doc.id,
                documentCode: doc.documentCode,
                title: doc.title,
                status: doc.status,
                fileCount: doc.files.length,
                permissions: permissions(doc.status, [...supersedes.values()].includes(doc.id)),
              })),
              total: linked.length,
              page,
              limit,
            },
          }
        } else if (parts[3] === 'documents' && ['PUT', 'DELETE'].includes(method)) {
          const record = findDocument(parts[4])
          draft(record)
          const exists = record.controls.some(link => link.controlCode === item.code)
          const linked = method === 'PUT'
          if (exists !== linked) {
            if (linked && record.controls.length >= 1000)
              fail(400, 'Tài liệu chỉ được liên kết tối đa 1.000 kiểm soát.')
            record.controls = linked
              ? [...record.controls, { controlCode: item.code }]
              : record.controls.filter(link => link.controlCode !== item.code)
            record.controlLinksRevision++
          }
          result = { documentId: record.id, linked, controlLinksRevision: record.controlLinksRevision }
        } else if (method === 'GET') result = controlView(item)
        else if (method === 'PATCH' || method === 'DELETE') {
          authorizeControlWrite()
          const raw = url.searchParams.get('expectedRevision')
          const revision = expectedRevision(
            method === 'PATCH' ? body.expectedRevision : raw && /^[1-9][0-9]*$/.test(raw) ? Number(raw) : undefined,
          )
          if (revision !== item.revision) fail(409, 'Revision đã thay đổi. Hãy tải lại kiểm soát.')
          if (method === 'DELETE') {
            if (references(item.code).total) fail(409, 'Kiểm soát đang được tham chiếu.')
            controls.splice(controls.indexOf(item), 1)
            result = { deleted: true }
          } else {
            const values = controlValues(body, item)
            if (
              values.title !== item.title ||
              values.titleVi !== item.titleVi ||
              values.theme !== item.theme ||
              JSON.stringify(values.evidenceSource) !== JSON.stringify(item.evidenceSource)
            ) {
              const sortOrder = values.theme === item.theme ? item.sortOrder : appendOrder(values.theme)
              Object.assign(item, values, { sortOrder, revision: item.revision + 1 })
            }
            result = controlView(item)
          }
        }
      }
    } else if (method === 'GET' && path === '/compliance/summary')
      result = {
        totalControls: controls.length,
        documentsIssued: documents.filter(item => item.status === 'ISSUED').length,
        documentsByStatus: ['DRAFT', 'ISSUED', 'SUPERSEDED', 'WITHDRAWN'].map(label => ({
          label,
          count: documents.filter(item => item.status === label).length,
        })),
        reviewDue: documents.filter(
          item => item.status === 'ISSUED' && item.nextReviewAt && new Date(item.nextReviewAt) < new Date(),
        ).length,
        soa: current
          ? {
              version: current.version,
              totalControls: current.catalogueSnapshot!.controls.length,
              issuedAt: current.issuedAt,
              applicable: current.entries.filter(item => item.entry?.decision === 'APPLICABLE').length,
              excluded: current.entries.filter(item => item.entry?.decision === 'EXCLUDED').length,
              implemented: current.entries.filter(item => item.entry?.implementation === 'IMPLEMENTED').length,
            }
          : null,
        linkedEvidence: controls.filter(
          control =>
            control.evidenceSource ||
            documents.some(
              doc =>
                ['DRAFT', 'ISSUED'].includes(doc.status) &&
                doc.controls.some(link => link.controlCode === control.code),
            ),
        ).length,
      }
    else if (parts[1] === 'soa') {
      if (!parts[2]) {
        if (method === 'GET')
          result = versions.map(record => {
            const { entries: _entries, ...rest } = versionView(record)
            return rest
          })
        else if (method === 'POST') result = versionView(newSoa(body))
      } else {
        const record = findSoa(parts[2])
        if (method === 'GET') result = versionView(record)
        else {
          if (method === 'DELETE') mayDelete(record)
          else draft(record)
          record.entries = liveEntries(record)
          if (parts[3] === 'entries') {
            const item =
              record.entries.find(entry => entry.code === parts[4]) || fail(400, 'Mã kiểm soát không tồn tại.')
            if (
              method !== 'DELETE' &&
              (!body.justification?.trim() || !['APPLICABLE', 'EXCLUDED'].includes(body.decision || ''))
            )
              fail(400, 'Quyết định và lý do không được để trống.')
            if (method === 'DELETE') item.entry = null
            else
              item.entry = {
                id: item.entry?.id || id(),
                controlCode: item.code,
                decision: body.decision!,
                justification: body.justification!.trim(),
                implementation: body.implementation || 'NOT_STARTED',
                implementationNote: body.implementationNote ?? item.entry?.implementationNote ?? null,
              }
          } else if (parts[3] === 'issue') {
            if (!record.entries.length) fail(400, 'Danh mục phải có ít nhất một kiểm soát.')
            const missing = record.entries.filter(
              item => !item.entry?.decision || !item.entry.justification.trim(),
            ).length
            if (missing)
              fail(400, `Còn ${missing} kiểm soát chưa có quyết định trong ${record.entries.length} kiểm soát.`)
            record.catalogueSnapshot = snapshot(catalogue())
            record.themes = clone(record.catalogueSnapshot.themes)
            if (current) current.status = 'SUPERSEDED'
            record.status = 'ISSUED'
            record.issuedAt = body.issuedAt || new Date().toISOString()
            record.note = body.note || null
          } else if (method === 'DELETE') versions.splice(versions.indexOf(record), 1)
          else {
            required(body, ['version', 'scope'])
            if (body.version && versions.some(item => item.id !== record.id && item.version === body.version!.trim()))
              fail(409, 'Phiên bản SoA đã tồn tại.')
            if (body.version !== undefined) record.version = body.version.trim()
            if (body.scope !== undefined) record.scope = body.scope.trim()
            if (body.note !== undefined) record.note = body.note
          }
          result = method === 'DELETE' ? { deleted: true } : versionView(record)
        }
      }
    } else if (parts[1] === 'documents') {
      if (!parts[2]) {
        if (method === 'POST') result = documentView(newDocument(body))
        else {
          const term = url.searchParams.get('search')?.toLowerCase() || ''
          const filtered = documents.filter(
            item =>
              (!term || `${item.documentCode} ${item.title} ${item.summary || ''}`.toLowerCase().includes(term)) &&
              (!url.searchParams.get('status') || item.status === url.searchParams.get('status')) &&
              (!url.searchParams.get('type') || item.type === url.searchParams.get('type')) &&
              (!url.searchParams.get('controlCode') ||
                item.controls.some(link => link.controlCode === url.searchParams.get('controlCode'))) &&
              (!url.searchParams.get('reviewDue') ||
                (item.status === 'ISSUED' && item.nextReviewAt && new Date(item.nextReviewAt) < new Date())),
          )
          const page = Number(url.searchParams.get('page') || 1)
          const limit = Number(url.searchParams.get('limit') || 100)
          if (!Number.isInteger(page) || page < 1 || !Number.isInteger(limit) || limit < 1 || limit > 100)
            fail(400, 'Phân trang không hợp lệ.')
          result = {
            data: filtered.slice((page - 1) * limit, page * limit).map(documentView),
            total: filtered.length,
            page,
            limit,
          }
        }
      } else {
        const record = findDocument(parts[2])
        if (method === 'GET') result = documentView(record)
        else if (method === 'DELETE') {
          mayDelete(record)
          if ([...supersedes.values()].includes(record.id)) fail(409, 'Tài liệu đang được phiên bản khác tham chiếu.')
          record.files.forEach(file => removeBytes(file.id))
          documents.splice(documents.indexOf(record), 1)
          supersedes.delete(record.id)
          result = { deleted: true }
        } else if (parts[3] === 'withdraw') {
          if (record.status === 'WITHDRAWN') fail(400, 'Tài liệu đã được thu hồi.')
          captureDocument(record)
          record.status = 'WITHDRAWN'
          result = documentView(record)
        } else {
          draft(record)
          if (parts[3] === 'issue') {
            if (!record.files.length) fail(400, 'Phải đính kèm tệp trước khi ban hành.')
            documentValues(body, record)
            const previousId = supersedes.get(record.id)
            if (previousId) {
              const previous = findDocument(previousId)
              captureDocument(previous)
              previous.status = 'SUPERSEDED'
            }
            captureDocument(record)
            if (body.nextReviewAt !== undefined) record.nextReviewAt = body.nextReviewAt
            record.status = 'ISSUED'
            record.effectiveFrom = body.effectiveFrom || new Date().toISOString()
            record.issuedAt = new Date().toISOString()
          } else {
            documentValues(body, record)
            if (body.controlCodes !== undefined) {
              if (
                !Number.isInteger(body.expectedControlLinksRevision) ||
                Number(body.expectedControlLinksRevision) < 1 ||
                Number(body.expectedControlLinksRevision) > 2147483647
              )
                fail(400, 'expectedControlLinksRevision phải là số nguyên dương.')
              if (body.expectedControlLinksRevision !== record.controlLinksRevision)
                fail(409, 'Liên kết kiểm soát đã thay đổi. Hãy đối chiếu và tải lại tài liệu.')
            }
            if (body.title !== undefined) record.title = body.title.trim()
            if (body.type !== undefined) record.type = body.type
            if (body.version !== undefined) record.version = body.version.trim()
            if (body.summary !== undefined) record.summary = body.summary
            if (body.ownerId !== undefined) {
              record.ownerId = body.ownerId
              record.owner = { ...owner, id: body.ownerId }
            }
            if (body.departmentId !== undefined) {
              record.departmentId = body.departmentId
              record.department = body.departmentId ? { ...department, id: body.departmentId } : null
            }
            if (body.issuedAt !== undefined) record.issuedAt = body.issuedAt
            if (body.effectiveFrom !== undefined) record.effectiveFrom = body.effectiveFrom
            if (body.nextReviewAt !== undefined) record.nextReviewAt = body.nextReviewAt
            if (body.controlCodes !== undefined) {
              const codes = [...new Set(body.controlCodes)]
              if (
                codes.length !== record.controls.length ||
                record.controls.some(link => !codes.includes(link.controlCode))
              ) {
                record.controls = codes.map(controlCode => ({ controlCode }))
                record.controlLinksRevision++
              }
            }
          }
          result = documentView(record)
        }
      }
    } else if (method === 'DELETE' && parts[1] === 'files') {
      const record =
        documents.find(item => item.files.some(file => file.id === parts[2])) || fail(404, 'Không tìm thấy tệp.')
      draft(record)
      record.files = record.files.filter(file => file.id !== parts[2])
      removeBytes(parts[2])
      result = { deleted: true }
    }
    if (result === undefined) fail(404, 'Thao tác demo không được hỗ trợ.')
    return clone(result) as T
  }
  return {
    setActor: (actor: { admin: boolean; complianceAccess: boolean }) => {
      admin = actor.admin
      complianceAccess = actor.complianceAccess
    },
    get: <T>(path: string) => request<T>('GET', path),
    post: <T>(path: string, body?: unknown) => request<T>('POST', path, body),
    patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body),
    put: <T>(path: string) => request<T>('PUT', path),
    delete: <T>(path: string) => request<T>('DELETE', path),
    upload: async <T>(path: string, file: File): Promise<T> => {
      await ready
      authorize()
      const record = findDocument(path.split('/')[3])
      draft(record)
      if (file.size > 25 * 1024 * 1024) fail(400, 'Tệp vượt giới hạn 25 MB.')
      return clone(await addFile(record, file, file.name)) as T
    },
    fileUrl: (fileId: string) => {
      authorize()
      const stored = bytes.get(fileId)
      if (!stored) return ''
      stored.url ||= URL.createObjectURL(stored.blob)
      return stored.url
    },
  }
}
