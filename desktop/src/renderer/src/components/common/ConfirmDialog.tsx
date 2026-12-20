import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../stores/useAppStore'
import { Modal } from './Modal'

interface ConfirmDialogProps {
  open: boolean
  title: string
  body?: string
  children?: ReactNode
  confirmLabel?: string
  danger?: boolean
  busy?: boolean
  confirmDisabled?: boolean
  confirmTestId?: string
  maxWidthClass?: string
  onCancel: () => void
  onConfirm: () => void
}

export function ConfirmDialog({
  open,
  title,
  body,
  children,
  confirmLabel,
  danger = false,
  busy = false,
  confirmDisabled = false,
  confirmTestId,
  maxWidthClass = 'max-w-md',
  onCancel,
  onConfirm
}: ConfirmDialogProps) {
  const locale = useAppStore((s) => s.settings.locale)

  return (
    <Modal open={open} title={title} onClose={onCancel} maxWidthClass={maxWidthClass}>
      {body && (
        <p className="text-sm leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          {body}
        </p>
      )}
      {children}
      <div className="mt-5 flex items-center justify-end gap-2.5">
        <button type="button" onClick={onCancel} className="cs-btn-secondary" disabled={busy}>
          {t(locale, 'common.cancel')}
        </button>
        <button
          type="button"
          data-testid={confirmTestId}
          onClick={onConfirm}
          disabled={busy || confirmDisabled}
          className={danger ? 'cs-btn-danger' : 'cs-btn-primary'}
        >
          {confirmLabel ?? t(locale, 'common.confirm')}
        </button>
      </div>
    </Modal>
  )
}
