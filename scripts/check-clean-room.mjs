#!/usr/bin/env node
// Clean-room scanner: blocks legacy / competitor names, internal codenames, prohibited release
// vocabulary, secrets, personal machine paths and private data files from entering the repository.
// Scans the same file set Git would commit (tracked + untracked, minus .gitignore); falls back to a
// filesystem walk when Git is unavailable.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const SELF_REL = 'scripts/check-clean-room.mjs'

const SKIP_DIR_NAMES = new Set(['.git', 'node_modules', 'coverage', '.gradle', '.kotlin', '.cxx', '.impeccable'])
const SKIP_REL_DIRS = new Set(['out', 'release', 'dist', 'desktop/out', 'desktop/release', 'desktop/dist'])

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.ico', '.icns', '.gif', '.bmp',
  '.jar', '.zip', '.tar', '.gz', '.apk', '.aab',
  '.woff', '.woff2', '.ttf', '.otf',
  '.exe', '.dll', '.so', '.pdf', '.enc'
])

// Build legacy / competitor / codename / policy patterns dynamically so the scanner itself stays clean.
const tok = (...parts) => parts.join('')

const FORBIDDEN_FILE_PATTERNS = [
  { name: 'database-file', re: /\.(db|db-wal|db-shm|db-journal|sqlite|sqlite3)$/i },
  { name: 'keystore-or-private-key', re: /\.(keystore|jks|p12|pfx|p8|pem|key|mobileprovision)$/i },
  // User backups and encrypted sync objects never belong in the repository (the format name may
  // appear freely in source code and docs; only actual files are blocked).
  { name: 'encrypted-user-archive', re: /\.(csbackup|enc)$/i },
  { name: 'legacy-archive', re: new RegExp(`\\.(${tok('gs', 'backup')}|${tok('gs', 'op')}|${tok('gs', 'delta')}|${tok('gs', 'proj')}|${tok('gs', 'draft')}|${tok('hf', 'backup')}|${tok('hf', 'draft')}|${tok('hf', 'proj')}|${tok('hf', 'delta')}|${tok('fv', 'backup')}|${tok('fv', 'delta')})$`, 'i') },
  { name: 'runtime-secret-file', re: /(^|\/)(sync-config[^/]*\.json|lock-config[^/]*\.json|cardstep-sync-v1\.enc|sync-secrets\.enc\.json|credentials\.json|secrets\.json|keystore\.properties|key\.properties|\.env(\..+)?|\.npmrc)$/i },
  { name: 'legacy-policy-doc', re: new RegExp(tok('CODE_', 'SIGNING_', 'POLICY\\.md$'), 'i') },
  { name: 'prohibited-release-script-file', re: new RegExp(tok('windows-release-', 'sign'), 'i') },
  { name: 'legacy-brand-filename', re: new RegExp(`(${tok('heng', 'folio')}|${tok('folio', 'vault')}|${tok('kin', 'mint')}|${tok('gild', 'step')}|${tok('wealth', 'folio')}|${tok('ghost', 'folio')}|${tok('with', 'lees')})`, 'i') }
]

const FORBIDDEN_CONTENT_RULES = [
  // Legacy / sister brands & their archive formats
  { name: 'legacy-brand-en', re: new RegExp(tok('heng', 'folio'), 'i') },
  { name: 'legacy-brand-zh', re: new RegExp(tok('\u8861', '\u7b56')) },
  { name: 'legacy-brand-fv', re: new RegExp(tok('folio', 'vault'), 'i') },
  { name: 'legacy-brand-km', re: new RegExp(tok('kin', 'mint'), 'i') },
  { name: 'sister-brand-leak-en', re: new RegExp(tok('gild', 'step'), 'i') },
  { name: 'sister-brand-leak-zh', re: new RegExp(tok('\u661f', '\u9636')) },
  { name: 'legacy-ext-gs', re: new RegExp(`\\.${tok('gs', '(?:backup|op|delta|proj|draft)')}\\b`, 'i') },
  { name: 'legacy-ext-hf', re: new RegExp(`\\.${tok('hf', '(?:backup|draft|proj|delta)')}`, 'i') },
  { name: 'legacy-magic-hf', re: new RegExp(`\\b${tok('HF', '(?:BACKUP|DRAFT|PROJ|DELTA)')}\\b`) },
  { name: 'legacy-magic-gs', re: new RegExp(`\\b${tok('GS', '(?:BACKUP|SYNC0)')}`) },
  { name: 'legacy-ext-fv', re: new RegExp(`\\.${tok('fv', '(?:backup|delta)')}`, 'i') },
  { name: 'legacy-agent-dir', re: new RegExp(`\\b(?:${tok('hf', '-agent-')}|${tok('fv', '-agent-')}|${tok('gs', '-agent-')})`, 'i') },

  // Commercial release-certificate policy & vendors
  { name: 'prohibited-release-policy', re: new RegExp(tok('code', '[\\s_-]?sign(?:ing|ed)'), 'i') },
  { name: 'prohibited-release-cert', re: new RegExp(tok('signing', '[\\s_-]?cert(?:ificate)?s?'), 'i') },
  { name: 'prohibited-release-doc', re: new RegExp(tok('CODE_', 'SIGNING_', 'POLICY'), 'i') },
  { name: 'prohibited-release-script', re: new RegExp(tok('windows-release-', 'sign'), 'i') },
  { name: 'prohibited-authenti-code', re: new RegExp(tok('authenti', 'code'), 'i') },
  { name: 'prohibited-release-vendor', re: new RegExp(`\\b(${tok('sign', 'path')}|${tok('cer', 'tum')}|${tok('simply', 'sign')}|${tok('ssl', 'com')}|${tok('smart', 'screen')})\\b`, 'i') },
  { name: 'prohibited-release-env', re: new RegExp(tok('WINDOWS_', 'SIGNING_'), 'i') },

  // Competitor & third-party app names
  {
    name: 'competitor-name',
    re: new RegExp(
      `\\b(${tok('wealth', 'folio')}|${tok('ghost', 'folio')}|${tok('with', 'lees')}|${tok('qian', 'ji')}|${tok('bean', 'count')}|${tok('fire', 'fly')}[\\s_-]?iii|${tok('actual', '[\\s_-]?budget')}|${tok('ku', 'bera')}|${tok('share', 'sight')}|${tok('par', 'qet')}|${tok('get', 'quin')}|${tok('wealth', 'front')}|${tok('personal ', 'capital')}|${tok('mint', '\\.com')}|${tok('yn', 'ab')}|${tok('money', 'wiz')}|${tok('coin', 'stats')}|${tok('card', 'pointers')}|${tok('max', 'rewards')})\\b`,
      'i'
    )
  },
  {
    name: 'competitor-name-zh',
    re: new RegExp(
      `(${tok('\u6301\u4ed3\u8bb0\u5f55', '\u52a9\u624b')}|${tok('\u968f\u624b', '\u8bb0')}|${tok('\u6316', '\u8d22')}|${tok('\u6709\u77e5', '\u6709\u884c')}|${tok('\u94b1', '\u8ff9')}|${tok('\u4e14', '\u6162')}|${tok('\u5c0f\u718a', '\u8bb0\u8d26')}|${tok('\u5361', '\u725b')})`
    )
  },
  { name: 'competitor-portfolio-performance', re: new RegExp(`\\b${tok('Portfolio ', 'Performance')}\\b`) },

  // Internal model / harness codenames
  {
    name: 'internal-codename',
    re: new RegExp(
      `\\b(${tok('gpt-6', '\\.3-astra')}|${tok('consult-', 'astra')}|${tok('as', 'tra')}|${tok('gpt-', '6')}|${tok('ne', 'on')}|${tok('car', 'bon')}|${tok('hydro', 'gen')}|${tok('clau', 'de-opus')})\\b`,
      'i'
    )
  },
  { name: 'agent-harness-name', re: new RegExp(`\\b(${tok('co', 'dex')}|${tok('clau', 'de')})\\b`, 'i') },

  // Secrets (real PEM key payloads are checked multiline below)
  { name: 'github-token', re: /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/ },
  { name: 'google-api-or-oauth-secret', re: /\b(?:AIza[0-9A-Za-z_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,})\b/ },
  { name: 'openai-or-slack-secret', re: /\b(?:sk-[A-Za-z0-9]{24,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/ },

  // Hardcoded personal local machine paths
  { name: 'local-machine-path', re: /(?:[A-Za-z]:\\Users\\(?!<|user\b|username\b|example\b|alice\b|bob\b|test\b)[^\\\s"'`<>]+\\|\/Users\/(?!<|user\b|username\b|example\b|alice\b|bob\b|test\b)[^/\s"'`<>]+\/|\/home\/(?!<|user\b|username\b|runner\b|example\b)[^/\s"'`<>]+\/)/i }
]

function isSkippedDir(rel) {
  const name = rel.split('/').pop()
  if (SKIP_DIR_NAMES.has(name) || SKIP_REL_DIRS.has(rel)) return true
  // Android Gradle outputs (android/build, android/app/build, ...)
  return rel.startsWith('android/') && name === 'build'
}

function walkFiles(dir, relBase = '', acc = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  for (const entry of entries) {
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name
    // A linked worktree stores its Git metadata pointer in a file at the repository root.
    if (rel === '.git' && entry.isFile()) continue
    if (entry.isDirectory()) {
      if (isSkippedDir(rel)) continue
      walkFiles(path.join(dir, entry.name), rel, acc)
    } else if (entry.isFile()) {
      acc.push(rel)
    }
  }
  return acc
}

function listRepoFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 256 * 1024 * 1024
    })
    const files = out
      .split('\0')
      .filter(Boolean)
      .filter((rel) => !rel.split('/').slice(0, -1).some((_, i, parts) => isSkippedDir(parts.slice(0, i + 1).join('/'))))
      .filter((rel) => fs.existsSync(path.join(REPO_ROOT, rel)))
    if (files.length > 0) return { files, source: 'git' }
  } catch {
    // fall through to filesystem walk
  }
  return { files: walkFiles(REPO_ROOT), source: 'filesystem' }
}

function scanFileName(rel) {
  return FORBIDDEN_FILE_PATTERNS.filter((rule) => rule.re.test(rel)).map((rule) => ({
    rel,
    line: 0,
    rule: `file:${rule.name}`,
    snippet: rel
  }))
}

function scanContent(rel, raw) {
  const found = []
  let lines = raw.split(/\r?\n/)
  if (rel === 'desktop/THIRD-PARTY-LICENSES.txt') {
    lines = lines.slice(0, 5)
  } else if (rel === 'desktop/package-lock.json') {
    lines = lines.slice(0, 15)
  }

  if (rel !== 'desktop/THIRD-PARTY-LICENSES.txt' && rel !== 'desktop/package-lock.json') {
    const pemRe = /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]{24,}/
    if (pemRe.test(raw)) {
      found.push({ rel, line: 1, rule: 'private-key-block', snippet: 'PEM private key material detected' })
    }
  }

  for (let i = 0; i < lines.length; i += 1) {
    // This Android SDK flag requests public package metadata. Scan the rest of the line normally.
    const line = rel.startsWith('android/app/src/') && rel.endsWith('.kt')
      ? lines[i].replace(/\bPackageManager\.GET_SIGNING_CERTIFICATES\b/g, '')
      : lines[i]
    for (const rule of FORBIDDEN_CONTENT_RULES) {
      if (rule.re.test(line)) {
        found.push({ rel, line: i + 1, rule: rule.name, snippet: line.trim().slice(0, 140) })
      }
    }
  }
  return found
}

function runSelfTest() {
  const mustReject = [
    ['android/app/src/main/kotlin/Sample.kt', 'PackageManager.GET_SIGNING_CERTIFICATES ' + tok('signing ', 'certificate')],
    ['docs/sample.md', tok('wealth', 'folio')],
    ['docs/sample.md', tok('ghost', 'folio')],
    ['docs/sample.md', tok('actual ', 'budget')],
    ['docs/sample.md', tok('Portfolio ', 'Performance')],
    ['docs/sample.md', tok('\u6301\u4ed3\u8bb0\u5f55', '\u52a9\u624b')],
    ['docs/sample.md', tok('with', 'lees')],
    ['docs/sample.md', tok('heng', 'folio')],
    ['docs/sample.md', tok('\u8861', '\u7b56')],
    ['docs/sample.md', tok('Gild', 'step desktop')],
    ['desktop/src/renderer/App.tsx', `const title = '${tok('\u661f', '\u9636')}'`],
    ['docs/sample.md', `restore.${tok('gs', 'backup')}`],
    ['docs/sample.md', `.${tok('hf', 'backup')}`],
    ['docs/sample.md', `.${tok('hf', 'draft')}`],
    ['docs/sample.md', tok('as', 'tra')],
    ['docs/sample.md', tok('gpt-', '6')],
    ['docs/sample.md', tok('ne', 'on')],
    ['docs/sample.md', tok('co', 'dex')],
    ['android/app/src/main/kotlin/Sample.kt', tok('clau', 'de')],
    ['desktop/src/main/index.ts', tok('clau', 'de')],
    ['docs/sample.md', tok('code ', 'signing')],
    ['docs/sample.md', tok('signing ', 'certificate')],
    ['docs/sample.md', tok('ghp_', 'a'.repeat(36))],
    ['docs/sample.md', `see ${tok('C:', '\\Users\\', 'jdoe', '\\')}AppData`]
  ]

  const mustAccept = [
    ['android/app/src/main/kotlin/Sample.kt', 'val flag = PackageManager.GET_SIGNING_CERTIFICATES'],
    ['docs/sample.md', 'CardStep keeps a local ledger; export an encrypted .csbackup file before switching devices.'],
    ['desktop/src/main/backup/format.ts', "const MAGIC = 'CSBACKUP' // .csbackup v1"],
    ['desktop/src/main/sync/webdav.ts', "const REMOTE_OBJECT = 'cardstep-sync-v1.enc'"],
    ['android/app/src/main/kotlin/Sample.kt', 'val ledgerPath = "cardstep.db" // clean-room Kotlin file'],
    ['docs/sample.md', 'Default data folder: %APPDATA%\\CardStep\\ (C:\\Users\\<you>\\AppData\\Roaming)']
  ]

  const mustRejectFiles = [
    'backups/2026-12-20.csbackup', 'cardstep-sync-v1.enc', 'data/cardstep.db', 'data/cardstep.db-wal',
    'sync-config.json', 'security/lock-config.json', '.env.local', 'release.jks', 'android/keystore.properties',
    `old.${tok('gs', 'backup')}`
  ]
  const mustAcceptFiles = [
    'desktop/src/main/backup/csbackup.ts', 'docs/CARDSTEP_V1_CONTRACT.md', 'desktop/resources/icon.png',
    'android/app/src/main/kotlin/io/github/suirinx/cardstep/sync/SyncCrypto.kt'
  ]

  let failed = false
  for (const [rel, sample] of mustReject) {
    if (scanContent(rel, sample).length === 0) {
      console.error(`[check-clean-room] SELF-TEST FAIL: expected rejection for (${rel})`)
      failed = true
    }
  }
  for (const [rel, sample] of mustAccept) {
    const hits = scanContent(rel, sample)
    if (hits.length > 0) {
      console.error(`[check-clean-room] SELF-TEST FAIL: unexpected rejection for (${rel}): ${hits.map((h) => h.rule).join(', ')}`)
      failed = true
    }
  }
  for (const rel of mustRejectFiles) {
    if (scanFileName(rel).length === 0) {
      console.error(`[check-clean-room] SELF-TEST FAIL: expected file rejection for (${rel})`)
      failed = true
    }
  }
  for (const rel of mustAcceptFiles) {
    const hits = scanFileName(rel)
    if (hits.length > 0) {
      console.error(`[check-clean-room] SELF-TEST FAIL: unexpected file rejection for (${rel}): ${hits.map((h) => h.rule).join(', ')}`)
      failed = true
    }
  }
  if (failed) process.exit(1)
  console.log(
    `[check-clean-room] SELF-TEST PASS (${mustReject.length} blocked patterns caught, ${mustAccept.length} clean samples passed, ` +
      `${mustRejectFiles.length} blocked files caught, ${mustAcceptFiles.length} clean files passed).`
  )
}

function main() {
  if (process.argv.includes('--self-test')) {
    runSelfTest()
    return
  }

  const { files, source } = listRepoFiles()
  const violations = []

  for (const rel of files) {
    violations.push(...scanFileName(rel))

    const ext = path.extname(rel).toLowerCase()
    if (BINARY_EXTS.has(ext)) continue
    if (rel === SELF_REL) continue

    let raw
    try {
      raw = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    } catch {
      continue
    }
    violations.push(...scanContent(rel, raw))
  }

  if (violations.length > 0) {
    console.error(`[check-clean-room] FAILED: ${violations.length} violation(s) found:\n`)
    for (const v of violations.slice(0, 50)) {
      console.error(`  - ${v.rel}:${v.line} [${v.rule}] ${v.snippet}`)
    }
    if (violations.length > 50) {
      console.error(`  ... and ${violations.length - 50} more violation(s).`)
    }
    process.exit(1)
  }

  console.log(`[check-clean-room] PASS (${files.length} files scanned via ${source}, 0 violations).`)
}

main()
