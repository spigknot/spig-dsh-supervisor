import assert from 'node:assert/strict';
import test from 'node:test';
import {
  RESTART_MARKER_KEY,
  RESTART_MARKER_TTL_MS,
  RESTART_MIN_INTERVAL_MS,
  RESTART_STABLE_REQUIRED,
  bootScriptPaths,
  cacheBustedLocation,
  clearRestartMarker,
  decodeHtmlAttribute,
  hostRestartAllowed,
  isJavaScriptContentType,
  nextStability,
  readRestartMarker,
  shouldJoinRestart,
  writeRestartMarker,
} from '../src/client/restart-policy.js';

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}

test('restart marker: no marker means no join; write then join while fresh', () => {
  const storage = fakeStorage();
  assert.deepEqual(shouldJoinRestart(storage, 1000), { join: false, ageMs: null });
  assert.equal(writeRestartMarker(storage, 1000), true);
  assert.equal(readRestartMarker(storage, 1000), 1000);
  const joined = shouldJoinRestart(storage, 1000 + RESTART_MARKER_TTL_MS - 1);
  assert.equal(joined.join, true);
});

test('restart marker: expired marker means no join', () => {
  const storage = fakeStorage({ [RESTART_MARKER_KEY]: '1000' });
  const res = shouldJoinRestart(storage, 1000 + RESTART_MARKER_TTL_MS + 1);
  assert.equal(res.join, false);
});

test('restart marker: corrupt marker never joins; clear removes it', () => {
  const storage = fakeStorage({ [RESTART_MARKER_KEY]: 'not-a-number' });
  assert.deepEqual(shouldJoinRestart(storage, 5000), { join: false, ageMs: null });
  assert.equal(clearRestartMarker(storage), true);
  assert.equal(readRestartMarker(storage, 5000), null);
});

test('restart marker: throwing storage is treated as absent', () => {
  const broken = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
    removeItem: () => { throw new Error('denied'); },
  };
  assert.deepEqual(shouldJoinRestart(broken, 1000), { join: false, ageMs: null });
  assert.equal(writeRestartMarker(broken, 1000), false);
});

test('stability: requires consecutive ups, resets on any down', () => {
  let okCount = 0;
  for (let i = 0; i < RESTART_STABLE_REQUIRED - 1; i += 1) {
    const next = nextStability(okCount, true);
    assert.equal(next.stable, false);
    okCount = next.okCount;
  }
  assert.deepEqual(nextStability(okCount, true), { okCount: RESTART_STABLE_REQUIRED, stable: true });
  assert.deepEqual(nextStability(RESTART_STABLE_REQUIRED, false), { okCount: 0, stable: false });
});

test('boot scripts use the decoded plugin URL, not the raw entity', () => {
  const html = '<script src="plugins/??dsh-client-modules/client.js&amp;rev=abc"></script><script src="./assets/index-abc.js"></script>';
  assert.equal(decodeHtmlAttribute('a&amp;rev=1'), 'a&rev=1');
  assert.deepEqual(bootScriptPaths(html), [
    '/plugins/??dsh-client-modules/client.js&rev=abc',
    '/assets/index-abc.js',
  ]);
  assert.equal(isJavaScriptContentType('text/javascript; charset=utf-8'), true);
  assert.equal(isJavaScriptContentType('text/html'), false);
});

test('comeback navigation cannot reuse the cached outage document', () => {
  const next = cacheBustedLocation('/session', '?x=1', '#chat', 22000);
  assert.equal(next.startsWith('/session?'), true);
  assert.match(next, /[?&]_dsh_restart=22000(?:&|#|$)/);
  assert.match(next, /[?&]x=1(?:&|#|$)/);
  assert.ok(next.endsWith('#chat'));
  assert.notEqual(next, cacheBustedLocation('/session', '?x=1', '#chat', 22001));
});

test('host guard: unknown history allows; recent restart blocks; old allows', () => {
  assert.deepEqual(hostRestartAllowed(null, 900000), { allowed: true, ageMs: null });
  assert.deepEqual(hostRestartAllowed(Number.NaN, 900000), { allowed: true, ageMs: null });
  const blocked = hostRestartAllowed(900000, 900000 + RESTART_MIN_INTERVAL_MS - 1000);
  assert.equal(blocked.allowed, false);
  const allowed = hostRestartAllowed(900000, 900000 + RESTART_MIN_INTERVAL_MS);
  assert.equal(allowed.allowed, true);
});
