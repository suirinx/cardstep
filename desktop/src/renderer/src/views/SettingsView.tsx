import { useEffect, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  ArrowDownToLine,
  ArrowUpFromLine,
  BookOpen,
  CheckCircle2,
  Cloud,
  Download,
  ExternalLink,
  EyeOff,
  FolderOpen,
  HardDrive,
  HardDriveDownload,
  HardDriveUpload,
  Info,
  KeyRound,
  Lock,
  RefreshCw,
  Shield,
  SlidersHorizontal,
  Upload,
  Wifi
} from 'lucide-react'
import type { ErrorCode } from '@shared/ipc'
import { t, translateError, type I18nKey } from '@shared/i18n'
import {
  APP_VERSION,
  CURRENCIES,
  MIN_PASSPHRASE_LENGTH,
  type AppLocale,
  type CloudDriveProvider,
  type CloudFolderStatus,
  type CurrencyCode,
  type DetectedCloudFolder,
  type LanSyncMode,
  type SyncOverwriteDirection,
  type SyncOverwritePreview,
  type ThemePreference,
  type UpdateCheckResult,
  type UpdateDownloadResult,
  type WebdavStatus
} from '@shared/types'
import { getApi } from '../lib/api'
import { formatBytes, formatCountdown, maskCount, maskText } from '../lib/privacy'
import { useAppStore } from '../stores/useAppStore'
import { Badge } from '../components/common/Badge'
import { BrandMark } from '../components/common/BrandMark'
import { ConfirmDialog } from '../components/common/ConfirmDialog'
import { SensitiveInput } from '../components/common/SensitiveInput'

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

function cloudProviderLabelKey(provider: CloudDriveProvider): I18nKey {
  switch (provider) {
    case 'google_drive':
      return 'settings.cloudProviderGoogle'
    case 'onedrive':
      return 'settings.cloudProviderOneDrive'
    case 'icloud_drive':
      return 'settings.cloudProviderICloud'
    default:
      return 'settings.cloudProviderCustom'
  }
}

export function SettingsView() {
  const bootstrap = useAppStore((s) => s.bootstrap)
  const snapshot = useAppStore((s) => s.snapshot)
  const settings = useAppStore((s) => s.settings)
  const storage = useAppStore((s) => s.storage)
  const lock = useAppStore((s) => s.lock)
  const lanStatus = useAppStore((s) => s.lanStatus)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const setLock = useAppStore((s) => s.setLock)
  const setLanStatus = useAppStore((s) => s.setLanStatus)
  const refreshSnapshot = useAppStore((s) => s.refreshSnapshot)
  const pushToast = useAppStore((s) => s.pushToast)

  const locale = settings.locale
  const privacyMode = settings.privacyMode
  const readOnly = storage.mode === 'read_only'
  const [activeTab, setActiveTab] = useState<SettingsTab>('sync')

  // Cloud Drive Folder Sync state
  const [detectedCloudFolders, setDetectedCloudFolders] = useState<DetectedCloudFolder[]>([])
  const [cloudStatus, setCloudStatus] = useState<CloudFolderStatus | null>(null)
  const [cloudProvider, setCloudProvider] = useState<CloudDriveProvider>('custom')
  const [cloudRootPath, setCloudRootPath] = useState('')
  const [cloudPassphrase, setCloudPassphrase] = useState('')
  const [cloudError, setCloudError] = useState('')
  const [cloudBusy, setCloudBusy] = useState(false)

  // WebDAV state
  const [webdav, setWebdav] = useState<WebdavStatus | null>(null)
  const [davUrl, setDavUrl] = useState('')
  const [davUser, setDavUser] = useState('')
  const [davPass, setDavPass] = useState('')
  const [davPhrase, setDavPhrase] = useState('')
  const [davError, setDavError] = useState('')
  const [davBusy, setDavBusy] = useState(false)

  // Unified direct overwrite confirmation modal state
  const [pendingOverwrite, setPendingOverwrite] = useState<SyncOverwritePreview | null>(null)
  const [overwriteExecuting, setOverwriteExecuting] = useState(false)

  // LAN state
  const [lanBusy, setLanBusy] = useState(false)
  const [pendingLanMode, setPendingLanMode] = useState<LanSyncMode | null>(null)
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
      const [detectedRes, cloudRes, davRes, lanRes] = await Promise.all([
        getApi().detectCloudSyncFolders(),
        getApi().getCloudFolderStatus(),
        getApi().getWebdavStatus(),
        getApi().getLanStatus()
      ])
      if (!active) return
      if (detectedRes.ok) {
        setDetectedCloudFolders(detectedRes.data)
      }
      if (cloudRes.ok) {
        setCloudStatus(cloudRes.data)
        setCloudProvider(cloudRes.data.provider ?? 'custom')
        setCloudRootPath(cloudRes.data.rootPath)
      }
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

  const handleSelectDetectedCloudFolder = (folder: DetectedCloudFolder) => {
    setCloudProvider(folder.provider)
    setCloudRootPath(folder.rootPath)
    setCloudError('')
  }

  const handlePickCloudFolder = async () => {
    if (cloudBusy) return
    setCloudBusy(true)
    setCloudError('')
    try {
      const res = await getApi().pickCloudSyncFolder()
      if (!res.ok) {
        if (res.code !== 'CANCELLED') {
          setCloudError(translateError(locale, res.code))
        }
        return
      }
      setCloudProvider('custom')
      setCloudRootPath(res.data.rootPath)
    } finally {
      setCloudBusy(false)
    }
  }

  const handleSaveCloudFolder = async (e: FormEvent) => {
    e.preventDefault()
    if (cloudBusy) return
    const trimmedPath = cloudRootPath.trim()
    if (!trimmedPath) {
      setCloudError(t(locale, 'settings.cloudNeedFolder'))
      return
    }
    if (!cloudStatus?.hasPassphrase && cloudPassphrase.length === 0) {
      setCloudError(t(locale, 'settings.cloudNeedPassphrase'))
      return
    }
    if (cloudPassphrase.length > 0 && cloudPassphrase.length < MIN_PASSPHRASE_LENGTH) {
      setCloudError(t(locale, 'settings.passphraseMin'))
      return
    }
    setCloudBusy(true)
    setCloudError('')
    try {
      const res = await getApi().saveCloudFolderConfig({
        provider: cloudProvider,
        rootPath: trimmedPath,
        passphrase: cloudPassphrase.length > 0 ? cloudPassphrase : undefined
      })
      if (!res.ok) {
        setCloudError(translateError(locale, res.code))
        return
      }
      setCloudStatus(res.data)
      setCloudRootPath(res.data.rootPath)
      setCloudPassphrase('')
      pushToast('success', t(locale, 'settings.cloudSavedToast'))
    } finally {
      setCloudBusy(false)
    }
  }

  const handleClearCloudFolder = async () => {
    if (cloudBusy) return
    setCloudBusy(true)
    setCloudError('')
    try {
      const res = await getApi().clearCloudFolderConfig()
      if (!res.ok) {
        setCloudError(translateError(locale, res.code))
        return
      }
      setCloudStatus(res.data)
      setCloudProvider('custom')
      setCloudRootPath('')
      setCloudPassphrase('')
      pushToast('info', t(locale, 'settings.cloudClearedToast'))
    } finally {
      setCloudBusy(false)
    }
  }

  const handlePreviewCloudOverwrite = async (direction: SyncOverwriteDirection) => {
    if (cloudBusy || readOnly) return
    setCloudBusy(true)
    setCloudError('')
    try {
      const res = await getApi().previewCloudFolderOverwrite(direction)
      if (!res.ok) {
        setCloudError(translateError(locale, res.code))
        return
      }
      setPendingOverwrite(res.data)
    } finally {
      setCloudBusy(false)
    }
  }

  const handleSaveWebdav = async (e: FormEvent) => {
    e.preventDefault()
    if (davBusy) return
    if (!webdav?.hasPassphrase && davPhrase.length === 0) {
      setDavError(t(locale, 'settings.cloudNeedPassphrase'))
      return
    }
    if (davPhrase.length > 0 && davPhrase.length < MIN_PASSPHRASE_LENGTH) {
      setDavError(t(locale, 'settings.passphraseMin'))
      return
    }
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

  const handlePreviewWebdavOverwrite = async (direction: SyncOverwriteDirection) => {
    if (davBusy || readOnly) return
    setDavBusy(true)
    setDavError('')
    try {
      const res = await getApi().previewWebdavOverwrite(direction)
      if (!res.ok) {
        setDavError(translateError(locale, res.code))
        return
      }
      setPendingOverwrite(res.data)
    } finally {
      setDavBusy(false)
    }
  }

  const handleConfirmOverwrite = async () => {
    if (!pendingOverwrite || overwriteExecuting) return
    setOverwriteExecuting(true)
    const target = pendingOverwrite
    try {
      const res =
        target.transport === 'cloud_folder'
          ? await getApi().executeCloudFolderOverwrite({
              direction: target.direction,
              previewToken: target.previewToken,
              confirmedOverwrite: true
            })
          : await getApi().executeWebdavOverwrite({
              direction: target.direction,
              previewToken: target.previewToken,
              confirmedOverwrite: true
            })

      setPendingOverwrite(null)

      if (!res.ok) {
        const msg = translateError(locale, res.code)
        if (target.transport === 'cloud_folder') {
          setCloudError(msg)
        } else {
          setDavError(msg)
        }
        return
      }

      if (target.transport === 'cloud_folder') {
        const [statusRes, detectedRes] = await Promise.all([
          getApi().getCloudFolderStatus(),
          getApi().detectCloudSyncFolders()
        ])
        if (statusRes.ok) setCloudStatus(statusRes.data)
        if (detectedRes.ok) setDetectedCloudFolders(detectedRes.data)
      } else {
        const statusRes = await getApi().getWebdavStatus()
        if (statusRes.ok) setWebdav(statusRes.data)
      }

      if (target.direction === 'pull_overwrite') {
        await refreshSnapshot()
        if (res.data.backupFileName) {
          pushToast(
            'success',
            t(locale, 'settings.syncPullDoneWithBackup', {
              backup: maskText(res.data.backupFileName, privacyMode)
            })
          )
        } else {
          pushToast(
            'success',
            t(locale, 'settings.syncPullDone', {
              cards: maskCount(res.data.cards, privacyMode),
              txs: maskCount(res.data.transactions, privacyMode),
              stmts: maskCount(res.data.statements, privacyMode),
              insts: maskCount(res.data.installments, privacyMode)
            })
          )
        }
      } else {
        pushToast(
          'success',
          t(locale, 'settings.syncPushDone', {
            cards: maskCount(res.data.cards, privacyMode),
            txs: maskCount(res.data.transactions, privacyMode),
            stmts: maskCount(res.data.statements, privacyMode),
            insts: maskCount(res.data.installments, privacyMode)
          })
        )
      }
    } finally {
      setOverwriteExecuting(false)
    }
  }

  const handleConfirmStartLan = async () => {
    if (!pendingLanMode || lanBusy || readOnly) return
    const chosenMode = pendingLanMode
    setLanBusy(true)
    try {
      const res = await getApi().startLanSession({
        mode: chosenMode,
        confirmedOverwrite: true
      })
      setPendingLanMode(null)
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
    if (exportPhrase.length < MIN_PASSPHRASE_LENGTH) {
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
          fileName: maskText(res.data.fileName, privacyMode),
          size: maskText(formatBytes(res.data.bytes), privacyMode)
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
      const currentPrivacy = useAppStore.getState().settings.privacyMode
      pushToast(
        'success',
        t(locale, 'settings.restoreDone', {
          fileName: maskText(res.data.fileName, currentPrivacy)
        })
      )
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
          {/* 1. Cloud Drive Folder Sync (Google Drive / OneDrive / iCloud Drive) */}
          <section data-testid="cloud-sync-section" className="cs-surface rounded-xl p-5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <HardDrive className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                  <h2 className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {t(locale, 'settings.cloudTitle')}
                  </h2>
                </div>
                <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.cloudDesc')}
                </p>
              </div>
              <Badge tone={cloudStatus?.configured ? 'success' : 'neutral'}>
                {t(
                  locale,
                  cloudStatus?.configured
                    ? 'settings.webdavStatusConfigured'
                    : 'settings.webdavStatusNotConfigured'
                )}
              </Badge>
            </div>

            {cloudStatus && !cloudStatus.secureStorageAvailable && (
              <div
                className="mt-3 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--warning-soft)',
                  borderColor: 'var(--warning-border)',
                  color: 'var(--warning)'
                }}
              >
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t(locale, 'settings.cloudSecureWarning')}</span>
              </div>
            )}

            {/* Auto-detected cloud folders */}
            <div className="mt-4">
              <div className="mb-2 text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                {t(locale, 'settings.cloudDetectedTitle')}
              </div>
              {detectedCloudFolders.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t(locale, 'settings.cloudDetectedNone')}
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {detectedCloudFolders.map((folder) => {
                    const isSelected =
                      cloudRootPath.trim().toLowerCase() === folder.rootPath.trim().toLowerCase()
                    return (
                      <div
                        key={folder.rootPath}
                        data-testid={`cloud-detected-${folder.provider}`}
                        className="flex flex-col justify-between gap-2 rounded-lg border p-3 text-xs"
                        style={{
                          backgroundColor: isSelected ? 'var(--accent-soft)' : 'var(--bg-elevated)',
                          borderColor: isSelected ? 'var(--accent-border)' : 'var(--border-subtle)'
                        }}
                      >
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                              {t(locale, cloudProviderLabelKey(folder.provider))}
                            </span>
                            <Badge tone={folder.remoteExists ? 'gold' : 'neutral'}>
                              {t(
                                locale,
                                folder.remoteExists
                                  ? 'settings.cloudDetectedHasArchive'
                                  : 'settings.cloudDetectedEmpty'
                              )}
                            </Badge>
                          </div>
                          <div
                            className="truncate text-[11px]"
                            style={{ color: 'var(--text-muted)' }}
                            title={privacyMode ? undefined : folder.rootPath}
                          >
                            {maskText(folder.rootPath, privacyMode)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleSelectDetectedCloudFolder(folder)}
                          className={isSelected ? 'cs-btn-primary py-1 text-xs' : 'cs-btn-secondary py-1 text-xs'}
                        >
                          {t(locale, isSelected ? 'settings.cloudBoundBadge' : 'settings.cloudBindBtn')}
                        </button>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>

            <form onSubmit={(e) => void handleSaveCloudFolder(e)} className="mt-4 space-y-3.5">
              <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'settings.cloudFolderPath')}
                  </label>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <SensitiveInput
                      kind="text"
                      data-testid="cloud-folder-path"
                      value={cloudRootPath}
                      onChange={(e) => {
                        setCloudRootPath(e.target.value)
                        setCloudProvider('custom')
                      }}
                      placeholder={t(locale, 'settings.cloudFolderPathPlaceholder')}
                      className="flex-1"
                    />
                    <button
                      type="button"
                      data-testid="cloud-pick-folder-btn"
                      disabled={cloudBusy}
                      onClick={() => void handlePickCloudFolder()}
                      className="cs-btn-secondary shrink-0 text-xs"
                    >
                      <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t(locale, 'settings.cloudPickFolder')}</span>
                    </button>
                  </div>
                  {cloudStatus?.syncFilePath && (
                    <div className="mt-1.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t(locale, 'settings.cloudSyncFileLabel')}:{' '}
                      <span>{maskText(cloudStatus.syncFilePath, privacyMode)}</span>
                    </div>
                  )}
                </div>

                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'settings.cloudPassphrase')}
                  </label>
                  <SensitiveInput
                    kind="text"
                    alwaysMasked
                    data-testid="cloud-passphrase"
                    value={cloudPassphrase}
                    onChange={(e) => setCloudPassphrase(e.target.value)}
                    placeholder={
                      cloudStatus?.hasPassphrase
                        ? t(locale, 'settings.cloudPassphraseKeep')
                        : t(locale, 'settings.cloudPassphrasePlaceholder')
                    }
                  />
                </div>
              </div>

              {cloudError && (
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
                  {cloudError}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                  {t(locale, 'settings.webdavLastSync')}:{' '}
                  <span className="tabular-nums">
                    {cloudStatus?.lastSyncAt
                      ? maskText(cloudStatus.lastSyncAt, privacyMode)
                      : t(locale, 'settings.webdavNeverSynced')}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {cloudStatus?.configured && (
                    <>
                      <button
                        type="button"
                        disabled={cloudBusy}
                        onClick={() => void handleClearCloudFolder()}
                        className="cs-btn-ghost text-xs"
                      >
                        {t(locale, 'settings.cloudClear')}
                      </button>
                      <button
                        type="button"
                        data-testid="cloud-push-btn"
                        disabled={cloudBusy || readOnly}
                        onClick={() => void handlePreviewCloudOverwrite('push_overwrite')}
                        className="cs-btn-secondary text-xs"
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t(locale, 'settings.cloudPushOverwrite')}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="cloud-pull-btn"
                        disabled={cloudBusy || readOnly}
                        onClick={() => void handlePreviewCloudOverwrite('pull_overwrite')}
                        className="cs-btn-secondary text-xs"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t(locale, 'settings.cloudPullOverwrite')}</span>
                      </button>
                    </>
                  )}
                  <button
                    type="submit"
                    data-testid="cloud-save-btn"
                    disabled={cloudBusy}
                    className="cs-btn-primary text-xs"
                  >
                    {t(locale, 'settings.cloudSave')}
                  </button>
                </div>
              </div>
            </form>
          </section>

          {/* 2. WebDAV Direct Overwrite Sync */}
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
                  <SensitiveInput
                    kind="text"
                    value={davUrl}
                    onChange={(e) => setDavUrl(e.target.value)}
                    placeholder={t(locale, 'settings.webdavUrlPlaceholder')}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'settings.webdavUsername')}
                  </label>
                  <SensitiveInput
                    kind="text"
                    value={davUser}
                    onChange={(e) => setDavUser(e.target.value)}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'settings.webdavPassword')}
                  </label>
                  <SensitiveInput
                    kind="text"
                    alwaysMasked
                    value={davPass}
                    onChange={(e) => setDavPass(e.target.value)}
                    placeholder={webdav?.hasPassword ? t(locale, 'settings.webdavPasswordKeep') : ''}
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                    {t(locale, 'settings.webdavPassphrase')}
                  </label>
                  <SensitiveInput
                    kind="text"
                    alwaysMasked
                    value={davPhrase}
                    onChange={(e) => setDavPhrase(e.target.value)}
                    placeholder={
                      webdav?.hasPassphrase
                        ? t(locale, 'settings.webdavPassphraseKeep')
                        : t(locale, 'settings.cloudPassphrasePlaceholder')
                    }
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
                    {webdav?.lastSyncAt
                      ? maskText(webdav.lastSyncAt, privacyMode)
                      : t(locale, 'settings.webdavNeverSynced')}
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
                        data-testid="webdav-push-btn"
                        disabled={davBusy || readOnly}
                        onClick={() => void handlePreviewWebdavOverwrite('push_overwrite')}
                        className="cs-btn-secondary text-xs"
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t(locale, 'settings.webdavPushOverwrite')}</span>
                      </button>
                      <button
                        type="button"
                        data-testid="webdav-pull-btn"
                        disabled={davBusy || readOnly}
                        onClick={() => void handlePreviewWebdavOverwrite('pull_overwrite')}
                        className="cs-btn-secondary text-xs"
                      >
                        <Download className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t(locale, 'settings.webdavPullOverwrite')}</span>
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

          {/* 3. LAN Wi-Fi Direct Overwrite Sync */}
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
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="lan-start-btn"
                    disabled={lanBusy || readOnly}
                    onClick={() => setPendingLanMode('send_overwrite')}
                    className="cs-btn-primary text-xs"
                  >
                    <ArrowUpFromLine className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t(locale, 'settings.lanStartSend')}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="lan-start-receive-btn"
                    disabled={lanBusy || readOnly}
                    onClick={() => setPendingLanMode('receive_overwrite')}
                    className="cs-btn-secondary text-xs"
                  >
                    <ArrowDownToLine className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t(locale, 'settings.lanStartReceive')}</span>
                  </button>
                </div>
              )}
            </div>

            {lanStatus.state === 'waiting' ? (
              <div className="mt-4 flex flex-col gap-5 sm:flex-row sm:items-center">
                {privacyMode ? (
                  <div
                    className="inline-flex shrink-0 items-center justify-center rounded-xl border p-3"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border-subtle)'
                    }}
                  >
                    <div
                      data-testid="lan-qr-masked"
                      className="flex flex-col items-center justify-center gap-2 text-center text-xs"
                      style={{
                        width: 168,
                        height: 168,
                        color: 'var(--text-muted)'
                      }}
                    >
                      <EyeOff className="h-6 w-6" style={{ color: 'var(--accent)' }} aria-hidden="true" />
                      <span>{t(locale, 'settings.lanQrHidden')}</span>
                    </div>
                  </div>
                ) : (
                  <div
                    className="inline-flex shrink-0 items-center justify-center rounded-xl border p-3"
                    style={{ backgroundColor: '#FFFFFF', borderColor: 'var(--border-default)' }}
                  >
                    <QrMatrixSvg
                      modules={lanStatus.session.qrModules}
                      label={t(locale, 'settings.lanQrLabel')}
                    />
                  </div>
                )}
                <div className="space-y-3 text-xs">
                  <div>
                    <Badge tone={lanStatus.session.mode === 'receive_overwrite' ? 'warning' : 'gold'}>
                      {t(
                        locale,
                        lanStatus.session.mode === 'receive_overwrite'
                          ? 'settings.lanModeReceiveBadge'
                          : 'settings.lanModeSendBadge'
                      )}
                    </Badge>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-muted)' }}>{t(locale, 'settings.lanCodeLabel')}</div>
                    <div
                      data-testid="lan-code"
                      className="tabular-nums mt-1 text-2xl font-semibold tracking-[0.25em]"
                      style={{ color: 'var(--accent)' }}
                    >
                      {privacyMode ? '••••••' : lanStatus.session.code}
                    </div>
                  </div>
                  <div>
                    <div style={{ color: 'var(--text-muted)' }}>
                      {t(locale, 'settings.lanEndpointLabel')}
                    </div>
                    <div className="tabular-nums mt-0.5 font-medium" style={{ color: 'var(--text-primary)' }}>
                      {maskText(`${lanStatus.session.host}:${lanStatus.session.port}`, privacyMode)}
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
                        cards: maskCount(lanStatus.report.cards, privacyMode),
                        txs: maskCount(lanStatus.report.transactions, privacyMode)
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
              <button type="submit" disabled={backupBusy || readOnly} className="cs-btn-primary text-xs">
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

      {/* Direct Overwrite Confirmation Dialog for Cloud Drive Folder & WebDAV */}
      <ConfirmDialog
        open={Boolean(pendingOverwrite)}
        title={
          pendingOverwrite
            ? t(
                locale,
                pendingOverwrite.direction === 'push_overwrite'
                  ? 'settings.syncOverwriteConfirmTitlePush'
                  : 'settings.syncOverwriteConfirmTitlePull'
              )
            : ''
        }
        confirmLabel={t(locale, 'settings.syncOverwriteConfirmBtn')}
        confirmTestId="sync-overwrite-confirm"
        danger
        busy={overwriteExecuting}
        confirmDisabled={
          Boolean(
            pendingOverwrite &&
              pendingOverwrite.direction === 'pull_overwrite' &&
              !pendingOverwrite.remoteExists
          )
        }
        maxWidthClass="max-w-lg"
        onCancel={() => {
          if (!overwriteExecuting) setPendingOverwrite(null)
        }}
        onConfirm={() => void handleConfirmOverwrite()}
      >
        {pendingOverwrite && (
          <div className="space-y-3 text-xs">
            <div
              className="flex items-start gap-2 rounded-lg border px-3 py-2.5 font-medium"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger)'
              }}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t(locale, 'settings.syncOverwriteWarning')}</span>
            </div>

            <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {t(
                locale,
                pendingOverwrite.direction === 'push_overwrite'
                  ? 'settings.syncOverwritePushNotice'
                  : 'settings.syncOverwritePullNotice'
              )}
            </p>

            <div
              className="space-y-2 rounded-lg border p-3"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-subtle)'
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <span style={{ color: 'var(--text-muted)' }}>
                  {t(locale, 'settings.syncOverwriteTarget')}
                </span>
                <span className="truncate font-medium" style={{ color: 'var(--text-primary)' }}>
                  {maskText(pendingOverwrite.targetLabel, privacyMode)}
                </span>
              </div>

              <div className="border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t(locale, 'settings.syncOverwriteLocalLabel')}
                </div>
                <div className="tabular-nums mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.syncOverwriteCounts', {
                    cards: maskCount(pendingOverwrite.localCounts.cards, privacyMode),
                    stmts: maskCount(pendingOverwrite.localCounts.statements, privacyMode),
                    txs: maskCount(pendingOverwrite.localCounts.transactions, privacyMode),
                    insts: maskCount(pendingOverwrite.localCounts.installments, privacyMode)
                  })}
                </div>
              </div>

              <div className="border-t pt-2" style={{ borderColor: 'var(--border-subtle)' }}>
                <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t(locale, 'settings.syncOverwriteRemoteLabel')}
                </div>
                {!pendingOverwrite.remoteExists ? (
                  <div className="mt-0.5" style={{ color: 'var(--warning)' }}>
                    {t(locale, 'settings.syncOverwriteRemoteMissing')}
                  </div>
                ) : pendingOverwrite.remoteCounts ? (
                  <>
                    <div className="tabular-nums mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                      {t(locale, 'settings.syncOverwriteCounts', {
                        cards: maskCount(pendingOverwrite.remoteCounts.cards, privacyMode),
                        stmts: maskCount(pendingOverwrite.remoteCounts.statements, privacyMode),
                        txs: maskCount(pendingOverwrite.remoteCounts.transactions, privacyMode),
                        insts: maskCount(pendingOverwrite.remoteCounts.installments, privacyMode)
                      })}
                    </div>
                    {pendingOverwrite.remoteExportedAt && (
                      <div className="tabular-nums mt-0.5 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {t(locale, 'settings.syncOverwriteRemoteTime', {
                          time: maskText(pendingOverwrite.remoteExportedAt, privacyMode)
                        })}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="mt-0.5" style={{ color: 'var(--warning)' }}>
                    {t(locale, 'settings.syncOverwriteRemoteUnreadable')}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </ConfirmDialog>

      {/* Direct Overwrite Confirmation Dialog for LAN Wi-Fi Direct */}
      <ConfirmDialog
        open={Boolean(pendingLanMode)}
        title={
          pendingLanMode
            ? t(
                locale,
                pendingLanMode === 'receive_overwrite'
                  ? 'settings.lanConfirmReceiveTitle'
                  : 'settings.lanConfirmSendTitle'
              )
            : ''
        }
        confirmLabel={t(locale, 'settings.syncOverwriteConfirmBtn')}
        confirmTestId="sync-overwrite-confirm"
        danger
        busy={lanBusy}
        maxWidthClass="max-w-lg"
        onCancel={() => {
          if (!lanBusy) setPendingLanMode(null)
        }}
        onConfirm={() => void handleConfirmStartLan()}
      >
        {pendingLanMode && (
          <div className="space-y-3 text-xs">
            <div
              className="flex items-start gap-2 rounded-lg border px-3 py-2.5 font-medium"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger)'
              }}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t(locale, 'settings.syncOverwriteWarning')}</span>
            </div>

            <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {t(
                locale,
                pendingLanMode === 'receive_overwrite'
                  ? 'settings.lanConfirmReceiveBody'
                  : 'settings.lanConfirmSendBody'
              )}
            </p>

            {snapshot && (
              <div
                className="rounded-lg border p-3"
                style={{
                  backgroundColor: 'var(--bg-elevated)',
                  borderColor: 'var(--border-subtle)'
                }}
              >
                <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                  {t(locale, 'settings.syncOverwriteLocalLabel')}
                </div>
                <div className="tabular-nums mt-0.5" style={{ color: 'var(--text-secondary)' }}>
                  {t(locale, 'settings.syncOverwriteCounts', {
                    cards: maskCount(snapshot.cards.length, privacyMode),
                    stmts: maskCount(snapshot.statements.length, privacyMode),
                    txs: maskCount(snapshot.totalTransactionCount, privacyMode),
                    insts: maskCount(snapshot.installments.length, privacyMode)
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </ConfirmDialog>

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
