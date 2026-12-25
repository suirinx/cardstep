// Deterministic, associative, commutative, idempotent CardStepSyncEnvelopeV1 merge & validation.
// Matches docs/CARDSTEP_V1_CONTRACT.md §5 and cross-platform wire agreement (#328/#329/#331).
import { TABLE_COLUMNS } from '../schema'
import { isValidIsoDate, isValidYm } from './dates'
import {
  ANNUAL_FEE_MODES,
  APP_ID,
  INSTALLMENT_STATUSES,
  REPAY_MODES,
  SCHEMA_VERSION,
  STATEMENT_STATUSES,
  TX_TYPES,
  type CardStatementRow,
  type CardStepSyncEnvelopeV1,
  type CardTransactionRow,
  type CreditCardRow,
  type InstallmentPlanRow,
  type ReminderDismissalRow
} from '../types'

export const TOMBSTONE_CARD_PREFIX = 'tombstone:card:'
export const TOMBSTONE_STATEMENT_PREFIX = 'tombstone:statement:'
export const TOMBSTONE_INSTALLMENT_PREFIX = 'tombstone:installment:'

export type TombstoneKind = 'card' | 'statement' | 'installment'

export function makeTombstoneKey(kind: TombstoneKind, id: string): string {
  return `tombstone:${kind}:${id}`
}

const REPAY_SET = new Set<string>(REPAY_MODES)
const ANNUAL_FEE_SET = new Set<string>(ANNUAL_FEE_MODES)
const TX_TYPE_SET = new Set<string>(TX_TYPES)
const STMT_STATUS_SET = new Set<string>(STATEMENT_STATUSES)
const INST_STATUS_SET = new Set<string>(INSTALLMENT_STATUSES)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function reqString(obj: Record<string, unknown>, key: string, ctx: string): string {
  const v = obj[key]
  if (typeof v !== 'string') throw new Error(`${ctx}.${key} must be a string`)
  return v
}

function optString(obj: Record<string, unknown>, key: string, fallback: string, ctx: string): string {
  const v = obj[key]
  if (v === undefined) return fallback
  if (typeof v !== 'string') throw new Error(`${ctx}.${key} must be a string`)
  return v
}

function nullableString(obj: Record<string, unknown>, key: string, ctx: string): string | null {
  const v = obj[key]
  if (v === null || v === undefined) return null
  if (typeof v !== 'string') throw new Error(`${ctx}.${key} must be string or null`)
  return v
}

function reqInt(obj: Record<string, unknown>, key: string, ctx: string): number {
  const v = obj[key]
  if (typeof v !== 'number' || !Number.isInteger(v) || !Number.isSafeInteger(v)) {
    throw new Error(`${ctx}.${key} must be a safe integer`)
  }
  return v
}

function optInt(obj: Record<string, unknown>, key: string, fallback: number, ctx: string): number {
  const v = obj[key]
  if (v === undefined) return fallback
  return reqInt(obj, key, ctx)
}

function optBit(obj: Record<string, unknown>, key: string, fallback: number, ctx: string): number {
  const v = obj[key]
  if (v === undefined) return fallback
  if (v === 0 || v === 1) return v
  throw new Error(`${ctx}.${key} must be 0 or 1`)
}

function reqIsoDate(obj: Record<string, unknown>, key: string, ctx: string): string {
  const v = reqString(obj, key, ctx)
  if (!isValidIsoDate(v)) throw new Error(`${ctx}.${key} must be a valid ISO date (YYYY-MM-DD)`)
  return v
}

function reqIsoYm(obj: Record<string, unknown>, key: string, ctx: string): string {
  const v = reqString(obj, key, ctx)
  if (!isValidYm(v)) throw new Error(`${ctx}.${key} must be a valid year-month (YYYY-MM)`)
  return v
}

function optIsoDateOrEmpty(obj: Record<string, unknown>, key: string, ctx: string): string {
  const v = optString(obj, key, '', ctx)
  if (v !== '' && !isValidIsoDate(v)) {
    throw new Error(`${ctx}.${key} must be empty or a valid ISO date (YYYY-MM-DD)`)
  }
  return v
}

function validateCardRow(raw: unknown, idx: number): CreditCardRow {
  const ctx = `cards[${idx}]`
  if (!isRecord(raw)) throw new Error(`${ctx} must be an object`)
  const billingDay = reqInt(raw, 'billing_day', ctx)
  const dueDay = reqInt(raw, 'due_day', ctx)
  if (billingDay < 1 || billingDay > 31) throw new Error(`${ctx}.billing_day out of range`)
  if (dueDay < 1 || dueDay > 31) throw new Error(`${ctx}.due_day out of range`)

  const repayMode = optString(raw, 'repay_mode', 'manual', ctx)
  if (!REPAY_SET.has(repayMode)) throw new Error(`${ctx}.repay_mode invalid`)
  const feeMode = optString(raw, 'annual_fee_mode', 'none', ctx)
  if (!ANNUAL_FEE_SET.has(feeMode)) throw new Error(`${ctx}.annual_fee_mode invalid`)

  const id = reqString(raw, 'id', ctx)
  if (!id) throw new Error(`${ctx}.id cannot be empty`)

  return {
    id,
    name: reqString(raw, 'name', ctx),
    issuer: optString(raw, 'issuer', '', ctx),
    last4: optString(raw, 'last4', '', ctx),
    currency: optString(raw, 'currency', 'CNY', ctx),
    credit_limit_minor: optInt(raw, 'credit_limit_minor', 0, ctx),
    billing_day: billingDay,
    due_day: dueDay,
    repay_mode: repayMode,
    remind_days_json: optString(raw, 'remind_days_json', '[3,1,0]', ctx),
    reminder_enabled: optBit(raw, 'reminder_enabled', 1, ctx),
    annual_fee_mode: feeMode,
    annual_fee_minor: optInt(raw, 'annual_fee_minor', 0, ctx),
    annual_fee_target_count: optInt(raw, 'annual_fee_target_count', 0, ctx),
    annual_fee_target_minor: optInt(raw, 'annual_fee_target_minor', 0, ctx),
    annual_fee_cycle_start: optIsoDateOrEmpty(raw, 'annual_fee_cycle_start', ctx),
    annual_fee_manual_swipes: optInt(raw, 'annual_fee_manual_swipes', 0, ctx),
    annual_fee_waived: optBit(raw, 'annual_fee_waived', 0, ctx),
    accent_color: optString(raw, 'accent_color', '#D6B872', ctx),
    memo: optString(raw, 'memo', '', ctx),
    sort_order: optInt(raw, 'sort_order', 0, ctx),
    archived_at: nullableString(raw, 'archived_at', ctx),
    created_at: reqString(raw, 'created_at', ctx),
    updated_at: reqString(raw, 'updated_at', ctx)
  }
}

function validateStatementRow(raw: unknown, idx: number): CardStatementRow {
  const ctx = `statements[${idx}]`
  if (!isRecord(raw)) throw new Error(`${ctx} must be an object`)
  const id = reqString(raw, 'id', ctx)
  const cardId = reqString(raw, 'card_id', ctx)
  if (!id || !cardId) throw new Error(`${ctx} requires id and card_id`)

  const total = reqInt(raw, 'statement_total_minor', ctx)
  const minPay = optInt(raw, 'min_payment_minor', 0, ctx)
  const paid = optInt(raw, 'paid_minor', 0, ctx)
  if (total < 0 || minPay < 0 || paid < 0) throw new Error(`${ctx} amounts must be >= 0`)

  const status = optString(raw, 'status', 'open', ctx)
  if (!STMT_STATUS_SET.has(status)) throw new Error(`${ctx}.status invalid`)

  return {
    id,
    card_id: cardId,
    cycle_month: reqIsoYm(raw, 'cycle_month', ctx),
    statement_date: reqIsoDate(raw, 'statement_date', ctx),
    due_date: reqIsoDate(raw, 'due_date', ctx),
    statement_total_minor: total,
    min_payment_minor: minPay,
    paid_minor: paid,
    status,
    note: optString(raw, 'note', '', ctx),
    created_at: reqString(raw, 'created_at', ctx),
    updated_at: reqString(raw, 'updated_at', ctx)
  }
}

function validateTransactionRow(raw: unknown, idx: number): CardTransactionRow {
  const ctx = `transactions[${idx}]`
  if (!isRecord(raw)) throw new Error(`${ctx} must be an object`)
  const id = reqString(raw, 'id', ctx)
  const cardId = reqString(raw, 'card_id', ctx)
  if (!id || !cardId) throw new Error(`${ctx} requires id and card_id`)

  const txType = reqString(raw, 'tx_type', ctx)
  if (!TX_TYPE_SET.has(txType)) throw new Error(`${ctx}.tx_type invalid`)
  const amount = reqInt(raw, 'amount_minor', ctx)
  if (amount <= 0) throw new Error(`${ctx}.amount_minor must be > 0`)

  return {
    id,
    card_id: cardId,
    tx_type: txType,
    tx_date: reqIsoDate(raw, 'tx_date', ctx),
    amount_minor: amount,
    currency: optString(raw, 'currency', 'CNY', ctx),
    category: optString(raw, 'category', 'general', ctx),
    merchant: optString(raw, 'merchant', '', ctx),
    note: optString(raw, 'note', '', ctx),
    reverses_tx_id: nullableString(raw, 'reverses_tx_id', ctx),
    statement_id: nullableString(raw, 'statement_id', ctx),
    created_at: reqString(raw, 'created_at', ctx),
    updated_at: reqString(raw, 'updated_at', ctx)
  }
}

function validateInstallmentRow(raw: unknown, idx: number): InstallmentPlanRow {
  const ctx = `installments[${idx}]`
  if (!isRecord(raw)) throw new Error(`${ctx} must be an object`)
  const id = reqString(raw, 'id', ctx)
  const cardId = reqString(raw, 'card_id', ctx)
  if (!id || !cardId) throw new Error(`${ctx} requires id and card_id`)

  const principal = reqInt(raw, 'total_principal_minor', ctx)
  const totalTerms = reqInt(raw, 'total_terms', ctx)
  const paidTerms = optInt(raw, 'paid_terms', 0, ctx)
  const monthlyPrincipal = reqInt(raw, 'monthly_principal_minor', ctx)
  const monthlyFee = optInt(raw, 'monthly_fee_minor', 0, ctx)
  if (principal <= 0) throw new Error(`${ctx}.total_principal_minor must be > 0`)
  if (totalTerms < 1 || totalTerms > 120) throw new Error(`${ctx}.total_terms out of range`)
  if (paidTerms < 0) throw new Error(`${ctx}.paid_terms must be >= 0`)
  if (monthlyPrincipal <= 0) throw new Error(`${ctx}.monthly_principal_minor must be > 0`)
  if (monthlyFee < 0) throw new Error(`${ctx}.monthly_fee_minor must be >= 0`)

  const status = optString(raw, 'status', 'active', ctx)
  if (!INST_STATUS_SET.has(status)) throw new Error(`${ctx}.status invalid`)

  return {
    id,
    card_id: cardId,
    title: reqString(raw, 'title', ctx),
    total_principal_minor: principal,
    total_terms: totalTerms,
    paid_terms: paidTerms,
    monthly_principal_minor: monthlyPrincipal,
    monthly_fee_minor: monthlyFee,
    start_month: reqIsoYm(raw, 'start_month', ctx),
    status,
    note: optString(raw, 'note', '', ctx),
    created_at: reqString(raw, 'created_at', ctx),
    updated_at: reqString(raw, 'updated_at', ctx)
  }
}

function validateDismissalRow(raw: unknown, idx: number): ReminderDismissalRow {
  const ctx = `dismissals[${idx}]`
  if (!isRecord(raw)) throw new Error(`${ctx} must be an object`)
  const key = reqString(raw, 'dedupe_key', ctx)
  if (!key) throw new Error(`${ctx}.dedupe_key cannot be empty`)
  return {
    dedupe_key: key,
    dismissed_at: reqString(raw, 'dismissed_at', ctx)
  }
}

/**
 * Validates and normalizes an untrusted JSON value into a `CardStepSyncEnvelopeV1`.
 * Unknown fields on rows or top-level are ignored for forward compatibility.
 * Throws Error if schemaVersion !== 1, appId mismatches, or any required field is invalid.
 */
export function validateEnvelope(raw: unknown): CardStepSyncEnvelopeV1 {
  if (!isRecord(raw)) throw new Error('Sync envelope must be a JSON object')
  if (raw.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`Unsupported sync envelope schemaVersion: ${String(raw.schemaVersion)}`)
  }
  if (raw.appId !== APP_ID) {
    throw new Error(`Sync envelope appId mismatch: ${String(raw.appId)}`)
  }
  const deviceId = reqString(raw, 'deviceId', 'envelope')
  const exportedAt = reqString(raw, 'exportedAt', 'envelope')
  if (!deviceId || !exportedAt) {
    throw new Error('Sync envelope requires non-empty deviceId and exportedAt')
  }

  for (const key of ['cards', 'statements', 'transactions', 'installments', 'dismissals'] as const) {
    if (!Array.isArray(raw[key])) {
      throw new Error(`Sync envelope.${key} must be an array`)
    }
  }

  return {
    schemaVersion: 1,
    appId: APP_ID,
    deviceId,
    exportedAt,
    cards: (raw.cards as unknown[]).map(validateCardRow),
    statements: (raw.statements as unknown[]).map(validateStatementRow),
    transactions: (raw.transactions as unknown[]).map(validateTransactionRow),
    installments: (raw.installments as unknown[]).map(validateInstallmentRow),
    dismissals: (raw.dismissals as unknown[]).map(validateDismissalRow)
  }
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function cmpVal(a: unknown, b: unknown): number {
  const aNull = a === null || a === undefined
  const bNull = b === null || b === undefined
  if (aNull && bNull) return 0
  if (aNull) return -1
  if (bNull) return 1
  if (typeof a === 'number' && typeof b === 'number') {
    return a < b ? -1 : a > b ? 1 : 0
  }
  return cmpStr(String(a), String(b))
}

type KeyedTable = 'credit_cards' | 'card_statements' | 'card_transactions' | 'installment_plans'

/**
 * Total-order comparator used for LWW merge:
 * 1. Greatest `updated_at` wins (UTF-16 string compare on canonical `.SSSZ` timestamps).
 * 2. On tie, compare columns in `TABLE_COLUMNS[table]` order (null < non-null, numeric, UTF-16).
 */
export function compareRowsForMerge<T extends { updated_at: string }>(
  table: KeyedTable,
  a: T,
  b: T
): number {
  const timeDiff = cmpStr(a.updated_at, b.updated_at)
  if (timeDiff !== 0) return timeDiff
  const recA = a as unknown as Record<string, unknown>
  const recB = b as unknown as Record<string, unknown>
  for (const col of TABLE_COLUMNS[table]) {
    const d = cmpVal(recA[col], recB[col])
    if (d !== 0) return d
  }
  return 0
}

function mergeById<T extends { id: string; updated_at: string }>(
  table: KeyedTable,
  left: readonly T[],
  right: readonly T[]
): Map<string, T> {
  const map = new Map<string, T>()
  const insert = (row: T): void => {
    const existing = map.get(row.id)
    if (!existing || compareRowsForMerge(table, row, existing) > 0) {
      map.set(row.id, { ...row })
    }
  }
  for (const r of left) insert(r)
  for (const r of right) insert(r)
  return map
}

export interface MergeMeta {
  deviceId: string
  exportedAt: string
}

/**
 * Deterministically merges two `CardStepSyncEnvelopeV1` snapshots.
 * Associative, commutative, and idempotent across Desktop and Android.
 */
export function mergeEnvelopes(
  a: CardStepSyncEnvelopeV1,
  b: CardStepSyncEnvelopeV1,
  meta: MergeMeta
): CardStepSyncEnvelopeV1 {
  const validA = validateEnvelope(a)
  const validB = validateEnvelope(b)
  // 1. Dismissals: union by dedupe_key, keeping the smaller dismissed_at
  const dismissalMap = new Map<string, ReminderDismissalRow>()
  const putDismissal = (row: ReminderDismissalRow): void => {
    const existing = dismissalMap.get(row.dedupe_key)
    if (!existing || cmpStr(row.dismissed_at, existing.dismissed_at) < 0) {
      dismissalMap.set(row.dedupe_key, { ...row })
    }
  }
  for (const d of validA.dismissals) putDismissal(d)
  for (const d of validB.dismissals) putDismissal(d)

  const deletedCards = new Set<string>()
  const deletedStatements = new Set<string>()
  const deletedInstallments = new Set<string>()
  for (const key of dismissalMap.keys()) {
    if (key.startsWith(TOMBSTONE_CARD_PREFIX)) {
      deletedCards.add(key.slice(TOMBSTONE_CARD_PREFIX.length))
    } else if (key.startsWith(TOMBSTONE_STATEMENT_PREFIX)) {
      deletedStatements.add(key.slice(TOMBSTONE_STATEMENT_PREFIX.length))
    } else if (key.startsWith(TOMBSTONE_INSTALLMENT_PREFIX)) {
      deletedInstallments.add(key.slice(TOMBSTONE_INSTALLMENT_PREFIX.length))
    }
  }

  // 2. Credit cards: LWW by id, drop tombstoned cards
  const cardMap = mergeById('credit_cards', validA.cards, validB.cards)
  for (const id of deletedCards) cardMap.delete(id)
  const survivingCardIds = new Set(cardMap.keys())

  // 3. Statements: LWW by id, drop orphaned/tombstoned, then dedupe (card_id, cycle_month)
  const stmtById = mergeById('card_statements', validA.statements, validB.statements)
  const stmtByCycle = new Map<string, CardStatementRow>()
  const statementRemap = new Map<string, string>()

  const candidateStatements = [...stmtById.values()]
    .filter((s) => survivingCardIds.has(s.card_id) && !deletedStatements.has(s.id))
    .sort((x, y) => cmpStr(x.id, y.id))

  for (const stmt of candidateStatements) {
    const cycleKey = `${stmt.card_id}\u0000${stmt.cycle_month}`
    const existing = stmtByCycle.get(cycleKey)
    if (!existing) {
      stmtByCycle.set(cycleKey, stmt)
    } else if (compareRowsForMerge('card_statements', stmt, existing) > 0) {
      statementRemap.set(existing.id, stmt.id)
      stmtByCycle.set(cycleKey, stmt)
    } else {
      statementRemap.set(stmt.id, existing.id)
    }
  }
  const survivingStatementIds = new Set([...stmtByCycle.values()].map((s) => s.id))

  // Resolve transitive remaps (if any)
  const resolveStatementId = (id: string | null): string | null => {
    if (id === null) return null
    let cur = id
    const visited = new Set<string>()
    while (statementRemap.has(cur) && !visited.has(cur)) {
      visited.add(cur)
      cur = statementRemap.get(cur)!
    }
    return survivingStatementIds.has(cur) ? cur : null
  }

  // 4. Transactions: LWW by id (reversals have unique ids so they are always preserved),
  //    drop orphaned cards, remap statement_id cleanly
  const txMap = mergeById('card_transactions', validA.transactions, validB.transactions)
  const survivingTxIds = new Set<string>()
  for (const [id, tx] of txMap) {
    if (!survivingCardIds.has(tx.card_id)) {
      txMap.delete(id)
    } else {
      survivingTxIds.add(id)
    }
  }
  const mergedTransactions: CardTransactionRow[] = [...txMap.values()]
    .map((tx) => ({
      ...tx,
      statement_id: resolveStatementId(tx.statement_id),
      reverses_tx_id:
        tx.reverses_tx_id !== null && survivingTxIds.has(tx.reverses_tx_id)
          ? tx.reverses_tx_id
          : null
    }))
    .sort((x, y) => cmpStr(x.id, y.id))

  // 5. Installments: LWW by id, drop orphaned or tombstoned
  const instMap = mergeById('installment_plans', validA.installments, validB.installments)
  const mergedInstallments: InstallmentPlanRow[] = [...instMap.values()]
    .filter((i) => survivingCardIds.has(i.card_id) && !deletedInstallments.has(i.id))
    .sort((x, y) => cmpStr(x.id, y.id))

  return {
    schemaVersion: 1,
    appId: APP_ID,
    deviceId: meta.deviceId,
    exportedAt: meta.exportedAt,
    cards: [...cardMap.values()].sort((x, y) => cmpStr(x.id, y.id)),
    statements: [...stmtByCycle.values()].sort((x, y) => cmpStr(x.id, y.id)),
    transactions: mergedTransactions,
    installments: mergedInstallments,
    dismissals: [...dismissalMap.values()].sort((x, y) => cmpStr(x.dedupe_key, y.dedupe_key))
  }
}
