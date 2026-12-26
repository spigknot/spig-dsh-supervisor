import { execFile, spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { LocalWeb } from './local-web-proxy.mjs';

// A tarefa roda na sessao interativa. No DSH 0.3 o seletor adaptativo ja faz
// parte do bundle e escolhe o backend nativo no loopback do Windows.

function readBindConfig(stateDir) {
  let raw;
  try {
    raw = readFileSync(join(stateDir, 'config.json'));
  } catch {
    return { present: false };
  }
  try {
    const cfg = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
    if (cfg?.bindMode === 'loopback' || cfg?.bindMode === 'lan-tailscale') {
      return { present: true, bindMode: cfg.bindMode };
    }
    return { present: true, invalid: true };
  } catch {
    return { present: true, invalid: true };
  }
}

function resolveStateDir() {
  return process.env.DSH_AUTOSTART_STATE_DIR?.trim()
    || fileURLToPath(new URL('..', import.meta.url));
}

function resolveBindMode() {
  const envMode = String(process.env.DSH_BIND_MODE || '').trim().toLowerCase();
  if (envMode === 'loopback' || envMode === 'lan-tailscale') return envMode;
  const stateDir = resolveStateDir();
  const found = readBindConfig(stateDir);
  if (found.bindMode) return found.bindMode;
  if (found.invalid) {
    throw new Error(`Invalid bindMode in ${join(stateDir, 'config.json')}: expected "loopback" or "lan-tailscale".`);
  }
  // Fresh/standalone runs default to loopback: never expose the LAN implicitly.
  // The installer writes an explicit config (loopback default, or preserved
  // lan-tailscale on v1 upgrades), so reaching this branch means no choice
  // was ever persisted.
  return 'loopback';
}

const TAILNET_HOSTS_FILE = 'tailnet-hosts.json';
const TAILNET_MAX_BUFFER = 16 * 1024 * 1024;
function cleanNameList(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(item => typeof item === 'string' && item.length > 0 && item.length < 256).slice(0, 64);
}
function persistTailnet(stateDir, peers, hostNames) {
  try {
    writeFileSync(join(stateDir, TAILNET_HOSTS_FILE), JSON.stringify({
      at: new Date().toISOString(), peers: peers.slice(0, 64), hostNames: hostNames.slice(0, 64),
    }));
  } catch {}
}

// Tailscale discovery stays asynchronous so a slow `tailscale status` never
// blocks the proxy event loop. Only one discovery runs at a time; results that
// arrive after shutdown are dropped, and tailnet-hosts.json is rewritten only
// when the stored peers/host names actually change.
export function createTailnetRefresher({
  proxy,
  stateDir,
  localHostNames,
  trace = () => {},
  execFileImpl = execFile,
  persistImpl = persistTailnet,
  persistedPeers = [],
  persistedHostNames = [],
}) {
  let tailnetFailures = 0;
  let tailnetLogged = false;
  let stopped = false;
  let inFlight = null;
  let savedPeers = cleanNameList(persistedPeers);
  let savedHostNames = cleanNameList(persistedHostNames);
  function persistIfChanged(peers, hostNames) {
    const nextPeers = cleanNameList(peers);
    const nextHostNames = cleanNameList(hostNames);
    if (JSON.stringify(nextPeers) === JSON.stringify(savedPeers) &&
        JSON.stringify(nextHostNames) === JSON.stringify(savedHostNames)) return;
    savedPeers = nextPeers;
    savedHostNames = nextHostNames;
    persistImpl(stateDir, nextPeers, nextHostNames);
  }
  // Don't serve stale tailnet peers forever: after 8 consecutive failed
  // discoveries (~2 min), drop back to the loopback identity until a discovery
  // succeeds again.
  function noteTailnetFailure() {
    tailnetFailures += 1;
    if (tailnetFailures === 8) {
      proxy.setTailnetPeers([]);
      proxy.setHostNames([...localHostNames]);
      persistIfChanged([], []);
    }
  }
  function refresh() {
    if (stopped) return Promise.resolve();
    if (inFlight) return inFlight.promise;
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    const token = { promise, resolve: () => resolve() };
    inFlight = token;
    const finish = () => {
      if (inFlight === token) inFlight = null;
      token.resolve();
    };
    const onResult = (error, stdout) => {
      try {
        if (stopped) return;
        if (error) { noteTailnetFailure(); return; }
        let self;
        try { self = JSON.parse(stdout); } catch { noteTailnetFailure(); return; }
        if (!self) { noteTailnetFailure(); return; }
        tailnetFailures = 0;
        const running = self.BackendState === 'Running';
        const selfIps = running ? (self.Self?.TailscaleIPs || []) : [];
        const peers = running ? Object.values(self.Peer || self.Peers || {}).flatMap(peer => peer.TailscaleIPs || []) : [];
        const dns = running ? self.Self?.DNSName?.replace(/\.$/, '') : '';
        const tailnetPeers = [...selfIps, ...peers];
        const tailnetNames = [...selfIps, ...(dns ? [dns, dns.split('.')[0]] : [])];
        proxy.setTailnetPeers(tailnetPeers);
        proxy.setHostNames([...localHostNames, ...tailnetNames]);
        persistIfChanged(tailnetPeers, tailnetNames);
        if (!tailnetLogged) {
          tailnetLogged = true;
          trace('tailnet refreshed');
        }
      } finally {
        finish();
      }
    };
    try {
      execFileImpl(process.env.DSH_TAILSCALE_PATH || 'tailscale', ['status', '--json'], {
        encoding: 'utf8', timeout: 3000, windowsHide: true, maxBuffer: TAILNET_MAX_BUFFER,
      }, onResult);
    } catch (error) {
      onResult(error);
    }
    return promise;
  }
  function stop() {
    stopped = true;
    if (inFlight) {
      const token = inFlight;
      inFlight = null;
      token.resolve();
    }
  }
  return { refresh, stop };
}

async function main() {
  const userProfile = process.env.DSH_USER_PROFILE || process.env.USERPROFILE;
  const localAppData = process.env.DSH_LOCALAPPDATA || process.env.LOCALAPPDATA ||
    (userProfile ? join(userProfile, 'AppData', 'Local') : '');
  if (!localAppData) throw new Error('Perfil do usuário DSH não configurado.');
  const install = process.env.DSH_INSTALL_DIR || join(localAppData, 'Programs', 'DeepSeek Harness');
  const cli = join(install, 'resources', 'app.asar', 'dsh', 'node_modules',
    '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  const address = 'http://127.0.0.1:3080/';
  const response = await fetch(address, { signal: AbortSignal.timeout(1000) }).catch(() => null);
  if (response?.ok && response.headers.get('x-dsh-local') === '1') {
    if (!process.argv.includes('--no-open')) openBrowser();
    process.exit(0);
  }

  const bindMode = resolveBindMode();
  const bindAddress = bindMode === 'lan-tailscale' ? '0.0.0.0' : '127.0.0.1';
  const computerName = String(process.env.COMPUTERNAME || '').trim().toLowerCase();
  const localHostNames = ['127.0.0.1', 'localhost', ...(computerName ? [computerName, `${computerName}.local`] : [])];
  const proxy = new LocalWeb(bindAddress, localHostNames);
  // Last-known Tailscale identity, persisted after each successful discovery.
  // Right after a restart the proxy binds port 3080 before `tailscale status`
  // answers, and in that window a tab opened on the Tailscale hostname (e.g.
  // taguai:3080) would be rejected with 400 until rediscovery finishes.
  // Pre-seeding closes that window; the live discovery below overwrites these
  // values within seconds, so a stale file never sticks.
  const tailnetStateDir = resolveStateDir();

  // Boot-phase tracing (append-only, best-effort): one line per milestone with
  // elapsed ms since wrapper start. Read with the launcher/hub/subscription
  // logs to split a slow boot into DSH-core vs proxy-vs-login phases.
  const bootT0 = Date.now();
  function traceEvent(message) {
    try {
      mkdirSync(join(tailnetStateDir, 'run'), { recursive: true });
      appendFileSync(
        join(tailnetStateDir, 'run', 'boot-trace.log'),
        `[+${Date.now() - bootT0}ms] ${message}\n`,
      );
    } catch {}
  }
  traceEvent('wrapper start');
  // Upstream stdout capture (capped, tokens redacted): DSH core boot logs are
  // otherwise discarded by this wrapper. One boot's worth of lines is enough
  // to see plugin-mount phases when diagnosing a slow boot.
  const CHILD_OUTPUT_FILE = 'child-output.log';
  const CHILD_OUTPUT_LINE_CAP = 120;
  let childOutputLines = 0;
  try {
    mkdirSync(join(tailnetStateDir, 'run'), { recursive: true });
    appendFileSync(
      join(tailnetStateDir, 'run', CHILD_OUTPUT_FILE),
      `===== boot ${new Date().toISOString()} =====\n`,
    );
  } catch {}
  function captureChildOutput(chunk) {
    if (childOutputLines >= CHILD_OUTPUT_LINE_CAP) return;
    try {
      const elapsed = Date.now() - bootT0;
      const safe = String(chunk)
        .replace(/([?&]token=)[^\s&]+/gi, '$1[redacted]')
        .replace(/(dsh-auth-[^;\s]+)/gi, 'dsh-auth-[redacted]');
      const lines = safe.split(/\r?\n/).slice(0, 20);
      mkdirSync(join(tailnetStateDir, 'run'), { recursive: true });
      appendFileSync(
        join(tailnetStateDir, 'run', CHILD_OUTPUT_FILE),
        lines.map((line) => `[+${elapsed}ms] ${line}`).join('\n') + '\n',
      );
      childOutputLines += lines.length;
    } catch {}
  }
  let persistedPeers = [];
  let persistedHostNames = [];
  try {
    const persisted = JSON.parse(readFileSync(join(tailnetStateDir, TAILNET_HOSTS_FILE), 'utf8'));
    persistedPeers = cleanNameList(persisted?.peers);
    persistedHostNames = cleanNameList(persisted?.hostNames);
    if (persistedPeers.length > 0 || persistedHostNames.length > 0) {
      proxy.setTailnetPeers(persistedPeers);
      proxy.setHostNames([...localHostNames, ...persistedHostNames]);
    }
  } catch {}
  let tailnetTimer;
  const tailnet = createTailnetRefresher({
    proxy,
    stateDir: tailnetStateDir,
    localHostNames,
    trace: traceEvent,
    persistedPeers,
    persistedHostNames,
  });
  function shutdownTailnet() {
    clearInterval(tailnetTimer);
    tailnetTimer = undefined;
    tailnet.stop();
  }
  const child = spawn(join(install, 'DeepSeek Harness.exe'), [
    '--expose-internals', cli, 'web',
    '--host', '127.0.0.1', '--port', '0', '--no-open',
  ], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true });
  const startup = setTimeout(() => fail('O DSH não informou o endereço inicial.'), 60000);
  let starting = true;
  let buffer = '';

  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8');
    stream.on('data', chunk => {
      captureChildOutput(chunk);
      if (!starting) return;
      if (buffer.length === 0) traceEvent('first child output');
      buffer = (buffer + chunk).slice(-8192);
      const match = buffer.match(/dsh web:\s+(http:\/\/127\.0\.0\.1:\d+\/[^\s]+)\s/);
      if (!match) return;
      starting = false;
      traceEvent('dsh web line received');
      proxy.open(match[1]).then(result => {
        if (!result.address) return fail('Não foi possível liberar a porta local 3080.');
        clearTimeout(startup);
        traceEvent(`proxy bound ${result.address}`);
        // Poll the loopback health endpoint until the upstream login warms up.
        // This timestamp splits "DSH core still booting" from "proxy waiting".
        let healthLogged = false;
        const healthStart = Date.now();
        const healthTimer = setInterval(async () => {
          if (healthLogged || Date.now() - healthStart > 300000) {
            clearInterval(healthTimer);
            return;
          }
          try {
            const res = await fetch('http://127.0.0.1:3080/__dsh_health', { signal: AbortSignal.timeout(2000) });
            if (res.ok) {
              healthLogged = true;
              clearInterval(healthTimer);
              traceEvent('first health 200');
            }
          } catch {}
        }, 1000);
        if (bindMode === 'lan-tailscale') {
          void tailnet.refresh();
          tailnetTimer = setInterval(() => { void tailnet.refresh(); }, 15000);
        }
        if (!process.argv.includes('--no-open')) openBrowser();
      }).catch(() => fail('O servidor local não pôde ser iniciado.'));
    });
  }
  child.on('error', error => fail(`O executável do DSH não pôde ser iniciado: ${error.message}`));
  child.on('exit', (code, signal) => {
    if (starting) {
      const safeOutput = buffer.replace(/([?&]token=)[^\s&]+/gi, '$1[redacted]');
      console.error(`O processo web do DSH encerrou antes de informar a porta (código ${code}, sinal ${signal || 'nenhum'}). Saída: ${safeOutput || '(vazia)'}`);
    }
    proxy.close();
    shutdownTailnet();
    process.exit(code ?? 1);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => fail('Encerrando o DSH.'));

  function openBrowser() {
    spawn(process.env.ComSpec, ['/d', '/c', 'start', '', address], {
      detached: true, stdio: 'ignore', windowsHide: true,
    }).unref();
  }

  function fail(message) {
    console.error(message);
    proxy.close();
    shutdownTailnet();
    child.kill();
    process.exit(1);
  }
}

function isMainModule() {
  try {
    const entry = process.argv[1];
    if (!entry) return false;
    return pathToFileURL(realpathSync(entry)).href.toLowerCase() ===
      pathToFileURL(realpathSync(fileURLToPath(import.meta.url))).href.toLowerCase();
  } catch {
    return true;
  }
}
if (isMainModule()) await main();
