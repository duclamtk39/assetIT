import { useEffect, useId, useRef, useState } from 'react'
import { Pencil, Save, Trash2, X } from 'lucide-react'
import { ApiError } from '../../services/api-client'
import { complianceApi as api } from './compliance-api'
import {
  controlForm,
  controlPayload,
  evidenceSourceForm,
  evidenceSourcePayload,
  permissionsFor,
} from './compliance-form'
import { DeleteConfirm } from './DeleteConfirm'
import { EvidenceDocuments, SourceReference } from './EvidenceDialog'
import { AnnexTheme, ControlDetail, EvidenceDetail, EvidenceModuleKey, themeLabels } from './types'

const message = (error: unknown) => (error instanceof Error ? error.message : 'Không thể lưu kiểm soát.')

function ControlReferences({ record }: { record: ControlDetail }) {
  const refs = record.references
  return (
    <section>
      <h3>Tham chiếu đang sử dụng</h3>
      <dl className="compliance-facts">
        <div>
          <dt>Quyết định SoA</dt>
          <dd>{refs.soaEntries}</dd>
        </div>
        <div>
          <dt>Snapshot SoA lịch sử</dt>
          <dd>{refs.soaSnapshots}</dd>
        </div>
        <div>
          <dt>Liên kết tài liệu</dt>
          <dd>{refs.documents}</dd>
        </div>
        <div>
          <dt>Kiểm soát rủi ro</dt>
          <dd>{refs.riskControls}</dd>
        </div>
      </dl>
      <p>Tổng tham chiếu: {refs.total}.</p>
      {!record.permissions?.canDelete && <p className="compliance-hint">{permissionsFor(record).deleteReason}</p>}
    </section>
  )
}

export function ControlFormDialog({
  record,
  canCreate,
  role,
  goRoute,
  onChanged,
  onClose,
  onReload,
  onSaved,
}: {
  record?: ControlDetail
  canCreate: boolean
  role: string
  goRoute: (route: string) => void
  onChanged: () => Promise<void>
  onClose: () => void
  onReload: () => void
  onSaved: () => Promise<void>
}) {
  const [form, setForm] = useState(() => controlForm(record))
  const [sourceForm, setSourceForm] = useState(() => evidenceSourceForm(record?.evidenceSource))
  const [evidence, setEvidence] = useState<EvidenceDetail>()
  const [documentsBusy, setDocumentsBusy] = useState(false)
  const formId = useId()
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [reloadRequired, setReloadRequired] = useState(false)
  const pending = useRef(false)
  const allowed = record ? permissionsFor(record).canEdit : canCreate
  const canEditSource = allowed && evidence?.permissions.canEditSource === true
  const busy = saving || documentsBusy
  const title = record ? `Sửa kiểm soát ${record.code}` : 'Thêm kiểm soát'
  const set = (key: keyof typeof form, value: string) => setForm(current => ({ ...current, [key]: value }))
  const leaveForEvidence = (route: string) => {
    const dirty =
      JSON.stringify(form) !== JSON.stringify(controlForm(record)) ||
      JSON.stringify(sourceForm) !== JSON.stringify(evidenceSourceForm(record?.evidenceSource))
    if (dirty && !window.confirm('Thông tin hoặc nguồn đang nhập chưa được lưu. Rời hộp sửa và bỏ các thay đổi này?'))
      return
    goRoute(route)
  }
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (pending.current || documentsBusy || !allowed || reloadRequired || (record && !evidence)) return
    pending.current = true
    const submittedUrl = window.location.href
    const submittedHistoryKey = window.history.state?.key
    setSaving(true)
    setError('')
    try {
      const payload = controlPayload(form, record)
      if (record)
        await api.patch(`/compliance/controls/${record.id}`, {
          ...payload,
          ...(canEditSource ? evidenceSourcePayload(sourceForm, record.revision) : {}),
        })
      else await api.post('/compliance/controls', payload)
      // BrowserRouter updates history before React commits navigation and unmounts this form.
      if (mounted.current && window.location.href === submittedUrl && window.history.state?.key === submittedHistoryKey)
        await onSaved()
    } catch (reason) {
      if (mounted.current) {
        setError(message(reason))
        setReloadRequired(!!record && reason instanceof ApiError && [404, 409].includes(reason.status))
      }
    } finally {
      pending.current = false
      if (mounted.current) setSaving(false)
    }
  }
  return (
    <div className="modal-backdrop" onMouseDown={event => !busy && event.target === event.currentTarget && onClose()}>
      <div className="modal compliance-detail" role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <div>
            <h2>{title}</h2>
            <p>
              {record
                ? `Revision ${record.revision}. Mã kiểm soát được giữ cố định.`
                : 'Bổ sung kiểm soát vào danh mục hiện hành.'}
            </p>
          </div>
          <button type="button" className="icon-btn" disabled={busy} onClick={onClose} aria-label="Đóng form kiểm soát">
            <X size={20} />
          </button>
        </div>
        {error && (
          <div className="compliance-error" role="alert">
            {error}
          </div>
        )}
        {reloadRequired && (
          <p className="compliance-hint">
            Giữ nguyên dữ liệu đang nhập. Tải lại để lấy revision mới; nội dung chưa lưu sẽ được thay bằng dữ liệu hiện
            hành.
          </p>
        )}
        <form id={formId} onSubmit={submit}>
          <div className="form-grid">
            <label>
              Mã kiểm soát
              <input
                required
                maxLength={80}
                readOnly={!!record}
                disabled={busy}
                value={form.code}
                onChange={event => set('code', event.target.value)}
              />
            </label>
            <label>
              Chủ đề
              <select
                disabled={busy || !allowed}
                value={form.theme}
                onChange={event => set('theme', event.target.value as AnnexTheme)}
              >
                {Object.entries(themeLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="span-2">
              Tên tiếng Việt
              <input
                required
                disabled={busy || !allowed}
                value={form.titleVi}
                onChange={event => set('titleVi', event.target.value)}
              />
            </label>
            <label className="span-2">
              Tên tiếng Anh
              <input
                required
                disabled={busy || !allowed}
                value={form.title}
                onChange={event => set('title', event.target.value)}
              />
            </label>
          </div>
          {record && (
            <section className="compliance-detail-body" aria-label="Nguồn phân hệ">
              <h3>Nguồn phân hệ</h3>
              <p className="compliance-hint">Thông tin và nguồn được lưu cùng nhau bằng nút Lưu thay đổi.</p>
              <SourceReference source={record.evidenceSource} role={role} goRoute={leaveForEvidence} />
              {!allowed && <p className="compliance-hint">{permissionsFor(record).editReason}</p>}
              {evidence && !evidence.permissions.canEditSource && (
                <p className="compliance-hint">
                  {evidence.permissions.editSourceReason || 'Chỉ Admin được sửa nguồn.'}
                </p>
              )}
              <div className="form-grid">
                <label className="span-2">
                  Phân hệ tham chiếu
                  <select
                    disabled={busy || !canEditSource}
                    value={sourceForm.moduleKey}
                    onChange={event =>
                      setSourceForm(current => ({
                        ...current,
                        moduleKey: event.target.value as EvidenceModuleKey | '',
                      }))
                    }
                  >
                    <option value="">Không dùng nguồn phân hệ</option>
                    {evidence?.modules.map(module => (
                      <option key={module.moduleKey} value={module.moduleKey}>
                        {module.module}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="span-2">
                  Mô tả nguồn
                  <textarea
                    rows={3}
                    required={!!sourceForm.moduleKey}
                    disabled={busy || !canEditSource || !sourceForm.moduleKey}
                    value={sourceForm.description}
                    onChange={event => setSourceForm(current => ({ ...current, description: event.target.value }))}
                  />
                </label>
              </div>
            </section>
          )}
        </form>
        {record && (
          <div className="compliance-detail-body">
            <EvidenceDocuments
              controlId={record.id}
              goRoute={leaveForEvidence}
              onChanged={onChanged}
              onLoaded={setEvidence}
              onBusyChange={setDocumentsBusy}
              disabled={busy}
            />
            <p className="compliance-hint">
              Gắn/gỡ tài liệu có hiệu lực ngay. Thông tin và nguồn đang nhập chỉ được lưu khi bấm Lưu thay đổi.
            </p>
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="btn secondary" disabled={busy} onClick={onClose}>
            Hủy
          </button>
          {reloadRequired && (
            <button type="button" className="btn secondary" disabled={busy} onClick={onReload}>
              Tải lại kiểm soát
            </button>
          )}
          <button
            type="submit"
            form={formId}
            className="btn primary"
            disabled={busy || !allowed || reloadRequired || (!!record && !evidence)}
            title={record ? permissionsFor(record).editReason : undefined}
          >
            <Save size={16} />
            {saving ? 'Đang lưu…' : record ? 'Lưu thay đổi' : 'Tạo kiểm soát'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ControlDetailDialog({
  record,
  onClose,
  onEdit,
  onDelete,
  onReload,
}: {
  record: ControlDetail
  onClose: () => void
  onEdit: () => void
  onDelete: () => void
  onReload: () => void
}) {
  const permissions = permissionsFor(record)
  return (
    <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={`Kiểm soát ${record.code}`}>
        <div className="modal-head">
          <div>
            <h2>
              {record.code} · {record.titleVi}
            </h2>
            <p>{record.title}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Đóng chi tiết kiểm soát">
            <X size={20} />
          </button>
        </div>
        <div className="compliance-detail-body">
          <dl className="compliance-facts">
            <div>
              <dt>Chủ đề</dt>
              <dd>{themeLabels[record.theme]}</dd>
            </div>
            <div>
              <dt>Revision</dt>
              <dd>{record.revision}</dd>
            </div>
          </dl>
          <ControlReferences record={record} />
          {record.evidenceSource && (
            <p>
              Bằng chứng hệ thống: {record.evidenceSource.module} · {record.evidenceSource.description}
            </p>
          )}
          {!permissions.canEdit && <p className="compliance-hint">{permissions.editReason}</p>}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" onClick={onClose}>
            Đóng
          </button>
          <button type="button" className="btn secondary" onClick={onReload}>
            Tải lại kiểm soát
          </button>
          <button type="button" className="btn secondary" onClick={onEdit}>
            <Pencil size={16} />
            Sửa
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!permissions.canDelete}
            title={permissions.deleteReason}
            onClick={onDelete}
          >
            <Trash2 size={16} />
            Xóa
          </button>
        </div>
      </div>
    </div>
  )
}

export function ControlDeleteDialog({
  record,
  onClose,
  onReload,
  onDeleted,
}: {
  record: ControlDetail
  onClose: () => void
  onReload: () => void
  onDeleted: () => Promise<void>
}) {
  const permissions = permissionsFor(record)
  return (
    <DeleteConfirm
      title={`Xóa kiểm soát ${record.code}`}
      confirmDisabled={!permissions.canDelete}
      onReload={onReload}
      onClose={onClose}
      onConfirm={async () => {
        if (!permissions.canDelete) throw new Error(permissions.deleteReason || 'Không có quyền xóa kiểm soát.')
        await api.delete(`/compliance/controls/${record.id}?expectedRevision=${record.revision}`)
        await onDeleted()
      }}
    >
      <p>
        Xóa{' '}
        <b>
          {record.code} · {record.titleVi}
        </b>{' '}
        khỏi danh mục hiện hành?
      </p>
      <ControlReferences record={record} />
    </DeleteConfirm>
  )
}
