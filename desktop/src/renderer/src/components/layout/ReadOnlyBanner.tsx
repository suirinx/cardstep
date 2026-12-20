import { ShieldAlert } from 'lucide-react'
import { t } from '@shared/i18n'
import { useAppStore } from '../../stores/useAppStore'

export function ReadOnlyBanner() {
  const storage = useAppStore((s) => s.storage)
  const locale = useAppStore((s) => s.settings.locale)

  if (storage.mode !== 'read_only') return null

  return (
    <div
      data-testid="readonly-banner"
      role="alert"
      className="flex items-start gap-3 border-b px-6 py-3"
      style={{
        backgroundColor: 'var(--warning-soft)',
        borderColor: 'var(--warning-border)',
        color: 'var(--text-primary)'
      }}
    >
      <ShieldAlert
        className="mt-0.5 h-4 w-4 shrink-0"
        style={{ color: 'var(--warning)' }}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1 text-xs leading-relaxed">
        <span className="font-semibold" style={{ color: 'var(--warning)' }}>
          {t(locale, 'readonly.bannerTitle')}
        </span>
        <span className="mx-2 opacity-60">·</span>
        <span style={{ color: 'var(--text-primary)' }}>{t(locale, 'readonly.bannerBody')}</span>
        {storage.quarantineName && (
          <span className="ml-2 font-medium" style={{ color: 'var(--text-secondary)' }}>
            {t(locale, 'readonly.quarantineHint', { name: storage.quarantineName })}
          </span>
        )}
      </div>
    </div>
  )
}
