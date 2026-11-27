import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

function stubRequire(name) {
	if (name !== 'react') throw new Error(`unexpected require: ${name}`);
	return {
		createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
		useState: (initial) => [initial, () => {}],
		useEffect: () => {},
		useCallback: (fn) => fn,
		useRef: (initial) => ({ current: initial }),
	};
}

const src = readFileSync(join(ROOT, 'src', 'client', 'supervisor-client.js'), 'utf8');
const factory = new Function('require', 'module', 'exports', `${src}; return createSupervisorClient(require);`);
const client = factory(stubRequire, { exports: {} }, {});

function fakeEnv(rpcImpl) {
	const calls = { slots: [], plugins: [], effects: [] };
	const connection = { rpc: { call: rpcImpl } };
	const ctx = {
		plugin: (def) => {
			const fork = { def, disposed: false, dispose() { this.disposed = true; } };
			calls.plugins.push(fork);
			return fork;
		},
		slots: {
			inject: (slot, fn) => { calls.slots.push(slot); return fn(); },
			register: (def, component) => ({ ...def, component }),
		},
		locale: { register: () => {}, bind: () => (key) => key },
		get: (key) => (key === 'connection' ? connection : undefined),
		effect: (fn) => { calls.effects.push(fn); return () => {}; },
	};
	return { ctx, calls, connection };
}

test('client module exposes name, inject, apply, and mount entry points', () => {
	assert.equal(client.name, 'spig-dsh-supervisor');
	assert.deepEqual([...client.inject].sort(), ['connection', 'locale', 'slots'].sort());
	assert.equal(typeof client.apply, 'function');
	assert.equal(typeof client.mountSupervisor, 'function');
	assert.equal(client.SUPERVISOR_SETTINGS_NS, 'settings.spigSupervisor');
});

test('mount registers the supervisor settings section and loads settings', async () => {
	const rpcCalls = [];
	const { ctx, calls } = fakeEnv(async (api, method, payload) => {
		rpcCalls.push(method);
		if (method === 'spig-supervisor.get') return { ok: true, value: { settings: { restartButton: false } } };
		throw new Error(`unexpected: ${method} ${JSON.stringify(payload)}`);
	});
	const controller = client.mountSupervisor(ctx, ctx.get('connection'));
	await controller.refresh();
	assert.ok(calls.slots.includes('settings.section'));
	assert.deepEqual(controller.getSettings(), { restartButton: false });
	assert.ok(rpcCalls.includes('spig-supervisor.get'));
});

test('enabling the footer toggle mounts the restart fork; disabling disposes it', async () => {
	const { ctx, calls } = fakeEnv(async (api, method, payload) => {
		if (method === 'spig-supervisor.get') return { ok: true, value: { settings: { restartButton: false } } };
		if (method === 'spig-supervisor.update') return { ok: true, value: { settings: { restartButton: payload.restartButton === true } } };
		throw new Error(`unexpected: ${method}`);
	});
	const controller = client.mountSupervisor(ctx, ctx.get('connection'));
	await controller.refresh();
	const before = calls.plugins.length;
	await controller.update(true);
	const fork = calls.plugins[calls.plugins.length - 1];
	assert.equal(calls.plugins.length, before + 1);
	assert.equal(fork.def.name, 'spig-dsh-supervisor:client:restart-button');
	assert.equal(fork.def.inject.includes('slots'), true);
	assert.equal(fork.disposed, false);
	await controller.update(false);
	assert.equal(fork.disposed, true);
	controller.disposeAll();
});

test('client never touches foreign DOM: no observers, polling, or queries', () => {
	const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
	assert.doesNotMatch(code, /MutationObserver\s*\(/);
	assert.doesNotMatch(code, /setInterval\s*\(/);
	assert.doesNotMatch(code, /querySelector/);
	assert.doesNotMatch(code, /spig-hide-menu/);
	assert.match(src, /data-spig-supervisor-/);
	assert.match(src, /sidebar\.footer\.action/);
	assert.match(src, /spig-supervisor-restart/);
});
