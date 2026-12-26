import http from 'node:http';
import os from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const PORT = 3080;
const PROTOCOL = 1;
const REVISION = createHash('sha256').update(readFileSync(new URL(import.meta.url))).digest('hex').slice(0, 12);
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const RESUME = '_dsh_resume';
const MAX_HTML = 2 * 1024 * 1024;

// Runs in the actual top document, before any upstream script. No dependency
// on the DSH loader, React, bundle fetches or a second (iframe) document.
function restartWatchdog(config) {
  const url = new URL(location.href);
  const clean = new URL(url);
  clean.searchParams.delete('_dsh_resume');
  let done = false;
  let panel;
  let message;
  let open;
  let failed = false;
  const pt = /^pt(?:-|$)/i.test(globalThis.navigator?.language || '');
  const text = (ptText, enText) => pt ? ptText : enText;
  const failureText = text(
    'O DSH não confirmou a abertura. Tente abrir a página sem reiniciar o servidor de novo.',
    'DSH did not confirm that it opened. Try opening the page without restarting the server again.',
  );
  const trace = stage => console.info('[supervisor/restart]', config.id, config.generation, stage);
  function mount() {
    if (done || panel || !document.body) return;
    panel = document.createElement('section');
    panel.setAttribute('aria-label', 'DSH restart');
    panel.setAttribute('data-spig-restart-watchdog', '');
    const card = document.createElement('div');
    const heading = document.createElement('strong');
    const spinner = document.createElement('span');
    spinner.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = 'DeepSeek Harness';
    heading.append(spinner, label);
    message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = failed ? failureText : config.bootable
      ? text('Abrindo a interface do DSH…', 'Opening the DSH interface…')
      : text('Aguardando o DSH voltar…', 'Waiting for DSH to come back…');
    if (failed) panel.setAttribute('data-failed', '');
    const track = document.createElement('div');
    track.setAttribute('aria-hidden', 'true');
    track.append(document.createElement('span'));
    open = document.createElement('a');
    open.href = clean.href;
    open.textContent = text('Abrir o DSH manualmente', 'Open DSH manually');
    open.hidden = !failed;
    card.append(heading, message, track, open);
    panel.append(card);
    document.body.append(panel);
  }
  // Observe only until the parser creates body (before DOMContentLoaded,
  // which can be held indefinitely by a blocking app script).
  const observer = new MutationObserver(() => { if (document.body) { observer.disconnect(); mount(); } });
  if (document.body) mount(); else observer.observe(document.documentElement, { childList: true });
  trace(config.bootable ? 'document' : 'document-unavailable');
  const timer = setTimeout(async () => {
    if (done) return;
    trace('ui-timeout');
    try {
      if (config.retry >= 2) throw new Error('limit');
      const res = await fetch('/__dsh_restart_status', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000) });
      const state = res.ok && await res.json();
      if (done) return;
      if (!state || state.protocol !== 1 || !state.ready || state.generation !== config.generation) throw new Error('not ready');
      url.searchParams.set('_dsh_resume', `${config.id}.${config.generation}.${config.retry + 1}`);
      trace('retry');
      if (message) message.textContent = text('Tentando abrir a interface novamente…', 'Trying to open the interface again…');
      location.replace(url.href);
      return;
    } catch {
      if (done) return;
      failed = true;
      panel?.setAttribute('data-failed', '');
      if (open) open.hidden = false;
      if (message) message.textContent = failureText;
    }
  }, config.bootable ? 20000 : 3000);
  window.__spigRestartReady = () => {
    if (done || !config.bootable) return;
    done = true;
    clearTimeout(timer);
    observer.disconnect();
    panel?.remove();
    document.getElementById?.('spig-restart-watchdog-style')?.remove();
    try { history.replaceState(history.state, '', clean.href); } catch {}
    try {
      const key = 'spig-dsh-supervisor.restart.v1';
      if (JSON.parse(localStorage.getItem(key))?.id === config.id) localStorage.removeItem(key);
    } catch {}
    trace('ui-ready');
  };
}

function resumeScript(config) {
  const selector = '[data-spig-restart-watchdog]';
  return `<style id="spig-restart-watchdog-style">
html { color-scheme: light dark; background: var(--dsw-alias-bg-base, Canvas); }
${selector} { position:fixed; inset:0; z-index:2147483647; display:flex; align-items:flex-end; box-sizing:border-box; padding:clamp(12px,3vw,24px); background:var(--dsw-alias-bg-base,Canvas); color:var(--dsw-alias-label-primary,CanvasText); font:14px system-ui; }
${selector} > div { box-sizing:border-box; width:min(100%,340px); padding:16px; border-radius:16px; border:1px solid var(--dsw-alias-border-l1,GrayText); background:var(--dsw-alias-bg-layer-1,Canvas); box-shadow:0 14px 36px #0003; overflow-wrap:anywhere; }
${selector} strong { display:flex; align-items:center; gap:10px; letter-spacing:.02em; }
${selector} strong > span:first-child { width:16px; height:16px; box-sizing:border-box; border:2px solid var(--dsw-alias-border-l2,GrayText); border-top-color:var(--dsw-alias-brand-primary,LinkText); border-radius:100%; animation:spig-watchdog-spin 1s linear infinite; }
${selector} p { margin:8px 0; color:var(--dsw-alias-label-secondary,CanvasText); }
${selector} div[aria-hidden] { margin-top:12px; height:3px; border-radius:8px; overflow:hidden; background:var(--dsw-alias-bg-layer-2,GrayText); }
${selector} div[aria-hidden] > span { display:block; width:34%; height:100%; border-radius:inherit; background:var(--dsw-alias-brand-primary,LinkText); animation:spig-watchdog-slide 1.65s ease-in-out infinite; }
${selector} a { color:var(--dsw-alias-brand-primary,LinkText); }
${selector} a[hidden], ${selector}[data-failed] strong > span:first-child, ${selector}[data-failed] div[aria-hidden] { display:none; }
@keyframes spig-watchdog-spin { to { transform:rotate(360deg); } }
@keyframes spig-watchdog-slide { from { transform:translateX(-100%); } to { transform:translateX(300%); } }
@media (prefers-reduced-motion:reduce) { ${selector} strong > span:first-child, ${selector} div[aria-hidden] > span { animation:none; } }
</style><script>(${restartWatchdog.toString()})(${JSON.stringify(config)})</script>`;
}
const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade']);

function normalizeAddress(address) {
  return String(address || '').toLowerCase().replace(/^::ffff:/, '').split('%', 1)[0];
}
function ipv4ToInteger(address) {
  const parts = normalizeAddress(address).split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}
function isPrivateIpv4(address) {
  const parts = normalizeAddress(address).split('.').map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10 || (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168);
}
function isLocalLanPeer(address) {
  const peer = normalizeAddress(address);
  const peerValue = ipv4ToInteger(peer);
  if (peerValue === null || !isPrivateIpv4(peer)) return false;
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if ((entry.family !== 'IPv4' && entry.family !== 4) || entry.internal || !isPrivateIpv4(entry.address)) continue;
      const localValue = ipv4ToInteger(entry.address);
      const maskValue = ipv4ToInteger(entry.netmask);
      if (localValue !== null && maskValue !== null &&
          ((peerValue & maskValue) >>> 0) === ((localValue & maskValue) >>> 0)) return true;
    }
  }
  return false;
}
function isLoopback(address) {
  const value = normalizeAddress(address);
  return value === '::1' || value.startsWith('127.');
}
function addressFromHost(host) {
  const value = String(host || '').toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end > 0 ? value.slice(1, end) : value;
  }
  return value.replace(/:\d+$/, '');
}
function hostWithPort(name) {
  const value = String(name || '').trim().toLowerCase();
  if (!value) return null;
  return value.includes(':') ? value : `${value}:${PORT}`;
}
function headersWithoutHop(headers) {
  const result = {};
  const names = String(headers.connection || '').toLowerCase().split(',').map(x => x.trim());
  for (const [key, value] of Object.entries(headers)) {
    if (!HOP.has(key) && !names.includes(key)) result[key] = value;
  }
  return result;
}

export class LocalWeb {
  constructor(address = '127.0.0.1', names = []) {
    this.generation = randomUUID();
    this.bindAddress = address;
    this.hosts = [];
    this.setHostNames(names);
    this.tailnetPeers = new Set();
    this.server = null;
    this.sockets = new Set();
    this.address = null;
    this.target = null;
    this.upstreamAuth = null;
    this.renewal = null;
    this.authUntil = 0;
    this.pendingLogin = null;
    this.authEpoch = 0;
  }

  state() {
    if (!this.address || !this.server?.listening) return {};
    const preferred = this.bindAddress === '0.0.0.0' ? '127.0.0.1' : this.bindAddress;
    return { address: `http://${preferred}:${PORT}`, ipAddress: `http://${preferred}:${PORT}` };
  }

  setHostNames(names) {
    const boundName = this.bindAddress === '0.0.0.0' ? [] : [this.bindAddress];
    this.hosts = [...new Set([...boundName, ...names].map(hostWithPort).filter(Boolean))];
  }

  setTailnetPeers(addresses) {
    this.tailnetPeers = new Set((addresses || []).map(normalizeAddress).filter(Boolean));
  }

  async open(url) {
    const ip = this.bindAddress;
    if (!ip) { this.close(); return { unavailable: 'Endereço local indisponível.' }; }
    if (this.target !== url) {
      this.target = url;
      this.authEpoch += 1;
      this.pendingLogin = null;
      this.upstreamAuth = null;
      this.renewal = null;
      this.authUntil = 0;
    }
    if (this.address === ip && this.server?.listening) return this.state();
    if (this.server) {
      this.close();
      this.target = url;
    }
    const server = http.createServer({ requestTimeout: 20000, headersTimeout: 10000 }, (req, res) => {
      this.handle(req, res).catch(() => {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end('O DSH ainda não está disponível.');
      });
    });
    server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    server.on('connection', socket => {
      if (!this.allowedPeer(socket.remoteAddress)) {
        socket.destroy();
        return;
      }
      this.sockets.add(socket);
      socket.once('close', () => this.sockets.delete(socket));
    });
    this.server = server;
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(PORT, ip, resolve);
      });
      if (server !== this.server) return {};
      this.address = ip;
      return this.state();
    } catch {
      if (server === this.server) this.close();
      return { unavailable: 'Não foi possível abrir a porta 3080 no endereço local.' };
    }
  }

  close() {
    const server = this.server;
    this.server = null;
    this.address = null;
    this.target = null;
    this.authEpoch += 1;
    this.pendingLogin = null;
    this.upstreamAuth = null;
    this.renewal = null;
    this.authUntil = 0;
    if (server) {
      server.close();
      for (const socket of this.sockets) socket.destroy();
    }
  }

  // `tailscale serve --https` ends TLS on this machine and connects from
  // loopback, always overwriting x-forwarded-proto. Browsers need HTTPS for the
  // microphone. Funnel is public internet and this bridge has no login: refuse.
  servedOverHttps(req) {
    return isLoopback(req.socket.remoteAddress) && req.headers['x-forwarded-proto'] === 'https' &&
      req.headers['tailscale-funnel-request'] === undefined;
  }

  origin(req) {
    const host = String(req.headers.host || '').toLowerCase();
    const requestedAddress = addressFromHost(host);
    // The HTTPS address has its own port, so only the name is compared.
    if (this.servedOverHttps(req)) {
      return this.address && this.hosts.includes(hostWithPort(requestedAddress)) ? 'https://' + host : null;
    }
    const allowedHost = this.hosts.includes(host) || this.tailnetPeers.has(normalizeAddress(requestedAddress)) ||
      (this.bindAddress === '0.0.0.0' && isLocalLanPeer(requestedAddress));
    return this.allowedPeer(req.socket.remoteAddress) && this.address && allowedHost
      ? 'http://' + host : null;
  }

  allowedPeer(address) {
    const peer = normalizeAddress(address);
    return isLoopback(peer) || this.tailnetPeers.has(peer) ||
      (this.bindAddress === '0.0.0.0' && isLocalLanPeer(peer));
  }

  async credentials(fresh = false) {
    if (!this.target) throw new Error('DSH indisponível');
    const cached = this.upstreamAuth && this.authUntil > Date.now() ? this.upstreamAuth : null;
    // Ordinary traffic keeps using a valid cached login while a probe runs.
    if (!fresh && cached) return cached;
    // A probe joins an ongoing login (a new request already in flight), never
    // a completed cached login; repeated probes share that one promise.
    if (this.pendingLogin) return this.pendingLogin;
    return this.startLogin();
  }

  startLogin() {
    const target = this.target;
    const epoch = this.authEpoch;
    const url = new URL(target);
    // A fresh request still proves readiness, but DSH 0.3 can renew the
    // same device login instead of persisting a new one on every probe.
    const headers = this.renewal?.host === url.host ? { cookie: this.renewal.cookie } : {};
    const login = new Promise((resolve, reject) => {
      const req = http.get(url, { headers, timeout: 5000, signal: AbortSignal.timeout(5000) }, res => {
        res.resume();
        const cookie = (res.headers['set-cookie'] || []).find(item => item.startsWith('dsh-auth-'));
        if (!cookie || ![302, 303].includes(res.statusCode)) return reject(new Error('Login local indisponível'));
        resolve({ port: url.port, host: url.host, cookie: cookie.split(';', 1)[0] });
      });
      req.on('timeout', () => req.destroy(new Error('Timeout')));
      req.on('error', reject);
    }).then(auth => {
      // Discard a late result if the target, lifecycle or generation moved.
      if (epoch !== this.authEpoch || this.target !== target) throw new Error('DSH indisponível');
      this.renewal = auth;
      this.upstreamAuth = auth;
      this.authUntil = Date.now() + 5 * 60_000;
      return auth;
    }).finally(() => {
      if (this.pendingLogin === login) this.pendingLogin = null;
    });
    this.pendingLogin = login;
    return login;
  }

  upstreamHeaders(req, auth) {
    const headers = headersWithoutHop(req.headers);
    headers.host = auth.host;
    headers.cookie = auth.cookie;
    if (headers.origin) headers.origin = 'http://' + auth.host;
    for (const key of ['referer', 'forwarded', 'x-forwarded-host', 'x-forwarded-for',
      'x-forwarded-proto', 'x-forwarded-port', 'x-real-ip', 'authorization']) delete headers[key];
    return headers;
  }

  documentNavigation(req) {
    return req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate'
      && req.headers['sec-fetch-dest'] === 'document';
  }

  sendResume(res, config, html, upstreamHeaders = {}) {
    if (res.destroyed || res.headersSent) return;
    const body = html ?? '<!doctype html><html><head><meta charset="utf-8"></head><body><a href="/">Abrir o DSH</a></body></html>';
    const head = /<head(?:\s[^>]*)?>/i;
    const content = body.replace(head, match => match + resumeScript({ ...config, bootable: html !== undefined }));
    const headers = headersWithoutHop(upstreamHeaders);
    for (const key of ['set-cookie', 'etag', 'last-modified', 'content-encoding', 'content-md5', 'digest', 'content-digest']) delete headers[key];
    res.writeHead(html === undefined ? 503 : 200, {
      ...headers,
      'cache-control': 'no-store',
      'content-type': 'text/html; charset=utf-8',
      'content-length': Buffer.byteLength(content),
    }).end(content);
  }

  async handle(req, res) {
    // Readiness probe first, before the Host allow-list: right after a
    // restart the proxy is already bound while the Tailscale hostnames are
    // still being rediscovered, and the waiting tab polls from whatever Host
    // it was opened on (e.g. the Tailscale short name). This endpoint only
    // reports whether the upstream login page answers; it leaks no content.
    if (req.method === 'GET' && req.url === '/__dsh_health') {
      try {
        await this.credentials(true);
        if (!res.destroyed) res.writeHead(200, { 'cache-control': 'no-store', 'content-type': 'text/plain' }).end('ok');
      } catch {
        if (!res.destroyed) res.writeHead(503, { 'cache-control': 'no-store', 'content-type': 'text/plain' }).end('unavailable');
      }
      return;
    }
    const origin = this.origin(req);
    if (!origin || !req.url?.startsWith('/') || req.url.startsWith('//')) return res.writeHead(400).end();
    const opening = req.method === 'GET' && req.url === '/' && req.headers['sec-fetch-mode'] === 'navigate'
      && req.headers['sec-fetch-dest'] === 'document';
    if ((!opening && req.headers['sec-fetch-site'] === 'cross-site') ||
        (req.headers.origin && req.headers.origin !== origin) ||
        (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin !== origin)) {
      return res.writeHead(403).end();
    }
    if (req.method === 'GET' && req.url === '/__dsh_restart_status') {
      const ready = await this.credentials(true).then(() => true, () => false);
      if (!res.destroyed) res.writeHead(200, { 'cache-control': 'no-store', 'content-type': 'application/json' })
        .end(JSON.stringify({ protocol: PROTOCOL, revision: REVISION, generation: this.generation, ready }));
      return;
    }
    // Already-deployed clients can still land here after a wrapper upgrade.
    if (req.method === 'GET' && req.url === '/__dsh_reopen') {
      return res.writeHead(409, { 'cache-control': 'no-store', 'content-type': 'text/html; charset=utf-8' })
        .end('<!doctype html><title>DSH</title><p>Esta aba usa um botão de reinício antigo.</p><a href="/">Abrir o DSH</a>');
    }
    let path = req.url;
    let recovery;
    if (this.documentNavigation(req) && req.url.includes(RESUME)) {
      const url = new URL(req.url, origin);
      if (url.searchParams.has(RESUME)) {
        const [id, generation, retry, extra] = url.searchParams.get(RESUME).split('.');
        if (url.pathname !== '/' || extra !== undefined || !UUID.test(id) || !UUID.test(generation) || !/^[0-2]$/.test(retry)) {
          return res.writeHead(400).end();
        }
        recovery = { id, generation, retry: Number(retry) };
        if (generation !== this.generation) return this.sendResume(res, recovery);
        url.searchParams.delete(RESUME);
        path = url.pathname + url.search;
      }
    }
    const auth = await this.credentials().catch(error => {
      if (!recovery) throw error;
      this.sendResume(res, recovery);
      return null;
    });
    if (!auth || res.destroyed) return;
    const requestHeaders = this.upstreamHeaders(req, auth);
    if (recovery) {
      requestHeaders['accept-encoding'] = 'identity';
      delete requestHeaders['if-none-match'];
      delete requestHeaders['if-modified-since'];
    }
    const upstream = http.request({
      host: '127.0.0.1', port: auth.port, method: req.method, path,
      headers: requestHeaders,
    }, response => {
      if (recovery) {
        if (response.statusCode !== 200 || !/^text\/html\b/i.test(response.headers['content-type'] || '') ||
            ![undefined, 'identity'].includes(response.headers['content-encoding']) || response.headers['content-security-policy']) {
          response.resume();
          this.sendResume(res, recovery);
          return;
        }
        const chunks = [];
        let size = 0;
        response.on('error', () => this.sendResume(res, recovery));
        response.on('data', chunk => {
          size += chunk.length;
          if (size > MAX_HTML) { this.sendResume(res, recovery); response.destroy(); }
          else chunks.push(chunk);
        });
        response.on('end', () => {
          const html = Buffer.concat(chunks).toString('utf8');
          if (/<head(?:\s[^>]*)?>/i.test(html)) this.sendResume(res, recovery, html, response.headers);
          else this.sendResume(res, recovery);
        });
        return;
      }
      const headers = headersWithoutHop(response.headers);
      delete headers['set-cookie'];
      const prefix = 'http://' + auth.host;
      if (headers.location?.startsWith(prefix + '/')) headers.location = headers.location.slice(prefix.length);
      headers['x-dsh-local'] = '1';
      res.writeHead(response.statusCode, headers);
      response.on('error', () => res.destroy());
      response.pipe(res);
    });
    res.once('close', () => upstream.destroy());
    upstream.on('error', () => {
      if (res.headersSent) res.destroy();
      else if (recovery) this.sendResume(res, recovery);
      else if (!res.destroyed) res.writeHead(502).end();
    });
    if (recovery) upstream.setTimeout(6000, () => upstream.destroy());
    req.pipe(upstream);
  }

  upgrade(req, socket, head) {
    socket.on('error', () => socket.destroy());
    const origin = this.origin(req);
    if (!origin || req.headers.origin !== origin ||
        !req.url?.startsWith('/') || req.url.startsWith('//') || req.headers.upgrade?.toLowerCase() !== 'websocket') {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    socket.pause();
    this.credentials().then(auth => {
      if (socket.destroyed) return;
      const headers = this.upstreamHeaders(req, auth);
      headers.connection = 'Upgrade';
      headers.upgrade = 'websocket';
      const upstream = http.request({ host: '127.0.0.1', port: auth.port, path: req.url, headers, timeout: 10000 });
      socket.once('close', () => upstream.destroy());
      upstream.on('timeout', () => { upstream.destroy(); socket.destroy(); });
      upstream.on('error', () => socket.destroy());
      upstream.on('response', res => { res.resume(); socket.destroy(); });
      upstream.on('upgrade', (res, peer, upstreamHead) => {
        upstream.setTimeout(0);
        peer.on('error', () => socket.destroy());
        peer.once('close', () => socket.destroy());
        socket.once('close', () => peer.destroy());
        let response = 'HTTP/1.1 101 Switching Protocols\r\n';
        for (const [key, value] of Object.entries(res.headers)) if (key !== 'set-cookie') response += key + ': ' + value + '\r\n';
        socket.write(response + '\r\n');
        if (upstreamHead.length) socket.write(upstreamHead);
        if (head.length) peer.write(head);
        socket.pipe(peer).pipe(socket);
        socket.resume();
      });
      upstream.end();
    }).catch(() => socket.destroy());
  }
}
