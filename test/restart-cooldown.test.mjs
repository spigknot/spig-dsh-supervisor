import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { RESTART_MIN_INTERVAL_MS } from '../src/client/restart-policy.js';
import { createStartupController } from '../src/startup.js';

function managedSupervisor() {
  return {
    supported: true,
    managed: true,
    paused: false,
    supervisorRunning: true,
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

test('requestRestart: first suicide stamps last-restart; immediate second is refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'spig-restart-cool-'));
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
  const dir = mkdtempSync(join(tmpdir(), 'spig-restart-cool-'));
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
