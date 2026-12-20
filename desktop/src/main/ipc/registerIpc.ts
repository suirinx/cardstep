// Registers all Zod-validated, origin-checked, lock-gated IPC handlers for CardStep Desktop.
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { ZodType } from 'zod'
import { IPC_CHANNELS, type AppEvent, type ErrorCode, type Result } from '../../shared/ipc'
import { APP_VERSION, type BootstrapInfo, type LanSessionStatus } from '../../shared/types'
import { AppError, type SqliteEngine } from '../db/sqliteEngine'
import type { CardStepRepository } from '../db/repository'
import { isTrustedFrameUrl, type SecurityGuard, type TrustedOriginOptions } from '../security/guard'
import { exportBackup, restoreBackup } from '../services/backup/backupService'
import { isServiceError } from '../services/crypto/envelopeCrypto'
import type { ReminderScheduler } from '../services/reminders/reminderScheduler'
import type { LanSyncServer } from '../services/sync/lanSync'
import type { SyncCredentialStore } from '../services/sync/syncCredentialStore'
import { syncWebdavNow, testWebdav } from '../services/sync/webdavSync'
import type { UpdateService } from '../services/updates/updateService'
import {
  archiveCardSchema,
  cancelInstallmentSchema,
  cardInputSchema,
  changePinSchema,
  dismissReminderSchema,
  idOnlySchema,
  installmentInputSchema,
  passphraseSchema,
  pinOnlySchema,
  reorderCardsSchema,
  reverseTxSchema,
  settingsPatchSchema,
  statementInputSchema,
  txFilterSchema,
  txInputSchema,
  txMetaPatchSchema,
  webdavConfigSchema
} from './schemas'

export interface IpcRuntimeDeps {
  isPackaged: boolean
  originOpts: TrustedOriginOptions
  getWindow: () => BrowserWindow | null
  emitEvent: (event: AppEvent) => void
  engine: SqliteEngine
  repo: CardStepRepository
  guard: SecurityGuard
  credStore: SyncCredentialStore
  lanServer: LanSyncServer
  reminders: ReminderScheduler
  updates: UpdateService
}

function toErrorResult(err: unknown): { ok: false; code: ErrorCode; message: string } {
  if (err instanceof AppError) {
    return { ok: false, code: err.code, message: err.message }
  }
  if (isServiceError(err)) {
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
  const { originOpts, engine, repo, guard, credStore, lanServer, reminders, updates, emitEvent } =
    deps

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

  // Forward LAN sync lifecycle events & refresh snapshot when an exchange completes
  const unsubLan = lanServer.onStatus((status: LanSessionStatus) => {
    emitEvent({ type: 'lan-status', status })
    if (status.state === 'completed') {
      emitEvent({ type: 'data-changed' })
    }
  })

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
    () => ({
      version: APP_VERSION,
      platform: process.platform,
      isPackaged: deps.isPackaged,
      settings: repo.getSettings(),
      lock: guard.lock.getState(),
      storage: engine.storageState
    })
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
      void lanServer.stop()
      emitEvent({ type: 'locked' })
    }
    return state
  })

  // -------------------------------------------------------------------------
  // Encrypted `.csbackup` Export & Fail-Closed Restore
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.exportBackup, {}, async (_e, raw) => {
    const { passphrase } = parseWith(passphraseSchema, raw)
    const win = deps.getWindow()
    const dateStamp = new Date().toISOString().slice(0, 10)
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
    return exportBackup(engine, passphrase, chosen.filePath)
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
    const res = await restoreBackup(engine, passphrase, chosen.filePaths[0])
    if (engine.isWritable) {
      reminders.start()
    }
    emitEvent({ type: 'storage-changed', storage: engine.storageState })
    emitEvent({ type: 'data-changed' })
    emitEvent({ type: 'settings-changed', settings: repo.getSettings() })
    return { fileName: res.fileName }
  })

  // -------------------------------------------------------------------------
  // Encrypted WebDAV Sync
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.getWebdavStatus, { allowInReadOnly: true }, () => credStore.getStatus())

  handle(IPC_CHANNELS.saveWebdavConfig, { allowInReadOnly: true }, (_e, raw) => {
    const input = parseWith(webdavConfigSchema, raw)
    return credStore.saveConfig(input)
  })

  handle(IPC_CHANNELS.clearWebdavConfig, { allowInReadOnly: true }, () => credStore.clear())

  handle(IPC_CHANNELS.testWebdav, { allowInReadOnly: true }, async () => {
    const creds = await credStore.loadCredentials()
    if (!creds) {
      throw new AppError('NOT_CONFIGURED', 'WebDAV is not configured')
    }
    return testWebdav(creds)
  })

  handle(IPC_CHANNELS.syncWebdavNow, {}, async () => {
    const creds = await credStore.loadCredentials()
    if (!creds) {
      throw new AppError('NOT_CONFIGURED', 'WebDAV is not configured')
    }
    try {
      const report = await syncWebdavNow(repo, creds)
      await credStore.recordSyncOutcome({ ok: true, syncedAt: report.finishedAt })
      emitEvent({ type: 'data-changed' })
      return report
    } catch (err) {
      const errResult = toErrorResult(err)
      await credStore.recordSyncOutcome({ ok: false, errorCode: errResult.code })
      throw err
    }
  })

  // -------------------------------------------------------------------------
  // Ephemeral LAN Wi-Fi Direct Sync
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.startLanSession, {}, () => lanServer.start())

  handle(IPC_CHANNELS.stopLanSession, { allowInReadOnly: true }, async () => {
    const stopped = await lanServer.stop()
    return { stopped }
  })

  handle(IPC_CHANNELS.getLanStatus, { allowInReadOnly: true }, () => lanServer.getStatus())

  // -------------------------------------------------------------------------
  // Software Updates
  // -------------------------------------------------------------------------

  handle(IPC_CHANNELS.checkForUpdates, { allowInReadOnly: true }, () => updates.checkForUpdates())
  handle(IPC_CHANNELS.downloadUpdate, { allowInReadOnly: true }, () => updates.downloadUpdate())
  handle(IPC_CHANNELS.applyUpdate, { allowInReadOnly: true }, () => updates.applyUpdate())
  handle(IPC_CHANNELS.openReleasePage, { allowInReadOnly: true }, () => updates.openReleasePage())

  return () => {
    unsubLan()
    ipcMain.removeListener(IPC_CHANNELS.reportActivity, activityListener)
    for (const channel of registeredChannels) {
      ipcMain.removeHandler(channel)
    }
  }
}
