import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SupervisorStore, defaultSupervisorSettingsPath, readLegacyRestartButton } from '../src/store.js';

function temp(t) {
	const dir = mkdtempSync(join(tmpdir(), 'spig-supervisor-store-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test('settings default to restartButton false and persist atomically', async t => {
	const dir = temp(t);
	const filePath = join(dir, 'settings.json');
	const store = new SupervisorStore({ filePath });
	assert.deepEqual(store.snapshot(), { restartButton: false });
	await store.update({ restartButton: true });
	assert.deepEqual(store.snapshot(), { restartButton: true });
	const reloaded = new SupervisorStore({ filePath });
	assert.deepEqual(reloaded.snapshot(), { restartButton: true });
	await assert.rejects(store.update(null), /must be an object/);
});

test('store tolerates BOM, corruption, and foreign keys', async t => {
	const dir = temp(t);
	const filePath = join(dir, 'settings.json');
	writeFileSync(filePath, '﻿' + JSON.stringify({ version: 1, settings: { restartButton: true, restart: true } }));
	assert.deepEqual(new SupervisorStore({ filePath }).snapshot(), { restartButton: true });
	writeFileSync(filePath, '{broken');
	assert.deepEqual(new SupervisorStore({ filePath }).snapshot(), { restartButton: false });
});

test('legacy toolkit preference imports once and never overwrites', async t => {
	const dir = temp(t);
	const legacy = join(dir, 'general-configs.json');
	const dest = join(dir, 'settings.json');

	writeFileSync(legacy, JSON.stringify({ version: 1, settings: { sidebarBottom: { sessionSearch: true, restartButton: true, settingsGear: false } } }));
	const first = new SupervisorStore({ filePath: dest });
	assert.equal(await first.importLegacyRestartButton(legacy), true);
	assert.deepEqual(first.snapshot(), { restartButton: true });

	const second = new SupervisorStore({ filePath: dest });
	assert.equal(await second.importLegacyRestartButton(legacy), undefined);
	await second.update({ restartButton: false });
	const third = new SupervisorStore({ filePath: dest });
	writeFileSync(legacy, JSON.stringify({ settings: { sidebarBottom: { restartButton: true } } }));
	assert.equal(await third.importLegacyRestartButton(legacy), undefined);
	assert.deepEqual(third.snapshot(), { restartButton: false });
});

test('legacy import understands flat shapes and ignores non-boolean values', async t => {
	const dir = temp(t);
	const cases = [
		[{ sidebarBottom: { restartButton: false } }, false],
		[{ sidebarBottom: {} }, undefined],
		[{ sidebarBottom: { restartButton: 'yes' } }, undefined],
		[{ settings: { sidebarBottom: { restartButton: true } } }, true],
		[null, undefined],
		['oops', undefined],
	];
	for (const [snapshot, expected] of cases) {
		assert.equal(readLegacyRestartButton(snapshot), expected, JSON.stringify(snapshot));
	}
	const dest = new SupervisorStore({ filePath: join(dir, 'missing-parent', 'settings.json') });
	assert.equal(await dest.importLegacyRestartButton(join(dir, 'no-such-file.json')), undefined);
	const broken = join(dir, 'broken.json');
	writeFileSync(broken, '{nope');
	assert.equal(await dest.importLegacyRestartButton(broken), undefined);
});

test('default settings path points at the supervisor plugin tree', () => {
	const seen = [];
	const fakeHome = (a, b, c) => { seen.push([a, b, c]); return `H:${a}/${b}/${c}`; };
	assert.equal(defaultSupervisorSettingsPath(fakeHome), 'H:plugins/spig-dsh-supervisor/settings.json');
});
