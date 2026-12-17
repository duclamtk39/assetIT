import { useEffect, useRef, useState } from 'react'
import { Trash2, X } from 'lucide-react'
import { ApiError } from '../../services/api-client'

export function DeleteConfirm({
  title,
  children,
  confirmLabel = 'Xóa',
  consequence = 'Thao tác này không thể hoàn tác.',
  onConfirm,
  onClose,
  confirmDisabled = false,
  onReload,
}: {
  title: string
  children: React.ReactNode
  confirmLabel?: string
  consequence?: string
  onConfirm: () => Promise<void>
  onClose: () => void
  confirmDisabled?: boolean
  onReload?: () => void
}) {
  const [reloadRequired, setReloadRequired] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (pending.current || confirmDisabled || reloadRequired) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      await onConfirm()
      if (mounted.current) onClose()
    } catch (reason) {
      setError(reason instanceof ApiError || reason instanceof Error ? reason.message : 'Không thể xóa hồ sơ.')
      setReloadRequired(!!onReload && reason instanceof ApiError && [404, 409].includes(reason.status))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <div className="modal-backdrop" onMouseDown={event => !busy && event.target === event.currentTarget && onClose()}>
      <form className="modal" role="dialog" aria-modal="true" aria-label={title} onSubmit={submit}>
        <div className="modal-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" disabled={busy} onClick={onClose} aria-label="Đóng xác nhận">
            <X size={20} />
          </button>
        </div>
        <div className="compliance-detail-body">
          {children}
          <p>{consequence}</p>
          {error && (
            <div className="compliance-error" role="alert">
              {error}
            </div>
          )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" disabled={busy} onClick={onClose}>
            Hủy
          </button>
          {onReload && (
            <button type="button" className="btn secondary" disabled={busy} onClick={onReload}>
              Tải lại kiểm soát
            </button>
          )}
          <button className="btn primary" disabled={busy || confirmDisabled || reloadRequired}>
            <Trash2 size={16} />
            {busy ? 'Đang xóa…' : confirmLabel}
          </button>
        </div>
      </form>
    </div>
  )
}
