# AGENTS.md — spig-dsh-supervisor

Operational notes for coding agents working in `D:\Projetos\spig-dsh-supervisor`.

## Source of truth
- This repository is the **only** source for supervised Windows startup, the staged 3080 browser runtime, and the sidebar restart control.
- `spig-dsh-toolkit` (>= 2.0.0) owns Subscriptions, Thinking Provider, session search, compaction, and cosmetic sidebar controls. Never re-add autostart/startup/restart responsibilities here or there.
- `npm run build` (`node scripts/build.mjs`) rebuilds only the browser bundle `lib/client.js` (required after editing `src/client/*`; verified by `npm run check`). Host-side changes in `src/*.js` and `autostart/` do not pass through `build.mjs`.

## Mapa do código (consultar antes de explorar)

<!-- code-map:begin -->
Comece por [Rotas por tarefa](MAPA-SUPERVISOR.md#rotas-por-tarefa): leia só as primeiras
35–45 linhas (a tabela), depois o trecho exato do arquivo dono e o teste/guia da 4ª coluna.
Se faltar a rota, busque o símbolo de forma delimitada no diretório da área; não abra o
mapa inteiro nem varra `src/`, `autostart/`, `ops/`.
Limite dos gates: `node scripts/code-map.mjs --check` valida rotas, espelho deste bloco,
teto de bytes do `AGENTS.md` (R1) e orçamento do `.ignore` (R2–R4); `npm run check`
acrescenta a cobertura do inventário em `docs/MAPA-SUPERVISOR.md`.
Manutenção: `node scripts/code-map.mjs --sync` antes de `--check`.
<!-- code-map:end -->

- [MAPA-SUPERVISOR.md](MAPA-SUPERVISOR.md) (raiz) = roteador de entrada; [docs/MAPA-SUPERVISOR.md](docs/MAPA-SUPERVISOR.md) = detalhe por seção e inventário arquivo→função.
- Não ler para orientação: `lib/client.js` (gerado por `npm run build`) e `docs/history/` (planos pré-split).
- Confirme no código quando a decisão depender do detalhe; ao mudar estrutura (arquivo, endpoint RPC, arquivo staged ou caminho de estado), atualize o mapa no mesmo commit.

## Host reload & verifying running code
- The DSH host may remount plugins in-process, **or** keep previously loaded ESM modules cached until a full supervisor restart (the wrapper `dsh-navegador.mjs` tree, not just the child `DeepSeek Harness.exe ... web`).
- Staged runtime changes apply only after re-sync + supervisor restart (the launcher keeps the old `dsh-web-launcher.ps1` in memory). `supervisorOutdated` in `spig-supervisor.status` reports exactly this.

- For restart regressions, use [the restart diagnostic runbook](docs/RESTART-DIAGNOSTICS.md); a healthy port is not evidence of a recovered tab.

## Commands & gates
- **Git on this Windows host:** the inherited shell environment may set `GIT_CONFIG_COUNT` without matching keys; prefix git commands with `$env:GIT_CONFIG_COUNT='0'` (PowerShell) or `GIT_CONFIG_COUNT=0`.
- **Validation:** run `npm run build && npm run check && npm test` before every commit. Never use `--no-verify` or `--force`.
- **Offline tests only:** fixtures use temp `DSH_HOME` dirs and fake Windows runners. Never touch the real Scheduler, PATH, Start Menu, port 3080, or the live supervisor from tests.
- **Cutover danger:** any command that stops/installs the real supervisor must run from a shell **outside** the live `dsh-navegador.mjs` tree (a `taskkill /T` from inside reaps the caller). Only `ops/split-cutover.ps1` via the Task Scheduler worker performs the handoff; see `docs/CUTOVER.md`.

## Safety invariants
- Staged scripts (`autostart/**/*.ps1`, `autostart/**/*.cmd`, and the `ops/**/*.ps1`/`.cmd` covered by the same gate) must stay pure ASCII (`<= 0x7F`), no BOM — enforced by `npm run check`.
- No hardcoded user/project paths in `src/`, `lib/index.js`, or `scripts/` — enforced by `npm run check` against four patterns applied to `.js`/`.mjs` files only (it is a tripwire, not a proof).
- Never log tokens, cookies, task XML, or full command lines with secrets. Health checks only assert HTTP 200 + body `ok`.
