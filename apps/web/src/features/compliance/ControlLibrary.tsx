import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, Eye, Link2, Pencil, Plus, Search, ShieldCheck, Trash2, X } from 'lucide-react'
import { useLocation } from 'react-router-dom'
import { ApiError } from '../../services/api-client'
import { SourceReference } from './EvidenceDialog'
import { controlRoute, documentRoute, parseControlLink, sourceRouteReason } from './evidence-links'
import { env } from '../../config/env'
import { complianceApi as api } from './compliance-api'
import { permissionsFor, soaForm, soaPayload } from './compliance-form'
import { DeleteConfirm } from './DeleteConfirm'
import { ControlDeleteDialog, ControlDetailDialog, ControlFormDialog } from './ControlDialogs'
import { catalogueCreationAllowed, controlDialogKey, createControlDialogLoader } from './control-dialog-state'
import type { ControlDialogKind, ControlDialogState } from './control-dialog-state'
import {
  Catalogue,
  ComplianceSummary,
  ControlDetail,
  Implementation,
  SoaDecision,
  SoaDetail,
  SoaVersion,
  decisionLabels,
  implementationLabels,
  soaStatusLabels,
  themeLabels,
  viDate,
} from './types'

const message = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Không thể kết nối dịch vụ hồ sơ tuân thủ.'

/**
 * ISO/IEC 27001:2022 Annex A and the Statement of Applicability required by §6.1.3(d).
 *
 * The catalogue itself is served by the API so the codes and titles match what the certification
 * body reads from their own checklist, and every control shows what already evidences it — either a
 * controlled document or, for the controls AssetFlow operates itself, the live records.
 */
export function ControlLibrary({ goRoute, role }: { goRoute: (route: string) => void; role: string }) {
  const location = useLocation()
  const [evidenceId, setEvidenceId] = useState<string>()
  const [linkError, setLinkError] = useState('')
  const [catalogue, setCatalogue] = useState<Catalogue>()
  const [summary, setSummary] = useState<ComplianceSummary>()
  const [versions, setVersions] = useState<SoaVersion[]>([])
  const [detail, setDetail] = useState<SoaDetail>()
  const [tab, setTab] = useState<'controls' | 'soa'>('controls')
  const [theme, setTheme] = useState('')
  const [query, setQuery] = useState('')
  const [onlyGaps, setOnlyGaps] = useState(false)
  const [editing, setEditing] = useState<string>()
  const [creating, setCreating] = useState(false)
  const [updating, setUpdating] = useState<SoaDetail>()
  const [deleting, setDeleting] = useState<SoaDetail>()
  const [preparing, setPreparing] = useState<string>()
  const detailRequest = useRef(0)
  const loadRequest = useRef(0)
  const [controlDialog, setControlDialog] = useState<ControlDialogState>()
  const [controlPreparing, setControlPreparing] = useState<string>()
  const [controlDialogVersion, setControlDialogVersion] = useState(0)
  const controlLoader = useMemo(
    () =>
      createControlDialogLoader(
        id => api.get<ControlDetail>(`/compliance/controls/${id}`),
        dialog => {
          setControlPreparing(undefined)
          setControlDialog(dialog)
        },
        reason => {
          setControlPreparing(undefined)
          setError(message(reason))
          if (reason instanceof ApiError && reason.status === 404) void load()
        },
      ),
    [],
  )
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)

  const load = async () => {
    const request = ++loadRequest.current
    setLoading(true)
    try {
      const [cat, sum, list] = await Promise.all([
        api.get<Catalogue>('/compliance/controls'),
        api.get<ComplianceSummary>('/compliance/summary'),
        api.get<SoaVersion[]>('/compliance/soa'),
      ])
      if (request !== loadRequest.current) return
      setCatalogue(cat)
      setSummary(sum)
      setVersions(list)
      setError('')
    } catch (reason) {
      if (request === loadRequest.current) setError(message(reason))
    } finally {
      if (request === loadRequest.current) setLoading(false)
    }
  }
  useEffect(() => {
    void load()
    return () => {
      ++loadRequest.current
      ++detailRequest.current
      controlLoader.close()
    }
  }, [controlLoader])

  const clearDialogs = () => {
    controlLoader.close()
    ++detailRequest.current
    setControlDialog(undefined)
    setControlDialogVersion(value => value + 1)
    setControlPreparing(undefined)
    setPreparing(undefined)
    setCreating(false)
    setUpdating(undefined)
    setDeleting(undefined)
  }
  useEffect(() => {
    clearDialogs()
    try {
      const id = parseControlLink(location.search)
      setEvidenceId(id || undefined)
      setLinkError('')
      if (id) {
        setTab('controls')
        setControlPreparing(id)
        void controlLoader.open('edit', id)
      }
    } catch (reason) {
      setEvidenceId(undefined)
      setLinkError(reason instanceof Error ? reason.message : 'Liên kết không hợp lệ.')
    }
  }, [location.key])
  const openControl = async (id: string, kind: ControlDialogKind) => {
    clearDialogs()
    setError('')
    setControlPreparing(id)
    await controlLoader.open(kind, id)
  }
  const closeControlDialog = () => {
    if (evidenceId) goRoute('/compliance/controls')
    else clearDialogs()
  }
  const refreshAfterControl = async (text: string) => {
    closeControlDialog()
    const request = detailRequest.current
    setNotice(text)
    await load()
    if (detail?.status === 'DRAFT' && request === detailRequest.current) {
      try {
        const fresh = await api.get<SoaDetail>(`/compliance/soa/${detail.id}`)
        if (request === detailRequest.current) {
          setDetail(fresh)
          setEditing(undefined)
        }
      } catch (reason) {
        if (request === detailRequest.current) setError(message(reason))
      }
    }
  }

  const openVersion = async (id: string, mode?: 'edit' | 'delete') => {
    clearDialogs()
    const request = ++detailRequest.current
    setPreparing(id)
    setEditing(undefined)
    try {
      const fresh = await api.get<SoaDetail>(`/compliance/soa/${id}`)
      if (request !== detailRequest.current) return
      setDetail(fresh)
      setTab('soa')
      const permissions = permissionsFor(fresh)
      if (mode === 'edit' && permissions.canEdit) setUpdating(fresh)
      if (mode === 'delete' && permissions.canDelete) setDeleting(fresh)
    } catch (reason) {
      if (request === detailRequest.current) setError(message(reason))
    } finally {
      if (request === detailRequest.current) setPreparing(undefined)
    }
  }

  const shown = useMemo(() => {
    const term = query.trim().toLowerCase()
    return (catalogue?.controls || []).filter(control => {
      if (theme && control.theme !== theme) return false
      if (onlyGaps && control.decision) return false
      if (!term) return true
      return `${control.code} ${control.title} ${control.titleVi}`.toLowerCase().includes(term)
    })
  }, [catalogue, theme, query, onlyGaps])

  const covered = (catalogue?.controls || []).filter(control => control.decision).length
  const evidenced = (catalogue?.controls || []).filter(
    control => control.evidenceSource || control.documents.length,
  ).length

  const saveEntry = async (
    code: string,
    values: { decision: SoaDecision; justification: string; implementation: Implementation },
  ) => {
    if (!detail) return
    await api.patch(`/compliance/soa/${detail.id}/entries/${code}`, values)
    setEditing(undefined)
    setNotice(`Đã cập nhật ${code}.`)
    await openVersion(detail.id)
    await load()
  }

  const removeEntry = async (code: string) => {
    if (!detail) return
    await api.delete(`/compliance/soa/${detail.id}/entries/${code}`)
    setEditing(undefined)
    setNotice(`Đã gỡ quyết định ${code}.`)
    await openVersion(detail.id)
    await load()
  }

  const issue = async () => {
    if (!detail) return
    const note = window.prompt(`Ban hành Tuyên bố áp dụng ${detail.version}. Ghi căn cứ phê duyệt:`)?.trim()
    if (!note) return
    try {
      await api.post(`/compliance/soa/${detail.id}/issue`, {
        issuedAt: new Date().toISOString().slice(0, 10),
        note,
      })
      setNotice(`Đã ban hành Tuyên bố áp dụng ${detail.version}.`)
      await openVersion(detail.id)
      await load()
    } catch (reason) {
      setError(message(reason))
    }
  }

  return (
    <main className="page compliance-page">
      <section className="page-heading">
        <div>
          <span className="compliance-standard">{catalogue?.standard || 'ISO/IEC 27001:2022'}</span>
          <h1>Khung tiêu chuẩn &amp; Tuyên bố áp dụng</h1>
          <p>
            Danh mục kiểm soát tham chiếu Annex A và các kiểm soát bổ sung, quyết định áp dụng và bằng chứng tương ứng.
          </p>
        </div>
        <div className="compliance-soa-actions">
          <button
            className="btn secondary"
            disabled={!catalogueCreationAllowed(catalogue)}
            title={
              catalogue?.permissions?.createReason ||
              (!catalogue?.permissions ? 'Chưa có quyền tạo kiểm soát.' : undefined)
            }
            onClick={() => {
              clearDialogs()
              setControlDialog({ kind: 'create' })
            }}
          >
            <Plus size={16} />
            Thêm kiểm soát
          </button>
          <button
            className="btn primary"
            onClick={() => {
              clearDialogs()
              setCreating(true)
            }}
          >
            <Plus size={16} />
            Phiên bản SoA mới
          </button>
        </div>
      </section>

      {env.demoMode && <div className="compliance-notice">Chế độ demo — dữ liệu minh họa lưu trong bộ nhớ.</div>}
      {(error || linkError) && (
        <div className="compliance-error" role="alert">
          <AlertTriangle size={16} />
          {linkError || error}
        </div>
      )}
      {notice && <div className="compliance-notice">{notice}</div>}

      <section className="compliance-metrics">
        <div>
          <small>Kiểm soát hiện hành</small>
          <b>{summary?.totalControls ?? catalogue?.controls.length ?? '—'}</b>
          <em>Danh mục tham chiếu và bổ sung</em>
        </div>
        <div>
          <small>Đã có quyết định</small>
          <b>{covered}</b>
          <em>Còn thiếu {catalogue ? Math.max(0, catalogue.controls.length - covered) : '—'} kiểm soát</em>
        </div>
        <div>
          <small>Có nguồn tham chiếu</small>
          <b>{evidenced}</b>
          <em>Nguồn phân hệ hoặc tài liệu nháp / đã ban hành</em>
        </div>
        <div>
          <small>SoA đang hiệu lực</small>
          <b>{catalogue?.soa?.version || '—'}</b>
          <em>{catalogue?.soa ? `Ban hành ${viDate(catalogue.soa.issuedAt)}` : 'Chưa ban hành phiên bản nào'}</em>
        </div>
      </section>

      <section className="card compliance-body">
        <header className="compliance-tabs">
          <button className={tab === 'controls' ? 'active' : ''} onClick={() => setTab('controls')}>
            Danh mục kiểm soát <b>{catalogue?.controls.length ?? 0}</b>
          </button>
          <button className={tab === 'soa' ? 'active' : ''} onClick={() => setTab('soa')}>
            Tuyên bố áp dụng <b>{versions.length}</b>
          </button>
        </header>

        {tab === 'controls' ? (
          <>
            <div className="compliance-filters">
              <label>
                <Search size={16} />
                <input
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder="Tìm mã kiểm soát hoặc tên..."
                />
              </label>
              <select value={theme} onChange={event => setTheme(event.target.value)}>
                <option value="">Tất cả chủ đề</option>
                {(catalogue?.themes || []).map(item => (
                  <option value={item.key} key={item.key}>
                    {item.clause} · {themeLabels[item.key]}
                  </option>
                ))}
              </select>
              <label className="compliance-check">
                <input type="checkbox" checked={onlyGaps} onChange={event => setOnlyGaps(event.target.checked)} />
                Chỉ hiện kiểm soát chưa có quyết định
              </label>
              <button className="btn secondary" disabled={loading} onClick={() => void load()}>
                Tải lại danh mục
              </button>
            </div>
            {controlPreparing && (
              <div className="compliance-notice" role="status">
                Đang tải kiểm soát…{' '}
                <button className="btn secondary" onClick={closeControlDialog}>
                  Hủy mở kiểm soát
                </button>
              </div>
            )}
            <div className="compliance-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>MÃ</th>
                    <th>KIỂM SOÁT</th>
                    <th>CHỦ ĐỀ</th>
                    <th>QUYẾT ĐỊNH</th>
                    <th>TRIỂN KHAI</th>
                    <th>BẰNG CHỨNG</th>
                    <th>THAO TÁC</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(control => (
                    <tr key={control.code}>
                      <td>
                        <b className="compliance-code">{control.code}</b>
                      </td>
                      <td>
                        <b>{control.titleVi}</b>
                        <small>{control.title}</small>
                      </td>
                      <td>{themeLabels[control.theme]}</td>
                      <td>
                        {control.decision ? (
                          <span className={`compliance-badge ${control.decision.toLowerCase()}`}>
                            {decisionLabels[control.decision]}
                          </span>
                        ) : (
                          <span className="compliance-badge missing">Chưa quyết định</span>
                        )}
                      </td>
                      <td>{control.implementation ? implementationLabels[control.implementation] : '—'}</td>
                      <td className="compliance-evidence">
                        {control.evidenceSource && (
                          <div>
                            <button
                              className="compliance-link"
                              disabled={!!sourceRouteReason(control.evidenceSource, role)}
                              title={
                                sourceRouteReason(control.evidenceSource, role) || control.evidenceSource.description
                              }
                              onClick={() => goRoute(control.evidenceSource!.route)}
                            >
                              <Link2 size={13} /> Nguồn: {control.evidenceSource.module}
                            </button>
                            <small title={control.evidenceSource.description}>
                              {control.evidenceSource.description.slice(0, 100)}
                              {control.evidenceSource.description.length > 100 ? '…' : ''}
                            </small>
                          </div>
                        )}
                        <div>
                          {control.documents.slice(0, 3).map(document => (
                            <button
                              className="compliance-doc-chip"
                              key={document.id}
                              onClick={() => goRoute(documentRoute(document.id, 'view', control.id))}
                            >
                              {document.documentCode} · {document.status === 'DRAFT' ? 'Bản nháp' : 'Đã ban hành'}
                            </button>
                          ))}
                          {!!control.documents.length && (
                            <small>
                              {control.documents.filter(doc => doc.status === 'DRAFT').length} bản nháp ·{' '}
                              {control.documents.filter(doc => doc.status === 'ISSUED').length} đã ban hành
                            </small>
                          )}
                        </div>
                        {!control.evidenceSource && !control.documents.length && (
                          <span className="muted">Chưa cấu hình nguồn bằng chứng</span>
                        )}
                      </td>
                      <td>
                        <button
                          className="btn secondary"
                          aria-label={`Xem kiểm soát ${control.code}`}
                          onClick={() => void openControl(control.id, 'view')}
                        >
                          <Eye size={14} />
                          Xem
                        </button>
                        <button
                          className="btn secondary"
                          aria-label={`Sửa kiểm soát ${control.code}`}
                          onClick={() => goRoute(controlRoute(control.id))}
                        >
                          <Pencil size={14} />
                          Sửa
                        </button>
                        <button
                          className="btn secondary"
                          aria-label={`Xóa kiểm soát ${control.code}`}
                          disabled={!permissionsFor(control).canDelete}
                          title={permissionsFor(control).deleteReason}
                          onClick={() => void openControl(control.id, 'delete')}
                        >
                          <Trash2 size={14} />
                          Xóa
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {loading && <div className="compliance-empty">Đang tải danh mục kiểm soát…</div>}
            {!loading && !shown.length && <div className="compliance-empty">Không có kiểm soát phù hợp bộ lọc.</div>}
          </>
        ) : (
          <div className="compliance-soa">
            <div className="compliance-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>PHIÊN BẢN</th>
                    <th>TRẠNG THÁI</th>
                    <th>BAN HÀNH</th>
                    <th>PHÊ DUYỆT</th>
                    <th>SỐ KIỂM SOÁT</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {versions.map(version => (
                    <tr key={version.id} className={detail?.id === version.id ? 'selected' : ''}>
                      <td>
                        <b className="compliance-code">Ver {version.version}</b>
                      </td>
                      <td>
                        <span className={`compliance-badge ${version.status.toLowerCase()}`}>
                          {soaStatusLabels[version.status]}
                        </span>
                      </td>
                      <td>{viDate(version.issuedAt)}</td>
                      <td>{version.approver?.fullName || <span className="muted">Chưa phê duyệt</span>}</td>
                      <td>
                        {version._count?.entries ?? 0} /{' '}
                        {version.status === 'DRAFT'
                          ? (catalogue?.controls.length ?? '—')
                          : (version.catalogueSnapshot?.controls.length ?? '—')}
                      </td>
                      <td>
                        <button
                          className="btn secondary"
                          disabled={!!preparing}
                          onClick={() => void openVersion(version.id)}
                        >
                          Mở
                        </button>
                        <button
                          className="btn secondary"
                          disabled={!!preparing || !permissionsFor(version).canEdit}
                          title={permissionsFor(version).editReason}
                          onClick={() => void openVersion(version.id, 'edit')}
                        >
                          Sửa
                        </button>
                        <button
                          className="btn secondary"
                          disabled={!!preparing || !permissionsFor(version).canDelete}
                          title={permissionsFor(version).deleteReason}
                          onClick={() => void openVersion(version.id, 'delete')}
                        >
                          Xóa
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {!versions.length && (
              <div className="compliance-empty">
                Chưa có phiên bản Tuyên bố áp dụng nào. Đây là tài liệu bắt buộc theo ISO/IEC 27001 §6.1.3(d).
              </div>
            )}
            {detail && (
              <SoaEditor
                key={detail.id}
                detail={detail}
                role={role}
                goRoute={goRoute}
                editing={editing}
                setEditing={setEditing}
                onSave={saveEntry}
                onIssue={issue}
                onRemove={removeEntry}
                preparing={!!preparing}
                onEdit={() => void openVersion(detail.id, 'edit')}
                onDelete={() => void openVersion(detail.id, 'delete')}
                onClose={() => {
                  ++detailRequest.current
                  setPreparing(undefined)
                  setDetail(undefined)
                  setEditing(undefined)
                }}
              />
            )}
          </div>
        )}
      </section>

      {controlDialog && (controlDialog.kind === 'create' || controlDialog.kind === 'edit') && (
        <ControlFormDialog
          key={controlDialogKey(controlDialog) + ':' + controlDialogVersion}
          role={role}
          goRoute={goRoute}
          onChanged={load}
          record={controlDialog.kind === 'edit' ? controlDialog.record : undefined}
          canCreate={catalogueCreationAllowed(catalogue)}
          onClose={closeControlDialog}
          onReload={() => controlDialog.kind !== 'create' && void openControl(controlDialog.record.id, 'edit')}
          onSaved={() =>
            refreshAfterControl(controlDialog.kind === 'create' ? 'Đã thêm kiểm soát.' : 'Đã cập nhật kiểm soát.')
          }
        />
      )}
      {controlDialog?.kind === 'view' && (
        <ControlDetailDialog
          key={controlDialogKey(controlDialog)}
          record={controlDialog.record}
          onClose={clearDialogs}
          onEdit={() => goRoute(controlRoute(controlDialog.record.id))}
          onDelete={() => void openControl(controlDialog.record.id, 'delete')}
          onReload={() => void openControl(controlDialog.record.id, 'view')}
        />
      )}
      {controlDialog?.kind === 'delete' && (
        <ControlDeleteDialog
          key={controlDialogKey(controlDialog)}
          record={controlDialog.record}
          onClose={clearDialogs}
          onReload={() => void openControl(controlDialog.record.id, 'delete')}
          onDeleted={() => refreshAfterControl('Đã xóa kiểm soát.')}
        />
      )}

      {(creating || updating) && (
        <SoaVersionModal
          key={updating?.id || 'new'}
          record={updating}
          versions={versions}
          onClose={() => {
            setCreating(false)
            setUpdating(undefined)
          }}
          onSaved={async id => {
            setNotice(updating ? `Đã sửa SoA Ver ${updating.version}.` : 'Đã tạo phiên bản SoA.')
            setCreating(false)
            setUpdating(undefined)
            await load()
            await openVersion(id)
          }}
        />
      )}
      {deleting && (
        <DeleteConfirm
          title="Xóa phiên bản SoA"
          onClose={() => setDeleting(undefined)}
          onConfirm={async () => {
            await api.delete(`/compliance/soa/${deleting.id}`)
            if (detail?.id === deleting.id) {
              setDetail(undefined)
              setEditing(undefined)
            }
            setNotice(`Đã xóa SoA Ver ${deleting.version}.`)
            await load()
          }}
        >
          <p>
            Xóa <b>SoA Ver {deleting.version}</b> — {deleting.scope}?
          </p>
          <p>
            {deleting.entries.filter(item => item.entry).length} quyết định áp dụng sẽ bị xóa cùng phiên bản. Không có
            tệp đính kèm.
          </p>
        </DeleteConfirm>
      )}
    </main>
  )
}

function SoaEditor({
  detail,
  role,
  goRoute,
  editing,
  setEditing,
  onSave,
  onIssue,
  onRemove,
  onEdit,
  onDelete,
  preparing,
  onClose,
}: {
  detail: SoaDetail
  role: string
  goRoute: (route: string) => void
  editing?: string
  setEditing: (code?: string) => void
  onSave: (
    code: string,
    values: { decision: SoaDecision; justification: string; implementation: Implementation },
  ) => Promise<void>
  onIssue: () => void
  onRemove: (code: string) => Promise<void>
  onEdit: () => void
  onDelete: () => void
  preparing: boolean
  onClose: () => void
}) {
  const [decision, setDecision] = useState<SoaDecision>('APPLICABLE')
  const [justification, setJustification] = useState('')
  const [implementation, setImplementation] = useState<Implementation>('NOT_STARTED')
  const missing = detail.entries.filter(item => !item.entry).length
  const permissions = permissionsFor(detail)
  const editable = permissions.canEdit
  const [removing, setRemoving] = useState<SoaDetail['entries'][number]>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const save = async (code: string) => {
    if (pending.current) return
    pending.current = true
    setSaving(true)
    setError('')
    try {
      await onSave(code, { decision, justification, implementation })
    } catch (reason) {
      setError(message(reason))
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  const begin = (item: SoaDetail['entries'][number]) => {
    setError('')
    setEditing(item.code)
    setDecision(item.entry?.decision || 'APPLICABLE')
    setJustification(item.entry?.justification || '')
    setImplementation(item.entry?.implementation || 'NOT_STARTED')
  }

  return (
    <div className="compliance-soa-detail">
      <header>
        <div>
          <h2>Tuyên bố áp dụng Ver {detail.version}</h2>
          <p>
            {detail.scope} · {detail.entries.length} kiểm soát
          </p>
        </div>
        <div className="compliance-soa-actions">
          <button
            className="btn secondary"
            disabled={preparing || saving || !editable}
            title={permissions.editReason}
            onClick={onEdit}
          >
            <Pencil size={15} />
            Sửa thông tin
          </button>
          <button
            className="btn secondary"
            disabled={preparing || saving || !permissions.canDelete}
            title={permissions.deleteReason}
            onClick={onDelete}
          >
            <Trash2 size={15} />
            Xóa bản nháp
          </button>
          {editable && (
            <button
              className="btn primary"
              disabled={missing > 0 || saving || preparing}
              onClick={onIssue}
              title={missing ? `Còn ${missing} kiểm soát chưa có quyết định` : undefined}
            >
              <Check size={15} />
              Ban hành
            </button>
          )}
          <button className="icon-btn" disabled={saving} onClick={onClose} aria-label="Đóng chi tiết SoA">
            <X size={18} />
          </button>
        </div>
      </header>
      {editable ? (
        <p className="compliance-hint">
          {missing > 0
            ? `Còn ${missing} kiểm soát chưa có quyết định và lý do. §6.1.3(d) yêu cầu nêu lý do cho cả kiểm soát áp dụng lẫn loại trừ.`
            : `Đã có quyết định cho toàn bộ ${detail.entries.length} kiểm soát. Có thể ban hành.`}
        </p>
      ) : (
        <p className="compliance-hint">
          {permissions.editReason || 'Phiên bản chỉ được đọc.'} Muốn thay đổi hồ sơ đã ban hành thì tạo phiên bản mới.
        </p>
      )}
      {detail.status !== 'DRAFT' && detail.catalogueSnapshot?.version === 1 && (
        <p className="compliance-hint">Nguồn chưa được lưu trong bản chụp lịch sử này</p>
      )}
      {detail.note && <p className="compliance-hint">Ghi chú: {detail.note}</p>}
      {!permissions.canDelete && <p className="compliance-hint">{permissions.deleteReason}</p>}
      {error && (
        <div className="compliance-error" role="alert">
          {error}
        </div>
      )}
      <div className="compliance-table-wrap">
        <table>
          <thead>
            <tr>
              <th>MÃ</th>
              <th>KIỂM SOÁT</th>
              <th>QUYẾT ĐỊNH</th>
              <th>LÝ DO</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {detail.entries.map(item => (
              <tr key={item.code} className={item.entry ? '' : 'compliance-row-missing'}>
                <td>
                  <b className="compliance-code">{item.code}</b>
                </td>
                <td>
                  <b>{item.titleVi}</b>
                  <small>
                    {item.title} · {detail.themes.find(theme => theme.key === item.theme)?.nameVi || '—'}
                  </small>
                  {item.evidenceSource !== undefined && (
                    <SourceReference source={item.evidenceSource} role={role} goRoute={goRoute} />
                  )}
                </td>
                <td>
                  {item.entry ? (
                    <span className={`compliance-badge ${item.entry.decision.toLowerCase()}`}>
                      {decisionLabels[item.entry.decision]}
                    </span>
                  ) : (
                    <span className="compliance-badge missing">Chưa quyết định</span>
                  )}
                </td>
                <td className="compliance-justification">
                  {editing === item.code ? (
                    <div className="compliance-entry-form">
                      <select
                        disabled={saving}
                        value={decision}
                        onChange={event => setDecision(event.target.value as SoaDecision)}
                      >
                        {Object.entries(decisionLabels).map(([value, label]) => (
                          <option value={value} key={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <select
                        disabled={saving}
                        value={implementation}
                        onChange={event => setImplementation(event.target.value as Implementation)}
                      >
                        {Object.entries(implementationLabels).map(([value, label]) => (
                          <option value={value} key={value}>
                            {label}
                          </option>
                        ))}
                      </select>
                      <textarea
                        rows={2}
                        disabled={saving}
                        value={justification}
                        onChange={event => setJustification(event.target.value)}
                        placeholder="Lý do áp dụng hoặc loại trừ kiểm soát này"
                      />
                      <div>
                        <button
                          className="btn primary"
                          disabled={saving || !justification.trim()}
                          onClick={() => void save(item.code)}
                        >
                          {saving ? 'Đang lưu…' : 'Lưu'}
                        </button>
                        <button className="btn secondary" disabled={saving} onClick={() => setEditing(undefined)}>
                          Hủy
                        </button>
                      </div>
                    </div>
                  ) : (
                    <span>{item.entry?.justification || <span className="muted">—</span>}</span>
                  )}
                </td>
                <td>
                  {editable && editing !== item.code && (
                    <button className="btn secondary" disabled={saving} onClick={() => begin(item)}>
                      {item.entry ? 'Sửa' : 'Quyết định'}
                    </button>
                  )}
                  {item.entry && (
                    <button
                      className="btn secondary"
                      disabled={saving || !permissions.canDelete}
                      title={permissions.deleteReason || 'Gỡ quyết định để kiểm soát trở về chưa quyết định'}
                      onClick={() => setRemoving(item)}
                    >
                      Gỡ quyết định
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {removing && (
        <DeleteConfirm
          title="Gỡ quyết định áp dụng"
          confirmLabel="Gỡ quyết định"
          onClose={() => setRemoving(undefined)}
          onConfirm={() => onRemove(removing.code)}
        >
          <p>
            Gỡ quyết định{' '}
            <b>
              {removing.code} · {removing.titleVi}
            </b>{' '}
            trong SoA Ver {detail.version}?
          </p>
          <p>1 quyết định sẽ bị xóa, kiểm soát trở về “Chưa quyết định”. Không có tệp đính kèm.</p>
        </DeleteConfirm>
      )}
    </div>
  )
}

function SoaVersionModal({
  record,
  versions,
  onClose,
  onSaved,
}: {
  record?: SoaDetail
  versions: SoaVersion[]
  onClose: () => void
  onSaved: (id: string) => Promise<void>
}) {
  const issued = versions.find(item => item.status === 'ISSUED')
  const [form, setForm] = useState(() => (record ? soaForm(record) : { ...soaForm(issued), version: '', note: '' }))
  const [cloneFromId, setCloneFromId] = useState(issued?.id || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const set = (key: keyof typeof form, value: string) => setForm(current => ({ ...current, [key]: value }))
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (pending.current) return
    pending.current = true
    setSaving(true)
    setError('')
    try {
      if (record && !permissionsFor(record).canEdit) throw new Error(permissionsFor(record).editReason)
      const payload = soaPayload(form, !!record)
      const saved = record
        ? await api.patch<{ id: string }>(`/compliance/soa/${record.id}`, payload)
        : await api.post<{ id: string }>('/compliance/soa', { ...payload, cloneFromId: cloneFromId || undefined })
      await onSaved(saved.id || record!.id)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : message(reason))
    } finally {
      pending.current = false
      setSaving(false)
    }
  }
  const title = record ? `Sửa thông tin SoA Ver ${record.version}` : 'Phiên bản Tuyên bố áp dụng mới'
  return (
    <div className="modal-backdrop" onMouseDown={event => !saving && event.target === event.currentTarget && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            <p>
              {record
                ? 'Cập nhật thông tin bản nháp và giữ nguyên các quyết định áp dụng.'
                : 'Sao chép quyết định của phiên bản trước rồi chỉnh những gì thay đổi.'}
            </p>
          </div>
          <button type="button" className="icon-btn" disabled={saving} onClick={onClose} aria-label="Đóng form SoA">
            <X size={20} />
          </button>
        </div>
        {error && (
          <div className="compliance-error" role="alert">
            {error}
          </div>
        )}
        <div className="form-grid">
          <label>
            Số phiên bản
            <input
              required
              disabled={saving}
              value={form.version}
              onChange={event => set('version', event.target.value)}
              placeholder="3.0"
            />
          </label>
          {!record && (
            <label>
              Sao chép từ
              <select disabled={saving} value={cloneFromId} onChange={event => setCloneFromId(event.target.value)}>
                <option value="">Bắt đầu từ trống</option>
                {versions.map(item => (
                  <option value={item.id} key={item.id}>
                    Ver {item.version} ({soaStatusLabels[item.status]})
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="span-2">
            Phạm vi áp dụng
            <textarea
              rows={2}
              required
              disabled={saving}
              value={form.scope}
              onChange={event => set('scope', event.target.value)}
            />
          </label>
          <label className="span-2">
            Ghi chú
            <textarea
              rows={2}
              disabled={saving}
              value={form.note}
              onChange={event => set('note', event.target.value)}
            />
          </label>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" disabled={saving} onClick={onClose}>
            Hủy
          </button>
          <button
            className="btn primary"
            disabled={
              saving || !form.version.trim() || !form.scope.trim() || (!!record && !permissionsFor(record).canEdit)
            }
          >
            <ShieldCheck size={16} />
            {saving ? 'Đang lưu…' : record ? 'Lưu thay đổi' : 'Tạo phiên bản'}
          </button>
        </div>
      </form>
    </div>
  )
}
