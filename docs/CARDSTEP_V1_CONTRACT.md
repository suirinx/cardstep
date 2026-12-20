# 卡阶 · CardStep v1.0 Canonical Cross-Platform Contract

> Single source of truth shared by `desktop/` (Windows Electron 45 + `node:sqlite`) and `android/` (Kotlin + Jetpack Compose Material 3).
> Both platforms MUST follow this contract verbatim so `.csbackup` backups and WebDAV/LAN encrypted sync converge 100% deterministically.

---

## 1. Identity & Branding
- **Product Name**: `卡阶 · CardStep` (zh-CN: `卡阶`, en: `CardStep`)
- **App ID / Android Package**: `io.github.suirinx.cardstep`
- **Version**: `1.0.0` (`versionCode = 10000`)
- **GitHub Repository**: `https://github.com/suirinx/cardstep`
- **Sister Aesthetic**: Warm Gold (`#D6B872` / `#B89242`) + Obsidian Ink (`#0E1214` / `#161C20` dark; `#F7F5F0` / `#FFFFFF` light), clean institutional typography, tabular numerals (`tabular-nums`), **ZERO Emoji icons** (Lucide on Desktop, Material Rounded Icons on Android), contrast >= 4.5:1.
- **C-End Restraint**: Zero internal jargon, zero competitor/legacy names, zero third-party release-policy or certificate mentions anywhere.
- **Languages**: Strict bilingual `zh-CN` & `en` (zero untranslated English in Chinese UI, zero Chinese in English UI).

---

## 2. Canonical SQLite Schema (`schema-v1.sql`, `PRAGMA user_version = 1`)
Both Desktop (`node:sqlite`, WAL + `synchronous = FULL` + `foreign_keys = ON`) and Android (`SQLiteOpenHelper`, WAL + `foreign_keys = ON`) create the EXACT same tables. All money values are signed/non-negative `INTEGER` minor units (`100 = 1.00` for CNY/USD/HKD/EUR/GBP; `1 = 1` for JPY; stored as minor units with `currency_decimals` helper: `JPY=0`, all others `2`).

```sql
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
```

### Balance & Accounting Invariants
- Reversed transactions (`id IN (SELECT reverses_tx_id FROM card_transactions WHERE reverses_tx_id IS NOT NULL)`) and reversal rows themselves are excluded from active spend/repayment totals (immutable ledger audit trail!).
- Per-card `usedMinor`: `max(0, sum(spend + fee + interest + statement_adjustment) - sum(refund + repayment))` over active non-reversed transactions (plus unallocated open statement balances if no spend rows were entered — specifically: `effectiveUsedMinor = max(txNetDebtMinor, openStatementsRemainingMinor)` so both statement-first AND transaction-first workflows work seamlessly!).
- Overpayment conservation guard: repaying a specific `statement_id` MUST reject `amountMinor > (statementTotalMinor - paidMinor)` with `OVERPAYMENT_ERROR` (exact BigInt/Long integer math).
- Annual fee progress:
  - `swipe_count`: `activeSpendCountInCycle + annualFeeManualSwipes` vs `annualFeeTargetCount`
  - `spend_amount`: `activeSpendAmountInCycle` vs `annualFeeTargetMinor`
  - `cycle`: rolling 12-month window starting at `annualFeeCycleStart` (default Jan 1 of current year if blank).

---

## 3. Billing Cycle & Grace-Period ("今天刷哪张最划算") Engine
- **Month-End Clamping**: Day `31` in Feb -> `28` (common year) or `29` (leap year); in Apr/Jun/Sep/Nov -> `30`.
- **Cycle Dates for `today`**:
  - If `today.day <= clampedBillingDay(todayYm)` -> next statement date is this month's clamped `billingDay`; else next month's clamped `billingDay`.
  - For any statement date in `stmtYm`, its due date is `clamp(stmtYm + 1 month, dueDay)` if `dueDay < billingDay` (cross-month repayment window) else `clamp(stmtYm, dueDay)`.
- **Grace-Period Calculation ("今天刷哪张最长免息")**:
  - A purchase made on `today`:
    - If `today <= clampedBillingDay(todayYm)`: lands on THIS month's statement (`stmtYm = todayYm`) -> due date is `dueDate(todayYm)`.
    - If `today > clampedBillingDay(todayYm)`: lands on NEXT month's statement (`stmtYm = todayYm + 1 month`) -> due date is `dueDate(todayYm + 1 month)`! (This is why spending the day AFTER billing day gives the longest ~50-day grace period!)
  - `graceDays = diffDays(today, purchaseDueDate)`.
  - Rank all active non-archived cards by `graceDays DESC`, then `availableLimitMinor DESC`, showing exact `graceDays`, `statementDate`, and `dueDate`!

---

## 4. `.csbackup` Encrypted Backup Format (100% Desktop ↔ Android Parity)
Binary layout (streaming 64 KiB chunks, O(1) RAM):
1. `magic`: 8 ASCII bytes `"CSBACKUP"`
2. `headerLen`: 4-byte unsigned big-endian integer (`uint32BE`)
3. `headerBytes`: UTF-8 JSON:
   ```json
   {
     "v": 1,
     "appId": "io.github.suirinx.cardstep",
     "cipher": "aes-256-gcm",
     "compression": "gzip",
     "kdf": { "alg": "scrypt", "N": 16384, "r": 8, "p": 1, "dkLen": 32 },
     "saltB64": "<16 random bytes base64>",
     "ivB64": "<12 random bytes base64>",
     "createdAt": "<ISO-8601 UTC>"
   }
   ```
4. Key derivation:
   - `masterKey = scrypt(UTF8(passphrase), salt, N=16384, r=8, p=1, dkLen=32)`
   - `fileKey = HKDF-SHA256(ikm=masterKey, salt=salt, info=UTF8("cardstep-v1-csbackup-file-key"), length=32)`
5. AAD: `concat(magic, uint32BE(headerLen), headerBytes)`
6. `ciphertext || authTag(16B)` = `AES-256-GCM(key=fileKey, iv=iv, aad=aad, plaintext=gzip(sqliteFileBytes))`
7. Fail-closed verification: verify magic, header JSON, GCM tag, `PRAGMA integrity_check == 'ok'`, `PRAGMA foreign_key_check` empty, `PRAGMA user_version <= 1` on isolated temp file BEFORE swapping live DB!

---

## 5. Encrypted Cross-Device Sync Contract (WebDAV + LAN Wi-Fi)
- **Envelope (`CardStepSyncEnvelopeV1`, UTF-8 JSON)**:
  ```json
  {
    "schemaVersion": 1,
    "appId": "io.github.suirinx.cardstep",
    "deviceId": "<uuid>",
    "exportedAt": "<ISO-8601 UTC>",
    "cards": [ ... ],
    "statements": [ ... ],
    "transactions": [ ... ],
    "installments": [ ... ],
    "dismissals": [ ... ]
  }
  ```
- **Deterministic Merge Algorithm (100% Convergent, Zero Alias Complexity)**:
  - `credit_cards`, `card_statements`, `installment_plans`: keyed by `id` (and `(card_id, cycle_month)` for statements) -> **Last-Write-Wins by `(updated_at DESC, id ASC)`**, preserving `archived_at` / `status` cleanly.
  - `card_transactions`: immutable append-only union keyed by `id`; `updated_at` LWW only for note/category edits; reversals always win once present.
  - `reminder_dismissals`: set union keyed by `dedupe_key`.
  - Merge is associative, commutative, and idempotent (`merge(A, B) == merge(B, A)`).
- **Wire / WebDAV Encryption**:
  - Same binary envelope format as `.csbackup`, with magic `"CSSYNC01"` and HKDF `info = "cardstep-v1-sync-key"`.
  - **WebDAV**: stores single encrypted object `cardstep-sync-v1.enc` in user's chosen WebDAV URL (HTTPS required, `safeStorage` / Android Keystore encrypted password & sync passphrase, bounded retry on 423/503, pull-merge-push atomic flow).
  - **LAN Wi-Fi Direct**: Desktop starts ephemeral local HTTP server on LAN IP + random port with one-time 6-digit pairing code (displayed as QR + 6-digit code) expiring in 5 minutes; Android scans QR or enters host:port + 6-digit code -> exchanges `POST /api/sync/v1/exchange` with `CSSYNC01`-encrypted `CardStepSyncEnvelopeV1` (both sides merge atomically and return merged encrypted envelope!).

---

## 6. Security, Privacy & Quality Redlines
- **Privacy Mode & Canary `8362517`**: When Privacy Mode is ON, ZERO amounts, credit limits, last4 digits, card memos, or canary `8362517` may appear in views, modals, inputs, OS notifications, logs, or tray tooltips. Normal unlocked screenshots MUST remain allowed!
- **App Lock**: Local PIN (`scrypt` salted hash + exponential backoff after 5 failures) + optional Android BiometricPrompt; Android lock screen uses top-most `FailClosedLockDialog` (`SecureFlagPolicy.SecureOn` ONLY on lock dialog, `LocalAppLocked` gating all child dialogs).
- **Desktop Packaging**: 5/5 Electron Fuses (`RunAsNode=false`, `EnableCookieEncryption=true`, `EnableNodeOptionsEnvironmentVariable=false`, `EnableNodeCliInspectArguments=false`, `OnlyLoadAppFromAsar=true`), Setup uses `compression: maximum`, Portable uses `compression: normal` (fast launch), `smoke:packaged` + `zh-CN` & `en` Playwright E2E passing!
- **Android Packaging**: Zero-GMS, ABI Splits (`arm64-v8a` / `armeabi-v7a` / `universal`), 16 KB ELF64 aligned (`check-apk-16kb.py` 0 failures), Baseline Profile, Lint **0 Errors / 0 Warnings / 0 Hints**, ABI-aware Software Updates targeting `https://api.github.com/repos/suirinx/cardstep/releases/latest`!
