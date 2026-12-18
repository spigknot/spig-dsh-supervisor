import { join } from 'node:path';
import { existsSync, createReadStream, createWriteStream } from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const version = '0.2.2-rc.5';
const desktopUrl = `https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-${version}-win-x64.exe`;
const desktopHash = '6482e4cab56c389c9dfa643a8e1dbc8c051d8e73944c6fca4a649234de4a5a2d';
const toolkitUrl = 'https://codeload.github.com/spigknot/spig-dsh-toolkit/tar.gz/f6084cbaeebf0d3490b2a16e9768194a0152bf8c';
const toolkitHash = '83b67c19d8e0447ec1259655a520acef952b5f7bac9e22673a7ea90d5b63814c';

export function desktopVersion(actual) {
  if (actual.trim() !== version) throw new Error(`Este instalador requer DSH ${version}. Não alteramos a versão instalada. Use a instalação manual ou um Setup compatível.`);
}

export async function acquire(url, target, hash, download = fetch) {
  const temp = target + '.' + randomUUID();
  const cached = existsSync(target);
  try {
    if (!cached) {
      const response = await download(url, { signal: AbortSignal.timeout(900000), redirect: 'error' });
      if (!response.ok) throw new Error('Download indisponível.');
      await pipeline(response.body, createWriteStream(temp, { flags: 'wx' }));
    }
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(cached ? target : temp)) digest.update(chunk);
    if (digest.digest('hex') !== hash) throw new Error('SHA-256 diferente do esperado. Download recusado.');
    if (!cached) await rename(temp, target);
  } finally { if (!cached) await unlink(temp).catch(() => {}); }
}

export async function stage(home, root) {
  const module = name => import(pathToFileURL(join(root, 'src', name)).href);
  const { syncAutostartRuntime } = await module('startup.js');
  const { SupervisorStore } = await module('store.js');
  const base = join(home, 'plugins', 'spig-dsh-supervisor');
  syncAutostartRuntime({ runtimeDir: join(base, 'autostart', 'runtime') });
  const filePath = join(base, 'settings.json');
  if (!existsSync(filePath)) await new SupervisorStore({ filePath }).update({ restartButton: true });
}

const preflight = `
$ErrorActionPreference='Stop'
if (Get-ScheduledTask | Where-Object { $_.TaskPath -eq '\\' -and $_.TaskName -eq 'DSH Browser Supervisor' }) { exit 31 }
if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 3080) { exit 32 }
if (!(Test-Path -LiteralPath "$env:SystemRoot\\System32\\wscript.exe") -or !(Test-Path 'Registry::HKEY_CLASSES_ROOT\\VBScript\\CLSID')) { exit 33 }
`;

export function windows({ home, desktop, packages, exec, shortcut, get = acquire, report = () => {} }) {
  const exe = join(desktop, 'DeepSeek Harness.exe');
  const cli = join(desktop, 'resources', 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  const dsh = args => exec(exe, ['--expose-internals', cli, ...args], {
    env: { ...process.env, DSH_HOME: home, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 900000,
  });
  const ps = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const base = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
  const state = join(home, 'plugins', 'spig-dsh-supervisor', 'autostart');
  const staged = join(state, 'runtime', 'dsh-autostart');
  async function check() {
    try { await exec(ps, [...base, '-Command', preflight]); }
    catch (err) {
      const reason = {
        31: 'A tarefa DSH Browser Supervisor já existe. Use o DSH Control ou as configurações do Supervisor.',
        32: 'A porta 3080 está ocupada. Libere a porta e tente novamente.',
        33: 'Ative o recurso opcional VBScript do Windows para a inicialização sem janela.',
      }[err.code];
      throw new Error(reason || 'Não foi possível verificar o Agendador de Tarefas e a porta 3080.');
    }
  }
  return {
    home, desktop, packages, check,
    async prepare() {
      if (!existsSync(exe)) {
        report(`Baixando e verificando o DeepSeek Harness ${version}…`);
        const installer = join(packages, `desktop-${version}.exe`);
        await get(desktopUrl, installer, desktopHash);
        report('Instalando o DeepSeek Harness…');
        try { await exec(installer, ['/S'], { timeout: 900000 }); }
        catch { throw new Error('O instalador oficial do Desktop não concluiu. Verifique as permissões e tente novamente.'); }
        await unlink(installer).catch(() => {});
      }
      report('Verificando a versão do Desktop…');
      let actual;
      try { actual = await dsh(['--version']); }
      catch { throw new Error('CLI do Desktop indisponível. Confira a instalação do DeepSeek Harness.'); }
      desktopVersion(actual);
    },
    async install(names) {
      if (names.includes('spig-dsh-toolkit')) {
        report('Baixando e verificando o Spig DSH Toolkit…');
        await get(toolkitUrl, join(packages, 'spig-dsh-toolkit.tgz'), toolkitHash);
      }
      report('Preparando perfil Web e instalando plugins…');
      const archives = names.map(name => join(packages, name + '.tgz'));
      try { await dsh(['plugin', '--profile', 'web', 'add', ...archives]); }
      catch { throw new Error('A CLI não concluiu a instalação dos plugins. Verifique a conexão com o npm e o perfil Web.'); }
    },
    async stage() {
      report('Verificando os arquivos de inicialização…');
      await stage(home, join(home, 'profiles', 'web', 'node_modules', 'spig-dsh-supervisor'));
    },
    async finish() {
      try { await writeFile(shortcut, '[InternetShortcut]\r\nURL=http://127.0.0.1:3080/\r\n', { flag:'wx' }); }
      catch (err) { if (err.code !== 'EEXIST') throw new Error('O DSH está pronto em http://127.0.0.1:3080/, mas não foi possível criar o atalho.'); }
    },
    async register(mode) {
      report('Configurando o início após o logon…');
      await check();
      try {
        await exec(ps, [...base, '-File', join(staged, 'install-supervisor.ps1'),
          '-Action', 'Install', '-StateDir', state, '-BindMode', mode,
          '-NodePath', process.execPath, '-DshInstallDir', desktop]);
      } catch { throw new Error('Falha ao registrar a tarefa. Confira o Agendador e as configurações do Supervisor.'); }
    },
    async health(timeout = 120000) {
      report('Aguardando a confirmação do Supervisor na porta 3080…');
      const deadline = Date.now() + timeout;
      do {
        try {
          const status = JSON.parse(await exec(ps, [...base, '-File', join(staged, 'supervisor-control.ps1'), '-Status', '-ProbeHealth']));
          if (status.webHealth === 'ready' && status.port === 3080 && status.supervisorRunning && status.dshRunning) return true;
        } catch { /* o primeiro processo pode ainda estar iniciando */ }
        if (Date.now() >= deadline) break;
        await wait(1500);
      } while (Date.now() < deadline);
      return false;
    },
  };
}
