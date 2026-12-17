import { useRef, useState } from 'react'
import { Check, X } from 'lucide-react'
import type { Assessment, Control, Lookup, RecordPermissions, Review, Risk, Treatment } from './risk-types'
import { assessmentLabels, date, statusLabels } from './risk-display'
import {
  createControlPayload,
  createTreatmentPayload,
  loadControlForm,
  loadTreatmentForm,
  mergeLinkedOptions,
  updateControlPayload,
  updateTreatmentPayload,
} from './risk-form'

export type DeleteTarget =
  | { kind: 'assessment'; record: Assessment }
  | { kind: 'risk'; record: Risk }
  | { kind: 'control'; record: Control; riskId: string }
  | { kind: 'treatment'; record: Treatment; riskId: string }

export function RecordActions({
  permissions,
  onEdit,
  onDelete,
}: {
  permissions?: RecordPermissions
  onEdit: () => void
  onDelete: () => void
}) {
  const editReason = permissions?.editReason || 'Bạn không có quyền sửa hồ sơ này.'
  const deleteReason = permissions?.deleteReason || 'Bạn không có quyền xóa hồ sơ này.'
  return (
    <div>
      <div className="risk-acceptance-actions">
        <button
          type="button"
          className="btn secondary"
          disabled={!permissions?.canEdit}
          title={!permissions?.canEdit ? editReason : undefined}
          onClick={onEdit}
        >
          Sửa
        </button>
        <button
          type="button"
          className="btn secondary"
          disabled={!permissions?.canDelete}
          title={!permissions?.canDelete ? deleteReason : undefined}
          onClick={onDelete}
        >
          Xóa
        </button>
      </div>
      {!permissions?.canEdit && <p className="risk-acceptance-note">Sửa: {editReason}</p>}
      {!permissions?.canDelete && <p className="risk-acceptance-note">Xóa: {deleteReason}</p>}
    </div>
  )
}

export function ReviewHistory({ reviews = [] }: { reviews?: Review[] }) {
  const labels: Record<string, string> = {
    SUBMIT: 'Trình duyệt',
    APPROVE: 'Phê duyệt',
    RETURN_FOR_CHANGES: 'Trả lại để sửa',
    ACCEPT_RESIDUAL: 'Chấp nhận rủi ro còn lại',
    CLOSE: 'Đóng hồ sơ',
  }
  return (
    <section>
      <h3>Lịch sử quyết định</h3>
      {!reviews.length && <p className="muted">Chưa có quyết định rà soát hoặc phê duyệt.</p>}
      {reviews.map(review => (
        <article key={review.id}>
          <b>{labels[review.decision] || review.decision}</b>
          <p>
            {review.reviewer.fullName} · {new Date(review.createdAt).toLocaleString('vi-VN')}
          </p>
          <p>{review.note}</p>
        </article>
      ))}
    </section>
  )
}

export function AssessmentDetail({
  assessment,
  onClose,
  onEdit,
  onDelete,
  onOpenRisk,
  onReview,
}: {
  assessment: Assessment
  onClose: () => void
  onEdit: () => void
  onDelete: () => void
  onOpenRisk: (risk: Risk) => void
  onReview: (decision: 'SUBMIT' | 'APPROVE' | 'RETURN_FOR_CHANGES', note: string) => Promise<void>
}) {
  const [note, setNote] = useState(''),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const close = () => {
    if (!busy.current) onClose()
  }
  const review = async (decision: 'SUBMIT' | 'APPROVE' | 'RETURN_FOR_CHANGES') => {
    if (busy.current || !note.trim()) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      await onReview(decision, note)
      setNote('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể lưu quyết định.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  return (
    <div className="risk-detail-backdrop" onMouseDown={event => event.target === event.currentTarget && close()}>
      <aside className="risk-detail" role="dialog" aria-modal="true" aria-label={`Chi tiết ${assessment.assessmentNo}`}>
        <header>
          <div>
            <small>
              {assessment.assessmentNo} · {assessmentLabels[assessment.status]}
            </small>
            <h2>{assessment.title}</h2>
          </div>
          <button className="icon-btn" disabled={saving} onClick={close} aria-label="Đóng chi tiết đợt">
            <X size={20} />
          </button>
        </header>
        <div className="risk-detail-body">
          <section>
            <RecordActions permissions={assessment.permissions} onEdit={onEdit} onDelete={onDelete} />
            <h3>Thông tin đợt đánh giá</h3>
            <dl>
              {[
                ['Chủ sở hữu', assessment.owner.fullName],
                ['Người phê duyệt', assessment.approver?.fullName || 'Chưa chỉ định'],
                ['Phòng ban', assessment.department?.name || 'Toàn công ty'],
                ['Phương pháp', assessment.methodology],
                ['Ngày bắt đầu', date(assessment.startDate)],
                ['Ngày hoàn thành dự kiến', date(assessment.targetDate)],
                ['Ngày rà soát tiếp theo', date(assessment.nextReviewAt)],
                ['Đã trình duyệt', date(assessment.submittedAt)],
                ['Đã phê duyệt', date(assessment.approvedAt)],
                ['Đã đóng', date(assessment.closedAt)],
              ].map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <article>
              <b>Phạm vi</b>
              <p>{assessment.scope}</p>
            </article>
            <article>
              <b>Mô tả</b>
              <p>{assessment.description || 'Chưa ghi nhận'}</p>
            </article>
          </section>
          <section>
            <h3>Rủi ro liên quan ({assessment.risks?.length ?? assessment._count?.risks ?? 0})</h3>
            {assessment.risks?.map(risk => (
              <article key={risk.id}>
                <button className="risk-link" onClick={() => onOpenRisk(risk)}>
                  {risk.riskNo} · {risk.title}
                </button>
                <p>{statusLabels[risk.status]}</p>
              </article>
            ))}
            {!assessment.risks?.length && <p className="muted">Chưa có rủi ro liên quan.</p>}
          </section>
          <ReviewHistory reviews={assessment.reviews} />
          {['DRAFT', 'IN_REVIEW'].includes(assessment.status) && (
            <section>
              <h3>Quyết định đợt đánh giá</h3>
              <label>
                Căn cứ quyết định
                <textarea rows={3} value={note} onChange={event => setNote(event.target.value)} />
              </label>
              <div className="risk-acceptance-actions">
                {assessment.status === 'DRAFT' ? (
                  <button
                    className="btn primary"
                    disabled={saving || !note.trim()}
                    onClick={() => void review('SUBMIT')}
                  >
                    Trình duyệt
                  </button>
                ) : (
                  <>
                    <button
                      className="btn primary"
                      disabled={saving || !note.trim()}
                      onClick={() => void review('APPROVE')}
                    >
                      Phê duyệt
                    </button>
                    <button
                      className="btn secondary"
                      disabled={saving || !note.trim()}
                      onClick={() => void review('RETURN_FOR_CHANGES')}
                    >
                      Trả lại
                    </button>
                  </>
                )}
              </div>
              {error && (
                <p className="risk-form-error" role="alert">
                  {error}
                </p>
              )}
            </section>
          )}
        </div>
      </aside>
    </div>
  )
}

export function DeleteDialog({
  target,
  onClose,
  onDelete,
}: {
  target: DeleteTarget
  onClose: () => void
  onDelete: (target: DeleteTarget) => Promise<void>
}) {
  const [error, setError] = useState(''),
    [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const close = () => {
    if (!busy.current) onClose()
  }
  const remove = async () => {
    if (busy.current || !target.record.permissions?.canDelete) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      await onDelete(target)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể xóa hồ sơ.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  const code =
    target.kind === 'assessment'
      ? target.record.assessmentNo
      : target.kind === 'risk'
        ? target.record.riskNo
        : target.kind === 'control'
          ? target.record.controlCode || target.record.id
          : target.record.id
  const counts =
    target.kind === 'assessment'
      ? `${target.record.risks?.length ?? target.record._count?.risks ?? 0} rủi ro; ${target.record.reviews?.length || 0} quyết định rà soát. Đợt chỉ được xóa khi cả hai số bằng 0.`
      : target.kind === 'risk'
        ? `${target.record.controls.length} biện pháp kiểm soát và ${target.record.treatments.length} hành động nháp sẽ bị xóa; ${target.record.assets.length} liên kết tài sản và ${target.record.incidents.length} liên kết sự cố sẽ được gỡ. Tài sản và sự cố gốc được giữ.`
        : '0 đối tượng con. Chỉ hồ sơ được chọn sẽ bị xóa.'
  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 130 }}
      onMouseDown={event => event.target === event.currentTarget && close()}
    >
      <div className="modal risk-modal" role="dialog" aria-modal="true" aria-labelledby="risk-delete-title">
        <div className="modal-head">
          <h2 id="risk-delete-title">Xác nhận xóa</h2>
          <button className="icon-btn" disabled={saving} onClick={close} aria-label="Hủy xóa">
            <X size={20} />
          </button>
        </div>
        <div className="risk-form-grid">
          <p className="wide">
            <b>
              {code} · {target.record.title}
            </b>
          </p>
          <p className="wide">{counts}</p>
          <p className="wide">Thao tác này không thể hoàn tác. Nhật ký kiểm toán được giữ.</p>
          {!target.record.permissions?.canDelete && (
            <p className="risk-form-error wide">
              {target.record.permissions?.deleteReason || 'Bạn không có quyền xóa hồ sơ này.'}
            </p>
          )}
          {error && (
            <p className="risk-form-error wide" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal-actions">
          <button className="btn secondary" disabled={saving} onClick={close}>
            Hủy
          </button>
          <button
            className="btn primary"
            disabled={saving || !target.record.permissions?.canDelete}
            onClick={() => void remove()}
          >
            {saving ? 'Đang xóa…' : 'Xóa'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function ControlModal({
  control,
  onClose,
  onSave,
}: {
  control?: Control
  onClose: () => void
  onSave: (body: Record<string, unknown>) => Promise<void>
}) {
  const [initial] = useState(() =>
    loadControlForm(control || { title: '', framework: 'ISO/IEC 27001', status: 'PLANNED' }),
  )
  const [form, setForm] = useState(initial),
    [saving, setSaving] = useState(false),
    [error, setError] = useState('')
  const busy = useRef(false)
  const close = () => {
    if (!busy.current) onClose()
  }
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      const payload = control ? updateControlPayload(form, initial) : createControlPayload(form)
      await onSave(payload)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể lưu kiểm soát.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  const set = (key: keyof typeof form, value: string) => setForm(current => ({ ...current, [key]: value }))
  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 120 }}
      onMouseDown={event => event.target === event.currentTarget && close()}
    >
      <form
        className="modal risk-modal"
        role="dialog"
        aria-modal="true"
        aria-label={control ? 'Sửa biện pháp kiểm soát' : 'Thêm biện pháp kiểm soát'}
        onSubmit={submit}
      >
        <div className="modal-head">
          <h2>{control ? 'Sửa biện pháp kiểm soát' : 'Thêm biện pháp kiểm soát'}</h2>
          <button type="button" className="icon-btn" disabled={saving} onClick={close} aria-label="Đóng biểu mẫu">
            <X size={20} />
          </button>
        </div>
        <div className="risk-form-grid">
          <label>
            Tên biện pháp
            <input
              autoFocus
              required
              maxLength={250}
              value={form.title}
              onChange={event => set('title', event.target.value)}
            />
          </label>
          <label>
            Mã kiểm soát
            <input maxLength={80} value={form.controlCode} onChange={event => set('controlCode', event.target.value)} />
          </label>
          <label>
            Khung tiêu chuẩn
            <input maxLength={100} value={form.framework} onChange={event => set('framework', event.target.value)} />
          </label>
          <label>
            Trạng thái
            <select value={form.status} onChange={event => set('status', event.target.value)}>
              {Object.entries({
                PLANNED: 'Dự kiến',
                PARTIAL: 'Một phần',
                IMPLEMENTED: 'Đã triển khai',
                INEFFECTIVE: 'Không hiệu lực',
                NOT_APPLICABLE: 'Không áp dụng',
              }).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Hiệu lực (%)
            <input
              type="number"
              min={0}
              max={100}
              step={1}
              value={form.effectiveness}
              onChange={event => set('effectiveness', event.target.value)}
            />
          </label>
          <label>
            Mô tả
            <textarea rows={3} value={form.description} onChange={event => set('description', event.target.value)} />
          </label>
          <label className="wide">
            Bằng chứng
            <textarea rows={3} value={form.evidence} onChange={event => set('evidence', event.target.value)} />
          </label>
          {error && (
            <p className="risk-form-error wide" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" disabled={saving} onClick={close}>
            Hủy
          </button>
          <button className="btn primary" disabled={saving}>
            <Check size={16} />
            {saving ? 'Đang lưu…' : control ? 'Lưu thay đổi' : 'Thêm kiểm soát'}
          </button>
        </div>
      </form>
    </div>
  )
}

export function TreatmentModal({
  treatment,
  operators,
  complete,
  onClose,
  onSave,
}: {
  treatment?: Treatment
  operators: Lookup[]
  complete?: boolean
  onClose: () => void
  onSave: (body: Record<string, unknown>) => Promise<void>
}) {
  const [initial] = useState(() =>
    loadTreatmentForm(
      treatment || { title: '', assignee: { id: operators[0]?.id || '' }, dueDate: '', status: 'PLANNED', progress: 0 },
    ),
  )
  const [form, setForm] = useState(() => (complete ? { ...initial, status: 'COMPLETED', progress: 100 } : initial))
  const [saving, setSaving] = useState(false),
    [error, setError] = useState('')
  const busy = useRef(false),
    canReassign = !treatment || Boolean(treatment.permissions?.canReassign)
  const users = mergeLinkedOptions(operators, treatment ? [treatment.assignee] : [])
  const close = () => {
    if (!busy.current) onClose()
  }
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      const payload = treatment ? updateTreatmentPayload(form, initial, canReassign) : createTreatmentPayload(form)
      await onSave(payload)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể lưu hành động.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  const set = (key: keyof typeof form, value: string) => setForm(current => ({ ...current, [key]: value }))
  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 120 }}
      onMouseDown={event => event.target === event.currentTarget && close()}
    >
      <form
        className="modal risk-modal"
        role="dialog"
        aria-modal="true"
        aria-label={treatment ? 'Sửa hành động xử lý' : 'Giao hành động xử lý'}
        onSubmit={submit}
      >
        <div className="modal-head">
          <h2>{treatment ? 'Sửa hành động xử lý' : 'Giao hành động xử lý'}</h2>
          <button type="button" className="icon-btn" disabled={saving} onClick={close} aria-label="Đóng biểu mẫu">
            <X size={20} />
          </button>
        </div>
        <div className="risk-form-grid">
          <label className="wide">
            Tiêu đề
            <input
              autoFocus
              required
              maxLength={250}
              value={form.title}
              onChange={event => set('title', event.target.value)}
            />
          </label>
          <label>
            Người được giao
            <select
              required
              disabled={!canReassign}
              value={form.assigneeId}
              onChange={event => set('assigneeId', event.target.value)}
            >
              <option value="">Chọn người xử lý</option>
              {users.map(user => (
                <option value={user.id} key={user.id}>
                  {user.fullName}
                </option>
              ))}
            </select>
            {!canReassign && <small>Chỉ Admin được đổi người được giao.</small>}
          </label>
          <label>
            Hạn xử lý
            <input type="date" required value={form.dueDate} onChange={event => set('dueDate', event.target.value)} />
          </label>
          <label className="wide">
            Mô tả
            <textarea rows={3} value={form.description} onChange={event => set('description', event.target.value)} />
          </label>
          {treatment && (
            <>
              <label>
                Trạng thái
                <select value={form.status} onChange={event => set('status', event.target.value)}>
                  {Object.entries({
                    PLANNED: 'Dự kiến',
                    IN_PROGRESS: 'Đang thực hiện',
                    COMPLETED: 'Hoàn tất',
                    CANCELLED: 'Đã hủy',
                  }).map(([value, label]) => (
                    <option value={value} key={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Tiến độ (%)
                <input
                  type="number"
                  required
                  min={0}
                  max={100}
                  step={1}
                  value={form.progress}
                  onChange={event => set('progress', event.target.value)}
                />
              </label>
              <label className="wide">
                Kết quả
                <textarea
                  rows={3}
                  required={form.status === 'COMPLETED'}
                  value={form.outcome}
                  onChange={event => set('outcome', event.target.value)}
                />
              </label>
              {treatment.completedAt && <p className="wide">Đã hoàn tất: {date(treatment.completedAt)}</p>}
            </>
          )}
          {error && (
            <p className="risk-form-error wide" role="alert">
              {error}
            </p>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" disabled={saving} onClick={close}>
            Hủy
          </button>
          <button className="btn primary" disabled={saving}>
            <Check size={16} />
            {saving ? 'Đang lưu…' : treatment ? 'Lưu thay đổi' : 'Giao xử lý'}
          </button>
        </div>
      </form>
    </div>
  )
}
