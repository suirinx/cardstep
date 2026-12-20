import { lazy, Suspense, useEffect, useRef } from 'react'
import { t } from '@shared/i18n'
import { getApi } from './lib/api'
import { resolveTheme } from './lib/formatters'
import { maskCount } from './lib/privacy'
import { useAppStore } from './stores/useAppStore'
import { ToastStack } from './components/common/ToastStack'
import { LockScreen } from './components/layout/LockScreen'
import { ReadOnlyBanner } from './components/layout/ReadOnlyBanner'
import { Sidebar } from './components/layout/Sidebar'
import { OverviewView } from './views/OverviewView'

// Lazy-split non-initial routes so cold first paint loads only OverviewView + shell
const CardsView = lazy(() =>
  import('./views/CardsView').then((m) => ({ default: m.CardsView }))
)
const LedgerView = lazy(() =>
  import('./views/LedgerView').then((m) => ({ default: m.LedgerView }))
)
const InstallmentsView = lazy(() =>
  import('./views/InstallmentsView').then((m) => ({ default: m.InstallmentsView }))
)
const SettingsView = lazy(() =>
  import('./views/SettingsView').then((m) => ({ default: m.SettingsView }))
)

const ACTIVITY_THROTTLE_MS = 10_000

export function App() {
  const bootstrapped = useAppStore((s) => s.bootstrapped)
  const settings = useAppStore((s) => s.settings)
  const lock = useAppStore((s) => s.lock)
  const activeView = useAppStore((s) => s.activeView)
  const init = useAppStore((s) => s.init)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const refreshLockState = useAppStore((s) => s.refreshLockState)
  const setSettings = useAppStore((s) => s.setSettings)
  const setStorage = useAppStore((s) => s.setStorage)
  const setLanStatus = useAppStore((s) => s.setLanStatus)
  const setActiveView = useAppStore((s) => s.setActiveView)
  const pushToast = useAppStore((s) => s.pushToast)

  const lastActivityRef = useRef(0)

  useEffect(() => {
    void init()
  }, [init])

  // Sync document lang, theme, and static localized window title
  useEffect(() => {
    const applyAppearance = () => {
      const resolved = resolveTheme(settings.theme)
      document.documentElement.lang = settings.locale
      document.documentElement.dataset.theme = resolved
      document.title = t(settings.locale, 'brand.name')
    }

    applyAppearance()

    if (settings.theme !== 'system' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(prefers-color-scheme: light)')
    media.addEventListener('change', applyAppearance)
    return () => media.removeEventListener('change', applyAppearance)
  }, [settings.locale, settings.theme])

  // Subscribe to main-process push events
  useEffect(() => {
    const api = getApi()
    const unsubscribe = api.onEvent((event) => {
      switch (event.type) {
        case 'locked':
        case 'unlocked':
          void refreshLockState()
          break
        case 'data-changed':
          void refreshSnapshot()
          break
        case 'settings-changed':
          setSettings(event.settings)
          break
        case 'storage-changed':
          setStorage(event.storage)
          break
        case 'lan-status':
          setLanStatus(event.status)
          if (event.status.state === 'completed') {
            void refreshSnapshot()
            const st = useAppStore.getState().settings
            pushToast(
              'success',
              t(st.locale, 'settings.lanCompleted', {
                cards: maskCount(event.status.report.cards, st.privacyMode),
                txs: maskCount(event.status.report.transactions, st.privacyMode)
              })
            )
          }
          break
        case 'open-settings':
          setActiveView('settings')
          break
        case 'navigate':
          setActiveView(event.view)
          break
      }
    })
    return unsubscribe
  }, [refreshLockState, refreshSnapshot, setSettings, setStorage, setLanStatus, setActiveView, pushToast])

  // Throttled user activity heartbeat for idle auto-lock (<= 1 call per 10s)
  useEffect(() => {
    if (lock.locked) return
    const report = () => {
      const now = Date.now()
      if (now - lastActivityRef.current < ACTIVITY_THROTTLE_MS) return
      lastActivityRef.current = now
      try {
        getApi().reportActivity()
      } catch {
        // Ignore if preload is unavailable
      }
    }

    window.addEventListener('pointerdown', report, { passive: true })
    window.addEventListener('keydown', report, { passive: true })
    return () => {
      window.removeEventListener('pointerdown', report)
      window.removeEventListener('keydown', report)
    }
  }, [lock.locked])

  if (!bootstrapped) {
    return (
      <div
        className="flex h-screen w-screen items-center justify-center text-sm"
        style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)' }}
      >
        {t(settings.locale, 'common.loading')}
      </div>
    )
  }

  // Fail-closed lock gate: render nothing else in the DOM while locked
  if (lock.locked) {
    return <LockScreen />
  }

  const routeFallback = (
    <div
      className="flex h-full min-h-[240px] w-full items-center justify-center text-xs"
      style={{ color: 'var(--text-muted)' }}
    >
      {t(settings.locale, 'common.loading')}
    </div>
  )

  return (
    <div
      className="flex h-screen w-screen overflow-hidden"
      style={{ backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
    >
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <ReadOnlyBanner />
        <main className="min-h-0 flex-1 overflow-y-auto">
          {activeView === 'overview' && <OverviewView />}
          {activeView !== 'overview' && (
            <Suspense fallback={routeFallback}>
              {activeView === 'cards' && <CardsView />}
              {activeView === 'ledger' && <LedgerView />}
              {activeView === 'installments' && <InstallmentsView />}
              {activeView === 'settings' && <SettingsView />}
            </Suspense>
          )}
        </main>
      </div>
      <ToastStack />
    </div>
  )
}
