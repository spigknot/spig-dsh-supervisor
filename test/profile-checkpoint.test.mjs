import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { registerProfileCheckpoint } from '../src/profile-checkpoint.js';

const RELOAD = 'app-boot/config-reload';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'dsh-checkpoint-'));
  const stateDir = join(home, 'plugins', 'spig-dsh-supervisor', 'autostart');
  const runtime = join(stateDir, 'runtime');
  const scripts = join(runtime, 'dsh-autostart');
  const dir = join(home, 'profiles', 'web');
  const patchPath = join(dir, 'cordis.patch.yml');
  const launcher = join(scripts, 'dsh-web-launcher.ps1');
  const manifest = join(runtime, 'manifest.json');
  const helper = join(scripts, 'profile-recovery.ps1');
  const runDir = join(stateDir, 'run');
  const record = join(runDir, 'dsh-web.json');
  const parentPid = 12345;
  const launcherContent = 'param([string]$CheckpointHash)';
  for (const path of [scripts, dir, runDir]) mkdirSync(path, { recursive: true });
  // Windows PowerShell 5.1 Set-Content -Encoding UTF8 adds a BOM.
  writeFileSync(record, '\uFEFF' + JSON.stringify({ pid: parentPid, kind: 'custom', startTimeUtc: '2026-11-29T12:00:00.0000000Z' }));
  writeFileSync(launcher, launcherContent);
  writeFileSync(manifest, JSON.stringify({ version: 2, launcherSha256: hash(launcherContent) }));
  writeFileSync(helper, '# checkpoint helper fixture');

  const profile = { name: 'web', home, dir, patchPath };
  const events = new EventEmitter();
  const cleanups = [];
  const ctx = {
    get: key => key === 'profileContext' ? profile : undefined,
    effect: factory => cleanups.push(factory()),
    on(name, listener) {
      events.on(name, listener);
      return () => events.off(name, listener);
    },
  };
  function dispose() {
    for (const cleanup of cleanups.splice(0)) cleanup();
  }
  t.after(() => {
    dispose();
    rmSync(home, { recursive: true, force: true });
  });

  const calls = [];
  const env = { DSH_AUTOSTART_STATE_DIR: stateDir, SystemRoot: join(home, 'Windows') };
  const options = {
    stateDir, env, parentPid, platform: 'win32', debounceMs: 5, retryMs: 5,
    spawnChild(command, args, options) {
      const child = new EventEmitter();
      calls.push({ command, args, options, child });
      return child;
    },
  };
  return { ctx, profile, env, options, calls, patchPath, launcher, manifest, helper, record, dispose,
    listenerCount: () => events.listenerCount(RELOAD), emit: () => events.emit(RELOAD) };
}

async function waitForCalls(calls, count) {
  for (let retry = 0; calls.length < count && retry < 50; retry++) await sleep(10);
  assert.equal(calls.length, count);
}

test('the last reload snapshot wins without reading later unobserved bytes at dispatch', async t => {
  const f = fixture(t);
  registerProfileCheckpoint(f.ctx, f.options);
  assert.deepEqual(f.calls, [], 'mount alone must not dispatch');
  writeFileSync(f.patchPath, '[]\n');
  f.emit(); // ConfigEditor reconciles once before it writes.
  const written = Buffer.from('\uFEFF# fixture\r\n[]\r\n');
  writeFileSync(f.patchPath, written);
  f.emit(); // Then it reconciles the new YAML.
  writeFileSync(f.patchPath, '# not reconciled\n[]\n');

  await waitForCalls(f.calls, 1);
  const { command, args, options, child } = f.calls[0];
  assert.equal(command, join(f.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
  assert.deepEqual(args, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', f.launcher,
    '-Status', '-CheckpointHash', hash(written), '-StateDir', f.options.stateDir, '-DshHome', f.profile.home,
  ]);
  assert.deepEqual(options, { windowsHide: true, stdio: 'ignore' });
  child.emit('exit', 0);
});

test('only writer-busy retries, at most twice, with the same digest', async t => {
  const f = fixture(t);
  registerProfileCheckpoint(f.ctx, f.options);
  writeFileSync(f.patchPath, '[]\n');
  f.emit();
  await waitForCalls(f.calls, 1);
  for (let i = 0; i < 2; i++) {
    f.calls[i].child.emit('exit', 75);
    await waitForCalls(f.calls, i + 2);
    assert.deepEqual(f.calls[i + 1].args, f.calls[0].args);
  }
  f.calls[2].child.emit('exit', 75);
  await sleep(30);
  assert.equal(f.calls.length, 3);

  f.emit();
  await waitForCalls(f.calls, 4);
  f.calls[3].child.emit('exit', 1);
  await sleep(30);
  assert.equal(f.calls.length, 4);
});

test('Windows Host apply owns the event subscription without needing profileContext at mount', { skip: process.platform !== 'win32' }, async t => {
  const f = fixture(t);
  const { apply } = await import('../lib/index.js');
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = f.profile.home;
  try {
    // No staged files at this path: mount cannot sync anything.
    apply({ ...f.ctx, get: () => undefined, inject() {} }, { statePath: join(f.profile.home, 'unstaged') });
    assert.equal(f.listenerCount(), 1);
    f.dispose();
    assert.equal(f.listenerCount(), 0);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
});

test('dispatch refuses a wrapper process record replaced after the reload', async t => {
  const f = fixture(t);
  registerProfileCheckpoint(f.ctx, f.options);
  writeFileSync(f.patchPath, '[]\n');
  f.emit();
  writeFileSync(f.record, JSON.stringify({ pid: f.options.parentPid, kind: 'custom', startTimeUtc: '2026-11-29T12:01:00.000Z' }));
  await sleep(30);
  assert.equal(f.calls.length, 0);
});

test('a junction cannot redirect the sampled profile directory', async t => {
  const f = fixture(t);
  const other = join(f.profile.home, 'moved-profile');
  renameSync(f.profile.dir, other);
  symlinkSync(other, f.profile.dir, 'junction');
  registerProfileCheckpoint(f.ctx, f.options);
  writeFileSync(f.patchPath, '[]\n');
  f.emit();
  await sleep(30);
  assert.equal(f.calls.length, 0);
});

test('a junction cannot redirect the staged launcher outside its canonical path', async t => {
  const f = fixture(t);
  const runtime = dirname(f.manifest);
  const other = join(f.profile.home, 'moved-runtime');
  renameSync(runtime, other);
  symlinkSync(other, runtime, 'junction');
  registerProfileCheckpoint(f.ctx, f.options);
  writeFileSync(f.patchPath, '[]\n');
  f.emit();
  await sleep(30);
  assert.equal(f.calls.length, 0);
});
