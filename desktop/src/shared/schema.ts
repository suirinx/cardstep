// Canonical `schema-v1.sql` (docs/CARDSTEP_V1_CONTRACT.md §2), shared verbatim with Android.
export const SCHEMA_V1_SQL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS credit_cards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  issuer TEXT NOT NULL DEFAULT '',
  last4 TEXT NOT NULL DEFAULT '',
  currency TEXT NOT NULL DEFAULT 'CNY',
  credit_limit_minor INTEGER NOT NULL DEFAULT 0,
  billing_day INTEGER NOT NULL CHECK (billing_day BETWEEN 1 AND 31),
  due_day INTEGER NOT NULL CHECK (due_day BETWEEN 1 AND 31),
  repay_mode TEXT NOT NULL DEFAULT 'manual' CHECK (repay_mode IN ('manual', 'auto_debit')),
  remind_days_json TEXT NOT NULL DEFAULT '[3,1,0]',
  reminder_enabled INTEGER NOT NULL DEFAULT 1,
  annual_fee_mode TEXT NOT NULL DEFAULT 'none' CHECK (annual_fee_mode IN ('none', 'swipe_count', 'spend_amount', 'fixed')),
  annual_fee_minor INTEGER NOT NULL DEFAULT 0,
  annual_fee_target_count INTEGER NOT NULL DEFAULT 0,
  annual_fee_target_minor INTEGER NOT NULL DEFAULT 0,
  annual_fee_cycle_start TEXT NOT NULL DEFAULT '',
  annual_fee_manual_swipes INTEGER NOT NULL DEFAULT 0,
  annual_fee_waived INTEGER NOT NULL DEFAULT 0,
  accent_color TEXT NOT NULL DEFAULT '#D6B872',
  memo TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS card_transactions (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('spend', 'refund', 'fee', 'interest', 'repayment', 'statement_adjustment')),
  tx_date TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL DEFAULT 'CNY',
  category TEXT NOT NULL DEFAULT 'general',
  merchant TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  reverses_tx_id TEXT REFERENCES card_transactions(id),
  statement_id TEXT REFERENCES card_statements(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS card_statements (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
  cycle_month TEXT NOT NULL, -- YYYY-MM
  statement_date TEXT NOT NULL, -- YYYY-MM-DD
  due_date TEXT NOT NULL, -- YYYY-MM-DD
  statement_total_minor INTEGER NOT NULL CHECK (statement_total_minor >= 0),
  min_payment_minor INTEGER NOT NULL DEFAULT 0 CHECK (min_payment_minor >= 0),
  paid_minor INTEGER NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'partial', 'paid', 'overdue')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(card_id, cycle_month)
);

CREATE TABLE IF NOT EXISTS installment_plans (
  id TEXT PRIMARY KEY,
  card_id TEXT NOT NULL REFERENCES credit_cards(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  total_principal_minor INTEGER NOT NULL CHECK (total_principal_minor > 0),
  total_terms INTEGER NOT NULL CHECK (total_terms BETWEEN 1 AND 120),
  paid_terms INTEGER NOT NULL DEFAULT 0 CHECK (paid_terms >= 0),
  monthly_principal_minor INTEGER NOT NULL CHECK (monthly_principal_minor > 0),
  monthly_fee_minor INTEGER NOT NULL DEFAULT 0 CHECK (monthly_fee_minor >= 0),
  start_month TEXT NOT NULL, -- YYYY-MM
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reminder_dismissals (
  dedupe_key TEXT PRIMARY KEY,
  dismissed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_card_tx_card_date ON card_transactions(card_id, tx_date DESC);
CREATE INDEX IF NOT EXISTS idx_card_stmt_card_due ON card_statements(card_id, due_date DESC);
CREATE INDEX IF NOT EXISTS idx_inst_card_status ON installment_plans(card_id, status);
`

export const SCHEMA_USER_VERSION = 1

export const REQUIRED_TABLES = [
  'app_meta',
  'credit_cards',
  'card_transactions',
  'card_statements',
  'installment_plans',
  'reminder_dismissals'
] as const

/** Column order per table, used by the deterministic merge tiebreak and row codecs. */
export const TABLE_COLUMNS = {
  credit_cards: [
    'id',
    'name',
    'issuer',
    'last4',
    'currency',
    'credit_limit_minor',
    'billing_day',
    'due_day',
    'repay_mode',
    'remind_days_json',
    'reminder_enabled',
    'annual_fee_mode',
    'annual_fee_minor',
    'annual_fee_target_count',
    'annual_fee_target_minor',
    'annual_fee_cycle_start',
    'annual_fee_manual_swipes',
    'annual_fee_waived',
    'accent_color',
    'memo',
    'sort_order',
    'archived_at',
    'created_at',
    'updated_at'
  ],
  card_transactions: [
    'id',
    'card_id',
    'tx_type',
    'tx_date',
    'amount_minor',
    'currency',
    'category',
    'merchant',
    'note',
    'reverses_tx_id',
    'statement_id',
    'created_at',
    'updated_at'
  ],
  card_statements: [
    'id',
    'card_id',
    'cycle_month',
    'statement_date',
    'due_date',
    'statement_total_minor',
    'min_payment_minor',
    'paid_minor',
    'status',
    'note',
    'created_at',
    'updated_at'
  ],
  installment_plans: [
    'id',
    'card_id',
    'title',
    'total_principal_minor',
    'total_terms',
    'paid_terms',
    'monthly_principal_minor',
    'monthly_fee_minor',
    'start_month',
    'status',
    'note',
    'created_at',
    'updated_at'
  ],
  reminder_dismissals: ['dedupe_key', 'dismissed_at']
} as const
