import assert from 'node:assert/strict';
import test from 'node:test';
import {
	parseSemver,
	compareSemver,
	classifyInstallSource,
	findReleaseTarball,
	isTrustedReleaseTarballUrl,
	createVersionChecker,
	createVersionInstaller,
} from '../src/versions.js';

function memRestartStore() {
	let value = null;
	return {
		get: () => value,
		set: (v) => { value = v; },
	};
}

test('parseSemver and compareSemver order stable and prerelease versions', () => {
	assert.equal(parseSemver('v1.1.3')?.version, '1.1.3');
	assert.equal(parseSemver('1.2.0-rc.1')?.version, '1.2.0-rc.1');
	assert.equal(parseSemver('setup-v1.5.3'), null);
	assert.ok(compareSemver('1.1.3', '1.1.2') > 0);
	assert.ok(compareSemver('1.2.0', '1.2.0-rc.1') > 0);
	assert.equal(compareSemver('1.1.3', 'v1.1.3'), 0);
});

test('findReleaseTarball accepts only trusted spig-dsh-supervisor release tarballs', () => {
	const validUrl = 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.3/spig-dsh-supervisor-1.1.3.tgz';
	assert.equal(isTrustedReleaseTarballUrl(validUrl), true);
	assert.equal(isTrustedReleaseTarballUrl('https://evil.example/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.3/spig-dsh-supervisor-1.1.3.tgz'), false);
	assert.equal(isTrustedReleaseTarballUrl('https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.3/Spig-DSH-Setup.exe'), false);

	const found = findReleaseTarball({
		assets: [
			{ name: 'Spig-DSH-Setup.exe', browser_download_url: 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.3/Spig-DSH-Setup.exe' },
			{ name: 'spig-dsh-supervisor-1.1.3.tgz.sha256', browser_download_url: `${validUrl}.sha256` },
			{ name: 'spig-dsh-supervisor-1.1.3.tgz', browser_download_url: validUrl },
		],
	});
	assert.equal(found.assetUrl, validUrl);
	assert.equal(found.assetVersion, '1.1.3');

	assert.equal(classifyInstallSource('link:D:/dev/supervisor'), 'link');
	assert.equal(classifyInstallSource('file:C:/Users/x/spig-dsh-supervisor.tgz'), 'file');
	assert.equal(classifyInstallSource(validUrl), 'tarball');
});

test('createVersionChecker extracts plugin versions from unified Setup releases and ignores Setup-only releases', async () => {
	const tgz113 = 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.3/spig-dsh-supervisor-1.1.3.tgz';
	const tgz114 = 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/plugin-v1.1.4/spig-dsh-supervisor-1.1.4.tgz';
	let calls = 0;
	const fetchImpl = async () => {
		calls += 1;
		return {
			ok: true,
			status: 200,
			async json() {
				return [
					{
						tag_name: 'setup-v1.5.4',
						published_at: '2026-12-30T12:00:00Z',
						html_url: 'https://github.com/spigknot/spig-dsh-supervisor/releases/tag/setup-v1.5.4',
						assets: [
							{ name: 'Spig-DSH-Setup.exe', browser_download_url: 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.4/Spig-DSH-Setup.exe' },
						],
					},
					{
						tag_name: 'setup-v1.5.3',
						published_at: '2026-12-29T18:00:00Z',
						html_url: 'https://github.com/spigknot/spig-dsh-supervisor/releases/tag/setup-v1.5.3',
						assets: [
							{ name: 'Spig-DSH-Setup.exe', browser_download_url: 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.3/Spig-DSH-Setup.exe' },
							{ name: 'spig-dsh-supervisor-1.1.3.tgz', browser_download_url: tgz113 },
						],
					},
					{
						tag_name: 'plugin-v1.1.4',
						prerelease: true,
						published_at: '2026-12-31T10:00:00Z',
						html_url: 'https://github.com/spigknot/spig-dsh-supervisor/releases/tag/plugin-v1.1.4',
						assets: [
							{ name: 'spig-dsh-supervisor-1.1.4.tgz', browser_download_url: tgz114 },
						],
					},
					{
						tag_name: 'setup-v1.5.2',
						published_at: '2026-12-27T00:02:16Z',
						assets: [
							{ name: 'Spig-DSH-Setup.exe', browser_download_url: 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.2/Spig-DSH-Setup.exe' },
						],
					},
				];
			},
		};
	};

	let clock = 10_000;
	const checker = createVersionChecker({
		getInstalledVersion: () => '1.1.2',
		fetchImpl,
		now: () => clock,
		restartStore: memRestartStore(),
	});
	const first = await checker.check();
	assert.equal(first.status, 'listed');
	assert.deepEqual(first.versions.map((v) => v.version), ['1.1.4', '1.1.3']);
	assert.equal(first.versions[0].assetUrl, tgz114);
	assert.equal(first.versions[1].assetUrl, tgz113);
	assert.equal(first.versions[1].tag, 'setup-v1.5.3');
	assert.equal(calls, 1);

	clock += 1000;
	await checker.check();
	assert.equal(calls, 1);
	await checker.check({ force: true });
	assert.equal(calls, 2);

	// When already on 1.1.3, a unified release carrying 1.1.3 is not listed as newer.
	const upToDate = createVersionChecker({
		getInstalledVersion: () => '1.1.3',
		fetchImpl: async () => ({
			ok: true,
			status: 200,
			async json() {
				return [{
					tag_name: 'setup-v1.5.5',
					assets: [{ name: 'spig-dsh-supervisor-1.1.3.tgz', browser_download_url: tgz113 }],
				}];
			},
		}),
		restartStore: memRestartStore(),
	});
	const res = await upToDate.check();
	assert.equal(res.status, 'listed');
	assert.deepEqual(res.versions, []);
});

test('createVersionChecker classifies HTTP and network failures without throwing', async () => {
	const rateLimited = createVersionChecker({
		getInstalledVersion: () => '1.1.2',
		fetchImpl: async () => ({ ok: false, status: 403 }),
		restartStore: memRestartStore(),
	});
	const r1 = await rateLimited.check();
	assert.equal(r1.status, 'refused');
	assert.equal(r1.problem, 'rate-limit');

	const offline = createVersionChecker({
		getInstalledVersion: () => '1.1.2',
		fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
		restartStore: memRestartStore(),
	});
	const r2 = await offline.check();
	assert.equal(r2.status, 'refused');
	assert.equal(r2.problem, 'network');
});

test('createVersionInstaller performs preflight, remove+install with pre-set pendingRestart, and confirms rebootRequired', async () => {
	const assetUrl = 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.3/spig-dsh-supervisor-1.1.3.tgz';
	const ops = [];
	const restartStore = memRestartStore();
	let pendingSeenDuringInstall = null;
	const fetchImpl = async (url, init) => {
		if (init?.method === 'HEAD') {
			ops.push(['HEAD', url]);
			return { ok: true, status: 200 };
		}
		return {
			ok: true,
			status: 200,
			async json() {
				return [{
					tag_name: 'setup-v1.5.3',
					published_at: '2026-12-29T18:00:00Z',
					html_url: 'https://github.com/spigknot/spig-dsh-supervisor/releases/tag/setup-v1.5.3',
					assets: [{ name: 'spig-dsh-supervisor-1.1.3.tgz', browser_download_url: assetUrl }],
				}];
			},
		};
	};
	const pm = {
		async listBundles() {
			return [{ name: 'spig-dsh-supervisor', version: '1.1.2', installed: true, enabled: true, removable: true, source: 'file:C:/setup/spig-dsh-supervisor.tgz' }];
		},
		async removeBundle(name) {
			ops.push(['remove', name]);
			return { changed: true, application: 'applied', stage: 'remove', target: name };
		},
		async installBundle(spec, opts) {
			ops.push(['install', spec, opts]);
			pendingSeenDuringInstall = restartStore.get();
			return { changed: true, application: 'applied', stage: 'enable', target: 'spig-dsh-supervisor', version: '1.1.3' };
		},
	};
	const checker = createVersionChecker({
		getInstalledVersion: () => '1.1.2',
		fetchImpl,
		getPluginManager: () => pm,
		restartStore,
	});
	const installer = createVersionInstaller({
		versionChecker: checker,
		getPluginManager: () => pm,
		getInstalledVersion: () => '1.1.2',
		fetchImpl,
		existsSyncImpl: () => true,
		restartStore,
		now: () => 50_000,
	});

	const outcome = await installer.install({ version: '1.1.3' });
	assert.equal(outcome.ok, true);
	assert.equal(outcome.value.to, '1.1.3');
	assert.equal(outcome.value.rebootRequired, true);
	assert.equal(pendingSeenDuringInstall?.to, '1.1.3');
	assert.deepEqual(ops, [
		['HEAD', assetUrl],
		['remove', 'spig-dsh-supervisor'],
		['install', assetUrl, { enabled: true, expected: { name: 'spig-dsh-supervisor', version: '1.1.3' } }],
	]);
	assert.equal(restartStore.get()?.to, '1.1.3');
	const postCheck = await checker.check();
	assert.equal(postCheck.pendingRestart?.to, '1.1.3');
});

test('createVersionInstaller rolls back and clears pendingRestart when installBundle fails', async () => {
	const assetUrl = 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.3/spig-dsh-supervisor-1.1.3.tgz';
	const previousSource = 'file:C:/setup/spig-dsh-supervisor.tgz';
	const calls = [];
	const restartStore = memRestartStore();
	const fetchImpl = async (_url, init) => {
		if (init?.method === 'HEAD') return { ok: true, status: 200 };
		return {
			ok: true,
			status: 200,
			async json() {
				return [{
					tag_name: 'setup-v1.5.3',
					assets: [{ name: 'spig-dsh-supervisor-1.1.3.tgz', browser_download_url: assetUrl }],
				}];
			},
		};
	};
	const pm = {
		async listBundles() {
			return [{ name: 'spig-dsh-supervisor', version: '1.1.2', installed: true, enabled: true, removable: true, source: previousSource }];
		},
		async removeBundle(name) {
			calls.push(['remove', name]);
			return { changed: true, application: 'applied', stage: 'remove', target: name };
		},
		async installBundle(spec) {
			calls.push(['install', spec]);
			if (spec === assetUrl) {
				return {
					changed: false,
					application: 'failed',
					stage: 'install',
					error: { code: 'incompatible-version', incompatible: [{ name: 'spig-dsh-supervisor', version: '1.1.3', runtimeVersion: '0.3.0-rc.5', requirements: { 'engines.dsh': '0.4.0' } }] },
				};
			}
			return { changed: true, application: 'applied', stage: 'enable', target: 'spig-dsh-supervisor' };
		},
	};
	const checker = createVersionChecker({ getInstalledVersion: () => '1.1.2', fetchImpl, restartStore });
	const installer = createVersionInstaller({
		versionChecker: checker,
		getPluginManager: () => pm,
		getInstalledVersion: () => '1.1.2',
		fetchImpl,
		existsSyncImpl: () => true,
		restartStore,
	});
	const outcome = await installer.install({ version: '1.1.3' });
	assert.equal(outcome.ok, false);
	assert.equal(outcome.code, 'incompatible-version');
	assert.equal(outcome.restored, true);
	assert.equal(restartStore.get(), null);
	assert.deepEqual(calls, [
		['remove', 'spig-dsh-supervisor'],
		['install', assetUrl],
		['install', previousSource],
	]);
});

test('createVersionInstaller skips removeBundle when previous local tarball is missing or preflight fails', async () => {
	const assetUrl = 'https://github.com/spigknot/spig-dsh-supervisor/releases/download/setup-v1.5.3/spig-dsh-supervisor-1.1.3.tgz';
	let headStatus = 503;
	const ops = [];
	const fetchImpl = async (_url, init) => {
		if (init?.method === 'HEAD') return { ok: headStatus >= 200 && headStatus < 300, status: headStatus };
		return {
			ok: true,
			status: 200,
			async json() {
				return [{
					tag_name: 'setup-v1.5.3',
					assets: [{ name: 'spig-dsh-supervisor-1.1.3.tgz', browser_download_url: assetUrl }],
				}];
			},
		};
	};
	const pm = {
		async listBundles() {
			return [{ name: 'spig-dsh-supervisor', version: '1.1.2', installed: true, enabled: true, removable: true, source: 'file:C:/gone/old.tgz' }];
		},
		async removeBundle() { ops.push('remove'); return { application: 'applied' }; },
		async installBundle(spec) { ops.push(['install', spec]); return { changed: true, application: 'restart-required', restartReason: 'package-moved' }; },
	};
	const checker = createVersionChecker({ getInstalledVersion: () => '1.1.2', fetchImpl, restartStore: memRestartStore() });
	const installer = createVersionInstaller({
		versionChecker: checker,
		getPluginManager: () => pm,
		getInstalledVersion: () => '1.1.2',
		fetchImpl,
		existsSyncImpl: () => false,
		restartStore: memRestartStore(),
	});
	const failedPreflight = await installer.install({ version: '1.1.3' });
	assert.equal(failedPreflight.ok, false);
	assert.equal(failedPreflight.code, 'download-unavailable');
	assert.deepEqual(ops, []);

	headStatus = 200;
	const directOk = await installer.install({ version: '1.1.3' });
	assert.equal(directOk.ok, true);
	assert.equal(directOk.value.application, 'restart-required');
	assert.deepEqual(ops, [['install', assetUrl]]);
});
