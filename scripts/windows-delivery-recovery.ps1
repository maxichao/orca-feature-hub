[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('Backup','Verify','Rehearse','Rollback')][string]$Mode,
  [Parameter(Mandatory)][string]$BackupPath,
  [string]$ConfirmRollback,
  [string]$Orca = 'orca'
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$key = 'local.feature-hub'
$root = Join-Path $env:APPDATA 'orca'
$installed = Join-Path $root "plugins/$key"
$dataDir = Join-Path $root "plugins-data/$key"
$config = Join-Path $env:USERPROFILE '.config/orca-feature-hub'
$lockFile = Join-Path $root 'plugins/plugins.lock.json'
$currentFile = Join-Path $installed 'current'
$provenance = Join-Path $root "plugins/.install-provenance/$key"

function Get-Inventory([string]$Folder) {
  $resolved = (Resolve-Path -LiteralPath $Folder).Path.TrimEnd('\','/')
  $entries = Get-ChildItem -LiteralPath $resolved -Force -Recurse
  if ($entries | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) { throw 'Unexpected link in backup files' }
  @(foreach ($file in ($entries | Where-Object { -not $_.PSIsContainer } | Sort-Object FullName)) {
    [ordered]@{
      path=$file.FullName.Substring($resolved.Length + 1).Replace('\','/')
      sha256=(Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
      bytes=$file.Length
    }
  })
}

function Copy-Checked([string]$From, [string]$To) {
  if (-not (Test-Path -LiteralPath $From)) { return }
  $item = Get-Item -LiteralPath $From -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected link at backup source' }
  if ($item.PSIsContainer) {
    $before = @(Get-Inventory $From) | ConvertTo-Json -Compress
    Copy-Item -LiteralPath $From -Destination $To -Recurse -Force
    if ((@(Get-Inventory $To) | ConvertTo-Json -Compress) -cne $before -or
        (@(Get-Inventory $From) | ConvertTo-Json -Compress) -cne $before) { throw 'Files changed while backing up; take a new snapshot' }
  } else {
    $before = (Get-FileHash -LiteralPath $From).Hash
    Copy-Item -LiteralPath $From -Destination $To -Force
    if ((Get-FileHash -LiteralPath $From).Hash -ne $before -or (Get-FileHash -LiteralPath $To).Hash -ne $before) { throw 'File changed while backing up' }
  }
}

function Get-Entry([string]$Path) {
  (Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json).plugins.$key
}

function Read-Verified([string]$Folder) {
  $payload = Join-Path $Folder 'payload'
  $manifest = Join-Path $Folder 'SHA256.json'
  if (-not (Test-Path -LiteralPath (Join-Path $Folder 'COMPLETE'))) { throw 'Backup is incomplete' }
  $stored = @(Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json)
  $actual = @(Get-Inventory $payload)
  if ($stored.Count -ne $actual.Count) { throw 'Backup file count does not match' }
  for ($i=0; $i -lt $actual.Count; $i++) {
    if ($stored[$i].path -cne $actual[$i].path -or $stored[$i].sha256 -ne $actual[$i].sha256 -or $stored[$i].bytes -ne $actual[$i].bytes) {
      throw ('Backup checksum failed: ' + $actual[$i].path)
    }
  }
  $saved = Get-Entry (Join-Path $payload 'plugins.lock.json')
  $pointer = (Get-Content -LiteralPath (Join-Path $payload 'current') -Raw).Trim()
  $package = Get-Content -LiteralPath (Join-Path $payload 'package/orca-plugin.json') -Raw | ConvertFrom-Json
  if ($package.id -cne 'feature-hub' -or $saved.contentHash -cne $pointer -or $package.version -ne $saved.version) { throw 'Backup version, identity or installed pointer do not match' }
  $storage = Get-Content -LiteralPath (Join-Path $payload 'data/storage.json') -Raw | ConvertFrom-Json
  if ($storage.featureHubState.version -ne 1 -or $storage.featureHubState.features -isnot [array]) { throw 'Saved feature state is invalid' }
  [pscustomobject]@{path=(Resolve-Path -LiteralPath $Folder).Path; version=$package.version; contentHash=$pointer; files=$actual.Count; featureCount=$storage.featureHubState.features.Count}
}

function Save-Baseline([string]$Folder) {
  if (Test-Path -LiteralPath $Folder) { throw 'Choose a new backup directory' }
  $saved = Get-Entry $lockFile
  $pointer = (Get-Content -LiteralPath $currentFile -Raw).Trim()
  if ($pointer -notmatch '^[0-9a-f]{64}$' -or $pointer -ne $saved.contentHash) { throw 'Installed Feature Hub state changed or is invalid' }
  $Folder = (New-Item -ItemType Directory -Path $Folder).FullName
  $payload = (New-Item -ItemType Directory -Path (Join-Path $Folder 'payload')).FullName
  Copy-Checked (Join-Path $installed $pointer) (Join-Path $payload 'package')
  Copy-Checked $dataDir (Join-Path $payload 'data')
  Copy-Checked $config (Join-Path $payload 'config')
  Copy-Checked $provenance (Join-Path $payload 'provenance')
  Copy-Checked $lockFile (Join-Path $payload 'plugins.lock.json')
  Copy-Checked $currentFile (Join-Path $payload 'current')
  $acl = [ordered]@{}
  foreach ($location in @($installed, $dataDir, $config, $provenance, $lockFile)) {
    if (Test-Path -LiteralPath $location) { $acl[$location] = (Get-Acl -LiteralPath $location).Sddl }
  }
  $acl | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $payload 'acl.json') -Encoding UTF8
  if ((Get-Entry $lockFile).contentHash -ne $pointer -or (Get-Content -LiteralPath $currentFile -Raw).Trim() -ne $pointer -or
      (@(Get-Inventory $dataDir) | ConvertTo-Json -Compress) -cne (@(Get-Inventory (Join-Path $payload 'data')) | ConvertTo-Json -Compress)) {
    throw 'Plugin changed during snapshot; use a new backup directory'
  }
  ConvertTo-Json -InputObject @(Get-Inventory $payload) -Depth 5 | Set-Content -LiteralPath (Join-Path $Folder 'SHA256.json') -Encoding UTF8
  Set-Content -LiteralPath (Join-Path $Folder 'COMPLETE') -Value $pointer -Encoding ASCII
  Read-Verified $Folder
}

switch ($Mode) {
  'Backup' { Save-Baseline $BackupPath }
  'Verify' { Read-Verified $BackupPath }
  'Rehearse' {
    $saved = Read-Verified $BackupPath
    $scratch = Join-Path ([IO.Path]::GetTempPath()) ('orca-feature-hub-rehearsal-' + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $scratch | Out-Null
    Copy-Checked (Join-Path $saved.path 'payload') (Join-Path $scratch 'payload')
    Copy-Checked (Join-Path $saved.path 'SHA256.json') (Join-Path $scratch 'SHA256.json')
    Copy-Checked (Join-Path $saved.path 'COMPLETE') (Join-Path $scratch 'COMPLETE')
    $restored = Read-Verified $scratch
    $validation = & $Orca plugin validate (Join-Path $scratch 'payload/package') --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $validation.ok -or $validation.result.plugin.pluginKey -ne $key) { throw 'Recovered package failed Orca validation' }
    $restored | Add-Member -NotePropertyName liveInstallChanged -NotePropertyValue $false -PassThru
  }
  'Rollback' {
    $saved = Read-Verified $BackupPath
    if ($ConfirmRollback -cne "ROLLBACK $($saved.version)") { throw "Use -ConfirmRollback 'ROLLBACK $($saved.version)' to confirm" }
    $post = Save-Baseline ($saved.path + '-before-rollback-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    Write-Host ('Preserved current package and data: ' + $post.path)
    $package = Join-Path $saved.path 'payload/package'
    # Keep today's live storage and the other installed plugins. Never restore the full lock file over them.
    $result = & $Orca plugin install $package --environment local --json | ConvertFrom-Json
    $fingerprint = $result.error.data.approvalFingerprint
    if ($LASTEXITCODE -eq 3 -and $result.error.data.pluginKey -eq $key -and
        $result.error.data.version -eq $saved.version -and $result.error.data.contentIdentity -eq $saved.contentHash -and
        $fingerprint -match '^ap1-[a-zA-Z0-9_-]+$') {
      $result = & $Orca plugin install $package --environment local --approve $fingerprint --json | ConvertFrom-Json
    }
    if ($LASTEXITCODE -ne 0 -or -not $result.ok) { throw ('Orca refused rollback: ' + $result.error.code) }
    $entry = Get-Entry $lockFile
    if ($entry.version -ne $saved.version -or $entry.contentHash -ne $saved.contentHash) { throw 'Restored package did not match the verified backup' }
    [pscustomobject]@{version=$entry.version; contentHash=$entry.contentHash; preservedDataBackup=$post.path; dataRestored=$false}
  }
}
