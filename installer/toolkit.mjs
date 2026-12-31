import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';

const name = 'spig-dsh-toolkit';
const repo = `spigknot/${name}`;
const maxBytes = 64 * 1024 * 1024;
// Older Setups meet releases made for a newer DSH; do not download all of them.
const maxDownloads = 10;

// Offline fallback, also pinned by build.ps1 and PackageTest.ps1.
export const embedded = {
  version: '2.6.0-rc.11',
  hash: '81c24427bdc9e7408cc3b229ffce4f0aa3654e94d4335d095b6cd57d77dd8fb4',
};

export function parse(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(version ?? '');
  return match && { core: match.slice(1, 4).map(Number), pre: match[4]?.split('.') ?? [] };
}

/** SemVer precedence of two valid versions (rc.11 > rc.9, final > rc). */
export function compare(a, b) {
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) if (x.core[i] !== y.core[i]) return x.core[i] - y.core[i];
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.min(x.pre.length, y.pre.length); i++) {
    const [p, q] = [x.pre[i], y.pre[i]];
    if (p === q) continue;
    const [m, n] = [p, q].map(id => /^\d+$/.test(id));
    if (m && n) return Number(p) - Number(q);
    if (m !== n) return m ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return x.pre.length - y.pre.length;
}

export function readManifest(archive) {
  const tar = gunzipSync(archive, { maxOutputLength: 4 * maxBytes });
  const text = (start, end) => tar.toString('utf8', start, end).split('\0')[0].trim();
  for (let at = 0; at + 512 <= tar.length;) {
    const entry = text(at, at + 100);
    if (!entry) break;
    const size = parseInt(text(at + 124, at + 136), 8) || 0;
    if (entry === 'package/package.json') return JSON.parse(tar.toString('utf8', at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error('Pacote sem package.json.');
}

// GitHub does not list releases in SemVer order, and /releases/latest ignores
// prereleases, so select by version. Accept only assets of this repository that
// carry the SHA-256 computed by GitHub.
function candidates(releases) {
  const found = [];
  for (const release of releases) {
    const version = /^v(.+)$/.exec(release.tag_name)?.[1];
    if (release.draft || !parse(version)) continue;
    const file = `${name}-${version}.tgz`;
    const asset = release.assets?.find(a => a.name === file);
    const hash = /^sha256:([0-9a-f]{64})$/.exec(asset?.digest)?.[1];
    const url = `https://github.com/${repo}/releases/download/v${version}/${file}`;
    if (hash && asset.browser_download_url === url && asset.size <= maxBytes) found.push({ version, hash, url });
  }
  return found.sort((a, b) => compare(b.version, a.version));
}

async function request(download, url, timeout) {
  const response = await download(url, {
    headers: { 'User-Agent': 'spig-dsh-setup' }, signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok) throw new Error('GitHub indisponível.');
  return response;
}

/**
 * Put the newest Toolkit compatible with `dsh` in `target` and return its
 * { version, hash }. Return null when the installed one must be kept: nothing
 * newer exists. `complete` is false when that installation needs repair, in
 * which case the same version is also accepted. Never selects a downgrade.
 */
export async function latestToolkit({ installed, complete, dsh, target, download = fetch, report = () => {} }) {
  const wanted = version => {
    if (!installed) return true;
    if (!parse(installed)) return false;
    const order = compare(version, installed);
    return order > 0 || (order === 0 && !complete);
  };
  report('Buscando a versão mais recente do Spig DSH Toolkit no GitHub…');
  try {
    const list = await (await request(download, `https://api.github.com/repos/${repo}/releases?per_page=100`, 20000)).json();
    const releases = candidates(list);
    if (!releases.length) throw new Error('Nenhuma release utilizável.');
    for (const { version, hash, url } of releases.filter(r => wanted(r.version)).slice(0, maxDownloads)) {
      report(`Baixando e verificando o Toolkit ${version}…`);
      const archive = Buffer.from(await (await request(download, url, 300000)).arrayBuffer());
      if (createHash('sha256').update(archive).digest('hex') !== hash) throw new Error('SHA-256 diferente do publicado.');
      const manifest = readManifest(archive);
      if (manifest.name !== name || manifest.version !== version) throw new Error('Pacote inesperado.');
      if (manifest.engines?.dsh !== dsh) {
        report(`O Toolkit ${version} não é compatível com o DSH ${dsh}. Verificando a versão anterior…`);
        continue;
      }
      await writeFile(target, archive);
      return { version, hash };
    }
    if (installed && complete) {
      report(`O Toolkit ${installed} instalado já é o mais recente para o DSH ${dsh}.`);
      return null;
    }
  } catch { /* offline, rate limit or refused bytes: use only the pinned copy below */ }
  if (wanted(embedded.version)) {
    report(`Não foi possível obter no GitHub uma versão compatível do Toolkit. Usando a ${embedded.version} incluída no instalador; depois, use o botão de atualização do próprio Toolkit no DSH.`);
    return embedded;
  }
  if (installed && complete) report(`Não foi possível consultar o GitHub. Mantendo o Toolkit ${installed} instalado.`);
  return null;
}
