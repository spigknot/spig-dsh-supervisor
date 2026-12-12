import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const scripts = fileURLToPath(new URL('../autostart/dsh-autostart/', import.meta.url));
const windows = { skip: process.platform !== 'win32' };
const quote = value => `'${value.replaceAll("'", "''")}'`;

function fixture(t) {
	const home = mkdtempSync(join(tmpdir(), 'spig-profile-recovery-'));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const profile = join(home, 'profiles', 'web');
	const state = join(home, 'plugins', 'spig-dsh-supervisor', 'autostart');
	const staged = join(state, 'runtime', 'dsh-autostart');
	const patch = join(profile, 'cordis.patch.yml');
	mkdirSync(profile, { recursive: true });
	mkdirSync(staged, { recursive: true });
	for (const name of ['dsh-web-launcher.ps1', 'profile-recovery.ps1']) {
		if (existsSync(join(scripts, name))) copyFileSync(join(scripts, name), join(staged, name));
	}
	return { home, profile, state, staged, patch };
}

function ps(f, script, args = []) {
	const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], {
		encoding: 'utf8', windowsHide: true, timeout: 15_000,
		env: { ...process.env, DSH_HOME: f.home, DSH_AUTOSTART_STATE_DIR: join(f.home, 'wrong') },
	});
	assert.ifError(result.error);
	assert.equal(result.status, 0, result.stderr || result.stdout);
	return result.stdout.trim();
}

function recoveryProbe(f, body) {
	const probe = join(f.home, 'probe.ps1');
	writeFileSync(probe, [
		"$ErrorActionPreference = 'Stop'",
		`. ${quote(join(f.staged, 'profile-recovery.ps1'))}`,
		`$paths = Get-ProfileRecoveryPaths ${quote(f.home)} ${quote(f.state)}`,
		body,
	].join('\n'));
	return JSON.parse(ps(f, probe));
}

test('only a stable verified boot snapshot is committed and an unchanged snapshot is not rotated', windows, t => {
	const f = fixture(t);
	const good = Buffer.from('# perfil com acentuacao\n[]\n');
	writeFileSync(f.patch, good);
	const result = recoveryProbe(f, `
		$sample = Get-ProfilePatchSample $paths
		[IO.File]::WriteAllText($paths.patch, '# edited after child start' + "\n[]")
		$changed = Save-ProfileCheckpoint $paths $sample.hash 'verified-boot'
		[IO.File]::WriteAllBytes($paths.patch, $sample.bytes)
		$saved = Save-ProfileCheckpoint $paths $sample.hash 'verified-boot'
		$again = Save-ProfileCheckpoint $paths $sample.hash 'verified-boot'
		[ordered]@{ changed=$changed; saved=$saved; again=$again; status=(Get-ProfileRecoveryStatus $paths) } | ConvertTo-Json -Depth 5 -Compress
	`);
	assert.equal(result.changed, 'changed');
	assert.equal(result.saved, 'saved');
	assert.equal(result.again, 'unchanged');
	assert.equal(result.status.checkpoint.source, 'verified-boot');
	const vault = join(f.state, 'backup', 'profile-web');
	const stored = JSON.parse(readFileSync(join(vault, 'latest.json'), 'utf8'));
	assert.deepEqual(Buffer.from(stored.contentBase64, 'base64'), good);
	assert.equal(existsSync(join(vault, 'previous.json')), false);
});

test('repairs only zero-filled profile from a checkpoint, preserves displaced bytes and prevents a second unconfirmed replacement', windows, t => {
	const f = fixture(t);
	const good = Buffer.from('# a working DSH profile\n[]\n');
	const original = Buffer.alloc(52_110);
	writeFileSync(f.patch, good);
	const result = recoveryProbe(f, `
		$good = Get-ProfilePatchSample $paths
		Save-ProfileCheckpoint $paths $good.hash 'verified-boot' | Out-Null
		[IO.File]::WriteAllBytes($paths.patch, [byte[]]::new(52110))
		$sample = Get-ProfilePatchSample $paths
		$deferred = Restore-ZeroedProfilePatch $paths $sample.hash { $false }
		$restored = Restore-ZeroedProfilePatch $paths $sample.hash { $true }
		$actual = [IO.File]::ReadAllBytes($paths.patch)
		[IO.File]::WriteAllBytes($paths.patch, [byte[]]::new(52110))
		$repeated = Restore-ZeroedProfilePatch $paths $sample.hash { $true }
		[ordered]@{ deferred=$deferred; restored=$restored; repeated=$repeated; actual=[Convert]::ToBase64String($actual); status=(Get-ProfileRecoveryStatus $paths) } | ConvertTo-Json -Depth 5 -Compress
	`);
	assert.equal(result.deferred, 'not-safe-to-repair');
	assert.equal(result.restored, 'restored-awaiting-boot');
	assert.equal(result.repeated, 'manual-required');
	assert.deepEqual(Buffer.from(result.actual, 'base64'), good);
	assert.deepEqual(readFileSync(f.patch), original);
	assert.equal(result.status.lastRestore.state, 'awaiting-boot');
	assert.match(result.status.lastRestore.displaced, /^cordis\.patch\.yml\.corrupt-supervisor-[a-f0-9]{32}$/);
	assert.deepEqual(readFileSync(join(f.profile, result.status.lastRestore.displaced)), original);
});

test('staged supervisor repairs the patch before spawning its web child', windows, t => {
	const f = fixture(t);
	const good = Buffer.from('# restored before trying to start DSH\n[]\n');
	writeFileSync(f.patch, good);
	recoveryProbe(f, `
		$sample = Get-ProfilePatchSample $paths
		Save-ProfileCheckpoint $paths $sample.hash 'verified-boot' | Out-Null
		[IO.File]::WriteAllBytes($paths.patch, [byte[]]::new(52110))
		@{} | ConvertTo-Json
	`);
	const launcher = join(f.staged, 'dsh-web-launcher.ps1');
	const probe = join(f.home, 'launch-test.ps1');
	writeFileSync(probe, [
		"$ErrorActionPreference = 'Stop'",
		`function global:Get-NetTCPConnection { return $null }`,
		`function global:netstat { }`,
		`function global:Start-Process { [IO.File]::WriteAllBytes(${quote(join(f.home, 'seen-at-spawn'))}, [IO.File]::ReadAllBytes(${quote(f.patch)})); return $null }`,
		`function global:Start-Sleep { [IO.File]::WriteAllText(${quote(join(f.state, 'run', 'pause.sentinel'))}, 'test') }`,
		`& ${quote(launcher)} -DshHome ${quote(f.home)} -StateDir ${quote(f.state)} -RestartDelay 1`,
		`exit $LASTEXITCODE`,
	].join('\n'));
	ps(f, probe);
	assert.ok(readFileSync(join(f.home, 'seen-at-spawn')).equals(good), 'DSH must see the restored bytes before spawn');
	assert.ok(readFileSync(f.patch).equals(good), 'restored YAML must remain active');
});

test('a proved boot confirms the pending restore even if its checkpoint was already saved', windows, t => {
	const f = fixture(t);
	writeFileSync(f.patch, '# booted successfully before corruption\n[]\n');
	const result = recoveryProbe(f, `
		$good = (Get-ProfilePatchSample $paths).hash
		Save-ProfileCheckpoint $paths $good 'verified-boot' | Out-Null
		[IO.File]::WriteAllBytes($paths.patch, [byte[]]::new(52110))
		$bad = (Get-ProfilePatchSample $paths).hash
		Restore-ZeroedProfilePatch $paths $bad { $true } | Out-Null
		$lock = Open-NewRecoveryLock $paths.writer
		try { $busy = Save-ProfileCheckpoint $paths $good 'verified-boot' } finally { $lock.Dispose() }
		Save-ProfileCheckpoint $paths $good 'successful-reload' | Out-Null
		$pending = (Get-ProfileRecoveryStatus $paths).lastRestore.state
		$boot = Save-ProfileCheckpoint $paths $good 'verified-boot'
		$verified = (Get-ProfileRecoveryStatus $paths).lastRestore.state
		[IO.File]::WriteAllBytes($paths.patch, [byte[]]::new(52110))
		$again = Restore-ZeroedProfilePatch $paths $bad { $true }
		@{ busy=$busy; pending=$pending; boot=$boot; verified=$verified; again=$again } | ConvertTo-Json -Compress
	`);
	assert.deepEqual(result, {
		busy: 'writer-busy', pending: 'awaiting-boot', boot: 'unchanged',
		verified: 'verified', again: 'restored-awaiting-boot',
	});
});

test('recovery falls back to a checksummed previous revision and never consumes a live writer lock', windows, t => {
	const f = fixture(t);
	const v1 = Buffer.from('# last good\n[]\n');
	writeFileSync(f.patch, v1);
	const result = recoveryProbe(f, `
		Save-ProfileCheckpoint $paths (Get-ProfilePatchSample $paths).hash 'verified-boot' | Out-Null
		[IO.File]::WriteAllText($paths.patch, '# newer healthy patch' + "\n[]")
		Save-ProfileCheckpoint $paths (Get-ProfilePatchSample $paths).hash 'successful-reload' | Out-Null
		[IO.File]::WriteAllText($paths.current, '{"version":1,"contentBase64":"broken"}')
		[IO.File]::WriteAllBytes($paths.patch, [byte[]]::new(52110))
		$sample = Get-ProfilePatchSample $paths
		[IO.File]::WriteAllText($paths.writer, 'other writer')
		$busy = Restore-ZeroedProfilePatch $paths $sample.hash { $true }
		$lock = [IO.File]::ReadAllText($paths.writer)
		[IO.File]::Delete($paths.writer)
		$restored = Restore-ZeroedProfilePatch $paths $sample.hash { $true }
		[ordered]@{ busy=$busy; lock=$lock; restored=$restored } | ConvertTo-Json -Compress
	`);
	assert.equal(result.busy, 'writer-busy');
	assert.equal(result.lock, 'other writer');
	assert.equal(result.restored, 'restored-awaiting-boot');
	assert.ok(readFileSync(f.patch).equals(v1));
});

test('an exited DSH writer does not block the next recovery, but its takeover claim is honored', windows, t => {
	const f = fixture(t);
	const good = Buffer.from('# backed up before Windows stopped\n[]\n');
	writeFileSync(f.patch, good);
	const result = recoveryProbe(f, `
		Save-ProfileCheckpoint $paths (Get-ProfilePatchSample $paths).hash 'verified-boot' | Out-Null
		[IO.File]::WriteAllBytes($paths.patch, [byte[]]::new(52110))
		$zero = Get-ProfilePatchSample $paths
		$record = [Text.Encoding]::ASCII.GetBytes("2147483647\n")
		[IO.File]::WriteAllBytes($paths.writer, $record)
		$claim = $paths.writer + '.takeover-' + (Get-RecoveryHash $record).Substring(0,16)
		[IO.File]::WriteAllText($claim, 'another takeover')
		$blocked = Restore-ZeroedProfilePatch $paths $zero.hash { $true }
		[IO.File]::Delete($claim)
		$recovered = Restore-ZeroedProfilePatch $paths $zero.hash { $true }
		@{ blocked=$blocked; recovered=$recovered; leftLock=(Test-Path -LiteralPath $paths.writer) } | ConvertTo-Json -Compress
	`);
	assert.equal(result.blocked, 'writer-busy');
	assert.equal(result.recovered, 'restored-awaiting-boot');
	assert.equal(result.leftLock, false);
	assert.ok(readFileSync(f.patch).equals(good));
});

test('a checkpoint is not restored through a junction in the backup store', windows, t => {
	const f = fixture(t);
	writeFileSync(f.patch, '[]\n');
	recoveryProbe(f, `
		Save-ProfileCheckpoint $paths (Get-ProfilePatchSample $paths).hash 'verified-boot' | Out-Null
		@{} | ConvertTo-Json
	`);
	const copy = join(f.home, 'other-state');
	mkdirSync(join(copy, 'autostart', 'backup'), { recursive: true });
	const actual = join(copy, 'autostart', 'backup', 'profile-web');
	mkdirSync(actual);
	copyFileSync(join(f.state, 'backup', 'profile-web', 'latest.json'), join(actual, 'latest.json'));
	// Keep the executable fixture in place: use a linked plugins parent in a second home.
	const aliased = join(f.home, 'aliased');
	mkdirSync(join(aliased, 'profiles', 'web'), { recursive: true });
	mkdirSync(join(aliased, 'plugins'));
	symlinkSync(copy, join(aliased, 'plugins', 'spig-dsh-supervisor'), 'junction');
	const patch = join(aliased, 'profiles', 'web', 'cordis.patch.yml');
	writeFileSync(patch, Buffer.alloc(52_110));
	const result = recoveryProbe(f, `
		$paths = Get-ProfileRecoveryPaths ${quote(aliased)} ${quote(join(aliased, 'plugins', 'spig-dsh-supervisor', 'autostart'))}
		$sample = Get-ProfilePatchSample $paths
		@{ sample=$sample.state; restore=(Restore-ZeroedProfilePatch $paths $sample.hash { $true }) } | ConvertTo-Json -Compress
	`);
	assert.equal(result.sample, 'unsafe-path');
	assert.equal(result.restore, 'not-safe-to-repair');
	assert.ok(readFileSync(patch).equals(Buffer.alloc(52_110)));
	assert.equal(existsSync(join(actual, 'last-restore.json')), false);
});

test('zeroed patch with no verified checkpoint stays intact despite historical backups', windows, t => {
	const f = fixture(t);
	const zeroed = Buffer.alloc(52_110);
	writeFileSync(f.patch, zeroed);
	writeFileSync(`${f.patch}.bak-vision`, '# old profile\n[]');
	const result = recoveryProbe(f, `
		$sample = Get-ProfilePatchSample $paths
		$result = Restore-ZeroedProfilePatch $paths $sample.hash { $true }
		@{ result=$result; status=(Get-ProfileRecoveryStatus $paths) } | ConvertTo-Json -Depth 5 -Compress
	`);
	assert.equal(result.result, 'no-verified-checkpoint');
	assert.equal(result.status.lastRestore, null);
	assert.ok(readFileSync(f.patch).equals(zeroed));
	assert.equal(existsSync(join(f.state, 'backup')), false);
});

test('Status only proves readiness for the tracked wrapper serving direct 200 ok', windows, async t => {
	const f = fixture(t);
	mkdirSync(join(f.state, 'run'));
	const started = '2026-11-29T22:24:00Z';
	const record = join(f.state, 'run', 'dsh-web.json');
	writeFileSync(record, JSON.stringify({ pid: 8124, startTimeUtc: started, kind: 'custom' }));
	let requests = 0;
	const replies = [[200, 'ok'], [200, 'not ok'], [204, ''], [302, '', { location: '/wrong' }], [503, 'private reason']];
	const server = createServer((req, res) => {
		const [status, body, headers] = replies[requests++] ?? [200, 'ok'];
		res.writeHead(status, headers);
		res.end(body);
	}).listen(0, '127.0.0.1');
	t.after(() => { server.closeAllConnections(); server.close(); });
	await once(server, 'listening');
	const { port } = server.address();
	const launcher = join(f.staged, 'dsh-web-launcher.ps1');
	const wrapper = join(f.state, 'runtime', 'dsh-navegador.mjs');
	const probe = join(f.home, 'probe-health.ps1');
	writeFileSync(probe, [
		"$ErrorActionPreference = 'Stop'",
		'$global:owner = 8124; $global:inventory = $true',
		`$global:command = ${quote(`node.exe "${wrapper}" --no-open`)}`,
		`function global:Get-CimInstance { return @{ Name='node.exe'; CreationDate=[datetime]'${started}'; CommandLine=$global:command } }`,
		`function global:Get-NetTCPConnection { if (-not $global:inventory) { throw 'fake inventory failure' }; return @{ OwningProcess=$global:owner; LocalAddress='127.0.0.1'; LocalPort=${port} } }`,
		`$opts = @{ Status=$true; ProbeHealth=$true; Port=${port}; StateDir=${quote(f.state)}; DshHome=${quote(f.home)} }`,
		`1..5 | ForEach-Object { & ${quote(launcher)} @opts }`,
		`$global:owner = 8125; & ${quote(launcher)} @opts`,
		`$global:inventory = $false; & ${quote(launcher)} @opts`,
		`$global:owner = 8124; $global:inventory = $true`,
		`$global:command = ${quote('node.exe "@deepseek-ai\\dsh\\lib\\bin.js" web')}`,
		`[IO.File]::WriteAllText(${quote(record)}, ${quote(JSON.stringify({ pid: 8124, startTimeUtc: started, kind: 'dsh' }))})`,
		`& ${quote(launcher)} @opts`,
		'exit $LASTEXITCODE',
	].join('\n'));
	const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', probe], {
		windowsHide: true, timeout: 15_000,
		env: { ...process.env, DSH_HOME: f.home },
	});
	let stdout = '', stderr = '';
	child.stdout.on('data', chunk => { stdout += chunk; });
	child.stderr.on('data', chunk => { stderr += chunk; });
	const [code] = await once(child, 'close');
	assert.equal(code, 0, stderr);
	const statuses = stdout.trim().split(/\r?\n/).map(JSON.parse);
	assert.deepEqual(statuses.map(status => status.webHealth), ['ready', 'not-ready', 'not-ready', 'not-ready', 'not-ready', 'not-ready', 'unknown', 'not-ready']);
	assert.match(statuses[4].healthDetail, /http=http-503/);
	assert.doesNotMatch(stdout, /private reason/);
	assert.equal(statuses.at(-1).dshRunning, false, 'browser mode must not adopt a direct Node web process');
	assert.equal(requests, 5);
});

test('offline Status identifies the 52,110-byte NUL boot blocker without changing the profile', windows, t => {
	const f = fixture(t);
	const original = Buffer.alloc(52_110);
	writeFileSync(f.patch, original);
	const status = JSON.parse(ps(f, join(f.staged, 'dsh-web-launcher.ps1'), ['-Status', '-StateDir', f.state, '-DshHome', f.home]));
	assert.equal(status.profileRecovery?.patchState, 'zero-filled');
	assert.equal(status.profileRecovery.checkpoint, null);
	assert.equal(status.dshRunning, false);
	assert.equal(status.healthOk, null);
	assert.equal(status.webHealth, 'not-probed');
	assert.equal(existsSync(join(f.state, 'backup')), false);
	assert.equal(existsSync(join(f.state, 'run')), false);
	assert.deepEqual(readFileSync(f.patch), original);
});
