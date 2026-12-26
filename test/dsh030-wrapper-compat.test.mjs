import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const wrapperPath = join(ROOT, 'autostart', 'dsh-navegador.mjs');
const pickerPatchPath = join(ROOT, 'autostart', 'dsh-picker-browse.patch.yml');
const raw030 = process.env.DSH030_RAW;

test('a fresh health probe renews the current login without trusting cached readiness or another target', async t => {
  const { default: http } = await import('node:http');
  const { EventEmitter } = await import('node:events');
  const { LocalWeb } = await import('../autostart/local-web-proxy.mjs');
  const proxy = new LocalWeb();
  const sent = [];
  let online = true;
  t.mock.method(http, 'get', (url, options, onResponse) => {
    sent.push(options.headers?.cookie);
    const req = new EventEmitter();
    queueMicrotask(() => onResponse({ resume() {}, statusCode: online ? 303 : 503,
      headers: { 'set-cookie': [`dsh-auth-test=fixture-${sent.length}; HttpOnly`] } }));
    return req;
  });
  proxy.target = 'http://127.0.0.1:11111/';
  await proxy.credentials();
  await proxy.credentials();
  assert.equal(sent.length, 1);
  await Promise.all([proxy.credentials(true), proxy.credentials(true)]);
  assert.deepEqual(sent, [undefined, 'dsh-auth-test=fixture-1']);
  online = false;
  await assert.rejects(proxy.credentials(true));
  online = true;
  await proxy.credentials(true);
  assert.deepEqual(sent.slice(-2), ['dsh-auth-test=fixture-2', 'dsh-auth-test=fixture-2']);
  proxy.close();
  proxy.target = 'http://127.0.0.1:22222/';
  await proxy.credentials(true);
  assert.equal(sent.at(-1), undefined);
});

test('picker overlay is an empty patch list for DSH 0.3', () => {
	assert.equal(readFileSync(pickerPatchPath, 'utf8').trim(), '[]');
});

test('wrapper boots DSH 0.3 on loopback without --patch or --trusted-host', () => {
	const source = readFileSync(wrapperPath, 'utf8');
	assert.doesNotMatch(source, /--patch/);
	assert.doesNotMatch(source, /--trusted-host/);
	const args = source.match(/spawn\(join\(install, 'DeepSeek Harness\.exe'\), \[([\s\S]*?)\], \{/);
	assert.ok(args, 'spawn argument list found');
	const literals = [...args[1].matchAll(/'([^']+)'/g)].map((match) => match[1]);
	assert.deepEqual(literals, [
		'--expose-internals', 'web',
		'--host', '127.0.0.1', '--port', '0', '--no-open',
	]);
});

test('DSH 0.3 adaptive picker resolves native on Windows loopback and has always-on surface rows', { skip: !raw030 }, async () => {
	const modulePath = join(raw030, 'dsh-host-directory-picker-auto', 'lib', 'index.js');
	assert.equal(existsSync(modulePath), true, modulePath);
	const { resolveDirectoryPickerBackend } = await import(pathToFileURL(modulePath).href);
	const facts = {
		bindHost: '127.0.0.1',
		allowsRemoteAuthorities: false,
		platform: 'win32',
		ssh: false,
		env: {},
		linuxChooser: false,
	};
	assert.equal(resolveDirectoryPickerBackend(facts), 'native');
	const webPatch = readFileSync(join(raw030, 'dsh-web-app', 'cordis.patch.yml'), 'utf8');
	assert.match(webPatch, /name: '@deepseek-ai\/dsh-host-directory-picker-auto'/);
	assert.match(webPatch, /name: '@deepseek-ai\/dsh-client-ui-directory-picker-browse'/);
});

test('DSH 0.3 web CLI keeps URL/token startup line and per-authority login cookies', { skip: !raw030 }, () => {
	const startup = readFileSync(join(raw030, 'dsh-web-app', 'lib', 'startup.js'), 'utf8');
	const web = readFileSync(join(raw030, 'dsh-web-app', 'lib', 'index.js'), 'utf8');
	const auth = readFileSync(join(raw030, 'dsh-host-authentication-token', 'lib', 'index.js'), 'utf8');
	assert.match(startup, /--host <host>/);
	assert.match(startup, /--port <port>/);
	assert.match(startup, /--no-open/);
	assert.doesNotMatch(startup, /x-dsh-local/);
	assert.match(web, /console\.log\(`\$\{entry\.label\}: \$\{entry\.url\}`\)/);
	assert.match(auth, /const TOKEN_QUERY = "token"/);
	assert.match(auth, /const COOKIE_PREFIX = "dsh-auth-"/);
	assert.match(auth, /function cookieName\(authority\)/);
	assert.match(auth, /res\.writeHead\(303,/);
	assert.match(auth, /label: "dsh web"/);
});

test('real DSH 0.3 admission lets a browser login reach supervisor routes and keeps every other peer out', { skip: !raw030, timeout: 10_000 }, async (t) => {
	const { createRequire } = await import('node:module');
	const { registerSupervisorRpc, SUPERVISOR_RPC_ENDPOINTS } = await import('../src/rpc.js');
	const requireDsh = createRequire(join(raw030, 'dsh-client-connection', 'package.json'));
	const { Context } = requireDsh('@deepseek-ai/cordis');
	const ctx = new Context();
	t.after(() => ctx.fiber.dispose());
	await ctx.plugin(requireDsh('@deepseek-ai/dsh-client-connection'), {}).await();
	await ctx.plugin(requireDsh('@deepseek-ai/dsh-device-hub').default, {}).await();
	const browser = ctx.connection.createPeer({ principal: { kind: 'owner' } });
	const api = ctx.connection.createPeer({ principal: { kind: 'owner' } });
	ctx.deviceHub.bindLogin(browser, { id: 'fixture-phone', kind: 'phone', secure: false });
	let admitted = browser;
	ctx.connection.authentication.register({ authenticate: () => admitted });
	// Fakes only: this must never reach the Scheduler or restart a live host.
	const effects = [];
	const deps = {
		store: { snapshot: () => { effects.push('get'); return { restartButton: true }; }, update: async () => { effects.push('update'); return { restartButton: true }; } },
		startup: {
			getStatus: async () => { effects.push('status'); return { installed: true }; },
			setEnabled: async () => { effects.push('setStartup'); return {}; },
			querySupervisor: async () => { effects.push('query'); return {}; },
			requestRestart: async () => { effects.push('restart'); return { mode: 'unmanaged' }; },
		},
	};
	await ctx.plugin({ name: 'supervisor-routes', inject: ['connection'], apply: (scope) => registerSupervisorRpc(scope, deps) }).await();
	const transport = ctx.connection.createSharedFetchHandler('/api');
	const call = (endpoint, origin = 'http://localhost:3080') => {
		const method = `spig-supervisor.${endpoint}`;
		return transport.fetch(new Request(`http://dsh.internal/api/${method}`, {
			method: 'POST', headers: { host: 'localhost:3080', origin, 'content-type': 'application/json' },
			body: JSON.stringify({ type: 'client-request', rpcId: 'offline', method, payload: {} }),
		}), admitted ?? browser);
	};
	const settings = await call('get');
	assert.equal(settings.status, 200, 'the footer restart button is mounted from this reply');
	assert.deepEqual((await settings.json()).result.value, { settings: { restartButton: true } });
	assert.equal((await call('status')).status, 200);
	effects.length = 0;
	assert.equal((await call('restart', 'https://other.invalid')).status, 403);
	await browser.dispose();
	for (const peer of [browser, api, undefined]) {
		admitted = peer;
		for (const endpoint of SUPERVISOR_RPC_ENDPOINTS) assert.equal((await call(endpoint)).status, 403, endpoint);
	}
	assert.deepEqual(effects, [], 'refusals happen before any supervisor effect');
});
