'use strict'

const fs = require('node:fs')
const path = require('node:path')

const KEEP_LOCALE_PAKS = new Set(['en-US.pak', 'zh-CN.pak', 'zh-TW.pak'])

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

function pruneLocales(appOutDir) {
  const localesDir = path.join(appOutDir, 'locales')
  if (!fs.existsSync(localesDir)) {
    console.log('[prune-locales] Skipped: locales directory not found')
    return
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

  const candidates =
    platform === 'darwin' || platform === 'mas'
      ? [path.join(appOutDir, `${productFilename}.app`)]
      : platform === 'win32'
        ? [path.join(appOutDir, `${executableName}.exe`), path.join(appOutDir, `${productFilename}.exe`)]
        : [path.join(appOutDir, executableName), path.join(appOutDir, productFilename.toLowerCase())]

  return candidates.find((candidate) => fs.existsSync(candidate)) || null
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
  const fuseConfig = {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: platform === 'darwin' && context.arch === 3 /* arm64 */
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
}

/**
 * electron-builder `afterPack` hook.
 * 1. Removes unused Chromium locale `.pak` files inside `<appOutDir>/locales/` (keeps en-US, zh-CN, zh-TW) while
 *    leaving runtime binaries, DLLs, ANGLE/SwiftShader, `icudtl.dat` and `resources.pak` untouched.
 * 2. Flips and reads back all 5 Electron security fuses on the packaged executable.
 */
module.exports = async function afterPack(context) {
  const appOutDir = context && context.appOutDir
  if (!appOutDir || typeof appOutDir !== 'string') {
    throw new Error('[prune-locales] Missing context.appOutDir')
  }

  pruneLocales(appOutDir)
  await applyElectronFuses(context)
}

module.exports.DESIRED_FUSES = DESIRED_FUSES
module.exports.KEEP_LOCALE_PAKS = KEEP_LOCALE_PAKS
module.exports.resolveElectronBinaryPath = resolveElectronBinaryPath
