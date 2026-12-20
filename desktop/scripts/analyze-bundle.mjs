#!/usr/bin/env node
// Pure-Node desktop bundle analyzer for CardStep.
// Reports desktop/out/, desktop/resources/, and packaged app.asar byte sizes + top files,
// and asserts zero .icns or disallowed build/dev artifacts are bundled inside app.asar.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_DIR = path.resolve(__dirname, '..')
const MAX_ASAR_HEADER_BYTES = 64 * 1024 * 1024

const REQUIRED_ASAR_ENTRIES = [
  'out/main/index.js',
  'out/preload/index.js',
  'out/renderer/index.html'
]

function formatBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${bytes} B`
}

function walkDirFiles(rootDir, relBase = '', acc = []) {
  if (!fs.existsSync(rootDir)) return acc
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name
    const full = path.join(rootDir, entry.name)
    if (entry.isDirectory()) {
      walkDirFiles(full, rel, acc)
    } else if (entry.isFile()) {
      acc.push({ path: rel, bytes: fs.statSync(full).size })
    }
  }
  return acc
}

export function readAsarEntriesSync(asarPath) {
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

    const files = []
    function collect(node, prefix) {
      if (!node || typeof node !== 'object') return
      if (node.files && typeof node.files === 'object') {
        for (const [name, child] of Object.entries(node.files)) {
          collect(child, prefix ? `${prefix}/${name}` : name)
        }
      } else if (typeof node.size === 'number') {
        files.push({ path: prefix, bytes: node.size })
      }
    }
    collect(header, '')

    return { archiveBytes: stat.size, files }
  } finally {
    fs.closeSync(fd)
  }
}

function discoverAsarPaths(explicitAsar) {
  if (explicitAsar) {
    return [path.resolve(explicitAsar)]
  }
  const candidates = [
    path.join(DESKTOP_DIR, 'release', 'win-unpacked', 'resources', 'app.asar'),
    path.join(DESKTOP_DIR, 'release', 'mac-arm64', 'CardStep.app', 'Contents', 'Resources', 'app.asar'),
    path.join(DESKTOP_DIR, 'release', 'mac', 'CardStep.app', 'Contents', 'Resources', 'app.asar'),
    path.join(DESKTOP_DIR, 'release', 'mac-x64', 'CardStep.app', 'Contents', 'Resources', 'app.asar'),
    path.join(DESKTOP_DIR, 'release', 'linux-unpacked', 'resources', 'app.asar')
  ]
  return candidates.filter((p) => fs.existsSync(p))
}

function parseCliArgs(argv) {
  let explicitAsar = null
  let allowMissingAsar = false
  let topN = 10
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--asar' && argv[i + 1]) {
      explicitAsar = argv[++i]
    } else if (arg.startsWith('--asar=')) {
      explicitAsar = arg.slice('--asar='.length)
    } else if (arg === '--allow-missing-asar') {
      allowMissingAsar = true
    } else if (arg === '--top' && argv[i + 1]) {
      topN = Math.max(1, Math.trunc(Number(argv[++i])))
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node scripts/analyze-bundle.mjs [--asar <path>] [--allow-missing-asar] [--top <n>]')
      process.exit(0)
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }
  return { explicitAsar, allowMissingAsar, topN }
}

function printTopFiles(label, files, topN) {
  const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0)
  console.log(`\n[analyze-bundle] ${label}: ${files.length} file(s), ${formatBytes(totalBytes)} (${totalBytes} bytes)`)
  const sorted = [...files].sort((a, b) => b.bytes - a.bytes)
  for (const item of sorted.slice(0, topN)) {
    console.log(`  ${String(item.bytes).padStart(10)} B  (${formatBytes(item.bytes).padStart(9)})  ${item.path}`)
  }
  return totalBytes
}

function main() {
  const { explicitAsar, allowMissingAsar, topN } = parseCliArgs(process.argv.slice(2))
  const errors = []

  // 1. desktop/out/
  const outDir = path.join(DESKTOP_DIR, 'out')
  const outFiles = walkDirFiles(outDir)
  if (outFiles.length === 0) {
    errors.push('desktop/out/ is missing or empty (run npm run build first)')
  } else {
    printTopFiles('desktop/out/', outFiles, topN)
    const buckets = new Map()
    for (const f of outFiles) {
      const top = f.path.split('/')[0]
      buckets.set(top, (buckets.get(top) || 0) + f.bytes)
    }
    const summary = [...buckets.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}=${formatBytes(v)}`)
      .join(', ')
    console.log(`  breakdown: ${summary}`)
  }

  // 2. desktop/resources/
  const resDir = path.join(DESKTOP_DIR, 'resources')
  const resFiles = walkDirFiles(resDir)
  if (resFiles.length === 0) {
    errors.push('desktop/resources/ is missing or empty')
  } else {
    printTopFiles('desktop/resources/', resFiles, topN)
  }

  // 3. Packaged app.asar(s)
  const asarPaths = discoverAsarPaths(explicitAsar)
  if (asarPaths.length === 0) {
    if (!allowMissingAsar) {
      errors.push('No packaged app.asar found under desktop/release/ (run pack:dir or pass --allow-missing-asar)')
    } else {
      console.log('\n[analyze-bundle] No packaged app.asar found (--allow-missing-asar set); skipping ASAR check.')
    }
  }

  for (const asarPath of asarPaths) {
    if (!fs.existsSync(asarPath)) {
      errors.push(`Specified app.asar does not exist: ${asarPath}`)
      continue
    }
    const relLabel = path.relative(DESKTOP_DIR, asarPath) || asarPath
    const { archiveBytes, files } = readAsarEntriesSync(asarPath)
    const payloadBytes = printTopFiles(`${relLabel} (archive=${formatBytes(archiveBytes)} / ${archiveBytes} B)`, files, topN)

    const icnsEntries = files.filter((f) => f.path.toLowerCase().endsWith('.icns'))
    if (icnsEntries.length > 0) {
      errors.push(
        `${relLabel} must contain 0 .icns files, found ${icnsEntries.length}: ${icnsEntries.map((e) => e.path).join(', ')}`
      )
    }

    const disallowed = files.filter((f) => /^(build|src|tests|scripts)\//.test(f.path))
    if (disallowed.length > 0) {
      errors.push(
        `${relLabel} contains disallowed non-runtime entries: ${disallowed.slice(0, 10).map((e) => e.path).join(', ')}`
      )
    }

    const byPath = new Map(files.map((f) => [f.path, f.bytes]))
    for (const reqEntry of REQUIRED_ASAR_ENTRIES) {
      const sz = byPath.get(reqEntry)
      if (!sz || sz <= 0) {
        errors.push(`${relLabel} missing required entry: ${reqEntry}`)
      }
    }

    console.log(
      `  verified: icnsEntries=${icnsEntries.length} (expected 0), payload=${formatBytes(payloadBytes)}, archive=${formatBytes(archiveBytes)}`
    )
  }

  if (errors.length > 0) {
    console.error(`\n[analyze-bundle] FAILED (${errors.length} error(s)):`)
    for (const err of errors) {
      console.error(`  - ${err}`)
    }
    process.exit(1)
  }

  console.log('\n[analyze-bundle] PASS: bundle report and app.asar checks succeeded.')
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isEntrypoint) {
  main()
}
