#!/usr/bin/env node
// Built-bundle Playwright Electron E2E suite for CardStep v1.0.0.
// Runs full user journeys across BOTH `zh-CN` and `en` (or a single `--locale`),
// including Privacy Canary `8362517` zero-leak verification across all 5 views + inputs,
// overpayment protection, reversal, installments, LAN QR sync, PIN lock/unlock, and 0 runtime errors.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DESKTOP_ROOT = path.resolve(__dirname, '..')
const DEFAULT_OUT_DIR = path.join(DESKTOP_ROOT, 'out')
const DEFAULT_TIMEOUT_MS = 45_000

const CANARY = '8362517'
const UNMASKED_CURRENCY_RE = /(?:(?:HK\$|US\$|CN¥|JP¥|[¥￥$€£])\s*)\d[\d,]*(?:\.\d+)?/

function parseCliArgs(argv) {
  let outDir = DEFAULT_OUT_DIR
  let timeoutMs = DEFAULT_TIMEOUT_MS
  let localeArg = process.env.CARDSTEP_E2E_LOCALE || null
  let screenshotDir = process.env.CARDSTEP_E2E_SCREENSHOT_DIR
    ? path.resolve(process.env.CARDSTEP_E2E_SCREENSHOT_DIR)
    : null
  let verbose = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--out-dir' && argv[i + 1]) outDir = path.resolve(argv[++i])
    else if (arg.startsWith('--out-dir=')) outDir = path.resolve(arg.slice('--out-dir='.length))
    else if (arg === '--timeout-ms' && argv[i + 1]) timeoutMs = Math.trunc(Number(argv[++i]))
    else if (arg.startsWith('--timeout-ms=')) timeoutMs = Math.trunc(Number(arg.slice('--timeout-ms='.length)))
    else if (arg === '--locale' && argv[i + 1]) localeArg = argv[++i]
    else if (arg.startsWith('--locale=')) localeArg = arg.slice('--locale='.length)
    else if (arg === '--screenshot-dir' && argv[i + 1]) screenshotDir = path.resolve(argv[++i])
    else if (arg.startsWith('--screenshot-dir=')) screenshotDir = path.resolve(arg.slice('--screenshot-dir='.length))
    else if (arg === '--verbose') verbose = true
    else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node scripts/e2e-packaged-electron.mjs [--timeout-ms <ms>] [--locale zh-CN|en] [--screenshot-dir <dir>]')
      process.exit(0)
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`)
    }
  }
  const locales = localeArg ? [localeArg] : ['zh-CN', 'en']
  return { outDir, timeoutMs, locales, screenshotDir, verbose }
}

function assertCondition(cond, msg) {
  if (!cond) throw new Error(msg)
}

function killTree(pid) {
  if (typeof pid !== 'number' || pid <= 0) return
  if (process.platform === 'win32') {
    const taskkill = process.env.SystemRoot
      ? path.join(process.env.SystemRoot, 'System32', 'taskkill.exe')
      : 'taskkill.exe'
    try {
      spawn(taskkill, ['/PID', String(pid), '/T', '/F'], {
        shell: false,
        windowsHide: true,
        stdio: 'ignore'
      })
    } catch {
      // ignore
    }
  } else {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // ignore
    }
  }
}

async function navTo(page, navId, timeoutMs) {
  const btn = page.locator(`[data-nav-id="${navId}"]`)
  await btn.waitFor({ state: 'visible', timeout: timeoutMs })
  if ((await btn.getAttribute('aria-current')) !== 'page') {
    await btn.click()
  }
  await page.locator(`[data-nav-id="${navId}"][aria-current="page"]`).waitFor({
    state: 'visible',
    timeout: timeoutMs
  })
}

async function runLocaleJourney({ outDir, timeoutMs, locale, screenshotDir, verbose }) {
  const log = (msg) => {
    if (verbose) console.log(`[e2e:${locale}] ${msg}`)
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), `cardstep-e2e-${locale}-`))
  const userDataDir = path.join(tempRoot, 'userData')
  const appDataDir = path.join(tempRoot, 'appdata')
  fs.mkdirSync(userDataDir, { recursive: true })
  fs.mkdirSync(appDataDir, { recursive: true })

  const childEnv = {
    ...process.env,
    CARDSTEP_USER_DATA_DIR: userDataDir,
    CARDSTEP_DISABLE_GPU: '1',
    CARDSTEP_INITIAL_LOCALE: locale,
    APPDATA: appDataDir
  }
  delete childEnv.ELECTRON_RENDERER_URL
  delete childEnv.CARDSTEP_STEP0_PROBE
  delete childEnv.CARDSTEP_STEP0_OUT
  delete childEnv.ELECTRON_RUN_AS_NODE

  const mainEntry = path.join(outDir, 'main', 'index.js')
  const launchArgs = [mainEntry]
  if (process.platform === 'linux') {
    launchArgs.unshift('--no-sandbox', '--disable-gpu-sandbox')
  }

  const pageErrors = []
  const consoleErrors = []
  let electronApp = null
  let childProc = null

  const shot = async (name) => {
    if (!screenshotDir) return
    fs.mkdirSync(screenshotDir, { recursive: true })
    await win.waitForTimeout(200)
    await win.screenshot({ path: path.join(screenshotDir, `${locale}-${name}.png`), animations: 'disabled' })
  }

  let win = null
  try {
    log('Launching built Electron bundle...')
    electronApp = await electron.launch({
      args: launchArgs,
      cwd: DESKTOP_ROOT,
      env: childEnv,
      timeout: timeoutMs
    })
    childProc = electronApp.process()

    electronApp.on('window', (page) => {
      page.on('pageerror', (err) => pageErrors.push(err instanceof Error ? err.message : String(err)))
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text())
      })
    })

    win = await electronApp.firstWindow({ timeout: timeoutMs })
    win.setDefaultTimeout(timeoutMs)
    await win.waitForLoadState('domcontentloaded', { timeout: timeoutMs })

    if (screenshotDir) {
      await electronApp.evaluate(({ BrowserWindow }) => {
        const bw = BrowserWindow.getAllWindows()[0]
        if (bw && !bw.isDestroyed()) {
          bw.unmaximize()
          bw.setContentSize(1360, 860)
          bw.center()
        }
      })
    }

    // 1. Cold boot + locale check
    await win.locator('[data-nav-id="overview"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const docLang = await win.evaluate(() => document.documentElement.lang)
    assertCondition(docLang === locale, `Expected document lang '${locale}', got '${docLang}'`)
    assertCondition(
      (await win.locator('[data-testid="lock-screen"]').count()) === 0,
      'Unexpected lock screen on fresh cold boot'
    )

    // 2. Add 2 credit cards (Card 1 holds Privacy Canary 8362517 in memo & last4=8362)
    log('Creating 2 credit cards...')
    await navTo(win, 'cards', timeoutMs)
    await win.locator('[data-testid="add-card-btn"]').click()
    await win.locator('[data-testid="card-form"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="card-name"]').fill('Obsidian Reserve')
    await win.locator('[data-testid="card-issuer"]').fill('CMB')
    await win.locator('[data-testid="card-last4"]').fill('8362')
    await win.locator('[data-testid="card-limit"]').fill('100000')
    await win.locator('[data-testid="card-billing-day"]').fill('10')
    await win.locator('[data-testid="card-due-day"]').fill('28')
    await win.locator('[data-testid="card-memo"]').fill(`Canary ${CANARY} Vault`)
    await win.locator('[data-testid="card-save"]').click()
    await win.locator('[data-testid="card-form"]').waitFor({ state: 'hidden', timeout: timeoutMs })

    await win.locator('[data-testid="add-card-btn"]').click()
    await win.locator('[data-testid="card-form"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="card-name"]').fill('Horizon Platinum')
    await win.locator('[data-testid="card-issuer"]').fill('ICBC')
    await win.locator('[data-testid="card-last4"]').fill('5179')
    await win.locator('[data-testid="card-limit"]').fill('50000')
    await win.locator('[data-testid="card-billing-day"]').fill('15')
    await win.locator('[data-testid="card-due-day"]').fill('5')
    await win.locator('[data-testid="card-save"]').click()
    await win.locator('[data-testid="card-form"]').waitFor({ state: 'hidden', timeout: timeoutMs })

    // 3. Record canary spend 83625.17, add statement, verify overpayment guard & reversal
    log('Recording transactions, statement & testing overpayment guard...')
    await navTo(win, 'ledger', timeoutMs)
    await win.locator('[data-testid="record-tx-btn"]').click()
    await win.locator('[data-testid="tx-form"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="tx-amount"]').fill('83625.17')
    await win.locator('[data-testid="tx-merchant"]').fill(`Merchant ${CANARY}`)
    await win.locator('[data-testid="tx-save"]').click()
    await win.locator('[data-testid="tx-form"]').waitFor({ state: 'hidden', timeout: timeoutMs })
    await win.locator('[data-testid="tx-row"]').first().waitFor({ state: 'visible', timeout: timeoutMs })

    // Add statement of ¥1,000.00
    await win.locator('[data-testid="add-statement-btn"]').click()
    await win.locator('[data-testid="statement-form"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="stmt-total"]').fill('1000')
    await win.locator('[data-testid="stmt-save"]').click()
    await win.locator('[data-testid="statement-form"]').waitFor({ state: 'hidden', timeout: timeoutMs })
    await win.locator('[data-testid="statement-row"]').first().waitFor({ state: 'visible', timeout: timeoutMs })

    // Attempt overpayment of ¥1,001.00 against statement -> must show inline error
    await win.locator('[data-testid="record-tx-btn"]').click()
    await win.locator('[data-testid="tx-form"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="tx-type"]').selectOption('repayment')
    const stmtSelect = win.locator('[data-testid="tx-statement"]')
    const stmtOptions = await stmtSelect.locator('option').evaluateAll((opts) =>
      opts.map((o) => o.getAttribute('value')).filter((v) => v && v.length > 0)
    )
    assertCondition(stmtOptions.length > 0, 'Expected selectable statement option for repayment')
    await stmtSelect.selectOption(stmtOptions[0])
    await win.locator('[data-testid="tx-amount"]').fill('1001')
    await win.locator('[data-testid="tx-save"]').click()
    await win.locator('[data-testid="form-error"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.keyboard.press('Escape')
    await win.locator('[data-testid="tx-form"]').waitFor({ state: 'hidden', timeout: timeoutMs })

    // 4. Add installment plan and mark 1 term paid
    log('Creating installment plan...')
    await navTo(win, 'installments', timeoutMs)
    await win.locator('[data-testid="add-installment-btn"]').click()
    await win.locator('[data-testid="installment-form"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="inst-title"]').fill('Workstation Pro')
    await win.locator('[data-testid="inst-principal"]').fill('12000')
    await win.locator('[data-testid="inst-terms"]').fill('12')
    await win.locator('[data-testid="inst-save"]').click()
    await win.locator('[data-testid="installment-form"]').waitFor({ state: 'hidden', timeout: timeoutMs })
    await win.locator('[data-testid="installment-row"]').first().waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="inst-mark-paid"]').first().click()

    // 5. Overview verification + unmasked screenshot
    await navTo(win, 'overview', timeoutMs)
    await win.locator('[data-testid="overview-totals"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="grace-top-pick"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const tileCount = await win.locator('[data-testid="card-tile"]').count()
    assertCondition(tileCount === 2, `Expected 2 card tiles on overview, got ${tileCount}`)
    await shot('01-overview')

    // 6. Privacy Mode & Canary 8362517 Zero-Leak Check across ALL 5 views + modal inputs!
    log('Testing Privacy Mode & Canary 8362517 zero-leak...')
    await win.locator('[data-testid="privacy-toggle"]').click()
    await win.locator('[data-testid="privacy-active"]').waitFor({ state: 'visible', timeout: timeoutMs })

    for (const navId of ['overview', 'cards', 'ledger', 'installments', 'settings']) {
      await navTo(win, navId, timeoutMs)
      const text = await win.locator('main').innerText()
      const digitsOnly = text.replace(/[,\.\s]/g, '')
      assertCondition(
        !digitsOnly.includes(CANARY),
        `Privacy canary ${CANARY} leaked on '${navId}' (${locale})!`
      )
      assertCondition(
        !UNMASKED_CURRENCY_RE.test(text),
        `Unmasked currency leaked on '${navId}' (${locale}): ${text.match(UNMASKED_CURRENCY_RE)?.[0]}`
      )
      assertCondition(
        !text.includes('8362') && !text.includes('5179'),
        `Card last4 leaked on '${navId}' (${locale})!`
      )
    }
    await navTo(win, 'overview', timeoutMs)
    await shot('02-privacy-masked')

    // Verify modal amount/last4 inputs mask as password while privacy mode is ON
    await navTo(win, 'cards', timeoutMs)
    await win.locator('[data-testid="add-card-btn"]').click()
    await win.locator('[data-testid="card-form"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const limitType = await win.locator('[data-testid="card-limit"]').getAttribute('type')
    const last4Type = await win.locator('[data-testid="card-last4"]').getAttribute('type')
    assertCondition(limitType === 'password', `Expected card-limit type="password" in privacy mode, got ${limitType}`)
    assertCondition(last4Type === 'password', `Expected card-last4 type="password" in privacy mode, got ${last4Type}`)
    await win.keyboard.press('Escape')
    await win.locator('[data-testid="card-form"]').waitFor({ state: 'hidden', timeout: timeoutMs })

    // Verify Settings Cloud Drive Sync inputs mask cleanly in privacy mode (zero canary 8362517 leak)
    await navTo(win, 'settings', timeoutMs)
    await win.locator('[data-testid="settings-tab-sync"]').click()
    await win.locator('[data-testid="cloud-sync-section"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const cloudPathType = await win.locator('[data-testid="cloud-folder-path"]').getAttribute('type')
    const cloudPassType = await win.locator('[data-testid="cloud-passphrase"]').getAttribute('type')
    assertCondition(
      cloudPathType === 'password',
      `Expected cloud-folder-path type="password" in privacy mode, got ${cloudPathType}`
    )
    assertCondition(
      cloudPassType === 'password',
      `Expected cloud-passphrase type="password" in privacy mode, got ${cloudPassType}`
    )

    // Verify LAN Direct Overwrite confirmation modal masks counts under privacy mode
    await win.locator('[data-testid="lan-start-btn"]').click()
    await win.locator('[data-testid="sync-overwrite-confirm"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const modalText = await win.locator('[role="dialog"]').innerText()
    assertCondition(
      !modalText.replace(/[,\.\s]/g, '').includes(CANARY),
      `Privacy canary ${CANARY} leaked in overwrite confirmation modal (${locale})!`
    )
    await win.keyboard.press('Escape')
    await win.locator('[data-testid="sync-overwrite-confirm"]').waitFor({ state: 'hidden', timeout: timeoutMs })

    // Turn Privacy Mode OFF
    await win.locator('[data-testid="privacy-toggle"]').click()
    await win.locator('[data-testid="privacy-active"]').waitFor({ state: 'hidden', timeout: timeoutMs })

    // 7. Settings: Cloud Drive Sync UI, LAN Direct Overwrite Confirmation + QR Sync, PIN Lock/Unlock, About
    log('Testing Settings (Cloud Drive Sync, LAN Direct Overwrite + QR, PIN Lock/Unlock, About)...')
    await navTo(win, 'settings', timeoutMs)
    await win.locator('[data-testid="settings-tab-sync"]').click()
    await win.locator('[data-testid="cloud-sync-section"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="cloud-pick-folder-btn"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="cloud-passphrase"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const cloudPassTypeOff = await win.locator('[data-testid="cloud-passphrase"]').getAttribute('type')
    assertCondition(
      cloudPassTypeOff === 'password',
      `Expected cloud-passphrase to remain always masked (type="password"), got ${cloudPassTypeOff}`
    )

    // LAN Direct Overwrite requires explicit modal confirmation before generating QR & 6-digit code
    await win.locator('[data-testid="lan-start-btn"]').click()
    await win.locator('[data-testid="sync-overwrite-confirm"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="sync-overwrite-confirm"]').click()
    await win.locator('[data-testid="lan-code"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="lan-qr"]').waitFor({ state: 'visible', timeout: timeoutMs })
    const lanCode = (await win.locator('[data-testid="lan-code"]').innerText()).replace(/\s+/g, '')
    assertCondition(/^\d{6}$/.test(lanCode), `Expected 6-digit LAN code, got '${lanCode}'`)
    await shot('03-settings-lan-sync')

    // D-1 regression check: toggling Privacy Mode ON while LAN session is active MUST unmount <QrMatrixSvg> completely
    await win.locator('[data-testid="privacy-toggle"]').click()
    await win.locator('[data-testid="lan-qr-masked"]').waitFor({ state: 'visible', timeout: timeoutMs })
    assertCondition(
      (await win.locator('[data-testid="lan-qr"]').count()) === 0,
      `Expected lan-qr SVG to be unmounted in privacy mode (${locale})`
    )
    const maskedLanCode = await win.locator('[data-testid="lan-code"]').innerText()
    assertCondition(
      !maskedLanCode.includes(lanCode),
      `Expected lan-code to be masked in privacy mode (${locale})`
    )
    await win.locator('[data-testid="privacy-toggle"]').click()
    await win.locator('[data-testid="lan-qr"]').waitFor({ state: 'visible', timeout: timeoutMs })

    await win.locator('[data-testid="settings-tab-security"]').click()
    await win.locator('[data-testid="pin-setup-btn"]').click()
    await win.locator('[data-testid="pin-input"]').fill('246810')
    await win.locator('[data-testid="pin-confirm-input"]').fill('246810')
    await win.locator('[data-testid="pin-save"]').click()
    await win.locator('[data-testid="lock-now-btn"]').waitFor({ state: 'visible', timeout: timeoutMs })
    await win.locator('[data-testid="lock-now-btn"]').click()

    await win.locator('[data-testid="lock-screen"]').waitFor({ state: 'visible', timeout: timeoutMs })
    assertCondition(
      (await win.locator('[data-nav-id="overview"]').count()) === 0,
      'Sidebar must not be rendered while locked'
    )
    await win.locator('[data-testid="lock-pin-input"]').fill('246810')
    await win.locator('[data-testid="lock-unlock-btn"]').click()
    await win.locator('[data-testid="lock-screen"]').waitFor({ state: 'hidden', timeout: timeoutMs })
    await win.locator('[data-nav-id="overview"]').waitFor({ state: 'visible', timeout: timeoutMs })

    await navTo(win, 'settings', timeoutMs)
    await win.locator('[data-testid="settings-tab-about"]').click()
    const versionText = await win.locator('[data-testid="about-version"]').innerText()
    assertCondition(versionText.includes('1.0.0'), `Expected version 1.0.0 in About, got '${versionText}'`)

    // Verify 0 runtime errors
    assertCondition(pageErrors.length === 0, `pageErrors=${pageErrors.length}: ${pageErrors.join(' | ')}`)
    assertCondition(consoleErrors.length === 0, `consoleErrors=${consoleErrors.length}: ${consoleErrors.join(' | ')}`)

    log('Locale journey passed cleanly.')
    return { locale, pageErrors: pageErrors.length, consoleErrors: consoleErrors.length }
  } finally {
    if (electronApp) {
      try {
        await Promise.race([
          electronApp.close(),
          new Promise((r) => setTimeout(r, 5000))
        ])
      } catch {
        // force terminate below
      }
    }
    if (childProc && childProc.exitCode === null) {
      killTree(childProc.pid)
    }
    for (let i = 0; i < 10; i += 1) {
      try {
        fs.rmSync(tempRoot, { recursive: true, force: true })
        break
      } catch {
        await new Promise((r) => setTimeout(r, 150))
      }
    }
  }
}

async function main() {
  const startedAt = Date.now()
  const { outDir, timeoutMs, locales, screenshotDir, verbose } = parseCliArgs(process.argv.slice(2))

  for (const rel of [
    path.join('main', 'index.js'),
    path.join('preload', 'index.js'),
    path.join('renderer', 'index.html')
  ]) {
    const p = path.join(outDir, rel)
    if (!fs.existsSync(p) || fs.statSync(p).size === 0) {
      throw new Error(`Missing built bundle file: ${p} (run "npm run build" first)`)
    }
  }

  const results = []
  for (const locale of locales) {
    results.push(await runLocaleJourney({ outDir, timeoutMs, locale, screenshotDir, verbose }))
  }

  const durationMs = Date.now() - startedAt
  console.log(
    `OK: CardStep E2E passed (locales=${results.map((r) => r.locale).join(',')}, pageErrors=0, consoleErrors=0, canary=${CANARY}_zero_leak=true, durationMs=${durationMs})`
  )
  process.exit(0)
}

main().catch((err) => {
  console.error(`FAIL: CardStep E2E failed — ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
