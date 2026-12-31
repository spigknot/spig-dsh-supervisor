import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { compare, parse } from './toolkit.mjs';

const supervisor = 'spig-dsh-supervisor';
const toolkit = 'spig-dsh-toolkit';
const bundledSupervisor = '1.1.3';
function readProfile(file) {
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('Não foi possível ler o perfil Web. Verifique a instalação existente.'); }
}

// Setup 1.0/1.1 persisted file: dependencies under packages/<GUID>/<name>.tgz.
// The Install button of each plugin persists the URL of its own GitHub release.
// A matching name alone must never turn a manual checkout into a managed install.
function managedSource(io, profile, spec, name) {
  if (typeof spec !== 'string') return null;
  if (spec.startsWith('file:')) {
    const archive = resolve(profile, spec.slice(5));
    const id = relative(dirname(io.packages), dirname(archive));
    return /^[0-9a-f]{32}$/i.test(id) && basename(archive) === `${name}.tgz` ? { archive } : null;
  }
  const prefix = `https://github.com/spigknot/${name}/releases/download/`;
  const [tag, file, ...rest] = spec.startsWith(prefix) ? spec.slice(prefix.length).split('/') : [];
  const version = file?.startsWith(`${name}-`) && file.endsWith('.tgz') ? file.slice(name.length + 1, -4) : '';
  return /^\w[\w.-]*$/.test(tag) && !rest.length && parse(version) ? {} : null;
}

function bundleState(io, profile, current, name) {
  const spec = current.dependencies?.[name];
  const enabled = current.dsh?.profile?.bundles?.includes(name);
  const root = join(profile, 'node_modules', name);
  if (!spec && !enabled && !existsSync(root)) return 'absent';
  const source = managedSource(io, profile, spec, name);
  if (!source || !enabled) {
    throw new Error(`${name} no perfil Web é manual, está desativado ou não pôde ser identificado. Confira Plugins no DSH.`);
  }
  const pkg = readProfile(join(root, 'package.json'));
  if (pkg.name && pkg.name !== name) throw new Error(`Pacote inesperado no perfil Web: ${name}.`);
  // The Supervisor ships in this EXE; the Toolkit version is chosen at run time.
  // A Supervisor updated in DSH may be newer: keep it when usable, never replace it.
  let broken = 'incomplete';
  if (name === supervisor && pkg.version) {
    const order = parse(pkg.version) ? compare(pkg.version, bundledSupervisor) : 1;
    if (order < 0) return 'outdated';
    if (order > 0) broken = 'unsupported';
  }
  if (!parse(pkg.version) || pkg.engines?.dsh !== '0.3.0-rc.5') return broken;
  const required = ['lib/index.js', 'lib/client.js', ...[pkg.dsh?.bundle?.patch ?? 'cordis.patch.yml'].flat()];
  if (name === supervisor) {
    required.push('src/startup.js', 'src/store.js', 'src/versions.js', 'src/client/restart-policy.js',
      'autostart/dsh-autostart/install-supervisor.ps1', 'autostart/dsh-autostart/supervisor-control.ps1',
      'autostart/dsh-navegador.mjs', ...(pkg.files ?? []).filter(f => f.startsWith('autostart/')));
  }
  return pkg.name === name && (!source.archive || existsSync(source.archive)) && required.every(f => existsSync(join(root, f))) ? 'installed' : broken;
}

export async function run(io, options) {
  const task = await io.check();
  const profile = join(io.home, 'profiles', 'web');
  const file = join(profile, 'package.json');
  const current = readProfile(file);
  const states = new Map([supervisor, toolkit].map(name => [name, bundleState(io, profile, current, name)]));
  if (states.get(supervisor) === 'unsupported') {
    throw new Error(`O ${supervisor} instalado está incompleto ou requer outro DSH. Não substituímos versões desconhecidas ou mais novas que a ${bundledSupervisor}. Use um Setup mais recente.`);
  }
  const toolkitVersion = () => readProfile(join(profile, 'node_modules', toolkit, 'package.json')).version;
  const toolkitReady = states.get(toolkit) === 'installed';
  let release = null;
  // Unchecked keeps a working Toolkit as is; a broken one still needs a package.
  if (options.toolkit === true || !['absent', 'installed'].includes(states.get(toolkit))) {
    release = await io.latestToolkit(toolkitVersion(), toolkitReady);
    if (release) states.set(toolkit, 'outdated');
    else if (!toolkitReady) {
      throw new Error(`Não há pacote compatível para reparar o ${toolkit}. Não substituímos versões desconhecidas ou mais novas.`);
    }
  }
  const names = [supervisor];
  if (options.toolkit === true || states.get(toolkit) !== 'absent') names.push(toolkit);
  const missing = names.filter(name => states.get(name) !== 'installed');
  if (task === 'running' && missing.length) {
    if (toolkitReady && missing.length === 1 && missing[0] === toolkit) {
      throw new Error(`O Toolkit ${release.version} está disponível. Pare o DSH Web pela bandeja ou pelo DSH Control e execute o Setup novamente, ou desmarque o Toolkit para manter a versão atual.`);
    }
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
  if (release && toolkitVersion() !== release.version) throw new Error(`O DSH não ativou ${toolkit} ${release.version} no perfil Web.`);
  if (task === 'running') {
    io.report?.('O Supervisor já está em execução. Verificando o serviço sem reiniciá-lo…');
  } else {
    await io.stage();
    await io.register('lan-tailscale', task);
  }
  if (!await io.health()) throw new Error('O Supervisor não confirmou a porta 3080. Consulte o DSH Control.');
  await io.finish();
}
