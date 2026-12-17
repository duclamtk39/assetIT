import { useEffect, useRef, useState } from 'react'
import { complianceApi as api } from './compliance-api'
import { documentRoute, sourceRouteReason } from './evidence-links'
import { DeleteConfirm } from './DeleteConfirm'
import type { ComplianceDocument, EvidenceDetail, EvidenceSource } from './types'
import { documentStatusLabels } from './types'

const message = (error: unknown) => (error instanceof Error ? error.message : 'Không thể tải bằng chứng.')
type LinkedDocument = EvidenceDetail['documents']['data'][number]
type DocumentPage = { data: ComplianceDocument[]; total: number }

export function SourceReference({
  source,
  role,
  goRoute,
}: {
  source: EvidenceSource | null
  role: string
  goRoute: (route: string) => void
}) {
  if (!source) return <p className="muted">Không dùng nguồn phân hệ.</p>
  const reason = sourceRouteReason(source, role)
  return (
    <div className="compliance-source">
      <b>{source.module}</b>
      <p>{source.description}</p>
      <button
        type="button"
        className="btn secondary"
        disabled={!!reason}
        title={reason}
        aria-label={'Xem phân hệ: ' + source.module}
        onClick={() => goRoute(source.route)}
      >
        Xem phân hệ: {source.module}
      </button>
      {reason && (
        <p className="compliance-hint">
          {source.route} · {reason}
        </p>
      )}
    </div>
  )
}

export function EvidenceDocuments({
  controlId,
  goRoute,
  onChanged,
  onLoaded,
  onBusyChange,
  disabled = false,
}: {
  controlId: string
  goRoute: (route: string) => void
  onChanged: () => Promise<void>
  onLoaded: (detail: EvidenceDetail) => void
  onBusyChange: (busy: boolean) => void
  disabled?: boolean
}) {
  const [detail, setDetail] = useState<EvidenceDetail>()
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [linkError, setLinkError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const mounted = useRef(true)
  const [picker, setPicker] = useState(false)
  const [search, setSearch] = useState('')
  const [candidatePage, setCandidatePage] = useState(1)
  const [candidates, setCandidates] = useState<DocumentPage>()
  const [candidateError, setCandidateError] = useState('')
  const [candidateLoading, setCandidateLoading] = useState(false)
  const [removing, setRemoving] = useState<LinkedDocument>()

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => {
    let active = true
    setLoading(true)
    api
      .get<EvidenceDetail>(`/compliance/controls/${controlId}/evidence?page=${page}&limit=20`)
      .then(value => {
        if (active) {
          setDetail(value)
          onLoaded(value)
          setError('')
        }
      })
      .catch(reason => {
        if (active) setError(message(reason))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [controlId, page, reload, onLoaded])
  useEffect(() => {
    if (!picker) return
    let active = true
    setCandidateLoading(true)
    setCandidates(undefined)
    const timer = setTimeout(
      () => {
        const params = new URLSearchParams({
          status: 'DRAFT',
          search: search.trim(),
          page: String(candidatePage),
          limit: '20',
        })
        api
          .get<DocumentPage>('/compliance/documents?' + params)
          .then(value => {
            if (active) {
              setCandidates(value)
              setCandidateError('')
            }
          })
          .catch(reason => {
            if (active) setCandidateError(message(reason))
          })
          .finally(() => {
            if (active) setCandidateLoading(false)
          })
      },
      search ? 200 : 0,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [picker, search, candidatePage, reload])

  const refresh = async () => {
    if (!mounted.current) return
    setReload(value => value + 1)
    await onChanged()
  }
  const changeLink = async (documentId: string, linked: boolean) => {
    if (pending.current || disabled || !detail?.permissions.canManageDocuments) return
    pending.current = true
    setBusy(true)
    onBusyChange(true)
    setError('')
    setLinkError('')
    try {
      const path = `/compliance/controls/${controlId}/documents/${documentId}`
      if (linked) await api.put(path)
      else await api.delete(path)
      if (!mounted.current) return
      setNotice(linked ? 'Đã gắn tài liệu.' : 'Đã gỡ liên kết tài liệu.')
      setPicker(false)
      await refresh()
    } catch (reason) {
      if (mounted.current) {
        setLinkError(message(reason))
        await refresh()
      }
      throw reason
    } finally {
      pending.current = false
      if (mounted.current) {
        setBusy(false)
        onBusyChange(false)
      }
    }
  }

  return (
    <>
      {(error || linkError) && (
        <div className="compliance-error" role="alert">
          {error || linkError}
        </div>
      )}
      {notice && (
        <p className="compliance-notice" role="status">
          {notice}
        </p>
      )}
      {loading && <p role="status">Đang tải bằng chứng…</p>}
      {!loading && error && (
        <button type="button" className="btn secondary" onClick={() => setReload(value => value + 1)}>
          Thử lại
        </button>
      )}
      {detail && (
        <>
          <section>
            <h3>Tài liệu liên kết ({detail.documents.total})</h3>
            <p className="compliance-hint">
              Bản nháp chưa được phê duyệt. Tài liệu đã chốt chỉ được xem; hãy tạo phiên bản mới để thay đổi.
            </p>
            <div className="compliance-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>TÀI LIỆU</th>
                    <th>TRẠNG THÁI</th>
                    <th>TỆP</th>
                    <th>THAO TÁC</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.documents.data.map(doc => (
                    <tr key={doc.id}>
                      <td>
                        <b>{doc.documentCode}</b>
                        <small>{doc.title}</small>
                      </td>
                      <td>
                        <span className={'compliance-badge ' + doc.status.toLowerCase()}>
                          {documentStatusLabels[doc.status]}
                        </span>
                      </td>
                      <td>{doc.fileCount}</td>
                      <td>
                        <button
                          type="button"
                          className="btn secondary"
                          disabled={disabled || busy}
                          aria-label={'Xem ' + doc.documentCode}
                          onClick={() => goRoute(documentRoute(doc.id, 'view', controlId))}
                        >
                          Xem
                        </button>
                        {doc.permissions.canEdit && (
                          <>
                            <button
                              type="button"
                              className="btn secondary"
                              disabled={disabled || busy}
                              aria-label={'Sửa ' + doc.documentCode}
                              onClick={() => goRoute(documentRoute(doc.id, 'edit', controlId))}
                            >
                              Sửa
                            </button>
                            <button
                              type="button"
                              className="btn secondary"
                              disabled={disabled || busy}
                              aria-label={'Gỡ ' + doc.documentCode}
                              onClick={() => setRemoving(doc)}
                            >
                              Gỡ liên kết
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="compliance-soa-actions">
              <button
                type="button"
                className="btn secondary"
                disabled={disabled || busy || loading || page === 1}
                onClick={() => setPage(value => value - 1)}
              >
                Trang trước
              </button>
              <span>Trang {page}</span>
              <button
                type="button"
                className="btn secondary"
                disabled={disabled || busy || loading || page * 20 >= detail.documents.total}
                onClick={() => setPage(value => value + 1)}
              >
                Trang sau
              </button>
            </div>
            {detail.permissions.canManageDocuments && (
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn secondary"
                  disabled={disabled || busy}
                  onClick={() => {
                    setPicker(value => !value)
                    setCandidatePage(1)
                  }}
                >
                  Gắn tài liệu nháp
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={disabled || busy}
                  onClick={() => goRoute(documentRoute(null, 'create', controlId))}
                >
                  Tạo tài liệu mới
                </button>
              </div>
            )}
            {picker && (
              <section aria-label="Gắn tài liệu nháp">
                <label>
                  Tìm tài liệu nháp
                  <input
                    value={search}
                    onChange={event => {
                      setSearch(event.target.value)
                      setCandidatePage(1)
                    }}
                  />
                </label>
                {candidateError && <p role="alert">{candidateError}</p>}
                {candidateLoading && <p role="status">Đang tìm tài liệu…</p>}
                {candidates?.data.map(doc => {
                  const linked = doc.controls.some(link => link.controlCode === detail.control.code)
                  return (
                    <article className="compliance-file" key={doc.id}>
                      <div>
                        <b>
                          {doc.documentCode} · {doc.title}
                        </b>
                        <small>Bản nháp · {doc.files.length} tệp</small>
                      </div>
                      <button
                        type="button"
                        className="btn secondary"
                        disabled={disabled || busy || linked || !doc.permissions?.canEdit}
                        aria-label={'Gắn ' + doc.documentCode}
                        onClick={() => void changeLink(doc.id, true).catch(() => {})}
                      >
                        {linked ? 'Đã gắn' : 'Gắn'}
                      </button>
                    </article>
                  )
                })}
                {!candidateLoading && candidates?.data.length === 0 && <p>Không có tài liệu nháp phù hợp.</p>}
                <div className="compliance-soa-actions">
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={disabled || busy || candidateLoading || candidatePage === 1}
                    onClick={() => setCandidatePage(value => value - 1)}
                  >
                    Kết quả trước
                  </button>
                  <span>Trang {candidatePage}</span>
                  <button
                    type="button"
                    className="btn secondary"
                    disabled={
                      disabled || busy || candidateLoading || !candidates || candidatePage * 20 >= candidates.total
                    }
                    onClick={() => setCandidatePage(value => value + 1)}
                  >
                    Kết quả sau
                  </button>
                </div>
              </section>
            )}
          </section>
        </>
      )}
      {removing && (
        <DeleteConfirm
          title="Gỡ liên kết tài liệu"
          confirmLabel="Gỡ liên kết"
          consequence="Có thể gắn lại khi tài liệu còn là bản nháp."
          onClose={() => setRemoving(undefined)}
          onConfirm={() => changeLink(removing.id, false)}
        >
          <p>
            Gỡ {removing.documentCode} khỏi {detail?.control.code}?
          </p>
          <p>Thao tác chỉ bỏ liên kết này, không xóa tài liệu hoặc tệp và không ảnh hưởng kiểm soát khác.</p>
        </DeleteConfirm>
      )}
    </>
  )
}
