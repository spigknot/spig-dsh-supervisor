import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import vm from 'node:vm';
import { LocalWeb } from '../autostart/local-web-proxy.mjs';

async function listen(t, handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
}

test('health and restart readiness recheck upstream even while ordinary credentials are cached', async t => {
  let online = true, logins = 0;
  const upstream = await listen(t, (_req, res) => {
    logins++;
    if (!online) return res.writeHead(503).end();
    res.writeHead(302, { 'set-cookie': 'dsh-auth-test=fake; Path=/' }).end();
  });
  const proxy = new LocalWeb();
  proxy.target = `http://127.0.0.1:${upstream}/login`;
  proxy.address = '127.0.0.1';
  const port = await listen(t, (req, res) => proxy.handle(req, res));
  proxy.hosts.push(`127.0.0.1:${port}`);
  const get = path => fetch(`http://127.0.0.1:${port}${path}`);
  await proxy.credentials();
  await proxy.credentials();
  assert.equal(logins, 1);
  online = false;
  assert.equal((await get('/__dsh_health')).status, 503);
  assert.equal((await (await get('/__dsh_restart_status')).json()).ready, false);
  online = true;
  assert.equal(await (await get('/__dsh_health')).text(), 'ok');
  online = false;
  assert.equal((await (await get('/__dsh_restart_status')).json()).ready, false);
});

test('concurrent probes share one in-flight login and discard it if the proxy closes', async t => {
  let logins = 0;
  const proxy = new LocalWeb();
  const upstream = await listen(t, (_req, res) => {
    logins++;
    proxy.close();
    res.writeHead(302, { 'set-cookie': 'dsh-auth-test=fake; Path=/' }).end();
  });
  proxy.target = `http://127.0.0.1:${upstream}/login`;
  const results = await Promise.allSettled([proxy.credentials(true), proxy.credentials(true)]);
  assert.equal(logins, 1);
  assert.deepEqual(results.map(r => r.status), ['rejected', 'rejected']);
});

const attempt = '12345678-1234-4234-8234-1234567890ab';
const app = '<!doctype html><html><head><script>window.startApp()</script></head><body><div id="root"></div></body></html>';

test('restart HTTP protocol identifies the active proxy and installs a watchdog before the top-level app scripts', async t => {
  const paths = [];
  const upstream = await listen(t, (req, res) => {
    paths.push(req.url);
    if (req.url === '/login') return res.writeHead(302, { 'set-cookie': 'dsh-auth-test=fake; Path=/' }).end();
    res.writeHead(200, { 'content-type': 'text/html', 'content-length': Buffer.byteLength(app), 'x-content-type-options': 'nosniff', etag: '"original"' }).end(app);
  });
  const proxy = new LocalWeb();
  proxy.target = `http://127.0.0.1:${upstream}/login`;
  proxy.address = '127.0.0.1';
  const port = await listen(t, (req, res) => proxy.handle(req, res).catch(() => res.writeHead(502).end()));
  proxy.hosts.push(`127.0.0.1:${port}`);
  const base = `http://127.0.0.1:${port}`;
  const status = await fetch(`${base}/__dsh_restart_status`);
  assert.equal(status.status, 200, 'the browser must be able to identify a compatible proxy before navigating');
  const identity = await status.json();
  assert.equal(identity.protocol, 1);
  assert.match(identity.generation, /^[a-f0-9-]{36}$/);
  assert.notEqual(identity.generation, new LocalWeb().generation);
  assert.equal(await (await fetch(`${base}/__dsh_health`)).text(), 'ok');
  assert.equal(await (await fetch(`${base}/`)).text(), app);
  const headers = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  // Node fetch overrides Sec-Fetch-Mode, so send raw browser-like headers through node:http.
  const navigate = url => new Promise((resolve, reject) => {
    http.get(url, { headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, html: Buffer.concat(chunks).toString(), headers: res.headers }));
      res.on('error', reject);
    }).on('error', reject);
  });
  const start = `${base}/?view=chat&_dsh_resume=${attempt}.${identity.generation}.0`;
  const document = await navigate(start);
  assert.equal(document.status, 200);
  assert.equal(document.headers['cache-control'], 'no-store');
  assert.equal(document.headers['x-content-type-options'], 'nosniff');
  assert.equal(document.headers.etag, undefined);
  assert.ok(document.html.indexOf('__spigRestartReady') >= 0);
  assert.ok(document.html.indexOf('__spigRestartReady') < document.html.indexOf('window.startApp()'));
  assert.equal(paths.at(-1), '/?view=chat');
  assert.match(document.html, /align-items:flex-end/);
  assert.match(document.html, /@media \(prefers-reduced-motion:reduce\)/);
  const watchdog = document.html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const makePage = (state = identity) => {
    const events = [], timers = [], removed = [], nodes = [];
    const node = (tag) => {
      const element = { tag, attrs: {}, setAttribute(key, value) { this.attrs[key] = value; }, append() {}, remove() { removed.push(true); } };
      nodes.push(element);
      return element;
    };
    const context = vm.createContext({ URL, AbortSignal, window: {}, navigator: {language:'pt-BR'}, console: {info() {}},
      document: {body:node('body'), createElement:node}, MutationObserver: class { disconnect() {} },
      location: {href:start, replace: url=>events.push(['retry',url])}, history:{replaceState:()=>events.push(['ready'])},
      localStorage:{getItem:()=>JSON.stringify({id:attempt}),removeItem:()=>events.push(['marker-cleared'])},
      fetch:async()=>({ok:true,json:async()=>state}),
      setTimeout:fn=>timers.push(fn), clearTimeout(){} });
    vm.runInContext(watchdog,context);
    return {context, events, timers, removed, nodes};
  };
  const blank = makePage();
  assert.deepEqual(blank.events, []);
  assert.equal(blank.nodes.find(node => node.attrs.role === 'status').textContent, 'Abrindo a interface do DSH…');
  assert.equal(blank.nodes.find(node => node.tag === 'a').hidden, true);
  const failed = makePage({ ...identity, ready: false });
  await failed.timers[0]();
  assert.deepEqual(failed.events, []);
  assert.equal(failed.nodes.find(node => node.tag === 'a').hidden, false);
  assert.match(failed.nodes.find(node => node.attrs.role === 'status').textContent, /sem reiniciar o servidor/);
  await blank.timers[0]();
  assert.equal(blank.events[0][0], 'retry');
  assert.match(blank.events[0][1], /\.1$/);
  const ready = makePage();
  ready.context.window.__spigRestartReady();
  await ready.timers[0]();
  assert.equal(ready.removed.length, 1);
  assert.deepEqual(ready.events.map(([name])=>name).sort(), ['marker-cleared','ready']);
  const mismatch = await navigate(start.replace(identity.generation, attempt));
  assert.equal(mismatch.status, 503);
  assert.match(mismatch.html, /DSH/);
  assert.doesNotMatch(mismatch.html, /window.startApp/);
});
