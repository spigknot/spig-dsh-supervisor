import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const supervisor = 'spig-dsh-supervisor';
const toolkit = 'spig-dsh-toolkit';
function readProfile(file) {
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Error('Não foi possível ler o perfil Web. Verifique a instalação existente.'); }
}

export async function run(io, options) {
  await io.check();
  const profile = join(io.home, 'profiles', 'web');
  const file = join(profile, 'package.json');
  const current = readProfile(file);
  for (const name of [supervisor, toolkit]) {
    if (current.dependencies?.[name] || current.dsh?.profile?.bundles?.includes(name) || existsSync(join(profile, 'node_modules', name))) {
      throw new Error(`${name} já existe no perfil Web. Use Plugins e Configurações → Supervisor no DSH.`);
    }
  }
  await io.prepare();
  const names = [supervisor];
  if (options.toolkit === true) names.push(toolkit);
  await io.install(names);
  const installed = readProfile(file);
  for (const name of names) {
    if (!installed.dsh?.profile?.bundles?.includes(name) || !existsSync(join(profile, 'node_modules', name))) {
      throw new Error(`O DSH não ativou ${name} no perfil Web.`);
    }
  }
  await io.stage();
  await io.register(options.lan === true ? 'lan-tailscale' : 'loopback');
  if (!await io.health()) throw new Error('O Supervisor não confirmou a porta 3080. Consulte o DSH Control.');
  await io.finish();
}
