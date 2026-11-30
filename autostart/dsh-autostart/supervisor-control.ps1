[CmdletBinding(PositionalBinding = $false)]
param(
  [switch]$Status,
  [switch]$Start,
  [switch]$Pause,
  [switch]$Stop,
  [switch]$Restart,
  [switch]$Control,
  [switch]$ProbeHealth,
  [string]$DshHome = ''
)

$ErrorActionPreference = 'Stop'

$actions = @(@($Status, $Start, $Pause, $Stop, $Restart, $Control) | Where-Object { $_.IsPresent })
if ($actions.Count -ne 1 -or ($ProbeHealth -and -not $Status)) {
  [Console]::Error.WriteLine('Choose an explicit action: -Status [-ProbeHealth], -Start, -Pause, -Stop, -Restart or -Control (optional -DshHome <path>). Install and remove through DSH.')
  exit 2
}

$stateSuffix = 'plugins\spig-dsh-supervisor\autostart'
$stageSuffix = 'runtime\dsh-autostart'
$stagedSuffix = '\' + (Join-Path $stateSuffix $stageSuffix)
if ($PSScriptRoot.EndsWith($stagedSuffix, [StringComparison]::OrdinalIgnoreCase)) {
  $installedHome = $PSScriptRoot.Substring(0, $PSScriptRoot.Length - $stagedSuffix.Length)
  if ($installedHome -match '^[A-Z]:$') { $installedHome += '\' }
  $installedHome = [IO.Path]::GetFullPath($installedHome)
  if (-not [string]::IsNullOrWhiteSpace($DshHome) -and
      [IO.Path]::GetFullPath($DshHome).TrimEnd('\') -ine $installedHome.TrimEnd('\')) {
    [Console]::Error.WriteLine('A staged command cannot target another DSH home. Use the checkout entrypoint with an explicit home.')
    exit 4
  }
  $DshHome = $installedHome
}
if ([string]::IsNullOrWhiteSpace($DshHome)) { $DshHome = $env:DSH_HOME }
if ([string]::IsNullOrWhiteSpace($DshHome)) { $DshHome = Join-Path $env:USERPROFILE '.dsh' }
$DshHome = [IO.Path]::GetFullPath($DshHome)
$state = Join-Path $DshHome $stateSuffix
$stage = Join-Path $state $stageSuffix
$launcher = Join-Path $stage 'dsh-web-launcher.ps1'
if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
  [Console]::Error.WriteLine('Staged supervisor launcher is missing. Enable supervised startup in DSH; this command will not install or repair it.')
  exit 3
}

if ($Status) {
  $launcherArgs = @{ Status = $true; StateDir = $state; DshHome = $DshHome }
  if ($ProbeHealth) { $launcherArgs.ProbeHealth = $true }
  & $launcher @launcherArgs
  exit $LASTEXITCODE
}

if ($Control) {
  $panel = Join-Path $stage 'dsh-control.ps1'
  if (-not (Test-Path -LiteralPath $panel -PathType Leaf)) {
    [Console]::Error.WriteLine('Staged supervisor control panel is missing.')
    exit 3
  }
  & $panel -StateDir $state -DshHome $DshHome
  exit $LASTEXITCODE
}

function Test-SameAbsolutePath([string]$value, [string]$expected) {
  if ($value -notmatch '^(?:[A-Z]:[\\/]|\\\\)') { return $false }
  return ([IO.Path]::GetFullPath($value).TrimEnd('\', '/') -ieq $expected.TrimEnd('\', '/'))
}

function Read-CanonicalTask {
  try {
    $task = Get-ScheduledTask -TaskPath '\' -TaskName 'DSH Browser Supervisor' -ErrorAction Stop
    $actions = @($task.Actions)
    if ($actions.Count -ne 1 -or $task.State -notin @('Ready', 'Running')) { return $null }
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    if ($task.Principal.LogonType -ne 'Interactive') { return $null }
    if ($task.Principal.UserId -notin @($identity.Name, $identity.User.Value)) {
      # The CIM projection may omit the domain. Never trust a short name alone.
      if ($task.Principal.UserId -ne ($identity.Name -split '\\')[-1]) { return $null }
      [xml]$definition = Export-ScheduledTask -TaskPath '\' -TaskName 'DSH Browser Supervisor' -ErrorAction Stop
      $principals = @($definition.Task.Principals.Principal)
      if ($principals.Count -ne 1 -or [string]$principals[0].UserId -ne $identity.User.Value) { return $null }
    }
    $action = $actions[0]
    $runner = Join-Path $state 'run\dsh-web-launcher-hidden.vbs'
    $wscript = Join-Path $env:SystemRoot 'System32\wscript.exe'
    if (-not (Test-SameAbsolutePath $action.Execute $wscript) -or
        -not (Test-SameAbsolutePath $action.WorkingDirectory $stage) -or
        -not (Test-Path -LiteralPath $runner -PathType Leaf)) { return $null }

    # Read only the current action shape emitted by install-supervisor.ps1.
    # Consume all arguments; duplicates, unknown switches and malformed values
    # cannot pass by containing a canonical -File substring somewhere else.
    $text = ([string]$action.Arguments).Trim()
    $prefix = [regex]::Match($text, '(?i)\A//B[ \t]+//Nologo[ \t]+"([^"\r\n]+)"(?=[ \t])')
    if (-not $prefix.Success -or -not (Test-SameAbsolutePath $prefix.Groups[1].Value $runner)) { return $null }
    $parameters = @{}
    $allowed = @('File', 'Port', 'StateDir', 'BindMode', 'DshUserProfile', 'DshHome', 'DshInstallDir', 'NodePath', 'TailscalePath')
    $argument = [regex]'\G[ \t]+-([A-Za-z]+)[ \t]+(?:"([^"\r\n]+)"|([^\s"]+))'
    $offset = $prefix.Length
    while ($offset -lt $text.Length) {
      $pair = $argument.Match($text, $offset)
      if (-not $pair.Success) { return $null }
      $name = $pair.Groups[1].Value
      if ($name -notin $allowed -or $parameters.ContainsKey($name)) { return $null }
      $parameters[$name] = if ($pair.Groups[2].Success) { $pair.Groups[2].Value } else { $pair.Groups[3].Value }
      $offset += $pair.Length
    }
    if (-not (Test-SameAbsolutePath $parameters.File $launcher) -or
        -not (Test-SameAbsolutePath $parameters.StateDir $state) -or
        -not (Test-SameAbsolutePath $parameters.DshHome $DshHome) -or
        $parameters.Port -ne '3080' -or $parameters.BindMode -notin @('loopback', 'lan-tailscale')) { return $null }
    foreach ($name in @('DshUserProfile', 'DshInstallDir', 'NodePath', 'TailscalePath')) {
      if ($name -eq 'TailscalePath' -and -not $parameters.ContainsKey($name)) { continue }
      if ($parameters[$name] -notmatch '^(?:[A-Z]:[\\/]|\\\\)') { return $null }
    }
    return @{ Task = $task; Parameters = $parameters }
  } catch { return $null }
}

$verified = Read-CanonicalTask
if (-not $verified) {
  [Console]::Error.WriteLine('Refused: registered action is not the canonical supervisor task (or could not be verified). Use staged maintenance outside the DSH process tree.')
  exit 4
}

$launcherArgs = @{ StateDir = $state; DshHome = $DshHome }
foreach ($name in @('Port', 'BindMode', 'DshUserProfile', 'DshInstallDir', 'NodePath', 'TailscalePath')) {
  if ($verified.Parameters.ContainsKey($name)) { $launcherArgs[$name] = $verified.Parameters[$name] }
}

function Test-OutsideTree([int]$targetPid) {
  $processId = $PID
  $childStarted = $null
  try {
    $target = Get-CimInstance Win32_Process -Filter "ProcessId = $targetPid" -ErrorAction Stop
    if (-not $target.CreationDate) { return $false }
    $targetStarted = ([DateTime]$target.CreationDate).ToUniversalTime()
    for ($i = 0; $i -lt 64; $i++) {
      if ($processId -eq $targetPid) { return $false }
      $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop
      if (-not $process.CreationDate -or $null -eq $process.ParentProcessId) { return $false }
      $started = ([DateTime]$process.CreationDate).ToUniversalTime()
      if ($null -ne $childStarted -and $started -ge $childStarted) { return $false }
      # A genuine ancestor older than the target proves that the chain cannot
      # pass through the target, even if Explorer's parent has already exited.
      if ($started -lt $targetStarted) { return $true }
      $childStarted = $started
      $processId = [int]$process.ParentProcessId
      if ($processId -eq 0) { return $true }
    }
  } catch {}
  return $false
}

if ($Restart -or $Stop) {
  $tracked = $null
  try { $tracked = (& $launcher -Status @launcherArgs) | ConvertFrom-Json -ErrorAction Stop } catch {}
  $targetPid = $tracked.dshPid -as [int]
  if (-not $tracked.dshRunning -or $targetPid -le 0 -or -not (Test-OutsideTree $targetPid)) {
    [Console]::Error.WriteLine('Cannot prove this shell is outside the managed DSH process tree. No process was stopped; use an external terminal and check status.')
    exit 6
  }
  if ($Restart -and -not $tracked.supervisorRunning) {
    [Console]::Error.WriteLine('Refused: the canonical supervisor is not running. Run -Start before requesting a restart.')
    exit 6
  }
}

if (-not $Start) {
  if ($Restart) { $launcherArgs.Restart = $true }
  if ($Stop) { $launcherArgs.Stop = $true }
  if ($Pause) { $launcherArgs.Pause = $true }
  & $launcher @launcherArgs
  exit $LASTEXITCODE
}

try {
  foreach ($name in @('pause.sentinel', 'stop.sentinel')) {
    $marker = Join-Path $state "run\$name"
    if (Test-Path -LiteralPath $marker) { Remove-Item -LiteralPath $marker -Force -ErrorAction Stop }
  }
  Start-ScheduledTask -InputObject $verified.Task -ErrorAction Stop
  Write-Output 'Supervision start requested.'
} catch {
  [Console]::Error.WriteLine('Could not resume the canonical supervisor task.')
  exit 5
}
exit 0
