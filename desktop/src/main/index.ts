// Main process entry for 卡阶 · CardStep Desktop v1.0.0.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  powerMonitor,
  safeStorage,
  session,
  shell
} from 'electron'
import { IPC_CHANNELS, type AppEvent } from '../shared/ipc'
import { APP_ID } from '../shared/types'
import { CardStepRepository } from './db/repository'
import { SqliteEngine } from './db/sqliteEngine'
import { registerIpcHandlers } from './ipc/registerIpc'
import { SecurityGuard, type TrustedOriginOptions } from './security/guard'
import { DeviceLockStore, resolveLockConfigPath } from './security/lockStore'
import { ReminderScheduler } from './services/reminders/reminderScheduler'
import { LanSyncServer } from './services/sync/lanSync'
import { SyncCredentialStore, type SecretCipher } from './services/sync/syncCredentialStore'
import { detectInstallKind, UpdateService } from './services/updates/updateService'

// ---------------------------------------------------------------------------
// App identity, GPU safe mode & userData isolation (BEFORE app.whenReady)
// ---------------------------------------------------------------------------

const isStep0Probe = process.env.CARDSTEP_STEP0_PROBE === '1'
let probeTempDir: string | null = null

app.setName('CardStep')
if (process.platform === 'win32') {
  app.setAppUserModelId(APP_ID)
}

if (isStep0Probe) {
  probeTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cardstep-step0-'))
  app.setPath('userData', path.join(probeTempDir, 'userData'))
} else if (process.env.CARDSTEP_USER_DATA_DIR && process.env.CARDSTEP_USER_DATA_DIR.trim().length > 0) {
  app.setPath('userData', path.resolve(process.env.CARDSTEP_USER_DATA_DIR.trim()))
} else if (!app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'CardStep-Dev'))
}

// Windows 2D WARP safe default unless --enable-gpu is explicitly requested
const wantsGpu = process.argv.includes('--enable-gpu') && process.env.CARDSTEP_DISABLE_GPU !== '1'
if (!wantsGpu) {
  app.disableHardwareAcceleration()
  app.commandLine.appendSwitch('disable-gpu')
}

// ---------------------------------------------------------------------------
// Step 0 Packaged Smoke Probe (`CARDSTEP_STEP0_PROBE=1`)
// ---------------------------------------------------------------------------

interface Step0ProbeVerdict {
  ok: boolean
  electronVersion: string
  nodeVersion: string
  isPackaged: boolean
  execPath: string
  nodeSqliteAvailable: boolean
  journalMode: string | null
  synchronous: number | null
  foreignKeys: number | null
  walOk: boolean
  txCommitOk: boolean
  vacuumIntoOk: boolean
  mainIntegrityCheck: string | null
  backupIntegrityCheck: string | null
  reopenPersisted: boolean
  realSchemaStartupQueryOk: boolean
  error?: string
}

async function runStep0Probe(): Promise<Step0ProbeVerdict> {
  const workDir = probeTempDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'cardstep-step0-'))
  const dbPath = path.join(workDir, 'probe.db')
  const backupPath = path.join(workDir, 'probe-backup.db')

  const verdict: Step0ProbeVerdict = {
    ok: false,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    isPackaged: app.isPackaged,
    execPath: process.execPath,
    nodeSqliteAvailable: false,
    journalMode: null,
    synchronous: null,
    foreignKeys: null,
    walOk: false,
    txCommitOk: false,
    vacuumIntoOk: false,
    mainIntegrityCheck: null,
    backupIntegrityCheck: null,
    reopenPersisted: false,
    realSchemaStartupQueryOk: false
  }

  try {
    const { DatabaseSync } = await import('node:sqlite')
    if (typeof DatabaseSync !== 'function') {
      throw new Error('node:sqlite DatabaseSync unavailable')
    }
    verdict.nodeSqliteAvailable = true

    const db = new DatabaseSync(dbPath)
    try {
      const jm = db.prepare('PRAGMA journal_mode = WAL').get() as { journal_mode?: string } | undefined
      db.exec('PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;')
      const syncRow = db.prepare('PRAGMA synchronous').get() as { synchronous?: number } | undefined
      const fkRow = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys?: number } | undefined
      verdict.journalMode = jm?.journal_mode?.toLowerCase() ?? null
      verdict.synchronous = typeof syncRow?.synchronous === 'number' ? syncRow.synchronous : null
      verdict.foreignKeys = typeof fkRow?.foreign_keys === 'number' ? fkRow.foreign_keys : null
      verdict.walOk =
        verdict.journalMode === 'wal' && verdict.synchronous === 2 && verdict.foreignKeys === 1

      db.exec('CREATE TABLE probe_t (id TEXT PRIMARY KEY, v INTEGER NOT NULL);')
      db.exec('BEGIN IMMEDIATE')
      db.prepare('INSERT INTO probe_t (id, v) VALUES (?, ?)').run('k1', 42)
      db.exec('COMMIT')
      verdict.txCommitOk = true

      const escaped = backupPath.replace(/'/g, "''")
      db.exec(`VACUUM INTO '${escaped}'`)
      const ic = db.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined
      verdict.mainIntegrityCheck = ic?.integrity_check ?? null
    } finally {
      db.close()
    }

    const bdb = new DatabaseSync(backupPath, { readOnly: true })
    try {
      const bic = bdb.prepare('PRAGMA integrity_check').get() as { integrity_check?: string } | undefined
      verdict.backupIntegrityCheck = bic?.integrity_check ?? null
      const row = bdb.prepare('SELECT v FROM probe_t WHERE id = ?').get('k1') as { v?: number } | undefined
      verdict.vacuumIntoOk = verdict.backupIntegrityCheck === 'ok' && row?.v === 42
    } finally {
      bdb.close()
    }

    const rdb = new DatabaseSync(dbPath, { readOnly: true })
    try {
      const row = rdb.prepare('SELECT v FROM probe_t WHERE id = ?').get('k1') as { v?: number } | undefined
      verdict.reopenPersisted = row?.v === 42
    } finally {
      rdb.close()
    }

    // Real production canonical schema startup probe
    const realDbPath = path.join(workDir, 'cardstep-real.db')
    const engine = new SqliteEngine(realDbPath)
    const st = engine.open()
    const repo = new CardStepRepository(engine)
    const snap = repo.getSnapshot('2026-12-20')
    verdict.realSchemaStartupQueryOk = st.mode === 'ok' && Array.isArray(snap.cards)
    engine.close()

    verdict.ok =
      verdict.nodeSqliteAvailable &&
      verdict.walOk &&
      verdict.txCommitOk &&
      verdict.vacuumIntoOk &&
      verdict.reopenPersisted &&
      verdict.realSchemaStartupQueryOk
  } catch (err) {
    verdict.error = err instanceof Error ? err.message : String(err)
  }

  return verdict
}

// ---------------------------------------------------------------------------
// Production Desktop Lifecycle
// ---------------------------------------------------------------------------

let mainWindow: BrowserWindow | null = null
let engine: SqliteEngine | null = null
let guard: SecurityGuard | null = null
let reminders: ReminderScheduler | null = null
let lanServer: LanSyncServer | null = null
let disposeIpc: (() => void) | null = null

function resolveAppIconPath(): string | undefined {
  const candidates = [
    path.join(process.resourcesPath, 'icon.ico'),
    path.join(app.getAppPath(), 'resources', 'icon.ico'),
    path.resolve(__dirname, '../../resources/icon.ico')
  ]
  return candidates.find((p) => fs.existsSync(p))
}

function createSecretCipher(): SecretCipher {
  return {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plaintext: string) => safeStorage.encryptString(plaintext),
    decrypt: (ciphertext: Buffer) => safeStorage.decryptString(ciphertext)
  }
}

function emitToWindow(event: AppEvent): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(IPC_CHANNELS.event, event)
  }
}

async function bootApplication(): Promise<void> {
  if (isStep0Probe) {
    const verdict = await runStep0Probe()
    const outPath = process.env.CARDSTEP_STEP0_OUT
    if (outPath) {
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, JSON.stringify(verdict, null, 2) + '\n', 'utf8')
    }
    console.log(`CARDSTEP_STEP0_VERDICT=${JSON.stringify(verdict)}`)
    if (probeTempDir) {
      try {
        fs.rmSync(probeTempDir, { recursive: true, force: true })
      } catch {
        // ignore temp cleanup errors
      }
    }
    app.exit(verdict.ok ? 0 : 1)
    return
  }

  // Enforce single instance for production sessions (skip when isolated userData is passed for E2E)
  if (!process.env.CARDSTEP_USER_DATA_DIR) {
    const gotLock = app.requestSingleInstanceLock()
    if (!gotLock) {
      app.quit()
      return
    }
    app.on('second-instance', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore()
        mainWindow.show()
        mainWindow.focus()
      }
    })
  }

  Menu.setApplicationMenu(null)

  const userDataDir = app.getPath('userData')
  fs.mkdirSync(userDataDir, { recursive: true })

  // 1. Open canonical SQLite engine + repository
  engine = new SqliteEngine(path.join(userDataDir, 'cardstep.db'))
  engine.open()
  const repo = new CardStepRepository(engine)

  // Allow E2E / first-launch locale seeding cleanly when DB is brand new
  const initialLocaleEnv = process.env.CARDSTEP_INITIAL_LOCALE
  if (
    engine.isWritable &&
    (initialLocaleEnv === 'zh-CN' || initialLocaleEnv === 'en')
  ) {
    repo.updateSettings({ locale: initialLocaleEnv })
  }

  // 2. Security guard & PIN lock store
  const lockStore = new DeviceLockStore(resolveLockConfigPath(userDataDir))
  guard = new SecurityGuard(lockStore, (locked) => {
    if (locked) {
      void lanServer?.stop()
      emitToWindow({ type: 'locked' })
    }
  })
  const initialSettings = repo.getSettings()
  guard.setIdleLockMinutes(initialSettings.idleLockMinutes)
  guard.startIdleWatch()

  powerMonitor.on('suspend', () => guard?.handleSystemSuspendOrLock())
  powerMonitor.on('lock-screen', () => guard?.handleSystemSuspendOrLock())

  // 3. Sync, Reminders & Updates services
  const credStore = new SyncCredentialStore(
    path.join(userDataDir, 'sync-config.json'),
    createSecretCipher()
  )
  lanServer = new LanSyncServer(repo)

  reminders = new ReminderScheduler({
    getAlerts: () => {
      const snap = repo.getSnapshot()
      const settings = repo.getSettings()
      const cardNames = new Map(snap.cards.map((c) => [c.id, c.name]))
      return {
        today: snap.today,
        alerts: snap.dueAlerts,
        cardNames,
        locale: settings.locale,
        privacyMode: settings.privacyMode || (guard?.lock.isLocked ?? false),
        remindersEnabled: settings.remindersEnabled
      }
    },
    sendNotification: (payload) => {
      if (!Notification.isSupported()) return
      const n = new Notification({
        title: payload.title,
        body: payload.body,
        silent: false
      })
      n.on('click', () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore()
          mainWindow.show()
          mainWindow.focus()
          emitToWindow({ type: 'navigate', view: 'overview' })
        }
      })
      n.show()
    }
  })
  if (engine.isWritable) {
    reminders.start()
  }

  const updates = new UpdateService({
    updatesDir: path.join(userDataDir, 'updates'),
    installKind: detectInstallKind(app.isPackaged),
    openPath: async (targetPath) => {
      const err = await shell.openPath(targetPath)
      if (err) throw new Error(err)
    },
    showItemInFolder: (targetPath) => shell.showItemInFolder(targetPath),
    openExternal: (url) => shell.openExternal(url)
  })

  // 4. Register strict CSP header for packaged builds & register IPC BEFORE loading renderer
  const rendererHtmlPath = path.join(__dirname, '../renderer/index.html')
  const devServerUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined
  const originOpts: TrustedOriginOptions = {
    isPackaged: app.isPackaged,
    rendererHtmlPath,
    devServerUrl
  }

  if (app.isPackaged) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({
        responseHeaders: {
          ...details.responseHeaders,
          'Content-Security-Policy': [
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
          ]
        }
      })
    })
  }

  disposeIpc = registerIpcHandlers({
    isPackaged: app.isPackaged,
    originOpts,
    getWindow: () => mainWindow,
    emitEvent: emitToWindow,
    engine,
    repo,
    guard,
    credStore,
    lanServer,
    reminders,
    updates
  })

  // 5. Create hardened BrowserWindow (`deferLoad: true` — IPC already registered)
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: '卡阶 · CardStep',
    backgroundColor: '#0E1214',
    icon: resolveAppIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      spellcheck: false
    }
  })

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!devServerUrl || !targetUrl.startsWith(devServerUrl)) {
      event.preventDefault()
    }
  })

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show()
  })
  mainWindow.on('closed', () => {
    mainWindow = null
  })

  if (devServerUrl) {
    await mainWindow.loadURL(devServerUrl)
  } else {
    await mainWindow.loadFile(rendererHtmlPath)
  }
}

app.whenReady().then(() => {
  void bootApplication()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('before-quit', () => {
  reminders?.stop()
  guard?.stopIdleWatch()
  void lanServer?.stop()
  disposeIpc?.()
  disposeIpc = null
  engine?.close()
  engine = null
})
