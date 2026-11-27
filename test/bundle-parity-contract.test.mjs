import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { AUTOSTART_RUNTIME_FILES, computeAutostartBundleSha256 } from '../src/startup.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOLKIT_AUTOSTART = join(ROOT, '..', 'spig-dsh-toolkit', 'components', 'general-configs', 'autostart');

test('staged allowlist has exactly the 11 canonical files in canonical order', () => {
	assert.deepEqual([...AUTOSTART_RUNTIME_FILES], [
		'dsh-autostart/LICENSE',
		'dsh-autostart/README.md',
		'dsh-autostart/control-dsh.cmd',
		'dsh-autostart/dsh-control.ps1',
		'dsh-autostart/dsh-web-launcher.ps1',
		'dsh-autostart/install-control-shortcut.ps1',
		'dsh-autostart/install-supervisor.ps1',
		'dsh-autostart/setup.cmd',
		'dsh-navegador.mjs',
		'dsh-picker-browse.patch.yml',
		'local-web-proxy.mjs',
	]);
	for (const rel of AUTOSTART_RUNTIME_FILES) {
		assert.equal(existsSync(join(ROOT, 'autostart', rel)), true, rel);
	}
});

test('staged runtime bytes match the pre-split toolkit baseline', { skip: !existsSync(TOOLKIT_AUTOSTART) }, () => {
	for (const rel of AUTOSTART_RUNTIME_FILES) {
		const ours = readFileSync(join(ROOT, 'autostart', rel));
		const baseline = readFileSync(join(TOOLKIT_AUTOSTART, rel.replaceAll('/', '\\').split('\\').join('/')));
		assert.deepEqual(ours, baseline, rel);
	}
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
