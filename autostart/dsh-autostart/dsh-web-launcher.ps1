<#
  dsh-web-launcher.ps1
  =====================
  Windows boot-time + hidden-window + crash auto-restart guard for the
  customized DSH browser launcher.

  This script stays alive in the background as a supervisor for dsh web:
    * launches dsh-navegador.mjs with a hidden window (no console black box)
    * redirects stdout/stderr into logs\ (falls back to no-redirect if blocked)
    * monitors the child and its HTTP health endpoint, then restarts it
    * uses verified process state + a pause sentinel for safe user control

  Usage
  -----
    powershell -NoProfile -ExecutionPolicy Bypass -File dsh-web-launcher.ps1
        # start guarding dsh web (normally launched by the SYSTEM boot task)

    powershell -NoProfile -ExecutionPolicy Bypass -File dsh-web-launcher.ps1 -Stop
        # manual stop: write sentinel, kill the guarded dsh web, exit supervision

    powershell -NoProfile -ExecutionPolicy Bypass -File dsh-web-launcher.ps1 -Start
        # clear the pause sentinel, spawn one hidden supervisor, and return

  Optional parameters
  -------------------
    -Port           default 3080, forwarded to dsh web as --port
    -BindHost       optional, forwarded to dsh web as --host
    -RestartDelay   seconds to wait after a crash before restarting (default 2)
    -UpdateCheckInterval seconds between bounded update checks (default 5)
    -LogDir         log directory (default: logs\ beside this script)

  NOTE: this file is intentionally ASCII-only so it survives any codepage /
  BOM situation on a system with a non-UTF-8 (e.g. GBK) locale.
#>
# Adapted from https://github.com/Ghost011118/dsh-autostart (MIT).
[CmdletBinding(PositionalBinding = $false)]
param(
  [int]$Port = 3080,
  [string]$BindHost = '',
  [ValidateRange(1, 60)][int]$RestartDelay = 2,
  [ValidateRange(2, 300)][int]$UpdateCheckInterval = 5,
  [string]$StateDir = '',
  [string]$LogDir = '',
  [string]$ChildCmd = '',
  [string]$ChildArgs = '',
  [ValidateSet('', 'loopback', 'lan-tailscale')]
  [string]$BindMode = '',
  [string]$DshUserProfile = '',
  [string]$DshHome = '',
  [string]$DshInstallDir = '',
  [string]$NodePath = '',
  [string]$TailscalePath = '',
  [switch]$Stop,
  [switch]$Pause,
  [switch]$Start,
  [switch]$Restart,
  [switch]$Status,
  [switch]$ProbeHealth,
  [ValidatePattern('^[a-f0-9]{64}$')][string]$CheckpointHash
)

$ErrorActionPreference = 'Stop'
if (-not $DshUserProfile) { $DshUserProfile = $env:USERPROFILE }
$script:DshUserProfile = [IO.Path]::GetFullPath($DshUserProfile)
$script:DshLocalAppData = Join-Path $script:DshUserProfile 'AppData\Local'
if (-not $DshHome -and $env:DSH_HOME) { $DshHome = $env:DSH_HOME }
if (-not $DshHome) { $DshHome = Join-Path $script:DshUserProfile '.dsh' }
$script:DshHome = [IO.Path]::GetFullPath($DshHome)
$script:BindMode = $BindMode
$script:DshInstallDir = $DshInstallDir
$script:NodePath = $NodePath
$script:TailscalePath = $TailscalePath
$script:WrapperPath = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\dsh-navegador.mjs'))
if (-not $ChildCmd) {
  if ($script:NodePath -and (Test-Path -LiteralPath $script:NodePath)) { $ChildCmd = $script:NodePath }
  else {
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
    if ($nodeCommand -and $nodeCommand.Source) { $ChildCmd = $nodeCommand.Source }
    else { $ChildCmd = Join-Path $env:ProgramFiles 'nodejs\node.exe' }
  }
}
if (-not $ChildArgs) { $ChildArgs = '"' + $script:WrapperPath + '" --no-open' }
$script:SupervisesBrowserWrapper = $ChildArgs -match '(?i)dsh-navegador\.mjs'
$canonicalState = Join-Path $script:DshHome 'plugins\spig-dsh-supervisor\autostart'
if (-not $StateDir) { $StateDir = $canonicalState }
$script:StateDir = [IO.Path]::GetFullPath($StateDir).TrimEnd('\', '/')
$expectedStage = Join-Path $script:StateDir 'runtime\dsh-autostart'
$isStaged = $PSScriptRoot -ieq $expectedStage
$script:UseProfileRecovery = $isStaged -and $script:StateDir -ieq $canonicalState -and $Port -eq 3080 -and -not $PSBoundParameters.ContainsKey('ChildCmd') -and -not $PSBoundParameters.ContainsKey('ChildArgs')
if (-not $LogDir) { $LogDir = Join-Path $script:StateDir 'logs' }
$LogDir = [IO.Path]::GetFullPath($LogDir)
$runDir = Join-Path $script:StateDir 'run'
$pidFile  = Join-Path $runDir 'dsh-web.pid'
$stateFile = Join-Path $runDir 'dsh-web.json'
$stopFile = Join-Path $runDir 'pause.sentinel'
$legacyStopFile = Join-Path $runDir 'stop.sentinel'
$supervisorFile = Join-Path $runDir 'supervisor.json'
$recoveryScript = Join-Path $PSScriptRoot 'profile-recovery.ps1'
$profilePaths = $null
try {
  if (Test-Path -LiteralPath $recoveryScript -PathType Leaf) {
    . $recoveryScript
    $profilePaths = Get-ProfileRecoveryPaths $script:DshHome $script:StateDir
  }
} catch { } # A broken recovery helper must not block ordinary startup or Status.
$stampName = Get-Date -Format 'yyyyMMdd-HHmmss'
$logFile  = Join-Path $LogDir "launcher-$stampName-$PID.log"
# Locate the dsh bin.js. Prefer resolving the `dsh` shim (cmd/ps1) on PATH,
# then fall back to a global install or the npx cache it was run through.
function Resolve-DshBin {
  # 1) any dsh shim on the PATH (cmd/ps1) -> node_modules/@deepseek-ai/dsh
  $cmd = Get-Command dsh -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) {
    $dir = Split-Path $cmd.Source -Parent
    $bin = Join-Path $dir 'node_modules\@deepseek-ai\dsh\lib\bin.js'
    if (Test-Path $bin) { return $bin }
  }
  # 2) a global @deepseek-ai/dsh install
  $globalBin = Join-Path $env:APPDATA 'npm\node_modules\@deepseek-ai\dsh\lib\bin.js'
  if (Test-Path $globalBin) { return $globalBin }
  # 3) the npx cache that `npx @deepseek-ai/dsh` left behind (any hashed dir)
  if ($env:LOCALAPPDATA) {
    $cacheRoot = Join-Path $env:LOCALAPPDATA 'npm-cache\_npx'
    if (Test-Path $cacheRoot) {
      foreach ($dir in Get-ChildItem $cacheRoot -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending) {
        $cand = Join-Path $dir.FullName 'node_modules\@deepseek-ai\dsh\lib\bin.js'
        if (Test-Path $cand) { return $cand }
      }
    }
  }
  return $null
}
function Ensure-StateDirs {
  if (-not (Test-Path -LiteralPath $runDir)) { New-Item -ItemType Directory -Force -Path $runDir | Out-Null }
  if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Force -Path $LogDir | Out-Null }
}

function Write-Log($msg) {
  Ensure-StateDirs
  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss'
  try { Add-Content -Path $logFile -Value "[$stamp] $msg" } catch { }
}

function Read-JsonFile($path) {
  if (-not (Test-Path -LiteralPath $path)) { return $null }
  try { return Get-Content -LiteralPath $path -Raw | ConvertFrom-Json } catch { return $null }
}

function Write-ProcessRecord($path, $proc, $kind) {
  Ensure-StateDirs
  try { $started = $proc.StartTime.ToUniversalTime().ToString('o') } catch { $started = $null }
  $record = [ordered]@{ pid = [int]$proc.Id; startTimeUtc = $started; kind = $kind }
  $tmp = "$path.$PID.tmp"
  $record | ConvertTo-Json -Compress | Set-Content -LiteralPath $tmp -Encoding UTF8
  Move-Item -LiteralPath $tmp -Destination $path -Force
}

function Get-ProcessInfo([int]$processId) {
  try { return Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop }
  catch { return $null }
}

function Get-ProcessCreationUtc([int]$processId) {
  $item = Get-ProcessInfo $processId
  if (-not $item -or -not $item.CreationDate) { return $null }
  try { return ([DateTime]$item.CreationDate).ToUniversalTime() }
  catch { return $null }
}

function Get-ProcessCommandLine([int]$processId) {
  $item = Get-ProcessInfo $processId
  if ($item) { return [string]$item.CommandLine }
  return ''
}

function Test-IsDshWebProcess([int]$processId) {
  $line = Get-ProcessCommandLine $processId
  if ($line) {
    return ($line -match '(?i)@deepseek-ai[\\/]dsh[\\/](?:lib[\\/])?bin\.js' -and
      $line -match '(?i)(?:^|[\s"])(?:web)(?:[\s"]|$)')
  }
  $process = Get-ProcessInfo $processId
  return ($process -and $process.Name -ieq 'node.exe' -and (Find-PortOwner $Port) -eq $processId)
}

function Test-IsBrowserWrapperProcess([int]$processId) {
  $line = Get-ProcessCommandLine $processId
  if (-not $line) { return $false }
  $path = [regex]::Escape($script:WrapperPath)
  $scriptArg = if ($script:WrapperPath -match '\s') { '"' + $path + '"' } else { '(?:"' + $path + '"|' + $path + ')' }
  return $line -match ('(?i)^(?:"[^"]+"|\S+)\s+' + $scriptArg + '(?:\s|$)')
}

function Get-ManagedPid {
  $record = Read-JsonFile $stateFile
  if ($record -and $record.pid) {
    $processId = [int]$record.pid
    $proc = Get-ProcessInfo $processId
    if (-not $proc) { return $null }
    try {
      if ($record.startTimeUtc -is [DateTime]) {
        $expected = ([DateTime]$record.startTimeUtc).ToUniversalTime()
      } else {
        $expected = [DateTimeOffset]::Parse([string]$record.startTimeUtc,
          [Globalization.CultureInfo]::InvariantCulture,
          [Globalization.DateTimeStyles]::RoundtripKind).UtcDateTime
      }
      $created = Get-ProcessCreationUtc $processId
      if (-not $created -or [Math]::Abs(($created - $expected).TotalSeconds) -gt 1) { return $null }
    } catch { return $null }
    if ($script:SupervisesBrowserWrapper) {
      if ($record.kind -ne 'custom' -or -not (Test-IsBrowserWrapperProcess $processId)) { return $null }
    } elseif ($record.kind -ne 'custom' -and -not (Test-IsDshWebProcess $processId)) { return $null }
    return $processId
  }
  if (-not $script:SupervisesBrowserWrapper -and (Test-Path $pidFile)) {
    try {
      $raw = (Get-Content $pidFile -Raw).Trim()
      if ($raw -match '^\d+$') {
        $legacyId = [int]$raw
        # A legacy PID file has no creation timestamp. Only retain backwards
        # compatibility when the same PID both proves it is dsh web and owns
        # this supervisor instance's configured listening port.
        $portOwner = Find-PortOwner $Port
        if ($portOwner -eq $legacyId -and (Test-IsDshWebProcess $legacyId)) { return $legacyId }
      }
    } catch { }
  }
  return $null
}

function Get-RecordStartUtc($Record) {
  if (-not $Record -or -not $Record.startTimeUtc) { return $null }
  try {
    if ($Record.startTimeUtc -is [DateTime]) { return ([DateTime]$Record.startTimeUtc).ToUniversalTime() }
    return [DateTimeOffset]::Parse([string]$Record.startTimeUtc,
      [Globalization.CultureInfo]::InvariantCulture,
      [Globalization.DateTimeStyles]::RoundtripKind).UtcDateTime
  } catch { return $null }
}

function Get-ProcessInstanceState([int]$ProcessId) {
  # Separates a failed lookup ('unknown') from an empty result ('absent'),
  # so a CIM failure is never mistaken for a process that exited.
  try {
    $item = Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction Stop
  } catch { return 'unknown' }
  if (-not $item) { return 'absent' }
  return 'present'
}

function Get-TrackedInstanceIdentity([int]$ProcessId, $ExpectedStartUtc) {
  # One classification for the tracked instance: 'same' (proven identical),
  # 'gone' (confirmed absent or PID reused by a newer instance) or
  # 'unknown' (lookup failed or creation time unreadable). Doubt is never
  # treated as gone, so callers preserve state instead of forgetting a
  # process they could not prove exited.
  $state = Get-ProcessInstanceState $ProcessId
  if ($state -eq 'unknown') { return 'unknown' }
  if ($state -eq 'absent') { return 'gone' }
  if (-not $ExpectedStartUtc) { return 'unknown' }
  $created = Get-ProcessCreationUtc $ProcessId
  if (-not $created) { return 'unknown' }
  if ([Math]::Abs(($created - $ExpectedStartUtc).TotalSeconds) -gt 1) { return 'gone' }
  return 'same'
}

function Test-ProcessInstanceGone([int]$ProcessId, $ExpectedStartUtc) {
  return (Get-TrackedInstanceIdentity $ProcessId $ExpectedStartUtc) -eq 'gone'
}

function Wait-ProcessInstanceGone([int]$ProcessId, $ExpectedStartUtc, [int]$TimeoutSec) {
  $deadline = [DateTime]::UtcNow.AddSeconds($TimeoutSec)
  while ($true) {
    if (Test-ProcessInstanceGone $ProcessId $ExpectedStartUtc) { return $true }
    if ([DateTime]::UtcNow -ge $deadline) { return $false }
    Start-Sleep -Milliseconds 100
  }
}

function Invoke-TaskKillTree([int]$ProcessId) {
  # The only place the real taskkill binary runs; tests replace this
  # function with a double instead of executing the binary.
  & (Join-Path $env:SystemRoot 'System32\taskkill.exe') /PID $ProcessId /T /F 2>&1 | Out-Null
  return $LASTEXITCODE
}

function Stop-ManagedInstance {
  # Returns $true only when the tracked instance is confirmed gone (or none
  # was tracked). While it stays alive the process state files are kept and
  # no stop is claimed, so supervision never forgets a live process.
  # Identity is resolved from the record first: a missing state file means
  # nothing is tracked, an unreadable one is doubt (state kept), and only a
  # proven 'same' instance (also validated by Get-ManagedPid) may be killed.
  if (-not (Test-Path -LiteralPath $stateFile)) {
    Remove-Item $pidFile,$stateFile -Force -ErrorAction SilentlyContinue
    return $true
  }
  $record = Read-JsonFile $stateFile
  if (-not $record -or -not $record.pid) {
    Write-Log "stop unconfirmed method=none attempt=record-unreadable timeoutSec=0; process state kept"
    return $false
  }
  $id = [int]$record.pid
  $expectedStart = Get-RecordStartUtc $record
  $identity = Get-TrackedInstanceIdentity $id $expectedStart
  if ($identity -eq 'unknown') {
    Write-Log "stop unconfirmed pid=$id method=none attempt=identity-unknown timeoutSec=0; process state kept"
    return $false
  }
  if ($identity -eq 'gone') {
    # The tracked instance is already gone (or its PID was reused): never
    # issue a kill against a process that may not be ours.
    Write-Log "managed pid $id not running (already exited)"
    Remove-Item $pidFile,$stateFile -Force -ErrorAction SilentlyContinue
    return $true
  }
  if ((Get-ManagedPid) -ne $id) {
    Write-Log "stop unconfirmed pid=$id method=none attempt=managed-validation-failed timeoutSec=0; process state kept"
    return $false
  }
  $method = 'stop-process'
  $attempt = 'attempted'
  if ($record -and [string]$record.kind -eq 'custom' -and $script:SupervisesBrowserWrapper) {
    $method = 'taskkill-tree'
    try {
      $taskkillExit = Invoke-TaskKillTree $id
      $attempt = "taskkill-exit=$taskkillExit"
      if ($taskkillExit -ne 0) {
        if ((Get-TrackedInstanceIdentity $id $expectedStart) -eq 'same' -and (Get-ManagedPid) -eq $id) {
          Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
          $attempt += ';stop-process-fallback'
        } else {
          $attempt += ';stop-process-fallback-refused'
        }
      }
    } catch {
      $attempt = "taskkill-error=$($_.Exception.GetType().Name)"
      if ((Get-TrackedInstanceIdentity $id $expectedStart) -eq 'same' -and (Get-ManagedPid) -eq $id) {
        $attempt += ';stop-process-fallback'
        try { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
        catch { $attempt += ";stop-process-error=$($_.Exception.GetType().Name)" }
      } else {
        $attempt += ';stop-process-fallback-refused'
      }
    }
  } else {
    try { Stop-Process -Id $id -Force -ErrorAction Stop; $attempt = 'ok' }
    catch { $attempt = "stop-process-error=$($_.Exception.GetType().Name)" }
  }
  $timeoutSec = if ($script:StopConfirmTimeoutSec) { [int]$script:StopConfirmTimeoutSec } else { 5 }
  if (-not (Wait-ProcessInstanceGone $id $expectedStart $timeoutSec)) {
    Write-Log "stop unconfirmed pid=$id method=$method attempt=$attempt timeoutSec=$timeoutSec; process state kept"
    return $false
  }
  Write-Log "stopped dsh web (pid $id method=$method attempt=$attempt)"
  Remove-Item $pidFile,$stateFile -Force -ErrorAction SilentlyContinue
  return $true
}

# Find the PID currently bound to a TCP port, so the supervisor can "adopt"
# an already-running dsh web (a real login instance) instead of starting a
# second one that would collide on the port. Tries Get-NetTCPConnection
# first, then falls back to netstat (works on older/restricted systems).
function Find-PortOwner([int]$port) {
  try {
    $conn = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue
    if ($conn -and $conn.OwningProcess) { return [int]($conn.OwningProcess | Select-Object -First 1) }
  } catch { }
  try {
    $raw = netstat -ano -p TCP 2>$null
    foreach ($line in $raw) {
      if ($line -match "(?i)^\s*TCP\s+\S+:$port\s+\S+\s+LISTENING\s+(\d+)\s*$") {
        return [int]$Matches[1]
      }
    }
  } catch { }
  return $null
}

function Get-ListenerSnapshot([int]$TargetPort) {
  try {
    $connections = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object { $_.LocalPort -eq $TargetPort })
    $listeners = @()
    foreach ($connection in $connections) {
      # An entry without a local address cannot prove loopback ownership;
      # the whole inventory is then unknown rather than guessed.
      $address = [string]$connection.LocalAddress
      if (-not $address) { return $null }
      $listeners += @{ owner = [int]$connection.OwningProcess; address = $address; port = [int]$connection.LocalPort }
    }
    return @{
      owners = @($listeners | ForEach-Object { [int]$_.owner } | Sort-Object -Unique)
      listeners = $listeners
    }
  } catch { return $null }
}

function Test-LoopbackAddress([string]$Address) {
  # The health probe dials IPv4 loopback (127.0.0.1). Only an IPv4 loopback
  # bind or the IPv4 wildcard proves ownership of that probe path; ::1 and
  # the ambiguous :: wildcard do not.
  return ($Address -in @('127.0.0.1', '0.0.0.0'))
}

function Test-ProbeDisputeAddress([string]$Address) {
  # Addresses that can dispute the IPv4 loopback probe, including a
  # third-party :: wildcard whose IPv4 coverage cannot be proven either way.
  return ($Address -in @('127.0.0.1', '0.0.0.0', '::'))
}

function Get-LoopbackPortState($Snapshot, [int]$ProcessId) {
  $listeners = @()
  if ($Snapshot -and $Snapshot.listeners) { $listeners = @($Snapshot.listeners) }
  $owners = @($listeners | ForEach-Object { [int]$_.owner } | Sort-Object -Unique)
  $managedPresent = @($listeners | Where-Object { [int]$_.owner -eq $ProcessId }).Count -gt 0
  $managedLoopback = @($listeners | Where-Object {
    [int]$_.owner -eq $ProcessId -and (Test-LoopbackAddress ([string]$_.address))
  }).Count -gt 0
  $extraLoopbackOwners = @($listeners | Where-Object {
    [int]$_.owner -ne $ProcessId -and (Test-ProbeDisputeAddress ([string]$_.address))
  } | ForEach-Object { [int]$_.owner } | Sort-Object -Unique)
  # Diagnostics carry PIDs and the port only, never local addresses.
  $listenersText = (@($listeners | ForEach-Object { "$($_.owner):$($_.port)" }) | Sort-Object -Unique) -join ','
  return @{
    owners = $owners
    listeners = $listeners
    listenersText = $listenersText
    managedPresent = $managedPresent
    managedLoopback = $managedLoopback
    extraLoopbackOwners = $extraLoopbackOwners
  }
}

function Format-LoopbackHealthDetail([string]$Result, $State, [string]$Http) {
  $ownersText = 'none'
  $listenersText = 'none'
  $managedLoopback = $false
  $loopbackExclusive = $false
  if ($State) {
    if ($State.owners.Count -gt 0) { $ownersText = ($State.owners -join ',') }
    if ($State.listenersText) { $listenersText = $State.listenersText }
    $managedLoopback = [bool]$State.managedLoopback
    $loopbackExclusive = @($State.extraLoopbackOwners).Count -eq 0
  }
  $managedText = $managedLoopback.ToString().ToLowerInvariant()
  $exclusiveText = $loopbackExclusive.ToString().ToLowerInvariant()
  return "result=$Result owners=$ownersText listeners=$listenersText managedLoopback=$managedText loopbackExclusive=$exclusiveText http=$Http"
}

function Test-ListenerAbsent([int]$TargetPort) {
  # A failed lookup is not evidence the port is free for a profile repair.
  $snapshot = Get-ListenerSnapshot $TargetPort
  return ($snapshot -and $snapshot.owners.Count -eq 0)
}

function Get-RetryDelay([int]$BootFailures) {
  return [int][Math]::Max($RestartDelay, [Math]::Min(60, $RestartDelay * [Math]::Pow(2, [Math]::Max(0, $BootFailures - 1))))
}

function Test-Paused { return ((Test-Path $stopFile) -or (Test-Path $legacyStopFile)) }
function Set-Paused($reason) {
  Ensure-StateDirs
  Set-Content -LiteralPath $stopFile -Value "$reason $([DateTime]::UtcNow.ToString('o'))" -Encoding ascii
  Remove-Item $legacyStopFile -Force -ErrorAction SilentlyContinue
}
function Clear-Paused { Remove-Item $stopFile,$legacyStopFile -Force -ErrorAction SilentlyContinue }

function Start-SupervisorProcess {
  $exe = [Diagnostics.Process]::GetCurrentProcess().MainModule.FileName
  $args = @('-NoLogo','-NoProfile','-ExecutionPolicy','Bypass','-WindowStyle','Hidden',
    '-File',('"' + $PSCommandPath + '"'),'-Port',[string]$Port,
    '-RestartDelay',[string]$RestartDelay,'-UpdateCheckInterval',[string]$UpdateCheckInterval,
    '-StateDir',('"' + $script:StateDir + '"'),
    '-LogDir',('"' + $LogDir + '"'),
    '-DshUserProfile',('"' + $script:DshUserProfile + '"'),
    '-DshHome',('"' + $script:DshHome + '"'))
  if ($script:BindMode) { $args += @('-BindMode', $script:BindMode) }
  if ($script:DshInstallDir) { $args += @('-DshInstallDir', ('"' + $script:DshInstallDir + '"')) }
  if ($script:NodePath) { $args += @('-NodePath', ('"' + $script:NodePath + '"')) }
  if ($script:TailscalePath) { $args += @('-TailscalePath', ('"' + $script:TailscalePath + '"')) }
  if ($BindHost) { $args += @('-BindHost',('"' + $BindHost + '"')) }
  Start-Process -FilePath $exe -ArgumentList $args -WindowStyle Hidden -PassThru
}

function Get-SupervisorProcess {
  $record = Read-JsonFile $supervisorFile
  if (-not $record -or -not $record.pid -or -not $record.startTimeUtc) { return $null }
  $processId = [int]$record.pid
  $proc = Get-ProcessInfo $processId
  if (-not $proc) { return $null }
  try {
    if ($record.startTimeUtc -is [DateTime]) {
      $expected = ([DateTime]$record.startTimeUtc).ToUniversalTime()
    } else {
      $expected = [DateTimeOffset]::Parse([string]$record.startTimeUtc,
        [Globalization.CultureInfo]::InvariantCulture,
        [Globalization.DateTimeStyles]::RoundtripKind).UtcDateTime
    }
    $created = Get-ProcessCreationUtc $processId
    if (-not $created -or [Math]::Abs(($created - $expected).TotalSeconds) -gt 1) { return $null }
  } catch { return $null }
  return $proc
}

function Test-DshBrowserHealth {
  # Returns a category, never a secret: ok, timeout, http-<status>,
  # body-invalid or error. Diagnostics record the category only.
  $response = $null
  try {
    $request = [Net.HttpWebRequest]::Create(("http://127.0.0.1:{0}/__dsh_health" -f $Port))
    $request.Method = 'GET'
    $request.Timeout = 6000
    $request.ReadWriteTimeout = 6000
    $request.AllowAutoRedirect = $false
    $request.Proxy = $null
    $response = $request.GetResponse()
    if ([int]$response.StatusCode -ne 200) { return "http-$([int]$response.StatusCode)" }
    $stream = $response.GetResponseStream()
    $bodyOk = ($stream.ReadByte() -eq 111 -and $stream.ReadByte() -eq 107 -and $stream.ReadByte() -eq -1)
    if (-not $bodyOk) { return 'body-invalid' }
    return 'ok'
  } catch {
    $exception = $_.Exception
    while ($exception) {
      if ($exception -is [Net.WebException]) {
        if ($exception.Status -eq [Net.WebExceptionStatus]::Timeout) { return 'timeout' }
        if ($exception.Response -is [Net.HttpWebResponse]) {
          $response = $exception.Response
          return "http-$([int]$response.StatusCode)"
        }
      }
      $exception = $exception.InnerException
    }
    return 'error'
  }
  finally { if ($response) { $response.Close() } }
}

function Test-HealthFailureUnhealthy([string]$Detail, [int]$ConsecutiveFailures, [double]$SequenceSeconds) {
  # Busy loopback failures (probe timeout or upstream 503) can mean the host is
  # only occupied: they need both the 3-check streak and a 90 s ceiling. Other
  # failures keep the original three-consecutive-check rule.
  if ($ConsecutiveFailures -lt 3) { return $false }
  $managedBusy = (($Detail -match '(^|\s)managedLoopback=true(\s|$)') -and ($Detail -match '(^|\s)http=(timeout|http-503)(\s|$)'))
  if ($managedBusy -and $SequenceSeconds -lt 90) { return $false }
  return $true
}

function Get-OwnedBrowserHealth([int]$ProcessId) {
  # Loopback ownership is proven before and after the HTTP check. Extra
  # owners bound only to specific non-loopback addresses (for example a LAN
  # test listener sharing the port number) yield 'ready-collision': the
  # tracked DSH provably serves loopback, so it must not be killed for a
  # collision it does not own. Only the strict single-owner outcome is
  # 'ready', which remains the sole state eligible for profile checkpoints.
  # A dispute on the probe address itself is 'unknown' without probing: the
  # HTTP answer cannot be attributed to the tracked process. A tracked
  # process confirmed absent from the port is 'not-ready' instead.
  $script:LastHealthDetail = Format-LoopbackHealthDetail 'not-ready' $null 'skipped'
  if (-not $script:SupervisesBrowserWrapper -or $ProcessId -le 0) { return 'not-ready' }
  $snapshot = Get-ListenerSnapshot $Port
  if (-not $snapshot) {
    $script:LastHealthDetail = Format-LoopbackHealthDetail 'unknown' $null 'skipped'
    return 'unknown'
  }
  $state = Get-LoopbackPortState $snapshot $ProcessId
  if (-not $state.managedPresent) {
    $script:LastHealthDetail = Format-LoopbackHealthDetail 'not-ready' $state 'skipped'
    return 'not-ready'
  }
  if (-not $state.managedLoopback -or $state.extraLoopbackOwners.Count -gt 0) {
    $script:LastHealthDetail = Format-LoopbackHealthDetail 'unknown' $state 'skipped'
    return 'unknown'
  }
  $http = Test-DshBrowserHealth
  if ($http -ne 'ok') {
    $script:LastHealthDetail = Format-LoopbackHealthDetail 'not-ready' $state $http
    return 'not-ready'
  }
  $snapshot = Get-ListenerSnapshot $Port
  if (-not $snapshot) {
    $script:LastHealthDetail = Format-LoopbackHealthDetail 'unknown' $state 'ok'
    return 'unknown'
  }
  $stateAfter = Get-LoopbackPortState $snapshot $ProcessId
  if (-not $stateAfter.managedLoopback -or $stateAfter.extraLoopbackOwners.Count -gt 0 -or (Get-ManagedPid) -ne $ProcessId) {
    $script:LastHealthDetail = Format-LoopbackHealthDetail 'unknown' $stateAfter 'ok'
    return 'unknown'
  }
  $result = if ($state.owners.Count -eq 1 -and $stateAfter.owners.Count -eq 1) { 'ready' } else { 'ready-collision' }
  $script:LastHealthDetail = Format-LoopbackHealthDetail $result $stateAfter 'ok'
  return $result
}

function Test-CheckpointCaller([int]$WrapperPid) {
  if ($WrapperPid -le 0) { return $false }
  $caller = Get-ProcessInfo $PID
  if (-not $caller.ParentProcessId) { return $false }
  $hostProcess = Get-ProcessInfo $caller.ParentProcessId
  if ($hostProcess.ParentProcessId -ne $WrapperPid) { return $false }
  $wrapper = Get-ProcessInfo $WrapperPid
  if (-not $wrapper.CreationDate -or -not $hostProcess.CreationDate -or -not $caller.CreationDate) { return $false }
  return ([DateTime]$wrapper.CreationDate -lt [DateTime]$hostProcess.CreationDate -and
          [DateTime]$hostProcess.CreationDate -lt [DateTime]$caller.CreationDate)
}

# Controls deliberately run before DSH discovery so they remain available while
# npm is replacing package files. Every control command returns quickly.
if ($CheckpointHash) {
  $managed = Get-ManagedPid
  if (-not $script:UseProfileRecovery -or -not $profilePaths -or -not (Test-CheckpointCaller $managed) -or (Get-OwnedBrowserHealth $managed) -ne 'ready') {
    Write-Output 'not-ready'; exit 0
  }
  $result = Save-ProfileCheckpoint $profilePaths $CheckpointHash 'successful-reload'
  Write-Output $result
  if ($result -eq 'writer-busy') { exit 75 }
  exit 0
}
if ($Status) {
  $managed = Get-ManagedPid
  $supervisorRunning = [bool](Get-SupervisorProcess)
  $webHealth = if ($ProbeHealth) { Get-OwnedBrowserHealth $managed } else { 'not-probed' }
  [ordered]@{ paused=[bool](Test-Paused); supervisorRunning=$supervisorRunning;
    dshRunning=[bool]$managed; dshPid=$managed; port=$Port; installDir=$PSScriptRoot;
    stateDir=$script:StateDir; logDir=$LogDir;
    healthOk=if ($webHealth -eq 'ready' -or $webHealth -eq 'ready-collision') { $true } elseif ($webHealth -eq 'not-ready') { $false } else { $null };
    webHealth=$webHealth
    healthDetail=if ($ProbeHealth) { $script:LastHealthDetail } else { $null }
    profileRecovery=if ($profilePaths) { Get-ProfileRecoveryStatus $profilePaths } else { $null }
  } | ConvertTo-Json -Depth 5 -Compress
  exit 0
}
if (-not $isStaged) {
  [Console]::Error.WriteLine('Only the staged launcher may supervise or control DSH. Run setup.cmd with an explicit action to use the installed copy.')
  exit 3
}
if ($Pause) {
  Set-Paused 'user-pause'
  Write-Log 'pause requested; current DSH left running.'
  Write-Output 'Paused automatic restart. Current DSH was left running.'
  exit 0
}
if ($Stop) {
  Set-Paused 'user-stop'
  if (-not (Stop-ManagedInstance)) {
    Write-Log 'stop requested; DSH is still running and its process state was kept. Automatic restart remains paused.'
    [Console]::Error.WriteLine('Could not confirm that DSH stopped. Its process state was kept; automatic restart remains paused.')
    exit 5
  }
  Write-Log 'stop requested; DSH stopped and restart paused.'
  Write-Output 'Stopped DSH and paused automatic restart.'
  exit 0
}
if ($Restart) {
  if (Test-Paused) { Write-Error 'Automatic restart is paused. Resume first.'; exit 2 }
  $id = Get-ManagedPid
  if (-not $id) { Write-Error 'No valid tracked DSH process is running.'; exit 3 }
  $supervisor = Get-SupervisorProcess
  if (-not $supervisor) {
    try { Start-SupervisorProcess | Out-Null } catch {
      Write-Error "Could not start the supervisor; DSH was left running: $($_.Exception.Message)"
      exit 4
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(3)
    do {
      Start-Sleep -Milliseconds 100
      $supervisor = Get-SupervisorProcess
    } while (-not $supervisor -and [DateTime]::UtcNow -lt $deadline)
    if (-not $supervisor) {
      Write-Error 'Could not confirm a running supervisor; DSH was left running.'
      exit 4
    }
  }
  if (-not (Stop-ManagedInstance)) {
    [Console]::Error.WriteLine('Could not confirm that DSH stopped; it was left running and its process state was kept.')
    exit 5
  }
  Write-Output 'Restart requested.'
  exit 0
}
if ($Start) {
  Clear-Paused
  if (Get-SupervisorProcess) {
    Write-Output 'Supervisor is already running.'
    exit 0
  }
  Start-SupervisorProcess | Out-Null
  Write-Output 'Supervision resumed.'
  exit 0
}
if (Test-Paused) { Write-Log 'pause sentinel present; exiting.'; exit 0 }

Ensure-StateDirs
Write-Log "launcher starting. guarding dsh web on port $Port (crash-restart delay ${RestartDelay}s)."

function Start-DataNode {
  # The boot task runs as SYSTEM, so point the DSH process back to the signed-in
  # owner's installed app and profile before starting the browser wrapper.
  $env:DSH_USER_PROFILE = $script:DshUserProfile
  $env:DSH_LOCALAPPDATA = $script:DshLocalAppData
  $env:USERPROFILE = $script:DshUserProfile
  $env:HOME = $script:DshUserProfile
  $env:LOCALAPPDATA = $script:DshLocalAppData
  $env:APPDATA = Join-Path $script:DshUserProfile 'AppData\Roaming'
  $env:DSH_HOME = $script:DshHome
  $env:DSH_AUTOSTART_STATE_DIR = $script:StateDir
  $effectiveBindMode = $script:BindMode
  if (-not $effectiveBindMode) {
    $cfg = Read-JsonFile (Join-Path $script:StateDir 'config.json')
    if ($cfg -and ($cfg.bindMode -eq 'loopback' -or $cfg.bindMode -eq 'lan-tailscale')) { $effectiveBindMode = [string]$cfg.bindMode }
  }
  if ($effectiveBindMode) { $env:DSH_BIND_MODE = $effectiveBindMode }
  if ($script:DshInstallDir) { $env:DSH_INSTALL_DIR = $script:DshInstallDir }
  if ($script:TailscalePath) { $env:DSH_TAILSCALE_PATH = $script:TailscalePath }
  # Ensure the harness home resolves to the chosen profile regardless of how the guard was
  # launched, so the credentials document is always found. DSH_HOME unset uses
  # process home by default, but pinning it removes any ambiguity when the guard
  # is spawned from a different login/session context.
  if ([string]::IsNullOrEmpty($env:DSH_HOME)) {
    $env:DSH_HOME = Join-Path $env:USERPROFILE '.dsh'
  }
  # Best-effort credential fallback: if the credentials document holds
  # DEEPSEEK_API_KEY but the inherited environment does not, export it for the
  # freshly spawned dsh. This makes the key available through the launching
  # environment even before/without the credentials seam settling, which in turn
  # avoids intermittent "no API key" failures on this route.
  if (-not $env:DEEPSEEK_API_KEY) {
    $credDoc = Join-Path $env:DSH_HOME '.credentials.yaml'
    if (Test-Path $credDoc) {
      try {
        $text = Get-Content $credDoc -Raw
        if ($text -match '(?m)^\s*DEEPSEEK_API_KEY\s*:\s*["'']?([^#\r\n"'']+)["'']?\s*(?:#.*)?$') {
          $env:DEEPSEEK_API_KEY = $Matches[1].Trim()
          Write-Log "exported DEEPSEEK_API_KEY from $credDoc into the dsh child environment"
        }
      } catch {
        Write-Log "could not read $credDoc for DEEPSEEK_API_KEY fallback: $($_.Exception.Message)"
      }
    }
  }

  # Advanced hook (also used by tests): point the supervisor at any command.
  if ($ChildCmd) {
    $argList = @()
    if ($ChildArgs) { $argList = @($ChildArgs) }
    $outFile = Join-Path $LogDir 'child-stdout.log'
    $errFile = Join-Path $LogDir 'child-stderr.log'
    $psParams = @{
      FilePath          = $ChildCmd
      ArgumentList      = $argList
      WorkingDirectory  = $env:USERPROFILE
      WindowStyle       = 'Hidden'
      PassThru          = $true
    }
    $proc = $null
    try {
      $psParams.RedirectStandardOutput = $outFile
      $psParams.RedirectStandardError  = $errFile
      $proc = Start-Process @psParams
    } catch {
      $psParams.Remove('RedirectStandardOutput')
      $psParams.Remove('RedirectStandardError')
      try { $proc = Start-Process @psParams } catch {
        Write-Log "failed to start child: $($_.Exception.Message)"
        return $null
      }
    }
    if (-not $proc) { return $null }
    Write-ProcessRecord $stateFile $proc 'custom'
    $proc.Id | Set-Content -LiteralPath $pidFile -Encoding ascii
    Write-Log "started custom child (pid $($proc.Id)): $ChildCmd $ChildArgs"
    return $proc
  }

  # Resolve on every launch. npm/npx updates can replace or relocate the entry.
  $script:dshBin = Resolve-DshBin
  if (-not $script:dshBin) {
    Write-Log 'dsh bin.js not found (possibly updating); will retry.'
    return $null
  }

  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
  if (-not (Test-Path $node)) { throw "node executable not found: $node" }

  # dsh web alias, then its own flags (--port / --host)
  $webArgs = @('web')
  if ($Port -gt 0)       { $webArgs += @('--port', [string]$Port) }
  if ($BindHost)         { $webArgs += @('--host', $BindHost) }

  # one quoted arg per array element; Start-Process joins with spaces so node parses them
  $argList = @('"' + $dshBin + '"') + ($webArgs | ForEach-Object { '"' + $_ + '"' })

  # hidden window; log-redirect is best-effort (fall back to no-redirect if blocked)
  $outFile = Join-Path $LogDir 'dsh-web-stdout.log'
  $errFile = Join-Path $LogDir 'dsh-web-stderr.log'
  $psParams = @{
    FilePath          = $node
    ArgumentList      = $argList
    WorkingDirectory  = $env:USERPROFILE
    WindowStyle       = 'Hidden'
    PassThru          = $true
  }
  $proc = $null
  try {
    $psParams.RedirectStandardOutput = $outFile
    $psParams.RedirectStandardError  = $errFile
    $proc = Start-Process @psParams
  }
  catch {
    Write-Log "redirect blocked, retrying without redirect: $($_.Exception.Message)"
    $psParams.Remove('RedirectStandardOutput')
    $psParams.Remove('RedirectStandardError')
    try {
      $proc = Start-Process @psParams
    }
    catch {
      Write-Log "failed to start dsh web: $($_.Exception.Message)"
      return $null
    }
  }

  if (-not $proc) {
    Write-Log 'Start-Process returned no handle; treating as startup failure'
    return $null
  }
  Write-ProcessRecord $stateFile $proc 'dsh'
  $proc.Id | Set-Content -LiteralPath $pidFile -Encoding ascii
  Write-Log "started dsh web (node pid $($proc.Id)) : dsh $webArgs"
  return $proc
}

function Get-DshInstallFingerprint($binPath) {
  if (-not $binPath -or -not (Test-Path -LiteralPath $binPath)) { return $null }
  $packageRoot = Split-Path (Split-Path $binPath -Parent) -Parent
  $watchFiles = @((Join-Path $packageRoot 'package.json'),$binPath)
  $dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
  $profileRoot = Join-Path $dshHome 'profiles\web'
  $profilePackage = Join-Path $profileRoot 'package.json'
  foreach ($name in @('cordis.yml','cordis.patch.yml','package.json','pnpm-lock.yaml')) {
    $file = Join-Path $profileRoot $name
    if (Test-Path -LiteralPath $file) { $watchFiles += $file }
  }
  # Watch only direct profile dependencies. This catches plugin upgrades and
  # local edits to each declared main entry without recursively walking the
  # potentially huge node_modules tree.
  if (Test-Path -LiteralPath $profilePackage) {
    try {
      $manifest = Get-Content -LiteralPath $profilePackage -Raw | ConvertFrom-Json
      $names = @()
      foreach ($group in @('dependencies','devDependencies','optionalDependencies')) {
        if ($manifest.$group) { $names += @($manifest.$group.psobject.Properties.Name) }
      }
      foreach ($name in @($names | Sort-Object -Unique)) {
        $dependencyRoot = Join-Path (Join-Path $profileRoot 'node_modules') $name
        $dependencyPackage = Join-Path $dependencyRoot 'package.json'
        if (Test-Path -LiteralPath $dependencyPackage) {
          $watchFiles += $dependencyPackage
          try {
            $dependencyManifest = Get-Content -LiteralPath $dependencyPackage -Raw | ConvertFrom-Json
            $main = if ($dependencyManifest.main) { [string]$dependencyManifest.main } else { 'index.js' }
            $entry = Join-Path $dependencyRoot $main
            if (Test-Path -LiteralPath $entry -PathType Leaf) { $watchFiles += $entry }
          } catch { }
        }
      }
    } catch { Write-Log "profile package.json could not be parsed for update monitoring: $($_.Exception.Message)" }
  }

  $parts = @()
  foreach ($file in @($watchFiles | Sort-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    try {
      $item = Get-Item -LiteralPath $file
      $hash = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
      # DSH itself can touch cordis.yml's timestamp during startup without
      # changing its contents. Timestamps therefore cause a perpetual
      # restart loop; content identity is the authoritative update signal.
      $parts += "$($item.FullName)|$($item.Length)|$hash"
    } catch { return $null }
  }
  return ($parts -join ';')
}

function Wait-ChildExit($proc, $initialFingerprint, [string]$BootHash) {
  $nextCheck = [DateTime]::UtcNow.AddSeconds($UpdateCheckInterval)
  $startupGraceUntil = [DateTime]::UtcNow.AddSeconds(180)
  $nextHealthCheck = [DateTime]::UtcNow.AddSeconds(3)
  $healthFailures = 0
  $healthSequence = New-Object Diagnostics.Stopwatch
  $script:LastHealthFailureSeconds = 0
  $pendingFingerprint = $null
  $lastCollisionDetail = ''
  $script:ChildWasReady = $false
  while ($proc) {
    if (Test-Paused) { return 'paused' }
    try { $proc.Refresh(); if ($proc.HasExited) { return 'exited' } } catch { return 'exited' }
    if ($script:SupervisesBrowserWrapper -and [DateTime]::UtcNow -ge $nextHealthCheck) {
      $health = Get-OwnedBrowserHealth $proc.Id
      if ($health -eq 'ready') {
        if (-not $script:ChildWasReady) { Write-Log "verified browser readiness for pid $($proc.Id)" }
        $script:ChildWasReady = $true
        $healthFailures = 0
        $healthSequence.Reset()
        $script:LastHealthFailureSeconds = 0
        $lastCollisionDetail = ''
        if ($BootHash) {
          $checkpoint = Save-ProfileCheckpoint $profilePaths $BootHash 'verified-boot'
          if ($checkpoint -ne 'writer-busy') {
            Write-Log "web profile checkpoint: $checkpoint"
            $BootHash = ''
          }
        }
      } elseif ($health -eq 'ready-collision') {
        # Loopback ownership and HTTP were proven before and after, but a
        # non-loopback owner shares the port number. The tracked DSH is
        # alive: never count a collision as a crash and never checkpoint
        # without strict single ownership.
        $healthFailures = 0
        $healthSequence.Reset()
        $script:LastHealthFailureSeconds = 0
        if (-not $script:ChildWasReady) {
          Write-Log "verified browser readiness for pid $($proc.Id) despite non-loopback port collision: $script:LastHealthDetail"
        } elseif ($script:LastHealthDetail -ne $lastCollisionDetail) {
          Write-Log "browser port collision persists for pid $($proc.Id): $script:LastHealthDetail"
        }
        $lastCollisionDetail = $script:LastHealthDetail
        $script:ChildWasReady = $true
      } elseif ($health -eq 'unknown') {
        # An unavailable process/port inventory is not evidence of a crash.
        $healthFailures = 0
        $healthSequence.Reset()
        $script:LastHealthFailureSeconds = 0
      } elseif ([DateTime]::UtcNow -ge $startupGraceUntil) {
        if ($healthFailures -eq 0) { $healthSequence.Restart() }
        $healthFailures++
        $sequenceSeconds = $healthSequence.Elapsed.TotalSeconds
        $script:LastHealthFailureSeconds = [Math]::Round($sequenceSeconds, 1)
        Write-Log "browser health check failed ($healthFailures/3): $script:LastHealthDetail (failure sequence $($script:LastHealthFailureSeconds)s)"
        if (Test-HealthFailureUnhealthy $script:LastHealthDetail $healthFailures $sequenceSeconds) { return 'unhealthy' }
      }
      $nextHealthCheck = [DateTime]::UtcNow.AddSeconds(10)
    }
    if (-not $ChildCmd -and $initialFingerprint -and [DateTime]::UtcNow -ge $nextCheck) {
      $nextCheck = [DateTime]::UtcNow.AddSeconds($UpdateCheckInterval)
      $currentFingerprint = Get-DshInstallFingerprint (Resolve-DshBin)
      if ($currentFingerprint -and $currentFingerprint -ne $initialFingerprint) {
        if ($pendingFingerprint -eq $currentFingerprint) { return 'updated' }
        $pendingFingerprint = $currentFingerprint
        Write-Log 'possible DSH package update detected; waiting for one stable recheck.'
      } else { $pendingFingerprint = $null }
    }
    Start-Sleep -Seconds 1
  }
  return 'exited'
}

function Get-SupervisorMutexName {
  $normalizedHome = [IO.Path]::GetFullPath($script:DshHome).TrimEnd('\').ToLowerInvariant()
  $key = "port=$Port|dshHome=$normalizedHome"
  $sha = [Security.Cryptography.SHA256]::Create()
  try { $hash = ($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($key)) | ForEach-Object {$_.ToString('x2')}) -join '' }
  finally { $sha.Dispose() }
  return "Local\dsh-autostart-p$Port-$($hash.Substring(0,20))"
}

$mutex = New-Object Threading.Mutex($false,(Get-SupervisorMutexName))
$hasMutex = $false
try {
  try { $hasMutex = $mutex.WaitOne(0,$false) } catch [Threading.AbandonedMutexException] { $hasMutex = $true }
  if (-not $hasMutex) { Write-Log 'another supervisor is already running; exiting duplicate.'; exit 0 }
  Write-ProcessRecord $supervisorFile (Get-Process -Id $PID) 'supervisor'

  $bootFailures = 0
  $lastProfileBlocker = ''
  while (-not (Test-Paused)) {
    $existing = $null
    $bootHash = ''
    $p = Get-ManagedPid
    if ($p) { $existing = Get-Process -Id $p -ErrorAction SilentlyContinue }
    $portCollision = $false
    if (-not $existing) {
      $owner = Find-PortOwner $Port
      $ownedByTarget = if ($owner -and $script:SupervisesBrowserWrapper) {
        Test-IsBrowserWrapperProcess $owner
      } elseif ($owner) { Test-IsDshWebProcess $owner } else { $false }
      if ($owner -and $ownedByTarget) {
        $existing = Get-Process -Id $owner -ErrorAction SilentlyContinue
        if ($existing) {
          $kind = if ($script:SupervisesBrowserWrapper) { 'custom' } else { 'adopted-dsh' }
          Write-ProcessRecord $stateFile $existing $kind
          $existing.Id | Set-Content -LiteralPath $pidFile -Encoding ascii
          Write-Log "adopting verified web launcher pid $owner on port $Port."
        }
      } elseif ($owner) {
        $portCollision = $true
        $snapshot = Get-ListenerSnapshot $Port
        $listenerText = if ($snapshot -and $snapshot.listeners.Count -gt 0) {
          (@($snapshot.listeners | ForEach-Object { "$($_.owner):$($_.port)" }) | Sort-Object -Unique) -join ','
        } else { 'unknown' }
        Write-Log "port $Port belongs to unrelated pid $owner; refusing to adopt or kill it. listeners=$listenerText"
      }
    }

    if (-not $existing -and -not $portCollision) {
      if ($script:UseProfileRecovery -and $profilePaths) {
        $sample = Get-ProfilePatchSample $profilePaths
        if ($sample.state -eq 'zero-filled') {
          $recovery = Restore-ZeroedProfilePatch $profilePaths $sample.hash {
            -not (Test-Paused) -and -not (Get-ManagedPid) -and (Test-ListenerAbsent $Port)
          }
          if ($recovery -ne $lastProfileBlocker) {
            Write-Log "web profile is zero-filled: $recovery"
            $lastProfileBlocker = $recovery
          }
          $sample = Get-ProfilePatchSample $profilePaths
          if ($sample.state -eq 'zero-filled') {
            Start-Sleep -Seconds 15
            continue
          }
        }
        if ($sample.state -eq 'present') { $bootHash = $sample.hash }
        $lastProfileBlocker = ''
      }
      if (Test-Paused) { break }
      $existing = Start-DataNode
    }
    if (-not $existing) {
      $bootFailures = [Math]::Min($bootFailures + 1, 6)
      Start-Sleep -Seconds (Get-RetryDelay $bootFailures)
      continue
    }

    $fingerprint = if ($ChildCmd) { $null } else { Get-DshInstallFingerprint (Resolve-DshBin) }
    $reason = Wait-ChildExit $existing $fingerprint $bootHash
    if ($reason -eq 'paused') {
      Write-Log 'automatic restart paused; current DSH left running.'
      break
    }
    $keepState = $false
    if ($reason -eq 'updated') {
      Write-Log 'stable DSH package update confirmed; restarting tracked DSH.'
      $tracked = Get-ManagedPid
      if ($tracked -eq $existing.Id) {
        $trackedStart = Get-RecordStartUtc (Read-JsonFile $stateFile)
        try { Stop-Process -Id $tracked -Force -ErrorAction Stop } catch { Write-Log "update restart stop failed: $($_.Exception.Message)" }
        if (-not (Wait-ProcessInstanceGone $tracked $trackedStart 5)) {
          $keepState = $true
          Write-Log "update restart stop unconfirmed pid=$tracked; keeping process state for re-verification."
        }
      }
    } elseif ($reason -eq 'unhealthy') {
      Write-Log "tracked browser launcher pid $($existing.Id) failed three health checks; restarting its process tree. Failure sequence lasted $($script:LastHealthFailureSeconds)s."
      if (-not (Stop-ManagedInstance)) {
        $keepState = $true
        Write-Log "restart stop unconfirmed for pid $($existing.Id); keeping process state for re-verification."
      }
    } else { Write-Log "tracked process $($existing.Id) exited." }
    if (-not $keepState) { Remove-Item $pidFile,$stateFile -Force -ErrorAction SilentlyContinue }
    if (-not (Test-Paused)) {
      if ($script:ChildWasReady) { $bootFailures = 0 }
      else { $bootFailures = [Math]::Min($bootFailures + 1, 6) }
      Start-Sleep -Seconds (Get-RetryDelay $bootFailures)
    }
  }
} finally {
  try {
    $record = Read-JsonFile $supervisorFile
    if ($record -and [int]$record.pid -eq $PID) { Remove-Item $supervisorFile -Force -ErrorAction SilentlyContinue }
  } catch { }
  if ($hasMutex) { try { $mutex.ReleaseMutex() } catch { } }
  $mutex.Dispose()
}
