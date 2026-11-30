import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    '@{ unprobed = $unprobed; healthy = $healthy; failed = $failed } | ConvertTo-Json -Compress',
  ].join('\r\n'));
  const res = f.cmd(`"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${probe}"`);
  assert.equal(res.status, 0, res.stderr);
  const labels = JSON.parse(res.stdout.trim());
  assert.match(labels.unprobed, /Web readiness: not checked/);
  assert.match(labels.unprobed, /Profile patch: zero-filled; checkpoint available/);
  assert.doesNotMatch(labels.unprobed, /do not print me/);
  assert.match(labels.healthy, /Web readiness: ready/);
  assert.match(labels.failed, /Web readiness: unavailable/);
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
