/**
 * Gate único do mapa do código (rotas por tarefa + espelho do bloco curado,
 * mais o orçamento de contexto R1–R4).
 *
 * O que este script garante (e o que ele NÃO garante):
 * - mapa raiz (`MAPA-*.md`) tem o heading `## Rotas por tarefa` com uma tabela de
 *   4 colunas (`id | pedido/sinônimos | primeiro arquivo | prova/guia`), IDs
 *   kebab-case únicos, `|` não escapado e pelo menos um link Markdown relativo
 *   nas duas últimas colunas;
 * - todo destino da tabela existe, é arquivo (nunca diretório) e está no repo;
 *   sem Git, o gate falha fechado em vez de adivinhar;
 * - o bloco entre `<!-- code-map:begin -->` e `<!-- code-map:end -->` (linhas
 *   únicas exatas) aponta para o mapa (`<mapa>#rotas-por-tarefa`), cabe em
 *   `MAX_BLOCK_CHARS` (contagem sobre o bloco normalizado) e está espelhado
 *   verbatim no `AGENTS.md`;
 * - `--sync` reescreve SÓ esse bloco no `AGENTS.md`, preservando BOM, EOL real
 *   do arquivo, prefixo e sufixo byte a byte, e não escreve nada quando o
 *   próprio `AGENTS.md` não tem os marcadores ou quando a validação falha.
 * - R1: `AGENTS.md` da raiz ≤ `MAX_AGENTS_BYTES` (5000 B UTF-8);
 * - R2/R3/R4: `.ignore` da raiz obrigatório e rastreado, texto grande
 *   (≥200 KiB) coberto, guias de agente aninhados efetivamente fora da busca
 *   (inclusive via `rg --files`) e nenhum padrão obsoleto.
 *
 * O resto do mapa é manual de propósito: cobertura de inventário (órfãos,
 * versão, contagens, bytes de bundle) vive no gate nativo de cada repo e não é
 * duplicada aqui.
 *
 * Uso:
 *   node scripts/code-map.mjs --check
 *   node scripts/code-map.mjs --sync
 *   node scripts/code-map.mjs --check --root=<repo> --map=MAPA-SUPERVISOR.md
 *
 * API (usada por `scripts/check.mjs` e por `test/code-map.test.mjs`):
 *   checkCodeMap({ root, mapName, listRepoFiles })
 *   syncCodeMap({ root, mapName, listRepoFiles })
 * `listRepoFiles` é a lista de caminhos relativos rastreados; injetável para
 * fixture. Quando omitida, vem de `git ls-files` (fallback mudos não existem).
 *
 * Busca efetiva (R3 guias aninhados): além de exigir cobertura no `.ignore`
 * da raiz, o gate confere a busca real com UM `rg --files` em lote, SOMENTE
 * quando há guias aninhados candidatos. Sem candidatos, rg nem é chamado
 * (sem dependência, sem falha). Com candidatos, rg ausente ou com falha =
 * gate falha fechado. Flags `--no-config --no-ignore-global
 * --no-ignore-parent` isolam de config externa (RIPGREP_CONFIG_PATH e
 * gitignore global/ancestral); o `.ignore` filho vence a raiz no rg, então
 * `raiz oculta + filho reabre` (`!AGENTS.md`) é acusado mesmo com a raiz
 * verde. Dependência: ripgrep (`rg`) no PATH, só para guias aninhados.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Diretórios de probe do R4, removidos ao fim de cada `checkIgnoreBudget`. */
const probeDirs = [];
function clearProbes() {
  while (probeDirs.length > 0) {
    const dir = probeDirs.pop();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort: temp de probe não pode derrubar o gate
    }
  }
}

/**
 * Repo git vazio usado como `cwd` dos probes. Existe para isolar a medição do
 * `.gitignore` do repo: dentro do repo real um `.gitignore` que casa o mesmo
 * caminho vence a última palavra e esconde tanto a cobertura do `.ignore`
 * quanto a linha `!` (que viraria falso obsoleto). O parser continua sendo o
 * git — só tiramos o ruído do `.gitignore`.
 */
let probeRepo = null;
function probeRepoDir() {
  if (probeRepo) return probeRepo;
  const dir = mkdtempSync(join(tmpdir(), 'dsh-code-map-repo-'));
  probeDirs.push(dir);
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore', env: { ...process.env, GIT_CONFIG_COUNT: '0' } });
  probeRepo = dir;
  return dir;
}

export const CODE_MAP_BEGIN = '<!-- code-map:begin -->';
export const CODE_MAP_END = '<!-- code-map:end -->';
/** Teto de caracteres do bloco curado normalizado, entre os marcadores. */
export const MAX_BLOCK_CHARS = 900;
/** Mínimo útil de rotas na tabela. */
export const MIN_ROUTES = 4;
/**
 * R1 — orçamento de contexto do AGENTS.md da raiz, em bytes UTF-8. Acima disto
 * o arquivo deixa de ser instrução e vira leitura obrigatória em toda sessão.
 */
export const MAX_AGENTS_BYTES = 5000;
/** R3 — fronteira de "texto grande": a partir disto precisa de cobertura. */
export const LARGE_TEXT_BYTES = 200 * 1024;
/** R3 — só texto entra na regra; binário grande (vídeo, APK) não. */
export const TEXT_EXTENSIONS = [
  '.js', '.mjs', '.cjs', '.json', '.map', '.md', '.css', '.html',
  '.txt', '.yaml', '.yml', '.ts', '.ps1', '.cmd',
];
export const ROUTES_HEADING = '## Rotas por tarefa';
const AGENTS_FILE = 'AGENTS.md';
const IGNORE_FILE = '.ignore';
/** Guias de agente aninhados: qualquer tamanho, precisam sair da busca. */
const NESTED_AGENT_FILE = /(^|\/)(AGENTS|CLAUDE)\.md$/u;
const MAP_FILE_PATTERN = /^MAPA-[^\s/\\]*\.md$/u;
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const LINK_PATTERN = /\[[^\]]*\]\(([^)]*)\)/gu;

function defaultRoot() {
  return join(dirname(fileURLToPath(import.meta.url)), '..');
}

/** Linhas com offsets reais, preservando o EOL de origem. */
function scanLines(text) {
  const lines = [];
  let start = 0;
  while (start <= text.length) {
    const nl = text.indexOf('\n', start);
    const contentEnd = nl === -1 ? text.length : nl;
    let content = text.slice(start, contentEnd);
    const eol = nl === -1 ? '' : content.endsWith('\r') ? '\r\n' : '\n';
    if (content.endsWith('\r')) content = content.slice(0, -1);
    // `start`/`end` cobrem a linha inteira, EOL incluso: slice fora dos
    // marcadores preserva CRLF byte a byte.
    const end = nl === -1 ? text.length : nl + 1;
    lines.push({ text: content, start, end, eol });
    if (nl === -1) break;
    start = nl + 1;
  }
  return lines;
}

function normalizeBlock(content) {
  return content
    .split(/\r?\n/u)
    .map((line) => line.replace(/[ \t]+$/u, ''))
    .join('\n')
    .replace(/\n+$/u, '');
}

function markerScan(text) {
  const lines = scanLines(text);
  const begin = [];
  const end = [];
  for (const line of lines) {
    // BOM na 1ª linha não pode esconder um marcador.
    const text = line.text.replace(/^\uFEFF/u, '');
    if (text === CODE_MAP_BEGIN) begin.push(line);
    else if (text === CODE_MAP_END) end.push(line);
  }
  return { lines, begin, end };
}

function normalizeRepoPath(rel) {
  return rel.replace(/\\/gu, '/').replace(/^\.\//u, '');
}

function readRepoFiles(root) {
  try {
    const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      env: { ...process.env, GIT_CONFIG_COUNT: '0' },
    });
    return out
      .split('\u0000')
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map(normalizeRepoPath);
  } catch {
    return null;
  }
}

function resolveMapName({ root, mapName }) {
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch (error) {
    return { errors: [`não foi possível listar a raiz do repo (${root}): ${error.message}`] };
  }
  if (mapName) {
    if (entries.some((entry) => entry.isFile() && entry.name === mapName)) return { mapName };
    return { errors: [`mapa raiz não encontrado: ${mapName}`] };
  }
  const maps = entries.filter((entry) => entry.isFile() && MAP_FILE_PATTERN.test(entry.name)).map((entry) => entry.name).sort();
  if (maps.length === 0) return { errors: [`mapa raiz MAPA-*.md não encontrado em ${root}`] };
  if (maps.length > 1) return { errors: [`mapa raiz ambíguo: ${maps.join(', ')} (use --map=)`] };
  return { mapName: maps[0] };
}

function readText(file) {
  try {
    return { text: readFileSync(file, 'utf8') };
  } catch (error) {
    return { error: `não foi possível ler ${file}: ${error.message}` };
  }
}

function blockOf(scan, label, beginMarker, endMarker) {
  const errors = [];
  if (scan.begin.length === 0) errors.push(`${label}: marcador ausente ${beginMarker}`);
  if (scan.end.length === 0) errors.push(`${label}: marcador ausente ${endMarker}`);
  if (scan.begin.length > 1) errors.push(`${label}: marcador duplicado ${beginMarker} (${scan.begin.length}×)`);
  if (scan.end.length > 1) errors.push(`${label}: marcador duplicado ${endMarker} (${scan.end.length}×)`);
  if (errors.length > 0) return { errors };
  const beginLine = scan.begin[0];
  const endLine = scan.end[0];
  if (beginLine.start > endLine.start) {
    return { errors: [`${label}: marcadores invertidos (${endMarker} antes de ${beginMarker})`] };
  }
  const content = scan.lines
    .slice(
      scan.lines.indexOf(beginLine) + 1,
      scan.lines.indexOf(endLine),
    )
    .map((line) => line.text)
    .join('\n');
  return { beginLine, endLine, content };
}

function extractLinks(cell) {
  const links = [];
  for (const match of cell.matchAll(LINK_PATTERN)) links.push(match[1].trim());
  return links;
}

function destinationError(root, dest, repoFiles) {
  if (dest === '') return 'link com destino vazio';
  if (/^[A-Za-z]:[\\/]/u.test(dest)) return `destino absoluto (drive): ${dest}`;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(dest)) return `destino com esquema/URL: ${dest}`;
  if (dest.startsWith('/') || dest.startsWith('\\')) return `destino absoluto: ${dest}`;
  if (dest.includes('#')) return `destino com âncora: ${dest}`;
  if (/\s/u.test(dest)) return `destino com espaço: ${dest}`;
  if (dest.includes('\\')) return `destino com separador Windows: ${dest}`;
  const rel = dest.replace(/^\.\//u, '');
  if (rel.split('/').includes('..')) return `destino fora do repo: ${dest}`;
  const absolute = resolve(root, rel);
  const fromRoot = normalizeRepoPath(relative(root, absolute));
  if (fromRoot === '' || fromRoot.split('/').includes('..') || isAbsolute(fromRoot)) {
    return `destino fora do repo: ${dest}`;
  }
  const stat = statSync(absolute, { throwIfNoEntry: false });
  if (!stat) return `destino não existe: ${dest}`;
  if (stat.isDirectory()) return `destino é diretório, precisa ser arquivo: ${dest}`;
  if (!repoFiles.has(fromRoot)) return `destino não está no repo rastreado: ${dest}`;
  return null;
}

function splitRow(line) {
  const inner = line.trim().replace(/^\|/u, '').replace(/\|$/u, '');
  return inner.split('|').map((cell) => cell.trim());
}

/** Linhas de padrão do `.ignore`, com número de linha real e flag de negação. */
function ignorePatterns(text) {
  const patterns = [];
  scanLines(text).forEach((line, index) => {
    const raw = line.text.replace(/\s+$/u, '');
    // Comentário (mesmo indentado) e linha vazia não são padrões.
    if (raw.trim() === '' || raw.trimStart().startsWith('#')) return;
    patterns.push({
      line: line.text,
      lineNumber: index + 1,
      pattern: raw,
      negated: raw.startsWith('!'),
    });
  });
  return patterns;
}

/**
 * Roda `git check-ignore -v --no-index --stdin -z` com `core.excludesFile`
 * apontando para o arquivo dado. O git é o parser: nada de glob reimplementado.
 * Passamos o `-c` sempre explícito para nunca depender da config do usuário.
 * Devolve o mapa `path -> { source, lineNumber, pattern, negated }` do último
 * match, ou `null` quando o git não respondeu.
 */
function checkIgnore(root, excludesFile, paths) {
  if (paths.length === 0) return new Map();
  let out;
  try {
    out = execFileSync(
      'git',
      ['-c', `core.excludesFile=${excludesFile}`, 'check-ignore', '--no-index', '-v', '--stdin', '-z'],
      {
        cwd: root,
        input: `${paths.join('\u0000')}\u0000`,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_CONFIG_COUNT: '0' },
      },
    );
  } catch (error) {
    // exit 1 = nenhum caminho casou padrão algum; qualquer outro é falha real.
    if (error.status === 1) return new Map();
    return null;
  }
  const fields = out.split('\u0000');
  const matches = new Map();
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const source = fields[i];
    const lineNumber = fields[i + 1];
    const pattern = fields[i + 2];
    const path = fields[i + 3];
    if (!path) continue;
    matches.set(normalizeRepoPath(path), {
      source: normalizeRepoPath(source),
      lineNumber: Number(lineNumber),
      pattern,
      negated: pattern.startsWith('!'),
    });
  }
  return matches;
}

/**
 * Lista efetiva da busca textual com UM `rg --files -0` em lote.
 *
 * O rg respeita a hierarquia de `.ignore` (filho vence a raiz), então
 * detecta o falso verde que o `git check-ignore` da raiz não vê: raiz
 * oculta + `.ignore` filho com `!` reabre e o guia continua pesquisável.
 * Flags `--no-config --no-ignore-global --no-ignore-parent` isolam de
 * config externa (RIPGREP_CONFIG_PATH, gitignore global e ancestrais fora
 * do repo); sem guias candidatos o chamador nem invoca (sem custo).
 * Devolve o `Set` de caminhos normalizados ou `null` quando o rg está
 * ausente ou falha (o chamador falha fechado).
 */
function rgEffectiveFiles(root) {
  let out;
  try {
    out = execFileSync(
      'rg',
      ['--no-config', '--no-ignore-global', '--no-ignore-parent', '--files', '-0'],
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_CONFIG_COUNT: '0' },
      },
    );
  } catch {
    return null;
  }
  const files = new Set();
  for (const entry of out.split('\u0000')) {
    if (entry === '') continue;
    files.add(normalizeRepoPath(entry));
  }
  return files;
}

/**
 * R2/R3/R4 — orçamento de contexto da busca textual.
 *
 * Cobertura só vale quando o match vem do `.ignore` (filtro por `source`):
 * `.gitignore` é regra de git, não de busca. Fonte grande pode estar ignorada
 * ou explicitamente negada (`!`) — negar é a allowlist visível da fonte grande
 * editada à mão, e é auditada pelo R4 como qualquer outro padrão. Guia de
 * agente aninhado é o oposto: precisa estar EFETIVAMENTE oculto, então a
 * regra vencedora tem de vir do `.ignore` E não ser negada (`!` re-inclui =
 * continua pesquisável). Se um guia também exceder 200 KiB, prevalece a
 * obrigação de ocultá-lo.
 */
function checkIgnoreBudget({ root, repoFiles }) {
  const errors = [];
  const repoSet = new Set(repoFiles.map(normalizeRepoPath));
  const existing = repoFiles
    .map(normalizeRepoPath)
    .map((rel) => {
      const stat = statSync(join(root, rel), { throwIfNoEntry: false });
      return stat?.isFile() ? { rel, size: stat.size } : null;
    })
    .filter(Boolean);

  const ignorePath = join(root, IGNORE_FILE);
  const ignoreRead = readText(ignorePath);
  if (ignoreRead.error) {
    errors.push(`${IGNORE_FILE}: ausente na raiz — crie-o (texto grande e guia aninhado precisam ficar fora da busca textual)`);
    return { errors };
  }
  if (!repoSet.has(IGNORE_FILE)) {
    errors.push(`${IGNORE_FILE}: fora da listagem do repo (rastreado ou untracked não-ignorado) — o gate precisa vê-lo versionado`);
  }

  const patterns = ignorePatterns(ignoreRead.text);
  const ignoreSource = normalizeRepoPath(ignorePath);

  // Um único `check-ignore` com todos os caminhos existentes serve às três
  // regras: cobertura (R3), guias aninhados (R3) e obsolescência (R4).
  const matches = checkIgnore(root, ignorePath, existing.map((entry) => entry.rel));
  if (matches === null) {
    errors.push(`${IGNORE_FILE}: git check-ignore falhou — sem parser de glob não há como validar cobertura (gate falha fechado)`);
    return { errors };
  }

  const coveredByIgnore = (rel) => {
    const match = matches.get(rel);
    return Boolean(match) && match.source === ignoreSource;
  };

  // Guia aninhado exige ocultação efetiva: a regra vencedora vem do
  // `.ignore` e NÃO é negada. Só a origem não basta — `!caminho` casa o
  // `.ignore` como source mas mantém o arquivo pesquisável.
  const hiddenByIgnore = (rel) => {
    const match = matches.get(rel);
    return Boolean(match) && match.source === ignoreSource && !match.negated;
  };

  // R3 — texto grande precisa de cobertura.
  for (const { rel, size } of existing) {
    if (size < LARGE_TEXT_BYTES) continue;
    if (!TEXT_EXTENSIONS.some((ext) => rel.endsWith(ext))) continue;
    if (coveredByIgnore(rel)) continue;
    errors.push(
      `${rel}: ${size} bytes de texto excedem 200 KB e não está coberto pelo ${IGNORE_FILE} — adicione um padrão, ou a linha !${rel} se for fonte editada à mão`,
    );
  }

  // R3 — guias de agente aninhados: qualquer tamanho, efetivamente ocultos.
  for (const { rel } of existing) {
    if (rel === AGENTS_FILE || !NESTED_AGENT_FILE.test(rel)) continue;
    if (hiddenByIgnore(rel)) continue;
    errors.push(
      `${rel}: guia de agente aninhado precisa ficar fora da busca — adicione o caminho ao ${IGNORE_FILE}`,
    );
  }

  // R3 — busca efetiva: `.ignore` filho vence a raiz no rg. Raiz oculta +
  // filho com `!` reabre = falso verde do `check-ignore` (que só vê a raiz).
  // Consulta o rg em lote único SOMENTE se há guias candidatos; sem
  // candidatos, nem invoca. Fail-closed: rg ausente/falha com candidatos =
  // erro (sem busca efetiva não há como provar ocultação).
  const nestedCandidates = existing
    .map((entry) => entry.rel)
    .filter((rel) => rel !== AGENTS_FILE && NESTED_AGENT_FILE.test(rel));
  if (nestedCandidates.length > 0) {
    const effective = rgEffectiveFiles(root);
    if (effective === null) {
      errors.push(
        `${IGNORE_FILE}: rg --files falhou — sem busca efetiva não há como validar ocultação de guia aninhado (gate falha fechado; instale ripgrep/rg no PATH)`,
      );
    } else {
      for (const rel of nestedCandidates) {
        if (hiddenByIgnore(rel) && effective.has(rel)) {
          errors.push(
            `${rel}: guia de agente aninhado visível na busca efetiva (rg --files lista) — .ignore da subpasta reabre o que a raiz oculta; remova o ! do .ignore filho ou oculte de fato`,
          );
        }
      }
    }
  }

  // R4 — padrão (inclusive `!`) que não casa nenhum arquivo existente.
  // Cada linha é avaliada ISOLADA num `.ignore` de probe: assim um `!` da
  // allowlist não parece obsoleto só porque outra linha decidiu antes dele.
  // Só contam matches cujo source é o probe — sem isso, `.gitignore` faria
  // qualquer padrão parecer vivo.
  const probePaths = existing.map((item) => item.rel);
  try {
    const isolated = probeRepoDir();
    for (const entry of patterns) {
      const probeFile = writeProbePattern(entry.pattern);
      const probe = checkIgnore(isolated, probeFile, probePaths);
      if (probe === null) {
        errors.push(`${IGNORE_FILE}: git check-ignore falhou ao validar "${entry.pattern}"`);
        return { errors };
      }
      const hits = [...probe.entries()].filter(
        ([, match]) => match.source === normalizeRepoPath(probeFile),
      );
      if (hits.length === 0) {
        errors.push(
          `${IGNORE_FILE}:${entry.lineNumber}: padrão obsoleto "${entry.pattern}" não casa nenhum arquivo existente — remova ou corrija a linha`,
        );
      }
    }
  } finally {
    probeRepo = null;
    clearProbes();
  }
  return { errors };
}

/** Arquivo temporário com um único padrão, para avaliar cada linha isolada. */
function writeProbePattern(pattern) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-code-map-probe-'));
  probeDirs.push(dir);
  const file = join(dir, '.ignore');
  writeFileSync(file, pattern, 'utf8');
  return file;
}

function parseRoutes(mapText, root, repoFiles) {
  const errors = [];
  const lines = scanLines(mapText);
  const headingIdx = lines.findIndex((line) => line.text.replace(/\s+$/u, '') === ROUTES_HEADING);
  if (headingIdx === -1) {
    return { errors: [`tabela de rotas: heading ausente "${ROUTES_HEADING}"`], routes: 0 };
  }
  let idx = headingIdx + 1;
  // A tabela não precisa colar no heading: prosa de orientação entre os dois é
  // o padrão real dos mapas. Para de procurar no próximo heading de nível 2.
  while (idx < lines.length && !/^\s*\|/u.test(lines[idx].text) && !/^##\s/u.test(lines[idx].text)) idx += 1;
  const table = [];
  while (idx < lines.length && /^\s*\|/u.test(lines[idx].text)) {
    table.push(lines[idx].text);
    idx += 1;
  }
  if (table.length === 0) {
    return { errors: ['tabela de rotas ausente sob "## Rotas por tarefa"'], routes: 0 };
  }
  for (const line of table) {
    if (line.includes('\\|')) errors.push(`tabela de rotas: pipe escapado (\\|) não é permitido: ${line.trim()}`);
  }
  const header = splitRow(table[0]);
  if (header.length !== 4) {
    errors.push(`tabela de rotas: cabeçalho espera 4 colunas (id | pedido/sinônimos | primeiro arquivo | prova/guia), achei ${header.length}`);
  }
  const separator = table.length > 1 ? table[1] : '';
  if (!/^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/u.test(separator)) {
    errors.push('tabela de rotas: linha separadora do cabeçalho ausente ou inválida');
  }
  const rows = table.slice(separator === '' ? 1 : 2);
  const seen = new Map();
  for (const line of rows) {
    const cells = splitRow(line);
    if (cells.length !== 4) {
      errors.push(`tabela de rotas: linha com ${cells.length} colunas (esperado 4): ${line.trim()}`);
      continue;
    }
    const [id, intent, firstFile, proof] = cells;
    if (id.includes('`')) errors.push(`tabela de rotas: id com crase: ${id}`);
    else if (!ID_PATTERN.test(id)) errors.push(`tabela de rotas: id fora do kebab-case ASCII: ${id}`);
    if (seen.has(id)) errors.push(`tabela de rotas: id duplicado: ${id}`);
    else seen.set(id, line);
    if (intent === '') errors.push(`tabela de rotas: ${id}: coluna de intenção/sinônimos vazia`);
    for (const [label, cell] of [['primeiro arquivo', firstFile], ['prova/guia', proof]]) {
      const links = extractLinks(cell);
      if (links.length === 0) {
        errors.push(`tabela de rotas: ${id}: célula "${label}" sem link Markdown relativo`);
        continue;
      }
      for (const dest of links) {
        const problem = destinationError(root, dest, repoFiles);
        if (problem) errors.push(`tabela de rotas: ${id}: ${problem}`);
      }
    }
  }
  if (rows.length < MIN_ROUTES) {
    errors.push(`tabela de rotas: ${rows.length} rota(s), mínimo útil é ${MIN_ROUTES}`);
  }
  return { errors, routes: rows.length };
}

function validate({ root, mapName, mapText, agentsText, repoFiles }) {
  const errors = [];
  if (!repoFiles) {
    return { errors: ['lista de arquivos do repo indisponível: git ls-files falhou (gate falha fechado)'], routes: 0, blockChars: 0 };
  }
  const tracked = new Set(repoFiles.map(normalizeRepoPath));
  const mapScan = markerScan(mapText);
  const agentsScan = markerScan(agentsText);

  const mapBlock = blockOf(mapScan, mapName, CODE_MAP_BEGIN, CODE_MAP_END);
  errors.push(...(mapBlock.errors ?? []));
  const agentsBlock = blockOf(agentsScan, AGENTS_FILE, CODE_MAP_BEGIN, CODE_MAP_END);
  errors.push(...(agentsBlock.errors ?? []));

  let blockChars = 0;
  if (mapBlock.content !== undefined) {
    const content = normalizeBlock(mapBlock.content);
    blockChars = content.length;
    if (blockChars > MAX_BLOCK_CHARS) {
      errors.push(`${mapName}: bloco curado tem ${blockChars} caracteres entre marcadores (teto ${MAX_BLOCK_CHARS})`);
    }
    if (content.split('\n').filter((line) => line.trim() !== '').length < 2) {
      errors.push(`${mapName}: bloco curado curto demais (mínimo de 2 linhas úteis)`);
    }
    const pointer = `(${mapName}#rotas-por-tarefa)`;
    if (!content.includes(pointer)) {
      errors.push(`${mapName}: bloco curado não aponta para ${pointer}`);
    }
  }

  const routes = parseRoutes(mapText, root, tracked);
  errors.push(...routes.errors);

  // R1 — orçamento de contexto do guia raiz.
  const agentsBytes = Buffer.byteLength(agentsText, 'utf8');
  if (agentsBytes > MAX_AGENTS_BYTES) {
    errors.push(
      `${AGENTS_FILE}: ${agentsBytes} bytes UTF-8 excede o teto de ${MAX_AGENTS_BYTES} — mova seções para docs/ e deixe ponteiro (o guia entra em toda sessão)`,
    );
  }

  // R2/R3/R4 — busca textual: `.ignore` obrigatório, texto grande coberto,
  // guias aninhados fora da busca e nenhum padrão obsoleto.
  errors.push(...checkIgnoreBudget({ root, repoFiles }).errors);

  if (mapBlock.content !== undefined && agentsBlock.content !== undefined) {
    const expected = normalizeBlock(mapBlock.content);
    const actual = normalizeBlock(agentsBlock.content);
    if (expected !== actual) {
      errors.push(`${AGENTS_FILE}: espelho divergente do bloco de ${mapName} (rode --sync)`);
    }
  }
  return { errors, routes: routes.routes, blockChars };
}

function safeRead(root, rel) {
  const file = join(root, rel);
  const read = readText(file);
  return read;
}

/**
 * Verificação somente-leitura.
 * @returns {{ok: boolean, errors: string[], mapName?: string, routes?: number, blockChars?: number}}
 */
export function checkCodeMap({ root = defaultRoot(), mapName, listRepoFiles } = {}) {
  const resolvedRoot = resolve(root);
  const picked = resolveMapName({ root: resolvedRoot, mapName });
  if (picked.errors) return { ok: false, errors: picked.errors, mapName: picked.mapName };
  const mapRead = safeRead(resolvedRoot, picked.mapName);
  if (mapRead.error) return { ok: false, errors: [mapRead.error], mapName: picked.mapName };
  const agentsRead = safeRead(resolvedRoot, AGENTS_FILE);
  if (agentsRead.error) return { ok: false, errors: [agentsRead.error], mapName: picked.mapName };
  const repoFiles = Array.isArray(listRepoFiles) ? listRepoFiles.map(normalizeRepoPath) : readRepoFiles(resolvedRoot);
  const result = validate({
    root: resolvedRoot,
    mapName: picked.mapName,
    mapText: mapRead.text,
    agentsText: agentsRead.text,
    repoFiles,
  });
  return {
    ok: result.errors.length === 0,
    errors: result.errors,
    mapName: picked.mapName,
    routes: result.routes,
    blockChars: result.blockChars,
  };
}

/**
 * Espelha o bloco do mapa no AGENTS.md. Valida primeiro; só escreve quando o
 * AGENTS.md tem os dois marcadores e a validação passou. Preserva BOM, EOL e
 * todo o texto fora dos marcadores; idempotente (não reescreve se idêntico).
 */
export function syncCodeMap({ root = defaultRoot(), mapName, listRepoFiles } = {}) {
  const resolvedRoot = resolve(root);
  const picked = resolveMapName({ root: resolvedRoot, mapName });
  if (picked.errors) return { ok: false, written: false, errors: picked.errors };
  const mapRead = safeRead(resolvedRoot, picked.mapName);
  if (mapRead.error) return { ok: false, written: false, errors: [mapRead.error] };
  const agentsRead = safeRead(resolvedRoot, AGENTS_FILE);
  if (agentsRead.error) return { ok: false, written: false, errors: [agentsRead.error] };
  const repoFiles = Array.isArray(listRepoFiles) ? listRepoFiles.map(normalizeRepoPath) : readRepoFiles(resolvedRoot);

  const checked = validate({
    root: resolvedRoot,
    mapName: picked.mapName,
    mapText: mapRead.text,
    agentsText: agentsRead.text,
    repoFiles,
  });
  const blocking = checked.errors.filter((error) => !/espelho divergente/u.test(error));
  if (blocking.length > 0) {
    return { ok: false, written: false, errors: blocking, mapName: picked.mapName };
  }

  const mapScan = markerScan(mapRead.text);
  const mapBlock = blockOf(mapScan, picked.mapName, CODE_MAP_BEGIN, CODE_MAP_END);
  const agentsScan = markerScan(agentsRead.text);
  const agentsBlock = blockOf(agentsScan, AGENTS_FILE, CODE_MAP_BEGIN, CODE_MAP_END);
  if (mapBlock.errors || agentsBlock.errors) {
    return { ok: false, written: false, errors: [...(mapBlock.errors ?? []), ...(agentsBlock.errors ?? [])], mapName: picked.mapName };
  }

  const targetText = agentsRead.text;
  const eol = targetText.includes('\r\n') ? '\r\n' : '\n';
  const blockLines = mapScan.lines
    .slice(mapScan.lines.indexOf(mapBlock.beginLine), mapScan.lines.indexOf(mapBlock.endLine) + 1)
    .map((line) => line.text);
  const replacement = blockLines.join(eol);
  // Fatiar no fim do TEXTO do marcador final (sem o EOL dele): o EOL original
  // depois do marcador continua sendo bytes do sufixo preservado.
  const endOffset = agentsBlock.endLine.start + agentsBlock.endLine.text.length;
  const output = `${targetText.slice(0, agentsBlock.beginLine.start)}${replacement}${targetText.slice(endOffset)}`;

  const after = validate({
    root: resolvedRoot,
    mapName: picked.mapName,
    mapText: mapRead.text,
    agentsText: output,
    repoFiles,
  });
  if (after.errors.length > 0) {
    return { ok: false, written: false, errors: after.errors, mapName: picked.mapName };
  }
  if (output === targetText) {
    return {
      ok: true,
      written: false,
      errors: [],
      mapName: picked.mapName,
      routes: after.routes,
      blockChars: after.blockChars,
    };
  }
  writeFileSync(join(resolvedRoot, AGENTS_FILE), output, 'utf8');
  return { ok: true, written: true, errors: [], mapName: picked.mapName, routes: after.routes, blockChars: after.blockChars };
}

function parseCli(argv) {
  const options = { mode: 'check' };
  for (const arg of argv) {
    if (arg === '--check') options.mode = 'check';
    else if (arg === '--sync') options.mode = 'sync';
    else if (arg.startsWith('--root=')) options.root = arg.slice('--root='.length);
    else if (arg.startsWith('--map=')) options.mapName = arg.slice('--map='.length);
    else if (arg === '--help' || arg === '-h') options.mode = 'help';
    else return { error: `argumento não reconhecido: ${arg}` };
  }
  return options;
}

function main(argv) {
  const options = parseCli(argv);
  if (options.error) {
    console.error(`code-map: ${options.error}\nuso: node scripts/code-map.mjs [--check|--sync] [--root=<repo>] [--map=<arquivo>]`);
    return 2;
  }
  if (options.mode === 'help') {
    console.log('uso: node scripts/code-map.mjs [--check|--sync] [--root=<repo>] [--map=<arquivo>]');
    return 0;
  }
  const result = options.mode === 'sync' ? syncCodeMap(options) : checkCodeMap(options);
  if (!result.ok) {
    console.error(`code-map: ${result.errors.length} problema(s):\n- ${result.errors.join('\n- ')}`);
    return 1;
  }
  const scope = `mapa ${result.mapName}, ${result.routes} rotas, bloco de ${result.blockChars} caracteres`;
  if (options.mode === 'sync') {
    console.log(result.written ? `code-map sync ok: ${scope} espelhado em ${AGENTS_FILE}.` : `code-map sync ok: ${scope} já espelhado (nada reescrito).`);
  } else {
    console.log(`code-map ok: ${scope} entre marcadores, espelho em ${AGENTS_FILE} em dia.`);
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exitCode = main(process.argv.slice(2));
}
