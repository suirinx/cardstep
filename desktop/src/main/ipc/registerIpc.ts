// Registers all Zod-validated, origin-checked, lock-gated IPC handlers for CardStep Desktop.
// Heavy backup, sync, and update modules are loaded lazily via dynamic import factories on first use.
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { ZodType } from 'zod'
import { IPC_CHANNELS, type AppEvent, type ErrorCode, type Result } from '../../shared/ipc'
import { localToday } from '../../shared/engine/dates'
import { APP_VERSION, type BootstrapInfo, type LanSessionStatus } from '../../shared/types'
import { AppError, type SqliteEngine } from '../db/sqliteEngine'
import type { CardStepRepository } from '../db/repository'
import { isTrustedFrameUrl, type SecurityGuard, type TrustedOriginOptions } from '../security/guard'
import type { ReminderScheduler } from '../services/reminders/reminderScheduler'
import type { PreOverwriteBackupResult } from '../services/ports'
import type { LanSyncServer } from '../services/sync/lanSync'
import type { SyncOverwriteTokenStore } from '../services/sync/overwriteGuard'
import type { SyncCredentialStore } from '../services/sync/syncCredentialStore'
import type { UpdateService } from '../services/updates/updateService'
import {
  archiveCardSchema,
  cancelInstallmentSchema,
  cardInputSchema,
  changePinSchema,
  cloudFolderConfigSchema,
  dismissReminderSchema,
  exportPassphraseSchema,
  idOnlySchema,
  installmentInputSchema,
  passphraseSchema,
  pinOnlySchema,
  reorderCardsSchema,
  reverseTxSchema,
  settingsPatchSchema,
  startLanSessionSchema,
  statementInputSchema,
  syncOverwriteDirectionSchema,
  syncOverwriteExecuteSchema,
  txFilterSchema,
  txInputSchema,
  txMetaPatchSchema,
  webdavConfigSchema
} from './schemas'

export type BackupServiceModule = typeof import('../services/backup/backupService')
export type CloudFolderSyncModule = typeof import('../services/sync/cloudFolderSync')
export type WebdavSyncModule = typeof import('../services/sync/webdavSync')

export interface IpcRuntimeDeps {
  isPackaged: boolean
  originOpts: TrustedOriginOptions
  getWindow: () => BrowserWindow | null
  emitEvent: (event: AppEvent) => void
  engine: SqliteEngine
  repo: CardStepRepository
  guard: SecurityGuard
  reminders: ReminderScheduler
  getCredStore: () => Promise<SyncCredentialStore>
  getLanServer: () => Promise<LanSyncServer>
  getLanStatusSync: () => LanSessionStatus
  stopLanServerIfRunning: () => Promise<boolean>
  getUpdateService: () => Promise<UpdateService>
  getBackupService: () => Promise<BackupServiceModule>
  getCloudFolderSync: () => Promise<CloudFolderSyncModule>
  getWebdavSync: () => Promise<WebdavSyncModule>
  getOverwriteTokenStore: () => Promise<SyncOverwriteTokenStore>
  createPreOverwriteBackup: () => Promise<PreOverwriteBackupResult>
  onBootstrapCalled?: () => void
}

function isServiceErrorLike(err: unknown): err is Error & { code: ErrorCode } {
  return (
    err instanceof Error &&
    err.name === 'ServiceError' &&
    typeof (err as { code?: unknown }).code === 'string'
  )
}

function toErrorResult(err: unknown): { ok: false; code: ErrorCode; message: string } {
  if (err instanceof AppError) {
    return { ok: false, code: err.code, message: err.message }
  }
  if (isServiceErrorLike(err)) {
    return { ok: false, code: err.code, message: err.message }
  }
  const msg = err instanceof Error ? err.message : 'Unexpected internal error'
  return { ok: false, code: 'INTERNAL_ERROR', message: msg }
}

function parseWith<T>(schema: ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    throw new AppError(
      'VALIDATION_ERROR',
      first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Invalid input'
    )
  }
  return parsed.data
}

export function registerIpcHandlers(deps: IpcRuntimeDeps): () => void {
  const { originOpts, engine, repo, guard, reminders, emitEvent } = deps

  const registeredChannels: string[] = []

  const handle = <T>(
    channel: string,
    opts: { allowWhenLocked?: boolean; allowInReadOnly?: boolean },
    fn: (event: IpcMainInvokeEvent, arg: unknown) => Promise<T> | T
  ): void => {
    registeredChannels.push(channel)
    ipcMain.handle(channel, async (event, arg): Promise<Result<T>> => {
      try {
        if (!isTrustedFrameUrl(event.senderFrame?.url, originOpts)) {
          return { ok: false, code: 'AUTH_FAILED', message: 'Untrusted IPC sender frame' }
        }
        if (!opts.allowWhenLocked) {
          guard.assertUnlocked()
        }
        if (!opts.allowInReadOnly) {
          engine.assertWritable()
        }
        const data = await fn(event, arg)
        return { ok: true, data }
      } catch (err) {
        return toErrorResult(err)
      }
    })
  }

  // Activity heartbeat (fire-and-forget)
  const activityListener = (event: Electron.IpcMainEvent): void => {
    if (!isTrustedFrameUrl(event.senderFrame?.url, originOpts)) return
    guard.recordActivity()
  }
  ipcMain.on(IPC_CHANNELS.reportActivity, activityListener)

  // -------------------------------------------------------------------------
  // Bootstrap & Snapshot
  // -------------------------------------------------------------------------

  handle<BootstrapInfo>(
    IPC_CHANNELS.getBootstrap,
    { allowWhenLocked: true, allowInReadOnly: true },
    () => {
      const info: BootstrapInfo = {
        version: APP_VERSION,
        platform: process.platform,
        isPackaged: deps.isPackaged,
        settings: repo.getSettings(),
        lock: guard.lock.getState(),
        storage: engine.storageState
      }
      deps.onBootstrapCalled?.()
      return info
    }
  )

  handle(IPC_CHANNELS.getSnapshot, { allowInReadOnly: true }, () => repo.getSnapshot())

  // -------------------------------------------------------------------------
  // Credit Cards
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.upsertCard, {}, (_e, raw) => {
    const input = parseWith(cardInputSchema, raw)
    const card = repo.upsertCard(input)
    emitEvent({ type: 'data-changed' })
    return card
  })

  handle(IPC_CHANNELS.setCardArchived, {}, (_e, raw) => {
    const { id, archived } = parseWith(archiveCardSchema, raw)
    const card = repo.setCardArchived(id, archived)
    emitEvent({ type: 'data-changed' })
    return card
  })

  handle(IPC_CHANNELS.deleteCard, {}, (_e, raw) => {
    const { id } = parseWith(idOnlySchema, raw)
    const res = repo.deleteCard(id)
    emitEvent({ type: 'data-changed' })
    return res
  })

  handle(IPC_CHANNELS.reorderCards, {}, (_e, raw) => {
    const { ids } = parseWith(reorderCardsSchema, raw)
    const res = repo.reorderCards(ids)
    emitEvent({ type: 'data-changed' })
    return res
  })

  // -------------------------------------------------------------------------
  // Transactions
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.listTransactions, { allowInReadOnly: true }, (_e, raw) => {
    const filter = parseWith(txFilterSchema, raw ?? {})
    return repo.listTransactions(filter)
  })

  handle(IPC_CHANNELS.recordTransaction, {}, (_e, raw) => {
    const input = parseWith(txInputSchema, raw)
    const tx = repo.recordTransaction(input)
    emitEvent({ type: 'data-changed' })
    return tx
  })

  handle(IPC_CHANNELS.reverseTransaction, {}, (_e, raw) => {
    const { id, note } = parseWith(reverseTxSchema, raw)
    const tx = repo.reverseTransaction(id, note)
    emitEvent({ type: 'data-changed' })
    return tx
  })

  handle(IPC_CHANNELS.updateTransactionMeta, {}, (_e, raw) => {
    const patch = parseWith(txMetaPatchSchema, raw)
    const tx = repo.updateTransactionMeta(patch)
    emitEvent({ type: 'data-changed' })
    return tx
  })

  // -------------------------------------------------------------------------
  // Statements
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.upsertStatement, {}, (_e, raw) => {
    const input = parseWith(statementInputSchema, raw)
    const stmt = repo.upsertStatement(input)
    emitEvent({ type: 'data-changed' })
    return stmt
  })

  handle(IPC_CHANNELS.deleteStatement, {}, (_e, raw) => {
    const { id } = parseWith(idOnlySchema, raw)
    const res = repo.deleteStatement(id)
    emitEvent({ type: 'data-changed' })
    return res
  })

  // -------------------------------------------------------------------------
  // Installments
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.upsertInstallment, {}, (_e, raw) => {
    const input = parseWith(installmentInputSchema, raw)
    const plan = repo.upsertInstallment(input)
    emitEvent({ type: 'data-changed' })
    return plan
  })

  handle(IPC_CHANNELS.markInstallmentTermPaid, {}, (_e, raw) => {
    const { id } = parseWith(idOnlySchema, raw)
    const plan = repo.markInstallmentTermPaid(id)
    emitEvent({ type: 'data-changed' })
    return plan
  })

  handle(IPC_CHANNELS.setInstallmentCancelled, {}, (_e, raw) => {
    const { id, cancelled } = parseWith(cancelInstallmentSchema, raw)
    const plan = repo.setInstallmentCancelled(id, cancelled)
    emitEvent({ type: 'data-changed' })
    return plan
  })

  handle(IPC_CHANNELS.deleteInstallment, {}, (_e, raw) => {
    const { id } = parseWith(idOnlySchema, raw)
    const res = repo.deleteInstallment(id)
    emitEvent({ type: 'data-changed' })
    return res
  })

  // -------------------------------------------------------------------------
  // Reminders & Settings
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.dismissReminder, {}, (_e, raw) => {
    const { dedupeKey } = parseWith(dismissReminderSchema, raw)
    const res = repo.dismissReminder(dedupeKey)
    emitEvent({ type: 'data-changed' })
    return res
  })

  handle(IPC_CHANNELS.getSettings, { allowWhenLocked: true, allowInReadOnly: true }, () =>
    repo.getSettings()
  )

  handle(IPC_CHANNELS.updateSettings, {}, (_e, raw) => {
    const patch = parseWith(settingsPatchSchema, raw)
    const updated = repo.updateSettings(patch)
    guard.setIdleLockMinutes(updated.idleLockMinutes)
    emitEvent({ type: 'settings-changed', settings: updated })
    if (patch.remindersEnabled) {
      reminders.scanNow()
    }
    return updated
  })

  // -------------------------------------------------------------------------
  // PIN & App Lock
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.getLockState, { allowWhenLocked: true, allowInReadOnly: true }, () =>
    guard.lock.getState()
  )

  handle(IPC_CHANNELS.setupPin, { allowInReadOnly: true }, (_e, raw) => {
    const { pin } = parseWith(pinOnlySchema, raw)
    return guard.lock.setupPin(pin)
  })

  handle(IPC_CHANNELS.changePin, { allowInReadOnly: true }, (_e, raw) => {
    const { currentPin, nextPin } = parseWith(changePinSchema, raw)
    return guard.lock.changePin(currentPin, nextPin)
  })

  handle(IPC_CHANNELS.disablePin, { allowInReadOnly: true }, (_e, raw) => {
    const { pin } = parseWith(pinOnlySchema, raw)
    return guard.lock.disablePin(pin)
  })

  handle(IPC_CHANNELS.unlock, { allowWhenLocked: true, allowInReadOnly: true }, (_e, raw) => {
    const { pin } = parseWith(pinOnlySchema, raw)
    const state = guard.lock.unlock(pin)
    guard.recordActivity()
    emitEvent({ type: 'unlocked' })
    return state
  })

  handle(IPC_CHANNELS.lockNow, { allowInReadOnly: true }, () => {
    const state = guard.lock.lockNow()
    if (state.locked) {
      void deps.stopLanServerIfRunning()
      emitEvent({ type: 'locked' })
    }
    return state
  })

  // -------------------------------------------------------------------------
  // Encrypted `.csbackup` Export & Fail-Closed Restore (lazy)
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.exportBackup, {}, async (_e, raw) => {
    const { passphrase } = parseWith(exportPassphraseSchema, raw)
    const win = deps.getWindow()
    const dateStamp = localToday()
    const dialogOpts: Electron.SaveDialogOptions = {
      defaultPath: `cardstep-backup-${dateStamp}.csbackup`,
      filters: [{ name: 'CardStep Backup', extensions: ['csbackup'] }]
    }
    const chosen = win
      ? await dialog.showSaveDialog(win, dialogOpts)
      : await dialog.showSaveDialog(dialogOpts)
    if (chosen.canceled || !chosen.filePath) {
      throw new AppError('CANCELLED', 'Backup export cancelled')
    }
    const backupMod = await deps.getBackupService()
    return backupMod.exportBackup(engine, passphrase, chosen.filePath)
  })

  handle(IPC_CHANNELS.restoreBackup, { allowInReadOnly: true }, async (_e, raw) => {
    const { passphrase } = parseWith(passphraseSchema, raw)
    const win = deps.getWindow()
    const dialogOpts: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: [{ name: 'CardStep Backup', extensions: ['csbackup'] }]
    }
    const chosen = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts)
    if (chosen.canceled || !chosen.filePaths[0]) {
      throw new AppError('CANCELLED', 'Backup restore cancelled')
    }
    const backupMod = await deps.getBackupService()
    const res = await backupMod.restoreBackup(engine, passphrase, chosen.filePaths[0])
    if (engine.isWritable) {
      reminders.start()
    }
    emitEvent({ type: 'storage-changed', storage: engine.storageState })
    emitEvent({ type: 'data-changed' })
    emitEvent({ type: 'settings-changed', settings: repo.getSettings() })
    return { fileName: res.fileName }
  })

  // -------------------------------------------------------------------------
  // Cloud Drive Folder Sync (Google Drive / OneDrive / iCloud Drive, lazy)
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.detectCloudSyncFolders, { allowInReadOnly: true }, async () => {
    const cloudMod = await deps.getCloudFolderSync()
    return cloudMod.detectCloudSyncFolders()
  })

  handle(IPC_CHANNELS.getCloudFolderStatus, { allowInReadOnly: true }, async () => {
    const credStore = await deps.getCredStore()
    return credStore.getCloudFolderStatus()
  })

  handle(IPC_CHANNELS.pickCloudSyncFolder, { allowInReadOnly: true }, async () => {
    const win = deps.getWindow()
    const dialogOpts: Electron.OpenDialogOptions = {
      properties: ['openDirectory', 'createDirectory']
    }
    const chosen = win
      ? await dialog.showOpenDialog(win, dialogOpts)
      : await dialog.showOpenDialog(dialogOpts)
    if (chosen.canceled || !chosen.filePaths[0]) {
      throw new AppError('CANCELLED', 'Folder selection cancelled')
    }
    return { rootPath: chosen.filePaths[0] }
  })

  handle(IPC_CHANNELS.saveCloudFolderConfig, { allowInReadOnly: true }, async (_e, raw) => {
    const input = parseWith(cloudFolderConfigSchema, raw)
    const credStore = await deps.getCredStore()
    return credStore.saveCloudFolderConfig(input)
  })

  handle(IPC_CHANNELS.clearCloudFolderConfig, { allowInReadOnly: true }, async () => {
    const credStore = await deps.getCredStore()
    return credStore.clearCloudFolder()
  })

  handle(IPC_CHANNELS.previewCloudFolderOverwrite, {}, async (_e, raw) => {
    const { direction } = parseWith(syncOverwriteDirectionSchema, raw)
    const [credStore, cloudMod, tokenStore] = await Promise.all([
      deps.getCredStore(),
      deps.getCloudFolderSync(),
      deps.getOverwriteTokenStore()
    ])
    const creds = await credStore.loadCloudFolderCredentials()
    if (!creds) {
      throw new AppError('NOT_CONFIGURED', 'Cloud drive sync folder is not configured')
    }
    return cloudMod.previewCloudFolderOverwrite(repo, creds, direction, tokenStore)
  })

  handle(IPC_CHANNELS.executeCloudFolderOverwrite, {}, async (_e, raw) => {
    const { direction, previewToken, confirmedOverwrite } = parseWith(
      syncOverwriteExecuteSchema,
      raw
    )
    const [credStore, cloudMod, tokenStore, backupMod] = await Promise.all([
      deps.getCredStore(),
      deps.getCloudFolderSync(),
      deps.getOverwriteTokenStore(),
      deps.getBackupService()
    ])
    const creds = await credStore.loadCloudFolderCredentials()
    if (!creds) {
      throw new AppError('NOT_CONFIGURED', 'Cloud drive sync folder is not configured')
    }
    try {
      const report = await cloudMod.executeCloudFolderOverwrite(
        repo,
        creds,
        {
          direction,
          previewToken: previewToken ?? '',
          confirmedOverwrite: confirmedOverwrite === true
        },
        tokenStore,
        () => backupMod.createPreOverwriteBackup(engine)
      )
      await credStore.recordCloudFolderOutcome({ ok: true, syncedAt: report.finishedAt })
      if (direction === 'pull_overwrite') {
        emitEvent({ type: 'data-changed' })
      }
      return report
    } catch (err) {
      const errResult = toErrorResult(err)
      if (errResult.code !== 'OVERWRITE_CONFIRMATION_REQUIRED') {
        await credStore.recordCloudFolderOutcome({ ok: false, errorCode: errResult.code })
      }
      throw err
    }
  })

  // -------------------------------------------------------------------------
  // Encrypted WebDAV Direct Overwrite Sync (lazy)
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.getWebdavStatus, { allowInReadOnly: true }, async () => {
    const credStore = await deps.getCredStore()
    return credStore.getStatus()
  })

  handle(IPC_CHANNELS.saveWebdavConfig, { allowInReadOnly: true }, async (_e, raw) => {
    const input = parseWith(webdavConfigSchema, raw)
    const credStore = await deps.getCredStore()
    return credStore.saveConfig(input)
  })

  handle(IPC_CHANNELS.clearWebdavConfig, { allowInReadOnly: true }, async () => {
    const credStore = await deps.getCredStore()
    return credStore.clear()
  })

  handle(IPC_CHANNELS.testWebdav, { allowInReadOnly: true }, async () => {
    const [credStore, webdavMod] = await Promise.all([deps.getCredStore(), deps.getWebdavSync()])
    const creds = await credStore.loadCredentials()
    if (!creds) {
      throw new AppError('NOT_CONFIGURED', 'WebDAV is not configured')
    }
    return webdavMod.testWebdav(creds)
  })

  handle(IPC_CHANNELS.previewWebdavOverwrite, {}, async (_e, raw) => {
    const { direction } = parseWith(syncOverwriteDirectionSchema, raw)
    const [credStore, webdavMod, tokenStore] = await Promise.all([
      deps.getCredStore(),
      deps.getWebdavSync(),
      deps.getOverwriteTokenStore()
    ])
    const creds = await credStore.loadCredentials()
    if (!creds) {
      throw new AppError('NOT_CONFIGURED', 'WebDAV is not configured')
    }
    return webdavMod.previewWebdavOverwrite(repo, creds, direction, tokenStore)
  })

  handle(IPC_CHANNELS.executeWebdavOverwrite, {}, async (_e, raw) => {
    const { direction, previewToken, confirmedOverwrite } = parseWith(
      syncOverwriteExecuteSchema,
      raw
    )
    const [credStore, webdavMod, tokenStore, backupMod] = await Promise.all([
      deps.getCredStore(),
      deps.getWebdavSync(),
      deps.getOverwriteTokenStore(),
      deps.getBackupService()
    ])
    const creds = await credStore.loadCredentials()
    if (!creds) {
      throw new AppError('NOT_CONFIGURED', 'WebDAV is not configured')
    }
    try {
      const report = await webdavMod.executeWebdavOverwrite(
        repo,
        creds,
        {
          direction,
          previewToken: previewToken ?? '',
          confirmedOverwrite: confirmedOverwrite === true
        },
        tokenStore,
        () => backupMod.createPreOverwriteBackup(engine)
      )
      await credStore.recordSyncOutcome({ ok: true, syncedAt: report.finishedAt })
      if (direction === 'pull_overwrite') {
        emitEvent({ type: 'data-changed' })
      }
      return report
    } catch (err) {
      const errResult = toErrorResult(err)
      if (errResult.code !== 'OVERWRITE_CONFIRMATION_REQUIRED') {
        await credStore.recordSyncOutcome({ ok: false, errorCode: errResult.code })
      }
      throw err
    }
  })

  // -------------------------------------------------------------------------
  // Ephemeral LAN Wi-Fi Direct Overwrite Sync (lazy)
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.startLanSession, {}, async (_e, raw) => {
    const { mode, confirmedOverwrite } = parseWith(startLanSessionSchema, raw ?? {})
    if (confirmedOverwrite !== true) {
      throw new AppError(
        'OVERWRITE_CONFIRMATION_REQUIRED',
        'Starting a LAN direct overwrite session requires explicit confirmation'
      )
    }
    const lanServer = await deps.getLanServer()
    return lanServer.start(mode)
  })

  handle(IPC_CHANNELS.stopLanSession, { allowInReadOnly: true }, async () => {
    const stopped = await deps.stopLanServerIfRunning()
    return { stopped }
  })

  handle(IPC_CHANNELS.getLanStatus, { allowInReadOnly: true }, () => deps.getLanStatusSync())

  // -------------------------------------------------------------------------
  // Software Updates (lazy)
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.checkForUpdates, { allowInReadOnly: true }, async () => {
    const updates = await deps.getUpdateService()
    return updates.checkForUpdates()
  })
  handle(IPC_CHANNELS.downloadUpdate, { allowInReadOnly: true }, async () => {
    const updates = await deps.getUpdateService()
    return updates.downloadUpdate()
  })
  handle(IPC_CHANNELS.applyUpdate, { allowInReadOnly: true }, async () => {
    const updates = await deps.getUpdateService()
    return updates.applyUpdate()
  })
  handle(IPC_CHANNELS.openReleasePage, { allowInReadOnly: true }, async () => {
    const updates = await deps.getUpdateService()
    return updates.openReleasePage()
  })

  return () => {
    ipcMain.removeListener(IPC_CHANNELS.reportActivity, activityListener)
    for (const channel of registeredChannels) {
      ipcMain.removeHandler(channel)
    }
  }
}
