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
