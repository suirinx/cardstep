<div align="center">

<img src="./docs/assets/cardstep-master.svg" alt="卡阶 · CardStep" width="80" height="80" />

# 卡阶 · CardStep

今天刷哪张卡最划算，下一笔账单什么时候还，一眼看清。

[![版本](https://img.shields.io/github/v/release/suirinx/cardstep?style=flat-square&color=d6b872&label=%E7%89%88%E6%9C%AC)](https://github.com/suirinx/cardstep/releases/latest)
[![Desktop CI](https://img.shields.io/github/actions/workflow/status/suirinx/cardstep/ci.yml?branch=main&style=flat-square&label=Desktop%20CI)](https://github.com/suirinx/cardstep/actions/workflows/ci.yml)
[![Android CI](https://img.shields.io/github/actions/workflow/status/suirinx/cardstep/android-ci.yml?branch=main&style=flat-square&label=Android%20CI)](https://github.com/suirinx/cardstep/actions/workflows/android-ci.yml)
[![MIT 许可](https://img.shields.io/badge/%E8%AE%B8%E5%8F%AF-MIT-b89242?style=flat-square)](./LICENSE)
[![本地优先隐私](https://img.shields.io/badge/%E9%9A%90%E7%A7%81-%E6%9C%AC%E5%9C%B0%E4%BC%98%E5%85%88-0e1214?style=flat-square)](./PRIVACY.md)

**[下载安装](#下载与更新) · [更新记录](./CHANGELOG.md) · [English](./README.md)**

</div>

## 把多张信用卡的节奏收拢在一处

手上有几张信用卡时，账单日、还款日、分期期数和免年费条件往往散落在各个银行通知里。卡阶把这些信息整理进一套安静、克制、可完全离线使用的多端工具里，覆盖 **Windows、macOS 与 Android**：出门前看一眼今天刷哪张免息期最长，月底前提前收到还款提醒，不漏账也不多掏冤枉年费。

### 核心功能

- **账单周期与还款倒计时**：自动计算每张卡的出账日与还款日（含月末日期对齐），配合自定义提前天数提醒，临近还款一目了然。
- **今天刷哪张最划算**：实时比较名下卡片的当日最长免息天数与可用额度，清晰列出对应出账日与还款日，刷卡前心里有数。
- **流水与月度账单**：记录消费、退款、费用、利息与还款，支持按账单核对、无损冲正纠错以及防超额还款保护。
- **分期计划追踪**：清晰展示每笔分期的总本金、已还与剩余期数、月度手续费，方便统筹每月待还金额。
- **年费达标进度**：按刷卡次数、消费金额或固定年费追踪当前周期的免年费进度，不再临期手忙脚乱。
- **隐私模式与本地锁定**：一键遮蔽金额、额度、卡号后四位与备注；支持本地 PIN 锁，Android 端还可开启指纹或面容解锁。
- **加密备份与跨端同步**：换机前可导出由口令加密的 `.csbackup` 备份文件；需要 Windows、macOS 与 Android 跨设备协同时，可按需使用 **Google Drive、OneDrive 或 iCloud Drive** 网盘文件同步、自托管 **HTTPS WebDAV**，或**局域网 Wi-Fi 扫码直连**。全程端到端加密，并采用清晰的手动确认直覆模式——每次拉取覆盖前都会先自动为本地账本留存一份安全备份。

### 本地优先，无需注册

Windows、macOS 与 Android 均可独立离线运行，不强制联网，也没有开发者服务器收集数据。账本默认仅保存在你自己的设备上，具体数据边界请查阅[隐私说明](./PRIVACY.md)。

## 下载与更新

所有安装包及 `SHA256SUMS.txt` 校验文件均发布在 [GitHub Releases 发布页](https://github.com/suirinx/cardstep/releases/latest)。

| 版本 | 文件名 | 适用平台 | 说明 |
| :--- | :--- | :--- | :--- |
| **Windows 安装版** | `CardStep-Setup-1.0.0.exe` | Windows 10 / 11 (x64) | 标准安装向导 |
| **Windows 便携版** | `CardStep-1.0.0-portable.exe` | Windows 10 / 11 (x64) | 免安装单文件，解压即用 |
| **macOS Apple Silicon 版** | `CardStep-1.0.0-mac-arm64.dmg` | macOS（M1 / M2 / M3 / M4） | 面向 Apple Silicon 芯片 Mac 的磁盘映像 |
| **macOS Intel 版** | `CardStep-1.0.0-mac-x64.dmg` | macOS（Intel x64） | 面向 Intel 处理器 Mac 的磁盘映像 |
| **Android 64 位安装包（推荐）** | `CardStep-Android-1.0.0-arm64-v8a.apk` | Android 8.0+ (`arm64-v8a`) | 面向主流 64 位 Android 手机的精简包 |
| **Android 32 位安装包** | `CardStep-Android-1.0.0-armeabi-v7a.apk` | Android 8.0+ (`armeabi-v7a`) | 兼容较早的 32 位 ARM 设备 |
| **Android 通用安装包** | `CardStep-Android-1.0.0.apk` | Android 8.0+（通用） | 覆盖常见 ARM 架构的兜底安装包 |

随时可在设置中的「关于与更新」（Android 端为「软件更新」）查看更新记录、自动匹配架构并校验下载新版本。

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
