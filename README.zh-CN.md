<div align="center">

<img src="./docs/assets/cardstep-master.svg" alt="卡阶 · CardStep" width="80" height="80" />

# 卡阶 · CardStep

**今天刷哪张卡免息期最长、下笔账单何时到期、年费还差几笔达标，一眼看清。**

[![版本](https://img.shields.io/github/v/release/suirinx/cardstep?style=flat-square&color=d6b872&label=%E7%89%88%E6%9C%AC)](https://github.com/suirinx/cardstep/releases/latest)
[![Desktop CI](https://img.shields.io/github/actions/workflow/status/suirinx/cardstep/ci.yml?branch=main&style=flat-square&label=Desktop%20CI)](https://github.com/suirinx/cardstep/actions/workflows/ci.yml)
[![Android CI](https://img.shields.io/github/actions/workflow/status/suirinx/cardstep/android-ci.yml?branch=main&style=flat-square&label=Android%20CI)](https://github.com/suirinx/cardstep/actions/workflows/android-ci.yml)
[![MIT 许可](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-b89242?style=flat-square)](./LICENSE)
[![本地优先隐私](https://img.shields.io/badge/%E9%9A%90%E7%A7%81-%E6%9C%AC%E5%9C%B0%E4%BC%98%E5%85%88-0e1214?style=flat-square)](./PRIVACY.md)

**[核心亮点](#为什么用卡阶) · [界面预览](#桌面端界面) · [下载安装](#下载与更新) · [更新记录](./CHANGELOG.md) · [English](./README.md)**

<br />

<img src="./docs/screenshots/desktop-overview-zh.png" alt="卡阶总览界面" width="100%" />

</div>

## 把多张信用卡的节奏，收拢进一处安静的本地账本

手上有两三张以上信用卡时，各种细节很容易让人漏算：不同的账单日和还款日、还没还完的消费分期、以及散落在各家银行 App 里的年费刷免门槛。

**卡阶 · CardStep** 把这些琐碎信息整理成一套安静、克制、完全离线可用的多端工具，覆盖 **Windows、macOS 与 Android**——无需注册账号、不依赖开发者服务器、无订阅收费，Android 安装包仅 **约 2 MB**。

### 为什么用卡阶

| 亮点功能 | 帮你解决什么问题 |
| :--- | :--- |
| **今天刷哪张最划算** | 实时对比名下所有在用卡片的**当日最长免息天数**与可用额度，清晰列出对应入账日与最晚还款日，出门刷卡前一眼做出最优选择。 |
| **账单周期与还款倒计时** | 自动推算每张卡的下期账单日与还款日（支持月末日期自动对齐），配合可自定义的提前提醒与首页可关闭横幅，临期不漏还。 |
| **月度账单与不可变流水** | 清晰记录消费、退款、费用、利息与还款；支持关联月度账单核对，内置**防超额还款校验**与**无损冲正**，改错不留糊涂账。 |
| **分期计划进度追踪** | 统一汇总各张卡的分期本金、已还 / 剩余期数、月度手续费与下月分期负担，心中有数不超支。 |
| **年费刷免达标进度** | 按**刷卡笔数**或**累计消费金额**自动统计当前考核周期的免年费进度，不再临近扣年费才想起补刷。 |
| **多币种清晰隔离** | 原生支持 `CNY`、`USD`、`HKD`、`EUR`、`GBP`、`JPY` 多币种卡片，分币种汇总额度与已用比例，干净利落。 |
| **一键隐私遮罩与本地锁** | 公共场合一键隐藏金额、额度、卡号后四位与备注；支持本地 PIN 锁（Android 端另支持指纹 / 面容解锁）。 |
| **加密云盘、WebDAV 与局域网同步** | 支持口令加密的 `.csbackup` 备份；跨设备协同时可一键绑定本机 **Google Drive、OneDrive 或 iCloud Drive** 网盘目录，也可使用 **HTTPS WebDAV** 或**局域网 Wi-Fi 扫码直连**。全程端到端加密（`AES-256-GCM`），采用清晰的弹窗确认覆盖模式，拉取前自动留存本地安全备份。 |

---

### 桌面端界面

<table>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-cards-zh.png" alt="卡片管理与年费进度" /><br /><sub>卡片管理、额度占用与年费刷免进度</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-ledger-zh.png" alt="月度账单与流水台账" /><br /><sub>月度账单快照与不可变流水台账</sub></td>
  </tr>
  <tr>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-installments-zh.png" alt="分期管理" /><br /><sub>分期剩余本金、期数进度与下月负担</sub></td>
    <td align="center" width="50%"><img src="./docs/screenshots/desktop-sync-zh.png" alt="多端加密同步" /><br /><sub>Google Drive / OneDrive / iCloud Drive 与 WebDAV 加密同步</sub></td>
  </tr>
</table>

### Android 端界面

纯原生 Kotlin + Jetpack Compose 打造（安装包仅约 2 MB，零追踪，完全离线可用）。

<table>
  <tr>
    <td align="center" width="33%"><img src="./docs/screenshots/android-overview-zh.png" alt="Android 账期总览" /><br /><sub>额度总览与今天刷哪张最划算</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-cards-zh.png" alt="Android 卡片管理" /><br /><sub>多卡管理与年费刷免进度</sub></td>
    <td align="center" width="33%"><img src="./docs/screenshots/android-ledger-zh.png" alt="Android 账单与流水" /><br /><sub>交易流水与无损冲正</sub></td>
  </tr>
</table>

---

## 本地优先，无需注册

Windows、macOS 与 Android 均可独立离线运行，不强制联网，也没有开发者服务器收集数据。账本默认仅保存在你自己的设备上；网盘目录同步、WebDAV、局域网直连与应用内更新检查均为用户主动触发，具体数据边界请查阅[隐私说明](./PRIVACY.md)。

## 下载与更新

所有安装包及 `SHA256SUMS.txt` 校验文件均发布在 [GitHub Releases 发布页](https://github.com/suirinx/cardstep/releases/latest)。

| 版本 | 文件名 | 适用平台 | 说明 |
| :--- | :--- | :--- | :--- |
| **Windows 安装版** | `CardStep-Setup-1.0.0.exe` | Windows 10 / 11 (x64) | 标准安装向导 |
| **Windows 便携版** | `CardStep-1.0.0-portable.exe` | Windows 10 / 11 (x64) | 免安装单文件，解压即用 |
| **macOS Apple Silicon 版** | `CardStep-1.0.0-mac-arm64.dmg` | macOS（M1 / M2 / M3 / M4） | 面向 Apple Silicon 芯片 Mac 的磁盘映像 |
| **macOS Intel 版** | `CardStep-1.0.0-mac-x64.dmg` | macOS（Intel x64） | 面向 Intel 处理器 Mac 的磁盘映像 |
| **Android 64 位安装包（推荐）** | `CardStep-Android-1.0.0-arm64-v8a.apk` | Android 8.0+ (`arm64-v8a`) | 约 2 MB 精简包，推荐主流 64 位手机使用 |
| **Android 32 位安装包** | `CardStep-Android-1.0.0-armeabi-v7a.apk` | Android 8.0+ (`armeabi-v7a`) | 兼容较早的 32 位 ARM 设备 |
| **Android 通用安装包** | `CardStep-Android-1.0.0.apk` | Android 8.0+（通用） | 覆盖常见 ARM 架构的兜底安装包 |

随时可在设置中的「关于与更新」（Android 端为「软件更新」）查看更新记录、自动按 Windows / macOS / Android 架构匹配安装包，并在校验 `SHA-256` 后触发安装。

## 开源许可

项目采用 [MIT 许可](./LICENSE) 开源。可查阅[隐私说明](./PRIVACY.md)与[更新记录](./CHANGELOG.md)了解详情。

<details>
<summary>从源码构建</summary>

构建环境：Node.js 24（桌面端）与 JDK 21 + Android SDK（Android 端）。

```powershell
# Windows 桌面端（安装版与便携版）
npm --prefix desktop ci
npm --prefix desktop run typecheck
npm --prefix desktop run test
npm --prefix desktop run dist:win

# Android 端（分架构与通用发布包）
Push-Location android
.\gradlew.bat lintDebug testDebugUnitTest assembleRelease
Pop-Location
```

```bash
# macOS 桌面端（Apple Silicon arm64 与 Intel x64 DMG）
npm --prefix desktop ci
npm --prefix desktop run typecheck
npm --prefix desktop run test
npm --prefix desktop run dist:mac
```

</details>
