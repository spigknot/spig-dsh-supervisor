import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scripts = fileURLToPath(new URL('../autostart/dsh-autostart/', import.meta.url));
const winOnly = { skip: process.platform !== 'win32' };
const q = value => "'" + value.replaceAll("'", "''") + "'";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'spig-control-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'DSH home é');
  const state = join(home, 'plugins', 'spig-dsh-supervisor', 'autostart');
  const stage = join(state, 'runtime', 'dsh-autostart');
  const source = join(root, 'checkout source');
  const inherited = join(root, 'unrelated inherited state');
  mkdirSync(stage, { recursive: true });
  mkdirSync(source);
  for (const name of ['setup.cmd', 'control-dsh.cmd', 'supervisor-control.ps1']) {
    if (existsSync(join(scripts, name))) {
      copyFileSync(join(scripts, name), join(source, name));
      copyFileSync(join(scripts, name), join(stage, name));
    }
  }
  for (const dir of [source, stage]) {
    writeFileSync(join(dir, 'dsh-web-launcher.ps1'), [
      'param([switch]$Status, [switch]$ProbeHealth, [switch]$Pause, [switch]$Stop, [switch]$Restart, [string]$StateDir, [string]$DshHome, [string]$DshUserProfile, [string]$BindMode, [string]$DshInstallDir, [string]$NodePath, [int]$Port)',
      '$managed = $env:DSH_TEST_TRACKED_PID -as [int]',
      '[ordered]@{ actualLauncher=$PSCommandPath; state=$StateDir; home=$DshHome; status=[bool]$Status; probed=[bool]$ProbeHealth; paused=$false; dshPid=$managed; dshRunning=[bool]$managed; supervisorRunning=[bool]$managed; restarted=[bool]$Restart; stopped=[bool]$Stop; bind=$BindMode; node=$NodePath } | ConvertTo-Json -Compress',
      'exit 0',
    ].join('\r\n'));
    for (const [script, code] of [['install-supervisor.ps1', 69], ['dsh-control.ps1', 70]]) {
      writeFileSync(join(dir, script), `Write-Output 'unexpected ${script} invocation'\r\nexit ${code}`);
    }
  }
  const env = { ...process.env, DSH_HOME: home, DSH_AUTOSTART_STATE_DIR: inherited };
  function cmd(command, cwd = source) {
    // Windows PowerShell inherits the console's output code page. Force UTF-8
    // in the fixture console without changing the user's console or PATH.
    const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"chcp 65001 >nul & ${command}"`], {
      cwd, env, windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf8', timeout: 15_000,
    });
    if (result.error) throw result.error;
    return result;
  }
  function dispatch(action, { shortName = false, xmlSid = '$identity.User.Value', workingDirectory = stage, extraArgs = '', taskLauncher = join(stage, 'dsh-web-launcher.ps1'), taskState = state, ancestry } = {}) {
    const probe = join(root, 'scheduler-fixture.ps1');
    const runner = join(state, 'run', 'dsh-web-launcher-hidden.vbs');
    mkdirSync(join(state, 'run'), { recursive: true });
    writeFileSync(runner, 'rem Fixture only; must never be executed\r\n');
    const taskArgs = `//B //Nologo "${runner}" -File "${taskLauncher}" -Port 3080 -StateDir "${taskState}" -BindMode lan-tailscale -DshUserProfile "${env.USERPROFILE}" -DshHome "${home}" -DshInstallDir "${join(root, 'fake DSH')}" -NodePath "${join(root, 'fake Node.exe')}"${extraArgs}`;
    writeFileSync(probe, '\uFEFF' + [
      '$ErrorActionPreference = "Stop"',
      '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
      '$identity = [Security.Principal.WindowsIdentity]::GetCurrent()',
      `$env:DSH_TEST_TRACKED_PID = ${ancestry ? "'8123'" : "''"}`,
      `$global:task = @{ TaskName = 'DSH Browser Supervisor'; TaskPath = '\\'; State = 'Ready'; Principal = @{ LogonType = 'Interactive'; UserId = $identity.Name }; Actions = @(@{ Execute = (Join-Path $env:SystemRoot 'System32\\wscript.exe'); WorkingDirectory = ${q(workingDirectory)}; Arguments = ${q(taskArgs)} }) }`,
      `function global:Get-ScheduledTask { param($TaskPath,$TaskName) if ($TaskPath -ne '\\' -or $TaskName -ne $global:task.TaskName) { throw 'unexpected task lookup' }; return $global:task }`,
      ...(shortName ? ['$global:task.Principal.UserId = $env:USERNAME', `$global:xmlSid = ${xmlSid}`] : []),
      'function global:Export-ScheduledTask { param($TaskPath,$TaskName) return "<Task><Principals><Principal><UserId>$global:xmlSid</UserId></Principal></Principals></Task>" }',
      'function global:Start-ScheduledTask { param($InputObject) if ($InputObject -ne $global:task) { throw "wrong task" }; [Console]::Out.WriteLine("started verified task") }',
      'function global:Register-ScheduledTask { throw "unexpected task registration" }',
      'function global:Stop-ScheduledTask { throw "unexpected task stop" }',
      'function global:Unregister-ScheduledTask { throw "unexpected task removal" }',
      `function global:Get-CimInstance {
        param($ClassName,$Filter)
        if ($Filter -eq 'ProcessId = 8123') { return @{ CreationDate = [datetime]'2026-01-01T00:00:10Z' } }
        if ($Filter -eq "ProcessId = $PID") {
          $started = [datetime]'2026-01-01T00:00:11Z'
          ${ancestry === 'inside' ? 'return @{ ParentProcessId = 8123; CreationDate = $started }' : ''}
          ${ancestry === 'outside' ? 'return @{ ParentProcessId = 0; CreationDate = $started }' : ''}
          ${['older-parent', 'recycled-parent'].includes(ancestry) ? 'return @{ ParentProcessId = 7777; CreationDate = $started }' : ''}
        }
        if ($Filter -eq 'ProcessId = 7777') {
          ${ancestry === 'older-parent' ? `return @{ ParentProcessId = 6666; CreationDate = [datetime]'2026-01-01T00:00:08Z' }` : ''}
          ${ancestry === 'recycled-parent' ? `return @{ ParentProcessId = 0; CreationDate = [datetime]'2026-01-01T00:00:12Z' }` : ''}
        }
        throw 'fixture cannot prove ancestry'
      }`,
      'function global:Start-Process { throw "unexpected process start" }',
      `& ${q(join(source, 'supervisor-control.ps1'))} -${action}`,
      'exit $LASTEXITCODE',
    ].join('\r\n'));
    return cmd(`"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${probe}"`);
  }
  return { root, home, state, stage, source, inherited, env, cmd, dispatch };
}

test('short scheduler account requires the current token SID in the task XML', winOnly, t => {
  const f = fixture(t);
  assert.equal(f.dispatch('Start', { shortName: true, xmlSid: "'S-1-5-18'" }).status, 4);
  const own = f.dispatch('Start', { shortName: true });
  assert.equal(own.status, 0, own.stderr);
});

test('checkout setup status invokes the staged launcher with canonical state and home', winOnly, t => {
  const f = fixture(t);
  const res = f.cmd('setup.cmd -status');
  assert.equal(res.status, 0, res.stderr);
  const info = JSON.parse(res.stdout.trim());
  assert.equal(info.actualLauncher, join(f.stage, 'dsh-web-launcher.ps1'));
  assert.equal(info.state, f.state);
  assert.equal(info.home, f.home);
  assert.equal(info.status, true);
  assert.equal(existsSync(f.inherited), false);
});

test('staged setup pins its own home even when another DSH_HOME is inherited', winOnly, t => {
  const f = fixture(t);
  f.env.DSH_HOME = f.inherited;
  const res = f.cmd('setup.cmd -Status', f.stage);
  assert.equal(res.status, 0, res.stderr);
  const info = JSON.parse(res.stdout.trim());
  assert.equal(info.actualLauncher, join(f.stage, 'dsh-web-launcher.ps1'));
  assert.equal(info.state, f.state);
  assert.equal(info.home, f.home);
  assert.equal(existsSync(f.inherited), false);
});

test('checkout status reports missing stage without falling back to source or making state', winOnly, t => {
  const f = fixture(t);
  const absentHome = join(f.root, 'not installed');
  const res = f.cmd(`setup.cmd -Status -DshHome "${absentHome}"`);
  assert.equal(res.status, 3, res.stderr);
  assert.match(res.stderr, /Staged supervisor launcher is missing/);
  assert.equal(res.stdout.trim(), '');
  assert.equal(existsSync(absentHome), false);
});

test('checkout status probes health only when explicitly requested', winOnly, t => {
  const f = fixture(t);
  const ordinary = f.cmd('setup.cmd -Status');
  assert.equal(ordinary.status, 0, ordinary.stderr);
  assert.equal(JSON.parse(ordinary.stdout.trim()).probed, false);
  const probe = f.cmd('setup.cmd -Status -ProbeHealth');
  assert.equal(probe.status, 0, probe.stderr);
  assert.equal(JSON.parse(probe.stdout.trim()).probed, true);
});

test('start resumes the verified task instance with its installed launch parameters', winOnly, t => {
  const f = fixture(t);
  const marker = join(f.state, 'run', 'pause.sentinel');
  mkdirSync(join(f.state, 'run'), { recursive: true });
  writeFileSync(marker, 'fixture');
  const res = f.dispatch('Start');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /started verified task/);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(f.inherited), false);
});

test('start refuses a task from the checkout without touching the pause marker', winOnly, t => {
  const f = fixture(t);
  const marker = join(f.state, 'run', 'pause.sentinel');
  mkdirSync(join(f.state, 'run'), { recursive: true });
  writeFileSync(marker, 'fixture');
  const res = f.dispatch('Start', { taskLauncher: join(f.source, 'dsh-web-launcher.ps1') });
  assert.equal(res.status, 4, res.stderr);
  assert.match(res.stderr, /not the canonical supervisor task/);
  assert.equal(res.stdout.trim(), '');
  assert.equal(existsSync(marker), true);
});

test('start refuses a canonical launcher paired with the wrong state', winOnly, t => {
  const f = fixture(t);
  const res = f.dispatch('Start', { taskState: f.inherited });
  assert.equal(res.status, 4, res.stderr);
  assert.equal(res.stdout.trim(), '');
  assert.equal(existsSync(f.inherited), false);
});

test('start refuses ambiguous task arguments rather than choosing one StateDir', winOnly, t => {
  const f = fixture(t);
  const res = f.dispatch('Start', { extraArgs: ` -StateDir "${f.inherited}"` });
  assert.equal(res.status, 4, res.stderr);
  assert.equal(res.stdout.trim(), '');
});

test('restart from outside the managed tree invokes the staged launcher with installed parameters', winOnly, t => {
  const f = fixture(t);
  const res = f.dispatch('Restart', { ancestry: 'outside' });
  assert.equal(res.status, 0, res.stderr);
  const info = JSON.parse(res.stdout.trim());
  assert.equal(info.restarted, true);
  assert.equal(info.actualLauncher, join(f.stage, 'dsh-web-launcher.ps1'));
  assert.equal(info.state, f.state);
  assert.equal(info.home, f.home);
  assert.equal(info.bind, 'lan-tailscale');
  assert.equal(info.node, join(f.root, 'fake Node.exe'));
});

test('restart can prove outside ancestry before reaching dead desktop ancestors', winOnly, t => {
  const res = fixture(t).dispatch('Restart', { ancestry: 'older-parent' });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(JSON.parse(res.stdout.trim()).restarted, true);
});

for (const ancestry of ['inside', 'unknown', 'recycled-parent']) {
  test(`restart refuses ${ancestry} ancestry before invoking the action`, winOnly, t => {
    const res = fixture(t).dispatch('Restart', { ancestry });
    assert.equal(res.status, 6, res.stderr);
    assert.match(res.stderr, /Cannot prove this shell is outside the managed DSH process tree/);
    assert.equal(res.stdout.trim(), '');
  });
}

test('checkout control wrapper opens the staged panel with canonical state', winOnly, t => {
  const f = fixture(t);
  for (const dir of [f.source, f.stage]) {
    writeFileSync(join(dir, 'dsh-control.ps1'), [
      'param([string]$StateDir, [string]$DshHome)',
      '[ordered]@{ panel=$PSCommandPath; state=$StateDir; home=$DshHome } | ConvertTo-Json -Compress',
      'exit 0',
    ].join('\r\n'));
  }
  const res = f.cmd('control-dsh.cmd');
  assert.equal(res.status, 0, res.stderr);
  assert.notEqual(res.stdout.trim(), '', 'control wrapper must invoke the staged panel and return its output');
  const info = JSON.parse(res.stdout.trim());
  assert.equal(info.panel, join(f.stage, 'dsh-control.ps1'));
  assert.equal(info.state, f.state);
  assert.equal(info.home, f.home);
});

test('control panel rejects an explicit state outside the installed pair before loading WinForms', winOnly, t => {
  const f = fixture(t);
  const panel = join(f.stage, 'dsh-control.ps1');
  copyFileSync(join(scripts, 'dsh-control.ps1'), panel);
  const probe = join(f.root, 'panel-fixture.ps1');
  writeFileSync(probe, '\uFEFF' + [
    '$ErrorActionPreference = "Stop"',
    'function global:Add-Type { throw "must not initialize WinForms for inconsistent state" }',
    `& ${q(panel)} -StateDir ${q(f.inherited)} -DshHome ${q(f.home)}`,
    'exit $LASTEXITCODE',
  ].join('\r\n'));
  const res = f.cmd(`"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${probe}"`);
  assert.equal(res.status, 4, res.stderr);
  assert.match(res.stderr, /Control panel is not paired with the canonical supervisor runtime/);
  assert.equal(existsSync(f.inherited), false);
});

test('installed shortcut can pin the correct home independently of inherited home', winOnly, t => {
  const f = fixture(t);
  const panel = join(f.stage, 'dsh-control.ps1');
  copyFileSync(join(scripts, 'dsh-control.ps1'), panel);
  const probe = join(f.root, 'shortcut-fixture.ps1');
  writeFileSync(probe, '\uFEFF' + [
    '$ErrorActionPreference = "Stop"',
    `$env:DSH_HOME = ${q(f.inherited)}`,
    'function global:Add-Type { if ($DshHome -ne $env:DSH_HOME) { [Console]::Out.WriteLine($DshHome); exit 0 }; throw "panel used ambient DSH_HOME" }',
    `& ${q(panel)} -StateDir ${q(f.state)}`,
    'exit $LASTEXITCODE',
  ].join('\r\n'));
  const res = f.cmd(`"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${probe}"`);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), f.home);
});

test('panel describes readiness separately from patch state without showing checkpoint details', winOnly, t => {
  const f = fixture(t);
  const panel = join(scripts, 'dsh-control.ps1');
  const probe = join(f.root, 'panel-labels.ps1');
  writeFileSync(probe, '\uFEFF' + [
    '$ErrorActionPreference = "Stop"',
    '$tokens = $null; $errors = $null',
    `$ast = [Management.Automation.Language.Parser]::ParseFile(${q(panel)}, [ref]$tokens, [ref]$errors)`,
    'if ($errors) { throw "Control panel parser error" }',
    '$formatter = $ast.Find({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq "Format-ReadinessAndRecovery" }, $true)',
    'if (-not $formatter) { throw "Panel readiness formatter is missing" }',
    '. ([scriptblock]::Create($formatter.Extent.Text))',
    '$unprobed = Format-ReadinessAndRecovery ([pscustomobject]@{ dshRunning = $true; profileRecovery = @{ patchState = "zero-filled"; checkpoint = @{ source = "do not print me" } } })',
    '$healthy = Format-ReadinessAndRecovery ([pscustomobject]@{ healthOk = $true })',
    '$failed = Format-ReadinessAndRecovery ([pscustomobject]@{ healthOk = $false })',
    '$shared = Format-ReadinessAndRecovery ([pscustomobject]@{ healthOk = $true; webHealth = "ready-collision" })',
    '$unknown = Format-ReadinessAndRecovery ([pscustomobject]@{ healthOk = $null; webHealth = "unknown" })',
    '@{ unprobed = $unprobed; healthy = $healthy; failed = $failed; shared = $shared; unknown = $unknown } | ConvertTo-Json -Compress',
  ].join('\r\n'));
  const res = f.cmd(`"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${probe}"`);
  assert.equal(res.status, 0, res.stderr);
  const labels = JSON.parse(res.stdout.trim());
  assert.match(labels.unprobed, /Web readiness: not checked/);
  assert.match(labels.unprobed, /Profile patch: zero-filled; checkpoint available/);
  assert.doesNotMatch(labels.unprobed, /do not print me/);
  assert.match(labels.healthy, /Web readiness: ready/);
  assert.match(labels.failed, /Web readiness: unavailable/);
  assert.match(labels.shared, /Web readiness: local only \(port conflict\)/);
  assert.match(labels.unknown, /Web readiness: unknown/);
});

test('checkout setup does not automatically install', winOnly, t => {
  const res = fixture(t).cmd('setup.cmd');
  assert.equal(res.status, 2, res.stderr);
  assert.match(res.stderr, /Choose an explicit action/);
  assert.doesNotMatch(res.stdout, /invocation/);
});

for (const action of ['-Install', '-Uninstall', '-statsu', '-Status -Start']) {
  test(`checkout setup rejects ${action} before dispatch`, winOnly, t => {
    const res = fixture(t).cmd(`setup.cmd ${action}`);
    assert.notEqual(res.status, 0, res.stderr);
    assert.equal(res.stdout.trim(), '');
    assert.doesNotMatch(res.stderr, /unexpected .* invocation/);
  });
}

// ---------------------------------------------------------------------------
// Launcher probes: real functions extracted from dsh-web-launcher.ps1 with
// every OS dependency (TCP inventory, HTTP health, processes, sleep, kill,
// log) replaced by doubles. No real DSH, port 3080 or scheduler is touched.
// ---------------------------------------------------------------------------

const launcherSource = fileURLToPath(new URL('../autostart/dsh-autostart/dsh-web-launcher.ps1', import.meta.url));

function runLauncherProbe(t, scenarioLines, { realHealth = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'spig-launcher-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = join(root, 'state');
  const runDir = join(state, 'run');
  mkdirSync(runDir, { recursive: true });
  const probe = join(root, 'probe.ps1');
  const denied = [
    'Test-DshBrowserHealth', 'Get-ProcessInfo', 'Write-Log', 'Find-PortOwner', 'Test-IsDshWebProcess',
    'Test-IsBrowserWrapperProcess', 'Get-ProcessCommandLine', 'Start-DataNode', 'Resolve-DshBin',
    'Get-DshInstallFingerprint', 'Start-SupervisorProcess', 'Get-SupervisorProcess', 'Test-CheckpointCaller',
    'Write-ProcessRecord', 'Ensure-StateDirs', 'Get-SupervisorMutexName', 'Test-Paused', 'Set-Paused',
    'Clear-Paused', 'Save-ProfileCheckpoint', 'Restore-ZeroedProfilePatch', 'Get-ProfilePatchSample',
    'Invoke-TaskKillTree',
  ];
  if (realHealth) denied.splice(denied.indexOf('Test-DshBrowserHealth'), 1);
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    `$global:LauncherPath = ${q(launcherSource)}`,
    `$global:ProbeRoot = ${q(root)}`,
    '$Port = 3080',
    '$script:SupervisesBrowserWrapper = $true',
    "$script:WrapperPath = 'C:\\fake\\dsh-navegador.mjs'",
    `$script:StateDir = ${q(state)}`,
    `$runDir = ${q(runDir)}`,
    `$pidFile = ${q(join(runDir, 'dsh-web.pid'))}`,
    `$stateFile = ${q(join(runDir, 'dsh-web.json'))}`,
    `$stopFile = ${q(join(runDir, 'pause.sentinel'))}`,
    `$legacyStopFile = ${q(join(runDir, 'stop.sentinel'))}`,
    `$supervisorFile = ${q(join(runDir, 'supervisor.json'))}`,
    `$LogDir = ${q(join(state, 'logs'))}`,
    `$logFile = ${q(join(state, 'logs', 'launcher-probe.log'))}`,
    '$UpdateCheckInterval = 5',
    "$ChildCmd = 'fake-child'",
    '$script:StopConfirmTimeoutSec = 1',
    '$global:FakeProcesses = @{}',
    '$global:FakeListeners = @()',
    '$global:FakeHttpOk = $true',
    "$global:FakeHttpCategory = 'timeout'",
    '$global:HttpCalls = 0',
    '$global:Logs = @()',
    '$global:CheckpointCalls = 0',
    '$global:FakePaused = $false',
    '$global:StopStubborn = $false',
    '$global:StopCalls = @()',
    '$global:TaskkillCalls = @()',
    '$global:FakeTaskkillExit = 0',
    '$global:FakeCimFails = $false',
    '$global:FakeCimFailsAfterKill = $false',
    'function global:Get-NetTCPConnection { param($State, $LocalPort, $ErrorAction) return @($global:FakeListeners) }',
    'function global:Test-DshBrowserHealth { $global:HttpCalls++; if ($global:FakeHttpOk) { return "ok" }; return [string]$global:FakeHttpCategory }',
    'function global:Test-IsBrowserWrapperProcess { param([int]$processId) return $true }',
    'function global:Test-IsDshWebProcess { param([int]$processId) return $false }',
    'function global:Find-PortOwner { param([int]$port) return $null }',
    'function global:Get-ProcessInfo { param([int]$processId) if ($global:FakeProcesses.ContainsKey($processId) -and $global:FakeProcesses[$processId].Alive) { return [pscustomobject]$global:FakeProcesses[$processId].Info }; return $null }',
    'function global:Write-Log { param($msg) $global:Logs += @([string]$msg) }',
    'function global:Start-Sleep { param($Seconds, $Milliseconds) $ms = if ($null -ne $Milliseconds) { [Math]::Min([int]$Milliseconds, 25) } elseif ($null -ne $Seconds) { [Math]::Min([int]($Seconds * 1000), 25) } else { 25 }; Microsoft.PowerShell.Utility\\Start-Sleep -Milliseconds $ms }',
    'function global:Stop-Process { param($Id, [switch]$Force, $ErrorAction) $global:StopCalls += @([int]$Id); if (-not $global:StopStubborn -and $global:FakeProcesses.ContainsKey([int]$Id)) { $global:FakeProcesses[[int]$Id].Alive = $false }; if ($global:FakeCimFailsAfterKill) { $global:FakeCimFails = $true } }',
    'function global:Invoke-TaskKillTree { param([int]$ProcessId) $global:TaskkillCalls += @([int]$ProcessId); if ([int]$global:FakeTaskkillExit -ne 0) { return [int]$global:FakeTaskkillExit }; if (-not $global:StopStubborn -and $global:FakeProcesses.ContainsKey($ProcessId)) { $global:FakeProcesses[$ProcessId].Alive = $false }; if ($global:FakeCimFailsAfterKill) { $global:FakeCimFails = $true }; return 0 }',
    'function global:Get-CimInstance { param($ClassName, $Filter, $ErrorAction) if ($global:FakeCimFails) { throw "simulated CIM failure" }; if ($Filter -match "ProcessId = (\\d+)") { $id = [int]$Matches[1]; if ($global:FakeProcesses.ContainsKey($id) -and $global:FakeProcesses[$id].Alive) { return [pscustomobject]$global:FakeProcesses[$id].Info } }; return $null }',
    'function global:Test-Paused { return [bool]$global:FakePaused }',
    'function global:Save-ProfileCheckpoint { param($paths, $hashValue, $source) $global:CheckpointCalls++; return "unchanged" }',
    'function global:Get-DshInstallFingerprint { param($bin) return $null }',
    `$denied = @(${denied.map(name => `'${name}'`).join(',')})`,
    '$tokens = $null; $parseErrors = $null',
    '$ast = [Management.Automation.Language.Parser]::ParseFile($global:LauncherPath, [ref]$tokens, [ref]$parseErrors)',
    "if ($parseErrors) { throw 'launcher parser error' }",
    '$functions = $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)',
    'foreach ($fn in $functions) { if ($denied -contains $fn.Name) { continue }; . ([scriptblock]::Create($fn.Extent.Text)) }',
    ...scenarioLines,
  ];
  writeFileSync(probe, '\uFEFF' + lines.join('\r\n') + '\r\n');
  const command = `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${probe}"`;
  const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"chcp 65001 >nul & ${command}"`], {
    cwd: root, env: { ...process.env }, windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf8', timeout: 30_000,
  });
  if (result.error) throw result.error;
  return { root, state, runDir, result };
}

function seedManagedPid(creationExpr = '$started') {
  return [
    "$started = '2026-01-01T00:00:00.0000000Z'",
    `$global:FakeProcesses[60332] = @{ Alive = $true; Info = @{ CreationDate = [datetime](${creationExpr}); CommandLine = 'fake wrapper'; ParentProcessId = 0 } }`,
    "$record = [ordered]@{ pid = 60332; startTimeUtc = $started; kind = 'custom' }",
    '$record | ConvertTo-Json -Compress | Set-Content -LiteralPath $stateFile -Encoding ascii',
  ];
}

function healthScenario(t, listeners, httpOk, httpCategory = 'timeout') {
  const fake = listeners.map(l => l.address === null
    ? `[pscustomobject]@{ LocalPort = ${l.port}; OwningProcess = ${l.pid} }`
    : `[pscustomobject]@{ LocalAddress = '${l.address}'; LocalPort = ${l.port}; OwningProcess = ${l.pid} }`).join(', ');
  const lines = [
    ...seedManagedPid(),
    `$global:FakeListeners = @(${fake})`,
    `$global:FakeHttpOk = ${httpOk ? '$true' : '$false'}`,
    `$global:FakeHttpCategory = '${httpCategory}'`,
    '$result = Get-OwnedBrowserHealth 60332',
    '[ordered]@{ result = $result; detail = $script:LastHealthDetail; httpCalls = $global:HttpCalls } | ConvertTo-Json -Compress',
  ];
  const { result } = runLauncherProbe(t, lines);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}

test('browser health separates a LAN port collision from a DSH outage', winOnly, t => {
  const collision = healthScenario(t, [
    { pid: 60332, address: '0.0.0.0', port: 3080 },
    { pid: 32312, address: '192.0.2.50', port: 3080 },
    { pid: 32312, address: '198.51.100.20', port: 3080 },
    { pid: 7777, address: '127.0.0.1', port: 9999 },
  ], true);
  assert.equal(collision.result, 'ready-collision');
  assert.equal(collision.httpCalls, 1);
  assert.match(collision.detail, /owners=32312,60332/);
  assert.match(collision.detail, /32312:3080/);
  assert.doesNotMatch(collision.detail, /\d+[.]\d+[.]\d+[.]\d+/);
  assert.match(collision.detail, /http=ok/);
  assert.match(collision.detail, /managedLoopback=true/);

  const strict = healthScenario(t, [
    { pid: 60332, address: '127.0.0.1', port: 3080 },
  ], true);
  assert.equal(strict.result, 'ready');
  assert.equal(strict.httpCalls, 1);

  const httpDown = healthScenario(t, [
    { pid: 60332, address: '0.0.0.0', port: 3080 },
  ], false, 'timeout');
  assert.equal(httpDown.result, 'not-ready');
  assert.match(httpDown.detail, /http=timeout/);

  const httpStatus = healthScenario(t, [
    { pid: 60332, address: '0.0.0.0', port: 3080 },
  ], false, 'http-503');
  assert.equal(httpStatus.result, 'not-ready');
  assert.match(httpStatus.detail, /http=http-503/);

  const httpBody = healthScenario(t, [
    { pid: 60332, address: '0.0.0.0', port: 3080 },
  ], false, 'body-invalid');
  assert.equal(httpBody.result, 'not-ready');
  assert.match(httpBody.detail, /http=body-invalid/);

  const noLoopback = healthScenario(t, [
    { pid: 60332, address: '192.0.2.50', port: 3080 },
    { pid: 32312, address: '127.0.0.1', port: 3080 },
  ], true);
  assert.equal(noLoopback.result, 'unknown');
  assert.equal(noLoopback.httpCalls, 0);
  assert.match(noLoopback.detail, /managedLoopback=false/);

  const loopbackTaken = healthScenario(t, [
    { pid: 60332, address: '0.0.0.0', port: 3080 },
    { pid: 32312, address: '127.0.0.1', port: 3080 },
  ], true);
  assert.equal(loopbackTaken.result, 'unknown');
  assert.equal(loopbackTaken.httpCalls, 0);
  assert.match(loopbackTaken.detail, /loopbackExclusive=false/);

  const ipv6Only = healthScenario(t, [
    { pid: 60332, address: '::1', port: 3080 },
  ], true);
  assert.equal(ipv6Only.result, 'unknown');
  assert.equal(ipv6Only.httpCalls, 0);
  assert.match(ipv6Only.detail, /managedLoopback=false/);

  const missingAddress = healthScenario(t, [
    { pid: 60332, address: null, port: 3080 },
  ], true);
  assert.equal(missingAddress.result, 'unknown');
  assert.equal(missingAddress.httpCalls, 0);

  const absentWrapper = healthScenario(t, [
    { pid: 32312, address: '127.0.0.1', port: 3080 },
  ], true);
  assert.equal(absentWrapper.result, 'not-ready');
  assert.equal(absentWrapper.httpCalls, 0);
  assert.match(absentWrapper.detail, /managedLoopback=false/);
});

function waitScenario(t, listeners) {
  const fake = listeners.map(l => `[pscustomobject]@{ LocalAddress = '${l.address}'; LocalPort = ${l.port}; OwningProcess = ${l.pid} }`).join(', ');
  const lines = [
    ...seedManagedPid(),
    `$global:FakeListeners = @(${fake})`,
    '$global:RefreshCount = 0',
    '$proc = [pscustomobject]@{ Id = 60332; HasExited = $false }',
    '$proc | Add-Member -MemberType ScriptMethod -Name Refresh -Value { $global:RefreshCount++; if ($global:RefreshCount -ge 220) { $this.HasExited = $true } }',
    "$reason = Wait-ChildExit $proc $null 'boot-hash-value'",
    '[ordered]@{ reason = $reason; childWasReady = $script:ChildWasReady; checkpointCalls = $global:CheckpointCalls; logs = @($global:Logs) } | ConvertTo-Json -Compress',
  ];
  const { result } = runLauncherProbe(t, lines);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}

test('wait loop keeps a loopback-proven DSH on LAN collision without checkpointing', winOnly, t => {
  const collision = waitScenario(t, [
    { pid: 60332, address: '0.0.0.0', port: 3080 },
    { pid: 32312, address: '192.0.2.50', port: 3080 },
  ]);
  assert.equal(collision.reason, 'exited');
  assert.equal(collision.childWasReady, true);
  assert.equal(collision.checkpointCalls, 0);
  const collisionLog = collision.logs.join('\n');
  assert.match(collisionLog, /non-loopback port collision/);
  assert.match(collisionLog, /owners=32312,60332/);

  const strict = waitScenario(t, [
    { pid: 60332, address: '127.0.0.1', port: 3080 },
  ]);
  assert.equal(strict.childWasReady, true);
  assert.equal(strict.checkpointCalls, 1);
  assert.match(strict.logs.join('\n'), /web profile checkpoint: unchanged/);
});

test('busy loopback probes tolerate 90 s while other health failures keep the 3-check rule', winOnly, t => {
  const detail = (managed, http) =>
    `result=not-ready owners=60332 listeners=60332:3080 managedLoopback=${managed} loopbackExclusive=true http=${http}`;
  const cases = [
    ['two failures never trigger', detail(true, 'timeout'), 2, 200, false],
    ['busy timeout under 90 s', detail(true, 'timeout'), 3, 20, false],
    ['busy timeout just under 90 s', detail(true, 'timeout'), 10, 89.9, false],
    ['busy timeout stuck reaches 90 s', detail(true, 'timeout'), 10, 90, true],
    ['busy http-503 under 90 s', detail(true, 'http-503'), 9, 80, false],
    ['busy http-503 stuck reaches 90 s', detail(true, 'http-503'), 9, 90, true],
    ['body-invalid keeps the 3-check rule', detail(true, 'body-invalid'), 3, 0, true],
    ['error keeps the 3-check rule', detail(true, 'error'), 3, 0, true],
    ['body-invalid with two failures waits', detail(true, 'body-invalid'), 2, 200, false],
    ['no managed loopback keeps the 3-check rule', detail(false, 'timeout'), 3, 0, true],
    ['port without managed process keeps the 3-check rule',
      'result=not-ready owners=none listeners=none managedLoopback=false loopbackExclusive=false http=skipped', 3, 0, true],
    ['other http status keeps the 3-check rule', detail(true, 'http-504'), 3, 0, true],
  ];
  const lines = [
    `$cases = @(${cases.map(([, text, failures, seconds]) => `@{ d = ${q(text)}; n = ${failures}; s = ${seconds} }`).join(', ')})`,
    '$out = @(foreach ($case in $cases) { [bool](Test-HealthFailureUnhealthy $case.d $case.n $case.s) })',
    '@($out) | ConvertTo-Json -Compress',
  ];
  const { result } = runLauncherProbe(t, lines);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout.trim()), cases.map(([, , , , expected]) => expected));
});

async function slowHealthServer(t, mode, delayMs) {
  const script = [
    "const http = require('node:http');",
    `const mode = ${JSON.stringify(mode)}; const delay = ${delayMs};`,
    'const server = http.createServer((req, res) => {',
    "  if (mode === 'body') {",
    "    res.writeHead(200, { 'content-type': 'text/plain' });",
    '    res.flushHeaders();',
    "    setTimeout(() => res.end('ok'), delay);",
    '  } else {',
    "    setTimeout(() => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); }, delay);",
    '  }',
    '});',
    "server.listen(0, '127.0.0.1', () => process.stdout.write(String(server.address().port) + '\\n'));",
  ].join('\n');
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
  t.after(() => new Promise(resolve => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', resolve);
    child.kill();
  }));
  let output = '';
  await new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { output += chunk; if (output.includes('\n')) resolve(); });
    child.once('error', reject);
    child.once('exit', code => { if (!output.includes('\n')) reject(new Error(`slow health fixture exited ${code}`)); });
  });
  return Number(output.trim());
}

test('browser health HTTP probe tolerates slow headers and a slow body within 6000 ms', winOnly, async t => {
  for (const mode of ['headers', 'body']) {
    const port = await slowHealthServer(t, mode, 3300);
    const { result } = runLauncherProbe(t, [
      `$Port = ${port}`,
      '$r = Test-DshBrowserHealth',
      '"RESULT=" + $r',
    ], { realHealth: true });
    assert.equal(result.status, 0, `${mode}: ${result.stderr}`);
    assert.equal(result.stdout.trim(), 'RESULT=ok', mode);
  }
});

test('Wait-ChildExit wires the pure busy tolerance with a monotonic sequence and the 180 s grace', () => {
  const launcher = readFileSync(launcherSource, 'ascii');
  const health = launcher.match(/function Test-DshBrowserHealth \{[\s\S]*?\r?\n\}/u)?.[0] ?? '';
  assert.match(health, /Timeout = 6000/u);
  assert.match(health, /ReadWriteTimeout = 6000/u);
  const wait = launcher.slice(launcher.indexOf('function Wait-ChildExit'), launcher.indexOf('function Get-SupervisorMutexName'));
  assert.match(wait, /AddSeconds\(180\)/u, 'startup grace must stay 180 seconds');
  assert.match(wait, /Diagnostics\.Stopwatch/u);
  assert.match(wait, /healthSequence\.Elapsed/u);
  assert.match(wait, /Test-HealthFailureUnhealthy/u);
  assert.match(wait, /health check failed \(\$healthFailures\/3/u);
  assert.match(wait, /LastHealthFailureSeconds/u);
});

function stopScenario(t, stubborn, opts = {}) {
  const lines = [
    ...(opts.reusedPid ? seedManagedPid(`'2026-01-01T01:00:00.0000000Z'`) : seedManagedPid()),
    `$global:StopStubborn = ${stubborn ? '$true' : '$false'}`,
    `$global:FakeTaskkillExit = ${opts.taskkillExit ?? 0}`,
    `$global:FakeCimFailsAfterKill = ${opts.cimFailsAfterKill ? '$true' : '$false'}`,
    '$result = Stop-ManagedInstance',
    "[ordered]@{ result = $result; stateExists = (Test-Path -LiteralPath $stateFile); logs = @($global:Logs); stopCalls = @($global:StopCalls); taskkillCalls = @($global:TaskkillCalls) } | ConvertTo-Json -Compress",
  ];
  const { result } = runLauncherProbe(t, lines);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout.trim());
}

test('stop keeps process state and reports failure while the instance stays alive', winOnly, t => {
  const stubborn = stopScenario(t, true);
  assert.equal(stubborn.result, false);
  assert.equal(stubborn.stateExists, true);
  const stubbornLog = stubborn.logs.join('\n');
  assert.match(stubbornLog, /stop unconfirmed/);
  assert.match(stubbornLog, /state kept/);
  assert.match(stubbornLog, /method=taskkill-tree/);
  assert.doesNotMatch(stubbornLog, /stopped dsh web/);
  assert.deepEqual(stubborn.taskkillCalls, [60332]);
  assert.deepEqual(stubborn.stopCalls, []);

  const cooperative = stopScenario(t, false);
  assert.equal(cooperative.result, true);
  assert.equal(cooperative.stateExists, false);
  assert.deepEqual(cooperative.taskkillCalls, [60332]);
  assert.match(cooperative.logs.join('\n'), /stopped dsh web \(pid 60332 method=taskkill-tree/);

  const taskkillFailed = stopScenario(t, false, { taskkillExit: 128 });
  assert.equal(taskkillFailed.result, true);
  assert.deepEqual(taskkillFailed.taskkillCalls, [60332]);
  assert.deepEqual(taskkillFailed.stopCalls, [60332]);
  assert.match(taskkillFailed.logs.join('\n'), /taskkill-exit=128;stop-process-fallback/);

  const cimDown = stopScenario(t, false, { cimFailsAfterKill: true });
  assert.equal(cimDown.result, false);
  assert.equal(cimDown.stateExists, true);
  assert.deepEqual(cimDown.taskkillCalls, [60332]);
  assert.doesNotMatch(cimDown.logs.join('\n'), /stopped dsh web/);
  assert.match(cimDown.logs.join('\n'), /stop unconfirmed/);

  const reused = stopScenario(t, false, { reusedPid: true });
  assert.equal(reused.result, true);
  assert.equal(reused.stateExists, false);
  assert.deepEqual(reused.taskkillCalls, []);
  assert.deepEqual(reused.stopCalls, []);
});

function launcherScriptScenario(t, action, stubborn) {
  const root = mkdtempSync(join(tmpdir(), 'spig-launcher-script-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const state = join(home, 'plugins', 'spig-dsh-supervisor', 'autostart');
  const stage = join(state, 'runtime', 'dsh-autostart');
  const runDir = join(state, 'run');
  mkdirSync(stage, { recursive: true });
  mkdirSync(runDir, { recursive: true });
  // Neutralize the real binary in the fixture copy: the invariant must not
  // depend on -ChildArgs steering execution away from the taskkill branch.
  const launcherCopy = readFileSync(launcherSource, 'utf8').replaceAll('System32\\taskkill.exe', 'System32\\spig-missing-binary.exe');
  assert.doesNotMatch(launcherCopy, /taskkill\.exe/i);
  writeFileSync(join(stage, 'dsh-web-launcher.ps1'), launcherCopy);
  const started = '2026-01-01T00:00:00.0000000Z';
  writeFileSync(join(runDir, 'dsh-web.json'), JSON.stringify({ pid: 60332, startTimeUtc: started, kind: 'custom' }));
  writeFileSync(join(runDir, 'supervisor.json'), JSON.stringify({ pid: 11256, startTimeUtc: started }));
  const nodePath = join(root, 'fake-node.exe');
  writeFileSync(nodePath, '');
  const probe = join(root, 'probe.ps1');
  const lines = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)',
    "$global:FakeProcesses = @{ 60332 = @{ Alive = $true; CreationDate = [datetime]'2026-01-01T00:00:00.0000000Z' }; 11256 = @{ Alive = $true; CreationDate = [datetime]'2026-01-01T00:00:00.0000000Z' } }",
    `$global:StopStubborn = ${stubborn ? '$true' : '$false'}`,
    'function global:Get-CimInstance { param($ClassName, $Filter, $ErrorAction) if ($Filter -match "ProcessId = (\\d+)") { $id = [int]$Matches[1]; if ($global:FakeProcesses.ContainsKey($id) -and $global:FakeProcesses[$id].Alive) { return [pscustomobject]@{ CreationDate = $global:FakeProcesses[$id].CreationDate; CommandLine = "fake $id"; ParentProcessId = 0 } } }; return $null }',
    'function global:Stop-Process { param($Id, [switch]$Force, $ErrorAction) if (-not $global:StopStubborn -and $global:FakeProcesses.ContainsKey([int]$Id)) { $global:FakeProcesses[[int]$Id].Alive = $false } }',
    'function global:Start-Sleep { param($Seconds, $Milliseconds) $ms = if ($null -ne $Milliseconds) { [Math]::Min([int]$Milliseconds, 25) } elseif ($null -ne $Seconds) { [Math]::Min([int]($Seconds * 1000), 25) } else { 25 }; Microsoft.PowerShell.Utility\\Start-Sleep -Milliseconds $ms }',
    'function global:Start-Process { throw "unexpected Start-Process in control probe" }',
    `& ${q(join(stage, 'dsh-web-launcher.ps1'))} -${action} -StateDir ${q(state)} -DshHome ${q(home)} -DshUserProfile ${q(join(root, 'user'))} -NodePath ${q(nodePath)} -ChildArgs 'fake-child --no-open'`,
    'exit $LASTEXITCODE',
  ];
  writeFileSync(probe, '\uFEFF' + lines.join('\r\n') + '\r\n');
  const command = `"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${probe}"`;
  const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"chcp 65001 >nul & ${command}"`], {
    cwd: root, env: { ...process.env }, windowsVerbatimArguments: true, windowsHide: true, encoding: 'utf8', timeout: 60_000,
  });
  if (result.error) throw result.error;
  const logDir = join(state, 'logs');
  const logText = existsSync(logDir) ? readdirSync(logDir).filter(n => n.endsWith('.log')).sort().map(n => readFileSync(join(logDir, n), 'utf8')).join('\n') : '';
  return {
    status: result.status, stdout: result.stdout, stderr: result.stderr,
    stateExists: existsSync(join(runDir, 'dsh-web.json')),
    pauseExists: existsSync(join(runDir, 'pause.sentinel')),
    logText,
  };
}

test('control commands propagate an unconfirmed stop without claiming success', winOnly, t => {
  const stopStubborn = launcherScriptScenario(t, 'Stop', true);
  assert.equal(stopStubborn.status, 5, stopStubborn.stderr);
  assert.equal(stopStubborn.stateExists, true);
  assert.equal(stopStubborn.pauseExists, true);
  assert.doesNotMatch(stopStubborn.stdout, /Stopped DSH/);
  assert.match(stopStubborn.stderr, /Could not confirm/);
  assert.match(stopStubborn.logText, /stop unconfirmed/);
  assert.doesNotMatch(stopStubborn.logText, /stop requested; DSH stopped/);

  const stopOk = launcherScriptScenario(t, 'Stop', false);
  assert.equal(stopOk.status, 0, stopOk.stderr);
  assert.equal(stopOk.stateExists, false);
  assert.equal(stopOk.pauseExists, true);
  assert.match(stopOk.stdout, /Stopped DSH and paused/);

  const restartStubborn = launcherScriptScenario(t, 'Restart', true);
  assert.equal(restartStubborn.status, 5, restartStubborn.stderr);
  assert.equal(restartStubborn.stateExists, true);
  assert.doesNotMatch(restartStubborn.stdout, /Restart requested/);
  assert.match(restartStubborn.stderr, /Could not confirm/);

  const restartOk = launcherScriptScenario(t, 'Restart', false);
  assert.equal(restartOk.status, 0, restartOk.stderr);
  assert.equal(restartOk.stateExists, false);
  assert.match(restartOk.stdout, /Restart requested/);
});
