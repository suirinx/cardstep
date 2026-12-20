# Privacy & Data Boundaries

**卡阶 · CardStep** is a **local-first** credit card manager for Windows, macOS, and Android. There is no account registration, no analytics, no telemetry, and no central server operated by the developers.

## 1. Local storage on your device

All card profiles, statements, transactions, installment plans, and reminder dismissals are stored locally in an SQLite database on your own device:

- **Windows**: `%APPDATA%\CardStep\` (or next to the executable / user data directory in portable mode). Enable Windows BitLocker or Device Encryption for full-disk encryption at rest.
- **macOS**: `~/Library/Application Support/CardStep/`. Enable FileVault for full-disk encryption at rest.
- **Android**: Private app-internal storage protected by Android's application sandbox and system file-based encryption.

No financial data leaves your device unless you explicitly export a backup or run sync.

## 2. Privacy mode & App lock

- **Privacy Mode**: Masks balances, credit limits, card last-four digits, memos, and sensitive figures across screens, dialogs, inputs, notifications, and tooltips.
- **App Lock (PIN & Biometrics)**: Protects access to the app using a salted, memory-hard hash (`scrypt`) of your PIN with exponential backoff after repeated failed attempts. Android also supports optional biometric unlock via the system biometric prompt. App lock controls access to the app UI and local IPC; it does not replace OS disk encryption.

## 3. Encrypted backups (`.csbackup`)

When you export a `.csbackup` file, CardStep compresses a snapshot of your ledger and encrypts it end-to-end with **AES-256-GCM** using a key derived from your passphrase (`scrypt` + `HKDF-SHA256`).

- Your passphrase is never stored or transmitted. If you lose the passphrase, the backup cannot be decrypted.
- Before restoring a backup, CardStep verifies the archive header, authentication tag, database integrity, and schema compatibility in an isolated temporary file before replacing your live ledger.

## 4. Optional cross-device sync (Windows, macOS & Android)

Cross-device sync is completely off by default. Every sync transport encrypts your full ledger payload end-to-end with **AES-256-GCM** (`scrypt` + `HKDF-SHA256`) before any bytes leave the app, and uses explicit **user-confirmed direct overwrite** (automatically creating a local pre-overwrite SQLite safety backup before pulling remote data):

- **Cloud drive file sync (Google Drive / OneDrive / iCloud Drive)**: Desktop reads and writes a single encrypted file (`<drive>/CardStepSync/cardstep-sync-v1.enc`) in your own local synced cloud-drive folder, and Android accesses the same file via Android's system document picker (Storage Access Framework). Your cloud drive only ever sees ciphertext, and CardStep never asks for cloud account credentials or OAuth tokens.
- **WebDAV sync**: Connects directly to an **HTTPS** WebDAV server you choose and control, storing the single encrypted file (`cardstep-sync-v1.enc`). Your WebDAV password and sync passphrase are stored locally using OS secure storage (Windows Credential / DPAPI or macOS Keychain via Electron `safeStorage` on desktop, Android Keystore on mobile).
- **LAN Wi-Fi direct sync**: Transfers an encrypted sync payload directly between your desktop and phone on your local Wi-Fi network. Desktop opens a short-lived local listener on a random port with a one-time 6-digit pairing code (also shown as a QR code) that expires after 5 minutes. The payload is encrypted end-to-end with the pairing code and never touches the internet.

## 5. Network access summary

CardStep makes network requests only for user-initiated or explicitly enabled features:

| Feature | Destination | Data sent |
| :--- | :--- | :--- |
| Software update check | `https://api.github.com/repos/suirinx/cardstep/releases/latest` (and GitHub release assets when downloading an update) | Standard HTTPS GET request only; zero ledger or device-identifying telemetry |
| Optional WebDAV sync | Your configured `https://` WebDAV URL | End-to-end encrypted `cardstep-sync-v1.enc` |
| Optional LAN sync | Your local Wi-Fi peer (`http://<lan-ip>:<port>`) | End-to-end encrypted sync payload protected by the one-time pairing code |

*(Cloud drive file sync performs local filesystem / Android SAF I/O only; file transport is handled entirely by your own cloud-drive client.)*

## 6. Deleting your data

Uninstalling the app and removing its local data folder (`%APPDATA%\CardStep\` on Windows, `~/Library/Application Support/CardStep/` on macOS, or clearing app data on Android) permanently deletes all local records. If you used cloud drive or WebDAV sync, you can also delete `cardstep-sync-v1.enc` at any time.
