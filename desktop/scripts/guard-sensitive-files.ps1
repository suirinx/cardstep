# CI, Android CI and Release workflows run this against the checked-out index before any dependency script.
function Test-CardStepSensitivePath {
    param([Parameter(Mandatory)][string]$Path)
    $normalized = $Path -replace '\\', '/'
    $name = $normalized.Split('/')[-1]
    return (
        # Atomic-write stages and interrupted export / restore operations.
        $name -match '\.tmp($|[.-])' -or
        $name -match '^(\.env.*|\.npmrc)$' -or
        # Local ledgers (SQLite + WAL/SHM/journal/backup copies) and encrypted user archives.
        $name -match '\.sqlite|\.(db|csbackup)($|[.-])' -or
        $name -match '\.enc$' -or
        $name -match '\.(pem|key|p8|p12|pfx|keystore|jks|mobileprovision)$' -or
        $name -match '^(credentials|key|keystore|secrets)\.(json|properties)$' -or
        # Runtime sync / lock state and the WebDAV sync object.
        $name -match '^(sync-config|lock-config).*\.json$' -or
        $name -match '^cardstep-sync-v1\.enc($|[.-])'
    )
}

function Get-CardStepRepoFiles {
    param([Parameter(Mandatory)][string]$Root, [Parameter(Mandatory)][string]$Arguments)
    $psi = [System.Diagnostics.ProcessStartInfo]::new('git', $Arguments)
    $psi.WorkingDirectory = $Root
    $psi.RedirectStandardOutput = $true
    $psi.UseShellExecute = $false
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $proc = [System.Diagnostics.Process]::Start($psi)
    try {
        $raw = $proc.StandardOutput.ReadToEnd()
        $proc.WaitForExit()
        if ($proc.ExitCode -ne 0) { throw "git $Arguments failed with exit code $($proc.ExitCode)" }
    } finally {
        $proc.Dispose()
    }
    return @($raw -split "`0" | Where-Object { $_ -ne '' })
}

if ($MyInvocation.InvocationName -ne '.') {
    $ErrorActionPreference = 'Stop'
    $root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
    $scope = 'tracked'
    $files = Get-CardStepRepoFiles -Root $root -Arguments 'ls-files -z'
    if (!$files.Count) {
        # Fresh repository with an empty index: check everything that would be added (respects .gitignore).
        $scope = 'tracked + untracked'
        $files = Get-CardStepRepoFiles -Root $root -Arguments 'ls-files -z --cached --others --exclude-standard'
    }
    if (!$files.Count) { throw 'Sensitive-file guard found no repository files.' }
    $violations = @($files | Where-Object { Test-CardStepSensitivePath -Path $_ })
    if ($violations.Count) {
        throw "Sensitive-file guard rejected $($violations.Count) $scope file(s). Inspect the index locally."
    }
    Write-Output "Sensitive-file guard passed ($($files.Count) $scope files checked)."
}
