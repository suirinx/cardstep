import { useEffect, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  HardDriveDownload,
  HardDriveUpload,
  Info,
  KeyRound,
  Lock,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Wifi
} from 'lucide-react'
import type { ErrorCode } from '@shared/ipc'
import { t, translateError, type I18nKey } from '@shared/i18n'
import {
  APP_VERSION,
  CURRENCIES,
  type AppLocale,
  type CurrencyCode,
  type ThemePreference,
  type UpdateCheckResult,
  type UpdateDownloadResult,
  type WebdavStatus
} from '@shared/types'
import { getApi } from '../lib/api'
import { formatBytes, formatCountdown } from '../lib/privacy'
import { useAppStore } from '../stores/useAppStore'
import { Badge } from '../components/common/Badge'
import { BrandMark } from '../components/common/BrandMark'
import { ConfirmDialog } from '../components/common/ConfirmDialog'

type SettingsTab = 'sync' | 'backup' | 'security' | 'preferences' | 'guide' | 'about'

const TABS: Array<{ id: SettingsTab; labelKey: I18nKey; Icon: typeof Cloud }> = [
  { id: 'sync', labelKey: 'settings.tabSync', Icon: Cloud },
  { id: 'backup', labelKey: 'settings.tabBackup', Icon: HardDriveDownload },
  { id: 'security', labelKey: 'settings.tabSecurity', Icon: Shield },
  { id: 'preferences', labelKey: 'settings.tabPreferences', Icon: SlidersHorizontal },
  { id: 'guide', labelKey: 'settings.tabGuide', Icon: BookOpen },
  { id: 'about', labelKey: 'settings.tabAbout', Icon: Info }
]

const IDLE_LOCK_OPTIONS = [0, 1, 3, 5, 10, 15, 30, 60]

export function SettingsView() {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const settings = useAppStore((s) => s.settings)
  const lock = useAppStore((s) => s.lock)
  const lanStatus = useAppStore((s) => s.lanStatus)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const setLock = useAppStore((s) => s.setLock)
  const setLanStatus = useAppStore((s) => s.setLanStatus)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)

  const locale = settings.locale
  const [activeTab, setActiveTab] = useState<SettingsTab>('sync')

  // WebDAV state
  const [webdav, setWebdav] = useState<WebdavStatus | null>(null)
  const [davUrl, setDavUrl] = useState('')
  const [davUser, setDavUser] = useState('')
  const [davPass, setDavPass] = useState('')
  const [davPhrase, setDavPhrase] = useState('')
  const [davError, setDavError] = useState('')
  const [davBusy, setDavBusy] = useState(false)

  // LAN state
  const [lanBusy, setLanBusy] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())

  // Backup state
  const [exportPhrase, setExportPhrase] = useState('')
  const [exportPhraseConfirm, setExportPhraseConfirm] = useState('')
  const [restorePhrase, setRestorePhrase] = useState('')
  const [backupError, setBackupError] = useState('')
  const [backupBusy, setBackupBusy] = useState(false)
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false)

  // Security / PIN state
  const [pinMode, setPinMode] = useState<'none' | 'setup' | 'change' | 'disable'>('none')
  const [currentPin, setCurrentPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [pinError, setPinError] = useState('')
  const [pinBusy, setPinBusy] = useState(false)

  // About / Updates state
  const [updateCheck, setUpdateCheck] = useState<UpdateCheckResult | null>(null)
  const [updateDownload, setUpdateDownload] = useState<UpdateDownloadResult | null>(null)
  const [updateError, setUpdateError] = useState('')
  const [updateBusy, setUpdateBusy] = useState<'none' | 'check' | 'download' | 'apply'>('none')

  useEffect(() => {
    let active = true
    const loadSync = async () => {
      const [davRes, lanRes] = await Promise.all([
        getApi().getWebdavStatus(),
        getApi().getLanStatus()
      ])
      if (!active) return
      if (davRes.ok) {
        setWebdav(davRes.data)
        setDavUrl(davRes.data.url)
        setDavUser(davRes.data.username)
      }
      if (lanRes.ok) {
        setLanStatus(lanRes.data)
      }
    }
    void loadSync()
    return () => {
      active = false
    }
  }, [setLanStatus])

  useEffect(() => {
    if (lanStatus.state !== 'waiting') return
    setNowMs(Date.now())
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1000)
    return () => window.clearInterval(timer)
  }, [lanStatus])

  const handleSaveWebdav = async (e: FormEvent) => {
    e.preventDefault()
    if (davBusy) return
    setDavBusy(true)
    setDavError('')
    try {
      const res = await getApi().saveWebdavConfig({
        url: davUrl.trim(),
        username: davUser.trim(),
        password: davPass.length > 0 ? davPass : undefined,
        passphrase: davPhrase.length > 0 ? davPhrase : undefined
      })
      if (!res.ok) {
        setDavError(translateError(locale, res.code))
        return
      }
      setWebdav(res.data)
      setDavPass('')
      setDavPhrase('')
      pushToast('success', t(locale, 'settings.webdavSavedToast'))
    } finally {
      setDavBusy(false)
    }
  }

  const handleClearWebdav = async () => {
    if (davBusy) return
    setDavBusy(true)
    setDavError('')
    try {
      const res = await getApi().clearWebdavConfig()
      if (!res.ok) {
        setDavError(translateError(locale, res.code))
        return
      }
      setWebdav(res.data)
      setDavUrl('')
      setDavUser('')
      setDavPass('')
      setDavPhrase('')
      pushToast('info', t(locale, 'settings.webdavClearedToast'))
    } finally {
      setDavBusy(false)
    }
  }

  const handleTestWebdav = async () => {
    if (davBusy) return
    setDavBusy(true)
    setDavError('')
    try {
      const res = await getApi().testWebdav()
      if (!res.ok) {
        setDavError(translateError(locale, res.code))
        return
      }
      pushToast(
        'success',
        t(locale, res.data.remoteExists ? 'settings.webdavTestOk' : 'settings.webdavTestOkEmpty')
      )
    } finally {
      setDavBusy(false)
    }
  }

  const handleSyncWebdavNow = async () => {
    if (davBusy) return
    setDavBusy(true)
    setDavError('')
    try {
      const res = await getApi().syncWebdavNow()
      if (!res.ok) {
        setDavError(translateError(locale, res.code))
        return
      }
      const statusRes = await getApi().getWebdavStatus()
      if (statusRes.ok) setWebdav(statusRes.data)
      await refreshSnapshot()
      pushToast(
        'success',
        t(locale, 'settings.webdavSyncDone', {
          cards: res.data.cards,
          txs: res.data.transactions,
          stmts: res.data.statements,
          insts: res.data.installments
        })
      )
    } finally {
      setDavBusy(false)
    }
  }

  const handleStartLan = async () => {
    if (lanBusy) return
    setLanBusy(true)
    try {
      const res = await getApi().startLanSession()
      if (!res.ok) {
        pushToast('error', translateError(locale, res.code))
        return
      }
      setLanStatus({ state: 'waiting', session: res.data })
    } finally {
      setLanBusy(false)
    }
  }

  const handleStopLan = async () => {
    if (lanBusy) return
    setLanBusy(true)
    try {
      await getApi().stopLanSession()
      setLanStatus({ state: 'idle' })
    } finally {
      setLanBusy(false)
    }
  }

  const handleExportBackup = async (e: FormEvent) => {
    e.preventDefault()
    if (backupBusy) return
    if (exportPhrase.length < 6) {
      setBackupError(t(locale, 'settings.passphraseMin'))
      return
    }
    if (exportPhrase !== exportPhraseConfirm) {
      setBackupError(t(locale, 'settings.passphraseMismatch'))
      return
    }
    setBackupBusy(true)
    setBackupError('')
    try {
      const res = await getApi().exportBackup(exportPhrase)
      if (!res.ok) {
        if (res.code !== 'CANCELLED') {
          setBackupError(translateError(locale, res.code))
        }
        return
      }
      setExportPhrase('')
      setExportPhraseConfirm('')
      pushToast(
        'success',
        t(locale, 'settings.exportDone', {
          fileName: res.data.fileName,
          size: formatBytes(res.data.bytes)
        })
      )
    } finally {
      setBackupBusy(false)
    }
  }

  const handleRequestRestore = (e: FormEvent) => {
    e.preventDefault()
    if (restorePhrase.length < 1) {
      setBackupError(t(locale, 'settings.passphraseMin'))
      return
    }
    setBackupError('')
    setRestoreConfirmOpen(true)
  }

  const handleConfirmRestore = async () => {
    if (backupBusy) return
    setBackupBusy(true)
    setBackupError('')
    try {
      const res = await getApi().restoreBackup(restorePhrase)
      setRestoreConfirmOpen(false)
      if (!res.ok) {
        if (res.code !== 'CANCELLED') {
          setBackupError(translateError(locale, res.code))
        }
        return
      }
      setRestorePhrase('')
      await useAppStore.getState().init()
      pushToast('success', t(locale, 'settings.restoreDone', { fileName: res.data.fileName }))
    } finally {
      setBackupBusy(false)
    }
  }

  const resetPinForm = () => {
    setPinMode('none')
    setCurrentPin('')
    setNewPin('')
    setConfirmPin('')
    setPinError('')
  }

  const handlePinSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (pinBusy) return
    setPinError('')

    if (pinMode === 'setup' || pinMode === 'change') {
      if (!/^\d{4,8}$/.test(newPin)) {
        setPinError(t(locale, 'settings.pinInvalidFormat'))
        return
      }
      if (newPin !== confirmPin) {
        setPinError(t(locale, 'settings.pinMismatch'))
        return
      }
    }

    setPinBusy(true)
    try {
      const res =
        pinMode === 'setup'
          ? await getApi().setupPin(newPin)
          : pinMode === 'change'
            ? await getApi().changePin(currentPin, newPin)
            : await getApi().disablePin(currentPin)

      if (!res.ok) {
        setPinError(translateError(locale, res.code))
        return
      }
      setLock(res.data)
      pushToast(
        'success',
        t(
          locale,
          pinMode === 'setup'
            ? 'settings.pinSetupDone'
            : pinMode === 'change'
              ? 'settings.pinChangedDone'
              : 'settings.pinDisabledDone'
        )
      )
      resetPinForm()
    } finally {
      setPinBusy(false)
    }
  }

  const handleLockNow = async () => {
    const res = await getApi().lockNow()
    if (res.ok) {
      setLock(res.data)
    } else {
      pushToast('error', translateError(locale, res.code))
    }
  }

  const handleCheckUpdates = async () => {
    if (updateBusy !== 'none') return
    setUpdateBusy('check')
    setUpdateError('')
    setUpdateDownload(null)
    try {
      const res = await getApi().checkForUpdates()
      if (!res.ok) {
        setUpdateError(translateError(locale, res.code))
        return
      }
      setUpdateCheck(res.data)
    } finally {
      setUpdateBusy('none')
    }
  }

  const handleDownloadUpdate = async () => {
    if (updateBusy !== 'none') return
    setUpdateBusy('download')
    setUpdateError('')
    try {
      const res = await getApi().downloadUpdate()
      if (!res.ok) {
        setUpdateError(translateError(locale, res.code))
        return
      }
      setUpdateDownload(res.data)
    } finally {
      setUpdateBusy('none')
    }
  }

  const handleApplyUpdate = async () => {
    if (updateBusy !== 'none') return
    setUpdateBusy('apply')
    setUpdateError('')
    try {
      const res = await getApi().applyUpdate()
      if (!res.ok) {
        setUpdateError(translateError(locale, res.code))
        return
      }
      pushToast(
        'success',
        t(
          locale,
          updateCheck?.installKind === 'portable'
            ? 'settings.updateRevealed'
            : 'settings.updateLaunched'
        )
      )
    } finally {
      setUpdateBusy('none')
    }
  }

  const handleOpenReleasePage = async () => {
    const res = await getApi().openReleasePage()
    if (!res.ok) {
      pushToast('error', translateError(locale, res.code))
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-5 px-6 py-6">
      <div>
        <h1 className="text-xl font-semibold" style={{ color: 'var(--text-primary)' }}>
          {t(locale, 'settings.title')}
        </h1>
        <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
          {t(locale, 'settings.subtitle')}
        </p>
      </div>

      <div
        role="tablist"
        aria-label={t(locale, 'settings.title')}
        className="flex flex-wrap gap-1.5 border-b pb-3"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        {TABS.map(({ id, labelKey, Icon }) => {
          const active = activeTab === id
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`settings-tab-${id}`}
              onClick={() => setActiveTab(id)}
              className="inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors"
              style={{
                backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                borderColor: active ? 'var(--accent-border)' : 'transparent',
                color: active ? 'var(--accent)' : 'var(--text-secondary)'
              }}
            >
              <Icon className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t(locale, labelKey)}</span>
            </button>
          )
        })}
      </div>

      {/* TAB 1: SYNC */}
      {activeTab === 'sync' && (
        <div className="space-y-5">
          <section className="cs-surface rounded-xl p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t(locale, 'settings.webdavTitle')}
                </h2>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.webdavDesc')}
                </p>
              </div>
              <Badge tone={webdav?.configured ? 'success' : 'neutral'}>
                {t(
                  locale,
                  webdav?.configured
                    ? 'settings.webdavStatusConfigured'
                    : 'settings.webdavStatusNotConfigured'
                )}
              </Badge>
            </div>

            {webdav && !webdav.secureStorageAvailable && (
              <div
                className="mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--warning-soft)',
                  borderColor: 'var(--warning-border)',
                  color: 'var(--warning)'
                }}
              >
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t(locale, 'settings.webdavSecureWarning')}</span>
              </div>
            )}

            <form onSubmit={(e) => void handleSaveWebdav(e)} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'settings.webdavUrl')}
                  </label>
                  <input
                    type="url"
                    value={davUrl}
                    onChange={(e) => setDavUrl(e.target.value)}
                    placeholder={t(locale, 'settings.webdavUrlPlaceholder')}
                    className="cs-input"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'settings.webdavUsername')}
                  </label>
                  <input
                    type="text"
                    value={davUser}
                    onChange={(e) => setDavUser(e.target.value)}
                    className="cs-input"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'settings.webdavPassword')}
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={davPass}
                    onChange={(e) => setDavPass(e.target.value)}
                    placeholder={webdav?.hasPassword ? t(locale, 'settings.webdavPasswordKeep') : ''}
                    className="cs-input"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'settings.webdavPassphrase')}
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={davPhrase}
                    onChange={(e) => setDavPhrase(e.target.value)}
                    placeholder={
                      webdav?.hasPassphrase ? t(locale, 'settings.webdavPassphraseKeep') : ''
                    }
                    className="cs-input"
                  />
                </div>
              </div>

              {davError && (
                <div
                  data-testid="form-error"
                  role="alert"
                  className="rounded-lg border px-3 py-2 text-xs font-medium"
                  style={{
                    backgroundColor: 'var(--danger-soft)',
                    borderColor: 'var(--danger-border)',
                    color: 'var(--danger)'
                  }}
                >
                  {davError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t(locale, 'settings.webdavLastSync')}:{' '}
                  <span className="tabular-nums">
                    {webdav?.lastSyncAt ?? t(locale, 'settings.webdavNeverSynced')}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {webdav?.configured && (
                    <>
                      <button
                        type="button"
                        disabled={davBusy}
                        onClick={() => void handleClearWebdav()}
                        className="cs-btn-ghost text-xs"
                      >
                        {t(locale, 'settings.webdavClear')}
                      </button>
                      <button
                        type="button"
                        disabled={davBusy}
                        onClick={() => void handleTestWebdav()}
                        className="cs-btn-secondary text-xs"
                      >
                        {t(locale, 'settings.webdavTest')}
                      </button>
                      <button
                        type="button"
                        disabled={davBusy}
                        onClick={() => void handleSyncWebdavNow()}
                        className="cs-btn-secondary text-xs"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t(locale, 'settings.webdavSyncNow')}</span>
                      </button>
                    </>
                  )}
                  <button type="submit" disabled={davBusy} className="cs-btn-primary text-xs">
                    {t(locale, 'settings.webdavSave')}
                  </button>
                </div>
              </div>
            </form>
          </section>

          <section className="cs-surface rounded-xl p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Wifi className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                  <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {t(locale, 'settings.lanTitle')}
                  </h2>
                </div>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.lanDesc')}
                </p>
              </div>

              {lanStatus.state === 'waiting' ? (
                <button
                  type="button"
                  disabled={lanBusy}
                  onClick={() => void handleStopLan()}
                  className="cs-btn-danger text-xs"
                >
                  {t(locale, 'settings.lanStop')}
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="lan-start-btn"
                  disabled={lanBusy}
                  onClick={() => void handleStartLan()}
                  className="cs-btn-primary text-xs"
                >
                  {t(locale, 'settings.lanStart')}
                </button>
              )}
            </div>

            {lanStatus.state === 'waiting' ? (
              <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-center">
                <div
                  className="inline-flex shrink-0 items-center justify-center rounded-xl border p-3"
                  style={{ backgroundColor: '#FFFFFF', borderColor: 'var(--border-default)' }}
                >
                  <QrMatrixSvg
                    modules={lanStatus.session.qrModules}
                    label={t(locale, 'settings.lanQrLabel')}
                  />
                </div>
                <div className="space-y-3 text-xs">
                  <div>
                    <div style={{ color: 'var(--text-muted)' }}>{t(locale, 'settings.lanCodeLabel')}</div>
                    <div
                      data-testid="lan-code"
                      className="tabular-nums mt-1 text-2xl font-semibold tracking-[0.25em]"
                      style={{ color: 'var(--accent)' }}
                    >
                      {lanStatus.session.code}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-muted)' }}>
                      {t(locale, 'settings.lanEndpointLabel')}
                    </div>
                    <div className="tabular-nums mt-0.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                      {lanStatus.session.host}:{lanStatus.session.port}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone="gold" className="tabular-nums">
                      {t(locale, 'settings.lanExpiresIn', {
                        time: formatCountdown(lanStatus.session.expiresAt - nowMs)
                      })}
                    </Badge>
                    <span style={{ color: 'var(--text-secondary)' }}>{t(locale, 'settings.lanWaiting')}</span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-4 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {lanStatus.state === 'completed' && (
                  <div className="flex items-center gap-2" style={{ color: 'var(--success)' }}>
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {t(locale, 'settings.lanCompleted', {
                        cards: lanStatus.report.cards,
                        txs: lanStatus.report.transactions
                      })}
                    </span>
                  </div>
                )}
                {lanStatus.state === 'expired' && (
                  <span style={{ color: 'var(--warning)' }}>{t(locale, 'settings.lanExpired')}</span>
                )}
                {lanStatus.state === 'failed' && (
                  <span style={{ color: 'var(--danger)' }}>
                    {t(locale, 'settings.lanFailed', {
                      error: translateError(locale, lanStatus.errorCode as ErrorCode)
                    })}
                  </span>
                )}
                {lanStatus.state === 'idle' && (
                  <span style={{ color: 'var(--text-muted)' }}>{t(locale, 'settings.lanIdleHint')}</span>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: BACKUP */}
      {activeTab === 'backup' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <section className="cs-surface rounded-xl p-5">
            <div className="flex items-center gap-2">
              <HardDriveDownload className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(locale, 'settings.exportTitle')}
              </h2>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'settings.exportDesc')}
            </p>
            <form onSubmit={(e) => void handleExportBackup(e)} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.exportPassphrase')}
                </label>
                <input
                  type="password"
                  autoComplete="off"
                  value={exportPhrase}
                  onChange={(e) => setExportPhrase(e.target.value)}
                  className="cs-input"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.exportPassphraseConfirm')}
                </label>
                <input
                  type="password"
                  autoComplete="off"
                  value={exportPhraseConfirm}
                  onChange={(e) => setExportPhraseConfirm(e.target.value)}
                  className="cs-input"
                />
              </div>
              <button type="submit" disabled={backupBusy} className="cs-btn-primary text-xs">
                <HardDriveDownload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t(locale, 'settings.exportBtn')}</span>
              </button>
            </form>
          </section>

          <section className="cs-surface rounded-xl p-5">
            <div className="flex items-center gap-2">
              <HardDriveUpload className="h-4 w-4" style={{ color: 'var(--warning)' }} aria-hidden="true" />
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(locale, 'settings.restoreTitle')}
              </h2>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'settings.restoreDesc')}
            </p>
            <div
              className="mt-3 rounded-lg border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--warning-soft)',
                borderColor: 'var(--warning-border)',
                color: 'var(--warning)'
              }}
            >
              {t(locale, 'settings.restoreWarning')}
            </div>

            <form onSubmit={handleRequestRestore} className="mt-4 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.restorePassphrase')}
                </label>
                <input
                  type="password"
                  autoComplete="off"
                  value={restorePhrase}
                  onChange={(e) => setRestorePhrase(e.target.value)}
                  className="cs-input"
                />
              </div>
              <button type="submit" disabled={backupBusy} className="cs-btn-danger text-xs">
                <HardDriveUpload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t(locale, 'settings.restoreBtn')}</span>
              </button>
            </form>
          </section>

          {backupError && (
            <div
              data-testid="form-error"
              role="alert"
              className="rounded-lg border px-3 py-2 text-xs font-medium lg:col-span-2"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger)'
              }}
            >
              {backupError}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SECURITY */}
      {activeTab === 'security' && (
        <div className="space-y-5">
          <section className="cs-surface rounded-xl p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                  <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {t(locale, 'settings.securityTitle')}
                  </h2>
                </div>
                <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.securityDesc')}
                </p>
              </div>
              <Badge tone={lock.pinEnabled ? 'success' : 'neutral'}>
                {t(locale, lock.pinEnabled ? 'settings.pinStatusEnabled' : 'settings.pinStatusDisabled')}
              </Badge>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              {!lock.pinEnabled ? (
                <button
                  type="button"
                  data-testid="pin-setup-btn"
                  onClick={() => {
                    setPinError('')
                    setPinMode('setup')
                  }}
                  className="cs-btn-primary text-xs"
                >
                  <Shield className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t(locale, 'settings.pinSetupBtn')}</span>
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    data-testid="lock-now-btn"
                    onClick={() => void handleLockNow()}
                    className="cs-btn-primary text-xs"
                  >
                    <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t(locale, 'settings.lockNowBtn')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPinError('')
                      setPinMode('change')
                    }}
                    className="cs-btn-secondary text-xs"
                  >
                    {t(locale, 'settings.pinChangeBtn')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPinError('')
                      setPinMode('disable')
                    }}
                    className="cs-btn-danger text-xs"
                  >
                    {t(locale, 'settings.pinDisableBtn')}
                  </button>
                </>
              )}
            </div>

            {pinMode !== 'none' && (
              <form
                onSubmit={(e) => void handlePinSubmit(e)}
                className="mt-4 max-w-md space-y-3 border-t pt-4"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {(pinMode === 'change' || pinMode === 'disable') && (
                  <div>
                    <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                      {t(locale, 'settings.currentPin')}
                    </label>
                    <input
                      type="password"
                      inputMode="numeric"
                      autoComplete="off"
                      maxLength={8}
                      value={currentPin}
                      onChange={(e) => setCurrentPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                      className="cs-input tabular-nums"
                    />
                  </div>
                )}

                {(pinMode === 'setup' || pinMode === 'change') && (
                  <>
                    <div>
                      <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {t(locale, 'settings.newPin')}
                      </label>
                      <input
                        data-testid="pin-input"
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={8}
                        value={newPin}
                        onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                        className="cs-input tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {t(locale, 'settings.confirmPin')}
                      </label>
                      <input
                        data-testid="pin-confirm-input"
                        type="password"
                        inputMode="numeric"
                        autoComplete="off"
                        maxLength={8}
                        value={confirmPin}
                        onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                        className="cs-input tabular-nums"
                      />
                    </div>
                  </>
                )}

                {pinError && (
                  <div
                    data-testid="form-error"
                    role="alert"
                    className="rounded-lg border px-3 py-2 text-xs font-medium"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      borderColor: 'var(--danger-border)',
                      color: 'var(--danger)'
                    }}
                  >
                    {pinError}
                  </div>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    data-testid="pin-save"
                    disabled={pinBusy}
                    className={pinMode === 'disable' ? 'cs-btn-danger text-xs' : 'cs-btn-primary text-xs'}
                  >
                    {t(locale, 'settings.pinSave')}
                  </button>
                  <button type="button" onClick={resetPinForm} className="cs-btn-secondary text-xs">
                    {t(locale, 'common.cancel')}
                  </button>
                </div>
              </form>
            )}
          </section>

          <section className="cs-surface flex flex-wrap items-center justify-between gap-4 rounded-xl p-5">
            <div>
              <h3 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(locale, 'settings.idleLockLabel')}
              </h3>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {t(locale, 'settings.idleLockDesc')}
              </p>
            </div>
            <select
              value={settings.idleLockMinutes}
              onChange={(e) =>
                void updateSettings({ idleLockMinutes: Number.parseInt(e.target.value, 10) })
              }
              className="cs-input w-44 tabular-nums text-xs"
            >
              {IDLE_LOCK_OPTIONS.map((mins) => (
                <option key={mins} value={mins}>
                  {mins === 0
                    ? t(locale, 'settings.idleNever')
                    : t(locale, 'settings.idleMinutes', { n: mins })}
                </option>
              ))}
            </select>
          </section>
        </div>
      )}

      {/* TAB 4: PREFERENCES */}
      {activeTab === 'preferences' && (
        <section className="cs-surface divide-y rounded-xl" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center justify-between gap-4 p-5">
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(locale, 'settings.privacyLabel')}
              </h2>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {t(locale, 'settings.privacyDesc')}
              </p>
            </div>
            <input
              type="checkbox"
              aria-label={t(locale, 'settings.privacyLabel')}
              checked={settings.privacyMode}
              onChange={(e) => void updateSettings({ privacyMode: e.target.checked })}
              className="h-4 w-4 accent-[var(--accent)]"
            />
          </div>

          <div className="flex items-center justify-between gap-4 p-5">
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(locale, 'settings.remindersLabel')}
              </h2>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {t(locale, 'settings.remindersDesc')}
              </p>
            </div>
            <input
              type="checkbox"
              aria-label={t(locale, 'settings.remindersLabel')}
              checked={settings.remindersEnabled}
              onChange={(e) => void updateSettings({ remindersEnabled: e.target.checked })}
              className="h-4 w-4 accent-[var(--accent)]"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(locale, 'settings.themeLabel')}
              </h2>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {t(locale, 'settings.themeDesc')}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {(['dark', 'light', 'system'] as ThemePreference[]).map((pref) => (
                <button
                  key={pref}
                  type="button"
                  onClick={() => void updateSettings({ theme: pref })}
                  className="rounded-lg border px-3 py-1.5 text-xs font-medium"
                  style={{
                    backgroundColor: settings.theme === pref ? 'var(--accent-soft)' : 'var(--bg-input)',
                    borderColor: settings.theme === pref ? 'var(--accent-border)' : 'var(--border-default)',
                    color: settings.theme === pref ? 'var(--accent)' : 'var(--text-secondary)'
                  }}
                >
                  {t(
                    locale,
                    pref === 'dark'
                      ? 'topbar.themeDark'
                      : pref === 'light'
                        ? 'topbar.themeLight'
                        : 'topbar.themeSystem'
                  )}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(locale, 'settings.localeLabel')}
              </h2>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {t(locale, 'settings.localeDesc')}
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              {(['zh-CN', 'en'] as AppLocale[]).map((loc) => (
                <button
                  key={loc}
                  type="button"
                  onClick={() => void updateSettings({ locale: loc })}
                  className="rounded-lg border px-3 py-1.5 text-xs font-medium"
                  style={{
                    backgroundColor: settings.locale === loc ? 'var(--accent-soft)' : 'var(--bg-input)',
                    borderColor: settings.locale === loc ? 'var(--accent-border)' : 'var(--border-default)',
                    color: settings.locale === loc ? 'var(--accent)' : 'var(--text-secondary)'
                  }}
                >
                  {loc === 'zh-CN'
                    ? t(locale, 'settings.langZhCn')
                    : t(locale, 'settings.langEn')}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 p-5">
            <div>
              <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                {t(locale, 'settings.defaultCurrencyLabel')}
              </h2>
              <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                {t(locale, 'settings.defaultCurrencyDesc')}
              </p>
            </div>
            <select
              value={settings.defaultCurrency}
              onChange={(e) =>
                void updateSettings({ defaultCurrency: e.target.value as CurrencyCode })
              }
              className="cs-input w-32 text-xs"
            >
              {CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
        </section>
      )}

      {/* TAB 5: GUIDE */}
      {activeTab === 'guide' && (
        <section className="cs-surface space-y-5 rounded-xl p-6">
          <div>
            <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
              {t(locale, 'settings.guideTitle')}
            </h2>
            <p className="mt-1 text-xs" style={{ color: 'var(--text-secondary)' }}>
              {t(locale, 'settings.guideDesc')}
            </p>
          </div>

          <div className="space-y-4">
            {(
              [
                ['settings.guideCycleTitle', 'settings.guideCycleBody'],
                ['settings.guideGraceTitle', 'settings.guideGraceBody'],
                ['settings.guideRemindersTitle', 'settings.guideRemindersBody'],
                ['settings.guideSyncTitle', 'settings.guideSyncBody'],
                ['settings.guidePrivacyTitle', 'settings.guidePrivacyBody']
              ] as Array<[I18nKey, I18nKey]>
            ).map(([titleKey, bodyKey]) => (
              <div
                key={titleKey}
                className="border-t pt-4"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <h3 className="text-sm font-semibold" style={{ color: 'var(--accent)' }}>
                  {t(locale, titleKey)}
                </h3>
                <p
                  className="mt-1.5 max-w-[70ch] text-xs leading-relaxed"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  {t(locale, bodyKey)}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* TAB 6: ABOUT */}
      {activeTab === 'about' && (
        <section className="cs-surface space-y-5 rounded-xl p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3.5">
              <BrandMark size={40} />
              <div>
                <h2 className="text-base font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {t(locale, 'brand.fullName')}
                </h2>
                <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.aboutDesc')}
                </p>
              </div>
            </div>
            <Badge tone="gold" data-testid="about-version" className="tabular-nums">
              v{bootstrap?.version ?? APP_VERSION}
            </Badge>
          </div>

          <div
            className="flex flex-wrap items-center gap-2.5 border-t pt-4"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <button
              type="button"
              data-testid="about-check-updates"
              disabled={updateBusy !== 'none'}
              onClick={() => void handleCheckUpdates()}
              className="cs-btn-primary text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {updateBusy === 'check'
                  ? t(locale, 'settings.checkingUpdates')
                  : t(locale, 'settings.checkUpdates')}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleOpenReleasePage()}
              className="cs-btn-secondary text-xs"
            >
              <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t(locale, 'settings.openReleasePage')}</span>
            </button>
          </div>

          {updateError && (
            <div
              data-testid="form-error"
              role="alert"
              className="rounded-lg border px-3 py-2 text-xs font-medium"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger)'
              }}
            >
              {updateError}
            </div>
          )}

          {updateCheck && (
            <div
              className="space-y-3 rounded-xl border p-4 text-xs"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)'
              }}
            >
              {!updateCheck.updateAvailable ? (
                <div className="flex items-center gap-2" style={{ color: 'var(--success)' }}>
                  <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {t(locale, 'settings.upToDate', { version: updateCheck.currentVersion })}
                  </span>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-semibold" style={{ color: 'var(--accent)' }}>
                      {t(locale, 'settings.updateAvailable', {
                        version: updateCheck.latestVersion ?? ''
                      })}
                    </span>
                    {updateCheck.publishedAt && (
                      <span className="tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {t(locale, 'settings.publishedAt', {
                          date: updateCheck.publishedAt.slice(0, 10)
                        })}
                      </span>
                    )}
                  </div>

                  {updateCheck.notes && (
                    <div>
                      <div className="mb-1 font-medium" style={{ color: 'var(--text-secondary)' }}>
                        {t(locale, 'settings.releaseNotes')}
                      </div>
                      <pre
                        className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-lg border p-3 font-sans text-xs leading-relaxed"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--text-secondary)'
                        }}
                      >
                        {updateCheck.notes}
                      </pre>
                    </div>
                  )}

                  {updateCheck.installKind === 'unpackaged' ? (
                    <p style={{ color: 'var(--text-muted)' }}>{t(locale, 'settings.unpackagedHint')}</p>
                  ) : !updateDownload ? (
                    <button
                      type="button"
                      disabled={updateBusy !== 'none'}
                      onClick={() => void handleDownloadUpdate()}
                      className="cs-btn-primary text-xs"
                    >
                      <Download className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        {updateBusy === 'download'
                          ? t(locale, 'settings.downloadingUpdate')
                          : t(locale, 'settings.downloadUpdate')}
                      </span>
                    </button>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2" style={{ color: 'var(--success)' }}>
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        <span className="tabular-nums">
                          {t(locale, 'settings.verifiedSha', {
                            sha: updateDownload.sha256.slice(0, 16)
                          })}
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={updateBusy !== 'none'}
                        onClick={() => void handleApplyUpdate()}
                        className="cs-btn-primary text-xs"
                      >
                        {t(
                          locale,
                          updateCheck.installKind === 'portable'
                            ? 'settings.applyUpdatePortable'
                            : 'settings.applyUpdateInstaller'
                        )}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </section>
      )}

      <ConfirmDialog
        open={restoreConfirmOpen}
        title={t(locale, 'settings.restoreConfirmTitle')}
        body={t(locale, 'settings.restoreConfirmBody')}
        confirmLabel={t(locale, 'settings.restoreBtn')}
        danger
        busy={backupBusy}
        onCancel={() => setRestoreConfirmOpen(false)}
        onConfirm={() => void handleConfirmRestore()}
      />
    </div>
  )
}

function QrMatrixSvg({ modules, label }: { modules: boolean[][]; label: string }) {
  const size = modules.length
  const quiet = 3
  const dim = size + quiet * 2
  const rects: Array<{ x: number; y: number }> = []
  for (let y = 0; y < size; y++) {
    const row = modules[y]
    if (!row) continue
    for (let x = 0; x < row.length; x++) {
      if (row[x]) rects.push({ x: x + quiet, y: y + quiet })
    }
  }

  return (
    <svg
      data-testid="lan-qr"
      width={168}
      height={168}
      viewBox={`0 0 ${dim} ${dim}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
    >
      <rect width={dim} height={dim} fill="#FFFFFF" />
      {rects.map((cell) => (
        <rect key={`${cell.x}-${cell.y}`} x={cell.x} y={cell.y} width={1} height={1} fill="#0E1214" />
      ))}
    </svg>
  )
}
