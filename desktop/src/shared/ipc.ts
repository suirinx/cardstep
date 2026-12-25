// Narrow preload API contract (`window.cardstep`). Every call returns a `Result<T>`.
import type {
  AppSettings,
  BootstrapInfo,
  CardStatement,
  CardTransaction,
  CloudDriveProvider,
  CloudFolderStatus,
  CreditCard,
  CurrencyCode,
  DashboardSnapshot,
  DetectedCloudFolder,
  InstallmentPlan,
  LanSessionInfo,
  LanSessionStatus,
  LanSyncMode,
  LockState,
  RepayMode,
  AnnualFeeMode,
  StorageState,
  SyncOverwriteDirection,
  SyncOverwritePreview,
  SyncReport,
  TxType,
  UpdateCheckResult,
  UpdateDownloadResult,
  WebdavStatus
} from './types'

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'NOT_FOUND'
  | 'OVERPAYMENT_ERROR'
  | 'ALREADY_REVERSED'
  | 'LOCKED'
  | 'READ_ONLY'
  | 'PIN_INVALID'
  | 'PIN_LOCKOUT'
  | 'BAD_PASSPHRASE'
  | 'INVALID_FILE'
  | 'CANCELLED'
  | 'HTTPS_REQUIRED'
  | 'NETWORK_ERROR'
  | 'AUTH_FAILED'
  | 'REMOTE_BUSY'
  | 'REMOTE_CONFLICT'
  | 'NOT_CONFIGURED'
  | 'OVERWRITE_CONFIRMATION_REQUIRED'
  | 'SECURE_STORAGE_UNAVAILABLE'
  | 'CHECKSUM_MISMATCH'
  | 'NO_UPDATE'
  | 'INTERNAL_ERROR'

export type Result<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; message: string }

export interface CardInput {
  /** Omit to create. */
  id?: string
  name: string
  issuer: string
  /** Exactly 4 digits or ''. */
  last4: string
  currency: CurrencyCode
  creditLimitMinor: number
  billingDay: number
  dueDay: number
  repayMode: RepayMode
  remindDays: number[]
  reminderEnabled: boolean
  annualFeeMode: AnnualFeeMode
  annualFeeMinor: number
  annualFeeTargetCount: number
  annualFeeTargetMinor: number
  annualFeeCycleStart: string
  annualFeeManualSwipes: number
  annualFeeWaived: boolean
  accentColor: string
  memo: string
}

export interface TxInput {
  cardId: string
  txType: TxType
  txDate: string
  amountMinor: number
  category: string
  merchant: string
  note: string
  /** Only for txType 'repayment': allocate to a statement (overpayment guarded). */
  statementId?: string | null
}

export interface TxMetaPatch {
  id: string
  note?: string
  category?: string
  merchant?: string
}

export interface TxFilter {
  cardId?: string | null
  /** `YYYY-MM` */
  month?: string | null
  txType?: TxType | null
  search?: string | null
  includeReversed?: boolean
  limit?: number
}

export interface StatementInput {
  id?: string
  cardId: string
  cycleMonth: string
  statementDate: string
  dueDate: string
  statementTotalMinor: number
  minPaymentMinor: number
  note: string
}

export interface InstallmentInput {
  id?: string
  cardId: string
  title: string
  totalPrincipalMinor: number
  totalTerms: number
  paidTerms: number
  monthlyFeeMinor: number
  startMonth: string
  note: string
}

export interface CloudFolderConfigInput {
  provider: CloudDriveProvider
  rootPath: string
  /** Undefined = keep the stored passphrase. */
  passphrase?: string
}

export interface SyncOverwriteExecuteInput {
  direction: SyncOverwriteDirection
  previewToken: string
  confirmedOverwrite: boolean
}

export interface StartLanSessionInput {
  mode: LanSyncMode
  confirmedOverwrite: boolean
}

export interface WebdavConfigInput {
  url: string
  username: string
  /** Undefined = keep the stored value. */
  password?: string
  passphrase?: string
}

export type AppEvent =
  | { type: 'locked' }
  | { type: 'unlocked' }
  | { type: 'data-changed' }
  | { type: 'settings-changed'; settings: AppSettings }
  | { type: 'storage-changed'; storage: StorageState }
  | { type: 'lan-status'; status: LanSessionStatus }
  | { type: 'open-settings' }
  | { type: 'navigate'; view: 'overview' | 'cards' | 'ledger' | 'installments' | 'settings' }

export interface CardStepApi {
  getBootstrap(): Promise<Result<BootstrapInfo>>
  getSnapshot(): Promise<Result<DashboardSnapshot>>

  upsertCard(input: CardInput): Promise<Result<CreditCard>>
  setCardArchived(id: string, archived: boolean): Promise<Result<CreditCard>>
  deleteCard(id: string): Promise<Result<{ id: string }>>
  reorderCards(ids: string[]): Promise<Result<{ count: number }>>

  listTransactions(filter: TxFilter): Promise<Result<CardTransaction[]>>
  recordTransaction(input: TxInput): Promise<Result<CardTransaction>>
  reverseTransaction(id: string, note: string): Promise<Result<CardTransaction>>
  updateTransactionMeta(patch: TxMetaPatch): Promise<Result<CardTransaction>>

  upsertStatement(input: StatementInput): Promise<Result<CardStatement>>
  deleteStatement(id: string): Promise<Result<{ id: string }>>

  upsertInstallment(input: InstallmentInput): Promise<Result<InstallmentPlan>>
  markInstallmentTermPaid(id: string): Promise<Result<InstallmentPlan>>
  setInstallmentCancelled(id: string, cancelled: boolean): Promise<Result<InstallmentPlan>>
  deleteInstallment(id: string): Promise<Result<{ id: string }>>

  dismissReminder(dedupeKey: string): Promise<Result<{ dedupeKey: string }>>

  getSettings(): Promise<Result<AppSettings>>
  updateSettings(patch: Partial<AppSettings>): Promise<Result<AppSettings>>

  getLockState(): Promise<Result<LockState>>
  setupPin(pin: string): Promise<Result<LockState>>
  changePin(currentPin: string, nextPin: string): Promise<Result<LockState>>
  disablePin(pin: string): Promise<Result<LockState>>
  unlock(pin: string): Promise<Result<LockState>>
  lockNow(): Promise<Result<LockState>>

  /** Opens a native save dialog; returns CANCELLED when dismissed. */
  exportBackup(passphrase: string): Promise<Result<{ fileName: string; bytes: number }>>
  /** Opens a native open dialog; verifies before swapping the live database. */
  restoreBackup(passphrase: string): Promise<Result<{ fileName: string }>>

  detectCloudSyncFolders(): Promise<Result<DetectedCloudFolder[]>>
  getCloudFolderStatus(): Promise<Result<CloudFolderStatus>>
  pickCloudSyncFolder(): Promise<Result<{ rootPath: string }>>
  saveCloudFolderConfig(input: CloudFolderConfigInput): Promise<Result<CloudFolderStatus>>
  clearCloudFolderConfig(): Promise<Result<CloudFolderStatus>>
  previewCloudFolderOverwrite(direction: SyncOverwriteDirection): Promise<Result<SyncOverwritePreview>>
  executeCloudFolderOverwrite(input: SyncOverwriteExecuteInput): Promise<Result<SyncReport>>

  getWebdavStatus(): Promise<Result<WebdavStatus>>
  saveWebdavConfig(input: WebdavConfigInput): Promise<Result<WebdavStatus>>
  clearWebdavConfig(): Promise<Result<WebdavStatus>>
  testWebdav(): Promise<Result<{ reachable: boolean; remoteExists: boolean }>>
  previewWebdavOverwrite(direction: SyncOverwriteDirection): Promise<Result<SyncOverwritePreview>>
  executeWebdavOverwrite(input: SyncOverwriteExecuteInput): Promise<Result<SyncReport>>

  startLanSession(input: StartLanSessionInput): Promise<Result<LanSessionInfo>>
  stopLanSession(): Promise<Result<{ stopped: boolean }>>
  getLanStatus(): Promise<Result<LanSessionStatus>>

  checkForUpdates(): Promise<Result<UpdateCheckResult>>
  downloadUpdate(): Promise<Result<UpdateDownloadResult>>
  /** Installer: launches the verified Setup. Portable: reveals the verified file in its folder. */
  applyUpdate(): Promise<Result<{ launched: boolean }>>
  openReleasePage(): Promise<Result<{ opened: boolean }>>

  /** Renderer activity heartbeat for idle auto-lock (throttled by caller). */
  reportActivity(): void
  onEvent(listener: (event: AppEvent) => void): () => void
}

declare global {
  interface Window {
    cardstep: CardStepApi
  }
}

export const IPC_CHANNELS = {
  getBootstrap: 'cardstep:getBootstrap',
  getSnapshot: 'cardstep:getSnapshot',
  upsertCard: 'cardstep:upsertCard',
  setCardArchived: 'cardstep:setCardArchived',
  deleteCard: 'cardstep:deleteCard',
  reorderCards: 'cardstep:reorderCards',
  listTransactions: 'cardstep:listTransactions',
  recordTransaction: 'cardstep:recordTransaction',
  reverseTransaction: 'cardstep:reverseTransaction',
  updateTransactionMeta: 'cardstep:updateTransactionMeta',
  upsertStatement: 'cardstep:upsertStatement',
  deleteStatement: 'cardstep:deleteStatement',
  upsertInstallment: 'cardstep:upsertInstallment',
  markInstallmentTermPaid: 'cardstep:markInstallmentTermPaid',
  setInstallmentCancelled: 'cardstep:setInstallmentCancelled',
  deleteInstallment: 'cardstep:deleteInstallment',
  dismissReminder: 'cardstep:dismissReminder',
  getSettings: 'cardstep:getSettings',
  updateSettings: 'cardstep:updateSettings',
  getLockState: 'cardstep:getLockState',
  setupPin: 'cardstep:setupPin',
  changePin: 'cardstep:changePin',
  disablePin: 'cardstep:disablePin',
  unlock: 'cardstep:unlock',
  lockNow: 'cardstep:lockNow',
  exportBackup: 'cardstep:exportBackup',
  restoreBackup: 'cardstep:restoreBackup',
  detectCloudSyncFolders: 'cardstep:detectCloudSyncFolders',
  getCloudFolderStatus: 'cardstep:getCloudFolderStatus',
  pickCloudSyncFolder: 'cardstep:pickCloudSyncFolder',
  saveCloudFolderConfig: 'cardstep:saveCloudFolderConfig',
  clearCloudFolderConfig: 'cardstep:clearCloudFolderConfig',
  previewCloudFolderOverwrite: 'sync:previewCloudFolderOverwrite',
  executeCloudFolderOverwrite: 'sync:executeCloudFolderOverwrite',
  getWebdavStatus: 'cardstep:getWebdavStatus',
  saveWebdavConfig: 'cardstep:saveWebdavConfig',
  clearWebdavConfig: 'cardstep:clearWebdavConfig',
  testWebdav: 'cardstep:testWebdav',
  previewWebdavOverwrite: 'sync:previewWebdavOverwrite',
  executeWebdavOverwrite: 'sync:executeWebdavOverwrite',
  startLanSession: 'cardstep:startLanSession',
  stopLanSession: 'cardstep:stopLanSession',
  getLanStatus: 'cardstep:getLanStatus',
  checkForUpdates: 'cardstep:checkForUpdates',
  downloadUpdate: 'cardstep:downloadUpdate',
  applyUpdate: 'cardstep:applyUpdate',
  openReleasePage: 'cardstep:openReleasePage',
  reportActivity: 'cardstep:reportActivity',
  event: 'cardstep:event'
} as const

export type IpcChannelKey = keyof typeof IPC_CHANNELS
