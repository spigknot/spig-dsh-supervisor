# On-demand control panel. It has no tray process and consumes no memory after
# the window is closed.
param(
  [string]$StateDir = '',
  [switch]$ShimDispatch,
  [string]$ShimTargets = '',
  [string]$DshHome = ''
)
$ErrorActionPreference = 'Stop'
if ($ShimDispatch) {
  # `dsh` command entry point (via dsh-shim.ps1): same contract as the legacy
  # shim -- `web [--no-open|--help]` opens the fixed 3080 bridge, every other
  # subcommand passes through to the real DSH with its exit code preserved.
  $targetsFile = if ($ShimTargets) { $ShimTargets } else { Join-Path $env:LOCALAPPDATA 'Programs\DSH-Web-Command\shim-targets.json' }
  $targets = Get-Content -LiteralPath $targetsFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($targets.tool -ne 'spig-dsh-supervisor') { Write-Error "Refusing to use a foreign shim targets file: $targetsFile"; exit 3 }
  $realDsh = [string]$targets.realDsh
  $nodeExe = [string]$targets.node
  $wrapper = [string]$targets.wrapper
  foreach ($required in @($realDsh, $nodeExe, $wrapper)) {
    if (-not $required -or -not (Test-Path -LiteralPath $required)) { Write-Error "Shim target was not found: $required"; exit 3 }
  }
  $rest = @($args)
  if ($rest.Count -gt 0 -and $rest[0] -ieq 'web') {
    if ($rest.Count -eq 1) { & $nodeExe $wrapper; exit $LASTEXITCODE }
    if ($rest.Count -eq 2 -and $rest[1] -ieq '--no-open') { & $nodeExe $wrapper '--no-open'; exit $LASTEXITCODE }
    if ($rest.Count -eq 2 -and ($rest[1] -ieq '--help' -or $rest[1] -ieq '-h')) {
      Write-Output 'Usage: dsh web [--no-open]'
      Write-Output 'Opens the fixed DSH browser endpoint on port 3080. The internal DSH token is handled by the local bridge.'
      exit 0
    }
    Write-Output 'This launcher always uses port 3080 without a browser login.'
    Write-Output 'Usage: dsh web [--no-open]'
    exit 2
  }
  & $realDsh @rest
  exit $LASTEXITCODE
}
# The installed shortcut pins StateDir; from the staged layout it also
# identifies the DSH home even in a shell that has no DSH_HOME variable.
$relativeState = 'plugins\spig-dsh-supervisor\autostart'
if ([string]::IsNullOrWhiteSpace($DshHome) -and -not [string]::IsNullOrWhiteSpace($StateDir)) {
  $shortcutState = [IO.Path]::GetFullPath($StateDir).TrimEnd('\')
  if ($shortcutState.EndsWith(('\' + $relativeState), [StringComparison]::OrdinalIgnoreCase)) {
    $DshHome = Split-Path (Split-Path (Split-Path $shortcutState -Parent) -Parent) -Parent
  }
}
if ([string]::IsNullOrWhiteSpace($DshHome)) { $DshHome = $env:DSH_HOME }
if ([string]::IsNullOrWhiteSpace($DshHome)) { $DshHome = Join-Path $env:USERPROFILE '.dsh' }
$DshHome = [IO.Path]::GetFullPath($DshHome)
$canonicalState = Join-Path $DshHome $relativeState
$stage = Join-Path $canonicalState 'runtime\dsh-autostart'
if (($StateDir -and [IO.Path]::GetFullPath($StateDir).TrimEnd('\') -ine $canonicalState) -or
    [IO.Path]::GetFullPath($PSScriptRoot).TrimEnd('\') -ine $stage) {
  [Console]::Error.WriteLine('Control panel is not paired with the canonical supervisor runtime. Run control-dsh.cmd instead.')
  exit 4
}
$StateDir = $canonicalState
$dispatcher = Join-Path $stage 'supervisor-control.ps1'
if (-not (Test-Path -LiteralPath $dispatcher -PathType Leaf)) {
  [Console]::Error.WriteLine('Staged supervisor dispatcher is missing.')
  exit 3
}
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$text = @{
  title = 'DSH Autostart Control'
  enabled = 'ENABLED'; paused = 'PAUSED'; running = 'RUNNING'; notRunning = 'NOT RUNNING'
  autoRestart = 'Auto-restart'; dsh = 'DSH'; supervisor = 'Supervisor'
  statusUnavailable = 'Status unavailable'; resume = 'Resume / Start'; pause = 'Pause auto-restart'
  restart = 'Restart DSH'; stop = 'Stop DSH + pause'; web = 'Open DSH Web'; logs = 'Open Logs'
  note = 'This panel runs only while open; closing it leaves no UI process.'
}

function Get-Text([string]$Key) {
  return $text[$Key]
}

function Invoke-ControlAction([string]$Action) {
  # Capture a failed child exit without native stderr becoming a terminating error.
  $ErrorActionPreference = 'Continue'
  $output = (& $powershell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $dispatcher $Action -DshHome $DshHome 2>&1 | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) {
    if (-not $output) { $output = 'Supervisor control action failed.' }
    throw $output
  }
  return $output
}

$form = New-Object Windows.Forms.Form
$form.Size = New-Object Drawing.Size(470,318)
$form.StartPosition = 'CenterScreen'
$form.FormBorderStyle = 'FixedDialog'
$form.MaximizeBox = $false

$status = New-Object Windows.Forms.Label
$status.Location = New-Object Drawing.Point(18,18)
$status.Size = New-Object Drawing.Size(425,93)
$status.Font = New-Object Drawing.Font('Segoe UI',10)
$form.Controls.Add($status)

$note = New-Object Windows.Forms.Label
$note.Location = New-Object Drawing.Point(18,243)
$note.Size = New-Object Drawing.Size(425,28)
$form.Controls.Add($note)

$script:actionButtons = @{}

function Format-ReadinessAndRecovery($Data) {
  $readiness = if ($Data.webHealth -eq 'ready-collision') { 'local only (port conflict)' }
    elseif ($Data.webHealth -eq 'unknown') { 'unknown' }
    elseif ($Data.healthOk -eq $true) { 'ready' }
    elseif ($Data.healthOk -eq $false) { 'unavailable' }
    else { 'not checked' }
  $states = @('present', 'missing', 'empty', 'zero-filled', 'contains-nul', 'unreadable', 'too-large', 'unsafe-path')
  $patch = if ($Data.profileRecovery.patchState -in $states) { $Data.profileRecovery.patchState } else { 'unknown' }
  $checkpoint = if ($Data.profileRecovery.checkpoint) { 'available' } else { 'not available' }
  return "Web readiness: $readiness`r`nProfile patch: $patch; checkpoint $checkpoint"
}

function Refresh-Status {
  try {
    $data = (Invoke-ControlAction '-Status') | ConvertFrom-Json
    $mode = if ($data.paused) { Get-Text 'paused' } else { Get-Text 'enabled' }
    $dshState = if ($data.dshRunning) { "$(Get-Text 'running') (PID $($data.dshPid))" } else { Get-Text 'notRunning' }
    $guard = if ($data.supervisorRunning) { Get-Text 'running' } else { Get-Text 'notRunning' }
    $status.Text = "$(Get-Text 'autoRestart'): $mode`r`n$(Get-Text 'dsh'): $dshState`r`n$(Get-Text 'supervisor'): $guard`r`n$(Format-ReadinessAndRecovery $data)"
  } catch { $status.Text = "$(Get-Text 'statusUnavailable'): $($_.Exception.Message)" }
}

function Add-Button($key,$x,$y,$action) {
  $button = New-Object Windows.Forms.Button
  $button.Location = New-Object Drawing.Point($x,$y)
  $button.Size = New-Object Drawing.Size(132,38)
  $button.Add_Click({
    try {
      Invoke-ControlAction $action | Out-Null
      Start-Sleep -Milliseconds 350
    } catch {
      [Windows.Forms.MessageBox]::Show($_.Exception.Message,(Get-Text 'title')) | Out-Null
    }
    Refresh-Status
  }.GetNewClosure())
  $form.Controls.Add($button)
  $script:actionButtons[$key] = $button
}

Add-Button 'resume' 18 121 '-Start'
Add-Button 'pause' 160 121 '-Pause'
Add-Button 'restart' 302 121 '-Restart'
Add-Button 'stop' 18 173 '-Stop'

$openWeb = New-Object Windows.Forms.Button
$openWeb.Location = New-Object Drawing.Point(160,173)
$openWeb.Size = New-Object Drawing.Size(132,38)
$openWeb.Add_Click({ Start-Process 'http://127.0.0.1:3080' })
$form.Controls.Add($openWeb)

$openLogs = New-Object Windows.Forms.Button
$openLogs.Location = New-Object Drawing.Point(302,173)
$openLogs.Size = New-Object Drawing.Size(132,38)
$openLogs.Add_Click({
  $path = Join-Path $StateDir 'logs'
  New-Item -ItemType Directory -Force -Path $path | Out-Null
  Start-Process explorer.exe -ArgumentList ('"' + $path + '"')
})
$form.Controls.Add($openLogs)

function Apply-Text {
  $form.Text = Get-Text 'title'
  foreach ($key in $script:actionButtons.Keys) { $script:actionButtons[$key].Text = Get-Text $key }
  $openWeb.Text = Get-Text 'web'
  $openLogs.Text = Get-Text 'logs'
  $note.Text = Get-Text 'note'
}

Apply-Text
Refresh-Status
[void]$form.ShowDialog()
