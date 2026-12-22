import { useId, useRef } from 'react'
import Modal from './Modal'
import { Spinner } from './Bits'

export default function ConfirmDialog({
  open,
  title = 'Подтвердите действие',
  message,
  confirmLabel = 'Подтвердить',
  cancelLabel = 'Отмена',
  tone = 'danger',
  busy = false,
  onConfirm,
  onClose,
  children,
}) {
  const cancelRef = useRef(null)
  const messageId = useId()

  return (
    <Modal
      open={open}
      onClose={busy ? undefined : onClose}
      title={title}
      width="max-w-md"
      role={tone === 'danger' ? 'alertdialog' : 'dialog'}
      busy={busy}
      initialFocusRef={cancelRef}
      describedBy={message ? messageId : undefined}
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onConfirm}
            disabled={busy}
            aria-busy={busy || undefined}
            className={`flex-1 h-11 rounded-lg text-sm font-semibold transition disabled:opacity-50 inline-flex items-center justify-center gap-2 ${
              tone === 'danger' ? 'bg-danger text-white hover:opacity-90' : 'bg-silver text-bg hover:opacity-90'
            }`}
          >
            {busy && <Spinner className="w-4 h-4" />}
            {confirmLabel}
          </button>
          <button
            ref={cancelRef}
            type="button"
            onClick={onClose}
            disabled={busy}
            className="h-11 px-4 rounded-lg border border-border text-silver text-sm hover:border-silver/50 transition disabled:opacity-40"
          >
            {cancelLabel}
          </button>
        </div>
      }
    >
      {message ? (
        <p id={messageId} className="text-sm text-muted leading-relaxed whitespace-pre-line">{message}</p>
      ) : null}
      {children ? <div className={message ? 'mt-3' : ''}>{children}</div> : null}
    </Modal>
  )
}
