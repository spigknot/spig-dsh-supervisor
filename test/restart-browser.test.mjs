import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import http from 'node:http';
import { isAbsolute, join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { LocalWeb } from '../autostart/local-web-proxy.mjs';

// Opt-in (PowerShell): $env:SPIG_RESTART_BROWSER = 'C:\path\to\chrome.exe'
//                     $env:SPIG_RESTART_BROWSER_TMP = 'E:/spig-boot/tmp'
//                     npm test -- test/restart-browser.test.mjs
// Use an installed Chromium with CDP pipe support and an existing temp root.
const executable = process.env.SPIG_RESTART_BROWSER;
const profileRoot = process.env.SPIG_RESTART_BROWSER_TMP;
const attempt = '12345678-1234-4234-8234-1234567890ab';
const route = '/?view=chat';

async function listen(t, handler) {
  const server = http.createServer(handler);
  t.after(async () => {
    server.closeAllConnections();
    if (server.listening) await new Promise(done => server.close(done));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  assert.notEqual(port, 3080, 'fixture must never use the live port');
  return `http://127.0.0.1:${port}`;
}

function devtools(browser, events) {
  const [, , , send, receive] = browser.stdio;
  const pending = new Map();
  let serial = 0;
  let buffer = '';
  let failure;
  function disconnect(error) {
    failure ??= error;
    for (const { reject } of pending.values()) reject(failure);
    pending.clear();
  }
  browser.once('error', disconnect);
  receive.on('error', disconnect);
  send.on('error', disconnect);
  receive.once('end', () => disconnect(new Error('Chromium DevTools pipe closed')));
  receive.setEncoding('utf8');
  receive.on('data', chunk => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const command = pending.get(message.id);
      if (command) {
        pending.delete(message.id);
        if (message.error) command.reject(new Error(`${command.method}: ${message.error.message}`));
        else command.resolve(message.result);
      } else if (message.method?.startsWith('Page.frame')) {
        events.push(message);
      }
    }
  });
  return (method, params = {}, sessionId) => {
    if (failure) return Promise.reject(failure);
    const id = ++serial;
    let timer;
    return new Promise((resolve, reject) => {
      pending.set(id, { method, resolve, reject });
      timer = setTimeout(() => reject(new Error(`Chromium timed out: ${method}`)), 8000);
      send.write(JSON.stringify({ id, method, params, sessionId }) + '\0');
    }).finally(() => {
      clearTimeout(timer);
      pending.delete(id);
    });
  };
}

async function until(read, accept, message, timeout = 8000) {
  const deadline = Date.now() + timeout;
  let value;
  do {
    value = await read();
    if (accept(value)) return value;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(`${message}; last observed: ${JSON.stringify(value)}`);
}

function appDocument(number) {
  return `<!doctype html><html><head><meta charset="utf-8"><script>
    window.fixtureSawWatchdog = typeof window.__spigRestartReady === 'function';
    window.fixtureAtStart = location.href;
  </script></head><body data-document="${number}">
    <button id="fixture-button" style="margin: 24px">Open conversation</button>
    <output id="clicks">0</output>
    <script>
      document.querySelector('#fixture-button').onclick = event => {
        if (event.isTrusted) {
          const output = document.querySelector('#clicks');
          output.value = Number(output.value) + 1;
        }
      };
      const url = new URL(location.href);
      if (${number} === 1) {
        const [id] = url.searchParams.get('_dsh_resume').split('.');
        localStorage.setItem('spig-dsh-supervisor.restart.v1', JSON.stringify({ id }));
      }
      if (${number} === 2) window.__spigRestartReady();
    </script></body></html>`;
}

test('Chromium retries an unconfirmed top document, then returns an interactive top document', {
  skip: executable ? false : 'set SPIG_RESTART_BROWSER to an installed Chromium executable to opt in',
  timeout: 60_000,
}, async t => {
  assert.ok(profileRoot && isAbsolute(profileRoot), 'set SPIG_RESTART_BROWSER_TMP to an existing absolute temp directory');
  const upstreamDocuments = [];
  const upstream = await listen(t, (req, res) => {
    if (req.url === '/login') return res.writeHead(302, { 'set-cookie': 'dsh-auth-fixture=fake; Path=/' }).end();
    if (req.url !== route) return res.writeHead(404).end();
    upstreamDocuments.push(req.url);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(appDocument(upstreamDocuments.length));
  });
  const proxy = new LocalWeb();
  proxy.target = `${upstream}/login`;
  proxy.address = '127.0.0.1';
  const requests = [];
  // Exercise real handle()/HTTP behavior without open(), which binds port 3080.
  const origin = await listen(t, (req, res) => {
    const { 'sec-fetch-mode': mode, 'sec-fetch-dest': dest } = req.headers;
    if (mode === 'navigate' || req.url === '/__dsh_restart_status') requests.push([req.url, mode, dest]);
    proxy.handle(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end();
    });
  });
  proxy.hosts.push(new URL(origin).host);
  const clean = `${origin}${route}`;
  const resumed = retry => `${route}&_dsh_resume=${attempt}.${proxy.generation}.${retry}`;

  // No fallback, and do not follow a redirected temp root onto another disk.
  const root = await realpath(profileRoot);
  const comparable = path => process.platform === 'win32' ? path.toLowerCase() : path;
  assert.equal(comparable(root), comparable(resolve(profileRoot)));
  const profile = await mkdtemp(join(root, 'restart-browser-'));
  let browser;
  let exited;
  let command;
  t.after(async () => {
    if (browser) {
      void command?.('Browser.close').catch(() => {});
      if (!(await Promise.race([exited, delay(2000, false)]))) {
        browser.kill();
        assert.equal(await Promise.race([exited, delay(2000, false)]), true, 'Chromium did not exit');
      }
    }
    // Only the unique profile created above; never the temp root or sibling profiles.
    assert.equal(await realpath(profile), profile);
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  browser = spawn(executable, [
    '--headless', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    '--disable-component-update', '--disable-extensions', '--disable-sync',
    '--disable-features=MediaRouter,OptimizationHints', '--remote-debugging-pipe',
    // Unrelated Chromium HTTP requests cannot reach external origins: only
    // this fixture bypasses the proxy; the fixture rejects absolute URLs.
    `--proxy-server=${origin}`, `--proxy-bypass-list=<-loopback>;${origin}`,
    `--user-data-dir=${profile}`, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
    env: { ...process.env, TEMP: profile, TMP: profile, TMPDIR: profile } });
  exited = new Promise(done => browser.once('close', () => done(true)));
  const events = [];
  command = devtools(browser, events);
  const { targetInfos } = await command('Target.getTargets');
  const target = targetInfos.find(({ type, url }) => type === 'page' && url === 'about:blank');
  assert.ok(target, 'Chromium was started on a blank tab');
  const { sessionId } = await command('Target.attachToTarget', { targetId: target.targetId, flatten: true });
  const page = (method, params) => command(method, params, sessionId);
  await page('Page.enable');
  const initial = await page('Page.navigate', { url: origin + resumed(0) });
  assert.equal(initial.errorText, undefined);

  const evaluate = async expression => {
    const { result, exceptionDetails } = await page('Runtime.evaluate', { expression, returnByValue: true });
    assert.equal(exceptionDetails, undefined, result.description);
    return result.value;
  };
  const snapshot = () => evaluate(`({
    number: document.body?.dataset.document,
    watchdogBeforeApp: window.fixtureSawWatchdog,
    startingUrl: window.fixtureAtStart,
    href: location.href,
    top: top === self,
    frameCount: document.querySelectorAll('iframe, frame').length,
    overlay: Boolean(document.querySelector('[aria-label="DSH restart"]')),
    marker: localStorage.getItem('spig-dsh-supervisor.restart.v1'),
    navigationType: performance.getEntriesByType('navigation')[0]?.type
  })`);
  const first = await until(snapshot, state => state.number === '1' && state.marker && state.overlay,
    'first unconfirmed document did not show the recovery panel');
  assert.deepEqual(first, { number: '1', watchdogBeforeApp: true, startingUrl: origin + resumed(0),
    href: origin + resumed(0), top: true, frameCount: 0, overlay: true,
    marker: JSON.stringify({ id: attempt }), navigationType: 'navigate' });

  // Intentionally let the real 20 s watchdog run. No clock, timer, or page reload is simulated.
  const final = await until(snapshot, state => state.number === '2' && state.href === clean,
    'watchdog did not retry and confirm the final document', 30_000);
  assert.deepEqual(final, { ...first, number: '2', startingUrl: origin + resumed(1), href: clean,
    overlay: false, marker: null });
  const { x, y, hit } = await evaluate(`(() => {
    const button = document.querySelector('#fixture-button');
    const rect = button.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
    return { x, y, hit: document.elementFromPoint(x, y) === button };
  })()`);
  assert.equal(hit, true, 'the recovery panel must no longer intercept clicks');
  await page('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await page('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  assert.equal(await evaluate("document.querySelector('#clicks').value"), '1', 'top document handles trusted input');
  assert.deepEqual(await snapshot(), final);
  assert.deepEqual(requests.filter(([, mode]) => mode === 'navigate'), [
    [resumed(0), 'navigate', 'document'], [resumed(1), 'navigate', 'document'],
  ]);
  assert.equal(requests.filter(([url]) => url === '/__dsh_restart_status').length, 1);
  assert.deepEqual(upstreamDocuments, [route, route], 'resume marker must not reach the upstream app');
  assert.equal(events.some(({ method }) => method === 'Page.frameAttached'), false);
  const commits = events.filter(({ method }) => method === 'Page.frameNavigated').map(({ params }) => params.frame);
  assert.deepEqual(commits.map(frame => [frame.id, frame.parentId, frame.url]), [
    [initial.frameId, undefined, origin + resumed(0)], [initial.frameId, undefined, origin + resumed(1)],
  ]);
  assert.notEqual(commits[0].loaderId, commits[1].loaderId, 'retry loaded a new top document');
});
