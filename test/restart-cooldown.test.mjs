import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RESTART_MIN_INTERVAL_MS } from '../src/client/restart-policy.js';
import { createStartupController } from '../src/startup.js';

function scratchDir() {
  return mkdtempSync(join(tmpdir(), 'restart-'));
}

function managedSupervisor() {
  return {
    supported: true,
    managed: true,
    paused: false,
    supervisorRunning: true,
    ancestry: 'inside',
    inManagedTree: true,
    dshPid: 4242,
    dir: 'fake-dir',
    reason: null,
  };
}

function makeController(stateDir) {
  let exits = 0;
  const controller = createStartupController({
    stateDir,
    _querySupervisor: async () => managedSupervisor(),
    _exit: () => { exits += 1; },
  });
  return { controller, exits: () => exits };
}

/** Fake ChildProcess: an EventEmitter with pid/unref/kill doubles. */
function fakeChild({ pid = 7777, emit = 'spawn' } = {}) {
  const child = new EventEmitter();
  child.pid = pid;
  child.unrefCalls = 0;
  child.killCalls = 0;
  child.unref = () => { child.unrefCalls += 1; };
  child.kill = () => { child.killCalls += 1; return true; };
  if (emit) {
    queueMicrotask(() => child.emit(emit, emit === 'error' ? new Error('fake spawn failure') : undefined));
  }
  return child;
}

/**
 * Controller whose supervisor/spawn/exit are all doubles. `dir` is never
 * created on purpose: the spawn double ignores cwd, and this keeps any
 * accidental real spawn (pre-fix code) from launching a process.
 */
function makeDoubleController(stateDir, { supervisor = {}, spawnImpl, ...rest } = {}) {
  let exits = 0;
  const spawned = [];
  const controller = createStartupController({
    stateDir,
    _querySupervisor: async () => ({
      supported: true,
      managed: true,
      paused: false,
      supervisorRunning: true,
      ancestry: 'outside',
      inManagedTree: false,
      dshPid: 4242,
      dir: join(stateDir, 'supervisor-home'),
      scriptPath: join(stateDir, 'supervisor-home', 'fake-launcher.ps1'),
      passStateDir: true,
      reason: null,
      ...supervisor,
    }),
    _spawn: (...args) => {
      spawned.push(args);
      return spawnImpl ? spawnImpl(...args) : fakeChild();
    },
    _exit: () => { exits += 1; },
    ...rest,
  });
  return { controller, spawned, exits: () => exits };
}

test('SUP-03: unknown ancestry is refused without spawn, exit, or stamp', async () => {
  const dir = scratchDir();
  try {
    const { controller, spawned, exits } = makeDoubleController(dir, {
      supervisor: { ancestry: 'unknown', inManagedTree: false },
    });
    await assert.rejects(() => controller.requestRestart(), /ancestry/i);
    assert.equal(spawned.length, 0);
    assert.equal(exits(), 0);
    assert.equal(existsSync(join(dir, 'run', 'last-restart.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-03: inconsistent or incomplete ancestry is refused', async () => {
  const cases = [
    { ancestry: 'inside', inManagedTree: false },
    { ancestry: 'outside', inManagedTree: true },
    { ancestry: 'outside', inManagedTree: undefined },
    { ancestry: 'inside', inManagedTree: true, dshPid: 'not-a-pid' },
    { ancestry: 'outside', inManagedTree: false, dshPid: null },
  ];
  for (const supervisor of cases) {
    const dir = scratchDir();
    try {
      const { controller, spawned, exits } = makeDoubleController(dir, { supervisor });
      await assert.rejects(() => controller.requestRestart(), /ancestry/i);
      assert.equal(spawned.length, 0);
      assert.equal(exits(), 0);
      assert.equal(existsSync(join(dir, 'run', 'last-restart.json')), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('SUP-03: proven outside ancestry uses the remote restart path', async () => {
  const dir = scratchDir();
  try {
    // Create the child inside spawnImpl (like a real spawn): the queued
    // 'spawn' emission then lands after spawnFn returns, when requestRestart
    // has synchronously attached its listener — no missed event, no deadlock.
    let child;
    const { controller, spawned, exits } = makeDoubleController(dir, {
      spawnImpl: () => { child = fakeChild({ pid: 7777 }); return child; },
    });
    const res = await controller.requestRestart();
    assert.equal(res.mode, 'supervisor');
    assert.equal(res.method, 'remote-restart');
    assert.equal(res.spawnPid, 7777);
    assert.equal(spawned.length, 1);
    assert.equal(child.unrefCalls, 1);
    assert.equal(exits(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-05: spawn error event rejects instead of reporting success', async () => {
  const dir = scratchDir();
  try {
    const { controller, spawned, exits } = makeDoubleController(dir, {
      spawnImpl: () => fakeChild({ emit: 'error' }),
    });
    await assert.rejects(() => controller.requestRestart(), /could not start the restart process/);
    assert.equal(spawned.length, 1);
    assert.equal(exits(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-05: synchronous spawn throw rejects', async () => {
  const dir = scratchDir();
  try {
    const { controller, spawned, exits } = makeDoubleController(dir, {
      spawnImpl: () => { throw new Error('sync spawn boom'); },
    });
    await assert.rejects(() => controller.requestRestart(), /could not start the restart process.*sync spawn boom/);
    assert.equal(spawned.length, 1);
    assert.equal(exits(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-05: spawn that never confirms times out instead of hanging', async () => {
  const dir = scratchDir();
  try {
    const { controller, spawned, exits } = makeDoubleController(dir, {
      spawnImpl: () => fakeChild({ emit: null }),
      _spawnTimeoutMs: 40,
    });
    const started = Date.now();
    await assert.rejects(() => controller.requestRestart(), /could not start the restart process.*timed out/);
    assert.ok(Date.now() - started < 2000, 'spawn wait must be bounded');
    assert.equal(spawned.length, 1);
    assert.equal(exits(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-05: delayed spawn confirmation resolves only after the spawn event', async () => {
  const dir = scratchDir();
  try {
    const child = fakeChild({ pid: 8888, emit: null });
    setTimeout(() => child.emit('spawn'), 40);
    const { controller, spawned } = makeDoubleController(dir, {
      spawnImpl: () => child,
      _spawnTimeoutMs: 2000,
    });
    const started = Date.now();
    const res = await controller.requestRestart();
    const elapsed = Date.now() - started;
    assert.equal(res.method, 'remote-restart');
    assert.equal(res.spawnPid, 8888);
    assert.ok(elapsed >= 30, `must wait for the spawn event, resolved after ${elapsed}ms`);
    assert.equal(spawned.length, 1);
    assert.equal(child.unrefCalls, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-06: concurrent restarts from two controllers reserve exactly once', async () => {
  const dir = scratchDir();
  try {
    let spawnCalls = 0;
    const spawnImpl = () => { spawnCalls += 1; return fakeChild(); };
    const a = makeDoubleController(dir, { spawnImpl });
    const b = makeDoubleController(dir, { spawnImpl });
    const results = await Promise.allSettled([a.controller.requestRestart(), b.controller.requestRestart()]);
    const fulfilled = results.filter(r => r.status === 'fulfilled');
    const rejected = results.filter(r => r.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(fulfilled[0].value.method, 'remote-restart');
    assert.equal(rejected.length, 1);
    assert.match(rejected[0].reason.message, /already requested/);
    assert.equal(spawnCalls, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-06: separate Node hosts sharing state accept only one restart', async t => {
  const dir = scratchDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const startup = new URL('../src/startup.js', import.meta.url).href;
  const source = `
    import { createStartupController } from ${JSON.stringify(startup)};
    const ctl = createStartupController({
      stateDir: process.argv[1], _exit: () => {},
      _querySupervisor: async () => (${JSON.stringify(managedSupervisor())}),
      _spawn: () => { throw new Error('unexpected remote restart'); },
    });
    try { await ctl.requestRestart(); }
    catch (err) { if (!/already requested/.test(err.message)) throw err; process.exitCode = 2; }
  `;
  const results = await Promise.all(Array.from({ length: 4 }, async () => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', source, dir], {
      env: { ...process.env, DSH_HOME: dir }, stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true,
    });
    return (await once(child, 'close'))[0];
  }));
  assert.deepEqual(results.sort(), [0, 2, 2, 2]);
});

test('SUP-06: unwritable reservation stamp refuses safely without spawn or exit', async () => {
  const dir = scratchDir();
  try {
    mkdirSync(join(dir, 'run'), { recursive: true });
    mkdirSync(join(dir, 'run', 'last-restart.json')); // a directory where the stamp file belongs
    const { controller, spawned, exits } = makeDoubleController(dir, {});
    await assert.rejects(() => controller.requestRestart(), /could not reserve restart/);
    assert.equal(spawned.length, 0);
    assert.equal(exits(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-06: a damaged stamp is not evidence that the cooldown expired', async t => {
  const dir = scratchDir();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'run'));
  writeFileSync(join(dir, 'run', 'last-restart.json'), '{"at":');
  const { controller, spawned } = makeDoubleController(dir, {});
  await assert.rejects(controller.requestRestart(), /could not reserve restart.*invalid/i);
  assert.equal(spawned.length, 0);
});

test('SUP-06: failed spawn releases the reservation so a retry can proceed', async () => {
  const dir = scratchDir();
  try {
    let failSpawn = true;
    const { controller, spawned } = makeDoubleController(dir, {
      spawnImpl: () => failSpawn ? fakeChild({ emit: 'error' }) : fakeChild({ pid: 9999 }),
    });
    await assert.rejects(() => controller.requestRestart(), /could not start the restart process/);
    failSpawn = false;
    const retry = await controller.requestRestart();
    assert.equal(retry.method, 'remote-restart');
    assert.equal(retry.spawnPid, 9999);
    assert.equal(spawned.length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-06: lock wait is bounded and stale owner entries are taken over', async () => {
  const dir = scratchDir();
  try {
    const runDir = join(dir, 'run');
    const lockDir = join(runDir, 'last-restart.lock');
    mkdirSync(lockDir, { recursive: true });
    const heldEntry = join(lockDir, 'owner-11111111-1111-4111-8111-111111111111');
    writeFileSync(heldEntry, JSON.stringify({ pid: 424242, token: 'held' }) + '\n', 'utf8');
    const { controller, spawned } = makeDoubleController(dir, {
      _restartReserveTimeoutMs: 150,
    });
    const started = Date.now();
    await assert.rejects(() => controller.requestRestart(), /could not reserve restart.*timed out.*lock|timed out.*lock/i);
    assert.ok(Date.now() - started < 3000, 'lock wait must be bounded');
    assert.equal(spawned.length, 0);
    assert.equal(existsSync(heldEntry), true, 'a fresh owner entry must never be removed');
    const stale = new Date(Date.now() - 60000);
    utimesSync(heldEntry, stale, stale);
    const res = await controller.requestRestart();
    assert.equal(res.method, 'remote-restart');
    assert.equal(spawned.length, 1);
    assert.equal(existsSync(heldEntry), false, 'ownership passed to the exact stale entry only');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-06: unexpected lock content is never deleted', async () => {
  const dir = scratchDir();
  try {
    const lockDir = join(dir, 'run', 'last-restart.lock');
    mkdirSync(lockDir, { recursive: true });
    const unexpected = join(lockDir, 'unexpected.txt');
    writeFileSync(unexpected, 'not ours\n', 'utf8');
    const { controller, spawned } = makeDoubleController(dir, {
      _restartReserveTimeoutMs: 150,
    });
    await assert.rejects(() => controller.requestRestart(), /could not reserve restart/);
    assert.equal(spawned.length, 0);
    assert.equal(existsSync(unexpected), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SUP-05: spawn event without a valid pid rejects', async () => {
  const dir = scratchDir();
  try {
    const { controller, spawned, exits } = makeDoubleController(dir, {
      spawnImpl: () => fakeChild({ pid: null }),
    });
    await assert.rejects(() => controller.requestRestart(), /could not start the restart process.*pid/i);
    assert.equal(spawned.length, 1);
    assert.equal(exits(), 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('requestRestart: first suicide stamps last-restart; immediate second is refused', async () => {
  const dir = scratchDir();
  try {
    const { controller } = makeController(dir);
    const first = await controller.requestRestart();
    assert.equal(first.mode, 'supervisor');
    assert.equal(first.method, 'suicide');
    await assert.rejects(() => controller.requestRestart(), /already requested/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('requestRestart: cooldown expires after the minimum interval', async () => {
  const dir = scratchDir();
  try {
    const { controller } = makeController(dir);
    const first = await controller.requestRestart();
    assert.equal(first.method, 'suicide');
    // Age the stamp past the interval without waiting in real time.
    const stampPath = join(dir, 'run', 'last-restart.json');
    const oldAt = new Date(Date.now() - RESTART_MIN_INTERVAL_MS - 1000).toISOString();
    writeFileSync(stampPath, JSON.stringify({ at: oldAt }) + '\n', 'utf8');
    const second = await controller.requestRestart();
    assert.equal(second.method, 'suicide');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
