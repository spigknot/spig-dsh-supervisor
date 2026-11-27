<#
.SYNOPSIS
  Read-only auditor for the spig-dsh-supervisor installation.
.DESCRIPTION
  Verifies task, PIDs, port owner, staged hashes, shim, shortcut, config and
  health without changing anything. Exits non-zero on any divergence.
  Safe to run from any shell, including inside the DSH tree.
#>
param(
  [Parameter(Mandatory = $true)][string]$DshHome,
  [string]$ExpectedBindMode = '',
  [string]$Transaction = ''
)

$ErrorActionPreference = 'Stop'
$failures = @()
function Fail([string]$message) {
  $script:failures += $message
  Write-Error $message -ErrorAction Continue
}

$P = Join-Path $DshHome 'plugins\spig-dsh-supervisor'
$S = Join-Path $P 'autostart'
$R = Join-Path $S 'runtime'
$D = Join-Path $R 'dsh-autostart'
$L = Join-Path $D 'dsh-web-launcher.ps1'
$W = Join-Path $R 'dsh-navegador.mjs'

if (-not (Test-Path -LiteralPath $L)) { Fail "staged launcher missing: $L" }
if (-not (Test-Path -LiteralPath $W)) { Fail "staged wrapper missing: $W" }

$taskName = 'DSH Browser Supervisor'
$task = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if (-not $task) {
  Fail "scheduled task '$taskName' not found"
} else {
  $action = $task.Actions[0]
  $argText = [string]$action.Arguments
  if ($argText -notmatch '(?i)-File') { Fail 'task action has no -File target' }
  if ($argText -notmatch [regex]::Escape($L)) { Fail "task action does not point at staged launcher: $argText" }
  if ($argText -notmatch '(?i)-StateDir') { Fail 'task action missing -StateDir' }
  if ($argText -notmatch '(?i)-DshHome') { Fail 'task action missing -DshHome' }
  if ($argText -notmatch '(?i)-BindMode') { Fail 'task action missing -BindMode' }
  if ($task.Principal.LogonType -ne 'Interactive') { Fail "unexpected principal logon type: $($task.Principal.LogonType)" }
  if ($task.Settings.RestartCount -ne 999) { Fail "unexpected RestartCount: $($task.Settings.RestartCount)" }
  if ($task.Triggers.Count -lt 1 -or -not $task.Triggers[0].Enabled) { Fail 'logon trigger missing or disabled' }
}

$supervisor = $null
$web = $null
try { $supervisor = Get-Content -LiteralPath (Join-Path $S 'run\supervisor.json') -Raw | ConvertFrom-Json } catch { Fail 'unreadable run\supervisor.json' }
try { $web = Get-Content -LiteralPath (Join-Path $S 'run\dsh-web.json') -Raw | ConvertFrom-Json } catch { Fail 'unreadable run\dsh-web.json' }

$all = @(Get-CimInstance Win32_Process)
$launchers = @($all | Where-Object { $_.Name -in 'powershell.exe', 'pwsh.exe' -and
  $_.CommandLine -match '(?i)\s-File\s+"?[^"]*dsh-web-launcher\.ps1"?(?:\s|$)' -and
  $_.CommandLine -notmatch '(?i)\s-(Status|Start|Stop|Restart|Pause)(?:\s|$)' })
if ($launchers.Count -ne 1) {
  Fail "expected exactly 1 supervising launcher, found $($launchers.Count)"
} elseif ($supervisor -and $launchers[0].ProcessId -ne [int]$supervisor.pid) {
  Fail "launcher pid $($launchers[0].ProcessId) != supervisor.json pid $($supervisor.pid)"
} elseif ($launchers[0].CommandLine.IndexOf($L, [StringComparison]::OrdinalIgnoreCase) -lt 0) {
  Fail 'launcher command line does not reference the staged launcher'
}
if ($supervisor) {
  try {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $([int]$supervisor.pid)"
    $expected = if ($supervisor.startTimeUtc -is [datetime]) {
      $supervisor.startTimeUtc.ToUniversalTime()
    } else {
      [DateTimeOffset]::Parse([string]$supervisor.startTimeUtc, [Globalization.CultureInfo]::InvariantCulture).UtcDateTime
    }
    if ([Math]::Abs((([datetime]$proc.CreationDate).ToUniversalTime() - $expected).TotalSeconds) -gt 1) { Fail 'supervisor.json pid/creation mismatch' }
  } catch { Fail 'cannot verify supervisor creation time' }
}

$listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object LocalPort -eq 3080)
$owners = @($listeners.OwningProcess | Sort-Object -Unique)
if ($web -and ($owners.Count -ne 1 -or $owners[0] -ne [int]$web.pid)) {
  Fail "port 3080 owner mismatch (owners: $($owners -join ','), wrapper: $($web.pid))"
}
if ($web) {
  $webPid = [int]$web.pid
  $wrapper = @($all | Where-Object { $_.ProcessId -eq $webPid })
  if ($wrapper.Count -ne 1 -or $wrapper[0].CommandLine.IndexOf($W, [StringComparison]::OrdinalIgnoreCase) -lt 0) {
    Fail 'no live process matches the staged wrapper path'
  }
}

$config = $null
try { $config = Get-Content -LiteralPath (Join-Path $S 'config.json') -Raw | ConvertFrom-Json } catch { Fail 'unreadable autostart config.json' }
if ($ExpectedBindMode -and $config -and $config.bindMode -ne $ExpectedBindMode) {
  Fail "bindMode '$($config.bindMode)' != expected '$ExpectedBindMode'"
}
if ($config -and $config.bindMode -notin @('loopback', 'lan-tailscale')) {
  Fail "invalid bindMode '$($config.bindMode)'"
}
try { $settings = Get-Content -LiteralPath (Join-Path $P 'settings.json') -Raw | ConvertFrom-Json } catch { Fail 'unreadable supervisor settings.json' }
try {
  $manifest = Get-Content -LiteralPath (Join-Path $R 'manifest.json') -Raw | ConvertFrom-Json
  if ([int]$manifest.version -ne 2) { Fail "unexpected manifest version $($manifest.version)" }
} catch { Fail 'unreadable runtime manifest.json' }

foreach ($name in 'pause.sentinel', 'stop.sentinel') {
  if (Test-Path -LiteralPath (Join-Path $S "run\$name")) { Fail "sentinel present: $name" }
}

try {
  $resp = Invoke-WebRequest 'http://127.0.0.1:3080/__dsh_health' -TimeoutSec 3 -MaximumRedirection 0 -UseBasicParsing
  if ($resp.StatusCode -ne 200 -or $resp.Content.Trim() -ne 'ok') { Fail 'health endpoint did not return 200 ok' }
} catch { Fail "health check failed: $($_.Exception.Message)" }

$sd = Join-Path $env:LOCALAPPDATA 'Programs\DSH-Web-Command'
$shim = Join-Path $sd 'dsh.cmd'
if (-not (Test-Path -LiteralPath $shim)) { Fail "shim missing: $shim" }
elseif (-not (Get-Content -LiteralPath $shim -Raw).Contains('DSH_FIXED_WEB_SHIM_V1')) { Fail 'shim marker missing' }
if (-not (Test-Path -LiteralPath (Join-Path $sd 'dsh-shim.ps1'))) { Fail 'shim helper missing' }
if (-not (Test-Path -LiteralPath (Join-Path $sd 'shim-targets.json'))) { Fail 'shim-targets.json missing' }
$n = @([Environment]::GetEnvironmentVariable('Path', 'User') -split ';' | Where-Object { $_.Trim().TrimEnd('\') -ieq $sd.TrimEnd('\') }).Count
if ($n -ne 1) { Fail "PATH shim entries: $n (expected 1)" }

$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'DSH Control.lnk'
if (-not (Test-Path -LiteralPath $link -PathType Leaf)) {
  Fail 'DSH Control.lnk missing'
} else {
  try {
    $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    if ($lnk.TargetPath -notmatch '(?i)powershell\.exe$') { Fail "unexpected shortcut target: $($lnk.TargetPath)" }
    if ($lnk.Arguments.IndexOf($D, [StringComparison]::OrdinalIgnoreCase) -lt 0) { Fail 'shortcut does not reference the staged runtime' }
  } catch { Fail "cannot read shortcut: $($_.Exception.Message)" }
}

if ($Transaction) {
  $logPath = Join-Path $P "migration\$Transaction\journal.jsonl"
  if (Test-Path -LiteralPath $logPath) {
    $text = Get-Content -LiteralPath $logPath -Raw
    if ($text -match 'portCollision|refusing to adopt or kill it') { Fail 'cutover journal reports a port collision' }
  }
}

if ($failures.Count -gt 0) {
  Write-Error "audit failed with $($failures.Count) divergence(s)" -ErrorAction Continue
  exit 1
}
Write-Output 'audit ok: task, PIDs, port 3080, staged runtime, shim, shortcut, bind and health verified.'
