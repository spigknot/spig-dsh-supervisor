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
	const calls = { slots: [], registered: new Map(), plugins: [], effects: [] };
	const connection = { rpc: { call: rpcImpl } };
	const ctx = {
		plugin: (def) => {
			const fork = { def, disposed: false, dispose() { this.disposed = true; } };
			calls.plugins.push(fork);
			return fork;
		},
		slots: {
			inject: (slot, fn) => { calls.slots.push(slot); return fn(); },
			register: (def, component) => { const entry = { ...def, component }; calls.registered.set(def.id, entry); return entry; },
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

test('plugins.detail.section renders Versions only for spig-dsh-supervisor with Install, link warning, and Restart now notice', async () => {
	const rpcCalls = [];
	const stateValues = [
		{
			phase: 'done',
			data: {
				status: 'listed',
				installed: '1.1.2',
				checkedAt: 1000,
				repo: 'spigknot/spig-dsh-supervisor',
				source: 'github',
				installKind: 'link',
				pendingRestart: { from: '1.1.2', to: '1.1.3', application: 'applied' },
				versions: [{
					version: '1.1.4',
					tag: 'setup-v1.5.4',
					prerelease: false,
					publishedAt: 1000,
					url: 'https://github.com/spigknot/spig-dsh-supervisor/releases/tag/setup-v1.5.4',
					assetUrl: 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.4/spig-dsh-supervisor-1.1.4.tgz',
				}],
			},
		},
		true,
		{ version: '1.1.4', assetUrl: 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.4/spig-dsh-supervisor-1.1.4.tgz' },
		{ phase: 'idle', version: null, result: null, error: null },
		false,
		false,
		'',
		null,
		null,
	];
	let idx = 0;
	const statefulClient = factory((name) => {
		if (name !== 'react') throw new Error(`unexpected require: ${name}`);
		return {
			createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
			useState: (initial) => [idx < stateValues.length ? stateValues[idx++] : initial, () => {}],
			useEffect: () => {},
			useCallback: (fn) => fn,
			useRef: (initial) => ({ current: initial }),
		};
	}, { exports: {} }, {});
	const { ctx, calls } = fakeEnv(async (_api, method, payload) => {
		rpcCalls.push(method);
		if (method === 'spig-supervisor.get') return { ok: true, value: { settings: { restartButton: false } } };
		if (method === 'spig-supervisor.checkVersions') return { ok: true, value: { status: 'listed', installed: '1.1.2', checkedAt: 1000, versions: [] } };
		if (method === 'spig-supervisor.installVersion') return { ok: true, value: { status: 'installed', from: '1.1.2', to: payload.version, rebootRequired: true } };
		throw new Error(`unexpected: ${method}`);
	});
	const controller = statefulClient.mountSupervisor(ctx, ctx.get('connection'));
	assert.ok(calls.slots.includes('plugins.detail.section'));
	const slot = calls.registered.get('spig-dsh-supervisor-versions');
	assert.ok(slot);
	const injected = slot.inject();
	assert.equal(slot.component({ ...injected, subject: { kind: 'bundle', pkg: { name: 'other-plugin' } } }), null);
	const tree = slot.component({ ...injected, subject: { kind: 'bundle', pkg: { name: 'spig-dsh-supervisor', version: '1.1.2', source: 'link:D:/dev' } } });
	const found = { installLatest: false, installRow: false, confirmBox: false, rebootNotice: false, rebootBtn: false, linkWarn: false };
	function walk(node) {
		if (Array.isArray(node)) return node.forEach(walk);
		if (typeof node === 'string' && /versionsConfirmLinkWarning/i.test(node)) found.linkWarn = true;
		if (!node || typeof node !== 'object') return;
		if (node.props?.['data-spig-supervisor-install-latest'] === '1.1.4') found.installLatest = true;
		if (node.props?.['data-spig-supervisor-install-version'] === '1.1.4') found.installRow = true;
		if (node.props?.['data-spig-supervisor-install-confirm'] === '1.1.4') found.confirmBox = true;
		if (node.props?.['data-spig-supervisor-reboot-notice'] === '1.1.3') found.rebootNotice = true;
		if (node.props?.['data-spig-supervisor-reboot-btn'] === '1') found.rebootBtn = true;
		walk(node.children);
	}
	walk(tree);
	assert.deepEqual(found, { installLatest: true, installRow: true, confirmBox: true, rebootNotice: true, rebootBtn: true, linkWarn: true });
	const checked = await controller.checkVersions({ force: true });
	assert.equal(checked.status, 'listed');
	const installed = await controller.installVersion('1.1.3');
	assert.equal(installed.to, '1.1.3');
	assert.ok(rpcCalls.includes('spig-supervisor.checkVersions'));
	assert.ok(rpcCalls.includes('spig-supervisor.installVersion'));
});
