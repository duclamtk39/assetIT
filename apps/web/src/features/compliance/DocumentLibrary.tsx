import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, Download, FileText, Pencil, Plus, Search, Trash2, Upload, X } from 'lucide-react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ApiError } from '../../services/api-client'
import { controlRoute, documentRoute, parseControlLink, parseDocumentLink } from './evidence-links'
import { complianceApi as api } from './compliance-api'
import { documentForm, documentPayload, permissionsFor } from './compliance-form'
import { DeleteConfirm } from './DeleteConfirm'
import { SourceReference } from './EvidenceDialog'
import { env } from '../../config/env'
import {
  ComplianceDocument,
  ComplianceSummary,
  Catalogue,
  ControlDetail,
  DocumentFile,
  DocumentStatus,
  DocumentType,
  Lookup,
  documentStatusLabels,
  documentTypeLabels,
  fileSize,
  viDate,
} from './types'

const message = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Không thể kết nối dịch vụ hồ sơ tuân thủ.'

/**
 * ISO/IEC 27001:2022 §7.5 — documented information under version control.
 *
 * A document is a draft until it is issued, and issuing requires at least one attached file, because
 * a controlled document with nothing attached is not evidence of anything. Issued and withdrawn
 * records become read-only so what was shown to an auditor cannot be edited afterwards.
 */
export function DocumentLibrary({ role }: { role: string }) {
  const location = useLocation()
  const navigate = useNavigate()
  const [returnControlId, setReturnControlId] = useState<string>()
  const [preselectedCode, setPreselectedCode] = useState<string>()
  const [linkError, setLinkError] = useState('')
  const listRequest = useRef(0)
  const currentLocation = useRef(location.key)
  currentLocation.current = location.key
  const mounted = useRef(false)
  const [routeRetry, setRouteRetry] = useState(0)
  const [documents, setDocuments] = useState<ComplianceDocument[]>([])
  const [summary, setSummary] = useState<ComplianceSummary>()
  const [catalogue, setCatalogue] = useState<Catalogue>()
  const [operators, setOperators] = useState<Lookup[]>([])
  const [departments, setDepartments] = useState<Lookup[]>([])
  const [query, setQuery] = useState('')
  const [type, setType] = useState('')
  const [status, setStatus] = useState('')
  const [reviewDue, setReviewDue] = useState(false)
  const [selected, setSelected] = useState<ComplianceDocument>()
  const [creating, setCreating] = useState(false)
  const [editing, setEditing] = useState<ComplianceDocument>()
  const [deleting, setDeleting] = useState<ComplianceDocument>()
  const [preparing, setPreparing] = useState<string>()
  const detailRequest = useRef(0)
  const lookupRequest = useRef(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = async () => {
    const request = ++listRequest.current
    setLoading(true)
    try {
      const params = new URLSearchParams({ page: '1', limit: '100' })
      if (query.trim()) params.set('search', query.trim())
      if (type) params.set('type', type)
      if (status) params.set('status', status)
      if (reviewDue) params.set('reviewDue', 'true')
      const [list, sum] = await Promise.all([
        api.get<{ data: ComplianceDocument[] }>('/compliance/documents?' + params),
        api.get<ComplianceSummary>('/compliance/summary'),
      ])
      if (request !== listRequest.current) return
      setDocuments(list.data)
      setSummary(sum)
      setError('')
    } catch (reason) {
      if (request === listRequest.current) setError(message(reason))
    } finally {
      if (request === listRequest.current) setLoading(false)
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 250 : 0)
    return () => {
      clearTimeout(timer)
      ++listRequest.current
    }
  }, [query, type, status, reviewDue])

  const loadLookups = async () => {
    const request = ++lookupRequest.current
    try {
      const [cat, users, units] = await Promise.all([
        api.get<Catalogue>('/compliance/controls'),
        api.get<Lookup[]>('/compliance/operators'),
        api.get<Lookup[]>('/departments'),
      ])
      if (request !== lookupRequest.current) return undefined
      setCatalogue(cat)
      setOperators(users)
      setDepartments(units)
      return cat
    } catch (reason) {
      if (request === lookupRequest.current) setError(message(reason))
      return undefined
    }
  }
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      ++lookupRequest.current
      ++detailRequest.current
    }
  }, [])

  const loadDocument = async (id: string, mode: 'view' | 'edit' | 'delete' = 'view') => {
    const request = ++detailRequest.current
    setPreparing(id)
    try {
      const [fresh, lookupsReady] = await Promise.all([
        api.get<ComplianceDocument>('/compliance/documents/' + id),
        mode === 'edit' ? loadLookups() : Promise.resolve(true),
      ])
      if (request !== detailRequest.current) return
      if (!lookupsReady) throw new Error('Không thể tải danh mục để sửa tài liệu. Hãy thử lại.')
      setSelected(fresh)
      const permissions = permissionsFor(fresh)
      if (mode === 'edit') {
        if (permissions.canEdit) setEditing(fresh)
        else setNotice(permissions.editReason || 'Tài liệu hiện chỉ được xem.')
      }
      if (mode === 'delete' && permissions.canDelete) setDeleting(fresh)
    } catch (reason) {
      if (request === detailRequest.current) setLinkError(reason instanceof Error ? reason.message : message(reason))
    } finally {
      if (request === detailRequest.current) setPreparing(undefined)
    }
  }

  useEffect(() => {
    const request = ++detailRequest.current
    ++lookupRequest.current
    setSelected(undefined)
    setEditing(undefined)
    setDeleting(undefined)
    setCreating(false)
    setPreparing(undefined)
    setPreselectedCode(undefined)
    setReturnControlId(undefined)
    setLinkError('')
    setNotice('')
    try {
      const link = parseDocumentLink(location.search)
      const controlId = parseControlLink(location.search) || undefined
      setReturnControlId(controlId)
      if (link?.mode === 'create') {
        setPreparing('new')
        void Promise.all([
          loadLookups(),
          controlId ? api.get<ControlDetail>('/compliance/controls/' + controlId) : Promise.resolve(undefined),
        ])
          .then(([cat, control]) => {
            if (request !== detailRequest.current) return
            if (!cat) throw new Error('Không thể tải danh mục để tạo tài liệu. Hãy thử lại.')
            setPreselectedCode(control?.code)
            setCreating(true)
          })
          .catch(reason => {
            if (request === detailRequest.current)
              setLinkError(reason instanceof Error ? reason.message : message(reason))
          })
          .finally(() => {
            if (request === detailRequest.current) setPreparing(undefined)
          })
      } else if (link) {
        void loadDocument(link.documentId, link.mode)
      }
    } catch (reason) {
      setLinkError(reason instanceof Error ? reason.message : message(reason))
    }
    return () => {
      ++detailRequest.current
      ++lookupRequest.current
    }
  }, [location.search, location.key, routeRetry])

  const openCreate = () => navigate(documentRoute(null, 'create', returnControlId))
  const openDocument = (id: string, mode?: 'edit' | 'delete') => {
    if (mode === 'delete') void loadDocument(id, mode)
    else navigate(documentRoute(id, mode || 'view', returnControlId))
  }
  const closeDetail = () => navigate('/compliance/documents')
  const returnToControl = returnControlId ? () => navigate(controlRoute(returnControlId)) : undefined
  const refreshSelected = async (id: string) => {
    if (!mounted.current || currentLocation.current !== location.key) return
    await loadDocument(id)
    await Promise.all([load(), loadLookups()])
  }

  return (
    <main className="page compliance-page">
      <section className="page-heading">
        <div>
          <span className="compliance-standard">ISO/IEC 27001:2022 §7.5</span>
          <h1>Hệ thống tài liệu</h1>
          <p>Chính sách, quy trình, quy định và biểu mẫu của hệ thống quản lý an toàn thông tin.</p>
        </div>
        <button className="btn primary" disabled={!!preparing} onClick={() => void openCreate()}>
          <Plus size={16} />
          Tài liệu mới
        </button>
      </section>

      {env.demoMode && <div className="compliance-notice">Chế độ demo — dữ liệu minh họa lưu trong bộ nhớ.</div>}
      {error && (
        <div className="compliance-error">
          <AlertTriangle size={16} />
          {error}
        </div>
      )}
      {linkError && (
        <div className="compliance-error" role="alert">
          <span>{linkError}</span>
          <button className="btn secondary" onClick={() => setRouteRetry(value => value + 1)}>
            Thử lại liên kết
          </button>
          {returnToControl && (
            <button className="btn secondary" onClick={returnToControl}>
              Quay lại kiểm soát
            </button>
          )}
        </div>
      )}
      {notice && <div className="compliance-notice">{notice}</div>}

      <section className="compliance-metrics">
        <div>
          <small>Đang hiệu lực</small>
          <b>{summary?.documentsIssued ?? 0}</b>
          <em>Tài liệu đã ban hành</em>
        </div>
        <div>
          <small>Đến hạn soát xét</small>
          <b>{summary?.reviewDue ?? 0}</b>
          <em>Quá ngày rà soát tiếp theo</em>
        </div>
        {(summary?.documentsByStatus || [])
          .filter(item => item.label === 'DRAFT' || item.label === 'WITHDRAWN')
          .map(item => (
            <div key={item.label}>
              <small>{documentStatusLabels[item.label as DocumentStatus]}</small>
              <b>{item.count}</b>
              <em>{item.label === 'DRAFT' ? 'Chờ ban hành' : 'Đã ngừng áp dụng'}</em>
            </div>
          ))}
      </section>

      <section className="card compliance-body">
        <div className="compliance-filters">
          <label>
            <Search size={16} />
            <input
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="Tìm mã tài liệu, tên hoặc mô tả..."
            />
          </label>
          <select value={type} onChange={event => setType(event.target.value)}>
            <option value="">Tất cả loại</option>
            {Object.entries(documentTypeLabels).map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
          <select value={status} onChange={event => setStatus(event.target.value)}>
            <option value="">Tất cả trạng thái</option>
            {Object.entries(documentStatusLabels).map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
          <label className="compliance-check">
            <input type="checkbox" checked={reviewDue} onChange={event => setReviewDue(event.target.checked)} />
            Chỉ hiện tài liệu đến hạn soát xét
          </label>
        </div>

        <div className="compliance-table-wrap">
          <table>
            <thead>
              <tr>
                <th>MÃ TÀI LIỆU</th>
                <th>TÊN</th>
                <th>LOẠI</th>
                <th>PHIÊN BẢN</th>
                <th>CHỦ SỞ HỮU</th>
                <th>HIỆU LỰC</th>
                <th>SOÁT XÉT</th>
                <th>KIỂM SOÁT</th>
                <th>TỆP</th>
                <th>TRẠNG THÁI</th>
                <th>THAO TÁC</th>
              </tr>
            </thead>
            <tbody>
              {documents.map(document => (
                <tr key={document.id} onClick={() => void openDocument(document.id)}>
                  <td>
                    <b className="compliance-code">{document.documentCode}</b>
                  </td>
                  <td>
                    <b>{document.title}</b>
                    {document.summary && <small>{document.summary}</small>}
                  </td>
                  <td>{documentTypeLabels[document.type]}</td>
                  <td>{document.version}</td>
                  <td>{document.owner.fullName}</td>
                  <td>{viDate(document.effectiveFrom)}</td>
                  <td
                    className={document.nextReviewAt && new Date(document.nextReviewAt) < new Date() ? 'overdue' : ''}
                  >
                    {viDate(document.nextReviewAt)}
                  </td>
                  <td className="compliance-evidence">
                    {document.controls.slice(0, 3).map(control => (
                      <span className="compliance-doc-chip" key={control.controlCode}>
                        {control.controlCode}
                      </span>
                    ))}
                    {document.controls.length > 3 && <span className="muted">+{document.controls.length - 3}</span>}
                  </td>
                  <td>{document.files.length}</td>
                  <td>
                    <span className={`compliance-badge ${document.status.toLowerCase()}`}>
                      {documentStatusLabels[document.status]}
                    </span>
                  </td>
                  <td>
                    <button
                      className="btn secondary"
                      disabled={!!preparing}
                      onClick={event => {
                        event.stopPropagation()
                        void openDocument(document.id)
                      }}
                    >
                      Mở
                    </button>
                    <button
                      className="btn secondary"
                      disabled={!!preparing || !permissionsFor(document).canEdit}
                      title={permissionsFor(document).editReason}
                      onClick={event => {
                        event.stopPropagation()
                        void openDocument(document.id, 'edit')
                      }}
                    >
                      Sửa
                    </button>
                    <button
                      className="btn secondary"
                      disabled={!!preparing || !permissionsFor(document).canDelete}
                      title={permissionsFor(document).deleteReason}
                      onClick={event => {
                        event.stopPropagation()
                        void openDocument(document.id, 'delete')
                      }}
                    >
                      Xóa
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {loading && <div className="compliance-empty">Đang tải hệ thống tài liệu…</div>}
        {!loading && !documents.length && <div className="compliance-empty">Chưa có tài liệu phù hợp bộ lọc.</div>}
      </section>

      {preparing && (
        <div className="compliance-notice" role="status">
          Đang nạp chi tiết tài liệu…
        </div>
      )}
      {selected && !editing && (
        <DocumentDetail
          key={selected.id}
          document={selected}
          role={role}
          goRoute={navigate}
          onReturn={returnToControl}
          preparing={!!preparing}
          onEdit={() => void openDocument(selected.id, 'edit')}
          onDelete={() => void openDocument(selected.id, 'delete')}
          onClose={closeDetail}
          onChanged={refreshSelected}
          onError={setError}
          onNotice={setNotice}
        />
      )}
      {(creating || editing) && (
        <DocumentModal
          key={'document-form-' + (editing?.id || 'new')}
          record={editing}
          preselectedCode={preselectedCode}
          onReturn={returnToControl}
          operators={operators}
          departments={departments}
          catalogue={catalogue}
          onClose={() => {
            if (editing) navigate(documentRoute(editing.id, 'view', returnControlId), { replace: true })
            else closeDetail()
          }}
          onSaved={async id => {
            if (!mounted.current || currentLocation.current !== location.key) return
            void load()
            navigate(documentRoute(id, 'view', returnControlId), { replace: true })
          }}
        />
      )}
      {deleting && (
        <DeleteConfirm
          title="Xóa tài liệu bản nháp"
          onClose={() => setDeleting(undefined)}
          onConfirm={async () => {
            await api.delete(`/compliance/documents/${deleting.id}`)
            if (!mounted.current || currentLocation.current !== location.key) return
            if (selected?.id === deleting.id) closeDetail()
            if (editing?.id === deleting.id) setEditing(undefined)
            setNotice(`Đã xóa ${deleting.documentCode}.`)
            await Promise.all([load(), loadLookups()])
          }}
        >
          <p>
            Xóa{' '}
            <b>
              {deleting.documentCode} · {deleting.title}
            </b>
            , phiên bản {deleting.version}?
          </p>
          <p>
            {deleting.controls.length} liên kết kiểm soát và {deleting.files.length} tệp đính kèm sẽ bị xóa cùng tài
            liệu.
          </p>
        </DeleteConfirm>
      )}
    </main>
  )
}

function DocumentDetail({
  document: record,
  role,
  goRoute,
  onReturn,
  onClose,
  onChanged,
  onError,
  onNotice,
  onEdit,
  onDelete,
  preparing,
}: {
  document: ComplianceDocument
  role: string
  goRoute: (route: string) => void
  onReturn?: () => void
  onClose: () => void
  onChanged: (id: string) => Promise<void>
  onError: (message: string) => void
  onNotice: (message: string) => void
  onEdit: () => void
  onDelete: () => void
  preparing: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const [error, setError] = useState('')
  const permissions = permissionsFor(record)
  const editable = permissions.canEdit
  const run = async (action: () => Promise<void>) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await action()
    } catch (reason) {
      setError(message(reason))
      onError(message(reason))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const upload = async (file?: File | null) => {
    if (!file || pending.current) return
    await run(async () => {
      await api.upload(`/compliance/documents/${record.id}/files`, file)
      await onChanged(record.id)
      onNotice(`Đã đính kèm ${file.name}.`)
    })
    if (input.current) input.current.value = ''
  }
  const removeFile = async (file: DocumentFile) => {
    if (pending.current || !window.confirm(`Gỡ tệp ${file.originalName}?`)) return
    await run(async () => {
      await api.delete(`/compliance/files/${file.id}`)
      await onChanged(record.id)
    })
  }
  const issue = async () => {
    if (pending.current) return
    const note = window
      .prompt(`Ban hành ${record.documentCode} phiên bản ${record.version}. Ghi căn cứ phê duyệt:`)
      ?.trim()
    if (!note) return
    await run(async () => {
      await api.post(`/compliance/documents/${record.id}/issue`, {
        effectiveFrom: new Date().toISOString().slice(0, 10),
        note,
      })
      await onChanged(record.id)
      onNotice(`Đã ban hành ${record.documentCode}.`)
    })
  }
  const withdraw = async () => {
    if (pending.current) return
    const reason = window.prompt(`Thu hồi ${record.documentCode}. Ghi lý do:`)?.trim()
    if (!reason) return
    await run(async () => {
      await api.post(`/compliance/documents/${record.id}/withdraw`, { reason })
      await onChanged(record.id)
      onNotice(`Đã thu hồi ${record.documentCode}.`)
    })
  }

  return (
    <div className="modal-backdrop" onMouseDown={event => !busy && event.target === event.currentTarget && onClose()}>
      <div
        className="modal compliance-detail"
        role="dialog"
        aria-modal="true"
        aria-label={`${record.documentCode} · ${record.title}`}
      >
        <div className="modal-head">
          <div>
            <h2>
              {record.documentCode} · {record.title}
            </h2>
            <p>
              {documentTypeLabels[record.type]} · Phiên bản {record.version} · {documentStatusLabels[record.status]}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            disabled={busy}
            onClick={onClose}
            aria-label="Đóng chi tiết tài liệu"
          >
            <X size={20} />
          </button>
        </div>

        <div className="compliance-detail-body">
          {error && (
            <div className="compliance-error" role="alert">
              {error}
            </div>
          )}
          {!editable && (
            <p className="compliance-hint">
              {permissions.editReason || 'Tài liệu chỉ được đọc.'} Tạo phiên bản mới để thay đổi tài liệu đã ban hành.
            </p>
          )}
          {!permissions.canDelete && <p className="compliance-hint">{permissions.deleteReason}</p>}
          {record.summary && <p>{record.summary}</p>}
          <dl className="compliance-facts">
            <div>
              <dt>Chủ sở hữu</dt>
              <dd>{record.owner.fullName}</dd>
            </div>
            <div>
              <dt>Phòng ban</dt>
              <dd>{record.department?.name || '—'}</dd>
            </div>
            <div>
              <dt>Ngày ban hành</dt>
              <dd>{viDate(record.issuedAt)}</dd>
            </div>
            <div>
              <dt>Ngày hiệu lực</dt>
              <dd>{viDate(record.effectiveFrom)}</dd>
            </div>
            <div>
              <dt>Soát xét tiếp theo</dt>
              <dd>{viDate(record.nextReviewAt)}</dd>
            </div>
            <div>
              <dt>Người phê duyệt</dt>
              <dd>{record.approver?.fullName || '—'}</dd>
            </div>
          </dl>

          <section>
            <h3>Kiểm soát Annex A liên kết</h3>
            {record.status !== 'DRAFT' && record.catalogueSnapshot?.version === 1 && (
              <p className="compliance-hint">Nguồn chưa được lưu trong bản chụp lịch sử này</p>
            )}
            {record.controlMetadata?.map(control => (
              <article key={control.code} className="compliance-control-source">
                <b>
                  {control.code} · {control.titleVi}
                </b>
                {control.evidenceSource !== undefined && (
                  <SourceReference source={control.evidenceSource} role={role} goRoute={goRoute} />
                )}
              </article>
            ))}
            <div className="compliance-evidence">
              {record.controls.length ? (
                record.controls.map(control => (
                  <span className="compliance-doc-chip" key={control.controlCode}>
                    {control.controlCode}
                  </span>
                ))
              ) : (
                <span className="muted">Chưa gắn kiểm soát nào.</span>
              )}
            </div>
          </section>

          <section>
            <h3>Tệp đính kèm</h3>
            {record.files.map(file => (
              <article className="compliance-file" key={file.id}>
                <FileText size={16} />
                <div>
                  <b>{file.originalName}</b>
                  <small>
                    {fileSize(file.fileSize)} · {file.uploader.fullName} · {viDate(file.createdAt)}
                  </small>
                  <code title="SHA-256 để đối chiếu toàn vẹn">{file.checksumSha256.slice(0, 16)}…</code>
                </div>
                <a
                  className="btn secondary"
                  href={api.fileUrl(file.id)}
                  download={env.demoMode ? file.originalName : undefined}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Download size={15} />
                  Tải
                </a>
                {editable && (
                  <button className="icon-btn" disabled={busy} onClick={() => void removeFile(file)} title="Gỡ tệp">
                    <Trash2 size={15} />
                  </button>
                )}
              </article>
            ))}
            {!record.files.length && <p className="muted">Chưa có tệp nào. Phải đính kèm trước khi ban hành.</p>}
            {editable && (
              <div className="compliance-upload">
                <input
                  ref={input}
                  type="file"
                  disabled={busy}
                  onChange={event => void upload(event.target.files?.[0])}
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.png,.jpg,.jpeg,.txt,.csv,.zip"
                />
                <small>Tối đa 25 MB. Chấp nhận PDF, Word, Excel, PowerPoint, ảnh, văn bản và ZIP.</small>
                {busy && <span>Đang tải lên…</span>}
              </div>
            )}
          </section>
        </div>

        <div className="modal-actions">
          {onReturn && (
            <button type="button" className="btn secondary" disabled={busy} onClick={onReturn}>
              Quay lại kiểm soát
            </button>
          )}
          <button type="button" className="btn secondary" disabled={busy} onClick={onClose}>
            Đóng
          </button>
          <button
            className="btn secondary"
            disabled={busy || preparing || !editable}
            title={permissions.editReason}
            onClick={onEdit}
          >
            <Pencil size={16} />
            Sửa thông tin
          </button>
          <button
            className="btn secondary"
            disabled={busy || preparing || !permissions.canDelete}
            title={permissions.deleteReason}
            onClick={onDelete}
          >
            <Trash2 size={16} />
            Xóa bản nháp
          </button>
          {record.status === 'ISSUED' && (
            <button className="btn secondary" disabled={busy} onClick={() => void withdraw()}>
              Thu hồi
            </button>
          )}
          {editable && (
            <button className="btn primary" disabled={busy || !record.files.length} onClick={() => void issue()}>
              <Check size={16} />
              Ban hành
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function DocumentModal({
  record,
  preselectedCode,
  onReturn,
  operators,
  departments,
  catalogue,
  onClose,
  onSaved,
}: {
  record?: ComplianceDocument
  preselectedCode?: string
  onReturn?: () => void
  operators: Lookup[]
  departments: Lookup[]
  catalogue?: Catalogue
  onClose: () => void
  onSaved: (id: string) => Promise<void>
}) {
  const [form, setForm] = useState(() =>
    record ? documentForm(record) : { ...documentForm(), ownerId: operators[0]?.id || '' },
  )
  const [codes, setCodes] = useState<string[]>(
    () => record?.controls.map(item => item.controlCode) || (preselectedCode ? [preselectedCode] : []),
  )
  const [base, setBase] = useState(record)
  const [conflict, setConflict] = useState(false)
  const [comparison, setComparison] = useState<ComplianceDocument>()
  const locked = !!comparison && !permissionsFor(comparison).canEdit
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) =>
    setForm(current => ({ ...current, [key]: value }))
  const title = record ? `Sửa ${record.documentCode}` : 'Tài liệu mới'

  const options = useMemo(() => {
    const term = search.trim().toLowerCase()
    return (catalogue?.controls || [])
      .filter(control => !term || `${control.code} ${control.titleVi}`.toLowerCase().includes(term))
      .slice(0, 30)
  }, [catalogue, search])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (pending.current || conflict || locked) return
    pending.current = true
    setSaving(true)
    setError('')
    try {
      if (base && !permissionsFor(base).canEdit) throw new Error(permissionsFor(base).editReason)
      const payload = documentPayload({ ...form, controlCodes: codes }, !!record, base)
      const saved = record
        ? await api.patch<{ id: string }>(`/compliance/documents/${record.id}`, payload)
        : await api.post<{ id: string }>('/compliance/documents', payload)
      if (mounted.current) await onSaved(saved.id || record!.id)
    } catch (reason) {
      if (mounted.current) {
        setError(reason instanceof Error ? reason.message : message(reason))
        if (record && reason instanceof ApiError && [400, 404, 409].includes(reason.status)) {
          setConflict(true)
          setComparison(undefined)
        }
      }
    } finally {
      pending.current = false
      if (mounted.current) setSaving(false)
    }
  }

  const reloadCurrent = async () => {
    if (!record || pending.current) return
    pending.current = true
    setSaving(true)
    try {
      const current = await api.get<ComplianceDocument>('/compliance/documents/' + record.id)
      if (!mounted.current) return
      setComparison(current)
      setError(
        permissionsFor(current).canEdit
          ? 'Đã tải bản hiện hành. Đối chiếu các liên kết và chọn cách tiếp tục; nội dung đang nhập vẫn được giữ.'
          : 'Tài liệu hiện không còn được sửa. Nội dung đang nhập vẫn được giữ để đối chiếu.',
      )
    } catch (reason) {
      if (mounted.current) {
        setError(message(reason))
        setComparison(undefined)
      }
    } finally {
      pending.current = false
      if (mounted.current) setSaving(false)
    }
  }
  const acceptComparison = (keepEnteredLinks: boolean) => {
    if (!comparison || !permissionsFor(comparison).canEdit) return
    if (!keepEnteredLinks) setCodes(comparison.controls.map(link => link.controlCode))
    setBase(comparison)
    setConflict(false)
    setComparison(undefined)
    setError('')
  }

  return (
    <div className="modal-backdrop" onMouseDown={event => !saving && event.target === event.currentTarget && onClose()}>
      <form
        className="modal compliance-form-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={submit}
      >
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            <p>
              {record
                ? 'Sửa thông tin bản nháp. Mã tài liệu được giữ nguyên.'
                : 'Tạo ở trạng thái bản nháp; đính kèm tệp rồi mới ban hành.'}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            disabled={saving}
            onClick={onClose}
            aria-label="Đóng form tài liệu"
          >
            <X size={20} />
          </button>
        </div>
        {error && (
          <div className="compliance-error" role="alert">
            {error}
          </div>
        )}
        {conflict && (
          <section className="compliance-notice" aria-label="Đối chiếu tài liệu">
            <p>Chưa lưu thay đổi. Tải bản hiện hành để đối chiếu trước khi gửi lại.</p>
            <button
              type="button"
              className="btn secondary"
              disabled={saving || locked}
              onClick={() => void reloadCurrent()}
            >
              Tải bản tài liệu hiện hành
            </button>
            {comparison && (
              <>
                <p>
                  {comparison.documentCode} · {comparison.title} · {documentStatusLabels[comparison.status]}
                </p>
                <p>Liên kết hiện hành: {comparison.controls.map(link => link.controlCode).join(', ') || 'Không có'}</p>
                {locked ? (
                  <button type="button" className="btn secondary" onClick={onClose}>
                    Xem bản đã chốt
                  </button>
                ) : (
                  <>
                    <button type="button" className="btn secondary" onClick={() => acceptComparison(false)}>
                      Dùng liên kết hiện hành, giữ thông tin đang nhập
                    </button>
                    <button type="button" className="btn secondary" onClick={() => acceptComparison(true)}>
                      Giữ liên kết đang nhập để lưu thay thế
                    </button>
                  </>
                )}
              </>
            )}
          </section>
        )}
        <div className="form-grid">
          <label>
            Mã tài liệu
            <input
              required
              readOnly={!!record}
              disabled={saving || locked}
              value={form.documentCode}
              onChange={event => set('documentCode', event.target.value.toUpperCase())}
              placeholder="QT-CNTT-01"
            />
          </label>
          <label>
            Phiên bản
            <input
              required
              disabled={saving || locked}
              value={form.version}
              onChange={event => set('version', event.target.value)}
            />
          </label>
          <label className="span-2">
            Tên tài liệu
            <input
              required
              disabled={saving || locked}
              value={form.title}
              onChange={event => set('title', event.target.value)}
            />
          </label>
          <label>
            Loại
            <select
              disabled={saving || locked}
              value={form.type}
              onChange={event => set('type', event.target.value as DocumentType)}
            >
              {Object.entries(documentTypeLabels).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Chủ sở hữu
            <select
              required
              disabled={saving || locked}
              value={form.ownerId}
              onChange={event => set('ownerId', event.target.value)}
            >
              <option value="">Chọn người chịu trách nhiệm</option>
              {record && !operators.some(item => item.id === record.owner.id) && (
                <option value={record.owner.id}>{record.owner.fullName || record.owner.id}</option>
              )}
              {operators.map(item => (
                <option value={item.id} key={item.id}>
                  {item.fullName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Phòng ban
            <select
              disabled={saving || locked}
              value={form.departmentId}
              onChange={event => set('departmentId', event.target.value)}
            >
              <option value="">Không gắn phòng ban</option>
              {record?.department && !departments.some(item => item.id === record.department!.id) && (
                <option value={record.department.id}>{record.department.name}</option>
              )}
              {departments.map(item => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Ngày ban hành
            <input
              type="date"
              disabled={saving || locked}
              value={form.issuedAt}
              onChange={event => set('issuedAt', event.target.value)}
            />
          </label>
          <label>
            Ngày hiệu lực
            <input
              type="date"
              disabled={saving || locked}
              value={form.effectiveFrom}
              onChange={event => set('effectiveFrom', event.target.value)}
            />
          </label>
          <label>
            Soát xét tiếp theo
            <input
              type="date"
              disabled={saving || locked}
              value={form.nextReviewAt}
              onChange={event => set('nextReviewAt', event.target.value)}
            />
          </label>
          <label className="span-2">
            Tóm tắt
            <textarea
              rows={2}
              disabled={saving || locked}
              value={form.summary}
              onChange={event => set('summary', event.target.value)}
            />
          </label>
          <div className="span-2 compliance-control-picker">
            <label>
              Kiểm soát Annex A được chứng minh
              <input
                disabled={saving || locked}
                value={search}
                onChange={event => setSearch(event.target.value)}
                placeholder="Tìm A.5.11, thu hồi tài sản..."
              />
            </label>
            <div className="compliance-picked">
              {codes.map(code => (
                <button
                  type="button"
                  disabled={saving || locked}
                  key={code}
                  onClick={() => setCodes(codes.filter(item => item !== code))}
                >
                  {code} <X size={11} />
                </button>
              ))}
              {!codes.length && <span className="muted">Chưa chọn kiểm soát nào.</span>}
            </div>
            <div className="compliance-options">
              {options.map(control => (
                <button
                  type="button"
                  disabled={saving || locked}
                  key={control.code}
                  className={codes.includes(control.code) ? 'active' : ''}
                  onClick={() =>
                    setCodes(current =>
                      current.includes(control.code)
                        ? current.filter(item => item !== control.code)
                        : [...current, control.code],
                    )
                  }
                >
                  <b>{control.code}</b>
                  <span>{control.titleVi}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
        <div className="modal-actions">
          {onReturn && (
            <button type="button" className="btn secondary" disabled={saving} onClick={onReturn}>
              Quay lại kiểm soát
            </button>
          )}
          <button type="button" className="btn secondary" disabled={saving} onClick={onClose}>
            Hủy
          </button>
          <button
            className="btn primary"
            disabled={
              saving ||
              conflict ||
              locked ||
              !form.ownerId ||
              !form.title.trim() ||
              !form.version.trim() ||
              !form.documentCode.trim() ||
              (!!record && !permissionsFor(record).canEdit)
            }
          >
            <Upload size={16} />
            {saving ? 'Đang lưu…' : record ? 'Lưu thay đổi' : 'Tạo bản nháp'}
          </button>
        </div>
      </form>
    </div>
  )
}
