<div align="center">

<img src="./docs/assets/cardstep-master.svg" alt="CardStep" width="80" height="80" />

# CardStep

Know which card to swipe today, and never miss a statement or annual-fee goal.

[![Release](https://img.shields.io/github/v/release/suirinx/cardstep?style=flat-square&color=d6b872&label=Release)](https://github.com/suirinx/cardstep/releases/latest)
[![Desktop CI](https://img.shields.io/github/actions/workflow/status/suirinx/cardstep/ci.yml?branch=main&style=flat-square&label=Desktop%20CI)](https://github.com/suirinx/cardstep/actions/workflows/ci.yml)
[![Android CI](https://img.shields.io/github/actions/workflow/status/suirinx/cardstep/android-ci.yml?branch=main&style=flat-square&label=Android%20CI)](https://github.com/suirinx/cardstep/actions/workflows/android-ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-b89242?style=flat-square)](./LICENSE)
[![Privacy: Local-First](https://img.shields.io/badge/Privacy-Local--First-0e1214?style=flat-square)](./PRIVACY.md)

**[Downloads](#downloads-and-updates) · [What's new](./CHANGELOG.md) · [简体中文](./README.zh-CN.md)**

</div>

## Keep every card calm and predictable

Managing several credit cards usually means juggling different statement days, due dates, installment schedules, and annual-fee rules. CardStep brings them into one quiet, offline-ready place across **Windows, macOS, and Android** so you always know what is due next and which card gives you the longest grace period today.

### What CardStep helps you do

- **Billing cycle & due-date countdown**: Track statement and repayment dates across all your cards, including month-end date clamping and upcoming payment reminders.
- **Today's best card**: See which card offers the longest interest-free grace period for a purchase made today, ranked alongside available credit limit, statement date, and due date.
- **Ledger & monthly statements**: Log spending, refunds, fees, interest, and repayments, reconcile monthly statements, reverse mistakes without losing history, and prevent accidental overpayments.
- **Installment plans**: Follow active installment principal, completed vs. remaining terms, and monthly fees alongside your regular bills.
- **Annual-fee waiver progress**: Track swipe-count or spend-amount waiver targets over each card's cycle so you never get surprised by an avoidable fee.
- **Privacy mode & PIN lock**: Mask balances, limits, card last-four digits, and notes in one click, and guard access with a local PIN (plus optional biometric unlock on Android).
- **Encrypted backup & cross-device sync**: Export passphrase-encrypted `.csbackup` files before switching devices, or keep Windows, macOS, and Android in sync via your own **Google Drive, OneDrive, or iCloud Drive** folder, an **HTTPS WebDAV** server, or **direct local Wi-Fi** pairing. Every sync is end-to-end encrypted and uses clear, user-confirmed push/pull overwrite with an automatic local safety backup taken before pulling remote data.

### Local-first by design

Windows, macOS, and Android all work completely offline with no account required. Your records stay on your own device by default, and optional sync or update checks are always under your control. Read the [privacy guide](./PRIVACY.md) for the exact data boundaries.

## Downloads and updates

All releases and `SHA256SUMS.txt` checksums are published on the [GitHub Releases page](https://github.com/suirinx/cardstep/releases/latest).

| Package | Filename | Platform | Notes |
| :--- | :--- | :--- | :--- |
| **Windows Installer** | `CardStep-Setup-1.0.0.exe` | Windows 10 / 11 (x64) | Standard installation wizard |
| **Windows Portable** | `CardStep-1.0.0-portable.exe` | Windows 10 / 11 (x64) | Single executable ready to run without installation |
| **macOS Apple Silicon** | `CardStep-1.0.0-mac-arm64.dmg` | macOS (M1 / M2 / M3 / M4) | Disk image for Apple Silicon Macs |
| **macOS Intel** | `CardStep-1.0.0-mac-x64.dmg` | macOS (Intel x64) | Disk image for Intel Macs |
| **Android 64-bit APK (Recommended)** | `CardStep-Android-1.0.0-arm64-v8a.apk` | Android 8.0+ (`arm64-v8a`) | Compact build for modern 64-bit Android devices |
| **Android 32-bit APK** | `CardStep-Android-1.0.0-armeabi-v7a.apk` | Android 8.0+ (`armeabi-v7a`) | Build for older 32-bit ARM devices |
| **Android Universal APK** | `CardStep-Android-1.0.0.apk` | Android 8.0+ (Universal) | Fallback package covering both ARM architectures |

Open **Settings -> About & Updates** (or **Software Updates** on Android) at any time to check for new versions, read release notes, and match the right package for your device.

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
