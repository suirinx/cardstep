'use strict'

const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const KEEP_LOCALE_PAKS = new Set(['en-US.pak', 'zh-CN.pak'])
const KEEP_MAC_LPROJS = new Set(['en.lproj', 'en_US.lproj', 'zh_CN.lproj', 'zh-Hans.lproj', 'Base.lproj'])
const MAC_ENTITLEMENTS_PATH = path.resolve(__dirname, '..', 'build', 'entitlements.mac.plist')

/**
 * Electron fuse hardening applied to the packaged executable (all 5 are required and read back).
 * - RunAsNode=false: the shipped binary cannot be used as a generic Node runtime via ELECTRON_RUN_AS_NODE.
 * - EnableCookieEncryption=true: on-disk cookie stores are encrypted with OS-level keys.
 * - EnableNodeOptionsEnvironmentVariable=false / EnableNodeCliInspectArguments=false: no NODE_OPTIONS or
 *   --inspect injection into the main process.
 * - OnlyLoadAppFromAsar=true: application code is only ever loaded from `resources/app.asar`.
 */
const DESIRED_FUSES = Object.freeze({
  RunAsNode: false,
  EnableCookieEncryption: true,
  EnableNodeOptionsEnvironmentVariable: false,
  EnableNodeCliInspectArguments: false,
  OnlyLoadAppFromAsar: true
})

function directorySizeBytes(dirPath) {
  let total = 0
  const stack = [dirPath]
  while (stack.length > 0) {
    const current = stack.pop()
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        stack.push(full)
      } else if (entry.isFile()) {
        total += fs.statSync(full).size
      }
    }
  }
  return total
}

function pruneWindowsLocales(appOutDir) {
  const localesDir = path.join(appOutDir, 'locales')
  if (!fs.existsSync(localesDir)) {
    console.log('[prune-locales] Skipped: locales directory not found')
    return { removedCount: 0, removedBytes: 0, keptFiles: [] }
  }

  const entries = fs.readdirSync(localesDir, { withFileTypes: true })
  let removedCount = 0
  let removedBytes = 0
  const keptFiles = []

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.pak')) {
      continue
    }
    const fullPath = path.join(localesDir, entry.name)
    if (KEEP_LOCALE_PAKS.has(entry.name)) {
      keptFiles.push(entry.name)
      continue
    }
    const stat = fs.statSync(fullPath)
    fs.unlinkSync(fullPath)
    removedCount += 1
    removedBytes += stat.size
  }

  for (const required of KEEP_LOCALE_PAKS) {
    if (!keptFiles.includes(required)) {
      throw new Error(`[prune-locales] Expected locale pack missing after prune: ${required}`)
    }
  }

  const savedMiB = (removedBytes / (1024 * 1024)).toFixed(2)
  console.log(
    `[prune-locales] Removed ${removedCount} unused locale packs (${savedMiB} MiB saved); kept: ${keptFiles.sort().join(', ')}`
  )
  return { removedCount, removedBytes, keptFiles: keptFiles.sort() }
}

function resolveMacAppBundlePath(context) {
  const appOutDir = context.appOutDir
  const packager = context.packager || {}
  const appInfo = packager.appInfo || {}
  const productFilename = appInfo.productFilename || 'CardStep'
  const direct = path.join(appOutDir, `${productFilename}.app`)
  if (fs.existsSync(direct)) {
    return direct
  }
  if (fs.existsSync(appOutDir)) {
    for (const entry of fs.readdirSync(appOutDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.endsWith('.app')) {
        return path.join(appOutDir, entry.name)
      }
    }
  }
  return null
}

function pruneMacLprojDir(resourcesDir, requireEnAndZh) {
  if (!fs.existsSync(resourcesDir)) {
    return { exists: false, removedCount: 0, removedBytes: 0, kept: [] }
  }

  const entries = fs.readdirSync(resourcesDir, { withFileTypes: true })
  let removedCount = 0
  let removedBytes = 0
  const kept = []
  let sawAnyLproj = false

  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith('.lproj')) {
      continue
    }
    sawAnyLproj = true
    const fullPath = path.join(resourcesDir, entry.name)
    if (KEEP_MAC_LPROJS.has(entry.name)) {
      kept.push(entry.name)
      continue
    }
    removedBytes += directorySizeBytes(fullPath)
    fs.rmSync(fullPath, { recursive: true, force: true })
    removedCount += 1
  }

  if (requireEnAndZh && sawAnyLproj) {
    const hasEn = kept.includes('en.lproj') || kept.includes('en_US.lproj')
    const hasZh = kept.includes('zh_CN.lproj') || kept.includes('zh-Hans.lproj')
    if (!hasEn || !hasZh) {
      throw new Error(
        `[prune-locales] Expected en and zh-CN .lproj directories missing in ${resourcesDir}; kept: ${kept.join(', ')}`
      )
    }
  }

  return { exists: true, removedCount, removedBytes, kept: kept.sort() }
}

function pruneMacLocales(context) {
  const appBundlePath = typeof context === 'string' ? context : resolveMacAppBundlePath(context)
  if (!appBundlePath || !fs.existsSync(appBundlePath)) {
    throw new Error('[prune-locales] macOS .app bundle not found in appOutDir')
  }

  const frameworkResourcesDir = path.join(
    appBundlePath,
    'Contents',
    'Frameworks',
    'Electron Framework.framework',
    'Versions',
    'A',
    'Resources'
  )
  const appResourcesDir = path.join(appBundlePath, 'Contents', 'Resources')

  const fwResult = pruneMacLprojDir(frameworkResourcesDir, true)
  const appResult = pruneMacLprojDir(appResourcesDir, false)

  if (!fwResult.exists && !appResult.exists) {
    throw new Error(`[prune-locales] Neither Electron Framework nor App Resources found in ${appBundlePath}`)
  }

  const removedCount = fwResult.removedCount + appResult.removedCount
  const removedBytes = fwResult.removedBytes + appResult.removedBytes
  const savedMiB = (removedBytes / (1024 * 1024)).toFixed(2)
  console.log(
    `[prune-locales] macOS removed ${removedCount} unused .lproj directories (${savedMiB} MiB saved); ` +
      `framework kept: [${fwResult.kept.join(', ')}], app kept: [${appResult.kept.join(', ')}]`
  )
  return { removedCount, removedBytes, frameworkKept: fwResult.kept, appKept: appResult.kept }
}

function loadFusesModule() {
  try {
    return require('@electron/fuses')
  } catch {
    return null
  }
}

function resolveElectronBinaryPath(context) {
  const appOutDir = context.appOutDir
  const platform = context.electronPlatformName || process.platform
  const packager = context.packager || {}
  const appInfo = packager.appInfo || {}
  const productFilename = appInfo.productFilename || 'CardStep'
  const executableName =
    (packager.platformSpecificBuildOptions && packager.platformSpecificBuildOptions.executableName) ||
    (packager.config && packager.config.executableName) ||
    productFilename

  if (platform === 'darwin' || platform === 'mas') {
    return resolveMacAppBundlePath(context)
  }

  const candidates =
    platform === 'win32'
      ? [path.join(appOutDir, `${executableName}.exe`), path.join(appOutDir, `${productFilename}.exe`)]
      : [path.join(appOutDir, executableName), path.join(appOutDir, productFilename.toLowerCase())]

  return candidates.find((candidate) => fs.existsSync(candidate)) || null
}

function sealAndVerifyDarwinBundle(appBundlePath) {
  if (process.platform !== 'darwin') {
    return
  }
  if (!fs.existsSync(MAC_ENTITLEMENTS_PATH)) {
    throw new Error(`[mac-bundle] Missing entitlements plist: ${MAC_ENTITLEMENTS_PATH}`)
  }
  // Re-seal the complete .app bundle ad-hoc after .lproj pruning and fuse flipping so both
  // arm64 and x64 bundles carry entitlements.mac.plist and pass strict --deep verification.
  execFileSync(
    'codesign',
    ['--force', '--deep', '--sign', '-', '--entitlements', MAC_ENTITLEMENTS_PATH, appBundlePath],
    { stdio: 'inherit' }
  )
  execFileSync('codesign', ['--verify', '--deep', '--strict', appBundlePath], { stdio: 'inherit' })
  console.log(
    `[mac-bundle] Applied ${path.basename(MAC_ENTITLEMENTS_PATH)} and verified --deep --strict on ${path.basename(appBundlePath)}`
  )
}

async function applyElectronFuses(context) {
  const fusesModule = loadFusesModule()
  if (!fusesModule || typeof fusesModule.flipFuses !== 'function') {
    throw new Error(
      '[electron-fuses] Required @electron/fuses package is missing or invalid; refusing to package an unhardened binary'
    )
  }

  const binaryPath = resolveElectronBinaryPath(context)
  if (!binaryPath) {
    throw new Error('[electron-fuses] Packaged Electron executable not found in appOutDir')
  }

  const { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options } = fusesModule
  if (typeof getCurrentFuseWire !== 'function') {
    throw new Error('[electron-fuses] @electron/fuses.getCurrentFuseWire is required for strict fuse verification')
  }
  const platform = context.electronPlatformName || process.platform
  const isDarwinBundle =
    process.platform === 'darwin' && (platform === 'darwin' || platform === 'mas')
  const fuseConfig = {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: isDarwinBundle
  }
  for (const [name, value] of Object.entries(DESIRED_FUSES)) {
    if (FuseV1Options[name] === undefined) {
      throw new Error(`[electron-fuses] Unknown fuse option in @electron/fuses: ${name}`)
    }
    fuseConfig[FuseV1Options[name]] = value
  }

  await flipFuses(binaryPath, fuseConfig)

  // Read back and fail loudly if any requested fuse did not stick.
  const wire = await getCurrentFuseWire(binaryPath)
  const ENABLE = 49 // '1'
  const DISABLE = 48 // '0'
  const mismatched = []
  for (const [name, value] of Object.entries(DESIRED_FUSES)) {
    const state = wire[FuseV1Options[name]]
    if (state !== (value ? ENABLE : DISABLE)) {
      mismatched.push(name)
    }
  }
  if (mismatched.length > 0) {
    throw new Error(`[electron-fuses] Fuse verification failed for: ${mismatched.join(', ')}`)
  }

  console.log(
    `[electron-fuses] Applied and verified 5/5 on ${path.basename(binaryPath)}: ${Object.entries(DESIRED_FUSES)
      .map(([name, value]) => `${name}=${value}`)
      .join(', ')}`
  )

  if (isDarwinBundle) {
    sealAndVerifyDarwinBundle(binaryPath)
  }
}

/**
 * electron-builder `afterPack` hook.
 * 1. Windows/Linux: keeps only `en-US.pak` and `zh-CN.pak` inside `<appOutDir>/locales/`.
 *    macOS: keeps only `en.lproj`, `en_US.lproj`, `zh_CN.lproj`, `zh-Hans.lproj`, `Base.lproj`
 *    under `Electron Framework.framework/Versions/A/Resources/` and `Contents/Resources/`.
 * 2. Flips and reads back all 5 Electron security fuses on the packaged executable or `.app` bundle.
 */
module.exports = async function afterPack(context) {
  const appOutDir = context && context.appOutDir
  if (!appOutDir || typeof appOutDir !== 'string') {
    throw new Error('[prune-locales] Missing context.appOutDir')
  }

  const platform = context.electronPlatformName || process.platform
  if (platform === 'darwin' || platform === 'mas') {
    pruneMacLocales(context)
  } else {
    pruneWindowsLocales(appOutDir)
  }
  await applyElectronFuses(context)
}

module.exports.DESIRED_FUSES = DESIRED_FUSES
module.exports.KEEP_LOCALE_PAKS = KEEP_LOCALE_PAKS
module.exports.KEEP_MAC_LPROJS = KEEP_MAC_LPROJS
module.exports.MAC_ENTITLEMENTS_PATH = MAC_ENTITLEMENTS_PATH
module.exports.pruneLocales = pruneWindowsLocales
module.exports.pruneWindowsLocales = pruneWindowsLocales
module.exports.pruneMacLocales = pruneMacLocales
module.exports.resolveElectronBinaryPath = resolveElectronBinaryPath
module.exports.sealAndVerifyDarwinBundle = sealAndVerifyDarwinBundle
module.exports.applyElectronFuses = applyElectronFuses
