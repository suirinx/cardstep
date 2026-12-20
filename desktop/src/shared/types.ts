// Canonical CardStep v1 domain types shared by main, preload and renderer.
// Row shapes mirror `schema-v1.sql` (see docs/CARDSTEP_V1_CONTRACT.md) in camelCase.
// The sync envelope (`CardStepSyncEnvelopeV1`) uses the raw snake_case SQLite column names.

export const APP_ID = 'io.github.suirinx.cardstep'
export const APP_VERSION = '1.0.0'
export const SCHEMA_VERSION = 1
export const PRIVACY_CANARY = '8362517'
export const MIN_PASSPHRASE_LENGTH = 6

export const CURRENCIES = ['CNY', 'USD', 'HKD', 'EUR', 'GBP', 'JPY'] as const
export type CurrencyCode = (typeof CURRENCIES)[number]

export const REPAY_MODES = ['manual', 'auto_debit'] as const
export type RepayMode = (typeof REPAY_MODES)[number]

export const ANNUAL_FEE_MODES = ['none', 'swipe_count', 'spend_amount', 'fixed'] as const
export type AnnualFeeMode = (typeof ANNUAL_FEE_MODES)[number]

export const TX_TYPES = ['spend', 'refund', 'fee', 'interest', 'repayment', 'statement_adjustment'] as const
export type TxType = (typeof TX_TYPES)[number]
/** Debit transaction types increase the card balance; credit types decrease it. */
export const DEBIT_TX_TYPES: readonly TxType[] = ['spend', 'fee', 'interest', 'statement_adjustment']
export const CREDIT_TX_TYPES: readonly TxType[] = ['refund', 'repayment']

export const STATEMENT_STATUSES = ['open', 'partial', 'paid', 'overdue'] as const
export type StatementStatus = (typeof STATEMENT_STATUSES)[number]

export const INSTALLMENT_STATUSES = ['active', 'completed', 'cancelled'] as const
export type InstallmentStatus = (typeof INSTALLMENT_STATUSES)[number]

export const TX_CATEGORIES = [
  'general',
  'dining',
  'groceries',
  'shopping',
  'travel',
  'transport',
  'utilities',
  'entertainment',
  'health',
  'education',
  'digital',
  'other'
] as const
export type TxCategory = (typeof TX_CATEGORIES)[number]

export const ACCENT_COLORS = ['#D6B872', '#B89242', '#7FA7C9', '#8DB89A', '#C98F7F', '#A99BCB', '#9AA5AD'] as const

export interface CreditCard {
  id: string
  name: string
  issuer: string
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
  /** `YYYY-MM-DD` or '' (blank = Jan 1 of the current year). */
  annualFeeCycleStart: string
  annualFeeManualSwipes: number
  annualFeeWaived: boolean
  accentColor: string
  memo: string
  sortOrder: number
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

export interface CardTransaction {
  id: string
  cardId: string
  txType: TxType
  /** `YYYY-MM-DD` */
  txDate: string
  amountMinor: number
  currency: CurrencyCode
  category: string
  merchant: string
  note: string
  reversesTxId: string | null
  statementId: string | null
  createdAt: string
  updatedAt: string
}

export interface CardStatement {
  id: string
  cardId: string
  /** `YYYY-MM` */
  cycleMonth: string
  statementDate: string
  dueDate: string
  statementTotalMinor: number
  minPaymentMinor: number
  paidMinor: number
  status: StatementStatus
  note: string
  createdAt: string
  updatedAt: string
}

export interface InstallmentPlan {
  id: string
  cardId: string
  title: string
  totalPrincipalMinor: number
  totalTerms: number
  paidTerms: number
  monthlyPrincipalMinor: number
  monthlyFeeMinor: number
  /** `YYYY-MM` */
  startMonth: string
  status: InstallmentStatus
  note: string
  createdAt: string
  updatedAt: string
}

export interface ReminderDismissal {
  dedupeKey: string
  dismissedAt: string
}

// ---------------------------------------------------------------------------
// Computed views (produced by shared engines, shipped to the renderer)
// ---------------------------------------------------------------------------

export interface CycleInfo {
  /** Next statement (billing) date on or after today. */
  nextStatementDate: string
  daysUntilStatement: number
  /** Most recently issued statement date strictly before today. */
  lastStatementDate: string
  /** Due date of the most recently issued statement. */
  lastStatementDueDate: string
  /** Earliest due date on or after today among the last and next statements. */
  upcomingDueDate: string
  daysUntilDue: number
  /** Statement date that the upcomingDueDate belongs to. */
  upcomingDueStatementDate: string
}

export interface CardMetrics {
  txNetDebtMinor: number
  openStatementsRemainingMinor: number
  effectiveUsedMinor: number
  availableMinor: number
  /** Basis points (10000 = 100%). May exceed 10000 when over limit. */
  utilizationBps: number
  activeTxCount: number
}

export interface AnnualFeeProgress {
  mode: AnnualFeeMode
  waived: boolean
  cycleStart: string
  /** Exclusive end date `YYYY-MM-DD`. */
  cycleEnd: string
  daysLeft: number
  /** Swipe count (swipe_count) or minor amount (spend_amount); 0 otherwise. */
  current: number
  target: number
  remaining: number
  progressBps: number
  met: boolean
  feeMinor: number
}

export interface GracePick {
  cardId: string
  graceDays: number
  statementDate: string
  dueDate: string
  availableMinor: number
  currency: CurrencyCode
  rank: number
}

export type DueAlertKind = 'overdue' | 'due_soon' | 'statement_today'

export interface DueAlert {
  dedupeKey: string
  kind: DueAlertKind
  cardId: string
  dueDate: string
  daysUntilDue: number
  /** Outstanding minor amount (0 when unknown). Renderer must mask in privacy mode. */
  amountMinor: number
  currency: CurrencyCode
}

export interface InstallmentProgress {
  remainingTerms: number
  remainingPrincipalMinor: number
  paidPrincipalMinor: number
  progressBps: number
  /** `YYYY-MM` of the next unpaid term, null when finished. */
  nextTermMonth: string | null
  /** Principal + fee due for the next term (0 when finished/cancelled). */
  nextTermAmountMinor: number
}

export interface CurrencyTotals {
  currency: CurrencyCode
  cardCount: number
  totalLimitMinor: number
  totalUsedMinor: number
  totalAvailableMinor: number
  utilizationBps: number
  installmentRemainingMinor: number
  installmentMonthlyMinor: number
}

export interface MonthlyBucket {
  month: string
  currency: CurrencyCode
  spendMinor: number
  refundMinor: number
  netSpendMinor: number
  feeInterestMinor: number
  repaymentMinor: number
  txCount: number
}

export interface CategoryBucket {
  category: string
  currency: CurrencyCode
  netSpendMinor: number
  txCount: number
}

export interface CardView extends CreditCard {
  metrics: CardMetrics
  cycle: CycleInfo
  annualFee: AnnualFeeProgress
}

export interface InstallmentView extends InstallmentPlan {
  progress: InstallmentProgress
}

export interface StatementView extends CardStatement {
  /** Status derived for `today` (open/partial/paid/overdue). */
  displayStatus: StatementStatus
  remainingMinor: number
}

export interface DashboardSnapshot {
  today: string
  cards: CardView[]
  statements: StatementView[]
  installments: InstallmentView[]
  /** Total persisted transaction rows (matches sync envelope transaction count). */
  totalTransactionCount: number
  totals: CurrencyTotals[]
  gracePicks: GracePick[]
  dueAlerts: DueAlert[]
  monthly: MonthlyBucket[]
  categories: CategoryBucket[]
}

// ---------------------------------------------------------------------------
// Settings, security, storage, sync and updates
// ---------------------------------------------------------------------------

export type ThemePreference = 'dark' | 'light' | 'system'
export type AppLocale = 'zh-CN' | 'en'

export interface AppSettings {
  theme: ThemePreference
  locale: AppLocale
  privacyMode: boolean
  remindersEnabled: boolean
  /** Auto-lock after N idle minutes when a PIN is set (0 = never). */
  idleLockMinutes: number
  /** Default currency for new cards. */
  defaultCurrency: CurrencyCode
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  locale: 'zh-CN',
  privacyMode: false,
  remindersEnabled: true,
  idleLockMinutes: 5,
  defaultCurrency: 'CNY'
}

export interface LockState {
  pinEnabled: boolean
  locked: boolean
  failedAttempts: number
  /** Epoch ms until which unlock attempts are rejected (0 = none). */
  lockoutUntil: number
}

export type StorageMode = 'ok' | 'read_only'
export type StorageIssue =
  | 'none'
  | 'truncated_zero_bytes'
  | 'corrupted_readonly'
  | 'schema_too_new'
  | 'file_locked'
  | 'permission_denied'
  | 'disk_full'
  | 'open_failed'

export interface StorageState {
  mode: StorageMode
  issue: StorageIssue
  /** Basename of the quarantined copy, if any (never a full path). */
  quarantineName: string | null
}

export interface BootstrapInfo {
  version: string
  platform: string
  isPackaged: boolean
  settings: AppSettings
  lock: LockState
  storage: StorageState
}

export type CloudDriveProvider = 'google_drive' | 'onedrive' | 'icloud_drive' | 'custom'

export interface DetectedCloudFolder {
  provider: Exclude<CloudDriveProvider, 'custom'>
  label: string
  rootPath: string
  syncDirPath: string
  syncFilePath: string
  remoteExists: boolean
}

export interface CloudFolderStatus {
  configured: boolean
  provider: CloudDriveProvider | null
  rootPath: string
  syncFilePath: string
  hasPassphrase: boolean
  remoteExists: boolean
  lastSyncAt: string | null
  lastResult: 'never' | 'ok' | 'error'
  lastErrorCode: string | null
  /** True when OS-level credential encryption is available. */
  secureStorageAvailable: boolean
}

export interface WebdavStatus {
  configured: boolean
  url: string
  username: string
  hasPassword: boolean
  hasPassphrase: boolean
  lastSyncAt: string | null
  lastResult: 'never' | 'ok' | 'error'
  lastErrorCode: string | null
  /** True when OS-level credential encryption is available. */
  secureStorageAvailable: boolean
}

export type SyncOverwriteDirection = 'push_overwrite' | 'pull_overwrite'
export type SyncTransportKind = 'cloud_folder' | 'webdav' | 'lan'
export type LanSyncMode = 'send_overwrite' | 'receive_overwrite'

export interface SyncEntityCounts {
  cards: number
  statements: number
  transactions: number
  installments: number
}

export interface SyncOverwritePreview {
  direction: SyncOverwriteDirection
  transport: SyncTransportKind
  targetLabel: string
  localCounts: SyncEntityCounts
  remoteExists: boolean
  remoteExportedAt: string | null
  remoteCounts: SyncEntityCounts | null
  previewToken: string
  requiresConfirmation: true
}

export interface SyncReport {
  pulled: boolean
  pushed: boolean
  direction?: SyncOverwriteDirection
  cards: number
  transactions: number
  statements: number
  installments: number
  backupFileName?: string | null
  finishedAt: string
}

export interface LanSessionInfo {
  host: string
  port: number
  code: string
  mode: LanSyncMode
  qrText: string
  /** Row-major QR modules (true = dark). */
  qrModules: boolean[][]
  expiresAt: number
}

export type LanSessionStatus =
  | { state: 'idle' }
  | { state: 'waiting'; session: LanSessionInfo }
  | { state: 'completed'; report: SyncReport }
  | { state: 'expired' }
  | { state: 'failed'; errorCode: string }

export interface UpdateCheckResult {
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
  releaseUrl: string | null
  publishedAt: string | null
  notes: string
  /** Asset suited for this install (Setup for installed builds, portable for portable). */
  assetName: string | null
  assetSize: number | null
  installKind: 'installer' | 'portable' | 'unpackaged'
}

export interface UpdateDownloadResult {
  fileName: string
  verified: boolean
  sha256: string
}

// ---------------------------------------------------------------------------
// CSSYNC01 envelope (raw snake_case rows, identical to schema-v1 columns)
// ---------------------------------------------------------------------------

export interface CreditCardRow {
  id: string
  name: string
  issuer: string
  last4: string
  currency: string
  credit_limit_minor: number
  billing_day: number
  due_day: number
  repay_mode: string
  remind_days_json: string
  reminder_enabled: number
  annual_fee_mode: string
  annual_fee_minor: number
  annual_fee_target_count: number
  annual_fee_target_minor: number
  annual_fee_cycle_start: string
  annual_fee_manual_swipes: number
  annual_fee_waived: number
  accent_color: string
  memo: string
  sort_order: number
  archived_at: string | null
  created_at: string
  updated_at: string
}

export interface CardTransactionRow {
  id: string
  card_id: string
  tx_type: string
  tx_date: string
  amount_minor: number
  currency: string
  category: string
  merchant: string
  note: string
  reverses_tx_id: string | null
  statement_id: string | null
  created_at: string
  updated_at: string
}

export interface CardStatementRow {
  id: string
  card_id: string
  cycle_month: string
  statement_date: string
  due_date: string
  statement_total_minor: number
  min_payment_minor: number
  paid_minor: number
  status: string
  note: string
  created_at: string
  updated_at: string
}

export interface InstallmentPlanRow {
  id: string
  card_id: string
  title: string
  total_principal_minor: number
  total_terms: number
  paid_terms: number
  monthly_principal_minor: number
  monthly_fee_minor: number
  start_month: string
  status: string
  note: string
  created_at: string
  updated_at: string
}

export interface ReminderDismissalRow {
  dedupe_key: string
  dismissed_at: string
}

export interface CardStepSyncEnvelopeV1 {
  schemaVersion: 1
  appId: typeof APP_ID
  deviceId: string
  exportedAt: string
  cards: CreditCardRow[]
  statements: CardStatementRow[]
  transactions: CardTransactionRow[]
  installments: InstallmentPlanRow[]
  dismissals: ReminderDismissalRow[]
}
