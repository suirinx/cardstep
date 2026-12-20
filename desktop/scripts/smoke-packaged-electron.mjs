#!/usr/bin/env node
// Standalone packaged Windows Electron smoke verifier for CardStep.
//
// 1. Verifies required packaged files exist and are non-empty:
//    - CardStep.exe
//    - resources/app.asar (including out/main/index.js, out/preload/index.js, out/renderer/index.html)
// 2. Verifies ALL 5/5 Electron Fuses on CardStep.exe via `@electron/fuses`.
// 3. Spawns CardStep.exe with CARDSTEP_STEP0_PROBE=1 in an isolated temp userData dir,
//    verifying node:sqlite, WAL + synchronous=FULL + foreign_keys=ON, VACUUM INTO,
//    integrity_check, and canonical CardStep schema-v1.sql startup.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_UNPACKED_DIR = path.resolve(__dirname, '..', 'release', 'win-unpacked')
const DEFAULT_TIMEOUT_MS = 30_000
const OUTPUT_CAPTURE_CAP = 256 * 1024
const MAX_ASAR_HEADER_BYTES = 64 * 1024 * 1024

const REQUIRED_ARTIFACTS = ['CardStep.exe', path.join('resources', 'app.asar')]
const REQUIRED_ASAR_ENTRIES = [
  'out/main/index.js',
  'out/preload/index.js',
  'out/renderer/index.html'
]
const REQUIRED_VERDICT_TRUE_FLAGS = [
  'ok',
  'isPackaged',
  'nodeSqliteAvailable',
  'walOk',
  'txCommitOk',
  'vacuumIntoOk',
  'reopenPersisted',
  'realSchemaStartupQueryOk'
]

function parseCliArgs(argv) {
  let unpackedDir = DEFAULT_UNPACKED_DIR
  let timeoutMs = DEFAULT_TIMEOUT_MS
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--unpacked-dir' && argv[i + 1]) {
      unpackedDir = path.resolve(argv[++i])
    } else if (arg.startsWith('--unpacked-dir=')) {
      unpackedDir = path.resolve(arg.slice('--unpacked-dir='.length))
    } else if (arg === '--timeout-ms' && argv[i + 1]) {
      timeoutMs = Math.trunc(Number(argv[++i]))
    } else if (arg.startsWith('--timeout-ms=')) {
      timeoutMs = Math.trunc(Number(arg.slice('--timeout-ms='.length)))
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node scripts/smoke-packaged-electron.mjs [--unpacked-dir <path>] [--timeout-ms <ms>]')
      process.exit(0)
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }
  return { unpackedDir, timeoutMs }
}

function assertNonEmptyFile(filePath, label) {
  const stat = fs.statSync(filePath)
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error(`Required packaged artifact missing or empty: ${label} (${filePath})`)
  }
  return stat.size
}

function readAsarHeaderSync(asarPath) {
  const fd = fs.openSync(asarPath, 'r')
  try {
    const stat = fs.fstatSync(fd)
    const sizeBuf = Buffer.alloc(8)
    fs.readSync(fd, sizeBuf, 0, 8, 0)
    const headerPickleSize = sizeBuf.readUInt32LE(4)
    if (headerPickleSize < 8 || headerPickleSize > MAX_ASAR_HEADER_BYTES || 8 + headerPickleSize > stat.size) {
      throw new Error(`Invalid ASAR header size: ${headerPickleSize}`)
    }
    const headerBuf = Buffer.alloc(headerPickleSize)
    fs.readSync(fd, headerBuf, 0, headerPickleSize, 8)
    const headerPayloadSize = headerBuf.readUInt32LE(0)
    const headerPickleHeaderSize = headerBuf.length - headerPayloadSize
    const jsonByteLen = headerBuf.readInt32LE(headerPickleHeaderSize)
    const jsonStart = headerPickleHeaderSize + 4
    const header = JSON.parse(headerBuf.toString('utf8', jsonStart, jsonStart + jsonByteLen))
    return { header, dataOffset: 8 + headerPickleSize, archiveBytes: stat.size }
  } finally {
    fs.closeSync(fd)
  }
}

function verifyAsarEntryNonEmpty(asarPath, entryRelPath) {
  const { header, dataOffset, archiveBytes } = readAsarHeaderSync(asarPath)
  let node = header
  for (const seg of entryRelPath.split('/')) {
    if (!node?.files?.[seg]) {
      throw new Error(`Required ASAR entry missing: ${entryRelPath}`)
    }
    node = node.files[seg]
  }
  if (typeof node.size !== 'number' || node.size <= 0) {
    throw new Error(`Required ASAR entry empty: ${entryRelPath}`)
  }
  const offset = Number(node.offset)
  if (!Number.isInteger(offset) || dataOffset + offset + node.size > archiveBytes) {
    throw new Error(`Required ASAR entry out of bounds: ${entryRelPath}`)
  }
  return node.size
}

async function verifyFuses(exePath) {
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses')
  const { DESIRED_FUSES } = require('./prune-locales.cjs')
  const wire = await getCurrentFuseWire(exePath)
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
    throw new Error(`Electron fuse mismatch on ${path.basename(exePath)}: ${bad.join(', ')}`)
  }
  return Object.keys(DESIRED_FUSES).length
}

function killProcessTree(child) {
  if (!child || typeof child.pid !== 'number') return
  if (process.platform === 'win32') {
    const taskkill = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe')
      : 'taskkill.exe'
    try {
      spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      })
    } catch {
      // fallback below
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // ignore
  }
}

function runPackagedProbeProcess(exePath, unpackedDir, tempUserDataDir, probeOutPath, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false
    let timedOut = false
    let stdout = ''
    let stderr = ''
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }

    const child = spawn(exePath, [], {
      shell: false,
      windowsHide: true,
      cwd: unpackedDir,
      env: {
        ...process.env,
        CARDSTEP_STEP0_PROBE: '1',
        CARDSTEP_STEP0_OUT: probeOutPath,
        CARDSTEP_USER_DATA_DIR: tempUserDataDir
      },
      stdio: ['ignore', 'pipe', 'pipe']
    })

    const timer = setTimeout(() => {
      timedOut = true
      killProcessTree(child)
      setTimeout(() => finish({ code: null, stdout, stderr, timedOut: true, spawnError: null }), 1500)
    }, timeoutMs)

    child.stdout?.on('data', (chunk) => {
      if (stdout.length < OUTPUT_CAPTURE_CAP) stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk) => {
      if (stderr.length < OUTPUT_CAPTURE_CAP) stderr += chunk.toString('utf8')
    })
    child.on('error', (err) => finish({ code: null, stdout, stderr, timedOut, spawnError: err.message }))
    child.on('close', (code) => finish({ code, stdout, stderr, timedOut, spawnError: null }))
  })
}

async function main() {
  const startedAt = Date.now()
  const { unpackedDir, timeoutMs } = parseCliArgs(process.argv.slice(2))

  const artifactSizes = {}
  for (const rel of REQUIRED_ARTIFACTS) {
    artifactSizes[rel] = assertNonEmptyFile(path.join(unpackedDir, rel), rel)
  }

  const asarPath = path.join(unpackedDir, 'resources', 'app.asar')
  for (const entry of REQUIRED_ASAR_ENTRIES) {
    verifyAsarEntryNonEmpty(asarPath, entry)
  }

  const exePath = path.join(unpackedDir, 'CardStep.exe')
  const verifiedFuseCount = await verifyFuses(exePath)

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardstep-packaged-smoke-'))
  const probeOutPath = path.join(tempDir, 'step0-probe.json')

  try {
    const run = await runPackagedProbeProcess(exePath, unpackedDir, tempDir, probeOutPath, timeoutMs)
    if (run.spawnError) throw new Error(`Failed to spawn CardStep.exe: ${run.spawnError}`)
    if (run.timedOut) throw new Error(`CardStep.exe probe timed out after ${timeoutMs}ms`)
    if (run.code !== 0) {
      throw new Error(`CardStep.exe exited with code ${run.code}; stderr=${run.stderr.slice(-400)}`)
    }
    if (!fs.existsSync(probeOutPath)) {
      throw new Error(`Probe output JSON missing: ${probeOutPath}`)
    }
    const verdict = JSON.parse(fs.readFileSync(probeOutPath, 'utf8'))
    const failed = REQUIRED_VERDICT_TRUE_FLAGS.filter((k) => verdict[k] !== true)
    if (verdict.mainIntegrityCheck !== 'ok') failed.push(`mainIntegrityCheck=${verdict.mainIntegrityCheck}`)
    if (verdict.backupIntegrityCheck !== 'ok') failed.push(`backupIntegrityCheck=${verdict.backupIntegrityCheck}`)
    if (failed.length > 0) {
      throw new Error(`Packaged probe checks failed: ${failed.join(', ')}`)
    }

    const durationMs = Math.max(0, Date.now() - startedAt)
    console.log(
      `OK: packaged smoke passed (electron=${verdict.electronVersion}, node=${verdict.nodeVersion}, isPackaged=${verdict.isPackaged}, fuses=${verifiedFuseCount}/5, sqlite=${verdict.nodeSqliteAvailable}, wal=${verdict.walOk}, vacuumInto=${verdict.vacuumIntoOk}, schemaStartup=${verdict.realSchemaStartupQueryOk}, asarBytes=${artifactSizes[path.join('resources', 'app.asar')]}, durationMs=${durationMs})`
    )
    process.exit(0)
  } finally {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    } catch {
      // best effort cleanup
    }
  }
}

main().catch((err) => {
  console.error(`FAIL: packaged smoke failed — ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
