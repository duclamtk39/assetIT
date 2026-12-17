import { useRef, useState } from 'react'
import { Check, ChevronRight, Plus, X } from 'lucide-react'
import type { Control, Criteria, Risk, Treatment } from './risk-types'
import { date, levelLabels, statusLabels, strategyLabels } from './risk-display'
import { RecordActions, ReviewHistory } from './risk-record-dialogs'

const controlStatus: Record<string, string> = {
  PLANNED: 'Dự kiến',
  PARTIAL: 'Một phần',
  IMPLEMENTED: 'Đã triển khai',
  INEFFECTIVE: 'Không hiệu lực',
  NOT_APPLICABLE: 'Không áp dụng',
}
const treatmentStatus: Record<string, string> = {
  PLANNED: 'Dự kiến',
  IN_PROGRESS: 'Đang thực hiện',
  COMPLETED: 'Hoàn tất',
  CANCELLED: 'Đã hủy',
}

export function RiskDetail({
  risk,
  criteria,
  onClose,
  onEdit,
  onDelete,
  onControl,
  onTreatment,
  onDeleteControl,
  onDeleteTreatment,
  reviewRisk,
}: {
  risk: Risk
  criteria?: Criteria
  onClose: () => void
  onEdit: () => void
  onDelete: () => void
  onControl: (record?: Control) => void
  onTreatment: (record?: Treatment, complete?: boolean) => void
  onDeleteControl: (record: Control) => void
  onDeleteTreatment: (record: Treatment) => void
  reviewRisk: (id: string, decision: 'ACCEPT_RESIDUAL' | 'CLOSE', note: string) => Promise<void>
}) {
  const [reviewNote, setReviewNote] = useState(''),
    [message, setMessage] = useState(''),
    [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const close = () => {
    if (!busy.current) onClose()
  }
  const residualRule = risk.residualLevel
    ? criteria?.acceptanceCriteria.find(item => item.level === risk.residualLevel)
    : undefined
  const decided = risk.status === 'ACCEPTED' || risk.status === 'CLOSED'
  // The API is the authority on all three conditions; mirroring them here only keeps the button from
  // offering an action that is certain to be refused.
  const canAccept = Boolean(residualRule?.acceptable && risk.residualLevel && risk.acceptanceRationale)
  const submitReview = async (decision: 'ACCEPT_RESIDUAL' | 'CLOSE') => {
    if (busy.current || !reviewNote.trim()) return
    busy.current = true
    setSaving(true)
    setMessage('')
    try {
      await reviewRisk(risk.id, decision, reviewNote)
      setReviewNote('')
      setMessage(decision === 'ACCEPT_RESIDUAL' ? 'Đã ghi nhận chấp nhận rủi ro còn lại.' : 'Đã đóng hồ sơ rủi ro.')
    } catch (reason) {
      setMessage(reason instanceof Error ? reason.message : 'Không thể lưu quyết định.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }
  return (
    <div className="risk-detail-backdrop" onMouseDown={event => event.target === event.currentTarget && close()}>
      <aside className="risk-detail" role="dialog" aria-modal="true" aria-label={`Chi tiết ${risk.riskNo}`}>
        <header>
          <div>
            <span className={`risk-level ${risk.inherentLevel.toLowerCase()}`}>
              {risk.inherentScore} · {levelLabels[risk.inherentLevel]}
            </span>
            <small>
              {risk.riskNo} · {risk.assessment.assessmentNo}
            </small>
            <h2>{risk.title}</h2>
            <p>
              {risk.category} · Chủ sở hữu: {risk.owner.fullName}
            </p>
          </div>
          <button className="icon-btn" disabled={saving} onClick={close} aria-label="Đóng chi tiết rủi ro">
            <X size={20} />
          </button>
        </header>
        <div className="risk-detail-body">
          <section>
            <RecordActions permissions={risk.permissions} onEdit={onEdit} onDelete={onDelete} />
            <h3>Kịch bản và phạm vi</h3>
            <dl>
              <div>
                <dt>Trạng thái</dt>
                <dd>{statusLabels[risk.status]}</dd>
              </div>
              <div>
                <dt>Chiến lược</dt>
                <dd>{strategyLabels[risk.treatmentStrategy]}</dd>
              </div>
              <div>
                <dt>Hạn xử lý</dt>
                <dd>{date(risk.dueDate)}</dd>
              </div>
              <div>
                <dt>Rà soát tiếp theo</dt>
                <dd>{date(risk.nextReviewAt)}</dd>
              </div>
            </dl>
            <article>
              <b>Kịch bản rủi ro</b>
              <p>{risk.scenario}</p>
            </article>
            <article>
              <b>Mối đe dọa</b>
              <p>{risk.threat}</p>
            </article>
            <article>
              <b>Điểm yếu / lỗ hổng</b>
              <p>{risk.vulnerability}</p>
            </article>
            <article>
              <b>Kiểm soát hiện có</b>
              <p>{risk.existingControls || 'Chưa ghi nhận'}</p>
            </article>
            {risk.assets.length > 0 && (
              <article>
                <b>Tài sản liên quan</b>
                {risk.assets.map(item => (
                  <p key={item.asset.id}>
                    {item.asset.assetTag} · {item.asset.name}
                  </p>
                ))}
              </article>
            )}
            {risk.incidents.length > 0 && (
              <article>
                <b>Sự cố liên quan</b>
                {risk.incidents.map(({ incident }) => (
                  <p key={incident.id}>
                    {incident.incidentNo} · {incident.title}
                  </p>
                ))}
              </article>
            )}
            <article>
              <b>Lý do chấp nhận</b>
              <p>{risk.acceptanceRationale || 'Chưa ghi nhận'}</p>
            </article>
          </section>
          <section className="risk-score-detail">
            <h3>Đánh giá rủi ro</h3>
            <div>
              <span>
                <small>Vốn có</small>
                <b className={risk.inherentLevel.toLowerCase()}>{risk.inherentScore}</b>
                <em>
                  Xác suất {risk.likelihood} × Ảnh hưởng {risk.impact}
                </em>
              </span>
              <ChevronRight />
              <span>
                <small>Còn lại</small>
                <b className={(risk.residualLevel || 'LOW').toLowerCase()}>{risk.residualScore || '—'}</b>
                <em>
                  {risk.residualScore
                    ? `Xác suất ${risk.residualLikelihood} × Ảnh hưởng ${risk.residualImpact}`
                    : 'Chưa đánh giá'}
                </em>
              </span>
            </div>
            <h3>Biện pháp kiểm soát ({risk.controls.length})</h3>
            {risk.controls.map(item => (
              <article key={item.id}>
                <b>
                  {item.controlCode && `${item.controlCode} · `}
                  {item.title}
                </b>
                <p>
                  {item.framework || 'Nội bộ'} · {controlStatus[item.status] || item.status}
                  {item.effectiveness != null && ` · Hiệu lực ${item.effectiveness}%`}
                </p>
                <p>{item.description || 'Chưa có mô tả'}</p>
                <p>Bằng chứng: {item.evidence || 'Chưa ghi nhận'}</p>
                <RecordActions
                  permissions={item.permissions}
                  onEdit={() => onControl(item)}
                  onDelete={() => onDeleteControl(item)}
                />
              </article>
            ))}
            <button
              className="btn secondary"
              disabled={!risk.permissions?.canEdit}
              title={risk.permissions?.editReason}
              onClick={() => onControl()}
            >
              Thêm kiểm soát
            </button>
          </section>
          <section>
            <h3>Kế hoạch xử lý ({risk.treatments.length})</h3>
            {risk.treatments.map(item => (
              <article key={item.id}>
                <b>{item.title}</b>
                <p>
                  {item.assignee.fullName} · Hạn {date(item.dueDate)} · {treatmentStatus[item.status] || item.status}
                </p>
                <p>{item.description || 'Chưa có mô tả'}</p>
                <progress max="100" value={item.progress} aria-label={`Tiến độ ${item.title}`} />{' '}
                <strong>{item.progress}%</strong>
                <p>
                  Kết quả: {item.outcome || 'Chưa ghi nhận'}
                  {item.completedAt && ` · Hoàn tất ${date(item.completedAt)}`}
                </p>
                <RecordActions
                  permissions={item.permissions}
                  onEdit={() => onTreatment(item)}
                  onDelete={() => onDeleteTreatment(item)}
                />
                {item.status !== 'COMPLETED' && item.status !== 'CANCELLED' && (
                  <button
                    className="btn secondary"
                    disabled={!item.permissions?.canEdit}
                    title={item.permissions?.editReason}
                    onClick={() => onTreatment(item, true)}
                  >
                    Hoàn tất
                  </button>
                )}
              </article>
            ))}
            <button
              className="btn primary"
              disabled={!risk.permissions?.canEdit}
              title={risk.permissions?.editReason}
              onClick={() => onTreatment()}
            >
              <Plus size={15} />
              Giao xử lý
            </button>
            {!risk.permissions?.canEdit && (
              <p className="risk-acceptance-note">
                {risk.permissions?.editReason || 'Bạn không có quyền thêm đối tượng con.'}
              </p>
            )}
            {message && (
              <p className="risk-detail-message" role="status">
                {message}
              </p>
            )}
          </section>
          <section className="risk-acceptance">
            <h3>Chấp nhận rủi ro còn lại</h3>
            {!residualRule ? (
              <p className="risk-acceptance-note">
                Chưa chấm điểm rủi ro còn lại. Phải có mức rủi ro còn lại trước khi trình phê duyệt theo ISO/IEC 27001
                §8.3.
              </p>
            ) : (
              <>
                <p className="risk-acceptance-note">
                  Mức còn lại{' '}
                  <span className={`risk-level ${residualRule.level.toLowerCase()}`}>{residualRule.label}</span> · thẩm
                  quyền: {residualRule.approver} · rà soát mỗi {residualRule.reviewMonths} tháng.
                </p>
                <p className="risk-acceptance-rule">{residualRule.rule}</p>
              </>
            )}
            {decided ? (
              <p className="risk-acceptance-note">
                Hồ sơ đã ở trạng thái {statusLabels[risk.status]}, không cần quyết định thêm.
              </p>
            ) : (
              <>
                <textarea
                  rows={2}
                  value={reviewNote}
                  onChange={e => setReviewNote(e.target.value)}
                  placeholder="Căn cứ phê duyệt: biện pháp đã áp dụng, lý do chấp nhận hoặc lý do đóng hồ sơ"
                />
                <div className="risk-acceptance-actions">
                  <button
                    className="btn primary"
                    disabled={saving || !canAccept || !reviewNote.trim()}
                    title={
                      residualRule && !residualRule.acceptable
                        ? residualRule.rule
                        : !risk.acceptanceRationale
                          ? 'Cần ghi lý do chấp nhận trong hồ sơ rủi ro trước'
                          : undefined
                    }
                    onClick={() => void submitReview('ACCEPT_RESIDUAL')}
                  >
                    <Check size={15} />
                    Chấp nhận rủi ro còn lại
                  </button>
                  <button
                    className="btn secondary"
                    disabled={saving || !reviewNote.trim()}
                    onClick={() => void submitReview('CLOSE')}
                  >
                    Đóng hồ sơ
                  </button>
                </div>
                <small className="risk-acceptance-note">
                  Chủ sở hữu rủi ro không được tự phê duyệt. Quyết định được ghi vào nhật ký kiểm toán.
                </small>
              </>
            )}
          </section>
          <ReviewHistory reviews={risk.reviews} />
        </div>
      </aside>
    </div>
  )
}
