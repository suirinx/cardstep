# Changelog · 更新记录

All notable user-facing changes to **卡阶 · CardStep** are documented here.

## [1.0.0] - 2026-12-20

### 中文

卡阶 · CardStep 首个正式版本发布，覆盖 **Windows、macOS（Apple Silicon 与 Intel）及 Android**，专注清晰、克制的本地优先信用卡管理体验。

- **多平台本地优先体验**：提供 Windows 安装版与便携版、macOS（Apple Silicon `arm64` 与 Intel `x64`）磁盘映像，以及 Android 分架构与通用安装包，均可离线独立使用。
- **账单周期与还款倒计时**：自动按账单日、还款日与月末对齐规则计算本期/下期出账与还款节点，一目了然掌握即将到期的账单。
- **今天刷哪张最划算**：实时对比名下所有激活卡片的当日最长免息期与可用额度，清晰列出对应出账日与还款日，帮你在刷卡前快速做选择。
- **账单与流水台账**：支持消费、退款、费用、利息、还款与账单调整记录；支持冲正保留审计轨迹，并对指定账单还款进行防超额校验。
- **分期计划追踪**：统一记录各卡分期本金、期数、已还期数与月度手续费，随时掌握剩余待还压力。
- **年费达标进度**：按刷卡笔数、累计消费金额或固定年费追踪每个周期的免年费进度，避免临近结算才想起补刷。
- **隐私模式与本地锁定**：一键隐藏金额、额度、卡号后四位与备注；支持本地 PIN 锁（Android 端另支持生物识别解锁）。
- **加密备份与多通道直覆同步**：支持导出与校验恢复加密 `.csbackup` 备份；支持通过 **Google Drive、OneDrive、iCloud Drive** 网盘文件、自托管 **HTTPS WebDAV** 或**局域网 Wi-Fi 扫码直连**进行端到端加密同步，每次推送或拉取覆盖均需明确确认，并在拉取覆盖前自动留存本地安全备份。
- **还款提醒与软件更新**：支持按提前天数自定义还款提醒，并可在应用内查看更新说明、校验并下载新版本。

### English

First release of **CardStep** for **Windows, macOS (Apple Silicon & Intel), and Android** — a calm, local-first credit card manager.

- **Multi-platform offline-ready apps**: Ships for Windows (Setup & Portable), macOS (Apple Silicon `arm64` & Intel `x64` DMG), and Android (split & universal APKs), all working offline with no account required.
- **Billing cycle & due-date countdown**: Automatically tracks statement and due dates with proper month-end clamping so upcoming payments are always clear.
- **Today's best card**: Ranks active cards by today's longest interest-free grace period and available credit limit, showing exact statement and due dates before you swipe.
- **Ledger & monthly statements**: Record spending, refunds, fees, interest, repayments, and statement adjustments with non-destructive reversals and overpayment protection.
- **Installment tracking**: Keep tabs on installment principal, remaining terms, and monthly fees across every card.
- **Annual-fee waiver progress**: Monitor swipe-count, spend-threshold, or fixed annual fee targets across each rolling cycle.
- **Privacy mode & app lock**: Hide balances, limits, last-four digits, and memos with one click, backed by a local PIN lock (plus optional biometric unlock on Android).
- **Encrypted backup & direct-overwrite sync**: Export and verify `.csbackup` encrypted backups, or sync end-to-end across Windows, macOS, and Android via **Google Drive, OneDrive, or iCloud Drive** synced files, your own **HTTPS WebDAV** server, or **local Wi-Fi** pairing — always requiring explicit confirmation and saving an automatic local safety backup before pulling remote changes.
- **Payment reminders & updates**: Configurable advance due-date reminders and built-in release update checks across desktop and mobile.
