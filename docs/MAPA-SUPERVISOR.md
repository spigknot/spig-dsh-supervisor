# Mapa do plugin `spig-dsh-supervisor`

> Documento de consulta: o que o plugin faz e **onde** está implementado.
> Fonte: leitura do código em 05/12/2026. Comentários curtos; para o "porquê"
> detalhado, ver os docs citados na §11.

## 0. Escopo e fronteira

O plugin é dono de **três** coisas e de mais nada:

1. Partida supervisionada no logon do Windows (tarefa `DSH Browser Supervisor`).
2. O runtime **staged** que o Windows executa (wrapper + proxy + scripts PS1).
3. Controles de reinício (sidebar/Settings) e de manutenção local.

Fora do escopo, por contrato: Subscriptions, Thinking Provider, busca de sessões,
compaction e controles cosméticos da sidebar pertencem ao `spig-dsh-toolkit`
(>= 2.0.0). Instalar o plugin **não** ativa o autostart; desativar o plugin **não**
desinstala a tarefa de logon.

## 1. Fluxo de uma partida (ordem real de execução)

| # | Etapa | Implementação |
|---|---|---|
| 1 | Logon dispara a tarefa `DSH Browser Supervisor` | `install-supervisor.ps1` (registro) |
| 2 | Tarefa chama `wscript //B //Nologo <runner.vbs>` (sem janela) | `run/dsh-web-launcher-hidden.vbs` (gerado) |
| 3 | VBS lança `dsh-web-launcher.ps1` escondido | `dsh-web-launcher.ps1` |
| 4 | Launcher pega mutex único, grava `run/supervisor.json` | `Get-SupervisorMutexName`, `Write-ProcessRecord` |
| 5 | Gate de perfil: patch `zero-filled` → tenta restaurar, senão não spawna | `profile-recovery.ps1` |
| 6 | Spawna `node dsh-navegador.mjs --no-open` | `Start-DataNode` |
| 7 | Wrapper: se :3080 já responde `x-dsh-local: 1`, sai | `dsh-navegador.mjs` (pré-checagem) |
| 8 | Wrapper spawna DSH Web interno em porta efêmera com `--patch` do picker | idem |
| 9 | Lê a linha `dsh web: <url>` do stdout e sobe o proxy em :3080 | `LocalWeb.open` |
| 10 | Proxy descobre cookie `dsh-auth-*` para falar com o upstream | `LocalWeb.credentials` |
| 11 | Host DSH carrega o plugin via patch e registra RPC + checkpoint | `cordis.patch.yml`, `lib/index.js` |
| 12 | Cliente monta página Settings, overlay e (opt-in) botão do rodapé | `src/client/supervisor-client.js` |

## 2. Host — núcleo (`lib/index.js`, `src/*.js`)

| Símbolo | Arquivo | Comentário |
|---|---|---|
| `name`, `inject: ["connection"]`, `Config` | `lib/index.js` | Manifesto Cordis; `Config` declara `taskName/healthUrl/statePath/settingsPath/autostartDir` como `z.any()`. |
| `apply(ctx, config)` | `lib/index.js` | Monta `store` + `startup`, sincroniza runtime se já instalado, importa preferência legada, registra RPC e checkpoint. Retorna `{ store, startup }`. |
| `importLegacyPreferenceOnce()` | `lib/index.js` | Lê `plugins/spig-dsh-toolkit/general-configs.json` **uma vez** e importa `restartButton`. |
| `SupervisorStore` — `snapshot/update/importLegacyRestartButton/_persist` | `src/store.js` | Estado único: `restartButton` (default `false`). Escrita atômica (tmp + rename), fila de writes serializada, tolera BOM/JSON corrompido. |
| `readLegacyRestartButton`, `defaultSupervisorSettingsPath` | `src/store.js` | Entende os dois formatos do toolkit e resolve `settings.json` no tree do plugin. |
| `createStartupController(...)` | `src/startup.js` | Oferece `getStatus`, `setEnabled`, `querySupervisor`, `requestRestart`, `syncRuntimeIfInstalled` (538 linhas — o núcleo de tudo). |
| `syncAutostartRuntime`, `computeAutostartBundleSha256` | `src/startup.js` | Copia os **13** arquivos allowlist para `R/` + `manifest.json`. Digest = sha256 de `rel + NUL + bytes + NUL`; só reescreve quando o conteúdo difere (não apenas nomes). |
| `syncRuntimeIfInstalled()` | `src/startup.js` | Só age se já houver manifest/launcher staged (PC limpo não stageia). Migra manifest v1 → grava `config.json` com `lan-tailscale`. |
| `getStatus()` | `src/startup.js` | Consulta `schtasks` + `/__dsh_health` em paralelo e lê `run/*.json`, sentinelas, manifest e `config.json`. Expõe `supervisorOutdated` (`launcherSyncedAt > supervisor.startTimeUtc`). |
| `setEnabled(enabled, {bindMode})` | `src/startup.js` | Executa **o instalador staged** (`-Action Install/Remove -StateDir ... [-BindMode]`), `cwd` no runtime, timeout 30 s; devolve status + `output`. |
| `querySupervisor()` | `src/startup.js` | Roda o launcher staged com `-Status` (sem efeito), lê o JSON da última linha e classifica ancestralidade via `locateInTree` (`inside`/`outside`/`unknown`). |
| `locateInTree(pid)` | `src/startup.js` | Cadeia de PIDs via CIM (até 24 níveis). Cadeia vazia em erro = `unknown`, nunca "seguro matar". |
| `requestRestart(attemptId)` | `src/startup.js` | Decide entre suicídio (`process.exit(0)` após 500 ms), `-Restart` destacado por `spawn`, recusa ou `{mode:'unmanaged'}`. Loga tudo em `run/restart-attempts.log`. |
| `tryRecoverSupervisor(current)` | `src/startup.js` | Se o supervisor caiu, dispara a tarefa agendada e faz poll (6 s / 500 ms) até `supervisorRunning`. Aborta se ficar `paused`. |
| `assertRestartCooldown()` | `src/startup.js` | Recusa novo restart se `run/last-restart.json` for mais recente que `RESTART_MIN_INTERVAL_MS` (120 s). Vale entre abas e navegadores. |
| `logAttempt`, `readLastRestartMs`, `writeLastRestartMs` | `src/startup.js` | Trilha append-only e carimbo de cooldown; sobrevivem ao suicídio do processo. |
| `AUTOSTART_RUNTIME_FILES`, `AUTOSTART_MANIFEST_VERSION=2`, `DEFAULT_TASK_NAME`, `DEFAULT_HEALTH_URL` | `src/startup.js` | Constantes que amarram allowlist, manifest, tarefa (`DSH Browser Supervisor`) e saúde (`http://127.0.0.1:3080/__dsh_health`). |
| `defaultAutostartStateDir` | `src/startup.js` | **Deliberadamente não herda** `DSH_AUTOSTART_STATE_DIR`/`DSH_AUTOSTART_DIR` (evita operar no tree de outro plugin). |
| `classifyOwnership(input)` | `src/ownership.js` | Classificador **puro**: `transition` → `owned` → `legacy-staged` → `legacy-active` → `foreign` → `clean` → `unknown`. |
| `collectOwnership(...)` | `src/ownership.js` | Coleta evidência real: ação da tarefa (`-File`/`-StateDir`), manifest, donos da :3080 via netstat, PIDs verificados e lock de migração. Runners injetáveis (teste offline). |
| `detectToolkitConflict(ctx)` | `src/ownership.js` | Bloqueia mutações quando um toolkit < 2.0.0 (sem `generalApiVersion: 2`) ainda está instalado. Nunca lança. |
| `dispatchSupervisorRpc`, `registerSupervisorRpc`, `fetchRouteFor` | `src/rpc.js` | Seis rotas Fetch em `/api/spig-supervisor.<endpoint>`; exige `application/json`, envelope `client-request` e `method` exato. |
| `registerProfileCheckpoint(ctx, ...)` | `src/profile-checkpoint.js` | Escuta `app-boot/config-reload`, valida estágio canônico e manda **só o digest** ao launcher (`-CheckpointHash`), com debounce 400 ms e retry só em exit 75. |

## 3. Superfície RPC (host)

| Endpoint | Payload | Efeito |
|---|---|---|
| `spig-supervisor.get` | — | Lê `restartButton`. |
| `spig-supervisor.update` | `{ restartButton: boolean }` | Grava preferência (atômico). |
| `spig-supervisor.status` | — | `getStatus()` + `ownership`/`ownershipReason`. |
| `spig-supervisor.setStartup` | `{ enabled: boolean, bindMode?: 'loopback'\|'lan-tailscale' }` | Instala/remove a tarefa. Recusa trocar `bindMode` com a tarefa instalada (`supervisor/maintenance-required`). |
| `spig-supervisor.querySupervisor` | — | Diagnóstico puro do launcher staged. |
| `spig-supervisor.restart` | `{ attemptId?: uuid }` | Reinício supervisionado; `attemptId` é só rastreio. |

Códigos de erro: `supervisor/bad-request`, `supervisor/conflict`, `supervisor/maintenance-required`, `supervisor/not-found`, `supervisor/error`, `gateway/bad-request`.
**Modo diagnóstico:** com conflito de toolkit, `get`/`status`/`querySupervisor` continuam funcionando; só as mutações são bloqueadas (`rpc.js`).

## 4. Cliente browser (`src/client/`)

| Símbolo | Arquivo | Comentário |
|---|---|---|
| `createSupervisorClient(require)` | `supervisor-client.js` | Fábrica do módulo; exporta `name`, `inject: [slots, connection, locale]`, `apply`, `mountSupervisor`, `createSupervisorClientController`, `createRestartRunner`. |
| `LOCALES` (en, pt-BR) | `supervisor-client.js` | Strings da UI embutidas no bundle (o `locale/*.json` só carrega metadados). |
| `SupervisorPage` | `supervisor-client.js` | Página **Settings → Supervisor**: status, liga/desliga autostart, `bindMode` (travado se instalado), toggle do botão, **Restart now**, avisos de `outdated`/conflito. |
| `RestartFooterButton` | `supervisor-client.js` | Botão vermelho ⟳ no slot `sidebar.footer.action` (id `spig-supervisor-restart`, `order: 10000`), montado/desmontado via fork Cordis conforme a preferência. |
| `RestartConfirmModal` | `supervisor-client.js` | Modal acessível: foco em *Não*, Escape cancela, spinner + barra durante o trabalho. |
| `createRestartRunner(...)` | `supervisor-client.js` | Coração do reinício no browser: preflight `GET /__dsh_restart_status` (exige `protocol === 1`), **um** RPC, espera geração nova, navega para `/?_dsh_resume=<id>.<gen>.0` preservando search/hash. |
| `RestartReady` | `supervisor-client.js` | Componente em `shell.overlay`: só chama `window.__spigRestartReady()` depois que um RPC `get` real responde no documento novo. |
| `createSupervisorController(...)` | `supervisor-client.js` | Cache de settings/status + `syncFooterFork()` (monta/desmonta o fork com guarda de geração). |
| `ensureSupervisorStyle()`, `ToggleSwitch` | `supervisor-client.js` | CSS de animações injetado uma vez; switch acessível (`role="switch"`). |
| `restart-policy.js` | `restart-policy.js` | Constantes/política puras. **Só `RESTART_MARKER_TTL_MS` é usado pelo cliente**; o resto (`shouldJoinRestart`, `nextStability`, `bootScriptPaths`, `cacheBustedLocation`, `hostRestartAllowed`…) existe para testes/paridade. `build.mjs` concatena este arquivo com `export ` removido. |

Chave de storage da tentativa: `spig-dsh-supervisor.restart.v1` (`{id, generation, expires}`, TTL 180 s) — serve para uma segunda aba "entrar" no reinício em curso em vez de disparar outro.

## 5. Runtime staged — o que o Windows executa (`autostart/`)

Imutável no pacote; copiado por SHA-256 para `$DSH_HOME/plugins/spig-dsh-supervisor/autostart/runtime/`. Estado operacional (`config.json`, `run/`, `logs/`, `backup/`) fica **ao lado**, nunca dentro do pacote.

| Arquivo | Papel | Comentário |
|---|---|---|
| `dsh-navegador.mjs` | Wrapper | Valida :3080 existente, resolve `bindMode`, spawna o DSH interno (`ELECTRON_RUN_AS_NODE=1`, porta efêmera, `--patch` do picker), sobe o proxy, faz trace em `run/boot-trace.log`, captura stdout do filho em `run/child-output.log` (120 linhas, tokens redigidos), descobre Tailscale a cada 15 s e cai para loopback após 8 falhas. |
| `local-web-proxy.mjs` (`LocalWeb`) | Proxy :3080 | Sem login: descobre e reaproveita o cookie `dsh-auth-*` do upstream (cache 5 min). Endpoints próprios: `/__dsh_health` (teste de login, corpo `ok`), `/__dsh_restart_status` (`protocol`, `revision`, `generation`, `ready`), `/__dsh_reopen` (410/409 para aba de cliente antigo). Filtro de peer/Origin/Host; WebSocket por `upgrade()`. |
| `restartWatchdog(config)` (embutido no proxy) | Watchdog de retorno | Injetado no `<head>` de toda navegação de documento com `_dsh_resume`. Mostra card, tenta reabrir até 2×, expõe `window.__spigRestartReady`. Independe de React/bundle. |
| `dsh-picker-browse.patch.yml` | Fix de sessão 0 | Desliga `directory-picker` nativo e insere o par `browse` (host + client). Passado só ao processo filho via `--patch`. |
| `dsh-web-launcher.ps1` | Supervisor persistente | Processo PowerShell que fica vivo: mutex único, adota instância verificada da porta, gate de perfil, spawn, health por posse exclusiva da porta + corpo `ok`, carência 180 s, 3 falhas → restart, backoff 2 s→60 s, detecção de update por fingerprint de conteúdo, checkpoint no boot verificado. Ações: sem flag (supervisionar), `-Status`, `-Pause`, `-Stop`, `-Start`, `-Restart`, `-CheckpointHash`. |
| `supervisor-control.ps1` | Dispatcher seguro | Uma única ação explícita (`-Status [-ProbeHealth]`, `-Start`, `-Pause`, `-Stop`, `-Restart`, `-Control`). Resolve o **par** staged+state, autofixa o home quando rodado do stage, verifica a tarefa canônica e prova que o shell está **fora** da árvore antes de Stop/Restart. |
| `install-supervisor.ps1` | Instala/remove a tarefa | Só roda do stage canônico (exit 3). Cria tarefa `DSH Browser Supervisor` (Interactive/Limited, trigger AtLogOn, `RestartCount 999`, `IgnoreNew`), runner VBS oculto, shim `dsh`, atalho do painel, `config.json`; guarda migração cross-dir (exit 6/7) e neutraliza `iniciar-harness.vbs` legado. |
| `profile-recovery.ps1` | Checkpoint/restauração | Dois slots checksummed (`latest.json`/`previous.json`) em `backup/profile-web/`. Só restaura patch **inteiramente NUL**. Segue o lock do escritor do DSH (`package.json.lock` + claim de takeover), grava intenção antes, usa `File.Replace` e preserva o deslocado como `cordis.patch.yml.corrupt-supervisor-<guid>`. |
| `dsh-control.ps1` | Painel WinForms | Só existe enquanto aberto. Botões: Resume/Start, Pause, Restart, Stop, Open Web, Logs + linha de prontidão e estado do patch. Também atende `-ShimDispatch` (comando `dsh web`). |
| `install-control-shortcut.ps1` | Atalho `DSH Control.lnk` | Aponta para `powershell.exe` + `dsh-control.ps1`, com `-StateDir` fixado. `-Uninstall` remove. |
| `setup.cmd` / `control-dsh.cmd` | Entradas de console | Atalhos finos para `supervisor-control.ps1` (normal / `-Control`). |
| `README.md`, `LICENSE` | Texto | Crédito da base MIT (`Ghost011118/dsh-autostart`) e contrato de comandos. |

## 6. Estado em disco (produção)

`S = $DSH_HOME/plugins/spig-dsh-supervisor/autostart/`

| Caminho | Conteúdo |
|---|---|
| `S/config.json` | `{version:1, bindMode}` — `loopback` ou `lan-tailscale`. |
| `S/run/supervisor.json` | `{pid, startTimeUtc, kind:"supervisor"}` — identidade do PowerShell vivo. |
| `S/run/dsh-web.json` | `{pid, startTimeUtc, kind:"custom"}` — identidade do wrapper. PID só vale se criação bater em ±1 s. |
| `S/run/restart-attempts.log` | Trilha append-only de cada pedido/recusa/erro de restart. |
| `S/run/last-restart.json` | Carimbo do último restart aceito (base do cooldown de 120 s). |
| `S/run/pause.sentinel`, `stop.sentinel` | Pausa do restart automático (o `stop` é legado). |
| `S/run/boot-trace.log`, `run/child-output.log` | Marcos de boot (ms) e stdout do DSH com tokens redigidos. |
| `S/run/tailnet-hosts.json` | Últimos peers/DNS do Tailscale, para o proxy aceitar Host correto logo após reiniciar. |
| `S/run/dsh-web-launcher-hidden.vbs` | Runner oculto gerado pelo instalador. |
| `S/runtime/` + `manifest.json` | Cópia staged + `{version:2, packageVersion, sourceSha256, launcherSha256, syncedAt, launcherSyncedAt, files}`. |
| `S/logs/launcher-*.log` | Log por execução do supervisor (`launcher-<stamp>-<pid>.log`). |
| `S/backup/profile-web/` | `latest.json`, `previous.json`, `last-restore.json` (recuperação do YAML). |
| `$DSH_HOME/plugins/spig-dsh-supervisor/settings.json` | Preferência: `{version:1, settings:{restartButton}}`. |
| `$DSH_HOME/plugins/spig-dsh-supervisor/migration/<GUID>/` | `snapshot.json`, `original-task.xml`, `journal.jsonl`, `receipt.json`, `worker.ps1` (cutover). |
| `%LOCALAPPDATA%\Programs\DSH-Web-Command\` | `dsh.cmd` (marcador `REM DSH_FIXED_WEB_SHIM_V1`), `dsh-shim.ps1`, `shim-targets.json` (UTF-8, caminhos como dado). |

## 7. Operações pontuais (`ops/`)

| Arquivo | Papel | Comentário |
|---|---|---|
| `split-cutover.ps1` | Handoff toolkit → supervisor | Ações `Prepare/Queue/Run/Recover/QueueRollback/Finalize`. Journal durável com estados `prepared → stopping-old → old-stopped → installing-new → verifying → committed` (+`rolling-back`/`rolled-back`/`manual-required`). Recalcula o digest staged igual ao host, arma recovery +5 min, recusa rodar dentro da árvore. Exit 0/2/3/4/5/6/7. |
| `audit-supervisor.ps1` | Auditoria read-only | Confere tarefa (ação/SID/principal/settings), 1 launcher, PID+UTC vs `run/*.json`, dono da :3080, `config.json`, `manifest.json` v2, sentinelas ausentes, shim + PATH (1 entrada), `.lnk`, saúde `200 ok` e journal sem colisão. Exit 1 em qualquer divergência. |

## 8. Build, gates e empacotamento

| Arquivo | Papel | Comentário |
|---|---|---|
| `scripts/build.mjs` | Gera `lib/client.js` | Concatena `restart-policy.js` (sem `export `) + `supervisor-client.js` dentro do `ModuleLoader`. `--check` falha se estiver fora de sincronia. |
| `scripts/check.mjs` | Gate estático | Sintaxe JS; **ASCII puro, sem BOM** em `autostart/**` e `ops/**`; proíbe caminhos locais hardcoded em `src/`, `lib/index.js`, `scripts/`; exige os 13 arquivos staged presentes **e** publicados em `files`; verifica paridade de `lib/client.js`. |
| `scripts/run-tests.mjs` | Runner | `node --test test/*.test.mjs`, com `DSH_AGY_DEBUG=0` por padrão. Aceita arquivos específicos. |
| `package.json` | Manifesto | `dsh.bundle.patch` = `cordis.patch.yml`; `dsh.client` injeta connection/locale/ui-renderer/ui-settings/ui-sidebar; `files` publica `lib`, `src`, `ops`, subset de `autostart`, docs e locale. |
| `cordis.patch.yml` | Mount | Um único `insert` do plugin no perfil. |

## 9. Testes (`test/*.test.mjs`, 15 arquivos, offline)

| Arquivo | Cobre |
|---|---|
| `store-migration` | Default/atômico, BOM e corrupção, import único da preferência legada, path canônico. |
| `ownership-restart` | Todos os ramos de `classifyOwnership` + conflito de toolkit. |
| `cutover-rollback` | Superfície de ações, guardas de ancestralidade, exits distintos, auditor read-only. |
| `profile-checkpoint` | Snapshot no reload, retry só em exit 75, junção/symlink, PID pai. |
| `profile-recovery` | Checkpoint verificado, restauração só de zero-filled, lock vivo/morto, junction, prontidão HTTP real, reparo antes do spawn. |
| `supervisor-control` | SID da conta curta, pareamento stage+state, `-Start` não recadastra, prova fora-da-árvore, painel. |
| `restart-cooldown` | Carimbo do primeiro suicídio, recusa imediata, expiração. |
| `restart-policy` | Markers, estabilidade, URLs decodificadas, cache-bust. |
| `autostart-startup` | Sync/allowlist/tamper, `-Status` sem escrita, instalador do checkout proibido, recuperação de supervisor, cooldown pós-recovery, S2 (LAN implícita, Remove escopado, shim sem paths). |
| `client-lifecycle` | Exports, seção Settings, fork do rodapé monta/desmonta, sem DOM alheio. |
| `bundle-parity-contract` | 13 arquivos na ordem canônica, paridade com baseline, APIs schemastery v3, digest estável, packlist. |
| `supervisor-rpc` | Seis endpoints, validações, merge de ownership, modo conflito, envelope de erro. |
| `restart-browser` | Chromium real (opcional: `SPIG_RESTART_BROWSER` + `SPIG_RESTART_BROWSER_TMP`). |
| `restart-runner` | RPC perdido não navega em cego; proxy desconhecido recusa. |
| `restart-return` | Protocolo HTTP identifica proxy e instala watchdog antes dos scripts do app. |

## 10. Docs

| Arquivo | Assunto |
|---|---|
| `docs/ARCHITECTURE.md` | Layout, runtime staged, semântica de restart, autoridade, cliente. |
| `docs/CUTOVER.md` | Interface e rollback do handoff. |
| `docs/PROFILE-RECOVERY.md` | Escopo, garantias e limitações do recovery do YAML web. |
| `docs/RESTART-DIAGNOSTICS.md` | Critério de aceitação (1 clique, mesma aba, sem F5) e captura de falha. |
| `RECOVERY.md` | Procedimento emergencial quando o DSH não abre. |
| `docs/INCIDENTE-2026-11-29.md` | Linha do tempo do YAML zerado (52.110 bytes). |
| `docs/HANDOFF-supervisor-2026-11-30.md` | Contexto da sessão que endureceu tudo; lista causas raiz. |
| `docs/history/AUTOSTART_MIGRATION_*.md` | Planos/revisões pré-split. |

## 11. Divergências e armadilhas detectadas

Pontos em que doc e código não batem hoje — úteis antes de mexer:

1. `docs/ARCHITECTURE.md` diz que o botão do rodapé usa `order: -100`; o código usa **`order: 10000`** (`supervisor-client.js`).
2. A mesma doc descreve o retorno como "25 s down / 180 s up contra `/__dsh_health`"; o fluxo atual é **preflight de protocolo + geração + watchdog**, sem poll de saúde no cliente.
3. `src/client/restart-policy.js` exporta vários helpers (`shouldJoinRestart`, `nextStability`, `bootScriptPaths`, `cacheBustedLocation`, `hostRestartAllowed`…) que **não são usados pelo cliente publicado** — só por testes e pela constante `RESTART_MARKER_TTL_MS`.
4. `restart-policy.js` usa a chave `spig-dsh-supervisor.restart`; o cliente real usa `spig-dsh-supervisor.restart.v1`. São chaves distintas de propósito.
5. `docs/MAPA-SUPERVISOR.md` (este arquivo) **não** está em `package.json > files` — não é publicado no bundle.
6. Não há `.github/workflows` (sem CI) nem `.githooks`/`core.hooksPath` ativo: o gate `build && check && test` é manual.
7. `.gitignore` cobre `autostart/dsh-autostart/{backup,config.json,logs,run}` — os artefatos de estado **não** são versionados.
8. `docs/INCIDENTE-2026-11-29.md` está versionado mas contém caminhos desta máquina (`D:\Projetos\...`, `GUSTAVO\Gustavo`).

## 12. Invariantes de operação

- Só a cópia **staged** supervisiona/instala; o checkout nunca registra ou remove a tarefa de produção.
- Instalar/parar de dentro da árvore viva do DSH é proibido (`taskkill /T` colhe o chamador).
- Restart só com prova de posição: `inside` → suicídio; `outside` → `-Restart` destacado; `unknown` → recusa.
- Recuperação de perfil só para patch **inteiramente NUL**, só com checkpoint verificado, nunca escolhendo backup antigo sozinho.
- PS1/CMD staged: ASCII puro, sem BOM. Sem caminho de usuário hardcoded em `src/`/`lib/index.js`/`scripts/`.
- Nunca logar tokens, cookies, XML de tarefa ou linhas de comando completas com segredo; saúde só afirma `200` + corpo `ok`.
- Alterou um arquivo staged → atualizar allowlist em `src/startup.js`, `package.json`, as **duas** listas do `split-cutover.ps1` e os testes de paridade.
- Alterou `src/client/*` → `npm run build` obrigatório (`lib/client.js`).
- Alterou PowerShell → só vale depois de re-sync **e** restart do supervisor (ou novo logon); a própria UI sinaliza com `supervisorOutdated`.
