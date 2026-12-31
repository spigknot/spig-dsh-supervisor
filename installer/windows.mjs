import { join } from 'node:path';
import { existsSync, createReadStream, createWriteStream } from 'node:fs';
import { rename, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { embedded, latestToolkit } from './toolkit.mjs';

const version = '0.3.0-rc.5';
const desktopUrl = `https://download.deepseek.com/dsh-desk/bin/win-x64/stable/deepseek-harness-${version}-win-x64.exe`;
const desktopHash = '1120cc9f3b0f3e115605cce5405c8786edacf31c406aa578e9baac1e51c0b83e';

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

// Match the full action emitted by install-supervisor.ps1, including on machines
// where the uninstaller removed the executable or the staged files are missing.
// Nothing from the registered command line is evaluated, executed or logged.
const preflight = String.raw`
$ErrorActionPreference='Stop'
$tasks = @(Get-ScheduledTask | Where-Object { $_.TaskPath -eq '\' -and $_.TaskName -eq 'DSH Browser Supervisor' })
$busy = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 3080
if (!(Test-Path -LiteralPath "$env:SystemRoot\System32\wscript.exe") -or !(Test-Path 'Registry::HKEY_CLASSES_ROOT\VBScript\CLSID')) { exit 33 }
if (!$tasks.Count) {
  if ($busy) { exit 32 }
  Write-Output 'fresh'
  exit 0
}
$task = $tasks[0]
if ($tasks.Count -ne 1 -or @($task.Actions).Count -ne 1 -or $task.State -notin @('Ready','Running') -or
    $task.Principal.LogonType -ne 'Interactive' -or $task.Principal.RunLevel -ne 'Limited') { exit 31 }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($task.Principal.UserId -notin @($identity.Name, $identity.User.Value)) {
  if ($task.Principal.UserId -ne ($identity.Name -split '\\')[-1]) { exit 31 }
  [xml]$definition = Export-ScheduledTask -TaskPath '\' -TaskName $task.TaskName -ErrorAction Stop
  $principals = @($definition.Task.Principals.Principal)
  if ($principals.Count -ne 1 -or [string]$principals[0].UserId -ne $identity.User.Value) { exit 31 }
}
$action = $task.Actions[0]
$state = Join-Path $env:DSH_HOME 'plugins\spig-dsh-supervisor\autostart'
$stage = Join-Path $state 'runtime\dsh-autostart'
$runner = Join-Path $state 'run\dsh-web-launcher-hidden.vbs'
$launcher = Join-Path $stage 'dsh-web-launcher.ps1'
if ($action.Execute -ne (Join-Path $env:SystemRoot 'System32\wscript.exe') -or $action.WorkingDirectory -ne $stage) { exit 31 }
$prefix = '//B //Nologo "{0}" -File "{1}" -Port 3080 -StateDir "{2}" -BindMode lan-tailscale -DshUserProfile "{3}" -DshHome "{4}" -DshInstallDir "{5}"' -f $runner,$launcher,$state,$env:USERPROFILE,$env:DSH_HOME,$env:SPIG_DESKTOP
$pattern = '\A' + [regex]::Escape($prefix) + ' -NodePath "([^"\r\n]+)"(?: -TailscalePath "([^"\r\n]+)")?\z'
if ($action.Arguments -notmatch $pattern) { exit 31 }
$node = $Matches[1]
$tailscale = $Matches[2]
if ($node -notin @($env:SPIG_NODE, "$env:ProgramFiles\nodejs\node.exe", "$env:LOCALAPPDATA\Programs\nodejs\node.exe", "$env:LOCALAPPDATA\Spig\DSH Setup\node-v24.24.0\node.exe")) { exit 31 }
if ($tailscale -and $tailscale -ne "$env:ProgramFiles\Tailscale\tailscale.exe" -and
    $tailscale -ne (Get-Command tailscale.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source) { exit 31 }
if ($busy) {
  # A previous supervisor may recover automatically while Desktop is installing.
  # Attribute the listener before even considering the running-instance path.
  try {
    if ($task.State -ne 'Running') { exit 32 }
    $record = Get-Content -LiteralPath (Join-Path $state 'run\dsh-web.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $owner = [int]$record.pid
    if ($record.kind -ne 'custom' -or $owner -le 0 -or !$record.startTimeUtc) { exit 32 }
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object LocalPort -eq 3080)
    if (!$listeners.Count -or '0.0.0.0' -notin $listeners.LocalAddress -or @($listeners | Where-Object OwningProcess -ne $owner).Count) { exit 32 }
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $owner" -ErrorAction Stop
    $created = [DateTimeOffset]::Parse([string]$record.startTimeUtc, [Globalization.CultureInfo]::InvariantCulture).UtcDateTime
    $wrapper = [regex]::Escape((Join-Path $state 'runtime\dsh-navegador.mjs'))
    if ($proc.Name -ne 'node.exe' -or $proc.ExecutablePath -ne $node -or !$proc.CreationDate -or
        [Math]::Abs((([datetime]$proc.CreationDate).ToUniversalTime() - $created).TotalSeconds) -gt 1 -or
        $proc.CommandLine -notmatch ('\A(?:"[^"\r\n]+"|\S+)\s+(?:"' + $wrapper + '"|' + $wrapper + ')\s+--no-open\s*\z')) { exit 32 }
  } catch { exit 32 }
  Write-Output 'running'
  exit 0
}
Write-Output 'repair'
`;

export function windows({ home, desktop, packages, exec, shortcut, get = acquire, download = fetch, report = () => {} }) {
  const toolkitArchive = join(packages, 'spig-dsh-toolkit.tgz');
  let toolkitHash = embedded.hash;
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
    try {
      const result = (await exec(ps, [...base, '-Command', preflight], {
        env: { ...process.env, DSH_HOME: home, SPIG_DESKTOP: desktop, SPIG_NODE: process.execPath },
      })).trim();
      if (!['fresh', 'repair', 'running'].includes(result)) throw new Error('Unexpected task inspection result');
      return result;
    } catch (err) {
      const reason = {
        31: 'A tarefa DSH Browser Supervisor não corresponde a esta instalação LAN + Tailscale ou a este usuário. Confira a tarefa e o perfil; nada foi substituído.',
        32: 'A porta 3080 está ocupada. Libere a porta e tente novamente.',
        33: 'Ative o recurso opcional VBScript do Windows para a inicialização sem janela.',
      }[err.code];
      throw new Error(reason || 'Não foi possível verificar o Agendador de Tarefas e a porta 3080.');
    }
  }
  return {
    home, desktop, packages, check, report,
    // Replaces the embedded archive in this run's package directory when a newer one is verified.
    async latestToolkit(installed, complete) {
      const release = await latestToolkit({ installed, complete, dsh: version, target: toolkitArchive, download, report });
      if (release) toolkitHash = release.hash;
      return release;
    },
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
        report('Verificando o pacote do Spig DSH Toolkit…');
        const hash = createHash('sha256');
        try {
          for await (const chunk of createReadStream(toolkitArchive)) hash.update(chunk);
        } catch { throw new Error('Pacote do Toolkit ausente ou ilegível. Abra novamente o instalador.'); }
        if (hash.digest('hex') !== toolkitHash) throw new Error('SHA-256 do Toolkit incorreto. Instalação interrompida.');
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
    async register(mode, expected = 'fresh') {
      report('Configurando o início após o logon…');
      const current = await check();
      if (current === 'running') {
        report('O Supervisor retomou o serviço. Mantendo a tarefa ativa…');
        return;
      }
      if (current !== expected) throw new Error('A tarefa mudou durante a instalação. Verifique o Agendador antes de tentar novamente.');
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
