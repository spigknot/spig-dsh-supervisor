import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

const supervisor = 'spig-dsh-supervisor';
const toolkit = 'spig-dsh-toolkit';
function readProfile(file) {
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('Não foi possível ler o perfil Web. Verifique a instalação existente.'); }
}

// Setup 1.0/1.1 persisted file: dependencies under packages/<GUID>/<name>.tgz.
// A matching name alone must never turn a manual checkout into a managed install.
function bundleState(io, profile, current, name) {
  const spec = current.dependencies?.[name];
  const enabled = current.dsh?.profile?.bundles?.includes(name);
  const root = join(profile, 'node_modules', name);
  if (!spec && !enabled && !existsSync(root)) return 'absent';
  const file = typeof spec === 'string' && spec.startsWith('file:') ? spec.slice(5) : '';
  const archive = resolve(profile, file);
  const id = relative(dirname(io.packages), dirname(archive));
  if (!file || !/^[0-9a-f]{32}$/i.test(id) || basename(archive) !== `${name}.tgz` || !enabled) {
    throw new Error(`${name} no perfil Web é manual, está desativado ou não pôde ser identificado. Confira Plugins no DSH.`);
  }
  const pkg = readProfile(join(root, 'package.json'));
  if (pkg.name && pkg.name !== name) throw new Error(`Pacote inesperado no perfil Web: ${name}.`);
  const previous = name === supervisor ? ['1.0.0', '1.1.0', '1.1.1', '1.1.2'] : ['2.4.0-rc.1', '2.5.0-rc.1', '2.5.0-rc.3'];
  if (previous.includes(pkg.version)) return 'outdated';
  const expected = name === supervisor ? '1.1.3' : '2.5.0-rc.4';
  if (pkg.version && pkg.version !== expected) {
    throw new Error(`Versão não reconhecida de ${name}. Não substituímos versões desconhecidas ou mais novas.`);
  }
  if (pkg.version !== expected || pkg.engines?.dsh !== '0.3.0-rc.5') return 'incomplete';
  const required = ['lib/index.js', 'lib/client.js', 'cordis.patch.yml'];
  if (name === toolkit) required.push('subagent-presets.patch.yml');
  if (name === supervisor) {
    required.push('src/startup.js', 'src/store.js', 'src/versions.js', 'src/client/restart-policy.js',
      'autostart/dsh-autostart/install-supervisor.ps1', 'autostart/dsh-autostart/supervisor-control.ps1',
      'autostart/dsh-navegador.mjs', ...(pkg.files ?? []).filter(f => f.startsWith('autostart/')));
  }
  return pkg.name === name && existsSync(archive) && required.every(f => existsSync(join(root, f))) ? 'installed' : 'incomplete';
}

export async function run(io, options) {
  const task = await io.check();
  const profile = join(io.home, 'profiles', 'web');
  const file = join(profile, 'package.json');
  const current = readProfile(file);
  const states = new Map([supervisor, toolkit].map(name => [name, bundleState(io, profile, current, name)]));
  const names = [supervisor];
  if (options.toolkit === true || states.get(toolkit) !== 'absent') names.push(toolkit);
  const missing = names.filter(name => states.get(name) !== 'installed');
  if (task === 'running' && missing.length) {
    throw new Error('Pare o DSH Web pela bandeja ou pelo DSH Control antes de trocar os plugins e execute o Setup novamente.');
  }
  if (task === 'repair' || missing.length < names.length) io.report?.('Reinstalação detectada. Preservando o perfil Web e as preferências…');
  await io.prepare();
  if (missing.length) await io.install(missing);
  const installed = readProfile(file);
  for (const name of names) {
    if (bundleState(io, profile, installed, name) !== 'installed') {
      throw new Error(`O DSH não ativou ${name} no perfil Web.`);
    }
  }
  if (task === 'running') {
    io.report?.('O Supervisor já está em execução. Verificando o serviço sem reiniciá-lo…');
  } else {
    await io.stage();
    await io.register('lan-tailscale', task);
  }
  if (!await io.health()) throw new Error('O Supervisor não confirmou a porta 3080. Consulte o DSH Control.');
  await io.finish();
}
