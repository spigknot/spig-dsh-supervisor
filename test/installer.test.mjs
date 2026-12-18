import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';

test('only explicit consent enables LAN and Toolkit; no opening on failed readiness', async t => {
  const { run } = await import('../installer/setup.mjs');
  const { log, io } = fixture(t);
  io.health = async () => false;
  await assert.rejects(run(io, { lan: true, toolkit: true }), /3080/);
  assert.deepEqual(log, ['check', 'desktop', 'spig-dsh-supervisor', 'spig-dsh-toolkit', 'stage', 'lan-tailscale']);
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

test('Windows adapter uses staged installer and verifies owned status with a fake runner', async t => {
  const { windows } = await import('../installer/windows.mjs');
  const { dir } = fixture(t);
  const commands = [];
  const io = windows({ home:dir, desktop:join(dir,'Desktop'), packages:dir, exec: async (...args) => {
    commands.push(args);
    return JSON.stringify({ supervisorRunning:true, dshRunning:true, webHealth:'ready', port:3080 });
  }});
  await io.check();
  assert.ok(commands[0][1].some(s => s.includes('Get-ScheduledTask |') && s.includes('TaskPath')),
    'an empty Scheduler root must not trigger a filtered CIM no-match error');
  await io.register('loopback');
  const [, args] = commands.at(-1);
  assert.ok(args.includes(join(dir, 'plugins','spig-dsh-supervisor','autostart','runtime','dsh-autostart','install-supervisor.ps1')));
  assert.equal(args[args.indexOf('-NodePath') + 1], process.execPath);
  assert.equal(args[args.indexOf('-BindMode') + 1], 'loopback');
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
  assert.throws(() => desktopVersion('0.3.0-rc.4'), /0.2.2-rc.5/);
  desktopVersion('0.2.2-rc.5');
});

test('clean PC downloads Desktop, passes both archives to the bundled Web CLI, and creates a non-destructive shortcut', async t => {
  const { windows } = await import('../installer/windows.mjs');
  const {dir} = fixture(t);
  const calls = [];
  const desktop = join(dir,'DeepSeek Harness');
  const shortcut = join(dir,'DSH Web.url');
  const io = windows({ home:dir, packages:dir, desktop, shortcut,
    get: async (url, target, hash) => {
      assert.match(url, /^https:\/\/(download.deepseek.com|codeload.github.com)\//);
      assert.match(hash, /^[a-f0-9]{64}$/);
      writeFileSync(target, 'fake');
    },
    exec: async (file, args, opts) => {
      calls.push({file,args,opts});
      if (args.includes('/S')) {
        mkdirSync(desktop); writeFileSync(join(desktop,'DeepSeek Harness.exe'),'');
      }
      return '0.2.2-rc.5';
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
  await io.finish();
  assert.match(readFileSync(shortcut, 'utf8'), /URL=http:\/\/127.0.0.1:3080\//);
  writeFileSync(shortcut, 'custom');
  await io.finish();
  assert.equal(readFileSync(shortcut, 'utf8'),'custom');
});

test('bootstrap refuses invalid modes without touching Windows or printing raw exceptions', async () => {
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, ['installer/main.mjs', 'lan', 'true'], { encoding:'utf8' });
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
    await assert.rejects(io.register('loopback'), message);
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

test('standalone installer honors the actual packaged plugin contract', async () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const startup = await import('../src/startup.js');
  assert.equal(pkg.name, 'spig-dsh-supervisor');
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
    home: dir, desktop: join(dir, 'desktop'), packages: join(dir, 'packages'),
    check: async () => log.push('check'),
    prepare: async () => log.push('desktop'),
    install: async names => {
      log.push(...names);
      for (const name of names) mkdirSync(join(profile, 'node_modules', name), { recursive: true });
      writeFileSync(join(profile, 'package.json'), JSON.stringify({ dsh: { profile: { bundles: names } } }));
    },
    stage: async () => log.push('stage'),
    register: async mode => log.push(mode),
    health: async () => true,
    finish: async () => log.push('open'),
  };
  return { dir, profile, log, io };
}

test('fresh setup installs only the Web Supervisor and defaults to local access', async t => {
  const { run } = await import('../installer/setup.mjs');
  const { log, io } = fixture(t);
  await run(io, {});
  assert.deepEqual(log, ['check', 'desktop', 'spig-dsh-supervisor', 'stage', 'loopback', 'open']);
});
