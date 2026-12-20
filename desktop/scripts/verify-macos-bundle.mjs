#!/usr/bin/env node
// Packaged macOS bundle verifier for CardStep (runs on macos-latest CI / Release, or dry-run with mock paths).
// Verifies BOTH arm64 and x64 .app bundles & .dmg images:
//   1. CardStep-<version>-mac-arm64.dmg and CardStep-<version>-mac-x64.dmg exist and are non-empty.
//   2. Both unpacked .app bundles pass 5/5 Electron Fuses read-back via @electron/fuses.
//   3. Unused .lproj directories are pruned in both Electron Framework and App Resources.
//   4. Each app.asar contains required entrypoints and ZERO .icns entries.
//   5. On darwin, both arm64 and x64 .app bundles pass strict --deep verification and carry
//      the expected minimal entitlements from desktop/build/entitlements.mac.plist.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { readAsarEntriesSync } from './analyze-bundle.mjs'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = path.resolve(__dirname, '..')
const { DESIRED_FUSES, KEEP_MAC_LPROJS } = require('./prune-locales.cjs')

const REQUIRED_ASAR_ENTRIES = [
  'out/main/index.js',
  'out/preload/index.js',
  'out/renderer/index.html'
]
const REQUIRED_MAC_ENTITLEMENTS = [
  'com.apple.security.cs.allow-jit',
  'com.apple.security.network.client',
  'com.apple.security.network.server'
]
const FORBIDDEN_MAC_ENTITLEMENTS = [
  'com.apple.security.cs.allow-unsigned-executable-memory',
  'com.apple.security.cs.disable-library-validation'
]

function parseCliArgs(argv) {
  let releaseDir = path.join(DESKTOP_DIR, 'release')
  let version = null
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--release-dir' && argv[i + 1]) {
      releaseDir = path.resolve(argv[++i])
    } else if (arg === '--version' && argv[i + 1]) {
      version = argv[++i]
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node scripts/verify-macos-bundle.mjs [--release-dir <path>] [--version <x.y.z>]')
      process.exit(0)
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }
  if (!version) {
    const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP_DIR, 'package.json'), 'utf8'))
    version = String(pkg.version).trim()
  }
  return { releaseDir, version }
}

function findArchAppBundle(releaseDir, candidates) {
  for (const rel of candidates) {
    const full = path.join(releaseDir, ...rel.split('/'))
    if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
      return full
    }
  }
  return null
}

function verifyLprojPruning(appPath, archLabel) {
  const fwDir = path.join(
    appPath,
    'Contents',
    'Frameworks',
    'Electron Framework.framework',
    'Versions',
    'A',
    'Resources'
  )
  const appResDir = path.join(appPath, 'Contents', 'Resources')

  if (!fs.existsSync(fwDir)) {
    throw new Error(`[verify-macos:${archLabel}] Missing Electron Framework Resources: ${fwDir}`)
  }

  for (const [label, dir, requireEnZh] of [
    ['framework', fwDir, true],
    ['app', appResDir, false]
  ]) {
    if (!fs.existsSync(dir)) continue
    const lprojs = fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && e.name.endsWith('.lproj'))
      .map((e) => e.name)
      .sort()
    const disallowed = lprojs.filter((name) => !KEEP_MAC_LPROJS.has(name))
    if (disallowed.length > 0) {
      throw new Error(
        `[verify-macos:${archLabel}] Disallowed .lproj directories remained in ${label}: ${disallowed.join(', ')}`
      )
    }
    if (requireEnZh) {
      const hasEn = lprojs.includes('en.lproj') || lprojs.includes('en_US.lproj')
      const hasZh = lprojs.includes('zh_CN.lproj') || lprojs.includes('zh-Hans.lproj')
      if (!hasEn || !hasZh) {
        throw new Error(
          `[verify-macos:${archLabel}] Required en and zh-CN .lproj missing in ${label}; found: [${lprojs.join(', ')}]`
        )
      }
    }
  }
}

async function verifyFuses(appPath, archLabel) {
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses')
  const wire = await getCurrentFuseWire(appPath)
  const ENABLE = 49
  const DISABLE = 48
  const bad = []
  for (const [name, expected] of Object.entries(DESIRED_FUSES)) {
    const actual = wire[FuseV1Options[name]]
    if (actual !== (expected ? ENABLE : DISABLE)) {
      bad.push(`${name}(expected=${expected})`)
    }
  }
  if (bad.length > 0) {
    throw new Error(`[verify-macos:${archLabel}] Electron fuse mismatch: ${bad.join(', ')}`)
  }
}

function verifyAppResourcesAndAsar(appPath, archLabel) {
  const resDir = path.join(appPath, 'Contents', 'Resources')
  const asarPath = path.join(resDir, 'app.asar')
  if (!fs.existsSync(asarPath)) {
    throw new Error(`[verify-macos:${archLabel}] Missing app.asar: ${asarPath}`)
  }
  const { files } = readAsarEntriesSync(asarPath)
  const icnsInAsar = files.filter((f) => f.path.toLowerCase().endsWith('.icns'))
  if (icnsInAsar.length > 0) {
    throw new Error(
      `[verify-macos:${archLabel}] app.asar must contain 0 .icns files, found: ${icnsInAsar.map((f) => f.path).join(', ')}`
    )
  }
  const byPath = new Map(files.map((f) => [f.path, f.bytes]))
  for (const reqEntry of REQUIRED_ASAR_ENTRIES) {
    if (!byPath.get(reqEntry)) {
      throw new Error(`[verify-macos:${archLabel}] Missing required app.asar entry: ${reqEntry}`)
    }
  }

  const icnsFiles = fs.readdirSync(resDir).filter((name) => name.toLowerCase().endsWith('.icns'))
  if (icnsFiles.length === 0) {
    throw new Error(`[verify-macos:${archLabel}] Missing .icns app icon in ${resDir}`)
  }
  const icnsBuf = fs.readFileSync(path.join(resDir, icnsFiles[0]))
  if (icnsBuf.length < 16 || icnsBuf.subarray(0, 4).toString('ascii') !== 'icns') {
    throw new Error(`[verify-macos:${archLabel}] Invalid .icns magic in ${icnsFiles[0]}`)
  }
}

function verifyDarwinBundleIntegrity(appPath, archLabel) {
  if (process.platform !== 'darwin') {
    return
  }
  try {
    execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    })
  } catch (err) {
    const detail = err && err.stderr ? String(err.stderr).trim() : String(err)
    throw new Error(`[verify-macos:${archLabel}] Strict --deep bundle verification failed: ${detail}`)
  }

  const entitlementsXml = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', appPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  for (const key of REQUIRED_MAC_ENTITLEMENTS) {
    if (!entitlementsXml.includes(`<key>${key}</key>`)) {
      throw new Error(`[verify-macos:${archLabel}] Missing embedded entitlement: ${key}`)
    }
  }
  for (const key of FORBIDDEN_MAC_ENTITLEMENTS) {
    if (entitlementsXml.includes(key)) {
      throw new Error(`[verify-macos:${archLabel}] Forbidden entitlement present: ${key}`)
    }
  }
}

async function main() {
  const { releaseDir, version } = parseCliArgs(process.argv.slice(2))

  const targets = [
    {
      arch: 'arm64',
      dmg: path.join(releaseDir, `CardStep-${version}-mac-arm64.dmg`),
      appCandidates: ['mac-arm64/CardStep.app']
    },
    {
      arch: 'x64',
      dmg: path.join(releaseDir, `CardStep-${version}-mac-x64.dmg`),
      appCandidates: ['mac/CardStep.app', 'mac-x64/CardStep.app']
    }
  ]

  for (const target of targets) {
    if (!fs.existsSync(target.dmg) || fs.statSync(target.dmg).size <= 0) {
      throw new Error(`[verify-macos:${target.arch}] Missing or empty DMG: ${target.dmg}`)
    }
    const appPath = findArchAppBundle(releaseDir, target.appCandidates)
    if (!appPath) {
      throw new Error(
        `[verify-macos:${target.arch}] Unpacked CardStep.app not found (checked: ${target.appCandidates.join(', ')})`
      )
    }

    verifyAppResourcesAndAsar(appPath, target.arch)
    verifyLprojPruning(appPath, target.arch)
    await verifyFuses(appPath, target.arch)
    verifyDarwinBundleIntegrity(appPath, target.arch)

    const dmgMiB = (fs.statSync(target.dmg).size / (1024 * 1024)).toFixed(2)
    console.log(
      `[verify-macos:${target.arch}] PASS: ${path.basename(target.dmg)} (${dmgMiB} MiB), 5/5 fuses, .lproj pruning, 0 .icns in app.asar, strict bundle & entitlements verified.`
    )
  }

  console.log('[verify-macos] PASS: both macOS arm64 and x64 bundles verified.')
}

main().catch((err) => {
  console.error(`[verify-macos] FAILED: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
