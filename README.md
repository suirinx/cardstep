<div align="center">

<img src="./docs/assets/cardstep-master.svg" alt="CardStep" width="80" height="80" />

# CardStep

**Know which card to swipe today, and never miss a payment or annual-fee goal.**

[![Release](https://img.shields.io/github/v/release/suirinx/cardstep?style=flat-square&color=d6b872&label=Release)](https://github.com/suirinx/cardstep/releases/latest)
[![Desktop CI](https://img.shields.io/github/actions/workflow/status/suirinx/cardstep/ci.yml?branch=main&style=flat-square&label=Desktop%20CI)](https://github.com/suirinx/cardstep/actions/workflows/ci.yml)
[![Android CI](https://img.shields.io/github/actions/workflow/status/suirinx/cardstep/android-ci.yml?branch=main&style=flat-square&label=Android%20CI)](https://github.com/suirinx/cardstep/actions/workflows/android-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-b89242?style=flat-square)](./LICENSE)
[![Privacy: Local-First](https://img.shields.io/badge/Privacy-Local--First-0e1214?style=flat-square)](./PRIVACY.md)

**[Highlights](#why-cardstep) · [Screenshots](#desktop-showcase) · [Downloads](#downloads-and-updates) · [What's new](./CHANGELOG.md) · [简体中文](./README.zh-CN.md)**

<br />

<img src="./docs/screenshots/desktop-overview-en.png" alt="CardStep overview" width="100%" />

</div>

## Keep every credit card calm, clear, and predictable

Once you carry two or three credit cards, the mental math sneaks up on you: different statement dates, shifting due dates, leftover installment terms, and annual-fee waiver rules scattered across banking apps.

**CardStep** puts all of them into one quiet, offline-first workspace across **Windows, macOS, and Android** — no sign-up, no developer cloud, no subscriptions, and a compact **~2 MB** Android app.

### Why CardStep

| Feature | What it solves for you |
| :--- | :--- |
| **Today's Best Card** | Ranks every active card by **longest interest-free grace period today** alongside available limit, exact statement date, and due date so you know which card to reach for before you pay. |
| **Cycle & Due Countdown** | Automatically calculates upcoming statement and due dates (including month-end clamping) with configurable advance reminders and a dismissible home alert banner. |
| **Immutable Ledger & Statements** | Log spending, refunds, fees, interest, and repayments; match payments to monthly statements with **overpayment protection** and non-destructive **reversals** so your audit trail stays clean. |
| **Installment Plans** | Track total principal, completed vs. remaining terms, monthly fees, and next-month installment burden across all cards at a glance. |
| **Annual-Fee Waiver Tracker** | Monitor **swipe-count** or **spend-amount** fee-waiver progress over each rolling cycle so an avoidable annual fee never catches you off guard. |
| **Multi-Currency Ready** | Keep `USD`, `CNY`, `HKD`, `EUR`, `GBP`, and `JPY` cards cleanly separated by currency without muddled estimates. |
| **Privacy Mode & App Lock** | Mask balances, limits, card last-four digits, and memos in one click; protect access with a local PIN (plus optional fingerprint/face unlock on Android). |
| **Encrypted Cloud, WebDAV & Wi-Fi Sync** | Export passphrase-encrypted `.csbackup` files, or sync across Windows, macOS, and Android using your own **Google Drive, OneDrive, or iCloud Drive** folder, **HTTPS WebDAV**, or **local Wi-Fi QR pairing** — end-to-end encrypted (`AES-256-GCM`), with clear user-confirmed overwrite and an automatic local safety backup before pulling. |

---

### Desktop showcase

<table>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-cards-en.png" alt="Cards & annual-fee waivers" /><br /><sub>Cards, utilization & annual-fee waiver progress</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-ledger-en.png" alt="Monthly statements & ledger" /><br /><sub>Monthly statements & immutable transaction ledger</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-installments-en.png" alt="Installment plans" /><br /><sub>Installment principal, terms & monthly burden</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-sync-en.png" alt="Encrypted cloud sync" /><br /><sub>Google Drive / OneDrive / iCloud Drive & WebDAV encrypted sync</sub></td>
  </tr>
</table>

### Android companion

Native Kotlin & Jetpack Compose (~2 MB APK, zero tracking, works 100% offline).

<table>
  <tr>
    <td align="center" width="33%"><img src="./docs/screenshots/android-overview-en.png" alt="Android overview" /><br /><sub>Overview & today's best card</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-cards-en.png" alt="Android cards" /><br /><sub>Cards & annual-fee waivers</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-ledger-en.png" alt="Android ledger" /><br /><sub>Statements & transaction ledger</sub></td>
  </tr>
</table>

---

## Local-first by design

Windows, macOS, and Android all work completely offline with no account required. Your records stay on your own device by default; cloud folder sync, WebDAV, LAN pairing, and release update checks are strictly opt-in and under your control. Read the [privacy guide](./PRIVACY.md) for exact data boundaries.

## Downloads and updates

All releases and `SHA256SUMS.txt` checksums are published on the [GitHub Releases page](https://github.com/suirinx/cardstep/releases/latest).

| Package | Filename | Platform | Notes |
| :--- | :--- | :--- | :--- |
| **Windows Installer** | `CardStep-Setup-1.0.0.exe` | Windows 10 / 11 (x64) | Standard installation wizard |
| **Windows Portable** | `CardStep-1.0.0-portable.exe` | Windows 10 / 11 (x64) | Single executable ready to run without installation |
| **macOS Apple Silicon** | `CardStep-1.0.0-mac-arm64.dmg` | macOS (M1 / M2 / M3 / M4) | Disk image for Apple Silicon Macs |
| **macOS Intel** | `CardStep-1.0.0-mac-x64.dmg` | macOS (Intel x64) | Disk image for Intel Macs |
| **Android 64-bit APK (Recommended)** | `CardStep-Android-1.0.0-arm64-v8a.apk` | Android 8.0+ (`arm64-v8a`) | ~2 MB compact build for modern 64-bit Android devices |
| **Android 32-bit APK** | `CardStep-Android-1.0.0-armeabi-v7a.apk` | Android 8.0+ (`armeabi-v7a`) | Build for older 32-bit ARM devices |
| **Android Universal APK** | `CardStep-Android-1.0.0.apk` | Android 8.0+ (Universal) | Fallback package covering both ARM architectures |

Open **Settings -> About & Updates** (or **Software Updates** on Android) at any time to check for new versions, read release notes, verify `SHA-256` checksums, and match the right package for your Windows, macOS, or Android device.

## Open source

CardStep is released under the [MIT License](./LICENSE). See [PRIVACY.md](./PRIVACY.md) for data-handling details and [CHANGELOG.md](./CHANGELOG.md) for version history.

<details>
<summary>Build from source</summary>

Requirements: Node.js 24 (for Desktop) and JDK 21 + Android SDK (for Android).

```powershell
# Desktop on Windows (NSIS installer + Portable executable)
npm --prefix desktop ci
npm --prefix desktop run typecheck
npm --prefix desktop run test
npm --prefix desktop run dist:win

# Android (split + universal release APKs)
Push-Location android
.\gradlew.bat lintDebug testDebugUnitTest assembleRelease
Pop-Location
```

```bash
# Desktop on macOS (Apple Silicon arm64 + Intel x64 DMGs)
npm --prefix desktop ci
npm --prefix desktop run typecheck
npm --prefix desktop run test
npm --prefix desktop run dist:mac
```

</details>
