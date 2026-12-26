import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const wrapperPath = fileURLToPath(new URL('../autostart/dsh-navegador.mjs', import.meta.url));

async function loadRefresher() {
	const source = readFileSync(wrapperPath, 'utf8');
	assert.doesNotMatch(source, /execFileSync/, 'wrapper must not block the proxy with synchronous tailscale discovery');
	assert.match(source, /import \{[^}]*\bexecFile\b[^}]*\} from 'node:child_process'/u, 'wrapper must import asynchronous execFile');
	assert.match(source, /process\.env\.DSH_TAILSCALE_PATH \|\| 'tailscale'/u);
	assert.match(source, /export function createTailnetRefresher/u);
	const module = await import('../autostart/dsh-navegador.mjs');
	return module.createTailnetRefresher;
}

function tailscaleStatus({ peers = [], ips = ['100.64.0.2'], dns = 'taguai.tail.ts.net.', backend = 'Running' } = {}) {
	return JSON.stringify({
		BackendState: backend,
		Self: { TailscaleIPs: ips, DNSName: dns },
		Peer: Object.fromEntries(peers.map((peer, index) => [`node-${index}`, { TailscaleIPs: [peer] }])),
	});
}

function harness(t, createTailnetRefresher, overrides = {}) {
	const stateDir = mkdtempSync(join(tmpdir(), 'spig-tailnet-'));
	t.after(() => rmSync(stateDir, { recursive: true, force: true }));
	const records = { peers: [], hosts: [] };
	const proxy = {
		setTailnetPeers(value) { records.peers.push([...value]); },
		setHostNames(value) { records.hosts.push([...value]); },
	};
	const execCalls = [];
	const persisted = [];
	const traces = [];
	const refresher = createTailnetRefresher({
		proxy,
		stateDir,
		localHostNames: ['127.0.0.1', 'localhost'],
		execFileImpl: (file, args, options, callback) => { execCalls.push({ file, args, options, callback }); },
		persistImpl: (dir, peers, hostNames) => { persisted.push({ dir, peers: [...peers], hostNames: [...hostNames] }); },
		trace: message => { traces.push(message); },
		...overrides,
	});
	return { refresher, proxy, records, execCalls, persisted, traces, stateDir };
}

test('tailnet refresh uses async execFile with bounded discovery options and DSH_TAILSCALE_PATH', async t => {
	const createTailnetRefresher = await loadRefresher();
	const previous = process.env.DSH_TAILSCALE_PATH;
	process.env.DSH_TAILSCALE_PATH = 'C:\\fake\\tailscale.cmd';
	t.after(() => {
		if (previous === undefined) delete process.env.DSH_TAILSCALE_PATH;
		else process.env.DSH_TAILSCALE_PATH = previous;
	});
	const h = harness(t, createTailnetRefresher);
	const pending = h.refresher.refresh();
	assert.equal(h.execCalls.length, 1);
	const call = h.execCalls[0];
	assert.equal(call.file, 'C:\\fake\\tailscale.cmd');
	assert.deepEqual(call.args, ['status', '--json']);
	assert.equal(call.options.encoding, 'utf8');
	assert.equal(call.options.timeout, 3000);
	assert.equal(call.options.windowsHide, true);
	assert.ok(call.options.maxBuffer >= 8 * 1024 * 1024, `maxBuffer must fit large tailnet JSON: ${call.options.maxBuffer}`);
	call.callback(null, tailscaleStatus({ peers: ['100.64.0.3'] }), 'ignored stderr noise');
	await pending;
	assert.deepEqual(h.records.peers.at(-1), ['100.64.0.2', '100.64.0.3']);
	assert.deepEqual(h.records.hosts.at(-1), ['127.0.0.1', 'localhost', '100.64.0.2', 'taguai.tail.ts.net', 'taguai']);
});

test('tailnet refresh keeps a single cycle in flight and starts the next only after it settles', async t => {
	const createTailnetRefresher = await loadRefresher();
	const h = harness(t, createTailnetRefresher);
	const first = h.refresher.refresh();
	const overlapping = h.refresher.refresh();
	assert.equal(first, overlapping);
	assert.equal(h.refresher.refresh(), first);
	assert.equal(h.execCalls.length, 1);
	h.execCalls[0].callback(null, tailscaleStatus());
	await first;
	assert.equal(h.execCalls.length, 1);
	const next = h.refresher.refresh();
	assert.equal(h.execCalls.length, 2);
	h.execCalls[1].callback(new Error('tailscale exited'), '');
	await next;
	const afterFailure = h.refresher.refresh();
	assert.equal(h.execCalls.length, 3);
	h.execCalls[2].callback(null, tailscaleStatus());
  await afterFailure;
});

test('tailnet discovery leaves the event loop responsive while the child process runs', async t => {
	const createTailnetRefresher = await loadRefresher();
	const h = harness(t, createTailnetRefresher, {
		execFileImpl: (file, args, options, callback) => {
			const script = `setTimeout(() => process.stdout.write(${JSON.stringify(tailscaleStatus({ peers: ['100.64.0.3'] }))}), 350);`;
			execFile(process.execPath, ['-e', script, ...args], options, (error, stdout) => callback(error, stdout, 'ignored stderr'));
		},
	});
	let ticks = 0;
	const timer = setInterval(() => { ticks += 1; }, 30);
	t.after(() => clearInterval(timer));
	const pending = h.refresher.refresh();
	await delay(140);
	assert.ok(ticks >= 2, `the proxy event loop must keep ticking while discovery runs (ticks=${ticks})`);
	await pending;
	assert.deepEqual(h.records.peers.at(-1), ['100.64.0.2', '100.64.0.3']);
	assert.equal(h.persisted.length, 1);
});

test('tailnet hosts persist only when peers or host names change and trace once per boot', async t => {
	const createTailnetRefresher = await loadRefresher();
	const h = harness(t, createTailnetRefresher);
	const run = async (stdout) => {
		const pending = h.refresher.refresh();
		h.execCalls.at(-1).callback(null, stdout);
		await pending;
	};
	await run(tailscaleStatus({ peers: ['100.64.0.3'] }));
	assert.equal(h.persisted.length, 1);
	assert.deepEqual(h.persisted[0].peers, ['100.64.0.2', '100.64.0.3']);
	assert.deepEqual(h.persisted[0].hostNames, ['100.64.0.2', 'taguai.tail.ts.net', 'taguai']);
	assert.equal(h.persisted[0].dir, h.stateDir);
	await run(tailscaleStatus({ peers: ['100.64.0.3'] }));
	assert.equal(h.persisted.length, 1, 'unchanged lists must not rewrite tailnet-hosts.json');
	assert.deepEqual(h.traces, ['tailnet refreshed']);
	await run(tailscaleStatus({ peers: ['100.64.0.4'] }));
	assert.equal(h.persisted.length, 2);
	assert.deepEqual(h.persisted[1].peers, ['100.64.0.2', '100.64.0.4']);
	await run(tailscaleStatus({ backend: 'Stopped', ips: [], peers: [], dns: '' }));
	assert.equal(h.persisted.length, 3);
	assert.deepEqual(h.persisted[2].peers, []);
	assert.deepEqual(h.persisted[2].hostNames, []);
	assert.deepEqual(h.records.peers.at(-1), []);
	assert.deepEqual(h.records.hosts.at(-1), ['127.0.0.1', 'localhost']);
	await run(tailscaleStatus({ backend: 'Stopped', ips: [], peers: [], dns: '' }));
	assert.equal(h.persisted.length, 3, 'already empty hosts must not be rewritten');
	assert.deepEqual(h.traces, ['tailnet refreshed']);
});

test('tailnet refresh keeps the 8-failure loopback fallback and resets the streak on success', async t => {
	const createTailnetRefresher = await loadRefresher();
	const h = harness(t, createTailnetRefresher);
	const succeed = async () => {
		const pending = h.refresher.refresh();
		h.execCalls.at(-1).callback(null, tailscaleStatus({ peers: ['100.64.0.3'] }));
		await pending;
	};
	const fail = async (kind) => {
		const pending = h.refresher.refresh();
		const call = h.execCalls.at(-1);
		if (kind === 'invalid') call.callback(null, '{not json');
		else if (kind === 'null') call.callback(null, 'null');
		else call.callback(new Error('tailscale failed'), '');
		await pending;
	};
	await succeed();
	assert.equal(h.persisted.length, 1);
	const peerUpdatesBefore = h.records.peers.length;
	const hostUpdatesBefore = h.records.hosts.length;
	for (const kind of ['error', 'invalid', 'null', 'error', 'error', 'error', 'error']) await fail(kind);
	assert.equal(h.persisted.length, 1);
	assert.equal(h.records.peers.length, peerUpdatesBefore);
	assert.equal(h.records.hosts.length, hostUpdatesBefore);
	await fail('error');
	assert.equal(h.persisted.length, 2);
	assert.deepEqual(h.persisted[1].peers, []);
	assert.deepEqual(h.persisted[1].hostNames, []);
	assert.deepEqual(h.records.peers.at(-1), []);
	assert.deepEqual(h.records.hosts.at(-1), ['127.0.0.1', 'localhost']);
	await fail('error');
	assert.equal(h.persisted.length, 2, 'later failures must not rewrite the empty fallback');
	assert.equal(h.records.peers.length, peerUpdatesBefore + 1);

	const resetHarness = harness(t, createTailnetRefresher);
	const resetRunFail = async () => { const pending = resetHarness.refresher.refresh(); resetHarness.execCalls.at(-1).callback(new Error('down'), ''); await pending; };
	const resetRunOk = async () => { const pending = resetHarness.refresher.refresh(); resetHarness.execCalls.at(-1).callback(null, tailscaleStatus()); await pending; };
	for (let i = 0; i < 7; i += 1) await resetRunFail();
	await resetRunOk();
	assert.equal(resetHarness.persisted.length, 1);
	for (let i = 0; i < 7; i += 1) await resetRunFail();
	assert.equal(resetHarness.persisted.length, 1, 'a good probe resets the failure streak');
	await resetRunFail();
	assert.equal(resetHarness.persisted.length, 2);

	const emptyHarness = harness(t, createTailnetRefresher);
	for (let i = 0; i < 8; i += 1) {
		const pending = emptyHarness.refresher.refresh();
		emptyHarness.execCalls.at(-1).callback(new Error('down'), '');
		await pending;
	}
	assert.equal(emptyHarness.persisted.length, 0, 'empty fallback over an empty baseline is not a change');
});

test('tailnet refresh ignores a late result after shutdown', async t => {
	const createTailnetRefresher = await loadRefresher();
	const h = harness(t, createTailnetRefresher);
	const pending = h.refresher.refresh();
	h.refresher.stop();
	h.execCalls[0].callback(null, tailscaleStatus({ peers: ['100.64.0.3'] }));
	await pending;
	assert.equal(h.records.peers.length, 0);
	assert.equal(h.records.hosts.length, 0);
	assert.equal(h.persisted.length, 0);
	assert.deepEqual(h.traces, []);
	const afterStop = h.refresher.refresh();
	await afterStop;
	assert.equal(h.execCalls.length, 1, 'a stopped refresher must not launch new discoveries');

	const failed = harness(t, createTailnetRefresher, { persistedPeers: [], persistedHostNames: [] });
	const lateFailure = failed.refresher.refresh();
	failed.refresher.stop();
	failed.execCalls[0].callback(new Error('late'), '');
	await lateFailure;
	assert.equal(failed.records.peers.length, 0);
	assert.equal(failed.persisted.length, 0);
});

test('tailnet refresh compares against the hosts persisted before startup', async t => {
	const createTailnetRefresher = await loadRefresher();
	const persistedPeers = ['100.64.0.2', '100.64.0.3'];
	const persistedHostNames = ['100.64.0.2', 'taguai.tail.ts.net', 'taguai'];
	const h = harness(t, createTailnetRefresher, { persistedPeers, persistedHostNames });
	const pending = h.refresher.refresh();
	h.execCalls[0].callback(null, tailscaleStatus({ peers: ['100.64.0.3'] }));
	await pending;
	assert.equal(h.persisted.length, 0, 'a startup pre-seed equal to the first discovery is unchanged');
	assert.deepEqual(h.records.peers.at(-1), ['100.64.0.2', '100.64.0.3']);
});

// The launcher starts this file directly; a wrong main-module check would leave DSH down.
// Without a user profile main() stops before probing or binding port 3080.
test('the wrapper still starts when launched directly, through a junction or with other casing', { skip: process.platform !== 'win32' }, async (t) => {
  const { spawnSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh usuário '));
  const runtime = path.join(dir, 'runtime');
  const link = path.join(dir, 'link');
  fs.mkdirSync(runtime);
  for (const name of ['dsh-navegador.mjs', 'local-web-proxy.mjs']) fs.copyFileSync(new URL('../autostart/' + name, import.meta.url), path.join(runtime, name));
  fs.symlinkSync(runtime, link, 'junction');
  // Drop the junction itself first, so cleanup never walks through it.
  t.after(() => { fs.unlinkSync(link); fs.rmSync(dir, { recursive: true, force: true }); });
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(DSH_USER_PROFILE|USERPROFILE|DSH_LOCALAPPDATA|LOCALAPPDATA)$/i.test(key)) delete env[key];
  // Windows restores a missing USERPROFILE in child processes; only an empty value
  // stays empty and keeps main() away from the real port and installation.
  Object.assign(env, { DSH_USER_PROFILE: '', USERPROFILE: '', DSH_LOCALAPPDATA: '', LOCALAPPDATA: '' });
  const direct = path.join(runtime, 'dsh-navegador.mjs');
  for (const entry of [direct, direct.toLowerCase(), direct.replaceAll('\\', '/'), path.join(link, 'dsh-navegador.mjs')]) {
    const result = spawnSync(process.execPath, [entry, '--no-open'], { env, encoding: 'utf8', timeout: 15_000 });
    assert.equal(result.status, 1, entry);
    assert.match(result.stderr, /Perfil do usuário DSH não configurado/, entry);
  }
});
