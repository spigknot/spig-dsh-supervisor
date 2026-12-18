/**
 * Contrato de `scripts/code-map.mjs` — gate único do mapa do código.
 *
 * Todo o teste usa fixture em diretório temporário (`os.tmpdir()`, ou seja o
 * `TEMP` do processo), nunca o mapa real do repo: o gate vale igual nos dois
 * repositórios e não pode depender do conteúdo do mapa do dia.
 *
 * Regressões travadas aqui:
 * - marcadores `code-map:begin`/`end` ausentes, duplicados ou invertidos, no
 *   `AGENTS.md` e no mapa raiz;
 * - bloco entre marcadores acima de `MAX_BLOCK_CHARS`, curto demais ou sem o
 *   ponteiro `mapa#rotas-por-tarefa`;
 * - tabela `## Rotas por tarefa`: 4 colunas, ID kebab-case único e mínimo de
 *   rotas, `|` escapado, `>= 1` link relativo nas duas últimas colunas;
 * - destinos: inexistente, diretório, fora do repo, com âncora, com espaço ou
 *   absoluto — todos recusados (nada de fallback mudo);
 * - `--sync`: preserva BOM/EOL/prefixo/sufixo byte a byte, é idempotente e não
 *   escreve nada quando a validação falha;
 * - CLI `--check`/`--sync` com código de saída 0/1;
 * - R3 busca efetiva: raiz oculta + `.ignore` filho com `!` reabre (falso
 *   verde) — REPROVA via `rg --files` em lote só com guias candidatos,
 *   `--no-config --no-ignore-global --no-ignore-parent`, fail-closed sem rg,
 *   casos reabre/continua oculto e ordem/prioridade (filho vence a raiz);
 * - R4 basename sem barra com alvo só em subdiretório continua vivo.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  CODE_MAP_BEGIN,
  CODE_MAP_END,
  LARGE_TEXT_BYTES,
  MAX_AGENTS_BYTES,
  MAX_BLOCK_CHARS,
  MIN_ROUTES,
  checkCodeMap,
  syncCodeMap,
} from '../scripts/code-map.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/code-map.mjs', import.meta.url));
const MAP = 'MAPA-FIXTURE.md';
const AGENTS = 'AGENTS.md';

const tempRoots = [];
after(() => {
  for (const root of tempRoots) rmSync(root, { recursive: true, force: true });
});

function tempRepo(label) {
  const root = mkdtempSync(join(tmpdir(), `dsh-code-map-${label}-`));
  tempRoots.push(root);
  return root;
}

function write(root, rel, content) {
  const file = join(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

/** Bloco curado de fixture; `pad` infla o conteúdo para testar o teto. */
function blockFor(mapName, options = {}) {
  const { pointer = true, steps = 4, pad = 0 } = options;
  const lines = [
    pointer
      ? `Rotas por tarefa: [Rotas por tarefa](${mapName}#rotas-por-tarefa).`
      : 'Rotas por tarefa: abra o mapa.',
  ];
  for (let i = 1; i <= steps; i += 1) {
    lines.push(`${i}. Passo ${i} do roteiro: abra só o primeiro arquivo da rota.`);
  }
  if (pad > 0) lines.push('x'.repeat(pad));
  return [CODE_MAP_BEGIN, ...lines, CODE_MAP_END].join('\n');
}

function table(rows) {
  return [
    '| id | Pedido / sinônimos | Primeiro arquivo | Prova / guia |',
    '|---|---|---|---|',
    ...rows.map((cells) => `| ${cells.join(' | ')} |`),
  ].join('\n');
}

/** Mapa raiz completo: bloco curado + heading de rotas + tabela. */
function mapText(mapName, rows, block = blockFor(mapName), eol = '\n') {
  return [`# MAPA de fixture`, '', block, '', '## Rotas por tarefa', '', table(rows), ''].join(eol);
}

function destsOf(rows) {
  const dests = [];
  for (const cells of rows) {
    for (const match of cells.join(' ').matchAll(/\[[^\]]*\]\(([^)]*)\)/gu)) dests.push(match[1]);
  }
  return dests;
}

/** Cria os destinos das rotas (fixture mínima de repo). */
function writeDests(root, rows) {
  for (const rel of destsOf(rows)) write(root, rel, `// fixture ${rel}\n`);
  return destsOf(rows);
}

const ROWS = [
  ['rota-um', 'pedido um, sinônimo um, alias um', '[rota-um.js](src/rota-um.js)', '[rota-um.test.mjs](test/rota-um.test.mjs)'],
  ['rota-dois', 'pedido dois, sinônimo dois', '[rota-dois.js](src/rota-dois.js)', '[rota-dois.test.mjs](test/rota-dois.test.mjs)'],
  ['rota-tres', 'pedido três, sinônimo três', '[rota-tres.js](src/rota-tres.js)', '[rota-tres.test.mjs](test/rota-tres.test.mjs)'],
  ['rota-quatro', 'pedido quatro, sinônimo quatro', '[rota-quatro.js](src/rota-quatro.js)', '[rota-quatro.test.mjs](test/rota-quatro.test.mjs)'],
  ['rota-cinco', 'pedido cinco, sinônimo cinco', '[rota-cinco.js](src/rota-cinco.js)', '[rota-cinco.test.mjs](test/rota-cinco.test.mjs)'],
];

/**
 * `.ignore` padrão de fixture: cobre o mapa raiz (R4 exige que todo padrão
 * case um arquivo existente) e mantém a fixture pequena fora do teto R3.
 */
const DEFAULT_IGNORE = ['MAPA-*.md'];

function makeRepo(label, options = {}) {
  const {
    mapName = MAP,
    block = blockFor(mapName),
    agentsBlock = block,
    routes = ROWS,
    skipFiles = [],
    git = true,
    ignore = DEFAULT_IGNORE,
    agentsExtra = '',
    files: extraFiles = [],
  } = options;
  const root = tempRepo(label);
  const files = [];
  for (const rel of [...destsOf(routes), mapName, AGENTS]) {
    if (skipFiles.includes(rel) || files.includes(rel)) continue;
    files.push(rel);
    write(root, rel, `conteúdo de ${rel}\n`);
  }
  for (const rel of extraFiles) {
    if (files.includes(rel)) continue;
    files.push(rel);
  }
  write(root, mapName, mapText(mapName, routes, block));
  write(root, AGENTS, `# AGENTS de fixture\n\n${agentsBlock}\n\nTexto depois do bloco.\n${agentsExtra}`);
  if (ignore !== null) {
    write(root, '.ignore', [...ignore, ''].join('\n'));
    files.push('.ignore');
  }
  if (git) execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  return { root, mapName, files, block };

}

function expectError(result, pattern) {
  assert.equal(result.ok, false, 'a fixture deveria falhar');
  const text = result.errors.join('\n');
  assert.match(text, pattern, `erro esperado ${pattern}; recebido:\n${text}`);
}

describe('code-map: mapa válido passa e reporta o que mediu', () => {
  it('--check aceita fixture íntegra e conta rotas e bloco', () => {
    const { root, mapName, files } = makeRepo('ok');
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.errors.length, 0, result.errors.join('\n'));
    assert.equal(result.ok, true);
    assert.equal(result.mapName, mapName);
    assert.equal(result.routes, ROWS.length);
    assert.ok(result.blockChars >= 0 && result.blockChars <= MAX_BLOCK_CHARS);
  });

  it('autodetecta o mapa raiz quando só um candidato existe', () => {
    const root = tempRepo('autodetect');
    execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
    const mapName = 'MAPA-TOOLKIT.md';
    write(root, mapName, mapText(mapName, ROWS));
    write(root, AGENTS, `# agentes\n\n${blockFor(mapName)}\n`);
    const files = [...destsOf(ROWS), mapName, AGENTS, '.ignore'];
    for (const rel of destsOf(ROWS)) write(root, rel, '// fixture\n');
    write(root, '.ignore', '# fixture\nMAPA-*.md\n');
    const result = checkCodeMap({ root, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
    assert.equal(result.mapName, mapName);
  });

  it('recusa autodetecção ambígua (dois mapas raiz)', () => {
    const { root, mapName, files } = makeRepo('ambiguous', { mapName: 'MAPA-TOOLKIT.md' });
    write(root, 'MAPA-SUPERVISOR.md', mapText('MAPA-SUPERVISOR.md', ROWS, blockFor('MAPA-SUPERVISOR.md')));
    expectError(checkCodeMap({ root, listRepoFiles: [...files, 'MAPA-SUPERVISOR.md'] }), /ambígu|ambigua/i);
    assert.equal(mapName, 'MAPA-TOOLKIT.md');
  });
});

describe('code-map: marcadores do bloco curado', () => {
  it('acusa marcador ausente no AGENTS.md', () => {
    const { root, mapName, files } = makeRepo('no-marker', { agentsBlock: 'Sem marcadores aqui.' });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /marcador ausente/);
  });

  it('acusa marcador ausente no mapa raiz', () => {
    const { root, mapName, files } = makeRepo('no-marker-map', { block: 'Mapa sem marcadores.' });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /marcador ausente/);
  });

  it('acusa marcador duplicado', () => {
    const { root, mapName, files } = makeRepo('dup-marker');
    const block = blockFor(mapName);
    write(root, AGENTS, `# agentes\n\n${block}\n\n${block}\n`);
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /duplicado/);
  });

  it('acusa marcadores invertidos', () => {
    const { root, mapName, files } = makeRepo('inverted');
    const block = `${CODE_MAP_END}\nRotas por tarefa: [x](${mapName}#rotas-por-tarefa).\n${CODE_MAP_BEGIN}`;
    write(root, AGENTS, `# agentes\n\n${block}\n`);
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /invertid/);
  });

  it('ignora menção em prosa (marcador só vale como linha exata)', () => {
    const { root, mapName, files } = makeRepo('prose');
    const text = readFileSync(join(root, mapName), 'utf8');
    write(root, mapName, `${text}\n- Prosa cita \`${CODE_MAP_BEGIN}\` e \`${CODE_MAP_END}\` sem virar marcador.\n`);
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });
});

describe('code-map: conteúdo do bloco', () => {
  it('recusa bloco acima do teto de caractere', () => {
    const { root, mapName, files } = makeRepo('big-block', {
      block: blockFor(MAP, { pad: MAX_BLOCK_CHARS }),
    });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /900|teto|caractere/i);
  });

  it('recusa bloco sem o ponteiro mapa#rotas-por-tarefa', () => {
    const { root, mapName, files } = makeRepo('no-pointer', {
      block: blockFor(MAP, { pointer: false }),
    });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /rotas-por-tarefa/);
  });

  it('acusa espelho divergente entre mapa e AGENTS.md', () => {
    const { root, mapName, files } = makeRepo('drift', {
      agentsBlock: blockFor(MAP, { steps: 2 }),
    });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /espelho/i);
  });

  it('aceita CRLF no AGENTS.md e no mapa', () => {
    const { root, mapName, files } = makeRepo('crlf');
    const block = blockFor(mapName).replace(/\n/gu, '\r\n');
    write(root, mapName, mapText(mapName, ROWS, block, '\r\n'));
    write(root, AGENTS, `# agentes\r\n\r\n${block}\r\n`);
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });
});

describe('code-map: tabela Rotas por tarefa', () => {
  it('acusa heading ausente', () => {
    const { root, mapName, files } = makeRepo('no-heading');
    write(root, mapName, `# mapa\n\n${blockFor(mapName)}\n\n${table(ROWS).split('\n').slice(2).join('\n')}\n`);
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /Rotas por tarefa/);
  });

  it('acusa tabela ausente sob o heading', () => {
    const { root, mapName, files } = makeRepo('no-table');
    write(root, mapName, `# mapa\n\n${blockFor(mapName)}\n\n## Rotas por tarefa\n\nSem tabela.\n`);
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /tabela/i);
  });

  it('acusa cabeçalho com número errado de colunas', () => {
    const { root, mapName, files } = makeRepo('cols');
    const broken = '| id | Pedido | Arquivo |\n|---|---|---|';
    write(root, mapName, `# mapa\n\n${blockFor(mapName)}\n\n## Rotas por tarefa\n\n${broken}\n${table(ROWS)}\n`);
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /4 colunas|colunas/);
  });

  it('acusa ID duplicado', () => {
    const rows = [...ROWS.slice(0, MIN_ROUTES - 1), ROWS[0]];
    const { root, mapName, files } = makeRepo('dup-id', { routes: rows });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /duplicad/i);
  });

  it('acusa ID fora do kebab-case (crase, maiúscula, snake_case)', () => {
    for (const [label, id] of [
      ['crase', '`rota-seis`'],
      ['maiuscula', 'Rota-Seis'],
      ['snake', 'rota_seis'],
    ]) {
      const rows = [...ROWS.slice(0, MIN_ROUTES - 1), [id, 'pedido seis', '[rota-seis.js](src/rota-seis.js)', '[rota-seis.test.mjs](test/rota-seis.test.mjs)']];
      const { root, mapName, files } = makeRepo(`bad-id-${label}`, { routes: rows });
      expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /kebab|id/i);
    }
  });

  it('acusa menos rotas que o mínimo útil', () => {
    const rows = ROWS.slice(0, MIN_ROUTES - 1);
    const { root, mapName, files } = makeRepo('few-routes', { routes: rows });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), new RegExp(`mínimo|minimo|${MIN_ROUTES}`));
  });

  it('acusa pipe escapado na tabela', () => {
    const rows = [...ROWS.slice(0, MIN_ROUTES - 1), ['rota-seis', 'pedido seis \\| alias', '[rota-seis.js](src/rota-seis.js)', '[rota-seis.test.mjs](test/rota-seis.test.mjs)']];
    const { root, mapName, files } = makeRepo('escaped-pipe', { routes: rows });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /escapad|pipe/i);
  });

  it('acusa célula sem nenhum link', () => {
    const rows = [...ROWS.slice(0, MIN_ROUTES - 1), ['rota-seis', 'pedido seis', 'src/rota-seis.js', '[rota-seis.test.mjs](test/rota-seis.test.mjs)']];
    const { root, mapName, files } = makeRepo('no-link', { routes: rows });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /link/i);
  });
});

describe('code-map: destinos das rotas', () => {
  const badCell = (cell) => [...ROWS.slice(0, MIN_ROUTES - 1), ['rota-seis', 'pedido seis', cell, '[rota-seis.test.mjs](test/rota-seis.test.mjs)']];

  it('acusa destino inexistente', () => {
    const rows = badCell('[fantasma.js](src/fantasma.js)');
    const { root, mapName, files } = makeRepo('missing', { routes: rows, skipFiles: ['src/fantasma.js'] });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /não existe|nao existe|fantasma/i);
  });

  it('acusa diretório em vez de arquivo', () => {
    const rows = badCell('[dir](src/dir.js)');
    const { root, mapName, files } = makeRepo('dir-target', { routes: rows, skipFiles: ['src/dir.js'] });
    mkdirSync(join(root, 'src', 'dir.js'), { recursive: true });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: [...files, 'src/dir.js'] }), /diretório|diretorio/i);
  });

  it('acusa arquivo existente fora do repo', () => {
    const { root, mapName, files } = makeRepo('outside');
    write(root, 'src/nao-rastreado.js', '// fora do conjunto rastreado\n');
    const rows = badCell('[nao-rastreado.js](src/nao-rastreado.js)');
    write(root, mapName, mapText(mapName, rows));
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /repo|rastread/i);
  });

  it('acusa destino com âncora, espaço ou absoluto', () => {
    const cases = [
      ['anchor', '[x](src/rota-um.js#L3)', /âncora/],
      ['space', '[x](src/rota um.js)', /espaço/],
      ['absolute', '[x](/src/rota-um.js)', /absoluto/],
      ['drive', '[x](C:/tmp/rota.js)', /absoluto/],
      ['uri', '[x](https://example.com/rota.js)', /esquema|URL/],
    ];
    for (const [label, cell, pattern] of cases) {
      const rows = badCell(cell);
      const { root, mapName, files } = makeRepo(`bad-dest-${label}`, {
        routes: rows,
        skipFiles: destsOf([rows.at(-1)]),
      });
      const result = checkCodeMap({ root, mapName, listRepoFiles: files });
      expectError(result, pattern);
    }
  });

  it('falha fechada sem Git (não aceita destino por adivinhação)', () => {
    const { root, mapName } = makeRepo('no-git', { git: false });
    const result = checkCodeMap({ root, mapName, listRepoFiles: null });
    expectError(result, /git/i);
  });

  it('aceita lista rastreada injetada (mesma prova, sem Git)', () => {
    const { root, mapName, files } = makeRepo('injected');
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });
});

describe('code-map: --sync preserva bytes fora dos marcadores', () => {
  it('espelha o bloco do mapa no AGENTS.md preservando BOM, CRLF, prefixo e sufixo', () => {
    const mapName = MAP;
    const fresh = blockFor(mapName, { steps: 5 });
    const stale = blockFor(mapName, { steps: 1 });
    const root = tempRepo('sync-keep');
    execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
    write(root, mapName, mapText(mapName, ROWS, fresh));
    const prefix = '\uFEFF# AGENTS\r\n\r\nPrefixo com acento ção 😀\r\n\r\n';
    const suffix = '\r\n\r\nSufixo preservado.\r\n';
    write(root, AGENTS, `${prefix}${stale.replace(/\n/gu, '\r\n')}${suffix}`);
    write(root, '.ignore', '# fixture\nMAPA-*.md\n');
    const files = [...writeDests(root, ROWS), mapName, AGENTS, '.ignore'];
    const before = readFileSync(join(root, AGENTS), 'utf8');

    const result = syncCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
    assert.equal(result.written, true);

    const after = readFileSync(join(root, AGENTS), 'utf8');
    assert.equal(after.charCodeAt(0), 0xfeff, 'BOM perdido');
    assert.ok(after.startsWith(prefix), 'prefixo alterado');
    assert.ok(after.endsWith(suffix), 'sufixo alterado');
    assert.ok(after.includes(fresh.replace(/\n/gu, '\r\n')), 'bloco não foi espelhado');
    assert.ok(!after.includes(stale.replace(/\n/gu, '\r\n')), 'bloco antigo sobreviveu');
    assert.notEqual(after, before);

    const checked = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(checked.ok, true, checked.errors.join('\n'));

    const again = syncCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(again.ok, true);
    assert.equal(again.written, false, 'sync idempotente não pode reescrever');
    assert.equal(readFileSync(join(root, AGENTS), 'utf8'), after);
  });

  it('mantém EOL LF e ausência de BOM quando o alvo é LF', () => {
    const mapName = MAP;
    const root = tempRepo('sync-lf');
    execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
    write(root, mapName, mapText(mapName, ROWS, blockFor(mapName, { steps: 3 })));
    write(root, AGENTS, `# agentes\n\n${blockFor(mapName, { steps: 1 })}\n\nfim\n`);
    write(root, '.ignore', '# fixture\nMAPA-*.md\n');
    const files = [...writeDests(root, ROWS), mapName, AGENTS, '.ignore'];

    const result = syncCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
    const after = readFileSync(join(root, AGENTS), 'utf8');
    assert.ok(!after.includes('\r'), 'EOL LF foi convertido para CRLF');
    assert.equal(after.charCodeAt(0), '#'.charCodeAt(0), 'BOM apareceu do nada');
    assert.ok(after.endsWith('\n\nfim\n'));
  });

  it('não escreve nada quando a rota é inválida', () => {
    const rows = [...ROWS.slice(0, MIN_ROUTES - 1), ['rota-seis', 'pedido seis', '[fantasma.js](src/fantasma.js)', '[rota-seis.test.mjs](test/rota-seis.test.mjs)']];
    const { root, mapName, files } = makeRepo('sync-invalid', { routes: rows, skipFiles: ['src/fantasma.js'] });
    const before = readFileSync(join(root, AGENTS), 'utf8');
    const result = syncCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, false);
    assert.equal(result.written, false);
    assert.equal(readFileSync(join(root, AGENTS), 'utf8'), before);
  });

  it('não escreve nada quando os marcadores do AGENTS.md não existem', () => {
    const { root, mapName, files } = makeRepo('sync-no-marker', { agentsBlock: 'sem marcador' });
    const before = readFileSync(join(root, AGENTS), 'utf8');
    const result = syncCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, false);
    assert.equal(result.written, false);
    assert.equal(readFileSync(join(root, AGENTS), 'utf8'), before);
  });
});

describe('code-map: CLI', () => {
  it('--check sai 0 em fixture íntegra e 1 em drift', () => {
    const { root, mapName, files } = makeRepo('cli-check', { git: true });
    assert.ok(files.includes(AGENTS), 'a fixture precisa do AGENTS.md');
    const ok = spawnSync(process.execPath, [SCRIPT, '--check', `--root=${root}`, `--map=${mapName}`], { encoding: 'utf8' });
    assert.equal(ok.status, 0, `${ok.stdout}\n${ok.stderr}`);

    write(root, AGENTS, `# agentes\n\n${blockFor(mapName, { steps: 1 })}\n`);
    const drift = spawnSync(process.execPath, [SCRIPT, '--check', `--root=${root}`, `--map=${mapName}`], { encoding: 'utf8' });
    assert.equal(drift.status, 1, `${drift.stdout}\n${drift.stderr}`);
    assert.match(`${drift.stdout}${drift.stderr}`, /espelho/i);
  });

  it('--sync sai 0, espelha e deixa --check verde', () => {
    const { root, mapName } = makeRepo('cli-sync', { git: true });
    write(root, AGENTS, `# agentes\n\n${blockFor(mapName, { steps: 1 })}\n`);
    const sync = spawnSync(process.execPath, [SCRIPT, '--sync', `--root=${root}`, `--map=${mapName}`], { encoding: 'utf8' });
    assert.equal(sync.status, 0, `${sync.stdout}\n${sync.stderr}`);

    const check = spawnSync(process.execPath, [SCRIPT, '--check', `--root=${root}`, `--map=${mapName}`], { encoding: 'utf8' });
    assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
  });

  it('--sync sai 1 e não escreve quando a validação falha', () => {
    const rows = [...ROWS.slice(0, MIN_ROUTES - 1), ['rota-seis', 'pedido seis', '[fantasma.js](src/fantasma.js)', '[rota-seis.test.mjs](test/rota-seis.test.mjs)']];
    const { root, mapName } = makeRepo('cli-sync-invalid', { routes: rows, skipFiles: ['src/fantasma.js'], git: true });
    const before = readFileSync(join(root, AGENTS), 'utf8');
    const sync = spawnSync(process.execPath, [SCRIPT, '--sync', `--root=${root}`, `--map=${mapName}`], { encoding: 'utf8' });
    assert.equal(sync.status, 1, `${sync.stdout}\n${sync.stderr}`);
    assert.equal(readFileSync(join(root, AGENTS), 'utf8'), before);
  });

  it('--check sem git sai diferente de 0 (falha fechada)', () => {
    const { root, mapName } = makeRepo('cli-no-git', { git: false });
    const out = spawnSync(process.execPath, [SCRIPT, '--check', `--root=${root}`, `--map=${mapName}`], {
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_COUNT: '0', PATH: '' },
    });
    assert.notEqual(out.status, 0);
    assert.match(`${out.stdout}${out.stderr}`, /git/i);
  });
});

describe('code-map: R1 teto de bytes do AGENTS.md', () => {
  it('respeita MAX_AGENTS_BYTES como teto inclusivo', () => {
    assert.equal(MAX_AGENTS_BYTES, 5000);
  });

  it('aceita AGENTS.md exatamente no teto', () => {
    const { root, mapName, files } = makeRepo('agents-at-limit');
    const head = `# AGENTS de fixture\n\n${blockFor(mapName)}\n\n`;
    const room = MAX_AGENTS_BYTES - Buffer.byteLength(head, 'utf8');
    assert.ok(room > 0, 'fixture precisa de espaço para o bloco');
    write(root, AGENTS, `${head}${'x'.repeat(room)}`);
    assert.equal(Buffer.byteLength(readFileSync(join(root, AGENTS), 'utf8'), 'utf8'), MAX_AGENTS_BYTES);

    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('recusa um byte acima do teto e diz o remédio', () => {
    const { root, mapName, files } = makeRepo('agents-over');
    const head = `# AGENTS de fixture\n\n${blockFor(mapName)}\n\n`;
    const room = MAX_AGENTS_BYTES - Buffer.byteLength(head, 'utf8');
    write(root, AGENTS, `${head}${'x'.repeat(room + 1)}`);
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /AGENTS\.md.*5001.*5000/su);
  });

  it('mede bytes UTF-8, não caracteres', () => {
    const { root, mapName, files } = makeRepo('agents-utf8');
    const head = `# AGENTS de fixture\n\n${blockFor(mapName)}\n\n`;
    // Cada 'ç' ocupa 2 bytes: 1 caractere em JS, 2 no teto.
    const room = MAX_AGENTS_BYTES - Buffer.byteLength(head, 'utf8');
    const chars = Math.floor(room / 2);
    const text = `${head}${'ç'.repeat(chars)}`;
    write(root, AGENTS, text);
    const bytes = Buffer.byteLength(text, 'utf8');
    assert.ok(bytes <= MAX_AGENTS_BYTES, `fixture com ${bytes} bytes`);
    assert.ok(text.length < bytes, 'a fixture precisa de multibyte para provar a medida');

    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });
});

describe('code-map: R2 .ignore na raiz', () => {
  it('acusa .ignore ausente', () => {
    const { root, mapName, files } = makeRepo('no-ignore', { ignore: null });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /\.ignore.*ausente/su);
  });

  it('acusa .ignore fora da listagem do repo (gitignorado)', () => {
    const { root, mapName, files } = makeRepo('ignored-ignore');
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: files.filter((rel) => rel !== '.ignore') }),
      /\.ignore.*rastread|\.ignore.*listagem/su,
    );
  });

  it('aceita .ignore rastreado ou untracked-não-ignorado', () => {
    const { root, mapName, files } = makeRepo('ignore-ok');
    assert.ok(files.includes('.ignore'));
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });
});

describe('code-map: R3 texto grande coberto pelo .ignore', () => {
  const BIG = (fill) => `${fill.repeat(Math.ceil(LARGE_TEXT_BYTES / fill.length) + 8)}\n`;

  it('usa 200 KB como fronteira', () => {
    assert.equal(LARGE_TEXT_BYTES, 200 * 1024);
  });

  it('acusa texto grande sem cobertura, citando arquivo e remédio', () => {
    const { root, mapName, files } = makeRepo('big-uncovered');
    write(root, 'src/enorme.js', BIG('// x'));
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: [...files, 'src/enorme.js'] }),
      /src\/enorme\.js.*\.ignore/su,
    );
  });

  it('aceita texto pequeno sempre (sem exigir .ignore)', () => {
    const { root, mapName, files } = makeRepo('small-text');
    write(root, 'src/pequeno.js', '// ok\n');
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, 'src/pequeno.js'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('aceita texto grande IGNORADO pelo .ignore', () => {
    const { root, mapName, files } = makeRepo('big-ignored', { ignore: ['MAPA-*.md', 'lib/client.js'] });
    write(root, 'lib/client.js', BIG('// gerado'));
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, 'lib/client.js'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('aceita texto grande NEGADO (!) pelo .ignore — fonte editada à mão', () => {
    const { root, mapName, files } = makeRepo('big-negated', {
      ignore: ['MAPA-*.md', 'components/**', '!components/subscriptions/lib/index.js'],
    });
    write(root, 'components/subscriptions/lib/index.js', BIG('// fonte à mão'));
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, 'components/subscriptions/lib/index.js'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('cobre por glob de sufixo (*.map)', () => {
    const { root, mapName, files } = makeRepo('big-map', { ignore: ['MAPA-*.md', '*.map'] });
    write(root, 'components/subscriptions/lib/client.js.map', BIG('{"version":3}'));
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, 'components/subscriptions/lib/client.js.map'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('não aceita cobertura vinda só do .gitignore', () => {
    const { root, mapName, files } = makeRepo('big-gitignore-only');
    write(root, 'lib/client.js', BIG('// gerado'));
    write(root, '.gitignore', 'lib/\n');
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: [...files, 'lib/client.js', '.gitignore'] }),
      /lib\/client\.js.*\.ignore/su,
    );
  });

  it('ignora extensão não-textual (binário grande não entra na regra)', () => {
    const { root, mapName, files } = makeRepo('big-binary');
    write(root, 'assets/video.mp4', BIG('binary'));
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, 'assets/video.mp4'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('não mede arquivo inexistente (só working tree existente)', () => {
    const { root, mapName, files } = makeRepo('big-ghost');
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });
});

describe('code-map: R3 AGENTS.md/CLAUDE.md aninhados', () => {
  it('acusa AGENTS.md aninhado não coberto, em qualquer tamanho', () => {
    const { root, mapName, files } = makeRepo('nested-agents');
    write(root, 'docs/AGENTS.md', '# pequeno\n');
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: [...files, 'docs/AGENTS.md'] }),
      /docs\/AGENTS\.md.*\.ignore/su,
    );
  });

  it('acusa CLAUDE.md aninhado não coberto', () => {
    const { root, mapName, files } = makeRepo('nested-claude');
    write(root, 'sub/CLAUDE.md', '# pequeno\n');
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: [...files, 'sub/CLAUDE.md'] }),
      /sub\/CLAUDE\.md.*\.ignore/su,
    );
  });

  it('aceita aninhado coberto pelo .ignore', () => {
    const { root, mapName, files } = makeRepo('nested-covered', { ignore: ['MAPA-*.md', 'docs/AGENTS.md'] });
    write(root, 'docs/AGENTS.md', '# coberto\n');
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, 'docs/AGENTS.md'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('não exige cobertura do AGENTS.md DA RAIZ', () => {
    const { root, mapName, files } = makeRepo('root-agents-free');
    const result = checkCodeMap({ root, mapName, listRepoFiles: files.filter((rel) => rel !== 'AGENTS.md').concat('AGENTS.md') });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });
});

describe('code-map: R3 guia aninhado negado continua visível (vacina)', () => {
  // Vacina: `coveredByIgnore()` olhava só a origem do match e ignorava o
  // campo `negated`. Com `nested/AGENTS.md` + `!nested/AGENTS.md` o gate
  // passava embora `rg --files` ainda listasse o guia. Guia aninhado exige
  // a regra vencedora do `.ignore` E não-negada; fonte grande que não é
  // guia continua aceitando exclusão OU exceção explícita (`!`).
  const BIG = (fill) => `${fill.repeat(Math.ceil(LARGE_TEXT_BYTES / fill.length) + 8)}\n`;

  it('reprova AGENTS.md aninhado com exclusão seguida de negação', () => {
    const { root, mapName, files } = makeRepo('nested-negated-agents', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md', '!nested/AGENTS.md'],
    });
    write(root, 'nested/AGENTS.md', '# guia aninhado\n');
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: [...files, 'nested/AGENTS.md'] }),
      /nested\/AGENTS\.md.*\.ignore/su,
    );
  });

  it('reprova CLAUDE.md aninhado com exclusão seguida de negação', () => {
    const { root, mapName, files } = makeRepo('nested-negated-claude', {
      ignore: ['MAPA-*.md', 'nested/CLAUDE.md', '!nested/CLAUDE.md'],
    });
    write(root, 'nested/CLAUDE.md', '# guia claude\n');
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: [...files, 'nested/CLAUDE.md'] }),
      /nested\/CLAUDE\.md.*\.ignore/su,
    );
  });

  it('aceita guia aninhado quando a exclusão vem DEPOIS da negação (oculto de fato)', () => {
    const { root, mapName, files } = makeRepo('nested-order-hidden', {
      ignore: ['MAPA-*.md', '!nested/AGENTS.md', 'nested/AGENTS.md'],
    });
    write(root, 'nested/AGENTS.md', '# guia oculto\n');
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, 'nested/AGENTS.md'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('guia aninhado grande e negado prevalece ocultar (falha)', () => {
    const { root, mapName, files } = makeRepo('nested-big-negated', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md', '!nested/AGENTS.md'],
    });
    write(root, 'nested/AGENTS.md', BIG('# guia grande '));
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: [...files, 'nested/AGENTS.md'] }),
      /nested\/AGENTS\.md.*\.ignore/su,
    );
  });

  it('guia aninhado grande com exclusão positiva passa', () => {
    const { root, mapName, files } = makeRepo('nested-big-hidden', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md'],
    });
    write(root, 'nested/AGENTS.md', BIG('# guia grande '));
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, 'nested/AGENTS.md'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('CLI --check falha nomeando o guia negado', () => {
    const { root, mapName } = makeRepo('cli-nested-negated', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md', '!nested/AGENTS.md'],
      git: true,
    });
    write(root, 'nested/AGENTS.md', '# guia aninhado\n');
    const out = spawnSync(process.execPath, [SCRIPT, '--check', `--root=${root}`, `--map=${mapName}`], {
      encoding: 'utf8',
    });
    assert.equal(out.status, 1, `${out.stdout}\n${out.stderr}`);
    assert.match(`${out.stdout}${out.stderr}`, /nested\/AGENTS\.md/su);
  });
});

describe('code-map: R3 .ignore filho reabre (busca efetiva, falso verde)', () => {
  // Vacina: raiz oculta (`nested/AGENTS.md`) mas `.ignore` do filho com `!`
  // reabre. `git check-ignore` com `core.excludesFile` só vê a raiz (verde
  // falso); `rg --files` respeita a hierarquia (filho vence) e lista o guia.
  // O gate consulta rg em lote único SOMENTE com guias candidatos, com
  // `--no-config --no-ignore-global --no-ignore-parent` (independente de
  // config externa) e falha fechado se rg ausente/falhar.
  const withNested = (root, files, childIgnore) => {
    write(root, 'nested/AGENTS.md', '# guia aninhado\n');
    const list = [...files, 'nested/AGENTS.md'];
    if (childIgnore !== null) {
      write(root, 'nested/.ignore', `${childIgnore}\n`);
      list.push('nested/.ignore');
    }
    return list;
  };

  it('REPROVA quando a raiz oculta mas o filho reabre com ! (falso verde)', () => {
    const { root, mapName, files } = makeRepo('child-reopen', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md'],
    });
    const list = withNested(root, files, '!AGENTS.md');
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: list }),
      /nested\/AGENTS\.md.*visível na busca efetiva|reabre/su,
    );
  });

  it('ACEITA quando a raiz oculta e não há .ignore filho (continua oculto)', () => {
    const { root, mapName, files } = makeRepo('child-absent-hidden', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md'],
    });
    const list = withNested(root, files, null);
    const result = checkCodeMap({ root, mapName, listRepoFiles: list });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('ACEITA quando a raiz oculta e o filho só tem padrão irrelevante (continua oculto)', () => {
    const { root, mapName, files } = makeRepo('child-irrelevant', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md'],
    });
    const list = withNested(root, files, '*.log');
    const result = checkCodeMap({ root, mapName, listRepoFiles: list });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('ordem/prioridade: filho vence a raiz mesmo quando a raiz oculta depois de !', () => {
    const { root, mapName, files } = makeRepo('child-wins-order', {
      ignore: ['MAPA-*.md', '!nested/AGENTS.md', 'nested/AGENTS.md'],
    });
    const list = withNested(root, files, '!AGENTS.md');
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: list }),
      /nested\/AGENTS\.md.*visível na busca efetiva|reabre/su,
    );
  });

  it('ordem/prioridade: filho que repete a ocultação continua oculto', () => {
    const { root, mapName, files } = makeRepo('child-rehide', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md'],
    });
    const list = withNested(root, files, 'AGENTS.md');
    const result = checkCodeMap({ root, mapName, listRepoFiles: list });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('CLI --check falha nomeando o guia reaberto pelo filho', () => {
    const { root, mapName } = makeRepo('cli-child-reopen', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md'],
      git: true,
    });
    write(root, 'nested/AGENTS.md', '# guia aninhado\n');
    write(root, 'nested/.ignore', '!AGENTS.md\n');
    const out = spawnSync(process.execPath, [SCRIPT, '--check', `--root=${root}`, `--map=${mapName}`], {
      encoding: 'utf8',
    });
    assert.equal(out.status, 1, `${out.stdout}\n${out.stderr}`);
    assert.match(`${out.stdout}${out.stderr}`, /nested\/AGENTS\.md.*visível na busca efetiva|reabre/su);
  });

  it('independente de config externa: RIPGREP_CONFIG_PATH com --no-ignore não reabre oculto de fato', () => {
    const { root, mapName, files } = makeRepo('rg-no-config', {
      ignore: ['MAPA-*.md', 'nested/AGENTS.md'],
    });
    const list = withNested(root, files, null);
    const bogus = join(root, 'bogus-rg-config');
    writeFileSync(bogus, '--no-ignore\n', 'utf8');
    const prev = process.env.RIPGREP_CONFIG_PATH;
    process.env.RIPGREP_CONFIG_PATH = bogus;
    try {
      const result = checkCodeMap({ root, mapName, listRepoFiles: list });
      assert.equal(result.ok, true, `RIPGREP_CONFIG_PATH não pode afetar o gate:\n${result.errors.join('\n')}`);
    } finally {
      if (prev === undefined) delete process.env.RIPGREP_CONFIG_PATH;
      else process.env.RIPGREP_CONFIG_PATH = prev;
    }
  });

  it('fail-closed: com guias, sem rg falha; sem guias, sem rg passa (lote só com candidatos)', () => {
    const isWin = process.platform === 'win32';
    const rgNames = isWin ? ['rg.exe'] : ['rg'];
    const gitNames = isWin ? ['git.exe'] : ['git'];
    const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean);
    const hasFile = (dir, name) => {
      try {
        statSync(join(dir, name));
        return true;
      } catch {
        return false;
      }
    };
    const gitDir = pathDirs.find((dir) => gitNames.some((name) => hasFile(dir, name)));
    assert.ok(gitDir, 'git precisa estar no PATH para este teste');
    // Linux distributions commonly install git and rg together in /usr/bin.
    // Keep git available even when the simulated missing-rg PATH excludes it.
    const filtered = pathDirs.filter((dir) => !rgNames.some((name) => hasFile(dir, name)));
    if (!isWin && !filtered.includes(gitDir)) {
      const gitOnly = tempRepo('git-only');
      symlinkSync(join(gitDir, 'git'), join(gitOnly, 'git'));
      filtered.unshift(gitOnly);
    }
    const pathNoRg = filtered.join(delimiter);
    assert.equal(spawnSync('git', ['--version'], { env: { ...process.env, PATH: pathNoRg } }).status, 0,
      'the missing-rg fixture must still provide git');
    // Sanidade: o PATH filtrado realmente esconde o rg.
    const rgStillThere = pathNoRg.split(delimiter).some((dir) => rgNames.some((name) => hasFile(dir, name)));
    assert.equal(rgStillThere, false, 'o PATH filtrado ainda contém rg');

    const prevPath = process.env.PATH;
    // Com guias candidatos e sem rg: falha fechada citando rg.
    {
      const { root, mapName, files } = makeRepo('rg-missing-with-guides', {
        ignore: ['MAPA-*.md', 'nested/AGENTS.md'],
      });
      const list = withNested(root, files, null);
      process.env.PATH = pathNoRg;
      try {
        expectError(
          checkCodeMap({ root, mapName, listRepoFiles: list }),
          /rg --files falhou|busca efetiva/su,
        );
      } finally {
        process.env.PATH = prevPath;
      }
    }
    // Sem guias candidatos e sem rg: continua verde (rg nem é consultado).
    {
      const { root, mapName, files } = makeRepo('rg-missing-no-guides');
      process.env.PATH = pathNoRg;
      try {
        const result = checkCodeMap({ root, mapName, listRepoFiles: files });
        assert.equal(result.ok, true, result.errors.join('\n'));
      } finally {
        process.env.PATH = prevPath;
      }
    }
  });
});

describe('code-map: R4 padrão obsoleto no .ignore', () => {
  it('acusa padrão normal que não casa nada', () => {
    const { root, mapName, files } = makeRepo('stale-pattern', { ignore: ['MAPA-*.md', 'nada/*.js'] });
    expectError(checkCodeMap({ root, mapName, listRepoFiles: files }), /obsoleto.*nada\/\*\.js/su);
  });

  it('acusa negação (!) que não casa nada', () => {
    const { root, mapName, files } = makeRepo('stale-negation', {
      ignore: ['MAPA-*.md', '!components/*/lib/ausente.js'],
    });
    expectError(
      checkCodeMap({ root, mapName, listRepoFiles: files }),
      /obsoleto.*components\/\*\/lib\/ausente\.js/su,
    );
  });

  it('não acusa negação viva mesmo sem ignorado correspondente', () => {
    const { root, mapName, files } = makeRepo('live-negation', { ignore: ['MAPA-*.md', '!AGENTS.md'] });
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('não acusa padrão vivo de arquivo pequeno já rastreado', () => {
    const { root, mapName, files } = makeRepo('live-pattern', { ignore: ['MAPA-*.md', 'src/*.js'] });
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('não acusa basename sem barra com alvo só em subdiretório (controle pedido)', () => {
    // Vacina pedida: padrão sem `/` casa em qualquer nível; com alvo só em
    // `src/` continua vivo (não obsoleto). Implementação já passava — o teste
    // trava a regressão sem mudar o gate.
    const { root, mapName, files } = makeRepo('basename-subdir', { ignore: ['MAPA-*.md', 'rota-um.js'] });
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('ignora comentários e linhas vazias como padrões', () => {
    const { root, mapName, files } = makeRepo('comments', {
      ignore: ['# comentário solto', '', '   ', 'MAPA-*.md', '  # outro'],
    });
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('cita a linha do .ignore no erro', () => {
    const { root, mapName, files } = makeRepo('stale-line', { ignore: ['MAPA-*.md', '# x', 'nao/existe/**'] });
    const result = checkCodeMap({ root, mapName, listRepoFiles: files });
    assert.equal(result.ok, false);
    assert.match(result.errors.join('\n'), /3/u, 'o erro deve apontar a linha 3 do .ignore');
  });
});

describe('code-map: R4 não confunde .gitignore com o .ignore', () => {
  // Regressão: o probe de obsolescência rodava com `cwd` no repo real, então um
  // `.gitignore` que casava o mesmo caminho vencia o `!`/padrão do probe e o
  // match deixava de vir do probe — linha viva era acusada de obsoleta.
  it('não acusa padrão obsoleto quando o .gitignore casa o mesmo caminho', () => {
    const { root, mapName, files } = makeRepo('gitignore-shadow', { ignore: ['MAPA-*.md', 'src/*.js'] });
    write(root, '.gitignore', 'src/\n');
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, '.gitignore'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });

  it('não acusa negação viva quando o .gitignore casa o mesmo caminho', () => {
    const { root, mapName, files } = makeRepo('gitignore-shadow-neg', {
      ignore: ['MAPA-*.md', 'src/**', '!src/rota-um.js'],
    });
    write(root, '.gitignore', 'src/\n');
    const result = checkCodeMap({ root, mapName, listRepoFiles: [...files, '.gitignore'] });
    assert.equal(result.ok, true, result.errors.join('\n'));
  });
});
