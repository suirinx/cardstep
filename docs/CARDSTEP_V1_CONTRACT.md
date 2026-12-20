# 卡阶 · CardStep v1.0 Canonical Cross-Platform Contract

> Single source of truth shared by `desktop/` (Windows & macOS Electron 45 + `node:sqlite`) and `android/` (Kotlin + Jetpack Compose Material 3).
> All platforms MUST follow this contract verbatim so `.csbackup` backups and Cloud Drive / WebDAV / LAN encrypted sync interoperate 100% identically.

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
   - Unified minimum passphrase length: **`>= 6` characters** (enforced consistently across `.csbackup` export, Cloud Drive sync, and WebDAV sync on both Desktop and Android).
   - `masterKey = scrypt(UTF8(passphrase), salt, N=16384, r=8, p=1, dkLen=32)`
   - `fileKey = HKDF-SHA256(ikm=masterKey, salt=salt, info=UTF8("cardstep-v1-csbackup-file-key"), length=32)`
5. AAD: `concat(magic, uint32BE(headerLen), headerBytes)`
6. `ciphertext || authTag(16B)` = `AES-256-GCM(key=fileKey, iv=iv, aad=aad, plaintext=gzip(sqliteFileBytes))`
7. Fail-closed verification: verify magic, header JSON, GCM tag, `PRAGMA integrity_check == 'ok'`, `PRAGMA foreign_key_check` empty, `PRAGMA user_version <= 1` on isolated temp file BEFORE swapping live DB!

---

## 5. Encrypted Cross-Device Sync Contract (Cloud Drive File Sync + WebDAV + LAN Wi-Fi)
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
- **Wire & File Encryption (`CSSYNC01`)**:
  - Same binary envelope layout as `.csbackup` (streaming-safe `AES-256-GCM`, gzip-compressed UTF-8 `CardStepSyncEnvelopeV1`), with magic `"CSSYNC01"` and HKDF `info = "cardstep-v1-sync-key"` (`scrypt` `N=16384, r=8, p=1, dkLen=32`).
  - Unified minimum passphrase length: **`>= 6` characters** across Cloud Drive sync, WebDAV sync, and `.csbackup` export on both Desktop and Android.
  - Canonical encrypted sync object filename across Cloud Drive and WebDAV: `cardstep-sync-v1.enc`.
- **Locked Direct Overwrite Sync Mode (ALL Transports: Cloud Drive, WebDAV, LAN Wi-Fi)**:
  - Every cross-device sync transfer uses an explicit, user-confirmed **direct overwrite** model (zero hidden background merges):
  - **`push_overwrite`**: Encrypts the full local `CardStepSyncEnvelopeV1` (`CSSYNC01`) and overwrites the remote sync file (or pushes to the paired LAN peer) ONLY after explicit user confirmation (`confirmOverwrite === true`; fail-closed with `OVERWRITE_CONFIRMATION_REQUIRED` when unconfirmed).
  - **`pull_overwrite`**:
    1. Fetches, decrypts, and validates the remote `CSSYNC01` envelope before touching local state.
    2. Requires mandatory user confirmation (`confirmOverwrite === true`); MUST fail closed with `OVERWRITE_CONFIRMATION_REQUIRED` if unconfirmed.
    3. Automatically creates a local pre-overwrite SQLite safety backup of the live ledger before applying changes.
    4. Atomically replaces all 5 ledger tables (`credit_cards`, `card_statements`, `card_transactions`, `installment_plans`, `reminder_dismissals`) inside a single FK-safe transaction (clearing children before parents, inserting parents before children, and verifying `PRAGMA foreign_key_check` is empty before committing).
- **Supported Transports**:
  - **Cloud Drive File Sync (`Google Drive` / `OneDrive` / `iCloud Drive`)**:
    - **Desktop (Windows & macOS)**: Targets `<drive>/CardStepSync/cardstep-sync-v1.enc` inside the user's local synced cloud-drive directory (auto-detected or user-selected), writing atomically via temporary file + rename. Zero third-party OAuth tokens or cloud SDKs are required; the OS cloud-drive client syncs the ciphertext file.
    - **Android**: Uses Android Storage Access Framework (SAF) with persistable URI permissions; bound SAF folder trees (`ACTION_OPEN_DOCUMENT_TREE`) resolve or create `CardStepSync/cardstep-sync-v1.enc` matching Desktop's exact layout (and direct single-document SAF bindings target the exact same `CSSYNC01`-encrypted `cardstep-sync-v1.enc` file in Google Drive, OneDrive, or any compatible system document provider).
  - **WebDAV**: Stores the single `CSSYNC01`-encrypted `cardstep-sync-v1.enc` object at the user's chosen HTTPS WebDAV URL (`safeStorage` on Windows/macOS and Android Keystore on mobile for credentials & passphrase; bounded retry on HTTP 423/503; explicit `push_overwrite` / `pull_overwrite`).
  - **LAN Wi-Fi Direct**: Desktop starts an ephemeral local HTTP server on LAN IP + random port with a one-time 6-digit pairing code (displayed as QR + 6-digit code) expiring in 5 minutes; Android scans QR or enters `host:port` + 6-digit code to run explicit `push_overwrite` or `pull_overwrite` with `CSSYNC01`-encrypted `CardStepSyncEnvelopeV1`, enforcing confirmation and automatic pre-overwrite local SQLite backup on the receiving device.

---

## 6. Security, Privacy & Quality Redlines
- **Privacy Mode & Canary `8362517`**: When Privacy Mode is ON, ZERO amounts, credit limits, last4 digits, card memos, or canary `8362517` may appear in views, modals, inputs, OS notifications, logs, or tray tooltips. Normal unlocked screenshots MUST remain allowed!
- **App Lock**: Local PIN (`scrypt` salted hash + exponential backoff after 5 failures) + optional Android BiometricPrompt; Android lock screen uses top-most `FailClosedLockDialog` (`SecureFlagPolicy.SecureOn` ONLY on lock dialog, `LocalAppLocked` gating all child dialogs).
- **Desktop Packaging (Windows & macOS)**:
  - **Electron Fuses (5/5)**: `RunAsNode=false`, `EnableCookieEncryption=true`, `EnableNodeOptionsEnvironmentVariable=false`, `EnableNodeCliInspectArguments=false`, `OnlyLoadAppFromAsar=true`, applied and read back via `@electron/fuses` on both Windows `.exe` and macOS `.app` bundles.
  - **Windows (x64)**: NSIS Setup (`compression: maximum`) + Portable (`compression: normal` for fast launch), locale pruning keeping ONLY `en-US.pak` and `zh-CN.pak`, `analyze:bundle` verifying 0 `.icns` inside `app.asar`, plus `smoke:packaged` and `zh-CN`/`en` Playwright E2E passing.
  - **macOS (`arm64` & `x64`)**: Packaged strictly on GitHub Actions `macos-latest` CI as `CardStep-1.0.0-mac-arm64.dmg` (Apple Silicon) and `CardStep-1.0.0-mac-x64.dmg` (Intel), with 11-chunk `desktop/resources/icon.icns` (excluded from `app.asar`), unused `.lproj` pruning (keeping `en`/`en_US`/`zh_CN`/`zh-Hans`/`Base`), 5/5 Electron Fuses read-back verification, and minimal `desktop/build/entitlements.mac.plist` (`allow-jit`, `network.client`, `network.server`) applied via ad-hoc bundle seal in `afterPack` (`prune-locales.cjs`) with strict `--deep --strict` verification on both `arm64` and `x64` `.app` bundles.
- **Android Packaging**: Zero-GMS, ABI Splits (`arm64-v8a` / `armeabi-v7a` / `universal`), 16 KB ELF64 aligned (`check-apk-16kb.py` 0 failures), Baseline Profile, Lint **0 Errors / 0 Warnings / 0 Hints**, ABI-aware Software Updates targeting `https://api.github.com/repos/suirinx/cardstep/releases/latest`!
