import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { classifyOwnership, collectOwnership, detectToolkitConflict } from '../src/ownership.js';

const OWN = {
	ownLauncherPath: 'C:\\Users\\u\\.dsh\\plugins\\spig-dsh-supervisor\\autostart\\runtime\\dsh-autostart\\dsh-web-launcher.ps1',
	ownStateDir: 'C:\\Users\\u\\.dsh\\plugins\\spig-dsh-supervisor\\autostart',
	runtimeManifestPresent: true,
	portOwnerPids: [],
	ownWrapperPid: null,
	ownSupervisorPid: null,
};

test('ownership: clean install without task, runtime, or listeners', () => {
	const res = classifyOwnership({ ...OWN, runtimeManifestPresent: false });
	assert.equal(res.ownership, 'clean');
});

test('ownership: staged runtime without a task stays owned (portable state)', () => {
	const res = classifyOwnership({ ...OWN });
	assert.equal(res.ownership, 'owned');
});

test('ownership: task pointing at our staged launcher is owned', () => {
	const res = classifyOwnership({
		...OWN,
		taskInstalled: true,
		taskLauncherPath: OWN.ownLauncherPath,
		taskStateDir: OWN.ownStateDir,
	});
	assert.equal(res.ownership, 'owned');
});

test('ownership: task pointing at the pre-split toolkit tree is legacy-staged', () => {
	const res = classifyOwnership({
		...OWN,
		taskInstalled: true,
		taskLauncherPath: 'C:\\Users\\u\\.dsh\\plugins\\spig-dsh-toolkit\\autostart\\runtime\\dsh-autostart\\dsh-web-launcher.ps1',
		taskStateDir: 'C:\\Users\\u\\.dsh\\plugins\\spig-dsh-toolkit\\autostart',
	});
	assert.equal(res.ownership, 'legacy-staged');
});

test('ownership: task pointing at the historic DeepSeekHarness dir is legacy-staged', () => {
	const res = classifyOwnership({
		...OWN,
		taskInstalled: true,
		taskLauncherPath: 'D:\\Projetos\\DeepSeekHarness\\dsh-autostart\\dsh-web-launcher.ps1',
		taskStateDir: 'D:\\Projetos\\DeepSeekHarness\\dsh-autostart',
	});
	assert.equal(res.ownership, 'legacy-staged');
});

test('ownership: live legacy tree without our task is legacy-active', () => {
	const res = classifyOwnership({ ...OWN, runtimeManifestPresent: false, legacyEvidence: { wrapperAlive: true } });
	assert.equal(res.ownership, 'legacy-active');
});

test('ownership: unrelated task or port owner is foreign', () => {
	const task = classifyOwnership({ ...OWN, taskInstalled: true, taskLauncherPath: 'C:\\other\\launcher.ps1', taskStateDir: 'C:\\other' });
	assert.equal(task.ownership, 'foreign');
	const port = classifyOwnership({ ...OWN, taskInstalled: false, runtimeManifestPresent: false, portOwnerPids: [4242] });
	assert.equal(port.ownership, 'foreign');
});

test('ownership: our own PIDs on the port do not count as foreign', () => {
	const res = classifyOwnership({
		...OWN,
		taskInstalled: false,
		portOwnerPids: [111, 222],
		ownWrapperPid: 111,
		ownSupervisorPid: 222,
	});
	assert.equal(res.ownership, 'owned');
});

test('ownership: an active migration lock serializes everything', () => {
	const res = classifyOwnership({ ...OWN, taskInstalled: true, transitionLockPresent: true });
	assert.equal(res.ownership, 'transition');
});

test('collectOwnership stays offline-safe with fakes and reports unknown on failure', async t => {
	const dir = mkdtempSync(join(tmpdir(), 'spig-supervisor-own-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const collected = await collectOwnership({
		stateDir: dir,
		taskName: 'DSH-Test-No-Task',
		runners: {
			queryTask: async () => { throw new Error('CIM unavailable'); },
			listPortOwners: async () => { throw new Error('net unavailable'); },
			readVerifiedPid: () => null,
		},
	});
	assert.equal(collected.classification.ownership, 'clean');
});

test('detectToolkitConflict: absent toolkit is supported', () => {
	const ctx = { root: { registry: new Map() }, get: () => null };
	assert.deepEqual(detectToolkitConflict(ctx), { conflict: false, detail: null });
});

test('detectToolkitConflict: legacy toolkit bundle blocks mutations', () => {
	const ctx = {
		root: { registry: new Map() },
		get: (key) => key === 'pluginManager'
			? { listBundles: () => [{ name: 'spig-dsh-supervisor' }, { name: 'spig-dsh-toolkit', version: '1.2.4', enabled: true }] }
			: null,
	};
	const res = detectToolkitConflict(ctx);
	assert.equal(res.conflict, true);
	assert.equal(res.detail.code, 'supervisor/conflict');
});

test('detectToolkitConflict: cleaned toolkit generation 2 is accepted', () => {
	const byVersion = {
		root: { registry: new Map() },
		get: (key) => key === 'pluginManager'
			? { listBundles: () => [{ name: 'spig-dsh-toolkit', version: '2.0.0' }] }
			: null,
	};
	assert.equal(detectToolkitConflict(byVersion).conflict, false);
	const byMarker = {
		root: { registry: new Map([[{ name: 'spig-dsh-toolkit:general-configs' }, { runtime: { name: 'spig-dsh-toolkit:general-configs', generalApiVersion: 2 } }]]) },
		get: () => null,
	};
	assert.equal(detectToolkitConflict(byMarker).conflict, false);
});
