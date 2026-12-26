import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { AUTOSTART_RUNTIME_FILES, computeAutostartBundleSha256 } from '../src/startup.js';

const require = createRequire(import.meta.url);

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOLKIT_REPO = join(ROOT, '..', 'spig-dsh-toolkit');
const TOOLKIT_AUTOSTART = join(TOOLKIT_REPO, 'components', 'general-configs', 'autostart');
const TOOLKIT_BASELINE_SHA = '00ab14356cd17e6b8ca67a74069fecf9f166d5d3';

// The Fase-2 cleanup deleted the baseline from the toolkit working tree, so
// read it from git history instead: the contract must hold against the
// approved split commit, not against whatever the checkout holds today.
function baselineBytes(rel) {
	const direct = join(TOOLKIT_AUTOSTART, ...rel.split('/'));
	if (existsSync(direct)) return readFileSync(direct);
	const { execFileSync } = require('node:child_process');
	const repoRel = ['components', 'general-configs', 'autostart', ...rel.split('/')].join('/');
	const env = { ...process.env, GIT_CONFIG_COUNT: '0' };
	return execFileSync('git', ['-C', TOOLKIT_REPO, 'show', `${TOOLKIT_BASELINE_SHA}:${repoRel}`], { env });
}

function baselineAvailable() {
	if (existsSync(TOOLKIT_AUTOSTART)) return true;
	try {
		const { execFileSync } = require('node:child_process');
		execFileSync('git', ['-C', TOOLKIT_REPO, 'cat-file', '-e', `${TOOLKIT_BASELINE_SHA}:package.json`], { env: { ...process.env, GIT_CONFIG_COUNT: '0' } });
		return true;
	} catch {
		return false;
	}
}

test('staged allowlist has exactly the 13 canonical files in canonical order', () => {
	assert.deepEqual([...AUTOSTART_RUNTIME_FILES], [
		'dsh-autostart/LICENSE',
		'dsh-autostart/README.md',
		'dsh-autostart/control-dsh.cmd',
		'dsh-autostart/dsh-control.ps1',
		'dsh-autostart/dsh-web-launcher.ps1',
		'dsh-autostart/install-control-shortcut.ps1',
		'dsh-autostart/install-supervisor.ps1',
		'dsh-autostart/profile-recovery.ps1',
		'dsh-autostart/setup.cmd',
		'dsh-autostart/supervisor-control.ps1',
		'dsh-navegador.mjs',
		'dsh-picker-browse.patch.yml',
		'local-web-proxy.mjs',
	]);
	for (const rel of AUTOSTART_RUNTIME_FILES) {
		assert.equal(existsSync(join(ROOT, 'autostart', rel)), true, rel);
	}
});

// These paths intentionally diverge from, or postdate, the pre-split
// baseline: bind policy, staged-only controls, and Web profile recovery.
const HARDENED = new Set([
	'dsh-autostart/README.md',
	'dsh-autostart/control-dsh.cmd',
	'dsh-autostart/dsh-control.ps1',
	'dsh-autostart/dsh-web-launcher.ps1',
	'dsh-autostart/install-supervisor.ps1',
	'dsh-autostart/profile-recovery.ps1',
	'dsh-autostart/setup.cmd',
	'dsh-autostart/supervisor-control.ps1',
	'dsh-navegador.mjs',
	'dsh-picker-browse.patch.yml',
	'local-web-proxy.mjs',
]);

// Blobs in git store LF (core.autocrlf); Windows working trees carry CRLF.
// Parity is about content, not checkout line endings, so normalize before
// comparing. Runtime byte-stability on a single machine is covered by the
// "rebuild is byte-identical" test and the staged sync verifier.
const crlf = (bytes) => Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'));

test('unhardened staged runtime bytes match the pre-split toolkit baseline', { skip: !baselineAvailable() }, () => {
	for (const rel of AUTOSTART_RUNTIME_FILES) {
		if (HARDENED.has(rel)) continue;
		const ours = crlf(readFileSync(join(ROOT, 'autostart', rel)));
		assert.deepEqual(ours, crlf(baselineBytes(rel)), rel);
	}
});

test('hardened files diverge only through the documented contracts', { skip: !baselineAvailable() }, () => {
	const wrapper = readFileSync(join(ROOT, 'autostart', 'dsh-navegador.mjs'), 'utf8');
	assert.match(wrapper, /return 'loopback'/);
	assert.match(wrapper, /Invalid bindMode in/);
	assert.doesNotMatch(wrapper, /DSH_BIND_HOST/);
	assert.match(wrapper, /noteTailnetFailure/);
	assert.match(wrapper, /tailnet-hosts\.json/);
	assert.match(wrapper, /boot-trace\.log/);
	assert.match(wrapper, /child-output\.log/);
	assert.doesNotMatch(wrapper, /--patch|--trusted-host/);
	assert.equal(readFileSync(join(ROOT, 'autostart', 'dsh-picker-browse.patch.yml'), 'utf8').trim(), '[]');

	const proxy = readFileSync(join(ROOT, 'autostart', 'local-web-proxy.mjs'), 'utf8');
	assert.match(proxy, /\/__dsh_health/);
	// The readiness probe answers before the Host allow-list so post-restart
	// polling from a Tailscale hostname works while peers are rediscovered.
	assert.ok(proxy.indexOf('/__dsh_health') < proxy.indexOf('this.origin(req)'));

	const installer = readFileSync(join(ROOT, 'autostart', 'dsh-autostart', 'install-supervisor.ps1'), 'ascii');
	assert.match(installer, /shim-targets\.json/);
	assert.match(installer, /dsh-shim\.ps1/);
	assert.match(installer, /-ShimDispatch/);
	assert.doesNotMatch(installer, /__REAL_DSH__/);
	const removeBlock = installer.slice(installer.indexOf("if ($Action -eq 'Remove')"));
	assert.doesNotMatch(removeBlock.slice(0, removeBlock.indexOf("\n}\n")), /\$taskName/);

	const control = readFileSync(join(ROOT, 'autostart', 'dsh-autostart', 'dsh-control.ps1'), 'ascii');
	assert.match(control, /\[switch\]\$ShimDispatch/);
	assert.match(control, /ShimTargets/);
});

test('host entrypoint uses only schemastery v3 APIs (no .optional chaining)', () => {
	const entry = readFileSync(join(ROOT, 'lib', 'index.js'), 'utf8');
	assert.doesNotMatch(entry, /\.optional\s*\(/);
	assert.match(entry, /z\.object\(/);
});

test('bundle sha is stable: rebuild without changes is byte-identical', () => {
	assert.match(computeAutostartBundleSha256(), /^[a-f0-9]{64}$/);
	assert.equal(computeAutostartBundleSha256(), computeAutostartBundleSha256());
});

test('published packlist carries runtime, docs, and client but no tests or history', async () => {
	const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
	assert.ok(pkg.files.includes('lib'));
	assert.ok(pkg.files.includes('src'));
	assert.ok(pkg.files.includes('ops'));
	assert.ok(pkg.files.includes('autostart/dsh-autostart/dsh-web-launcher.ps1'));
	assert.ok(pkg.files.includes('docs/ARCHITECTURE.md'));
	assert.ok(!pkg.files.some((f) => f === 'test' || f.startsWith('test/')), 'tests must not ship');
	assert.ok(!pkg.files.some((f) => f.includes('history')), 'migration history must not ship');
	assert.ok(!pkg.files.some((f) => f.includes('.log') || f.includes('backup')), 'logs/backups must not ship');
});
