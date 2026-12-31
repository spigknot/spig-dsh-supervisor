import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

test('Toolkit installation also uses LAN + Tailscale; no opening on failed readiness', async t => {
  const { run } = await import('../installer/setup.mjs');
  const { log, io } = fixture(t);
  io.health = async () => false;
  await assert.rejects(run(io, { toolkit: true }), /3080/);
  assert.deepEqual(log, ['check', 'desktop', 'spig-dsh-supervisor', 'spig-dsh-toolkit', 'stage', 'lan-tailscale']);
});

function previousSetup(t, names = ['spig-dsh-supervisor']) {
  const f = fixture(t);
  const packages = join(f.dir, 'Spig', 'DSH Setup', 'packages');
  const previous = join(packages, 'a'.repeat(32));
  f.io.packages = join(packages, 'b'.repeat(32));
  mkdirSync(previous, { recursive:true });
  const manifest = { dependencies:{}, dsh:{profile:{bundles:['other-plugin', ...names]}} };
  populate(f.profile, previous, names, manifest);
  f.io.check = async () => 'repair';
  return {...f, previous, manifest};
}

function populate(profile, previous, names, manifest) {
  for (const name of names) {
    const path = join(profile, 'node_modules', name);
    mkdirSync(path, { recursive:true });
    const archive = join(previous, name + '.tgz');
    writeFileSync(archive, 'fixture');
    manifest.dependencies[name] = 'file:' + archive.replaceAll('\\', '/');
    writeFileSync(join(path,'package.json'), JSON.stringify({ name, version:name === 'spig-dsh-supervisor' ? '1.1.3' : '2.6.0-rc.11', engines:{dsh:'0.3.0-rc.5'},
      ...(name === 'spig-dsh-toolkit' && { dsh:{bundle:{patch:['./cordis.patch.yml','./subagent-presets.patch.yml']}} }) }));
    if (name === 'spig-dsh-toolkit') writeFileSync(join(path,'subagent-presets.patch.yml'), 'fixture');
    for (const file of ['lib/index.js','lib/client.js','cordis.patch.yml','src/startup.js','src/store.js','src/versions.js','src/client/restart-policy.js', 'autostart/dsh-navegador.mjs','autostart/dsh-autostart/install-supervisor.ps1','autostart/dsh-autostart/supervisor-control.ps1']) {
      mkdirSync(join(path, file, '..'), {recursive:true});
      writeFileSync(join(path, file), 'fixture');
    }
  }
  writeFileSync(join(profile,'package.json'), JSON.stringify(manifest));
}

test('reinstall after Desktop removal preserves Setup bundles, profile and Toolkit even when unchecked', async t => {
  const {run} = await import('../installer/setup.mjs');
  const {io, profile, log, manifest} = previousSetup(t, ['spig-dsh-supervisor','spig-dsh-toolkit']);
  writeFileSync(join(profile,'cordis.patch.yml'), 'keep this');
  await run(io, { toolkit:false });
  assert.deepEqual(log, ['desktop','stage','lan-tailscale','open']);
  assert.deepEqual(JSON.parse(readFileSync(join(profile,'package.json'))), manifest);
  assert.equal(readFileSync(join(profile,'cordis.patch.yml'),'utf8'),'keep this');
});

test('upgrade only stopped Setup-owned bundles from every released pair', async t => {
  const { run } = await import('../installer/setup.mjs');
  for (const [oldSupervisor, oldToolkit] of [['1.0.0','2.4.0-rc.1'], ['1.1.0','2.5.0-rc.1'], ['1.1.1','2.5.0-rc.3'], ['1.1.2','2.5.0-rc.3']]) for (const active of [false, true]) {
    const { io, profile, log, manifest } = previousSetup(t, ['spig-dsh-supervisor', 'spig-dsh-toolkit']);
    const bundled = name => join(profile,'node_modules',name,'package.json');
    for (const [name,version] of [['spig-dsh-supervisor',oldSupervisor], ['spig-dsh-toolkit',oldToolkit]]) {
      writeFileSync(bundled(name), JSON.stringify({name,version}));
    }
    if (active) {
      io.check = async () => 'running';
      await assert.rejects(run(io, { toolkit: true }), /Pare/);
      assert.deepEqual(log, []);
    } else {
      await run(io, { toolkit: false });
      assert.deepEqual(log, ['desktop','spig-dsh-supervisor','spig-dsh-toolkit','stage','lan-tailscale','open']);
      assert.deepEqual(JSON.parse(readFileSync(join(profile,'package.json'))).dsh, manifest.dsh);
      assert.equal(JSON.parse(readFileSync(bundled('spig-dsh-toolkit'))).version, '2.6.0-rc.11');
    }
  }
});

test('repair restores an incomplete managed Supervisor instead of executing a broken runtime', async t => {
  const {run} = await import('../installer/setup.mjs');
  const {io, profile, log, manifest} = previousSetup(t);
  const module = join(profile,'node_modules','spig-dsh-supervisor');
  io.install = async names => {
    log.push(...names);
    mkdirSync(join(module,'autostart','dsh-autostart'), {recursive:true});
    writeFileSync(join(module,'autostart','dsh-autostart','install-supervisor.ps1'),'fixture');
  };
  // A manifest with only the JS entries is not enough to start the service.
  writeFileSync(join(profile, 'package.json'), JSON.stringify(manifest));
  const original = join(module, 'autostart', 'dsh-autostart', 'install-supervisor.ps1');
  if (existsSync(original)) rmSync(original);
  await run(io, {});
  assert.deepEqual(log,['desktop','spig-dsh-supervisor','stage','lan-tailscale','open']);
});

test('never downgrade future managed plugins or accept stale CLI results', async t => {
  const { run } = await import('../installer/setup.mjs');
  for (const version of ['2.4.0-rc.1', undefined]) {
    const {io, profile, log} = previousSetup(t, ['spig-dsh-supervisor','spig-dsh-toolkit']);
    writeFileSync(join(profile,'node_modules','spig-dsh-toolkit','package.json'),
      JSON.stringify({ name:'spig-dsh-toolkit', version, engines:{dsh:'0.3.0-rc.5'} }));
    io.install = async names => log.push(...names);
    await assert.rejects(run(io, {toolkit:true}), /spig-dsh-toolkit/);
    assert.deepEqual(log, ['desktop','spig-dsh-toolkit']);
  }
  for (const [name, version, dsh] of [['spig-dsh-supervisor','9.9.9','0.4.0'], ['spig-dsh-supervisor','unknown','0.3.0-rc.5'], ['spig-dsh-toolkit','9.9.9','0.4.0']]) {
    const {io, profile, log} = previousSetup(t, ['spig-dsh-supervisor','spig-dsh-toolkit']);
    writeFileSync(join(profile,'node_modules',name,'package.json'), JSON.stringify({ name, version, engines:{dsh} }));
    io.latestToolkit = async () => null;
    await assert.rejects(run(io, {toolkit:true}), /mais novas/);
    assert.deepEqual(log, []);
  }
});

// Exact specs persisted by the real `dsh plugin add <release URL>` (0.3.0-rc.5).
const releaseUrl = (name, version, tag = 'v' + version) =>
  `https://github.com/spigknot/${name}/releases/download/${tag}/${name}-${version}.tgz`;

function updatedInDsh(t, versions) {
  const names = Object.keys(versions);
  const f = previousSetup(t, names);
  const meta = name => join(f.profile,'node_modules',name,'package.json');
  for (const [name, version] of Object.entries(versions)) {
    f.manifest.dependencies[name] = releaseUrl(name, version, name === 'spig-dsh-supervisor' ? 'setup-v1.5.3' : undefined);
    writeFileSync(meta(name), JSON.stringify({ ...JSON.parse(readFileSync(meta(name))), version }));
  }
  const save = () => writeFileSync(join(f.profile,'package.json'), JSON.stringify(f.manifest));
  save();
  f.version = name => JSON.parse(readFileSync(meta(name))).version;
  return { ...f, save };
}

test('plugins updated by the Install button in DSH are recognized, kept when current and updated when old', async t => {
  const { run } = await import('../installer/setup.mjs');
  const [supervisor, toolkit] = ['spig-dsh-supervisor', 'spig-dsh-toolkit'];

  const current = updatedInDsh(t, { [supervisor]:'1.1.3', [toolkit]:'2.6.0-rc.11' });
  current.io.latestToolkit = async (installed, complete) => {
    assert.deepEqual([installed, complete], ['2.6.0-rc.11', true]);
    return null;
  };
  await run(current.io, { toolkit:true });
  assert.deepEqual(current.log, ['desktop','stage','lan-tailscale','open']);
  assert.deepEqual(JSON.parse(readFileSync(join(current.profile,'package.json'))), current.manifest, 'the release source is preserved');

  const newer = updatedInDsh(t, { [supervisor]:'1.2.0' });
  await run(newer.io, {});
  assert.deepEqual(newer.log, ['desktop','stage','lan-tailscale','open']);
  assert.equal(newer.version(supervisor), '1.2.0', 'a newer Supervisor is not replaced by the bundled one');

  const old = updatedInDsh(t, { [supervisor]:'1.1.2', [toolkit]:'2.6.0-rc.10' });
  await run(old.io, { toolkit:true });
  assert.deepEqual(old.log, ['desktop',supervisor,toolkit,'stage','lan-tailscale','open']);
  assert.deepEqual([old.version(supervisor), old.version(toolkit)], ['1.1.3', '2.6.0-rc.11']);
});

test('a newer but damaged Supervisor and any other source or disabled bundle are still refused', async t => {
  const { run } = await import('../installer/setup.mjs');
  const name = 'spig-dsh-supervisor';
  const damaged = updatedInDsh(t, { [name]:'1.2.0' });
  rmSync(join(damaged.profile,'node_modules',name,'src/startup.js'));
  await assert.rejects(run(damaged.io, {}), /mais novas/);
  assert.deepEqual(damaged.log, []);

  const good = releaseUrl(name, '1.1.3');
  for (const spec of [
    good.replace('spigknot','other'), good.replace('https:','http:'), good.replace('github.com','github.com.evil.example'),
    good.replace('/releases/download/','/archive/'), good.replace('/v1.1.3/','/../'), good.replace('/v1.1.3/','/v1.1.3/x/'),
    good + '?x=1', good.replace('-1.1.3.tgz','-custom.tgz'), releaseUrl('spig-dsh-toolkit','2.6.0'), 'link:D:/checkout', 'github:spigknot/' + name, '1.1.3',
  ]) {
    const f = updatedInDsh(t, { [name]:'1.1.3' });
    f.manifest.dependencies[name] = spec;
    f.save();
    await assert.rejects(run(f.io, {}), /manual/, spec);
    assert.deepEqual(f.log, []);
  }
  const disabled = updatedInDsh(t, { [name]:'1.1.3' });
  disabled.manifest.dsh.profile.bundles = ['other-plugin'];
  disabled.save();
  await assert.rejects(run(disabled.io, {}), /desativado/);
});

test('checking the Toolkit updates a stopped install; unchecking keeps it; a running Web is never swapped', async t => {
  const { run } = await import('../installer/setup.mjs');
  const names = ['spig-dsh-supervisor','spig-dsh-toolkit'];
  const outdated = () => {
    const f = previousSetup(t, names);
    const manifest = join(f.profile,'node_modules','spig-dsh-toolkit','package.json');
    writeFileSync(manifest, readFileSync(manifest,'utf8').replace('2.6.0-rc.11','2.5.0-rc.3'));
    f.version = () => JSON.parse(readFileSync(manifest)).version;
    return f;
  };
  const updated = outdated();
  await run(updated.io, { toolkit:true });
  assert.deepEqual(updated.log, ['desktop','spig-dsh-toolkit','stage','lan-tailscale','open']);
  assert.equal(updated.version(), '2.6.0-rc.11');

  const kept = outdated();
  kept.io.latestToolkit = async () => assert.fail('unchecked must not query GitHub');
  await run(kept.io, { toolkit:false });
  assert.deepEqual(kept.log, ['desktop','stage','lan-tailscale','open']);
  assert.equal(kept.version(), '2.5.0-rc.3');

  const running = outdated();
  running.io.check = async () => 'running';
  await assert.rejects(run(running.io, { toolkit:true }), /2\.6\.0-rc\.11.*Pare.*desmarque/);
  assert.deepEqual(running.log, []);

  const current = previousSetup(t, names);
  current.io.check = async () => 'running';
  current.io.latestToolkit = async () => null;
  await run(current.io, { toolkit:true });
  assert.deepEqual(current.log, ['desktop','open']);
});

test('repair refuses a failed reinstall even when the old module directory still exists', async t => {
  const {run} = await import('../installer/setup.mjs');
  const {io,previous,log} = previousSetup(t);
  rmSync(join(previous, 'spig-dsh-supervisor.tgz'));
  io.install = async () => {};
  await assert.rejects(run(io, {}), /spig-dsh-supervisor/);
  assert.deepEqual(log, ['desktop']);
});

test('reject existing or unverified Web bundles before task registration', async t => {
  const { run } = await import('../installer/setup.mjs');
  const { io, profile, log } = fixture(t);
  mkdirSync(profile, {recursive:true});
  const manifest = join(profile, 'package.json');
  writeFileSync(manifest, JSON.stringify({ dependencies: { 'spig-dsh-supervisor': 'link:custom' } }));
  await assert.rejects(run(io, {}), /perfil Web/);
  assert.equal(log.includes('desktop'), false);
  writeFileSync(manifest, '{}');
  io.install = async () => {};
  await assert.rejects(run(io, {}), /spig-dsh-supervisor/);
  assert.equal(log.includes('stage'), false);
});

// Run the real preflight logic with a fake Scheduler and no network queries.
// Never execute the action, call a real Scheduler cmdlet or use a live listener.
async function inspectFixture(t, patch = '', busy = false) {
  const { windows } = await import('../installer/windows.mjs');
  const { execFileSync } = await import('node:child_process');
  const { dir } = fixture(t);
  const io = windows({home:dir, desktop:join(dir,'Desktop'), packages:dir, exec:async (ps, args, options) => {
    assert.equal(args.at(-2), '-Command');
    const code = args.at(-1).replace('[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()', busy ? '@([pscustomobject]@{Port=3080})' : '@()');
    assert.doesNotMatch(code, /GetActiveTcpListeners|(?:Start|Stop|Register|Unregister)-ScheduledTask/i);
    const script = String.raw`
$ErrorActionPreference='Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$state = Join-Path $env:FIXTURE_DIR 'plugins\spig-dsh-supervisor\autostart'
$stage = Join-Path $state 'runtime\dsh-autostart'
$runner = Join-Path $state 'run\dsh-web-launcher-hidden.vbs'
$launcher = Join-Path $stage 'dsh-web-launcher.ps1'
$desktop = Join-Path $env:FIXTURE_DIR 'Desktop'
$node = Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe'
$taskArgs = '//B //Nologo "{0}" -File "{1}" -Port 3080 -StateDir "{2}" -BindMode lan-tailscale -DshUserProfile "{3}" -DshHome "{4}" -DshInstallDir "{5}" -NodePath "{6}"' -f $runner,$launcher,$state,$env:USERPROFILE,$env:FIXTURE_DIR,$desktop,$node
$action = @{ Execute=(Join-Path $env:SystemRoot 'System32\wscript.exe'); WorkingDirectory=$stage; Arguments=$taskArgs }
$fixtureTask = @{TaskName='DSH Browser Supervisor'; TaskPath='\'; State='Ready'; Principal=@{UserId=$identity.Name; LogonType='Interactive'; RunLevel='Limited'}; Actions=@($action)}
function Get-ScheduledTask { $fixtureTask }
function Export-ScheduledTask { '<Task><Principals><Principal><UserId>' + $identity.User.Value + '</UserId></Principal></Principals></Task>' }
function Get-NetTCPConnection { throw 'not expected' }
function Get-CimInstance { throw 'not expected' }
function Test-Path { return $true }
${patch}
${code}`;
    try { return execFileSync(ps, [...args.slice(0,-1),script], {
      env: {...process.env, ...options?.env, FIXTURE_DIR:dir}, windowsHide:true, encoding:'utf8',timeout:12000,stdio:'pipe',
    }); } catch (err) { throw Object.assign(new Error('fixture refused'), {code: err.status}); }
  }});
  return io.check();
}

test('Windows: same-user logon task left after uninstall permits repair, not arbitrary tasks', {skip:process.platform !== 'win32'}, async t => {
  assert.equal(await inspectFixture(t), 'repair');
  assert.equal(await inspectFixture(t, '$fixtureTask.Principal.UserId=$env:USERNAME'), 'repair');
  for (const mutation of [
    "$fixtureTask.Principal.UserId='S-1-5-18'", "$fixtureTask.Principal.RunLevel='Highest'",
    "$action.Arguments += ' -Port 3080'", "$action.WorkingDirectory='C:\\other'",
    "$action.Execute='C:\\other.exe'", "$action.Arguments=$action.Arguments.Replace('lan-tailscale','loopback')",
    "$action.Arguments=$action.Arguments.Replace('dsh-web-launcher.ps1','foreign.ps1')",
    "$fixtureTask.Actions=@($action,$action)",
  ]) await assert.rejects(inspectFixture(t,mutation), /tarefa/);
});

test('Windows: if 3080 comes back during Desktop installation, do not replace a live task', {skip:process.platform !== 'win32'}, async t => {
  const active = String.raw`
$fixtureTask.State='Running'
$fixtureListeners = @([pscustomobject]@{LocalPort=3080;OwningProcess=1234;LocalAddress='0.0.0.0'})
function Get-NetTCPConnection { $fixtureListeners }
$wrapper = Join-Path $state 'runtime\dsh-navegador.mjs'
$created = [datetime]'2026-12-12T12:12:12Z'
function Get-Content { '{"pid":1234,"kind":"custom","startTimeUtc":"2026-12-12T12:12:12Z"}' }
function Get-CimInstance { @{Name='node.exe';ExecutablePath=$node;CommandLine=('"{0}" "{1}" --no-open' -f $node,$wrapper);CreationDate=$created} }
`;
  assert.equal(await inspectFixture(t,active,true), 'running');
  for (const change of ["$fixtureListeners[0].OwningProcess=5555", "$created=$created.AddMinutes(1)", "$wrapper='C:\\other.mjs'"]) {
    await assert.rejects(inspectFixture(t,active + change,true), /3080/);
  }
});

test('a second install only checks health and opens the existing supervised Web', async t => {
  const {run} = await import('../installer/setup.mjs');
  const {io,log} = previousSetup(t);
  io.check = async () => 'running';
  io.health = async () => { log.push('probe'); return true; };
  await run(io, {});
  assert.deepEqual(log,['desktop','probe','open']);
});

test('registration rechecks the task before any write and leaves recovered services alone', async t => {
  const {windows} = await import('../installer/windows.mjs');
  const {dir} = fixture(t);
  const calls = [];
  let state = 'repair';
  const io = windows({ home:dir, packages:dir, desktop:dir, exec: async (_,args) => {
    calls.push(args);
    return state;
  }});
  await io.register('lan-tailscale','repair');
  assert.equal(calls.length,2);
  assert.ok(calls[1].includes('-File'));
  state = 'running';
  await io.register('lan-tailscale','repair');
  assert.equal(calls.length,3);
  state = 'repair';
  await assert.rejects(io.register('lan-tailscale','fresh'), /tarefa mudou/);
  assert.equal(calls.length,4);
  state = 'fresh';
  await assert.rejects(io.register('lan-tailscale','repair'), /tarefa mudou/);
  assert.equal(calls.length,5);
});

test('Windows adapter uses staged installer and verifies owned status with a fake runner', async t => {
  const { windows } = await import('../installer/windows.mjs');
  const { dir } = fixture(t);
  const commands = [];
  const io = windows({ home:dir, desktop:join(dir,'Desktop'), packages:dir, exec: async (...args) => {
    commands.push(args);
    if (args[1].includes('-Command')) return 'fresh';
    return JSON.stringify({ supervisorRunning:true, dshRunning:true, webHealth:'ready', port:3080 });
  }});
  await io.check();
  assert.ok(commands[0][1].some(s => s.includes('Get-ScheduledTask |') && s.includes('TaskPath')),
    'an empty Scheduler root must not trigger a filtered CIM no-match error');
  await io.register('lan-tailscale');
  const [, args] = commands.at(-1);
  assert.ok(args.includes(join(dir, 'plugins','spig-dsh-supervisor','autostart','runtime','dsh-autostart','install-supervisor.ps1')));
  assert.equal(args[args.indexOf('-NodePath') + 1], process.execPath);
  assert.equal(args[args.indexOf('-BindMode') + 1], 'lan-tailscale');
  assert.equal(await io.health(), true);
  assert.ok(commands.at(-1)[1].includes('-ProbeHealth'));
});

test('stage consumes the plugin runtime; restart button defaults on without clobbering preferences', async t => {
  const { stage } = await import('../installer/windows.mjs');
  const { dir } = fixture(t);
  const root = join(dir, 'plugins','spig-dsh-supervisor');
  const settings = join(root, 'settings.json');
  await stage(dir, resolve('.'));
  assert.ok(existsSync(join(root,'autostart','runtime','manifest.json')));
  assert.equal(JSON.parse(readFileSync(settings)).settings.restartButton, true);
  writeFileSync(settings, 'custom');
  await stage(dir, resolve('.'));
  assert.equal(readFileSync(settings,'utf8'), 'custom');
});

test('pin downloads by digest and refuse changed bytes or a different Desktop', async t => {
  const { acquire, desktopVersion } = await import('../installer/windows.mjs');
  const {dir} = fixture(t);
  const dest = join(dir,'cached.exe');
  const fake = async () => new Response('abc');
  const hash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  await assert.rejects(acquire('https://example.org', dest, '0'.repeat(64), fake), /SHA-256/);
  assert.ok(!existsSync(dest));
  await acquire('https://example.org', dest, hash, fake);
  assert.equal(readFileSync(dest,'utf8'), 'abc');
  await assert.rejects(acquire('https://example.org', dest, '0'.repeat(64), fake), /SHA-256/);
  for (const wrong of ['0.2.2-rc.5', '0.3.0-rc.4', '0.3.0-rc.6', '0.3.0']) {
    assert.throws(() => desktopVersion(wrong), /0\.3\.0-rc\.5/);
  }
  desktopVersion('0.3.0-rc.5\r\n');
});

test('clean PC downloads Desktop, passes both archives to the bundled Web CLI, and creates a non-destructive shortcut', async t => {
  const { windows } = await import('../installer/windows.mjs');
  const {dir} = fixture(t);
  const calls = [];
  const desktop = join(dir,'DeepSeek Harness');
  const shortcut = join(dir,'DSH Web.url');
  const archive = join(dir, 'spig-dsh-toolkit.tgz');
  writeFileSync(archive, readFileSync('installer/vendor/spig-dsh-toolkit-2.6.0-rc.11.tgz'));
  const io = windows({ home:dir, packages:dir, desktop, shortcut,
    get: async (url, target, hash) => {
      assert.equal(url, 'https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-0.3.0-rc.5-win-x64.exe');
      assert.equal(hash, '1120cc9f3b0f3e115605cce5405c8786edacf31c406aa578e9baac1e51c0b83e');
      writeFileSync(target, 'fake');
    },
    exec: async (file, args, opts) => {
      calls.push({file,args,opts});
      if (args.includes('/S')) {
        mkdirSync(desktop); writeFileSync(join(desktop,'DeepSeek Harness.exe'),'');
      }
      return '0.3.0-rc.5';
    },
  });
  await io.prepare();
  await io.install(['spig-dsh-supervisor','spig-dsh-toolkit']);
  assert.ok(calls[0].args.includes('/S'));
  const cli = calls.at(-1);
  assert.equal(cli.file, join(desktop,'DeepSeek Harness.exe'));
  assert.deepEqual(cli.args.slice(2,6), ['plugin','--profile','web','add']);
  assert.equal(cli.args.filter(x=>x.endsWith('.tgz')).length, 2);
  assert.equal(cli.opts.env.ELECTRON_RUN_AS_NODE, '1');
  const count = calls.length;
  writeFileSync(archive, 'changed');
  await assert.rejects(io.install(['spig-dsh-toolkit']), /SHA-256/);
  rmSync(archive);
  await assert.rejects(io.install(['spig-dsh-toolkit']), /Toolkit/);
  assert.equal(calls.length, count, 'do not invoke the CLI for missing or altered embedded bytes');
  await io.finish();
  assert.match(readFileSync(shortcut, 'utf8'), /URL=http:\/\/127.0.0.1:3080\//);
  writeFileSync(shortcut, 'custom');
  await io.finish();
  assert.equal(readFileSync(shortcut, 'utf8'),'custom');
});

test('bootstrap refuses invalid modes without touching Windows or printing raw exceptions', async () => {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, ['installer/main.mjs', 'local', 'basic'], { encoding:'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stdout, /^ERROR Opções/);
  assert.equal(result.stderr, '');
});

test('registration is blocked on task, port, or missing VBScript and never skips ownership', async t => {
  const { windows } = await import('../installer/windows.mjs');
  const { dir } = fixture(t);
  for (const [code, message] of [[31,/tarefa/], [32,/3080/], [33,/VBScript/]]) {
    let calls = 0;
    const io = windows({ home:dir, desktop:dir, packages:dir, exec: async () => {
      calls++;
      throw Object.assign(new Error('raw output'), {code});
    }});
    await assert.rejects(io.register('lan-tailscale'), message);
    assert.equal(calls, 1);
  }
  const io = windows({ home:dir, desktop:dir, packages:dir, exec: async () => JSON.stringify({ supervisorRunning:true, dshRunning:true, port:3080, webHealth:'ready-collision' }) });
  assert.equal(await io.health(0), false);
});

test('released setup versions cannot be reused when the installer changes', async () => {
  const { checkVersion } = await import('../installer/version.mjs');
  assert.throws(() => checkVersion('1.0.0', ['setup-v1.0.0'], ['installer/windows.mjs']), /VERSION/);
  assert.throws(() => checkVersion('1.0.1', ['setup-v1.0.10'], ['installer/setup.mjs']), /VERSION/);
  checkVersion('1.1.0', ['setup-v1.0.10'], ['installer/setup.mjs']);
  checkVersion('1.0.0', ['setup-v1.0.0'], ['src/store.js', 'installer/README.md']);
  checkVersion('1.0.0', [], ['installer/windows.mjs']);
});

test('setup tags are annotated-version gates for automatic release', async () => {
  const { checkTag, tagVersion } = await import('../installer/version.mjs');
  assert.equal(tagVersion('setup-v1.4.0'), '1.4.0');
  checkTag('1.4.0', 'setup-v1.4.0', ['setup-v1.3.0']);
  checkTag('1.4.0', 'setup-v1.4.0', ['setup-v1.3.0', 'setup-v1.4.0']);
  assert.throws(() => tagVersion('1.4.0'), /setup-vX\.Y\.Z|cannot|Expected/);
  assert.throws(() => tagVersion('setup-v1.4'), /setup-vX\.Y\.Z/);
  assert.throws(() => checkTag('1.4.0', 'setup-v1.4.1', ['setup-v1.3.0']), /does not match/);
  assert.throws(() => checkTag('1.3.1', 'setup-v1.3.1', ['setup-v1.4.0']), /not newer/);
  assert.throws(() => checkTag('1.4.0', 'setup-v1.4.0', ['setup-v1.5.0']), /not newer/);
});

test('the Windows workflow builds and publishes the Setup when a setup-v tag arrives', () => {
  const workflow = readFileSync('.github/workflows/setup.yml', 'utf8');
  assert.match(workflow, /contents: write/);
  assert.match(workflow, /tags:\s*\n\s*- 'setup-v\*'/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /node installer\/version\.mjs --tag/);
  assert.match(workflow, /installer\/build\.ps1/);
  assert.match(workflow, /gh release create/);
  assert.match(workflow, /Spig-DSH-Setup\.exe\.sha256/);
  assert.match(workflow, /spig-dsh-supervisor-\*\.tgz/);
  assert.match(workflow, /releases\/download\/\$env:TAG/);
  assert.match(workflow, /curl\.exe -sSL -o NUL -w/);
  assert.match(readFileSync('UPDATE.md','utf8'), /setup-vX\.Y\.Z/);
});

test('standalone installer honors the actual packaged plugin contract', async () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const startup = await import('../src/startup.js');
  assert.equal(pkg.name, 'spig-dsh-supervisor');
  assert.equal(pkg.version, '1.1.3');
  assert.equal(pkg.engines.dsh, '0.3.0-rc.5');
  assert.match(pkg.peerDependencies['@deepseek-ai/dsh-home-paths'], /0\.3\.0-rc\.5/);
  assert.equal(startup.DEFAULT_TASK_NAME, 'DSH Browser Supervisor');
  assert.equal(startup.DEFAULT_HEALTH_URL, 'http://127.0.0.1:3080/__dsh_health');
  assert.ok(!pkg.files.includes('installer'));
  for (const rel of startup.AUTOSTART_RUNTIME_FILES) assert.ok(pkg.files.includes('autostart/' + rel));
  for (const rel of ['install-supervisor.ps1','supervisor-control.ps1']) {
    assert.ok(startup.AUTOSTART_RUNTIME_FILES.includes('dsh-autostart/' + rel));
  }
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'spig setup ç '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const profile = join(dir, 'profiles', 'web');
  const log = [];
  const io = {
    home: dir, desktop: join(dir, 'desktop'), packages: join(dir, 'packages', 'b'.repeat(32)),
    check: async () => { log.push('check'); return 'fresh'; },
    prepare: async () => log.push('desktop'),
    latestToolkit: async () => ({ version:'2.6.0-rc.11' }),
    install: async names => {
      log.push(...names);
      mkdirSync(io.packages, {recursive:true});
      const path = join(profile,'package.json');
      const manifest = existsSync(path) ? JSON.parse(readFileSync(path)) : {dependencies:{}, dsh:{profile:{bundles:[]}}};
      manifest.dsh.profile.bundles = [...new Set([...manifest.dsh.profile.bundles, ...names])];
      populate(profile, io.packages, names, manifest);
    },
    stage: async () => log.push('stage'),
    register: async mode => log.push(mode),
    health: async () => true,
    finish: async () => log.push('open'),
  };
  return { dir, profile, log, io };
}

test('fresh setup installs only the Web Supervisor and always enables LAN + Tailscale', async t => {
  const { run } = await import('../installer/setup.mjs');
  const { log, io } = fixture(t);
  await run(io, {});
  assert.deepEqual(log, ['check', 'desktop', 'spig-dsh-supervisor', 'stage', 'lan-tailscale', 'open']);
});
