import { useRef, useState } from 'react'
import { Check, Plus, X } from 'lucide-react'
import type { Asset } from '../../types'
import type { Assessment, Criteria, Lookup, Risk, LinkOption } from './risk-types'
import { cellLevel, levelLabels, strategyLabels } from './risk-display'
import {
  createRiskPayload,
  loadAssessmentForm,
  loadRiskForm,
  updateAssessmentPayload,
  updateRiskPayload,
  createAssessmentPayload,
  mergeLinkedOptions,
  type AssessmentFormValues,
  type RiskFormValues,
} from './risk-form'

export function AssessmentModal({
  operators,
  departments,
  assessment,
  onClose,
  onSave,
}: {
  operators: Lookup[]
  departments: Lookup[]
  assessment?: Assessment
  onClose: () => void
  onSave: (body: Record<string, unknown>) => Promise<void>
}) {
  const [initial] = useState<AssessmentFormValues>(() =>
    assessment
      ? loadAssessmentForm(assessment)
      : {
          title: '',
          description: '',
          scope: '',
          methodology: 'ISO_27005_NIST_800_30',
          ownerId: operators[0]?.id || '',
          approverId: operators[1]?.id || '',
          departmentId: '',
          startDate: new Date().toISOString().slice(0, 10),
          targetDate: '',
          nextReviewAt: '',
        },
  )
  const [form, setForm] = useState(initial),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const close = () => {
    if (!busy.current) onClose()
  }
  const users = mergeLinkedOptions(
    operators,
    assessment ? [assessment.owner, ...(assessment.approver ? [assessment.approver] : [])] : [],
  )
  const deps = mergeLinkedOptions(departments, assessment?.department ? [assessment.department] : [])
  const set = (key: keyof AssessmentFormValues, value: string) => setForm(current => ({ ...current, [key]: value }))
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      await onSave(assessment ? updateAssessmentPayload(form, initial) : createAssessmentPayload(form))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể tạo đợt đánh giá')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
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
        aria-label={assessment ? `Sửa ${assessment.assessmentNo}` : 'Tạo đợt đánh giá rủi ro'}
        onSubmit={submit}
      >
        <div className="modal-head">
          <div>
            <h2>{assessment ? `Sửa ${assessment.assessmentNo}` : 'Tạo đợt đánh giá rủi ro'}</h2>
            <p>Xác định phạm vi, trách nhiệm và chu kỳ rà soát trước khi ghi nhận rủi ro.</p>
          </div>
          <button type="button" className="icon-btn" onClick={close} disabled={saving}>
            <X size={20} />
          </button>
        </div>
        <div className="risk-form-grid">
          <label className="wide">
            Tên đợt đánh giá
            <input autoFocus required value={form.title} onChange={e => set('title', e.target.value)} />
          </label>
          <label className="wide">
            Phạm vi đánh giá
            <textarea
              required
              rows={3}
              value={form.scope}
              onChange={e => set('scope', e.target.value)}
              placeholder="Hệ thống, tài sản, dịch vụ, dữ liệu và quy trình nằm trong phạm vi..."
            />
          </label>
          <label>
            Chủ sở hữu
            <select required value={form.ownerId} onChange={e => set('ownerId', e.target.value)}>
              <option value="">Chọn người chịu trách nhiệm</option>
              {users.map(item => (
                <option value={item.id} key={item.id}>
                  {item.fullName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Người phê duyệt
            <select value={form.approverId} onChange={e => set('approverId', e.target.value)}>
              <option value="">Chỉ định sau</option>
              {users
                .filter(item => item.id !== form.ownerId)
                .map(item => (
                  <option value={item.id} key={item.id}>
                    {item.fullName}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Phòng ban / phạm vi
            <select value={form.departmentId} onChange={e => set('departmentId', e.target.value)}>
              <option value="">Toàn công ty</option>
              {deps.map(item => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Phương pháp
            <select value={form.methodology} onChange={e => set('methodology', e.target.value)}>
              {!['ISO_27005_NIST_800_30', 'NIST_CSF_2', 'INTERNAL'].includes(form.methodology) && (
                <option value={form.methodology}>{form.methodology}</option>
              )}
              <option value="ISO_27005_NIST_800_30">ISO/IEC 27005 + NIST SP 800-30</option>
              <option value="NIST_CSF_2">NIST CSF 2.0</option>
              <option value="INTERNAL">Khung nội bộ</option>
            </select>
          </label>
          <label>
            Ngày bắt đầu
            <input type="date" required value={form.startDate} onChange={e => set('startDate', e.target.value)} />
          </label>
          <label>
            Ngày hoàn thành dự kiến
            <input type="date" value={form.targetDate} onChange={e => set('targetDate', e.target.value)} />
          </label>
          <label>
            Ngày rà soát tiếp theo
            <input type="date" value={form.nextReviewAt} onChange={e => set('nextReviewAt', e.target.value)} />
          </label>
          <label>
            Mô tả
            <textarea rows={2} value={form.description} onChange={e => set('description', e.target.value)} />
          </label>
          {error && (
            <div className="risk-form-error wide" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" onClick={close} disabled={saving}>
            Hủy
          </button>
          <button className="btn primary" disabled={saving}>
            <Check size={16} />
            {saving ? 'Đang lưu…' : assessment ? 'Lưu thay đổi' : 'Tạo đợt đánh giá'}
          </button>
        </div>
      </form>
    </div>
  )
}

export function RiskModal({
  assessments,
  operators,
  departments,
  assets,
  incidents,
  risk,
  criteria,
  onClose,
  onSave,
}: {
  assessments: Assessment[]
  operators: Lookup[]
  departments: Lookup[]
  assets: Asset[]
  incidents: LinkOption[]
  risk?: Risk
  criteria?: Criteria
  onClose: () => void
  onSave: (body: Record<string, unknown>) => Promise<void>
}) {
  const [initial] = useState<RiskFormValues>(() =>
    risk
      ? loadRiskForm(risk)
      : {
          assessmentId: assessments.find(item => item.permissions?.canManageRisks)?.id || '',
          title: '',
          category: 'An toàn thông tin',
          scenario: '',
          threat: '',
          vulnerability: '',
          existingControls: '',
          likelihood: 3,
          impact: 3,
          residualLikelihood: '',
          residualImpact: '',
          treatmentStrategy: 'MITIGATE',
          acceptanceRationale: '',
          ownerId: operators[0]?.id || '',
          departmentId: '',
          dueDate: '',
          nextReviewAt: '',
          assetIds: [],
          incidentIds: [],
        },
  )
  const [form, setForm] = useState(initial),
    [error, setError] = useState(''),
    [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const close = () => {
    if (!busy.current) onClose()
  }
  const set = (key: keyof RiskFormValues, value: string | string[]) =>
    setForm(current => ({ ...current, [key]: value }))
  const users = mergeLinkedOptions(operators, risk ? [risk.owner] : [])
  const deps = mergeLinkedOptions(departments, risk?.department ? [risk.department] : [])
  const assetOptions = mergeLinkedOptions(
    assets.filter(item => item.apiId).map(item => ({ id: item.apiId!, label: `${item.code} · ${item.name}` })),
    risk?.assets.map(({ asset }) => ({ id: asset.id, label: `${asset.assetTag} · ${asset.name}` })) || [],
  )
  const incidentOptions = mergeLinkedOptions(
    incidents,
    risk?.incidents.map(({ incident }) => ({ id: incident.id, label: `${incident.incidentNo} · ${incident.title}` })) ||
      [],
  )
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      if (!risk && !assessments.find(item => item.id === form.assessmentId)?.permissions?.canManageRisks)
        throw new Error('Đợt đánh giá đang khóa việc quản lý rủi ro.')
      await onSave(risk ? updateRiskPayload(form, initial) : createRiskPayload(form))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể ghi nhận rủi ro')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  const inherent = Number(form.likelihood) * Number(form.impact),
    inherentLevel = cellLevel(criteria, Number(form.likelihood), Number(form.impact)),
    residual =
      form.residualLikelihood && form.residualImpact
        ? Number(form.residualLikelihood) * Number(form.residualImpact)
        : 0,
    residualLevel =
      form.residualLikelihood && form.residualImpact
        ? cellLevel(criteria, Number(form.residualLikelihood), Number(form.residualImpact))
        : undefined,
    residualRule = residualLevel ? criteria?.acceptanceCriteria.find(item => item.level === residualLevel) : undefined
  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 120 }}
      onMouseDown={event => event.target === event.currentTarget && close()}
    >
      <form
        className="modal risk-modal risk-item-modal"
        role="dialog"
        aria-modal="true"
        aria-label={risk ? `Sửa ${risk.riskNo}` : 'Ghi nhận rủi ro CNTT'}
        onSubmit={submit}
      >
        <div className="modal-head">
          <div>
            <h2>{risk ? `Sửa ${risk.riskNo}` : 'Ghi nhận rủi ro CNTT'}</h2>
            <p>Mô tả theo kịch bản: tài sản/phạm vi – mối đe dọa – điểm yếu – ảnh hưởng.</p>
          </div>
          <button type="button" className="icon-btn" onClick={close} disabled={saving}>
            <X size={20} />
          </button>
        </div>
        <div className="risk-form-grid">
          <label>
            Đợt đánh giá
            <select
              required
              disabled={Boolean(risk)}
              value={form.assessmentId}
              onChange={e => set('assessmentId', e.target.value)}
            >
              {risk && !assessments.some(item => item.id === risk.assessment.id) && (
                <option value={risk.assessment.id}>
                  {risk.assessment.assessmentNo} · {risk.assessment.title}
                </option>
              )}
              {assessments
                .filter(item => item.id === risk?.assessment.id || item.permissions?.canManageRisks)
                .map(item => (
                  <option value={item.id} key={item.id}>
                    {item.assessmentNo} · {item.title}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Nhóm rủi ro
            <select value={form.category} onChange={e => set('category', e.target.value)}>
              {risk && <option value={risk.category}>{risk.category}</option>}
              {[
                'An toàn thông tin',
                'Hạ tầng mạng',
                'Phần cứng',
                'Phần mềm',
                'Dịch vụ số',
                'Dữ liệu',
                'Nhà cung cấp',
                'Liên tục kinh doanh',
                'Tuân thủ',
                'Khác',
              ].map(item => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label className="wide">
            Tiêu đề rủi ro
            <input autoFocus required value={form.title} onChange={e => set('title', e.target.value)} />
          </label>
          <label className="wide">
            Kịch bản rủi ro
            <textarea
              required
              rows={2}
              value={form.scenario}
              onChange={e => set('scenario', e.target.value)}
              placeholder="Điều gì có thể xảy ra và gây ra kết quả nào?"
            />
          </label>
          <label>
            Mối đe dọa
            <textarea required rows={2} value={form.threat} onChange={e => set('threat', e.target.value)} />
          </label>
          <label>
            Điểm yếu / lỗ hổng
            <textarea
              required
              rows={2}
              value={form.vulnerability}
              onChange={e => set('vulnerability', e.target.value)}
            />
          </label>
          <label className="wide">
            Biện pháp kiểm soát hiện có
            <textarea rows={2} value={form.existingControls} onChange={e => set('existingControls', e.target.value)} />
          </label>
          <h3 className="wide">Đánh giá rủi ro vốn có</h3>
          <label>
            Xác suất (1–5)
            <select value={form.likelihood} onChange={e => set('likelihood', e.target.value)}>
              {[1, 2, 3, 4, 5].map(item => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            Ảnh hưởng (1–5)
            <select value={form.impact} onChange={e => set('impact', e.target.value)}>
              {[1, 2, 3, 4, 5].map(item => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <div className={`risk-score-preview ${(inherentLevel || '').toLowerCase()}`}>
            <span>Rủi ro vốn có</span>
            <b>{inherentLevel ? `${inherent} · ${levelLabels[inherentLevel]}` : `${inherent}`}</b>
          </div>
          <label>
            Chiến lược
            <select value={form.treatmentStrategy} onChange={e => set('treatmentStrategy', e.target.value)}>
              {Object.entries(strategyLabels).map(([value, label]) => (
                <option value={value} key={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <h3 className="wide">Rủi ro còn lại sau kiểm soát</h3>
          <label>
            Xác suất còn lại
            <select value={form.residualLikelihood} onChange={e => set('residualLikelihood', e.target.value)}>
              <option value="">Chưa đánh giá</option>
              {[1, 2, 3, 4, 5].map(item => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <label>
            Ảnh hưởng còn lại
            <select value={form.residualImpact} onChange={e => set('residualImpact', e.target.value)}>
              <option value="">Chưa đánh giá</option>
              {[1, 2, 3, 4, 5].map(item => (
                <option key={item}>{item}</option>
              ))}
            </select>
          </label>
          <div className={`risk-score-preview ${(residualLevel || '').toLowerCase()}`}>
            <span>Rủi ro còn lại</span>
            <b>{residualLevel ? `${residual} · ${levelLabels[residualLevel]}` : 'Chưa đánh giá'}</b>
            {residualRule && !residualRule.acceptable && <small>{residualRule.rule}</small>}
          </div>
          <label>
            Chủ sở hữu
            <select required value={form.ownerId} onChange={e => set('ownerId', e.target.value)}>
              {users.map(item => (
                <option value={item.id} key={item.id}>
                  {item.fullName}
                </option>
              ))}
            </select>
          </label>
          <label>
            Phòng ban
            <select value={form.departmentId} onChange={e => set('departmentId', e.target.value)}>
              <option value="">Toàn công ty</option>
              {deps.map(item => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tài sản liên quan (chọn nhiều)
            <select
              multiple
              value={form.assetIds || []}
              onChange={e =>
                set(
                  'assetIds',
                  Array.from(e.currentTarget.selectedOptions, option => option.value),
                )
              }
            >
              {assetOptions.map(item => (
                <option value={item.id} key={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
            <small>Giữ Ctrl hoặc Cmd để chọn nhiều. Bỏ chọn để gỡ liên kết.</small>
          </label>
          <label>
            Sự cố liên quan (chọn nhiều)
            <select
              multiple
              value={form.incidentIds || []}
              onChange={e =>
                set(
                  'incidentIds',
                  Array.from(e.currentTarget.selectedOptions, option => option.value),
                )
              }
            >
              {incidentOptions.map(item => (
                <option value={item.id} key={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Hạn xử lý
            <input type="date" value={form.dueDate} onChange={e => set('dueDate', e.target.value)} />
          </label>
          <label>
            Ngày rà soát tiếp theo
            <input type="date" value={form.nextReviewAt} onChange={e => set('nextReviewAt', e.target.value)} />
          </label>
          {
            <label className="wide">
              Lý do chấp nhận
              <textarea
                required={form.treatmentStrategy === 'ACCEPT'}
                rows={2}
                value={form.acceptanceRationale}
                onChange={e => set('acceptanceRationale', e.target.value)}
              />
            </label>
          }
          {error && (
            <div className="risk-form-error wide" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" onClick={close} disabled={saving}>
            Hủy
          </button>
          <button className="btn primary" disabled={saving}>
            <Plus size={16} />
            {saving ? 'Đang lưu…' : risk ? 'Lưu thay đổi' : 'Ghi nhận rủi ro'}
          </button>
        </div>
      </form>
    </div>
  )
}
