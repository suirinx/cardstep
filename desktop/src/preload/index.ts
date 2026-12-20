// Sandboxed preload bridge exposing ONLY the narrow `window.cardstep` API.
import { contextBridge, ipcRenderer } from 'electron'
import { IPC_CHANNELS, type AppEvent, type CardStepApi } from '../shared/ipc'

const api: CardStepApi = {
  getBootstrap: () => ipcRenderer.invoke(IPC_CHANNELS.getBootstrap),
  getSnapshot: () => ipcRenderer.invoke(IPC_CHANNELS.getSnapshot),

  upsertCard: (input) => ipcRenderer.invoke(IPC_CHANNELS.upsertCard, input),
  setCardArchived: (id, archived) => ipcRenderer.invoke(IPC_CHANNELS.setCardArchived, { id, archived }),
  deleteCard: (id) => ipcRenderer.invoke(IPC_CHANNELS.deleteCard, { id }),
  reorderCards: (ids) => ipcRenderer.invoke(IPC_CHANNELS.reorderCards, { ids }),

  listTransactions: (filter) => ipcRenderer.invoke(IPC_CHANNELS.listTransactions, filter),
  recordTransaction: (input) => ipcRenderer.invoke(IPC_CHANNELS.recordTransaction, input),
  reverseTransaction: (id, note) => ipcRenderer.invoke(IPC_CHANNELS.reverseTransaction, { id, note }),
  updateTransactionMeta: (patch) => ipcRenderer.invoke(IPC_CHANNELS.updateTransactionMeta, patch),

  upsertStatement: (input) => ipcRenderer.invoke(IPC_CHANNELS.upsertStatement, input),
  deleteStatement: (id) => ipcRenderer.invoke(IPC_CHANNELS.deleteStatement, { id }),

  upsertInstallment: (input) => ipcRenderer.invoke(IPC_CHANNELS.upsertInstallment, input),
  markInstallmentTermPaid: (id) => ipcRenderer.invoke(IPC_CHANNELS.markInstallmentTermPaid, { id }),
  setInstallmentCancelled: (id, cancelled) =>
    ipcRenderer.invoke(IPC_CHANNELS.setInstallmentCancelled, { id, cancelled }),
  deleteInstallment: (id) => ipcRenderer.invoke(IPC_CHANNELS.deleteInstallment, { id }),

  dismissReminder: (dedupeKey) => ipcRenderer.invoke(IPC_CHANNELS.dismissReminder, { dedupeKey }),

  getSettings: () => ipcRenderer.invoke(IPC_CHANNELS.getSettings),
  updateSettings: (patch) => ipcRenderer.invoke(IPC_CHANNELS.updateSettings, patch),

  getLockState: () => ipcRenderer.invoke(IPC_CHANNELS.getLockState),
  setupPin: (pin) => ipcRenderer.invoke(IPC_CHANNELS.setupPin, { pin }),
  changePin: (currentPin, nextPin) =>
    ipcRenderer.invoke(IPC_CHANNELS.changePin, { currentPin, nextPin }),
  disablePin: (pin) => ipcRenderer.invoke(IPC_CHANNELS.disablePin, { pin }),
  unlock: (pin) => ipcRenderer.invoke(IPC_CHANNELS.unlock, { pin }),
  lockNow: () => ipcRenderer.invoke(IPC_CHANNELS.lockNow),

  exportBackup: (passphrase) => ipcRenderer.invoke(IPC_CHANNELS.exportBackup, { passphrase }),
  restoreBackup: (passphrase) => ipcRenderer.invoke(IPC_CHANNELS.restoreBackup, { passphrase }),

  getWebdavStatus: () => ipcRenderer.invoke(IPC_CHANNELS.getWebdavStatus),
  saveWebdavConfig: (input) => ipcRenderer.invoke(IPC_CHANNELS.saveWebdavConfig, input),
  clearWebdavConfig: () => ipcRenderer.invoke(IPC_CHANNELS.clearWebdavConfig),
  testWebdav: () => ipcRenderer.invoke(IPC_CHANNELS.testWebdav),
  syncWebdavNow: () => ipcRenderer.invoke(IPC_CHANNELS.syncWebdavNow),

  startLanSession: () => ipcRenderer.invoke(IPC_CHANNELS.startLanSession),
  stopLanSession: () => ipcRenderer.invoke(IPC_CHANNELS.stopLanSession),
  getLanStatus: () => ipcRenderer.invoke(IPC_CHANNELS.getLanStatus),

  checkForUpdates: () => ipcRenderer.invoke(IPC_CHANNELS.checkForUpdates),
  downloadUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.downloadUpdate),
  applyUpdate: () => ipcRenderer.invoke(IPC_CHANNELS.applyUpdate),
  openReleasePage: () => ipcRenderer.invoke(IPC_CHANNELS.openReleasePage),

  reportActivity: () => {
    ipcRenderer.send(IPC_CHANNELS.reportActivity)
  },
  onEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: AppEvent): void => {
      listener(payload)
    }
    ipcRenderer.on(IPC_CHANNELS.event, handler)
    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.event, handler)
    }
  }
}

contextBridge.exposeInMainWorld('cardstep', api)
