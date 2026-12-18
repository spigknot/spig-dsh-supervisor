import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import {
	GIT_ENV_OVERRIDES,
	GIT_FILES_ARGS,
	checkInventoryCoverage,
	inventoryScopeFiles,
	worktreeFilesFrom,
} from '../scripts/check-map-inventory.mjs';

test('inventory covers Windows setup sources and its test harness', () => {
	const paths = ['installer/VERSION', 'installer/main.mjs', 'installer/tests/WizardTest.cs'];
	assert.deepEqual(inventoryScopeFiles(paths), paths);
});

function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), 'spig-supervisor-map-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

/** An inventory table annotated with the column that holds the exact root-relative path. */
function table(paths, column = 1) {
	const header = column === 2 ? '| Símbolo | Arquivo | Nota |\n|---|---|---|\n' : '| Arquivo | Papel |\n|---|---|\n';
	const rows = paths
		.map((p) => (column === 2 ? `| \`symbol\` | \`${p}\` | nota |\n` : `| \`${p}\` | papel |\n`))
		.join('');
	return `<!-- inventario: coluna=${column} -->\n${header}${rows}\n`;
}

function run(t, { mapText, worktreeFiles }) {
	return checkInventoryCoverage({ root: fixture(t), mapText, worktreeFiles });
}

test('inventory: a file in a subfolder is not covered by a same-basename entry elsewhere', t => {
	const result = run(t, {
		mapText: table(['lib/index.js', 'src/novo/index.js']),
		worktreeFiles: ['lib/index.js', 'src/novo/index.js'],
	});
	assert.deepEqual(result.errors, []);
	assert.equal(result.covered, 2);
});

test('inventory: a parent-relative or absolute line never covers the real source', t => {
	const result = run(t, {
		mapText: table(['lib/index.js', '../lib/index.js']),
		worktreeFiles: ['lib/index.js'],
	});
	assert.ok(result.errors.some((e) => /not a root-relative path/u.test(e)));
	assert.equal(result.declared, 1);
});

test('inventory: a line for a removed file is a ghost', t => {
	const result = run(t, {
		mapText: table(['src/store.js', 'src/gone.js']),
		worktreeFiles: ['src/store.js'],
	});
	assert.equal(result.errors.length, 1);
	assert.match(result.errors[0], /src\/gone\.js/u);
	assert.match(result.errors[0], /no longer exist/u);
});

test('inventory: a path cited only in prose does not count as a line', t => {
	const mapText = [
		'Prose mentions `src/startup.js` and [a link](src/startup.js) but the table is elsewhere.',
		'',
		table(['src/store.js']),
	].join('\n');
	const result = run(t, { mapText, worktreeFiles: ['src/store.js', 'src/startup.js'] });
	assert.equal(result.errors.length, 1);
	assert.match(result.errors[0], /src\/startup\.js/u);
});

test('inventory: a path declared in two unkeyed tables is a duplicate', t => {
	const mapText = `${table(['src/store.js'])}\n${table(['src/store.js'])}\n`;
	const result = run(t, { mapText, worktreeFiles: ['src/store.js'] });
	assert.ok(result.errors.some((e) => /more than once/u.test(e) && /src\/store\.js/u.test(e)));
});

test('inventory: a keyed symbol table may list one file on several rows', t => {
	const mapText = table(['src/store.js', 'src/store.js'], 2);
	const result = run(t, { mapText, worktreeFiles: ['src/store.js'] });
	assert.deepEqual(result.errors, []);
});

test('inventory: a data row with prose in the path column fails instead of covering', t => {
	const mapText = '<!-- inventario: coluna=1 -->\n| Arquivo | Papel |\n|---|---|\n| `src/client/restart-policy.js` (política) | nota |\n| `src/store.js` | ok |\n';
	const result = run(t, { mapText, worktreeFiles: ['src/client/restart-policy.js', 'src/store.js'] });
	assert.ok(result.errors.some((e) => /not a root-relative path/u.test(e)));
	assert.ok(result.errors.some((e) => /src\/client\/restart-policy\.js/u.test(e)));
});

test('inventory: absolute and parent-relative paths are rejected', t => {
	const mapText = `${table(['C:/Users/x/a.js', '../outside.js'])}`;
	const result = run(t, { mapText, worktreeFiles: [] });
	assert.equal(result.errors.filter((e) => /not a root-relative path/u.test(e)).length, 2);
});

test('inventory: unannotated tables (state paths, routes, symbols) are ignored', t => {
	const mapText = [
		'| Caminho | Conteúdo |',
		'|---|---|',
		'| `S/config.json` | estado |',
		'',
		'| id | pedido | dono |',
		'|---|---|---|',
		'| restart-botao | reiniciar | [x](src/store.js) |',
		'',
		table(['src/store.js']),
	].join('\n');
	const result = run(t, { mapText, worktreeFiles: ['src/store.js'] });
	assert.deepEqual(result.errors, []);
});

test('inventory: git enumeration failure fails closed instead of passing empty', t => {
	const root = fixture(t);
	const result = checkInventoryCoverage({
		root,
		mapText: table(['src/store.js']),
		runGit: () => {
			throw new Error('fatal: not a git repository');
		},
	});
	assert.equal(result.errors.length, 1);
	assert.match(result.errors[0], /git/u);
	assert.match(result.errors[0], /not a git repository/u);
});

test('inventory: git -z output is split on NUL and keeps untracked-not-ignored files', t => {
	const root = fixture(t);
	mkdirSync(join(root, 'src'), { recursive: true });
	writeFileSync(join(root, 'src', 'store.js'), '');
	writeFileSync(join(root, 'src', 'novo.js'), '');
	const result = checkInventoryCoverage({
		root,
		mapText: table(['src/store.js', 'src/novo.js']),
		runGit: () => 'src/store.js\0src/novo.js\0',
	});
	assert.deepEqual(result.errors, []);
	assert.equal(result.covered, 2);
});

test('inventory: the default git invocation covers tracked plus untracked-not-ignored paths', () => {
	assert.deepEqual(GIT_FILES_ARGS, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
});

test('inventory: the default git invocation sanitizes a broken inherited GIT_CONFIG_COUNT', () => {
	assert.deepEqual(GIT_ENV_OVERRIDES, { GIT_CONFIG_COUNT: '0' });
});

test('inventory: a row shorter than the declared path column is reported, not skipped', t => {
	const mapText = [
		'<!-- inventario: coluna=2 -->',
		'| Símbolo | Arquivo |',
		'|---|---|',
		'| só-uma-célula |',
		'',
	].join('\n');
	const result = checkInventoryCoverage({
		root: fixture(t),
		mapText,
		worktreeFiles: [],
	});
	assert.ok(result.errors.some((e) => /shorter than the declared path column/u.test(e)), JSON.stringify(result.errors));
});

test('inventory: a tracked source deleted from disk without staging is a ghost', t => {
	const root = fixture(t);
	mkdirSync(join(root, 'src'), { recursive: true });
	writeFileSync(join(root, 'src', 'store.js'), '');
	// git still reports the deleted-but-tracked path; the tree no longer has it.
	const fresh = worktreeFilesFrom(() => 'src/store.js\0src/gone.js\0', root);
	assert.deepEqual(fresh, ['src/store.js']);
	const result = checkInventoryCoverage({
		root,
		mapText: table(['src/store.js', 'src/gone.js']),
		runGit: () => 'src/store.js\0src/gone.js\0',
	});
	assert.ok(result.errors.some((e) => /src\/gone\.js/u.test(e) && /no longer exist/u.test(e)));
});

test('inventory: directories reported by git are not treated as sources', t => {
	const root = fixture(t);
	mkdirSync(join(root, 'src', 'dir.js'), { recursive: true });
	writeFileSync(join(root, 'src', 'dir.js', 'inner.js'), '');
	const fresh = worktreeFilesFrom(() => 'src/dir.js\0src/dir.js/inner.js\0', root);
	assert.deepEqual(fresh, ['src/dir.js/inner.js']);
});

test('inventory: scope keeps tests, pre-split history and the generated bundle out', t => {
	const scope = inventoryScopeFiles([
		'src/store.js',
		'autostart/dsh-navegador.mjs',
		'ops/audit-supervisor.ps1',
		'scripts/check.mjs',
		'lib/index.js',
		'lib/client.js',
		'locale/en.json',
		'docs/MAPA-SUPERVISOR.md',
		'docs/history/AUTOSTART_MIGRATION_PLAN.md',
		'.github/workflows/code-map.yml',
		'package.json',
		'AGENTS.md',
		'test/store-migration.test.mjs',
	]);
	assert.deepEqual(scope, [
		'.github/workflows/code-map.yml',
		'autostart/dsh-navegador.mjs',
		'docs/MAPA-SUPERVISOR.md',
		'lib/index.js',
		'locale/en.json',
		'ops/audit-supervisor.ps1',
		'package.json',
		'scripts/check.mjs',
		'src/store.js',
	]);
});
