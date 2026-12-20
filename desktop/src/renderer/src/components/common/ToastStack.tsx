import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../stores/useAppStore'

export function ToastStack() {
  const toasts = useAppStore((s) => s.toasts)
  const dismissToast = useAppStore((s) => s.dismissToast)
  const locale = useAppStore((s) => s.settings.locale)

  if (toasts.length === 0) return null

  return (
    <div
      className="fixed bottom-5 right-5 z-[60] flex max-w-sm flex-col gap-2"
      aria-live="polite"
      aria-atomic="true"
    >
      {toasts.map((item) => {
        const iconColor =
          item.kind === 'error'
            ? 'var(--danger)'
            : item.kind === 'success'
              ? 'var(--success)'
              : 'var(--accent)'
        const borderColor =
          item.kind === 'error'
            ? 'var(--danger-border)'
            : item.kind === 'success'
              ? 'var(--success-border)'
              : 'var(--accent-border)'

        return (
          <div
            key={item.id}
            data-testid="toast"
            role="status"
            className="flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-sm shadow-lg"
            style={{
              backgroundColor: 'var(--bg-elevated)',
              borderColor,
              color: 'var(--text-primary)'
            }}
          >
            {item.kind === 'error' ? (
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" style={{ color: iconColor }} aria-hidden="true" />
            ) : item.kind === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" style={{ color: iconColor }} aria-hidden="true" />
            ) : (
              <Info className="mt-0.5 h-4 w-4 shrink-0" style={{ color: iconColor }} aria-hidden="true" />
            )}
            <span className="flex-1 leading-snug">{item.message}</span>
            <button
              type="button"
              onClick={() => dismissToast(item.id)}
              aria-label={t(locale, 'common.close')}
              className="rounded p-0.5 opacity-75 hover:opacity-100"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        )
      })}
    </div>
  )
}
