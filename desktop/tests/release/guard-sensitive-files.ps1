$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../../scripts/guard-sensitive-files.ps1')

$blocked = @(
    'cardstep.db', 'data/cardstep.db-wal', 'private.db-shm', 'data/cardstep.db-journal', 'saved.db.bak',
    'ledger.sqlite', 'ledger.sqlite3-journal', 'data/ledger.sqlite-wal', 'backup.sqlite2', 'db.sqlite.bak',
    'daily.csbackup', 'backups/2026-12-20.csbackup', 'export.csbackup.tmp', 'restore.csbackup-part',
    'cardstep-sync-v1.enc', 'staging/cardstep-sync-v1.enc.tmp', 'payload.enc', 'data\sync\remote.enc',
    'sync-config.json', 'sync-config.bak.json', 'security/lock-config.json', 'lock-config.bak.json',
    '.env', '.envrc', '.env.production', 'sub/.npmrc', 'cert.PFX', 'key.pem', 'key.p8',
    'key.key', 'key.p12', 'key.keystore', 'release.jks', 'credentials.json', 'key.properties', 'keystore.properties',
    'secrets.json', '.cs-export-123-test.tmp', 'data/.restore-ops/abc/journal.json.tmp-123-abc',
    'security/.lock-config.tmp.123.aabbccddeeff'
)
foreach ($item in $blocked) {
    if (!(Test-CardStepSensitivePath -Path $item)) { throw "Guard missed $item" }
}
$allowed = @(
    'desktop/src/main/backup/csbackup.ts', 'desktop/src/main/sync/encryption.ts', 'desktop/src/main/db/schema-v1.sql',
    'desktop/tests/main/db-safety.test.ts', 'desktop/resources/icon.png', 'desktop/resources/icon.ico',
    'desktop/resources/icon.icns', 'desktop/build/entitlements.mac.plist',
    'docs/CARDSTEP_V1_CONTRACT.md', 'docs/assets/cardstep-master.svg', 'PRIVACY.md',
    'android/app/src/main/kotlin/io/github/suirinx/cardstep/sync/SyncConfigStore.kt',
    'android/gradle/libs.versions.toml', 'desktop/package-lock.json'
)
foreach ($item in $allowed) {
    if (Test-CardStepSensitivePath -Path $item) { throw "Guard rejected $item" }
}

# Verify the shared composite guard action runs both scripts in order.
$guardActionPath = Join-Path $PSScriptRoot '../../../.github/actions/cardstep-guards/action.yml'
if (!(Test-Path -LiteralPath $guardActionPath)) {
    throw "Missing composite guard action: $guardActionPath"
}
$actionYaml = Get-Content -Raw -LiteralPath $guardActionPath
$actionScan = $actionYaml.IndexOf('run: ./desktop/scripts/guard-sensitive-files.ps1')
$actionTest = $actionYaml.IndexOf('run: ./desktop/tests/release/guard-sensitive-files.ps1')
if ($actionScan -lt 0 -or $actionTest -le $actionScan) {
    throw 'cardstep-guards composite action must run guard-sensitive-files.ps1 before its test script.'
}

# Require ci & release workflows to invoke ./.github/actions/cardstep-guards after checkout and before npm ci.
foreach ($workflow in 'ci', 'release') {
    $yaml = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot "../../../.github/workflows/$workflow.yml")
    $checkout = $yaml.IndexOf('uses: actions/checkout@')
    $guards = $yaml.IndexOf('uses: ./.github/actions/cardstep-guards')
    $install = $yaml.IndexOf('run: npm ci')
    if ($checkout -lt 0 -or $guards -le $checkout -or $install -le $guards) {
        throw "$workflow must invoke ./.github/actions/cardstep-guards after checkout and before npm ci."
    }
}

$androidYaml = Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot '../../../.github/workflows/android-ci.yml')
$androidCheckout = $androidYaml.IndexOf('uses: actions/checkout@')
$androidGuards = $androidYaml.IndexOf('uses: ./.github/actions/cardstep-guards')
$androidGradle = $androidYaml.IndexOf('./gradlew')
if ($androidCheckout -lt 0 -or $androidGuards -le $androidCheckout -or $androidGradle -le $androidGuards) {
    throw 'android-ci must invoke ./.github/actions/cardstep-guards after checkout and before Gradle runs.'
}

Write-Output "Sensitive-file tests passed ($($blocked.Count) blocked, $($allowed.Count) allowed, composite action + 3 workflows)."
