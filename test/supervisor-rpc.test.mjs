import assert from 'node:assert/strict';
import test from 'node:test';
import { SUPERVISOR_RPC_ENDPOINTS, SUPERVISOR_RPC_PREFIX, dispatchSupervisorRpc } from '../src/rpc.js';

function fakeDeps(overrides = {}) {
	const store = {
		state: { restartButton: false },
		snapshot() { return { ...this.state }; },
		async update(patch) { this.state = { restartButton: patch.restartButton === true }; return this.snapshot(); },
	};
	const startup = {
		async getStatus() {
			return { supported: true, available: true, installed: false, bindMode: null, taskState: 'Not installed', healthOk: false };
		},
		async setEnabled(enabled, opts) {
			return { supported: true, installed: enabled, bindMode: opts?.bindMode ?? null };
		},
		async querySupervisor() {
			return { supported: true, managed: false, inManagedTree: false, reason: 'launcher-missing' };
		},
		async requestRestart() {
			return { mode: 'unmanaged', supervisor: { managed: false } };
		},
	};
	return {
		store,
		startup,
		conflictCheck: () => null,
		getOwnership: async () => ({ ownership: 'clean', reason: null }),
		...overrides,
	};
}

test('rpc surface exposes exactly the six supervisor endpoints', () => {
	assert.deepEqual([...SUPERVISOR_RPC_ENDPOINTS].sort(), ['get', 'querySupervisor', 'restart', 'setStartup', 'status', 'update'].sort());
	assert.equal(SUPERVISOR_RPC_PREFIX, 'spig-supervisor.');
});

test('get/update round-trip the restartButton setting', async () => {
	const deps = fakeDeps();
	const got = await dispatchSupervisorRpc(deps, 'get', {});
	assert.equal(got.ok, true);
	assert.deepEqual(got.value.settings, { restartButton: false });
	const upd = await dispatchSupervisorRpc(deps, 'update', { restartButton: true });
	assert.equal(upd.ok, true);
	assert.deepEqual(upd.value.settings, { restartButton: true });
	const bad = await dispatchSupervisorRpc(deps, 'update', { restartButton: 'yes' });
	assert.equal(bad.ok, false);
	assert.equal(bad.error.code, 'supervisor/bad-request');
});

test('status merges ownership classification', async () => {
	const deps = fakeDeps({ getOwnership: async () => ({ ownership: 'owned', reason: null }) });
	const res = await dispatchSupervisorRpc(deps, 'status', {});
	assert.equal(res.ok, true);
	assert.equal(res.value.ownership, 'owned');
});

test('setStartup validates input and guards bindMode changes', async () => {
	const deps = fakeDeps();
	assert.equal((await dispatchSupervisorRpc(deps, 'setStartup', { enabled: 'yes' })).error.code, 'supervisor/bad-request');
	assert.equal((await dispatchSupervisorRpc(deps, 'setStartup', { enabled: true, bindMode: 'wide-open' })).error.code, 'supervisor/bad-request');
	assert.equal((await dispatchSupervisorRpc(deps, 'setStartup', { enabled: false, bindMode: 'loopback' })).error.code, 'supervisor/bad-request');

	const installed = fakeDeps({
		startup: {
			async getStatus() { return { installed: true, bindMode: 'loopback' }; },
			async setEnabled() { throw new Error('must not reinstall across modes'); },
		},
	});
	const blocked = await dispatchSupervisorRpc(installed, 'setStartup', { enabled: true, bindMode: 'lan-tailscale' });
	assert.equal(blocked.ok, false);
	assert.equal(blocked.error.code, 'supervisor/maintenance-required');

	const fresh = await dispatchSupervisorRpc(deps, 'setStartup', { enabled: true, bindMode: 'loopback' });
	assert.equal(fresh.ok, true);
	assert.equal(fresh.value.bindMode, 'loopback');
});

test('querySupervisor and restart delegate to the startup controller', async () => {
	const deps = fakeDeps();
	const q = await dispatchSupervisorRpc(deps, 'querySupervisor', {});
	assert.equal(q.ok, true);
	assert.equal(q.value.managed, false);
	const r = await dispatchSupervisorRpc(deps, 'restart', {});
	assert.equal(r.ok, true);
	assert.equal(r.value.mode, 'unmanaged');
	const unknown = await dispatchSupervisorRpc(deps, 'nope', {});
	assert.equal(unknown.ok, false);
	assert.equal(unknown.error.code, 'supervisor/not-found');
});

test('restart forwards only a validated trace id to the host', async () => {
	const ids = [];
	const deps = fakeDeps({ startup: { async requestRestart(id) { ids.push(id); return { mode: 'unmanaged' }; } } });
	const attemptId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
	assert.equal((await dispatchSupervisorRpc(deps, 'restart', { attemptId })).ok, true);
	assert.equal((await dispatchSupervisorRpc(deps, 'restart', { attemptId: 'invalid\ntrace' })).error?.code, 'supervisor/bad-request');
	assert.deepEqual(ids, [attemptId]);
});

test('conflict mode blocks mutations but keeps reads', async () => {
	const deps = fakeDeps({ conflictCheck: () => ({ code: 'supervisor/conflict', message: 'old toolkit present' }) });
	assert.equal((await dispatchSupervisorRpc(deps, 'update', { restartButton: true })).error.code, 'supervisor/conflict');
	assert.equal((await dispatchSupervisorRpc(deps, 'setStartup', { enabled: false })).error.code, 'supervisor/conflict');
	assert.equal((await dispatchSupervisorRpc(deps, 'restart', {})).error.code, 'supervisor/conflict');
	assert.equal((await dispatchSupervisorRpc(deps, 'get', {})).ok, true);
	assert.equal((await dispatchSupervisorRpc(deps, 'status', {})).ok, true);
	assert.equal((await dispatchSupervisorRpc(deps, 'querySupervisor', {})).ok, true);
});

test('every error response includes a record error.details matching DSH server-response schema', async () => {
	const assertValidFailure = (res, expectedCode) => {
		assert.equal(res.ok, false);
		assert.equal(res.error.code, expectedCode);
		assert.equal(typeof res.error.message, 'string');
		assert.equal(typeof res.error.details, 'object');
		assert.notEqual(res.error.details, null);
		assert.equal(Array.isArray(res.error.details), false);
	};
	const throwing = fakeDeps({
		startup: {
			async requestRestart() { throw new Error('no live supervisor'); },
		},
	});
	const restarted = await dispatchSupervisorRpc(throwing, 'restart', {});
	assertValidFailure(restarted, 'supervisor/error');
	assert.equal(restarted.error.message, 'no live supervisor');
	assertValidFailure(await dispatchSupervisorRpc(fakeDeps(), 'update', { restartButton: 'bad' }), 'supervisor/bad-request');
	assertValidFailure(await dispatchSupervisorRpc(fakeDeps(), 'nope', {}), 'supervisor/not-found');
	const conflicted = fakeDeps({ conflictCheck: () => ({ message: 'conflict' }) });
	assertValidFailure(await dispatchSupervisorRpc(conflicted, 'restart', {}), 'supervisor/conflict');
});
