import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { dirname, join, isAbsolute } from 'node:path';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { run } from './setup.mjs';
import { windows } from './windows.mjs';

const [mode, extras] = process.argv.slice(2);
const env = process.env;
const exec = async (file, args, options) => {
  const result = await promisify(execFile)(file, args, {
    windowsHide: true, timeout: 60000, maxBuffer: 8 * 1024 * 1024, ...options,
  });
  return result.stdout;
};
let step = 'Verificando o Windows';
const report = text => { step = text; console.log('STEP ' + text); };
try {
  if (process.argv.length !== 4 || !['local', 'lan'].includes(mode) || !['basic', 'toolkit'].includes(extras)) {
    throw new Error('Opções de instalação inválidas. Abra o assistente.');
  }
  if (process.platform !== 'win32' || !env.SPIG_SHORTCUT || !isAbsolute(env.SPIG_SHORTCUT) || env.DSH_PROFILE || env.DSH_PROFILE_DIR) {
    throw new Error('Execute o assistente pelo Explorador do Windows, fora de uma sessão do DSH.');
  }
  const home = env.DSH_HOME || join(homedir(), '.dsh');
  if (!isAbsolute(home)) throw new Error('DSH_HOME deve ser um caminho absoluto.');
  const roots = [join(env.LOCALAPPDATA, 'Programs'), env.ProgramFiles, env['ProgramFiles(x86)']]
    .filter(Boolean).map(root => join(root, 'DeepSeek Harness'));
  const desktop = roots.find(root => existsSync(join(root, 'DeepSeek Harness.exe'))) || roots[0];
  const io = windows({ home, desktop, packages: dirname(fileURLToPath(import.meta.url)), exec, report, shortcut: env.SPIG_SHORTCUT });
  report(step);
  await run(io, { lan: mode === 'lan', toolkit: extras === 'toolkit' });
} catch (error) {
  // Never forward captured CLI output, local paths or inherited credentials to the GUI.
  const message = error.constructor === Error && !error.code && !error.cmd && !/[\r\n]/.test(error.message)
    ? error.message : `${step} Falha na operação. Verifique a internet e as permissões do usuário.`;
  console.log('ERROR ' + message);
  process.exitCode = 1;
}
