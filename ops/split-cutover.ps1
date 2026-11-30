<#
.SYNOPSIS
  One-shot handoff worker: pre-split Toolkit staged autostart -> spig-dsh-supervisor.
.DESCRIPTION
  Actions: Prepare | Queue | Run | Recover | QueueRollback | Finalize.
  Queue/QueueRollback schedule Task Scheduler workers; Run/Recover execute them.
  Run/Recover refuse to execute from inside either target process tree or with
  inconclusive ancestry. No -Force bypass exists. Every state persists to
  P/migration/<GUID>/journal.jsonl before the side effect it gates.
  Exit codes: 0 ok, 2 bad args, 3 guard refusal, 4 verify failed,
  5 install failed, 6 inside-tree, 7 port occupied.
#>
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('Prepare', 'Queue', 'Run', 'Recover', 'QueueRollback', 'Finalize')]
  [string]$Action,
  [Parameter(Mandatory = $true)][string]$DshHome,
  [Parameter(Mandatory = $true)][string]$Transaction,
  [string]$SupervisorRepo = '',
  [switch]$ManualRollback
)

$ErrorActionPreference = 'Stop'
$DshHome = [IO.Path]::GetFullPath($DshHome)
if ($Transaction -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') {
  Write-Error 'Transaction must be a GUID.' -ErrorAction Continue
  exit 2
}

$PNew = Join-Path $DshHome 'plugins\spig-dsh-supervisor'
$SNew = Join-Path $PNew 'autostart'
$POld = Join-Path $DshHome 'plugins\spig-dsh-toolkit\autostart'
$TxnDir = Join-Path $PNew "migration\$Transaction"
$Journal = Join-Path $TxnDir 'journal.jsonl'
$Receipt = Join-Path $TxnDir 'receipt.json'
$WorkerCopy = Join-Path $TxnDir 'worker.ps1'
$TaskName = 'DSH Browser Supervisor'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

function Write-Journal([string]$state, [hashtable]$data) {
  New-Item -ItemType Directory -Force -Path $TxnDir | Out-Null
  $entry = [ordered]@{ at = ([DateTime]::UtcNow.ToString('o')); state = $state; pid = $PID }
  foreach ($k in $data.Keys) { $entry[$k] = $data[$k] }
  ($entry | ConvertTo-Json -Compress) | Add-Content -LiteralPath $Journal -Encoding UTF8
}

function Get-OwnAncestry {
  $chain = @()
  try {
    $p = $PID
    for ($i = 0; $i -lt 24 -and $p -gt 0; $i++) {
      $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $p" -ErrorAction Stop
      if (-not $proc.ParentProcessId) { break }
      $p = [int]$proc.ParentProcessId
      $chain += $p
    }
  } catch { return $null }
  return $chain
}

function Test-InsideTree([int[]]$treePids) {
  $chain = Get-OwnAncestry
  if ($null -eq $chain) { return $null }  # inconclusive: caller must refuse
  foreach ($id in $treePids) { if ($chain -contains $id) { return $true } }
  return $false
}

function Read-VerifiedPid([string]$jsonPath) {
  if (-not (Test-Path -LiteralPath $jsonPath)) { return $null }
  try {
    $record = Get-Content -LiteralPath $jsonPath -Raw | ConvertFrom-Json
    $id = [int]$record.pid
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $id" -ErrorAction SilentlyContinue
    if (-not $proc.CreationDate) { return $null }
    $expected = if ($record.startTimeUtc -is [datetime]) { $record.startTimeUtc.ToUniversalTime() } else { [DateTimeOffset]::Parse($record.startTimeUtc, [Globalization.CultureInfo]::InvariantCulture).UtcDateTime }
    if ([Math]::Abs((([datetime]$proc.CreationDate).ToUniversalTime() - $expected).TotalSeconds) -le 1) { return $id }
  } catch {}
  return $null
}

function Get-Port3080Owner {
  try {
    $c = Get-NetTCPConnection -State Listen -LocalPort 3080 -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { return [int]$c.OwningProcess }
  } catch {}
  return $null
}

function Wait-PortFree([int]$timeoutSec) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  $emptyReads = 0
  do {
    if (-not (Get-Port3080Owner)) { $emptyReads += 1 } else { $emptyReads = 0 }
    if ($emptyReads -ge 2) { return $true }
    Start-Sleep -Milliseconds 500
  } while ((Get-Date) -lt $deadline)
  return $false
}

function Wait-Health([int]$timeoutSec) {
  $deadline = (Get-Date).AddSeconds($timeoutSec)
  $good = 0
  do {
    try {
      $resp = Invoke-WebRequest 'http://127.0.0.1:3080/__dsh_health' -TimeoutSec 3 -MaximumRedirection 0 -UseBasicParsing
      if ($resp.StatusCode -eq 200 -and $resp.Content.Trim() -eq 'ok') { $good += 1 } else { $good = 0 }
    } catch { $good = 0 }
    if ($good -ge 2) { return $true }
    Start-Sleep -Milliseconds 2000
  } while ((Get-Date) -lt $deadline)
  return $false
}

function Get-TaskActionText {
  $t = Get-ScheduledTask -TaskPath '\' -TaskName $TaskName -ErrorAction SilentlyContinue
  if (-not $t) { return $null }
  return [string]$t.Actions[0].Arguments
}

switch ($Action) {
  'Prepare' {
    if (-not $SupervisorRepo) { Write-Error 'Prepare requires -SupervisorRepo pointing at the new release.' -ErrorAction Continue; exit 2 }
    $releaseAutostart = Join-Path ([IO.Path]::GetFullPath($SupervisorRepo)) 'autostart'
    $requiredFiles = @(
      'dsh-autostart/LICENSE', 'dsh-autostart/README.md', 'dsh-autostart/control-dsh.cmd',
      'dsh-autostart/dsh-control.ps1', 'dsh-autostart/dsh-web-launcher.ps1',
      'dsh-autostart/install-control-shortcut.ps1', 'dsh-autostart/install-supervisor.ps1',
      'dsh-autostart/profile-recovery.ps1', 'dsh-autostart/setup.cmd', 'dsh-autostart/supervisor-control.ps1',
      'dsh-navegador.mjs', 'dsh-picker-browse.patch.yml',
      'local-web-proxy.mjs'
    )
    foreach ($rel in $requiredFiles) {
      if (-not (Test-Path -LiteralPath (Join-Path $releaseAutostart $rel))) { Write-Error "release is missing staged file: $rel" -ErrorAction Continue; exit 2 }
    }
    $oldLauncher = Join-Path $POld 'runtime\dsh-autostart\dsh-web-launcher.ps1'
    if (-not (Test-Path -LiteralPath $oldLauncher)) { Write-Error "expected old staged launcher missing: $oldLauncher" -ErrorAction Continue; exit 4 }
    $oldConfig = $null
    try { $oldConfig = Get-Content -LiteralPath (Join-Path $POld 'config.json') -Raw | ConvertFrom-Json } catch {}
    $oldPref = $null
    try {
      $toolkitSettings = Get-Content -LiteralPath (Join-Path $DshHome 'plugins\spig-dsh-toolkit\general-configs.json') -Raw | ConvertFrom-Json
      $sb = if ($toolkitSettings.settings) { $toolkitSettings.settings.sidebarBottom } else { $toolkitSettings.sidebarBottom }
      if ($null -ne $sb.restartButton) { $oldPref = [bool]$sb.restartButton }
    } catch {}
    $taskXml = $null
    try { $taskXml = Export-ScheduledTask -TaskPath '\' -TaskName $TaskName -ErrorAction Stop } catch {}
    if (-not $taskXml) { Write-Error 'could not export the current DSH Browser Supervisor task' -ErrorAction Continue; exit 4 }
    $oldWeb = Read-VerifiedPid (Join-Path $POld 'run\dsh-web.json')
    $oldSup = Read-VerifiedPid (Join-Path $POld 'run\supervisor.json')
    $snapshot = [ordered]@{
      dshHome = $DshHome
      releaseAutostart = $releaseAutostart
      oldLauncher = $oldLauncher
      oldBindMode = $oldConfig.bindMode
      oldPreference = $oldPref
      oldWrapperPid = $oldWeb
      oldSupervisorPid = $oldSup
      portOwner = (Get-Port3080Owner)
      taskAction = (Get-TaskActionText)
    }
    New-Item -ItemType Directory -Force -Path $TxnDir | Out-Null
    ($snapshot | ConvertTo-Json -Depth 4) | Set-Content -LiteralPath (Join-Path $TxnDir 'snapshot.json') -Encoding UTF8
    $taskXml | Set-Content -LiteralPath (Join-Path $TxnDir 'original-task.xml') -Encoding Unicode
    # Read-back verification: never trust a backup that cannot be reread.
    try {
      $null = Get-Content -LiteralPath (Join-Path $TxnDir 'snapshot.json') -Raw | ConvertFrom-Json
      $back = Get-Content -LiteralPath (Join-Path $TxnDir 'original-task.xml') -Raw
      if (-not $back -or $back.Length -lt 100) { throw 'task backup unreadable' }
    } catch { Write-Error "backup read-back failed: $($_.Exception.Message)" -ErrorAction Continue; exit 4 }
    Write-Journal 'prepared' @{ snapshot = 'snapshot.json' }
    Write-Output "prepared transaction $Transaction"
  }

  'Queue' {
    if (-not (Test-Path -LiteralPath $Journal)) { Write-Error 'Prepare first: journal missing' -ErrorAction Continue; exit 2 }
    Copy-Item -LiteralPath $PSCommandPath -Destination $WorkerCopy -Force
    $userId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $actionArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$WorkerCopy`" -Action Run -DshHome `"$DshHome`" -Transaction $Transaction"
    $runAction = New-ScheduledTaskAction -Execute $powershell -Argument $actionArgs -WorkingDirectory $TxnDir
    $principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskPath '\' -TaskName "DSH Split Cutover $Transaction" -Action $runAction -Principal $principal -Settings $settings -Force | Out-Null
    $recArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$WorkerCopy`" -Action Recover -DshHome `"$DshHome`" -Transaction $Transaction"
    $recAction = New-ScheduledTaskAction -Execute $powershell -Argument $recArgs -WorkingDirectory $TxnDir
    $trigger = New-ScheduledTaskTrigger -Once -At ((Get-Date).AddMinutes(5))
    Register-ScheduledTask -TaskPath '\' -TaskName "DSH Split Recovery $Transaction" -Action $recAction -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Write-Journal 'queued' @{}
    Write-Output "queued transaction $Transaction (recovery armed +5min)"
  }

  'Run' {
    $snapshot = Get-Content -LiteralPath (Join-Path $TxnDir 'snapshot.json') -Raw | ConvertFrom-Json
    $oldLauncher = [string]$snapshot.oldLauncher
    $oldWeb = Read-VerifiedPid (Join-Path $POld 'run\dsh-web.json')
    $oldSup = Read-VerifiedPid (Join-Path $POld 'run\supervisor.json')
    $inside = Test-InsideTree (@($oldWeb, $oldSup) | Where-Object { $_ })
    if ($null -eq $inside -or $inside -eq $true) { Write-Journal 'refused' @{ reason = 'inconclusive-or-inside-tree' }; Write-Error 'refusing: inconclusive ancestry or running inside a target tree' -ErrorAction Continue; exit 6 }
    Write-Journal 'stopping-old' @{}
    Disable-ScheduledTask -TaskPath '\' -TaskName $TaskName -ErrorAction SilentlyContinue | Out-Null
    $oldStop = & $powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $oldLauncher -Stop -StateDir $POld
    $deadline = (Get-Date).AddSeconds(20)
    do {
      $oldWeb = Read-VerifiedPid (Join-Path $POld 'run\dsh-web.json')
      $oldSup = Read-VerifiedPid (Join-Path $POld 'run\supervisor.json')
      if (-not $oldWeb -and -not $oldSup) { break }
      Start-Sleep -Milliseconds 500
    } while ((Get-Date) -lt $deadline)
    if ($oldSup) {
      $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $oldSup" -ErrorAction SilentlyContinue
      if ($proc -and $proc.CommandLine -like '*dsh-web-launcher.ps1*') { Stop-Process -Id $oldSup -Force -ErrorAction SilentlyContinue }
    }
    Write-Journal 'old-stopped' @{}
    if (-not (Wait-PortFree 15)) { Write-Journal 'rolling-back' @{ reason = 'port-occupied' }; Write-Error 'port 3080 still occupied after stopping the old supervisor' -ErrorAction Continue; exit 7 }
    Write-Journal 'installing-new' @{}
    $releaseAutostart = [string]$snapshot.releaseAutostart
    if (-not $releaseAutostart -or -not (Test-Path -LiteralPath (Join-Path $releaseAutostart 'dsh-navegador.mjs'))) { Write-Journal 'rolling-back' @{ reason = 'release-missing' }; Write-Error 'release autostart not found in snapshot' -ErrorAction Continue; exit 4 }
    # Stage the new runtime from the release (mirrors syncAutostartRuntime:
    # digest = sha256 over rel + NUL + bytes + NUL per allowlisted entry).
    $runtimeFiles = @(
      'dsh-autostart/LICENSE', 'dsh-autostart/README.md', 'dsh-autostart/control-dsh.cmd',
      'dsh-autostart/dsh-control.ps1', 'dsh-autostart/dsh-web-launcher.ps1',
      'dsh-autostart/install-control-shortcut.ps1', 'dsh-autostart/install-supervisor.ps1',
      'dsh-autostart/profile-recovery.ps1', 'dsh-autostart/setup.cmd', 'dsh-autostart/supervisor-control.ps1',
      'dsh-navegador.mjs', 'dsh-picker-browse.patch.yml',
      'local-web-proxy.mjs'
    )
    $sha = [Security.Cryptography.SHA256]::Create()
    $nul = [byte[]]@(0)
    foreach ($rel in $runtimeFiles) {
      $rb = [Text.Encoding]::UTF8.GetBytes($rel)
      $sha.TransformBlock($rb, 0, $rb.Length, $null, 0) | Out-Null
      $sha.TransformBlock($nul, 0, 1, $null, 0) | Out-Null
      $fb = [IO.File]::ReadAllBytes((Join-Path $releaseAutostart $rel))
      if ($fb.Length -gt 0) { $sha.TransformBlock($fb, 0, $fb.Length, $null, 0) | Out-Null }
      $sha.TransformBlock($nul, 0, 1, $null, 0) | Out-Null
    }
    $sha.TransformFinalBlock($nul, 0, 0) | Out-Null
    $sourceSha = ([BitConverter]::ToString($sha.Hash)).Replace('-', '').ToLower()
    $launcherSha = ((Get-FileHash -LiteralPath (Join-Path $releaseAutostart 'dsh-autostart\dsh-web-launcher.ps1') -Algorithm SHA256).Hash).ToLower()
    $newRuntime = Join-Path $SNew 'runtime'
    New-Item -ItemType Directory -Force -Path (Join-Path $newRuntime 'dsh-autostart') | Out-Null
    foreach ($rel in $runtimeFiles) {
      Copy-Item -LiteralPath (Join-Path $releaseAutostart $rel) -Destination (Join-Path $newRuntime $rel) -Force
    }
    $now = ([DateTime]::UtcNow.ToString('o'))
    $manifest = [ordered]@{
      version = 2; packageVersion = '1.0.0'; sourceSha256 = $sourceSha
      launcherSha256 = $launcherSha; syncedAt = $now; launcherSyncedAt = $now; files = $runtimeFiles
    }
    ($manifest | ConvertTo-Json -Depth 4) + "`n" | Set-Content -LiteralPath (Join-Path $newRuntime 'manifest.json') -Encoding UTF8
    $newInstaller = Join-Path $newRuntime 'dsh-autostart\install-supervisor.ps1'
    $bindMode = if ($snapshot.oldBindMode -in @('loopback', 'lan-tailscale')) { [string]$snapshot.oldBindMode } else { 'lan-tailscale' }
    $env:DSH_HOME = $DshHome
    & $powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $newInstaller -Action Install -StateDir $SNew -BindMode $bindMode
    if ($LASTEXITCODE -ne 0) { Write-Journal 'rolling-back' @{ reason = 'install-failed' }; Write-Error 'new supervisor install failed' -ErrorAction Continue; exit 5 }
    if ($null -ne $snapshot.oldPreference) {
      $prefPath = Join-Path $PNew 'settings.json'
      if (-not (Test-Path -LiteralPath $prefPath)) {
        ([ordered]@{ version = 1; settings = [ordered]@{ restartButton = [bool]$snapshot.oldPreference } } | ConvertTo-Json) + "`n" | Set-Content -LiteralPath $prefPath -Encoding UTF8
      }
    }
    Write-Journal 'verifying' @{}
    if (-not (Wait-Health 120)) { Write-Journal 'rolling-back' @{ reason = 'health-timeout' }; Write-Error 'new bridge did not answer /__dsh_health' -ErrorAction Continue; exit 4 }
    $newListener = Get-Port3080Owner
    $newWeb = Read-VerifiedPid (Join-Path $SNew 'run\dsh-web.json')
    if (-not $newWeb -or $newListener -ne $newWeb) { Write-Journal 'rolling-back' @{ reason = 'owner-mismatch' }; Write-Error 'port 3080 is not owned by the new wrapper' -ErrorAction Continue; exit 4 }
    $receiptData = [ordered]@{ at = ([DateTime]::UtcNow.ToString('o')); newWrapperPid = $newWeb; bindMode = $bindMode; health = 'ok' }
    ($receiptData | ConvertTo-Json) | Set-Content -LiteralPath $Receipt -Encoding UTF8
    Write-Journal 'committed' $receiptData
    Disable-ScheduledTask -TaskPath '\' -TaskName "DSH Split Recovery $Transaction" -ErrorAction SilentlyContinue | Out-Null
    Write-Output "committed transaction $Transaction"
  }

  'Recover' {
    if ((Test-Path -LiteralPath $Receipt) -and -not $ManualRollback) {
      Write-Output "transaction $Transaction already committed; skipping watchdog recovery"
      exit 0
    }
    $snapshot = $null
    try { $snapshot = Get-Content -LiteralPath (Join-Path $TxnDir 'snapshot.json') -Raw | ConvertFrom-Json } catch {}
    if (-not $snapshot) { Write-Journal 'manual-required' @{ reason = 'no-snapshot' }; Write-Error 'no snapshot: manual recovery required' -ErrorAction Continue; exit 4 }
    $newWeb = Read-VerifiedPid (Join-Path $SNew 'run\dsh-web.json')
    $newSup = Read-VerifiedPid (Join-Path $SNew 'run\supervisor.json')
    $inside = Test-InsideTree (@($newWeb, $newSup) | Where-Object { $_ })
    if ($null -eq $inside -or $inside -eq $true) { Write-Journal 'manual-required' @{ reason = 'inconclusive-or-inside-new-tree' }; Write-Error 'refusing: inconclusive ancestry or inside the new tree' -ErrorAction Continue; exit 6 }
    Write-Journal 'rolling-back' @{}
    $oldAlive = Read-VerifiedPid (Join-Path $POld 'run\dsh-web.json')
    if (-not $newWeb -and $oldAlive) {
      Write-Journal 'rolled-back' @{ mode = 'old-kept-alive' }
      Write-Output 'old tree still alive; nothing to stop'
      exit 0
    }
    if ($newWeb -or $newSup) {
      $newLauncher = Join-Path $SNew 'runtime\dsh-autostart\dsh-web-launcher.ps1'
      if (Test-Path -LiteralPath $newLauncher) {
        & $powershell -NoLogo -NoProfile -ExecutionPolicy Bypass -File $newLauncher -Stop -StateDir $SNew | Out-Null
      }
      if (-not (Wait-PortFree 15)) { Write-Journal 'manual-required' @{ reason = 'port-still-occupied' }; Write-Error 'port still occupied: manual recovery required' -ErrorAction Continue; exit 7 }
    }
    $xml = Get-Content -LiteralPath (Join-Path $TxnDir 'original-task.xml') -Raw
    Register-ScheduledTask -TaskPath '\' -TaskName $TaskName -Xml $xml -Force -ErrorAction Stop | Out-Null
    Start-ScheduledTask -TaskPath '\' -TaskName $TaskName -ErrorAction Stop
    if (-not (Wait-Health 120)) { Write-Journal 'manual-required' @{ reason = 'old-health-timeout' }; Write-Error 'old bridge did not come back' -ErrorAction Continue; exit 4 }
    Write-Journal 'rolled-back' @{}
    Write-Output "rolled back transaction $Transaction"
  }

  'QueueRollback' {
    if (-not (Test-Path -LiteralPath $Journal)) { Write-Error 'unknown transaction: journal missing' -ErrorAction Continue; exit 2 }
    $userId = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $recArgs = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$WorkerCopy`" -Action Recover -DshHome `"$DshHome`" -Transaction $Transaction -ManualRollback"
    $recAction = New-ScheduledTaskAction -Execute $powershell -Argument $recArgs -WorkingDirectory $TxnDir
    $principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Minutes 5) -MultipleInstances IgnoreNew
    Register-ScheduledTask -TaskPath '\' -TaskName "DSH Split Recovery $Transaction" -Action $recAction -Principal $principal -Settings $settings -Force | Out-Null
    Start-ScheduledTask -TaskPath '\' -TaskName "DSH Split Recovery $Transaction"
    Write-Output "rollback queued for transaction $Transaction"
  }

  'Finalize' {
    if (-not (Test-Path -LiteralPath $Receipt)) { Write-Error 'no commit receipt: nothing to finalize' -ErrorAction Continue; exit 4 }
    foreach ($name in "DSH Split Cutover $Transaction", "DSH Split Recovery $Transaction") {
      $t = Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
      if ($t) {
        if ([string]$t.Actions[0].Arguments -notmatch [regex]::Escape($Transaction)) { Write-Error "refusing to remove foreign task: $name" -ErrorAction Continue; exit 3 }
        Unregister-ScheduledTask -TaskPath '\' -TaskName $name -Confirm:$false
      }
    }
    Write-Journal 'finalized' @{}
    Write-Output "finalized transaction $Transaction"
  }
}
