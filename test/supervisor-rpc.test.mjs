import assert from 'node:assert/strict';
import test from 'node:test';
import {
	SUPERVISOR_RPC_ENDPOINTS,
	SUPERVISOR_RPC_PREFIX,
	dispatchSupervisorRpc,
	registerSupervisorRpc,
} from '../src/rpc.js';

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
		versionChecker: {
			async check({ force = false } = {}) {
				return { status: 'listed', installed: '1.1.3', checkedAt: 1000, repo: 'spigknot/spig-dsh-supervisor', source: 'github', versions: [], force };
			},
		},
		versionInstaller: {
			async install({ version }) {
				return { ok: true, value: { status: 'installed', from: '1.1.3', to: version, application: 'applied', rebootRequired: true } };
			},
		},
		conflictCheck: () => null,
		getOwnership: async () => ({ ownership: 'clean', reason: null }),
		...overrides,
	};
}

test('rpc surface exposes exactly the eight supervisor endpoints', () => {
	assert.deepEqual([...SUPERVISOR_RPC_ENDPOINTS].sort(), ['checkVersions', 'get', 'installVersion', 'querySupervisor', 'restart', 'setStartup', 'status', 'update'].sort());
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
	assert.equal((await dispatchSupervisorRpc(deps, 'installVersion', { version: '1.1.4' })).error.code, 'supervisor/conflict');
	assert.equal((await dispatchSupervisorRpc(deps, 'get', {})).ok, true);
	assert.equal((await dispatchSupervisorRpc(deps, 'status', {})).ok, true);
	assert.equal((await dispatchSupervisorRpc(deps, 'querySupervisor', {})).ok, true);
	assert.equal((await dispatchSupervisorRpc(deps, 'checkVersions', {})).ok, true);
});

test('checkVersions and installVersion validate payloads and surface installer failures', async () => {
	const deps = fakeDeps();
	assert.equal((await dispatchSupervisorRpc(deps, 'checkVersions', 'bad')).error.code, 'supervisor/bad-request');
	const checked = await dispatchSupervisorRpc(deps, 'checkVersions', { force: true });
	assert.equal(checked.ok, true);
	assert.equal(checked.value.force, true);

	assert.equal((await dispatchSupervisorRpc(deps, 'installVersion', { version: '' })).error.code, 'supervisor/bad-request');
	const installed = await dispatchSupervisorRpc(deps, 'installVersion', { version: '1.1.4' });
	assert.equal(installed.ok, true);
	assert.equal(installed.value.to, '1.1.4');

	const failing = fakeDeps({
		versionInstaller: {
			async install() { return { ok: false, code: 'no-tarball-asset', message: 'missing tgz', restored: true, from: '1.1.3', to: '1.1.4' }; },
		},
	});
	const failed = await dispatchSupervisorRpc(failing, 'installVersion', { version: '1.1.4' });
	assert.equal(failed.ok, false);
	assert.equal(failed.error.code, 'supervisor/install-failed');
	assert.equal(failed.error.details.restored, true);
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

const ROUTE_PAYLOADS = {
	get: {},
	update: { restartButton: true },
	status: {},
	setStartup: { enabled: true },
	querySupervisor: {},
	restart: {},
	checkVersions: { force: false },
	installVersion: { version: '1.1.4' },
};

function routeRequest(endpoint, payload, { headers = {}, body, signal } = {}) {
	const method = `${SUPERVISOR_RPC_PREFIX}${endpoint}`;
	return new Request(`http://localhost/api/${method}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: body ?? JSON.stringify({ type: 'client-request', rpcId: 'rpc-test', method, payload }),
		...(signal ? { signal } : {}),
	});
}

function browserOwnerPeer({ kind = 'owner', hub, device = { id: 'device-1', kind: 'browser' }, signal = true, customCtx } = {}) {
	const controller = signal ? new AbortController() : undefined;
	const peer = {
		principal: { kind },
		...(controller ? { signal: controller.signal } : {}),
		ctx: customCtx,
	};
	const deviceHub = hub ?? { lookup(candidate) { return candidate === peer ? device : undefined; } };
	if (!customCtx) peer.ctx = { get(name) { return name === 'deviceHub' ? deviceHub : undefined; } };
	return { peer, controller, hub: deviceHub };
}

function routeFixture(connectionOverrides = {}) {
	const calls = [];
	const routes = new Map();
	const disposers = [];
	const store = {
		state: { restartButton: false },
		snapshot() { calls.push('store.snapshot'); return { ...this.state }; },
		async update(patch) {
			calls.push('store.update');
			this.state = { restartButton: patch.restartButton === true };
			return this.snapshot();
		},
	};
	const startup = {
		async getStatus() {
			calls.push('startup.getStatus');
			return { supported: true, available: true, installed: false, bindMode: null, taskState: 'Not installed', healthOk: false };
		},
		async setEnabled(enabled, opts) {
			calls.push('startup.setEnabled');
			return { supported: true, installed: enabled, bindMode: opts?.bindMode ?? null };
		},
		async querySupervisor() {
			calls.push('startup.querySupervisor');
			return { supported: true, managed: false, inManagedTree: false, reason: 'launcher-missing' };
		},
		async requestRestart(id) {
			calls.push('startup.requestRestart');
			return { mode: 'unmanaged' };
		},
	};
	const deps = {
		store,
		startup,
		versionChecker: {
			async check() {
				calls.push('versionChecker.check');
				return { status: 'listed', installed: '1.1.3', checkedAt: 1000, repo: 'spigknot/spig-dsh-supervisor', source: 'github', versions: [] };
			},
		},
		versionInstaller: {
			async install({ version }) {
				calls.push('versionInstaller.install');
				return { ok: true, value: { status: 'installed', from: '1.1.3', to: version, application: 'applied', rebootRequired: true } };
			},
		},
		conflictCheck: () => { calls.push('conflictCheck'); return null; },
		getOwnership: async () => { calls.push('getOwnership'); return { ownership: 'clean', reason: null }; },
	};
	const connection = {
		...connectionOverrides,
		...(typeof connectionOverrides.admit === 'function' ? {
			admit(request) {
				// DSH 0.3: Cordis throws here unless the route scope declares the service.
				if (!injected.includes('connection.authentication')) {
					throw new Error('cannot get property "connection.authentication" without inject');
				}
				return connectionOverrides.admit(request);
			},
		} : {}),
		fetch: {
			register(route) {
				assert.equal(routes.has(route.path), false, `duplicate route ${route.path}`);
				routes.set(route.path, route);
				return () => routes.delete(route.path);
			},
		},
	};
	const connCtx = {
		get(name) { return name === 'connection' ? connection : undefined; },
		effect(run) {
			const dispose = run();
			if (typeof dispose === 'function') disposers.push(dispose);
			return dispose;
		},
	};
	let injected = [];
	const ctx = {
		inject(names, apply) {
			assert.ok(names.includes('connection'));
			injected = names;
			apply(connCtx);
		},
	};
	registerSupervisorRpc(ctx, deps);
	return {
		calls,
		routes,
		deps,
		connection,
		fetch(endpoint, payload = ROUTE_PAYLOADS[endpoint], init) {
			const method = `${SUPERVISOR_RPC_PREFIX}${endpoint}`;
			const route = routes.get(`/api/${method}`);
			assert.ok(route, `registered ${method}`);
			return route.fetch(routeRequest(endpoint, payload, init));
		},
		dispose() { while (disposers.length) disposers.pop()(); },
	};
}

test('all eight rpc routes reject an unbound API owner before any supervisor effect', async () => {
	const login = browserOwnerPeer();
	const apiOwner = browserOwnerPeer({ hub: login.hub });
	const fixture = routeFixture({ admit: () => ({ peer: apiOwner.peer }) });
	for (const endpoint of SUPERVISOR_RPC_ENDPOINTS) {
		const response = await fixture.fetch(endpoint, ROUTE_PAYLOADS[endpoint]);
		assert.equal(response.status, 403, `${endpoint} must reject an API owner without DeviceHub binding`);
		assert.equal(await response.text(), 'forbidden');
	}
	assert.deepEqual(fixture.calls, []);
	fixture.dispose();
});

test('all eight rpc routes fail closed for missing, invalid, aborted or failing browser admission before effects', async () => {
	const abortedRequest = new AbortController();
	abortedRequest.abort();
	const guest = browserOwnerPeer({ kind: 'guest' });
	const abortedPeer = browserOwnerPeer();
	abortedPeer.controller.abort();
	const noSignal = browserOwnerPeer({ signal: false });
	const throwingHub = { lookup() { throw new Error('hub unavailable'); } };
	const throwingCtx = { get() { throw new Error('hub unavailable'); } };
	const scenarios = [
		['missing admit', {}],
		['non-function admit', { admit: true }],
		['admit throws', { admit() { throw new Error('auth unavailable'); } }],
		['admission rejection', { admit: () => ({ rejection: 401 }) }],
		['rejection with a bound peer', { admit: () => ({ rejection: 403, peer: browserOwnerPeer().peer }) }],
		['admission without a peer', { admit: () => ({}) }],
		['guest principal', { admit: () => ({ peer: guest.peer }) }],
		['owner without DeviceHub lookup', { admit: () => ({ peer: browserOwnerPeer({ hub: { lookup: () => undefined } }).peer }) }],
		['owner without DeviceHub service', { admit: () => ({ peer: browserOwnerPeer({ customCtx: { get: () => undefined } }).peer }) }],
		['owner with invalid device kind', { admit: () => ({ peer: browserOwnerPeer({ device: { id: 'device-1', kind: 'radio' } }).peer }) }],
		['owner with empty device id', { admit: () => ({ peer: browserOwnerPeer({ device: { id: '', kind: 'browser' } }).peer }) }],
		['owner without a live signal', { admit: () => ({ peer: noSignal.peer }) }],
		['aborted owner peer', { admit: () => ({ peer: abortedPeer.peer }) }],
		['device lookup failure', { admit: () => ({ peer: browserOwnerPeer({ hub: throwingHub }).peer }) }],
		['peer context failure', { admit: () => ({ peer: browserOwnerPeer({ customCtx: throwingCtx }).peer }) }],
		['aborted request', { admit: () => ({ peer: browserOwnerPeer().peer }) }, { signal: abortedRequest.signal }],
	];
	for (const [name, connection, init] of scenarios) {
		const fixture = routeFixture(connection);
		for (const endpoint of SUPERVISOR_RPC_ENDPOINTS) {
			const response = await fixture.fetch(endpoint, ROUTE_PAYLOADS[endpoint], init);
			assert.equal(response.status, 403, `${name}: ${endpoint} must be forbidden`);
			assert.equal(await response.text(), 'forbidden');
		}
		assert.deepEqual(fixture.calls, [], `${name} must not consult store, startup, ownership or conflict check`);
		fixture.dispose();
	}
});

test('authorization precedes content-type, JSON validation and conflict checks', async () => {
	const login = browserOwnerPeer();
	const apiOwner = browserOwnerPeer({ hub: login.hub });
	const fixture = routeFixture({ admit: () => ({ peer: apiOwner.peer }) });
	for (const endpoint of SUPERVISOR_RPC_ENDPOINTS) {
		const response = await fixture.fetch(endpoint, ROUTE_PAYLOADS[endpoint], {
			headers: { 'content-type': 'text/plain' },
			body: 'not json',
		});
		assert.equal(response.status, 403, `${endpoint} must authorize before parsing the request`);
	}
	assert.deepEqual(fixture.calls, []);
	fixture.dispose();
});

test('all eight rpc routes dispatch for a live owner Peer bound in DeviceHub', async () => {
	const expectedCall = {
		get: 'store.snapshot',
		update: 'store.update',
		status: 'startup.getStatus',
		setStartup: 'startup.setEnabled',
		querySupervisor: 'startup.querySupervisor',
		restart: 'startup.requestRestart',
		checkVersions: 'versionChecker.check',
		installVersion: 'versionInstaller.install',
	};
	for (const endpoint of SUPERVISOR_RPC_ENDPOINTS) {
		const login = browserOwnerPeer();
		const fixture = routeFixture({ admit: () => ({ peer: login.peer }) });
		const response = await fixture.fetch(endpoint, ROUTE_PAYLOADS[endpoint]);
		assert.equal(response.status, 200, endpoint);
		const body = await response.json();
		assert.equal(body.type, 'server-response');
		assert.equal(body.rpcId, 'rpc-test');
		assert.equal(body.result.ok, true, endpoint);
		assert.ok(fixture.calls.includes(expectedCall[endpoint]), `${endpoint}: ${fixture.calls.join(',')}`);
		fixture.dispose();
	}
});

test('trusted in-process browserPeer is accepted while an aborted one is rejected', async () => {
	const trusted = browserOwnerPeer({ customCtx: { get: () => undefined } });
	const accepted = routeFixture({ browserPeer: trusted.peer, admit: () => ({ peer: trusted.peer }) });
	const response = await accepted.fetch('get', {});
	assert.equal(response.status, 200);
	assert.ok(accepted.calls.includes('store.snapshot'));
	accepted.dispose();

	trusted.controller.abort();
	const rejected = routeFixture({ browserPeer: trusted.peer, admit: () => ({ peer: trusted.peer }) });
	const denied = await rejected.fetch('get', {});
	assert.equal(denied.status, 403);
	assert.deepEqual(rejected.calls, []);
	rejected.dispose();
});
