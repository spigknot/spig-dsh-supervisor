import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { compare, embedded, latestToolkit, readManifest } from '../installer/toolkit.mjs';
import { windows } from '../installer/windows.mjs';
import { compareSemver } from '../src/versions.js';

const DSH = '0.3.0-rc.5';
const API = 'https://api.github.com/repos/spigknot/spig-dsh-toolkit/releases?per_page=100';
const vendor = `installer/vendor/spig-dsh-toolkit-${embedded.version}.tgz`;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function pack(manifest) {
  const entry = (name, text) => {
    const header = Buffer.alloc(512);
    header.write(name);
    header.write(Buffer.byteLength(text).toString(8).padStart(11, '0'), 124);
    const body = Buffer.alloc(Math.ceil(Buffer.byteLength(text) / 512) * 512);
    body.write(text);
    return Buffer.concat([header, body]);
  };
  return gzipSync(Buffer.concat([
    entry('package/lib/index.js', 'x'.repeat(700)), entry('package/package.json', JSON.stringify(manifest)), Buffer.alloc(1024),
  ]));
}

function github(versions) {
  const files = new Map();
  const calls = [];
  const releases = versions.map(({ version, dsh = DSH, draft = false, patch = {}, manifest = {} }) => {
    const name = `spig-dsh-toolkit-${version}.tgz`;
    const bytes = pack({ name: 'spig-dsh-toolkit', version, engines: { dsh }, ...manifest });
    const url = `https://github.com/spigknot/spig-dsh-toolkit/releases/download/v${version}/${name}`;
    files.set(url, bytes);
    return { tag_name: 'v' + version, draft, prerelease: true, assets: [
      { name: name + '.sha256', browser_download_url: url + '.sha256', size: 97, digest: 'sha256:' + '0'.repeat(64) },
      { name, browser_download_url: url, size: bytes.length, digest: 'sha256:' + sha(bytes), ...patch },
    ] };
  });
  const download = async url => {
    calls.push(url);
    if (url === API) return Response.json(releases);
    return files.has(url) ? new Response(files.get(url)) : new Response('', { status: 404 });
  };
  return { download, calls, files };
}

function select(t, download, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'spig toolkit ç '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const target = join(dir, 'spig-dsh-toolkit.tgz');
  const messages = [];
  return { target, messages, result: latestToolkit({ dsh: DSH, target, download, report: m => messages.push(m), ...options }) };
}

test('SemVer order matches the plugin update checker', () => {
  const versions = ['2.5.0-rc.4', '2.6.0-rc.9', '2.6.0-rc.11', '2.6.0', '2.6.0-beta.1', '2.6.0-rc', '2.10.0', '2.6.0-1'];
  for (const a of versions) for (const b of versions) assert.equal(Math.sign(compare(a, b)), Math.sign(compareSemver(a, b)), `${a} ${b}`);
});

test('the newest release wins regardless of the GitHub order, drafts and prerelease flags', async t => {
  const { download, calls, files } = github([
    { version: '2.6.0-rc.9' }, { version: '2.6.0-rc.11' }, { version: '2.6.0-rc.10' }, { version: '3.0.0', draft: true },
  ]);
  const { target, result } = select(t, download);
  assert.equal((await result).version, '2.6.0-rc.11');
  assert.equal(calls.length, 2, 'only the selected package is downloaded');
  assert.deepEqual(readFileSync(target), files.get(calls[1]));
  assert.equal((await result).hash, sha(readFileSync(target)));
});

test('releases for another DSH are skipped in favor of the newest compatible one', async t => {
  const { download } = github([{ version: '2.7.0', dsh: '0.4.0' }, { version: '2.6.0' }, { version: '2.5.0' }]);
  const { result, messages } = select(t, download);
  assert.equal((await result).version, '2.6.0');
  assert.ok(messages.some(m => /2\.7\.0 não é compatível/.test(m)));
});

test('an installed Toolkit is updated or repaired, never downgraded', async t => {
  const fake = () => github([{ version: '2.6.0-rc.11' }]).download;
  assert.equal((await select(t, fake(), { installed: '2.6.0-rc.9', complete: true }).result).version, '2.6.0-rc.11');
  assert.equal((await select(t, fake(), { installed: '2.6.0-rc.11', complete: false }).result).version, '2.6.0-rc.11');
  assert.equal(await select(t, fake(), { installed: '2.6.0-rc.11', complete: true }).result, null);
  for (const complete of [true, false]) for (const installed of ['9.9.9', 'unknown']) {
    assert.equal(await select(t, fake(), { installed, complete }).result, null);
  }
});

test('without a trustworthy download only the embedded copy is used, and only if it is not older', async t => {
  const offline = async () => { throw new TypeError('fetch failed'); };
  const limited = async () => new Response('{}', { status: 403 });
  const version = '2.6.0';
  const refused = [
    offline, limited, async () => Response.json({ message: 'unexpected' }),
    github([{ version, patch: { digest: null } }]).download,
    github([{ version, patch: { digest: 'sha256:' + 'a'.repeat(64) } }]).download,
    github([{ version, patch: { browser_download_url: 'https://evil.example/spig-dsh-toolkit-2.6.0.tgz' } }]).download,
    github([{ version, manifest: { name: 'other' } }]).download,
    github([{ version, manifest: { version: '2.5.9' } }]).download,
    github([{ version, dsh: '0.4.0' }]).download,
  ];
  for (const download of refused) {
    const { target, messages, result } = select(t, download);
    assert.equal(await result, embedded);
    assert.equal(existsSync(target), false, 'refused bytes never replace the embedded archive');
    assert.match(messages.at(-1), /incluída no instalador/);
  }
  assert.equal(await select(t, offline, { installed: '2.6.0-rc.12', complete: true }).result, null);
  assert.equal(await select(t, offline, { installed: '2.6.0-rc.12', complete: false }).result, null);
  assert.equal(await select(t, offline, { installed: '2.5.0-rc.3', complete: true }).result, embedded);
});

test('the embedded pin matches the vendored npm package', () => {
  const bytes = readFileSync(vendor);
  assert.equal(sha(bytes), embedded.hash);
  const manifest = readManifest(bytes);
  assert.deepEqual([manifest.name, manifest.version, manifest.engines.dsh], ['spig-dsh-toolkit', embedded.version, DSH]);
});

test('the Windows adapter installs exactly the verified download', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'spig toolkit '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const archive = join(dir, 'spig-dsh-toolkit.tgz');
  writeFileSync(archive, readFileSync(vendor));
  const commands = [];
  const { download } = github([{ version: '2.6.0' }]);
  const io = windows({ home: dir, desktop: dir, packages: dir, download, exec: async (_, args) => { commands.push(args); return ''; } });
  assert.equal((await io.latestToolkit(undefined, false)).version, '2.6.0');
  await io.install(['spig-dsh-toolkit']);
  assert.equal(commands[0].at(-1), archive);
  writeFileSync(archive, readFileSync(vendor));
  await assert.rejects(io.install(['spig-dsh-toolkit']), /SHA-256/, 'the embedded bytes no longer match the selected release');
  assert.equal(commands.length, 1);
});
