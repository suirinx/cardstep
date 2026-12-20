import type { CSSProperties } from 'react'
import {
  CreditCard,
  Eye,
  EyeOff,
  Languages,
  Layers,
  LayoutDashboard,
  Lock,
  Moon,
  ReceiptText,
  Settings,
  Sun
} from 'lucide-react'
import { t, type I18nKey } from '@shared/i18n'
import { getApi } from '../../lib/api'
import { resolveTheme } from '../../lib/formatters'
import { useAppStore, type NavView } from '../../stores/useAppStore'
import { BrandMark } from '../common/BrandMark'

const NAV_ITEMS: Array<{ id: NavView; labelKey: I18nKey; Icon: typeof LayoutDashboard }> = [
  { id: 'overview', labelKey: 'nav.overview', Icon: LayoutDashboard },
  { id: 'cards', labelKey: 'nav.cards', Icon: CreditCard },
  { id: 'ledger', labelKey: 'nav.ledger', Icon: ReceiptText },
  { id: 'installments', labelKey: 'nav.installments', Icon: Layers },
  { id: 'settings', labelKey: 'nav.settings', Icon: Settings }
]

export function Sidebar() {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const activeView = useAppStore((s) => s.activeView)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const lock = useAppStore((s) => s.lock)
  const setLock = useAppStore((s) => s.setLock)

  const locale = settings.locale
  const resolvedTheme = resolveTheme(settings.theme)
  const isMac = bootstrap?.platform === 'darwin'

  const togglePrivacy = () => {
    void updateSettings({ privacyMode: !settings.privacyMode })
  }

  const toggleLocale = () => {
    void updateSettings({ locale: locale === 'zh-CN' ? 'en' : 'zh-CN' })
  }

  const toggleTheme = () => {
    void updateSettings({ theme: resolvedTheme === 'dark' ? 'light' : 'dark' })
  }

  const handleLockNow = async () => {
    const res = await getApi().lockNow()
    if (res.ok) {
      setLock(res.data)
    }
  }

  return (
    <aside
      className="flex h-full w-60 shrink-0 flex-col border-r select-none"
      style={{
        backgroundColor: 'var(--bg-sidebar)',
        borderColor: 'var(--border-subtle)'
      }}
    >
      <div
        className={`flex items-center gap-3 border-b px-4 ${isMac ? 'pt-9 pb-4' : 'py-4'}`}
        style={{
          borderColor: 'var(--border-subtle)',
          ...(isMac ? ({ WebkitAppRegion: 'drag' } as CSSProperties) : {})
        }}
      >
        <BrandMark size={30} />
        <div className="min-w-0">
          <div
            className="truncate text-sm font-semibold tracking-tight"
            style={{ color: 'var(--text-primary)' }}
          >
            {t(locale, 'brand.fullName')}
          </div>
          <div className="truncate text-xs" style={{ color: 'var(--text-muted)' }}>
            {t(locale, 'brand.tagline')}
          </div>
        </div>
      </div>

      <nav
        aria-label={t(locale, 'nav.primaryNavigation')}
        className="flex flex-1 flex-col gap-1 px-2.5 py-3"
      >
        {NAV_ITEMS.map(({ id, labelKey, Icon }) => {
          const isActive = activeView === id
          return (
            <button
              key={id}
              type="button"
              data-nav-id={id}
              aria-current={isActive ? 'page' : undefined}
              onClick={() => setActiveView(id)}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm font-medium transition-colors"
              style={{
                backgroundColor: isActive ? 'var(--accent-soft)' : 'transparent',
                color: isActive ? 'var(--accent)' : 'var(--text-secondary)',
                border: isActive ? '1px solid var(--accent-border)' : '1px solid transparent'
              }}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{t(locale, labelKey)}</span>
              {isMac && id === 'settings' && (
                <kbd
                  className="rounded px-1.5 py-0.5 text-[10px] font-medium"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    color: 'var(--text-muted)'
                  }}
                >
                  ⌘,
                </kbd>
              )}
            </button>
          )
        })}
      </nav>

      <div
        className="flex flex-col gap-2 border-t p-3"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        {settings.privacyMode && (
          <div
            data-testid="privacy-active"
            className="flex items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs font-medium"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent)'
            }}
          >
            <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{t(locale, 'topbar.privacyIndicator')}</span>
          </div>
        )}

        <button
          type="button"
          data-testid="privacy-toggle"
          aria-pressed={settings.privacyMode}
          onClick={togglePrivacy}
          className="flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors"
          style={{
            backgroundColor: settings.privacyMode ? 'var(--accent-soft)' : 'var(--bg-surface)',
            borderColor: settings.privacyMode ? 'var(--accent-border)' : 'var(--border-subtle)',
            color: settings.privacyMode ? 'var(--accent)' : 'var(--text-primary)'
          }}
        >
          <span className="flex items-center gap-2 truncate">
            {settings.privacyMode ? (
              <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              {t(locale, settings.privacyMode ? 'topbar.privacyOn' : 'topbar.privacyOff')}
            </span>
          </span>
        </button>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            data-testid="locale-toggle"
            onClick={toggleLocale}
            aria-label={t(locale, 'topbar.switchLocale')}
            className="cs-btn-secondary py-1.5 px-2 text-xs"
          >
            <Languages className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{t(locale, 'topbar.localeShort')}</span>
          </button>

          <button
            type="button"
            data-testid="theme-toggle"
            onClick={toggleTheme}
            aria-label={t(locale, 'topbar.toggleTheme')}
            className="cs-btn-secondary py-1.5 px-2 text-xs"
          >
            {resolvedTheme === 'dark' ? (
              <Sun className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            ) : (
              <Moon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              {t(locale, resolvedTheme === 'dark' ? 'topbar.themeLightShort' : 'topbar.themeDarkShort')}
            </span>
          </button>
        </div>

        {lock.pinEnabled && (
          <button
            type="button"
            onClick={() => void handleLockNow()}
            className="cs-btn-ghost w-full justify-start px-3 py-1.5 text-xs"
          >
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{t(locale, 'topbar.lockApp')}</span>
          </button>
        )}
      </div>
    </aside>
  )
}
