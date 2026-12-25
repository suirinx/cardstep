// Canonical SQLite domain repository implementing CRUD, overpayment guard, tombstones and SyncDataPort.
import crypto from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import {
  buildDashboardSnapshot,
  checkStatementOverpayment,
  computeMonthlyPrincipalMinor,
  deriveStatementStatus
} from '../../shared/engine/cardLedgerEngine'
import { isoTimestamp, isValidIsoDate, isValidYm, localToday } from '../../shared/engine/dates'
import { makeTombstoneKey, validateEnvelope } from '../../shared/engine/syncMergeEngine'
import type {
  CardInput,
  InstallmentInput,
  StatementInput,
  TxFilter,
  TxInput,
  TxMetaPatch
} from '../../shared/ipc'
import {
  APP_ID,
  CURRENCIES,
  DEFAULT_SETTINGS,
  type AnnualFeeMode,
  type AppSettings,
  type CardStatement,
  type CardStatementRow,
  type CardStepSyncEnvelopeV1,
  type CardTransaction,
  type CardTransactionRow,
  type CreditCard,
  type CreditCardRow,
  type CurrencyCode,
  type DashboardSnapshot,
  type InstallmentPlan,
  type InstallmentPlanRow,
  type InstallmentStatus,
  type ReminderDismissal,
  type ReminderDismissalRow,
  type RepayMode,
  type StatementStatus,
  type TxType
} from '../../shared/types'
import type { SyncDataPort } from '../services/ports'
import { AppError, type SqliteEngine } from './sqliteEngine'

const CURRENCY_SET = new Set<string>(CURRENCIES)

function parseRemindDays(json: string): number[] {
  try {
    const arr = JSON.parse(json)
    if (!Array.isArray(arr)) return [3, 1, 0]
    const nums = arr
      .filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= 30)
    return [...new Set(nums)].sort((a, b) => b - a)
  } catch {
    return [3, 1, 0]
  }
}

function rowToCard(r: CreditCardRow): CreditCard {
  return {
    id: r.id,
    name: r.name,
    issuer: r.issuer,
    last4: r.last4,
    currency: (CURRENCY_SET.has(r.currency) ? r.currency : 'CNY') as CurrencyCode,
    creditLimitMinor: Number(r.credit_limit_minor),
    billingDay: Number(r.billing_day),
    dueDay: Number(r.due_day),
    repayMode: (r.repay_mode === 'auto_debit' ? 'auto_debit' : 'manual') as RepayMode,
    remindDays: parseRemindDays(r.remind_days_json),
    reminderEnabled: Number(r.reminder_enabled) === 1,
    annualFeeMode: r.annual_fee_mode as AnnualFeeMode,
    annualFeeMinor: Number(r.annual_fee_minor),
    annualFeeTargetCount: Number(r.annual_fee_target_count),
    annualFeeTargetMinor: Number(r.annual_fee_target_minor),
    annualFeeCycleStart: r.annual_fee_cycle_start,
    annualFeeManualSwipes: Number(r.annual_fee_manual_swipes),
    annualFeeWaived: Number(r.annual_fee_waived) === 1,
    accentColor: r.accent_color,
    memo: r.memo,
    sortOrder: Number(r.sort_order),
    archivedAt: r.archived_at ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function rowToTx(r: CardTransactionRow): CardTransaction {
  return {
    id: r.id,
    cardId: r.card_id,
    txType: r.tx_type as TxType,
    txDate: r.tx_date,
    amountMinor: Number(r.amount_minor),
    currency: (CURRENCY_SET.has(r.currency) ? r.currency : 'CNY') as CurrencyCode,
    category: r.category,
    merchant: r.merchant,
    note: r.note,
    reversesTxId: r.reverses_tx_id ?? null,
    statementId: r.statement_id ?? null,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function rowToStatement(r: CardStatementRow): CardStatement {
  return {
    id: r.id,
    cardId: r.card_id,
    cycleMonth: r.cycle_month,
    statementDate: r.statement_date,
    dueDate: r.due_date,
    statementTotalMinor: Number(r.statement_total_minor),
    minPaymentMinor: Number(r.min_payment_minor),
    paidMinor: Number(r.paid_minor),
    status: r.status as StatementStatus,
    note: r.note,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function rowToInstallment(r: InstallmentPlanRow): InstallmentPlan {
  return {
    id: r.id,
    cardId: r.card_id,
    title: r.title,
    totalPrincipalMinor: Number(r.total_principal_minor),
    totalTerms: Number(r.total_terms),
    paidTerms: Number(r.paid_terms),
    monthlyPrincipalMinor: Number(r.monthly_principal_minor),
    monthlyFeeMinor: Number(r.monthly_fee_minor),
    startMonth: r.start_month,
    status: r.status as InstallmentStatus,
    note: r.note,
    createdAt: r.created_at,
    updatedAt: r.updated_at
  }
}

function rowToDismissal(r: ReminderDismissalRow): ReminderDismissal {
  return {
    dedupeKey: r.dedupe_key,
    dismissedAt: r.dismissed_at
  }
}

function normalizeUuid(): string {
  return crypto.randomUUID().toLowerCase()
}

export class CardStepRepository implements SyncDataPort {
  private readonly engine: SqliteEngine
  private readonly nowFn: () => Date
  private cachedDeviceId: string | null = null

  constructor(engine: SqliteEngine, nowFn: () => Date = () => new Date()) {
    this.engine = engine
    this.nowFn = nowFn
  }

  private nowIso(): string {
    return isoTimestamp(this.nowFn())
  }

  private todayIso(): string {
    return localToday(this.nowFn())
  }

  // -------------------------------------------------------------------------
  // Meta & Settings
  // -------------------------------------------------------------------------

  deviceId(): string {
    if (this.cachedDeviceId) return this.cachedDeviceId
    const db = this.engine.handle()
    const row = db
      .prepare("SELECT value FROM app_meta WHERE key = 'device_id'")
      .get() as { value: string } | undefined
    if (row?.value) {
      this.cachedDeviceId = row.value
      return row.value
    }
    const generated = normalizeUuid()
    if (this.engine.isWritable) {
      db.prepare(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('device_id', ?, ?)"
      ).run(generated, this.nowIso())
    }
    this.cachedDeviceId = generated
    return generated
  }

  getSettings(): AppSettings {
    const db = this.engine.handle()
    const row = db
      .prepare("SELECT value FROM app_meta WHERE key = 'settings_json'")
      .get() as { value: string } | undefined
    if (!row?.value) return { ...DEFAULT_SETTINGS }
    try {
      const parsed = JSON.parse(row.value) as Partial<AppSettings>
      return {
        theme:
          parsed.theme === 'light' || parsed.theme === 'dark' || parsed.theme === 'system'
            ? parsed.theme
            : DEFAULT_SETTINGS.theme,
        locale: parsed.locale === 'en' || parsed.locale === 'zh-CN' ? parsed.locale : DEFAULT_SETTINGS.locale,
        privacyMode: typeof parsed.privacyMode === 'boolean' ? parsed.privacyMode : DEFAULT_SETTINGS.privacyMode,
        remindersEnabled:
          typeof parsed.remindersEnabled === 'boolean'
            ? parsed.remindersEnabled
            : DEFAULT_SETTINGS.remindersEnabled,
        idleLockMinutes:
          typeof parsed.idleLockMinutes === 'number' &&
          Number.isInteger(parsed.idleLockMinutes) &&
          parsed.idleLockMinutes >= 0 &&
          parsed.idleLockMinutes <= 120
            ? parsed.idleLockMinutes
            : DEFAULT_SETTINGS.idleLockMinutes,
        defaultCurrency:
          typeof parsed.defaultCurrency === 'string' && CURRENCY_SET.has(parsed.defaultCurrency)
            ? (parsed.defaultCurrency as CurrencyCode)
            : DEFAULT_SETTINGS.defaultCurrency
      }
    } catch {
      return { ...DEFAULT_SETTINGS }
    }
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    const merged: AppSettings = {
      ...this.getSettings(),
      ...patch
    }
    this.engine.withWriteTransaction((db) => {
      db.prepare(
        "INSERT OR REPLACE INTO app_meta (key, value, updated_at) VALUES ('settings_json', ?, ?)"
      ).run(JSON.stringify(merged), this.nowIso())
    })
    return merged
  }

  // -------------------------------------------------------------------------
  // Dashboard Snapshot
  // -------------------------------------------------------------------------

  getSnapshot(todayOverride?: string): DashboardSnapshot {
    const db = this.engine.handle()
    const cardRows = db
      .prepare('SELECT * FROM credit_cards ORDER BY sort_order ASC, created_at ASC, id ASC')
      .all() as unknown as CreditCardRow[]
    const txRows = db
      .prepare('SELECT * FROM card_transactions ORDER BY tx_date DESC, created_at DESC, id ASC')
      .all() as unknown as CardTransactionRow[]
    const stmtRows = db
      .prepare('SELECT * FROM card_statements ORDER BY due_date DESC, cycle_month DESC, id ASC')
      .all() as unknown as CardStatementRow[]
    const instRows = db
      .prepare('SELECT * FROM installment_plans ORDER BY start_month DESC, created_at DESC, id ASC')
      .all() as unknown as InstallmentPlanRow[]
    const dismissalRows = db
      .prepare('SELECT * FROM reminder_dismissals ORDER BY dedupe_key ASC')
      .all() as unknown as ReminderDismissalRow[]

    return buildDashboardSnapshot({
      cards: cardRows.map(rowToCard),
      transactions: txRows.map(rowToTx),
      statements: stmtRows.map(rowToStatement),
      installments: instRows.map(rowToInstallment),
      dismissals: dismissalRows.map(rowToDismissal),
      today: todayOverride ?? this.todayIso()
    })
  }

  // -------------------------------------------------------------------------
  // Credit Cards
  // -------------------------------------------------------------------------

  upsertCard(input: CardInput): CreditCard {
    const name = input.name.trim()
    if (!name) throw new AppError('VALIDATION_ERROR', 'Card name is required')
    if (input.last4 !== '' && !/^\d{4}$/.test(input.last4)) {
      throw new AppError('VALIDATION_ERROR', 'Card last4 must be empty or 4 digits')
    }
    if (input.billingDay < 1 || input.billingDay > 31 || input.dueDay < 1 || input.dueDay > 31) {
      throw new AppError('VALIDATION_ERROR', 'Billing day and due day must be between 1 and 31')
    }
    if (input.creditLimitMinor < 0) {
      throw new AppError('VALIDATION_ERROR', 'Credit limit must be >= 0')
    }
    if (input.annualFeeCycleStart !== '' && !isValidIsoDate(input.annualFeeCycleStart)) {
      throw new AppError('VALIDATION_ERROR', 'Annual fee cycle start must be YYYY-MM-DD or empty')
    }

    const remindDaysJson = JSON.stringify(
      [...new Set(input.remindDays.filter((n) => Number.isInteger(n) && n >= 0 && n <= 30))].sort(
        (a, b) => b - a
      )
    )
    const now = this.nowIso()

    return this.engine.withWriteTransaction((db) => {
      if (input.id) {
        const existing = db
          .prepare('SELECT * FROM credit_cards WHERE id = ?')
          .get(input.id) as unknown as CreditCardRow | undefined
        if (!existing) throw new AppError('NOT_FOUND', 'Credit card not found')

        db.prepare(
          `UPDATE credit_cards SET
            name = ?, issuer = ?, last4 = ?, currency = ?, credit_limit_minor = ?,
            billing_day = ?, due_day = ?, repay_mode = ?, remind_days_json = ?, reminder_enabled = ?,
            annual_fee_mode = ?, annual_fee_minor = ?, annual_fee_target_count = ?,
            annual_fee_target_minor = ?, annual_fee_cycle_start = ?, annual_fee_manual_swipes = ?,
            annual_fee_waived = ?, accent_color = ?, memo = ?, updated_at = ?
          WHERE id = ?`
        ).run(
          name,
          input.issuer.trim(),
          input.last4,
          input.currency,
          Math.trunc(input.creditLimitMinor),
          Math.trunc(input.billingDay),
          Math.trunc(input.dueDay),
          input.repayMode,
          remindDaysJson,
          input.reminderEnabled ? 1 : 0,
          input.annualFeeMode,
          Math.max(0, Math.trunc(input.annualFeeMinor)),
          Math.max(0, Math.trunc(input.annualFeeTargetCount)),
          Math.max(0, Math.trunc(input.annualFeeTargetMinor)),
          input.annualFeeCycleStart,
          Math.max(0, Math.trunc(input.annualFeeManualSwipes)),
          input.annualFeeWaived ? 1 : 0,
          input.accentColor || '#D6B872',
          input.memo.trim(),
          now,
          input.id
        )

        const updated = db
          .prepare('SELECT * FROM credit_cards WHERE id = ?')
          .get(input.id) as unknown as CreditCardRow
        return rowToCard(updated)
      }

      const id = normalizeUuid()
      const maxRow = db
        .prepare('SELECT COALESCE(MAX(sort_order), -1) AS m FROM credit_cards')
        .get() as { m: number }
      const sortOrder = Number(maxRow.m) + 1

      db.prepare(
        `INSERT INTO credit_cards (
          id, name, issuer, last4, currency, credit_limit_minor,
          billing_day, due_day, repay_mode, remind_days_json, reminder_enabled,
          annual_fee_mode, annual_fee_minor, annual_fee_target_count,
          annual_fee_target_minor, annual_fee_cycle_start, annual_fee_manual_swipes,
          annual_fee_waived, accent_color, memo, sort_order, archived_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
      ).run(
        id,
        name,
        input.issuer.trim(),
        input.last4,
        input.currency,
        Math.trunc(input.creditLimitMinor),
        Math.trunc(input.billingDay),
        Math.trunc(input.dueDay),
        input.repayMode,
        remindDaysJson,
        input.reminderEnabled ? 1 : 0,
        input.annualFeeMode,
        Math.max(0, Math.trunc(input.annualFeeMinor)),
        Math.max(0, Math.trunc(input.annualFeeTargetCount)),
        Math.max(0, Math.trunc(input.annualFeeTargetMinor)),
        input.annualFeeCycleStart,
        Math.max(0, Math.trunc(input.annualFeeManualSwipes)),
        input.annualFeeWaived ? 1 : 0,
        input.accentColor || '#D6B872',
        input.memo.trim(),
        sortOrder,
        now,
        now
      )

      const created = db
        .prepare('SELECT * FROM credit_cards WHERE id = ?')
        .get(id) as unknown as CreditCardRow
      return rowToCard(created)
    })
  }

  setCardArchived(id: string, archived: boolean): CreditCard {
    const now = this.nowIso()
    return this.engine.withWriteTransaction((db) => {
      const existing = db
        .prepare('SELECT * FROM credit_cards WHERE id = ?')
        .get(id) as unknown as CreditCardRow | undefined
      if (!existing) throw new AppError('NOT_FOUND', 'Credit card not found')

      db.prepare('UPDATE credit_cards SET archived_at = ?, updated_at = ? WHERE id = ?').run(
        archived ? now : null,
        now,
        id
      )
      const updated = db
        .prepare('SELECT * FROM credit_cards WHERE id = ?')
        .get(id) as unknown as CreditCardRow
      return rowToCard(updated)
    })
  }

  deleteCard(id: string): { id: string } {
    const now = this.nowIso()
    return this.engine.withWriteTransaction((db) => {
      const existing = db
        .prepare('SELECT id FROM credit_cards WHERE id = ?')
        .get(id) as { id: string } | undefined
      if (!existing) throw new AppError('NOT_FOUND', 'Credit card not found')

      // Clear self-referencing reversals before CASCADE delete to avoid FK ordering issues
      db.prepare('UPDATE card_transactions SET reverses_tx_id = NULL WHERE card_id = ?').run(id)
      db.prepare('DELETE FROM credit_cards WHERE id = ?').run(id)
      db.prepare(
        'INSERT OR IGNORE INTO reminder_dismissals (dedupe_key, dismissed_at) VALUES (?, ?)'
      ).run(makeTombstoneKey('card', id), now)
      return { id }
    })
  }

  reorderCards(ids: string[]): { count: number } {
    const now = this.nowIso()
    return this.engine.withWriteTransaction((db) => {
      const stmt = db.prepare('UPDATE credit_cards SET sort_order = ?, updated_at = ? WHERE id = ?')
      let count = 0
      ids.forEach((id, index) => {
        const res = stmt.run(index, now, id)
        if (res.changes > 0) count += 1
      })
      return { count }
    })
  }

  // -------------------------------------------------------------------------
  // Transactions (immutable ledger with reversal & overpayment conservation)
  // -------------------------------------------------------------------------

  listTransactions(filter: TxFilter): CardTransaction[] {
    const db = this.engine.handle()
    const clauses: string[] = []
    const params: Array<string | number> = []

    if (filter.cardId) {
      clauses.push('card_id = ?')
      params.push(filter.cardId)
    }
    if (filter.month && isValidYm(filter.month)) {
      clauses.push("substr(tx_date, 1, 7) = ?")
      params.push(filter.month)
    }
    if (filter.txType) {
      clauses.push('tx_type = ?')
      params.push(filter.txType)
    }
    if (filter.search && filter.search.trim().length > 0) {
      const q = `%${filter.search.trim().toLowerCase()}%`
      clauses.push('(LOWER(merchant) LIKE ? OR LOWER(note) LIKE ? OR LOWER(category) LIKE ?)')
      params.push(q, q, q)
    }
    if (filter.includeReversed === false) {
      clauses.push(
        'reverses_tx_id IS NULL AND id NOT IN (SELECT reverses_tx_id FROM card_transactions WHERE reverses_tx_id IS NOT NULL)'
      )
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
    const limit =
      typeof filter.limit === 'number' && Number.isInteger(filter.limit) && filter.limit > 0
        ? Math.min(filter.limit, 2000)
        : 500
    params.push(limit)

    const rows = db
      .prepare(
        `SELECT * FROM card_transactions ${where} ORDER BY tx_date DESC, created_at DESC, id ASC LIMIT ?`
      )
      .all(...params) as unknown as CardTransactionRow[]

    return rows.map(rowToTx)
  }

  recordTransaction(input: TxInput): CardTransaction {
    if (!isValidIsoDate(input.txDate)) {
      throw new AppError('VALIDATION_ERROR', 'Transaction date must be YYYY-MM-DD')
    }
    const amountMinor = Math.trunc(input.amountMinor)
    if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
      throw new AppError('VALIDATION_ERROR', 'Transaction amount must be > 0')
    }

    const now = this.nowIso()
    const today = this.todayIso()
    const statementId =
      input.txType === 'repayment' && input.statementId ? input.statementId : null

    return this.engine.withWriteTransaction((db) => {
      const card = db
        .prepare('SELECT id, currency FROM credit_cards WHERE id = ?')
        .get(input.cardId) as { id: string; currency: string } | undefined
      if (!card) throw new AppError('NOT_FOUND', 'Credit card not found')

      if (statementId !== null) {
        const stmt = db
          .prepare('SELECT * FROM card_statements WHERE id = ?')
          .get(statementId) as unknown as CardStatementRow | undefined
        if (!stmt || stmt.card_id !== card.id) {
          throw new AppError('NOT_FOUND', 'Statement not found for this card')
        }
        const check = checkStatementOverpayment(rowToStatement(stmt), amountMinor)
        if (!check.ok) {
          throw new AppError(
            'OVERPAYMENT_ERROR',
            `Repayment exceeds remaining statement balance (${check.remainingBeforeMinor})`
          )
        }
        const nextPaid = Number(BigInt(stmt.paid_minor) + BigInt(amountMinor))
        const nextStatus = deriveStatementStatus(
          {
            statementTotalMinor: stmt.statement_total_minor,
            paidMinor: nextPaid,
            dueDate: stmt.due_date
          },
          today
        )
        db.prepare(
          'UPDATE card_statements SET paid_minor = ?, status = ?, updated_at = ? WHERE id = ?'
        ).run(nextPaid, nextStatus, now, stmt.id)
      }

      const id = normalizeUuid()
      db.prepare(
        `INSERT INTO card_transactions (
          id, card_id, tx_type, tx_date, amount_minor, currency,
          category, merchant, note, reverses_tx_id, statement_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
      ).run(
        id,
        card.id,
        input.txType,
        input.txDate,
        amountMinor,
        card.currency,
        input.category.trim() || 'general',
        input.merchant.trim(),
        input.note.trim(),
        statementId,
        now,
        now
      )

      const created = db
        .prepare('SELECT * FROM card_transactions WHERE id = ?')
        .get(id) as unknown as CardTransactionRow
      return rowToTx(created)
    })
  }

  reverseTransaction(id: string, note: string): CardTransaction {
    const now = this.nowIso()
    const today = this.todayIso()

    return this.engine.withWriteTransaction((db) => {
      const orig = db
        .prepare('SELECT * FROM card_transactions WHERE id = ?')
        .get(id) as unknown as CardTransactionRow | undefined
      if (!orig) throw new AppError('NOT_FOUND', 'Transaction not found')
      if (orig.reverses_tx_id !== null) {
        throw new AppError('ALREADY_REVERSED', 'Cannot reverse a reversal row')
      }
      const already = db
        .prepare('SELECT id FROM card_transactions WHERE reverses_tx_id = ?')
        .get(id) as { id: string } | undefined
      if (already) {
        throw new AppError('ALREADY_REVERSED', 'Transaction has already been reversed')
      }

      if (orig.tx_type === 'repayment' && orig.statement_id) {
        const stmt = db
          .prepare('SELECT * FROM card_statements WHERE id = ?')
          .get(orig.statement_id) as unknown as CardStatementRow | undefined
        if (stmt) {
          const nextPaid = Math.max(0, Number(BigInt(stmt.paid_minor) - BigInt(orig.amount_minor)))
          const nextStatus = deriveStatementStatus(
            {
              statementTotalMinor: stmt.statement_total_minor,
              paidMinor: nextPaid,
              dueDate: stmt.due_date
            },
            today
          )
          db.prepare(
            'UPDATE card_statements SET paid_minor = ?, status = ?, updated_at = ? WHERE id = ?'
          ).run(nextPaid, nextStatus, now, stmt.id)
        }
      }

      const revId = normalizeUuid()
      db.prepare(
        `INSERT INTO card_transactions (
          id, card_id, tx_type, tx_date, amount_minor, currency,
          category, merchant, note, reverses_tx_id, statement_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        revId,
        orig.card_id,
        orig.tx_type,
        today,
        orig.amount_minor,
        orig.currency,
        orig.category,
        orig.merchant,
        note.trim(),
        orig.id,
        orig.statement_id,
        now,
        now
      )

      const created = db
        .prepare('SELECT * FROM card_transactions WHERE id = ?')
        .get(revId) as unknown as CardTransactionRow
      return rowToTx(created)
    })
  }

  updateTransactionMeta(patch: TxMetaPatch): CardTransaction {
    const now = this.nowIso()
    return this.engine.withWriteTransaction((db) => {
      const existing = db
        .prepare('SELECT * FROM card_transactions WHERE id = ?')
        .get(patch.id) as unknown as CardTransactionRow | undefined
      if (!existing) throw new AppError('NOT_FOUND', 'Transaction not found')

      db.prepare(
        'UPDATE card_transactions SET note = ?, category = ?, merchant = ?, updated_at = ? WHERE id = ?'
      ).run(
        patch.note !== undefined ? patch.note.trim() : existing.note,
        patch.category !== undefined ? patch.category.trim() || 'general' : existing.category,
        patch.merchant !== undefined ? patch.merchant.trim() : existing.merchant,
        now,
        patch.id
      )

      const updated = db
        .prepare('SELECT * FROM card_transactions WHERE id = ?')
        .get(patch.id) as unknown as CardTransactionRow
      return rowToTx(updated)
    })
  }

  // -------------------------------------------------------------------------
  // Statements
  // -------------------------------------------------------------------------

  upsertStatement(input: StatementInput): CardStatement {
    if (!isValidYm(input.cycleMonth)) {
      throw new AppError('VALIDATION_ERROR', 'cycleMonth must be YYYY-MM')
    }
    if (!isValidIsoDate(input.statementDate) || !isValidIsoDate(input.dueDate)) {
      throw new AppError('VALIDATION_ERROR', 'statementDate and dueDate must be YYYY-MM-DD')
    }
    const totalMinor = Math.trunc(input.statementTotalMinor)
    const minPayMinor = Math.trunc(input.minPaymentMinor)
    if (totalMinor < 0 || minPayMinor < 0) {
      throw new AppError('VALIDATION_ERROR', 'Statement amounts must be >= 0')
    }

    const now = this.nowIso()
    const today = this.todayIso()

    return this.engine.withWriteTransaction((db) => {
      const card = db
        .prepare('SELECT id FROM credit_cards WHERE id = ?')
        .get(input.cardId) as { id: string } | undefined
      if (!card) throw new AppError('NOT_FOUND', 'Credit card not found')

      const existing = input.id
        ? (db.prepare('SELECT * FROM card_statements WHERE id = ?').get(input.id) as unknown as
            | CardStatementRow
            | undefined)
        : (db
            .prepare('SELECT * FROM card_statements WHERE card_id = ? AND cycle_month = ?')
            .get(input.cardId, input.cycleMonth) as unknown as CardStatementRow | undefined)

      if (existing) {
        if (totalMinor < existing.paid_minor) {
          throw new AppError(
            'OVERPAYMENT_ERROR',
            'Statement total cannot be reduced below already-paid amount'
          )
        }
        const status = deriveStatementStatus(
          { statementTotalMinor: totalMinor, paidMinor: existing.paid_minor, dueDate: input.dueDate },
          today
        )
        db.prepare(
          `UPDATE card_statements SET
            cycle_month = ?, statement_date = ?, due_date = ?,
            statement_total_minor = ?, min_payment_minor = ?, status = ?, note = ?, updated_at = ?
          WHERE id = ?`
        ).run(
          input.cycleMonth,
          input.statementDate,
          input.dueDate,
          totalMinor,
          minPayMinor,
          status,
          input.note.trim(),
          now,
          existing.id
        )
        const updated = db
          .prepare('SELECT * FROM card_statements WHERE id = ?')
          .get(existing.id) as unknown as CardStatementRow
        return rowToStatement(updated)
      }

      const id = normalizeUuid()
      const status = deriveStatementStatus(
        { statementTotalMinor: totalMinor, paidMinor: 0, dueDate: input.dueDate },
        today
      )
      db.prepare(
        `INSERT INTO card_statements (
          id, card_id, cycle_month, statement_date, due_date,
          statement_total_minor, min_payment_minor, paid_minor, status, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`
      ).run(
        id,
        input.cardId,
        input.cycleMonth,
        input.statementDate,
        input.dueDate,
        totalMinor,
        minPayMinor,
        status,
        input.note.trim(),
        now,
        now
      )
      const created = db
        .prepare('SELECT * FROM card_statements WHERE id = ?')
        .get(id) as unknown as CardStatementRow
      return rowToStatement(created)
    })
  }

  deleteStatement(id: string): { id: string } {
    const now = this.nowIso()
    return this.engine.withWriteTransaction((db) => {
      const existing = db
        .prepare('SELECT id FROM card_statements WHERE id = ?')
        .get(id) as { id: string } | undefined
      if (!existing) throw new AppError('NOT_FOUND', 'Statement not found')

      db.prepare('UPDATE card_transactions SET statement_id = NULL, updated_at = ? WHERE statement_id = ?').run(
        now,
        id
      )
      db.prepare('DELETE FROM card_statements WHERE id = ?').run(id)
      db.prepare(
        'INSERT OR IGNORE INTO reminder_dismissals (dedupe_key, dismissed_at) VALUES (?, ?)'
      ).run(makeTombstoneKey('statement', id), now)
      return { id }
    })
  }

  // -------------------------------------------------------------------------
  // Installment Plans
  // -------------------------------------------------------------------------

  upsertInstallment(input: InstallmentInput): InstallmentPlan {
    const title = input.title.trim()
    if (!title) throw new AppError('VALIDATION_ERROR', 'Installment title is required')
    if (!isValidYm(input.startMonth)) {
      throw new AppError('VALIDATION_ERROR', 'startMonth must be YYYY-MM')
    }
    const principal = Math.trunc(input.totalPrincipalMinor)
    const totalTerms = Math.trunc(input.totalTerms)
    const paidTerms = Math.trunc(input.paidTerms)
    const monthlyFee = Math.trunc(input.monthlyFeeMinor)
    if (principal <= 0) throw new AppError('VALIDATION_ERROR', 'totalPrincipalMinor must be > 0')
    if (totalTerms < 1 || totalTerms > 120) {
      throw new AppError('VALIDATION_ERROR', 'totalTerms must be between 1 and 120')
    }
    if (paidTerms < 0 || paidTerms > totalTerms) {
      throw new AppError('VALIDATION_ERROR', 'paidTerms must be between 0 and totalTerms')
    }
    if (monthlyFee < 0) throw new AppError('VALIDATION_ERROR', 'monthlyFeeMinor must be >= 0')

    const monthlyPrincipal = computeMonthlyPrincipalMinor(principal, totalTerms)
    const now = this.nowIso()

    return this.engine.withWriteTransaction((db) => {
      const card = db
        .prepare('SELECT id FROM credit_cards WHERE id = ?')
        .get(input.cardId) as { id: string } | undefined
      if (!card) throw new AppError('NOT_FOUND', 'Credit card not found')

      if (input.id) {
        const existing = db
          .prepare('SELECT * FROM installment_plans WHERE id = ?')
          .get(input.id) as unknown as InstallmentPlanRow | undefined
        if (!existing) throw new AppError('NOT_FOUND', 'Installment plan not found')

        const status: InstallmentStatus =
          existing.status === 'cancelled'
            ? 'cancelled'
            : paidTerms >= totalTerms
              ? 'completed'
              : 'active'

        db.prepare(
          `UPDATE installment_plans SET
            card_id = ?, title = ?, total_principal_minor = ?, total_terms = ?,
            paid_terms = ?, monthly_principal_minor = ?, monthly_fee_minor = ?,
            start_month = ?, status = ?, note = ?, updated_at = ?
          WHERE id = ?`
        ).run(
          input.cardId,
          title,
          principal,
          totalTerms,
          paidTerms,
          monthlyPrincipal,
          monthlyFee,
          input.startMonth,
          status,
          input.note.trim(),
          now,
          input.id
        )

        const updated = db
          .prepare('SELECT * FROM installment_plans WHERE id = ?')
          .get(input.id) as unknown as InstallmentPlanRow
        return rowToInstallment(updated)
      }

      const id = normalizeUuid()
      const status: InstallmentStatus = paidTerms >= totalTerms ? 'completed' : 'active'
      db.prepare(
        `INSERT INTO installment_plans (
          id, card_id, title, total_principal_minor, total_terms, paid_terms,
          monthly_principal_minor, monthly_fee_minor, start_month, status, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        input.cardId,
        title,
        principal,
        totalTerms,
        paidTerms,
        monthlyPrincipal,
        monthlyFee,
        input.startMonth,
        status,
        input.note.trim(),
        now,
        now
      )
      const created = db
        .prepare('SELECT * FROM installment_plans WHERE id = ?')
        .get(id) as unknown as InstallmentPlanRow
      return rowToInstallment(created)
    })
  }

  markInstallmentTermPaid(id: string): InstallmentPlan {
    const now = this.nowIso()
    return this.engine.withWriteTransaction((db) => {
      const existing = db
        .prepare('SELECT * FROM installment_plans WHERE id = ?')
        .get(id) as unknown as InstallmentPlanRow | undefined
      if (!existing) throw new AppError('NOT_FOUND', 'Installment plan not found')

      const nextPaid = Math.min(existing.total_terms, existing.paid_terms + 1)
      const nextStatus: InstallmentStatus =
        existing.status === 'cancelled'
          ? 'cancelled'
          : nextPaid >= existing.total_terms
            ? 'completed'
            : 'active'

      db.prepare(
        'UPDATE installment_plans SET paid_terms = ?, status = ?, updated_at = ? WHERE id = ?'
      ).run(nextPaid, nextStatus, now, id)

      const updated = db
        .prepare('SELECT * FROM installment_plans WHERE id = ?')
        .get(id) as unknown as InstallmentPlanRow
      return rowToInstallment(updated)
    })
  }

  setInstallmentCancelled(id: string, cancelled: boolean): InstallmentPlan {
    const now = this.nowIso()
    return this.engine.withWriteTransaction((db) => {
      const existing = db
        .prepare('SELECT * FROM installment_plans WHERE id = ?')
        .get(id) as unknown as InstallmentPlanRow | undefined
      if (!existing) throw new AppError('NOT_FOUND', 'Installment plan not found')

      const nextStatus: InstallmentStatus = cancelled
        ? 'cancelled'
        : existing.paid_terms >= existing.total_terms
          ? 'completed'
          : 'active'

      db.prepare('UPDATE installment_plans SET status = ?, updated_at = ? WHERE id = ?').run(
        nextStatus,
        now,
        id
      )
      const updated = db
        .prepare('SELECT * FROM installment_plans WHERE id = ?')
        .get(id) as unknown as InstallmentPlanRow
      return rowToInstallment(updated)
    })
  }

  deleteInstallment(id: string): { id: string } {
    const now = this.nowIso()
    return this.engine.withWriteTransaction((db) => {
      const existing = db
        .prepare('SELECT id FROM installment_plans WHERE id = ?')
        .get(id) as { id: string } | undefined
      if (!existing) throw new AppError('NOT_FOUND', 'Installment plan not found')

      db.prepare('DELETE FROM installment_plans WHERE id = ?').run(id)
      db.prepare(
        'INSERT OR IGNORE INTO reminder_dismissals (dedupe_key, dismissed_at) VALUES (?, ?)'
      ).run(makeTombstoneKey('installment', id), now)
      return { id }
    })
  }

  // -------------------------------------------------------------------------
  // Reminders
  // -------------------------------------------------------------------------

  dismissReminder(dedupeKey: string): { dedupeKey: string } {
    const key = dedupeKey.trim()
    if (!key) throw new AppError('VALIDATION_ERROR', 'dedupeKey is required')
    const now = this.nowIso()
    this.engine.withWriteTransaction((db) => {
      db.prepare(
        'INSERT OR IGNORE INTO reminder_dismissals (dedupe_key, dismissed_at) VALUES (?, ?)'
      ).run(key, now)
    })
    return { dedupeKey: key }
  }

  // -------------------------------------------------------------------------
  // SyncDataPort (exportEnvelope / applyEnvelope)
  // -------------------------------------------------------------------------

  exportEnvelope(): CardStepSyncEnvelopeV1 {
    const db = this.engine.handle()
    const cards = db
      .prepare('SELECT * FROM credit_cards ORDER BY id ASC')
      .all() as unknown as CreditCardRow[]
    const statements = db
      .prepare('SELECT * FROM card_statements ORDER BY id ASC')
      .all() as unknown as CardStatementRow[]
    const transactions = db
      .prepare('SELECT * FROM card_transactions ORDER BY id ASC')
      .all() as unknown as CardTransactionRow[]
    const installments = db
      .prepare('SELECT * FROM installment_plans ORDER BY id ASC')
      .all() as unknown as InstallmentPlanRow[]
    const dismissals = db
      .prepare('SELECT * FROM reminder_dismissals ORDER BY dedupe_key ASC')
      .all() as unknown as ReminderDismissalRow[]

    return {
      schemaVersion: 1,
      appId: APP_ID,
      deviceId: this.deviceId(),
      exportedAt: this.nowIso(),
      cards,
      statements,
      transactions,
      installments,
      dismissals
    }
  }

  /**
   * Atomically replaces ALL domain tables from `envelope` inside a single SQLite write
   * transaction with `PRAGMA foreign_keys = ON`, deleting children before parents,
   * re-inserting parents before children, and verifying `PRAGMA foreign_key_check` is empty.
   * Leaves `app_meta` (deviceId & local settings) untouched.
   */
  replaceAllFromEnvelope(envelope: CardStepSyncEnvelopeV1): void {
    this.engine.assertWritable()
    let validated: CardStepSyncEnvelopeV1
    try {
      validated = validateEnvelope(envelope)
    } catch (err) {
      throw new AppError(
        'INVALID_FILE',
        err instanceof Error ? err.message : 'Sync envelope failed validation'
      )
    }
    const liveDb = this.engine.handle()
    liveDb.exec('PRAGMA foreign_keys = ON;')

    this.engine.withWriteTransaction((db: DatabaseSync) => {
      // Delete child tables first (clearing self-referencing reversal FKs first)
      db.exec('UPDATE card_transactions SET reverses_tx_id = NULL;')
      db.exec('DELETE FROM card_transactions;')
      db.exec('DELETE FROM card_statements;')
      db.exec('DELETE FROM installment_plans;')
      db.exec('DELETE FROM reminder_dismissals;')
      db.exec('DELETE FROM credit_cards;')

      // Re-insert parent tables first: credit_cards -> card_statements -> card_transactions -> installment_plans -> reminder_dismissals
      const insertCard = db.prepare(
        `INSERT INTO credit_cards (
          id, name, issuer, last4, currency, credit_limit_minor,
          billing_day, due_day, repay_mode, remind_days_json, reminder_enabled,
          annual_fee_mode, annual_fee_minor, annual_fee_target_count,
          annual_fee_target_minor, annual_fee_cycle_start, annual_fee_manual_swipes,
          annual_fee_waived, accent_color, memo, sort_order, archived_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const c of validated.cards) {
        insertCard.run(
          c.id,
          c.name,
          c.issuer,
          c.last4,
          c.currency,
          c.credit_limit_minor,
          c.billing_day,
          c.due_day,
          c.repay_mode,
          c.remind_days_json,
          c.reminder_enabled,
          c.annual_fee_mode,
          c.annual_fee_minor,
          c.annual_fee_target_count,
          c.annual_fee_target_minor,
          c.annual_fee_cycle_start,
          c.annual_fee_manual_swipes,
          c.annual_fee_waived,
          c.accent_color,
          c.memo,
          c.sort_order,
          c.archived_at,
          c.created_at,
          c.updated_at
        )
      }

      const insertStmt = db.prepare(
        `INSERT INTO card_statements (
          id, card_id, cycle_month, statement_date, due_date,
          statement_total_minor, min_payment_minor, paid_minor, status, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const s of validated.statements) {
        insertStmt.run(
          s.id,
          s.card_id,
          s.cycle_month,
          s.statement_date,
          s.due_date,
          s.statement_total_minor,
          s.min_payment_minor,
          s.paid_minor,
          s.status,
          s.note,
          s.created_at,
          s.updated_at
        )
      }

      // Insert original transactions first, then reversals so self-FK `reverses_tx_id` always resolves
      const baseTxs = validated.transactions.filter((t) => t.reverses_tx_id === null)
      const revTxs = validated.transactions.filter((t) => t.reverses_tx_id !== null)
      const insertTx = db.prepare(
        `INSERT INTO card_transactions (
          id, card_id, tx_type, tx_date, amount_minor, currency,
          category, merchant, note, reverses_tx_id, statement_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const t of [...baseTxs, ...revTxs]) {
        insertTx.run(
          t.id,
          t.card_id,
          t.tx_type,
          t.tx_date,
          t.amount_minor,
          t.currency,
          t.category,
          t.merchant,
          t.note,
          t.reverses_tx_id,
          t.statement_id,
          t.created_at,
          t.updated_at
        )
      }

      const insertInst = db.prepare(
        `INSERT INTO installment_plans (
          id, card_id, title, total_principal_minor, total_terms, paid_terms,
          monthly_principal_minor, monthly_fee_minor, start_month, status, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      for (const i of validated.installments) {
        insertInst.run(
          i.id,
          i.card_id,
          i.title,
          i.total_principal_minor,
          i.total_terms,
          i.paid_terms,
          i.monthly_principal_minor,
          i.monthly_fee_minor,
          i.start_month,
          i.status,
          i.note,
          i.created_at,
          i.updated_at
        )
      }

      const insertDismissal = db.prepare(
        'INSERT OR REPLACE INTO reminder_dismissals (dedupe_key, dismissed_at) VALUES (?, ?)'
      )
      for (const d of validated.dismissals) {
        insertDismissal.run(d.dedupe_key, d.dismissed_at)
      }

      const fkViolations = db.prepare('PRAGMA foreign_key_check').all()
      if (fkViolations.length > 0) {
        throw new AppError('INVALID_FILE', 'Sync envelope failed PRAGMA foreign_key_check')
      }
    })
  }

  applyEnvelope(envelope: CardStepSyncEnvelopeV1): void {
    this.replaceAllFromEnvelope(envelope)
  }
}
