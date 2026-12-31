# Mapa do plugin `spig-dsh-supervisor`

> Documento de consulta: o que o plugin faz e **onde** está implementado.
> **Varredura original em 06/12/2026** (commit `c712018`), **revalidada em
> 12/12/2026 contra `d63c48d`** (correções SUP-01..SUP-08) e novamente nesta
> revisão do mapa: constantes numéricas, contagens datadas, códigos HTTP,
> ordens de slot e usos (prod vs. teste) conferidos contra o código.
> Comentários curtos; para o "porquê" detalhado, ver os docs na §10. Achados
> que o código ainda não corrigiu estão na §11. Números com data são
> retrato daquele commit — nenhum gate os cobra; o gate cobra existência,
> cobertura de inventário e espelho do bloco.
>
> **Ponto de entrada:** [MAPA-SUPERVISOR.md](../MAPA-SUPERVISOR.md) (raiz) tem o
> roteador `Rotas por tarefa`. Este arquivo é o detalhe por seção (§2–§12) e o
> **inventário arquivo→função** que o gate `scripts/check-map-inventory.mjs`
> confere — as rotas não são duplicadas aqui.

## Panorama (leia primeiro)

Escala em 12/12/2026 (`d63c48d`, `git ls-files`): **29 fontes de
produção (7.305 linhas)** — `src/` (7 arquivos, 2.683), runtime staged
`autostart/` (13, 2.870), `ops/` (2, 477), `scripts/` (5, 1.188),
`lib/index.js` + `cordis.patch.yml` (87) — mais 17 arquivos de teste
(4.501 linhas) e `lib/client.js` gerado (1.154, nunca ler para orientação).

Hotspots (metade do risco em 4 arquivos): `dsh-web-launcher.ps1` (1.053),
`supervisor-client.js` (969), `startup.js` (782), `local-web-proxy.mjs` (478).

Camadas: cliente browser (§4) → RPC (§3) → host (§2) → launcher staged (§5);
estado em disco (§6) é o contrato entre todos. Rotas críticas: restart
(`createRestartRunner` → `requestRestart` → suicide/`-Restart` → watchdog) e
recovery do YAML (`profile-recovery.ps1` + `registerProfileCheckpoint`).

Divergências, defeitos conhecidos e histórico do que cada revisão corrigiu
moram num lugar só: §11. Este Panorama não os duplica de propósito.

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
| 10 | Proxy descobre cookie `dsh-auth-*` para falar com o upstream (sondagens de saúde/readiness usam login novo ou em andamento, sem bloquear nem invalidar o cache válido; tráfego comum reaproveita o cache de 5 min — SUP-02) | `LocalWeb.credentials` |
| 11 | Host DSH carrega o plugin via patch e registra RPC + checkpoint | `cordis.patch.yml`, `lib/index.js` |
| 12 | Cliente monta página Settings, overlay e (opt-in) botão do rodapé | `src/client/supervisor-client.js` |

## 2. Host — núcleo (`lib/index.js`, `src/*.js`)

<!-- inventario: coluna=2 -->

| Símbolo | Arquivo | Comentário |
|---|---|---|
| `name`, `inject: ["connection"]`, `Config` | `lib/index.js` | Manifesto Cordis; `Config` declara `taskName/healthUrl/statePath/settingsPath/autostartDir` como `z.any()`. |
| `apply(ctx, config)` | `lib/index.js` | Monta `store` + `startup`, sincroniza runtime se já instalado, importa preferência legada, registra RPC e checkpoint. Retorna `{ store, startup }`. |
| `importLegacyPreferenceOnce()` | `lib/index.js` | Lê `plugins/spig-dsh-toolkit/general-configs.json` **uma vez** e importa `restartButton`. |
| `SupervisorStore` — `snapshot/update/importLegacyRestartButton/_persist` | `src/store.js` | Estado único: `restartButton` (default `false`). Escrita atômica (tmp + rename), fila de writes serializada, tolera BOM/JSON corrompido. |
| `readLegacyRestartButton`, `defaultSupervisorSettingsPath` | `src/store.js` | Entende os dois formatos do toolkit e resolve `settings.json` no tree do plugin. |
| `createStartupController(...)` | `src/startup.js` | Oferece `getStatus`, `setEnabled`, `querySupervisor`, `requestRestart`, `syncRuntimeIfInstalled`. |
| `syncAutostartRuntime`, `computeAutostartBundleSha256` | `src/startup.js` | Copia os **13** arquivos allowlist para `R/` + `manifest.json`. Digest = sha256 de `rel + NUL + bytes + NUL`; só reescreve quando o conteúdo difere (não apenas nomes). |
| `syncRuntimeIfInstalled()` | `src/startup.js` | Só age se já houver manifest/launcher staged (PC limpo não stageia). Migra manifest v1 → grava `config.json` com `lan-tailscale`. |
| `getStatus()` | `src/startup.js` | Consulta `schtasks` + `/__dsh_health` em paralelo e lê `run/*.json`, sentinelas, manifest e `config.json`. Expõe `supervisorOutdated` (`launcherSyncedAt > supervisor.startTimeUtc`). |
| `setEnabled(enabled, {bindMode})` | `src/startup.js` | Executa **o instalador staged** (`-Action Install/Remove -StateDir ... [-BindMode]`), `cwd` no runtime, timeout 30 s; devolve status + `output`. |
| `querySupervisor()` | `src/startup.js` | Roda o launcher staged com `-Status` (sem efeito), lê o JSON da última linha e classifica ancestralidade via `locateInTree` (`inside`/`outside`/`unknown`). |
| `locateInTree(pid)` | `src/startup.js` | Cadeia de PIDs via CIM (até 24 níveis). Cadeia vazia em erro = `unknown`, nunca "seguro matar". |
| `requestRestart(attemptId)` | `src/startup.js` | Exige supervisor vivo e ancestralidade comprovada: `inside` agenda `process.exit(0)` após 500 ms; `outside` exige confirmação de criação do PowerShell destacado; `unknown` recusa o pedido. Sem gerenciamento devolve `{mode:'unmanaged'}`. Diagnóstico em `run/restart-attempts.log`. |
| `tryRecoverSupervisor(current)` | `src/startup.js` | Se o supervisor caiu, dispara a tarefa agendada e faz poll (6 s / 500 ms) até `supervisorRunning`. Aborta se ficar `paused`. |
| `assertRestartCooldown()` | `src/startup.js` | **Pré-checagem somente-leitura**: recusa cedo se `run/last-restart.json` for mais recente que `RESTART_MIN_INTERVAL_MS` (120 s). A autoridade é `reserveRestartWindow()` sob lock (linha seguinte) — inclusive a re-checagem pós-recovery, que **não** repete esta função. |
| `logAttempt`, `reserveRestartWindow`, `releaseReservation` | `src/startup.js` | Trilha de tentativas, reserva exclusiva com publicação atômica do carimbo antes de agir e reversão se o processo externo não iniciar. |
| `AUTOSTART_RUNTIME_FILES`, `AUTOSTART_MANIFEST_VERSION=2`, `DEFAULT_TASK_NAME`, `DEFAULT_HEALTH_URL` | `src/startup.js` | Constantes que amarram allowlist, manifest, tarefa (`DSH Browser Supervisor`) e saúde (`http://127.0.0.1:3080/__dsh_health`). `DEFAULT_AUTOSTART_DIR` é export órfão (nenhum consumidor no repo). |
| `defaultAutostartStateDir` | `src/startup.js` | **Deliberadamente não herda** `DSH_AUTOSTART_STATE_DIR`/`DSH_AUTOSTART_DIR` (evita operar no tree de outro plugin). |
| `classifyOwnership(input)` | `src/ownership.js` | Classificador **puro**: `transition` → `owned` → `legacy-staged` → `legacy-active` → `foreign` → `clean` → `unknown`. |
| `collectOwnership(...)` | `src/ownership.js` | Coleta evidência: ação da tarefa (`-File`/`-StateDir`), manifest, donos da :3080 via netstat, PIDs **lidos** de `run/*.json` e lock de migração. **Os PIDs aqui são só inteiros parseados** (`defaultReadVerifiedPid`), sem checagem de creation-time — a verificação ±1 s existe no launcher/instalador, não neste coletor. **O "lock" é qualquer subdiretório em `migration/`**, inclusive transação já finalizada. Nunca passa `legacyEvidence` (só teste cobre `legacy-active`). Runners injetáveis (teste offline). |
| `detectToolkitConflict(ctx)` | `src/ownership.js` | Bloqueia mutações quando um toolkit < 2.0.0 (sem `generalApiVersion: 2`) ainda está instalado. Nunca lança. |
| `dispatchSupervisorRpc`, `registerSupervisorRpc`, `fetchRouteFor` | `src/rpc.js` | Oito rotas Fetch em `/api/spig-supervisor.<endpoint>` (incl. `checkVersions` e `installVersion`); exige login proprietário vivo com vínculo no Device Hub, `application/json`, envelope `client-request` e `method` exato. |
| `createVersionChecker`, `createVersionInstaller`, `findReleaseTarball` | `src/versions.js` | Verifica releases do GitHub (`setup-v*` com `.tgz` do plugin e `plugin-v*`/`v*`), valida URL confiável, faz preflight e instala via `pluginManager` com rollback e aviso de reinício (`pendingRestart`). |
| `registerProfileCheckpoint(ctx, ...)` | `src/profile-checkpoint.js` | Escuta `app-boot/config-reload`, valida estágio canônico e manda **só o digest** ao launcher (`-CheckpointHash`), com debounce 400 ms e retry só em exit 75. |

## 3. Superfície RPC (host)

| Endpoint | Payload | Efeito |
|---|---|---|
| `spig-supervisor.get` | — | Lê `restartButton`. |
| `spig-supervisor.update` | `{ restartButton: boolean }` | Grava preferência (atômico). |
| `spig-supervisor.status` | — | `getStatus()` + `ownership`/`ownershipReason`. |
| `spig-supervisor.setStartup` | `{ enabled: boolean, bindMode?: 'loopback'\|'lan-tailscale' }` | Instala/remove a tarefa. Recusa trocar `bindMode` com a tarefa instalada (`supervisor/maintenance-required`). |
| `spig-supervisor.querySupervisor` | — | Diagnóstico do launcher staged. O botão consulta `managed` em acesso direto sem protocolo do proxy. |
| `spig-supervisor.restart` | `{ attemptId?: uuid }` | Reinício supervisionado; `attemptId` é só rastreio. |
| `spig-supervisor.checkVersions` | `{ force?: boolean }` | Lista releases GitHub mais novas que a versão instalada do plugin + estado `pendingRestart`. |
| `spig-supervisor.installVersion` | `{ version: string }` | Instala o `.tgz` oficial da release via `pluginManager` (com rollback e aviso de reinício). |

Códigos de erro: `supervisor/bad-request`, `supervisor/conflict`, `supervisor/maintenance-required`, `supervisor/not-found`, `supervisor/error`, `gateway/bad-request`.
**Modo diagnóstico:** com conflito de toolkit, `get`/`status`/`querySupervisor` continuam funcionando; só as mutações são bloqueadas (`rpc.js`).

## 4. Cliente browser (`src/client/`)

<!-- inventario: coluna=2 -->

| Símbolo | Arquivo | Comentário |
|---|---|---|
| `createSupervisorClient(require)` | `src/client/supervisor-client.js` | Fábrica do módulo; exporta `name`, `inject: [slots, connection, locale]`, `apply`, `mountSupervisor`, `createSupervisorClientController`, `createRestartRunner`, `SUPERVISOR_SETTINGS_NS` (usado em teste). |
| `LOCALES` (en, pt-BR) | `src/client/supervisor-client.js` | Strings da UI embutidas no bundle (o `locale/*.json` só carrega metadados). |
| `SupervisorPage`, `SpigSupervisorVersionsSection` | `src/client/supervisor-client.js` | Página **Settings → Supervisor** e seção **Versões** em `Plugins → Spig Supervisor` (verificador GitHub, botão **Instalar** com confirmação, banner de reinício com **Reiniciar agora**). |
| `RestartFooterButton` | `src/client/supervisor-client.js` | Botão vermelho ⟳ no slot `sidebar.footer.action` (id `spig-supervisor-restart`, `order: 10000`), montado/desmontado via fork Cordis conforme a preferência. |
| `RestartConfirmModal` | `src/client/supervisor-client.js` | Modal acessível: foco em *Não*, Escape cancela, spinner + barra durante o trabalho. |
| `createRestartRunner(...)` | `src/client/supervisor-client.js` | Coração do reinício no browser: preflight `GET /__dsh_restart_status` (exige `protocol === 1`), **um** RPC, espera geração nova, navega para `/?_dsh_resume=<id>.<gen>.0` preservando search/hash. Fora da :3080 sem `ready`, consulta `spig-supervisor.querySupervisor` e oferece recarga somente se `value.managed === false`. |
| `RestartReady` | `src/client/supervisor-client.js` | Componente em `shell.overlay`: só chama `window.__spigRestartReady()` depois que um RPC `get` real responde no documento novo. |
| `createSupervisorController(...)` | `src/client/supervisor-client.js` | Cache de settings/status + `syncFooterFork()` (monta/desmonta o fork com guarda de geração). |
| `ensureSupervisorStyle()`, `ToggleSwitch` | `src/client/supervisor-client.js` | CSS de animações injetado uma vez; switch acessível (`role="switch"`). |
| constantes e helpers de política | `src/client/restart-policy.js` | Constantes/política puras, **16 exports**. Em produção só se usam **2**: `RESTART_MARKER_TTL_MS` (cliente) e `RESTART_MIN_INTERVAL_MS` (host). **12 têm cobertura de teste mas nenhum chamador de produção** (`RESTART_MARKER_KEY`, `RESTART_STABLE_REQUIRED`, `readRestartMarker`, `writeRestartMarker`, `clearRestartMarker`, `shouldJoinRestart`, `nextStability`, `hostRestartAllowed`, `decodeHtmlAttribute`, `bootScriptPaths`, `isJavaScriptContentType`, `cacheBustedLocation`). **2 não têm referência nem em teste**: `RESTART_ORPHAN_AGE_MS`, `RESTART_SETTLE_MS`. `build.mjs` concatena o módulo inteiro no bundle com `export ` removido. |

**Nota sobre `red`:** `RED` foi trocado de `#ff6b6b` para `#ff0000` (commit `23bf44a`, 05/12/2026) e é a única fonte de cor do botão, do spinner e das bordas de erro.

**Ramos/mensagens sem produtor (ver §11.12):** o runner nunca envia `alreadyUp`, então os dois ramos `onDone({ ..., alreadyUp })` e a mensagem `restartAlreadyUp` são inalcançáveis; o getter `inFlight` do runner não tem leitor (a guarda ativa é `tabRestart`). Chaves de locale definidas e nunca lidas via `t()`: `ownershipLabel`, `enable`, `disable`, `enabling`, `restartOfflineError`.

Chave de storage da tentativa: `spig-dsh-supervisor.restart.v1` (`{id, generation, expires}`, TTL 180 s) — serve para uma segunda aba "entrar" no reinício em curso em vez de disparar outro.

## 5. Runtime staged — o que o Windows executa (`autostart/`)

<!-- inventario: coluna=1 -->

Imutável no pacote; copiado por SHA-256 para `$DSH_HOME/plugins/spig-dsh-supervisor/autostart/runtime/`. Estado operacional (`config.json`, `run/`, `logs/`, `backup/`) fica **ao lado**, nunca dentro do pacote.

| Arquivo | Papel | Comentário |
|---|---|---|
| `autostart/dsh-navegador.mjs` | Wrapper | Valida :3080 existente, resolve `bindMode`, spawna o DSH interno (`ELECTRON_RUN_AS_NODE=1`, porta efêmera, picker adaptativo sem overlay), sobe o proxy, faz trace em `run/boot-trace.log`, captura stdout do filho em `run/child-output.log` (120 linhas, tokens redigidos), descobre Tailscale com `execFile` assíncrono (um ciclo por vez, timeout 3 s, `maxBuffer` amplo, stderr ignorado), imediatamente e a cada 15 s, persiste `tailnet-hosts.json` só quando peers/hosts mudam, descarta resultado tardio após encerramento e cai para loopback após 8 falhas. |
| `autostart/local-web-proxy.mjs` | Proxy :3080 (`LocalWeb`) + watchdog | Aceita origem HTTPS só do `tailscale serve` local (loopback + `x-forwarded-proto`), com nome conhecido e nunca pelo Funnel (`servedOverHttps`). Sem login: descobre e reaproveita o cookie `dsh-auth-*` do upstream (cache de 5 min para tráfego comum; as sondagens exigem uma requisição nova ou em andamento; reapresentam o cookie ao mesmo destino para renovar o vínculo, sem aceitar o cache como prova de saúde — SUP-02). Sondas simultâneas compartilham a mesma promessa; a sonda não bloqueia nem invalida o cache válido (tráfego comum segue usando-o) e, se falhar, o cache permanece; sucesso renova o cache. Injeção de `x-dsh-local: 1` nas respostas. Endpoints próprios: `/__dsh_health` (**fora** do allow-list de Host — `200 ok` só prova que o login responde), `/__dsh_restart_status` (`protocol`, `revision`, `generation`, `ready`), `/__dsh_reopen` (**409**, aba de cliente antigo — **sem nenhum consumidor no repo**, só compatibilidade). Filtro de peer/Origin/Host; `403` cross-origin; WebSocket por `upgrade()`. O `restartWatchdog(config)` vive no mesmo arquivo: injetado no `<head>` de toda navegação de documento com `_dsh_resume`, mostra card, reabre até 2× e expõe `window.__spigRestartReady` sem depender de React/bundle. |
| `autostart/dsh-picker-browse.patch.yml` | Compatibilidade | Lista vazia preservada no inventário. Sem `--patch` e sem ampliar os hosts confiáveis; o seletor em loopback fica nativo no Windows. |
| `autostart/dsh-autostart/dsh-web-launcher.ps1` | Supervisor persistente | Processo PowerShell que fica vivo: mutex único, adota instância verificada da porta, gate de perfil, spawn, health por posse do loopback IPv4 + HTTP 200 e corpo `ok` (sonda HTTP com timeout/ReadWriteTimeout de 6000 ms), carência 180 s. Falhas `not-ready` fazem restart após 3 falhas consecutivas; falhas de host ocupado (categoria `http` `timeout` ou `http-503` com loopback ainda pertence ao processo gerenciado) só fazem restart com pelo menos 3 falhas consecutivas E sequência de pelo menos 90 s medida por `Stopwatch` monotônico (teto de tolerância, não isenção); `ready`, `ready-collision` e `unknown` zeram a sequência; logs incluem a duração. Colisão só em endereços externos não autoriza restart nem checkpoint. Usa backoff 2 s→60 s, checkpoint no boot verificado. Ações: sem flag (supervisionar), `-Status`, `-Pause`, `-Stop`, `-Start`, `-Restart`, `-CheckpointHash`. **Código após `if ($ChildCmd)` (spawn direto `dsh web` + fingerprint de update) é inalcançável no fluxo atual**: `$ChildCmd` sempre recebe o node nas linhas 74–81, então o ramo customizado sempre retorna primeiro. Comportamento de update (`updated`/fingerprint/`Wait-ChildExit` com `initialFingerprint`) fica morto junto. Colisão externa tratada em §6 (SUP-01). |
| `autostart/dsh-autostart/supervisor-control.ps1` | Dispatcher seguro | Uma única ação explícita (`-Status [-ProbeHealth]`, `-Start`, `-Pause`, `-Stop`, `-Restart`, `-Control`). Resolve o **par** staged+state, autofixa o home quando rodado do stage, verifica a tarefa canônica e prova que o shell está **fora** da árvore antes de Stop/Restart. |
| `autostart/dsh-autostart/install-supervisor.ps1` | Instala/remove a tarefa | Só roda do stage canônico (exit 3). Cria tarefa `DSH Browser Supervisor` (Interactive/Limited, trigger AtLogOn, `RestartCount 999`, `IgnoreNew`), runner VBS oculto, shim `dsh`, atalho do painel, `config.json`; guarda migração cross-dir (exit 6/7) e neutraliza `iniciar-harness.vbs` legado. |
| `autostart/dsh-autostart/profile-recovery.ps1` | Checkpoint/restauração | Dois slots checksummed (`latest.json`/`previous.json`) em `backup/profile-web/`. Só restaura patch **inteiramente NUL**. Segue o lock do escritor do DSH (`package.json.lock` + claim de takeover), grava intenção antes, usa `File.Replace` e preserva o deslocado como `cordis.patch.yml.corrupt-supervisor-<guid>`. |
| `autostart/dsh-autostart/dsh-control.ps1` | Painel WinForms | Só existe enquanto aberto. Botões: Resume/Start, Pause, Restart, Stop, Open Web, Logs + linha de prontidão e estado do patch. Também atende `-ShimDispatch` (comando `dsh web`). |
| `autostart/dsh-autostart/install-control-shortcut.ps1` | Atalho `DSH Control.lnk` | Aponta para `powershell.exe` + `dsh-control.ps1`, com `-StateDir` fixado. `-Uninstall` remove. |
| `autostart/dsh-autostart/setup.cmd` | Entrada de console | Atalho fino para `supervisor-control.ps1` (normal). |
| `autostart/dsh-autostart/control-dsh.cmd` | Entrada de console | Atalho fino para `supervisor-control.ps1 -Control`. |
| `autostart/dsh-autostart/README.md` | Texto | Contrato de comandos da base MIT (`Ghost011118/dsh-autostart`). |
| `autostart/dsh-autostart/LICENSE` | Texto | Licença da base. |

## 6. Estado em disco (produção)

`S = $DSH_HOME/plugins/spig-dsh-supervisor/autostart/`

| Caminho | Conteúdo |
|---|---|
| `S/config.json` | `{version:1, bindMode}` — `loopback` ou `lan-tailscale`. |
| `S/run/supervisor.json` | `{pid, startTimeUtc, kind:"supervisor"}` — identidade do PowerShell vivo. |
| `S/run/dsh-web.json` | `{pid, startTimeUtc, kind:"custom"}` — identidade do wrapper. A checagem PID + creation-time ±1 s existe no launcher/instalador/`supervisor-control`; o coletor do host (`collectOwnership`) só lê o inteiro, sem verificar criação. |
| `S/run/restart-attempts.log` | Trilha append-only de cada pedido/recusa/erro de restart. |
| `S/run/last-restart.json` | Reserva de reinício `{at: ISO}` (SUP-06). O intervalo de 120 s permanece se o processo morrer entre a reserva e o despacho; carimbo corrompido/ilegível recusa (não prova expiração). |
| `S/run/last-restart.lock/` | Diretório transitório com entrada `owner-<uuid>` para serializar reservas e reversões (SUP-06). Espera limitada; conteúdo desconhecido não é removido recursivamente. |
| `S/run/pause.sentinel` | Pausa o restart automático. `stop.sentinel` é legado: só lido e removido, nenhum código atual o cria. |
| `S/run/boot-trace.log`, `S/run/child-output.log` | Marcos de boot (ms) e stdout do DSH com tokens redigidos (wrapper). O launcher redireciona o filho customizado em `S/run/child-stdout.log` / `S/run/child-stderr.log`. |
| `S/tailnet-hosts.json` | **Na raiz de `S/`, não em `run/`**: últimos peers/DNS do Tailscale, para o proxy aceitar o Host correto logo após reiniciar. |
| `S/run/dsh-web-launcher-hidden.vbs` | Runner oculto gerado pelo instalador. |
| `S/runtime/` + `manifest.json` | Cópia staged + `{version:2, packageVersion, sourceSha256, launcherSha256, syncedAt, launcherSyncedAt, files}`. |
| `S/logs/launcher-*.log` | Log por execução do supervisor (`launcher-<stamp>-<pid>.log`). |
| `S/backup/profile-web/` | `latest.json`, `previous.json`, `last-restore.json` (recuperação do YAML). |
| `S/backup/DSH-Browser-Supervisor-task-before-boot.xml` | Backup da tarefa de logon gravado pelo instalador (raiz de `backup/`, fora de `profile-web/`). |
| `$DSH_HOME/plugins/spig-dsh-supervisor/settings.json` | Preferência: `{version:1, settings:{restartButton}}`. |
| `$DSH_HOME/plugins/spig-dsh-supervisor/migration/<GUID>/` | `snapshot.json`, `original-task.xml`, `journal.jsonl`, `receipt.json`, `worker.ps1` (cutover). |
| `%LOCALAPPDATA%\Programs\DSH-Web-Command\` | `dsh.cmd` (marcador `REM DSH_FIXED_WEB_SHIM_V1`), `dsh-shim.ps1`, `shim-targets.json` (UTF-8, caminhos como dado). |

**Saúde (`-Status -ProbeHealth`)** devolve `{paused, supervisorRunning, dshRunning, dshPid, port, installDir, stateDir, logDir, healthOk, webHealth, healthDetail, profileRecovery}`. `webHealth` tem 5 estados: `ready` (dono único + PID rastreado + HTTP 200 e corpo `ok`), `ready-collision` (loopback verificado, outro PID em endereço distinto; `healthOk: true`, sem checkpoint — SUP-01), `not-ready`, `unknown` (inventário inconclusivo ou disputa no loopback — **não** conta como falha), `not-probed`. `healthOk` é `true`/`false`/`null` — nunca confundir processo vivo com web pronto. Quem produz `webHealth`/`healthDetail` é o launcher (`dsh-web-launcher.ps1`, via `supervisor-control.ps1`) — `getStatus`/`querySupervisor` em `src/startup.js` não expõem esses campos. O `healthDetail` registra só PIDs, porta e a categoria da sonda (`ok`/`skipped`/`timeout`/`http-<code>`/`body-invalid`/`error`), nunca endereços IP nem corpo da resposta.

**Parada (SUP-04):** `Stop-ManagedInstance` valida o registro e a identidade (`same`/`gone`/`unknown`) antes de agir e espera a saída da instância. Falha de consulta não prova saída. Sem confirmação, preserva o estado; `-Stop` mantém a pausa e, assim como `-Restart`, retorna código 5. O ciclo automático não apaga o registro nessa falha (`$keepState`).

**Sinais de estado:** `pause.sentinel`/`stop.sentinel` pausam o restart automático (`stop` é legado). `run/last-restart.json` é a base do cooldown de 120 s e **sobrevive ao suicídio do host** — é o que impede duas abas de empilharem restarts.

## 7. Operações pontuais (`ops/`)

<!-- inventario: coluna=1 -->

| Arquivo | Papel | Comentário |
|---|---|---|
| `ops/split-cutover.ps1` | Handoff toolkit → supervisor | Ações `Prepare/Queue/Run/Recover/QueueRollback/Finalize`. Journal durável com estados `prepared → stopping-old → old-stopped → installing-new → verifying → committed` (+`rolling-back`/`rolled-back`/`manual-required`/`refused`). Recalcula o digest staged igual ao host, arma recovery +5 min, recusa rodar dentro da árvore. Exit 0/2/3/4/5/6/7. |
| `ops/audit-supervisor.ps1` | Auditoria read-only | Confere tarefa (ação/principal `Interactive`/settings — **não checa SID/UserId**; a prova de SID vive no `supervisor-control.ps1`), 1 launcher, PID+UTC vs `run/*.json`, dono da :3080, `config.json`, `manifest.json` v2, sentinelas ausentes, shim + PATH (1 entrada), `.lnk`, saúde `200 ok` e journal sem colisão. Exit 1 em qualquer divergência. |

## 8. Build, gates e empacotamento

<!-- inventario: coluna=1 -->

| Arquivo | Papel | Comentário |
|---|---|---|
| `scripts/build.mjs` | Gera `lib/client.js` | Concatena `restart-policy.js` (sem `export `) + `supervisor-client.js` dentro do `ModuleLoader`. `--check` falha se estiver fora de sincronia. |
| `scripts/check.mjs` | Gate estático | Sintaxe JS; **ASCII puro, sem BOM** em `.ps1`/`.cmd` de `autostart/**` e `ops/**`; proíbe quatro padrões de caminho local hardcoded em `.js`/`.mjs` de `src/`, `lib/index.js`, `scripts/` (tripwire, não prova); exige os 13 arquivos staged presentes **e** publicados em `files`; verifica paridade de `lib/client.js` em memória; roda os dois gates de mapa (rotas/R1–R4 + inventário). |
| `scripts/check-map-inventory.mjs` | Gate do inventário | Compara o conjunto de fontes no escopo com o conjunto declarado neste mapa: fonte sem linha (órfão), linha sem arquivo (fantasma), path repetido em tabela não chaveada e célula que não é caminho relativo exato (linha curta demais para a coluna declarada também é erro, não é ignorada). Lista o worktree via `git ls-files -z` já filtrado por arquivo regular no disco (remoção sem stage aparece como fantasma), com `GIT_CONFIG_COUNT=0` sanitizado no ambiente, e **falha fechado** sem Git. Exporta `checkInventoryCoverage`/`inventoryScopeFiles`/`worktreeFilesFrom`/`GIT_FILES_ARGS`/`GIT_ENV_OVERRIDES`; CLI `node scripts/check-map-inventory.mjs`. |
| `scripts/code-map.mjs` | Gate do roteador | Exige `## Rotas por tarefa` com tabela de 4 colunas, IDs kebab-case únicos, ≥1 link relativo existente nas colunas 3 e 4, e o bloco curado (≤900 caracteres **normalizados**) apontando para `<mapa>#rotas-por-tarefa` espelhado verbatim no `AGENTS.md`. Inclui R1 (teto de 5.000 B do `AGENTS.md`) e R2/R3/R4 (`.ignore` obrigatório/rastreado, texto ≥200 KiB coberto, guias aninhados fora da busca efetiva via `rg --files`, padrão obsoleto). `--sync` só reescreve esse bloco; `--check` não valida o inventário — esse é o `check-map-inventory.mjs`. **Limite:** nenhum dos dois gates valida os símbolos citados na tabela de rotas nem os rótulos do cabeçalho dela — deriva de símbolo é invisível ao gate. |
| `scripts/run-tests.mjs` | Runner | `node --test test/*.test.mjs`, com `DSH_AGY_DEBUG=0` por padrão. Aceita arquivos específicos. |
| `package.json` | Manifesto | `dsh.bundle.patch` = `cordis.patch.yml`; `dsh.client` injeta connection/locale/ui-renderer/ui-settings/ui-sidebar; `files` (24 entradas) publica `lib`, `src`, `ops`, 13 arquivos de `autostart`, `cordis.patch.yml`, `icon.svg`, `README.md`, `LICENSE`, 3 docs e `locale`. |
| `cordis.patch.yml` | Mount | Um único `insert` do plugin no perfil. |
| `locale/en.json` | Locale do pacote | Metadados de locale (en) do bundle; as strings reais da UI vivem em `LOCALES` em `src/client/supervisor-client.js` (copiadas ao bundle gerado). |
| `locale/pt-BR.json` | Locale do pacote | Metadados de locale (pt-BR) do bundle; idem acima. |

Derivados e estáticos (fora das tabelas de produção, só aqui): `lib/client.js`
é **gerado** por `scripts/build.mjs` — nunca editar, nunca ler para orientação,
e é a única fonte fora do inventário por ser gerada. `icon.svg` e
`locale/*.json` são metadados **em escopo** e têm linha própria acima; as
strings reais vivem em `LOCALES` na fonte do cliente. Cobertura: toda fonte
em escopo tem **ao menos uma** linha nas tabelas acima; tabela não chaveada
exige exatamente uma por arquivo, tabela chaveada (símbolo → arquivo) pode
repetir o mesmo arquivo por símbolo, sem duplicata acidental na não chaveada.

## 9. Testes (`test/*.test.mjs` — 17 arquivos; contagem de casos é volátil: 239 casos em 12/12/2026 no `d63c48d` — 238 pass + 1 skip; revalidar a cada `npm test`)

Todos usam `DSH_HOME` temporário e fakes de CIM/Agendador/rede; nunca tocam a tarefa real, a porta 3080, o PATH ou o supervisor vivo.

| Teste | Cobre |
|---|---|
| `test/store-migration.test.mjs` | Default/atômico, BOM e corrupção, import único da preferência legada, path canônico. |
| `test/ownership-restart.test.mjs` | Todos os ramos de `classifyOwnership` + conflito de toolkit. |
| `test/cutover-rollback.test.mjs` | Superfície de ações, guardas de ancestralidade, exits distintos, auditor read-only. |
| `test/profile-checkpoint.test.mjs` | Snapshot no reload, retry só em exit 75, junção/symlink, PID pai. |
| `test/profile-recovery.test.mjs` | Checkpoint verificado, restauração só de zero-filled, lock vivo/morto, junction, prontidão HTTP real, reparo antes do spawn. |
| `test/supervisor-control.test.mjs` | SID da conta curta, pareamento stage+state, `-Start` não recadastra, prova fora-da-árvore, painel (incl. `ready-collision`/`unknown`), saúde separando colisão LAN de outage (SUP-01), wait-loop sem checkpoint em colisão, parada que preserva estado e comandos que propagam parada não confirmada (SUP-04). |
| `test/restart-cooldown.test.mjs` | Ancestralidade, confirmação de spawn, concorrência, reserva, falha de escrita, recusa imediata e expiração. |
| `test/restart-policy.test.mjs` | Markers, estabilidade, URLs decodificadas, cache-bust. Cobre 14 dos 16 símbolos; `RESTART_ORPHAN_AGE_MS` e `RESTART_SETTLE_MS` ficam sem cobertura. |
| `test/autostart-startup.test.mjs` | Sync/allowlist/tamper — **reparo direto do staged adulterado com SHA-256 conferido** —, `-Status` sem escrita, instalador do checkout proibido, recuperação de supervisor, cooldown pós-recovery, S2 (LAN implícita, Remove escopado, shim sem paths), contrato HTTP do painel: só HTTP 200 com corpo exatamente `ok`, sem redirect (SUP-07). |
| `test/client-lifecycle.test.mjs` | Exports, seção Settings, fork do rodapé monta/desmonta, sem DOM alheio. |
| `test/bundle-parity-contract.test.mjs` | 13 arquivos na ordem canônica, paridade com baseline, APIs schemastery v3, digest estável, packlist. |
| `test/supervisor-rpc.test.mjs` | Oito endpoints, validações, merge de ownership, modo conflito, envelope de erro. |
| `test/versions.test.mjs` | SemVer, extração de `.tgz` em releases unificadas/avulsas, cache, preflight, `removeBundle` + `installBundle` com rollback e `pendingRestart`. |
| `test/restart-browser.test.mjs` | Chromium real (opcional: `SPIG_RESTART_BROWSER` + `SPIG_RESTART_BROWSER_TMP`). |
| `test/restart-runner.test.mjs` | RPC perdido não navega em cego; proxy desconhecido recusa; host direto via `querySupervisor` (SUP-08): `managed===false` libera recarga, `true`/`undefined` recusam sem novo RPC. |
| `test/restart-return.test.mjs` | Protocolo HTTP identifica proxy e instala watchdog antes dos scripts do app; sondagens refazem login com cache quente e compartilham login em voo, descartando-o no fechamento (SUP-02). |
| `test/check-map-inventory.test.mjs` | Deriva do inventário em fixture temporária: fonte órfã, fantasma, basename ambíguo, prosa, duplicata, erro de git, sanitização de `GIT_CONFIG_COUNT`, linha curta — não toca o índice real. |
| `test/code-map.test.mjs` | Contrato do gate de rotas: tabela/IDs/links/destinos, marcadores e espelho do bloco, `--sync` (BOM/CRLF/preservação), CLI, R1 teto do `AGENTS.md`, R2 `.ignore`, R3 texto grande/guias aninhados/busca efetiva, R4 padrão obsoleto. |
| `test/installer.test.mjs` | Bootstrap Windows com runner simulado, perfil Web temporário, integridade, controles de segurança e staging real. |
| `test/installer-toolkit.test.mjs` | Escolha do Toolkit com GitHub simulado: ordem SemVer, compatibilidade com o DSH, SHA-256, cópia embutida e proibição de downgrade. |
| `test/dsh030-wrapper-compat.test.mjs` | Inicialização 0.3 sem overlay, picker adaptativo, renovação do login do proxy e contrato de impressão da URL. |

### 9.1. Instalador Windows separado do plugin

<!-- inventario: coluna=1 -->

| Arquivo | Responsabilidade |
|---|---|
| `installer/README.md` | Desenho, contrato de distribuição, build e release. |
| `installer/VERSION` | SemVer independente do pacote do plugin. |
| `installer/version.mjs` | Compara alterações do instalador ao último tag `setup-v*`, exige nova versão no CI. |
| `installer/build.ps1` | Testes C#, npm pack, compilação com dois pacotes e checksum. |
| `installer/vendor/spig-dsh-toolkit-2.6.0-rc.11.tgz` | Cópia de reserva do toolkit, fixada por SHA-256 e incorporada ao Setup para quando o GitHub não responder; não é parte do plugin Supervisor. |
| `installer/Program.cs` | Entrada Windows e modos do assistente, bandeja e remoção. |
| `installer/Integration.cs` | Registro por usuário, controle staged e chamada do desinstalador oficial. |
| `installer/Tray.cs` | Ícone residente e ações conforme o estado do Web. |
| `installer/Uninstall.cs` | Confirmação de saída, parada do Web e encerramento do Desktop. |
| `installer/tests/IntegrationTest.cs` | Contrato do registro e interpretação do status. |
| `installer/tests/TrayTest.cs` | Estados e comandos da bandeja sem ícone real. |
| `installer/tests/UninstallTest.cs` | Remoção simulada, cancelamento e falhas de parada. |
| `installer/Wizard.cs` | Assistente WinForms com Toolkit opcional e informação do acesso LAN + Tailscale sem senha. |
| `installer/Bootstrap.cs` | Node, recursos incorporados, execução e abertura da URL. |
| `installer/main.mjs` | Entrada do Node e isolamento dos processos externos. |
| `installer/setup.mjs` | Instalação e reparo: reconhece pacotes gerenciados do perfil Web, preserva preferências e valida o resultado. |
| `installer/toolkit.mjs` | Busca no GitHub a release mais nova do Toolkit compatível com o DSH do Setup, confere o SHA-256 e recorre à cópia embutida. |
| `installer/windows.mjs` | Downloads fixados, CLI Desktop, staging, identificação da tarefa e do dono da porta na reinstalação, saúde e atalho. |
| `installer/tests/PackageTest.ps1` | Versão, hash, recursos e ponto de entrada do EXE. |
| `installer/tests/BootstrapTest.cs` | Seleção do Node, hash e opções. |
| `installer/tests/WizardTest.cs` | Exercício da UI com backend de teste. |
| `.github/workflows/setup.yml` | Validação Windows e publicação automática dos assets ao receber tag `setup-v*`, ou por `workflow_dispatch`. |

## 10. Docs e raiz do repositório

<!-- inventario: coluna=1 -->

| Arquivo | Assunto |
|---|---|
| `docs/ARCHITECTURE.md` | Layout, runtime staged, semântica de restart, autoridade, cliente. |
| `docs/CUTOVER.md` | Interface e rollback do handoff. |
| `docs/dsh-030-windows.md` | Desenho da instalação 0.3 e limites da troca de um perfil manual. |
| `docs/INCIDENTE-DSH-3080-2026-12-12.md` | Evidências das colisões de porta, reinícios e precauções para os testes do SIG-DSHA. |
| `docs/PROFILE-RECOVERY.md` | Escopo, garantias e limitações do recovery do YAML web. |
| `docs/RESTART-DIAGNOSTICS.md` | Critério de aceitação (1 clique, mesma aba, sem F5) e captura de falha. |
| `docs/MAPA-SUPERVISOR.md` | Este arquivo: detalhe por seção e inventário coberto pelo gate. |
| `MAPA-SUPERVISOR.md` | Mapa raiz: roteador `Rotas por tarefa` (entrada de leitura). |
| `AGENTS.md` | Regras operacionais; espelha o bloco `code-map` do mapa raiz. Declarado por cortesia: **fora do escopo de órfãs** do gate de inventário (o gate não acusa a ausência desta linha). |
| `.ignore` | Orçamento de busca textual (R2–R4 do gate de rotas): cobre o bundle gerado; guia aninhado e texto grande precisam de cobertura aqui. Declarado por cortesia: **fora do escopo de órfãs** do gate de inventário (o gate de rotas cobra o arquivo, não esta linha). |
| `README.md` | Apresentação, instalação e comandos do plugin. |
| `LICENSE` | Licença MIT. |
| `RECOVERY.md` | Procedimento emergencial quando o DSH não abre. |
| `UPDATE.md` | Procedimento publicar versões `setup-vX.Y.Z` com tag, build e release automáticos. |
| `.github/workflows/code-map.yml` | CI leve push/PR (4 passos): paridade do bundle (`build --check`), gate de rotas, gate de inventário e fixtures dos dois gates. Não roda `npm run check` integral nem a suíte completa. |
| `icon.svg` | Ícone do plugin. |
| `docs/INCIDENTE-2026-11-29.md` | Linha do tempo do YAML zerado (52.110 bytes). |
| `docs/HANDOFF-supervisor-2026-11-30.md` | Contexto da sessão que endureceu tudo; lista causas raiz. |

Planos pré-split (`docs/history/AUTOSTART_MIGRATION_FINAL_PLAN.md`,
`AUTOSTART_MIGRATION_PLAN.md` e `AUTOSTART_MIGRATION_REVIEW.md`) são histórico e
ficam fora do inventário: nunca são lidos para orientação.

## 11. Divergências e armadilhas detectadas

Pontos que divergiram ou ainda divergem — úteis antes de mexer. **Revalidados
em 12/12/2026** contra `d63c48d` (SUP-01..08); a varredura original foi em
06/12/2026 contra `c712018`. Itens marcados “corrigido/conferido” já batem
com o código.

### Contratos documentados em `docs/ARCHITECTURE.md` (conferidos — sem divergência)

1. **Conferido:** o botão do rodapé usa `order: 10000` (código e `docs/ARCHITECTURE.md` concordam).
2. **Conferido:** o retorno usa `protocol`/`generation` em `/__dsh_restart_status` e watchdog no documento. `/__dsh_health` verifica o login local, não a interatividade da aba.

### Código morto / redundante

3. `src/client/restart-policy.js` tem **16 exports; 2 usados em produção** (`RESTART_MARKER_TTL_MS` no cliente, `RESTART_MIN_INTERVAL_MS` no host). **12 têm cobertura de teste mas nenhum chamador de produção**; **`RESTART_ORPHAN_AGE_MS` e `RESTART_SETTLE_MS` não têm referência nem em teste** — mortos de verdade. O bundle embarca o módulo inteiro. Candidato a poda (avaliar antes: alguns guardam intenção de política futura).
4. `restart-policy.js` usa a chave `spig-dsh-supervisor.restart`; o cliente real usa `spig-dsh-supervisor.restart.v1`. Chaves distintas de propósito — não unificar sem migração.

### Publicação e gate

5. `docs/MAPA-SUPERVISOR.md` (este arquivo) **não** está em `package.json > files` (24 entradas) — não é publicado no pacote. Só beneficia quem tem o checkout.
6. Há CI **parcial** (`.github/workflows/code-map.yml`, push/PR: paridade do bundle, os dois gates de mapa e as fixtures deles) — ele **não** roda `npm run check` integral nem a suíte completa. Não há `.githooks`/`core.hooksPath` ativo: o gate completo `build && check && test` segue **manual/local**. Um commit que pule o gate completo não é pego pelo CI leve.
7. `.gitignore` cobre `autostart/dsh-autostart/{backup,config.json,logs,run}` — os artefatos de estado **não** são versionados (confirmado em 06/12/2026: só o código era rastreado, o estado ficava untracked). Revalidar com `git status` se o `.gitignore` mudar.

### Vazamento de dados locais

8. Dados de ambiente versionados: `docs/INCIDENTE-2026-11-29.md` (caminhos desta máquina, conta e nome da tailnet — registro histórico) e `docs/HANDOFF-supervisor-2026-11-30.md` (caminhos `D:\Projetos\...`). Os exemplos absolutos de `docs/CUTOVER.md` e os links absolutos de `docs/INCIDENTE-DSH-3080-2026-12-12.md` foram anonimizados/relativizados nesta revisão do mapa; os dois docs históricos acima permanecem como registro da época.

### Defeitos de fluxo confirmados na varredura independente (código é a verdade)

9. **Corrigido (SUP-03):** o RPC também recusa ancestralidade inconclusiva. `inManagedTree: false` sozinho não autoriza um reinício externo.
10. **Corrigido (SUP-08):** o fallback `unmanaged` do cliente consulta `querySupervisor`, não o registro cru de `status.supervisor`. Regressão em `test/restart-runner.test.mjs`.

    **Série SUP-01..08 — rastreabilidade completa:** SUP-01 colisão LAN ≠ outage (`ready-collision`, loopback IPv4 antes/depois, checkpoint só em `ready`; §5/§6, `test/supervisor-control.test.mjs`); SUP-02 sondagens com login novo/em andamento (`credentials(true)`, nunca o cache concluído; não bloqueiam nem invalidam o cache válido; §5, `test/restart-return.test.mjs`, `test/dsh030-wrapper-compat.test.mjs`); SUP-03 acima; SUP-04 parada só confirmada, estado preservado e exit 5 em `-Stop`/`-Restart` (§6, `test/supervisor-control.test.mjs`); SUP-05 spawn confirmado com PID válido ou erro + reversão da reserva (`awaitSpawn` em `src/startup.js`, `test/restart-cooldown.test.mjs`); SUP-06 reserva atômica sob lock `owner-<uuid>`, espera limitada, carimbo corrompido recusa (§2/§6, `test/restart-cooldown.test.mjs` incl. disputa entre processos Node); SUP-07 painel exige HTTP 200 + corpo exato `ok` sem redirect (`checkHealth` em `src/startup.js`, `test/autostart-startup.test.mjs`); SUP-08 acima.
11. **Ramo direto `dsh web` do launcher é inalcançável.** `$ChildCmd` é sempre preenchido com o node (linhas 74–81), então `if ($ChildCmd)` (L734) sempre retorna pelo ramo customizado; o spawn direto com `Resolve-DshBin`, o fingerprint de update (`Get-DshInstallFingerprint`) e a detecção `updated` nunca executam no fluxo atual. Válido só como hook de teste.
12. **Símbolos do cliente sem produtor:** ramos `alreadyUp` (duas chamadas `onDone` nunca passam o campo), getter `inFlight` (sem leitor), chave `restartAlreadyUp` (lida via `t()` **só** dentro desses ramos inalcançáveis), chaves `ownershipLabel`, `enable`, `disable`, `enabling`, `restartOfflineError` (definidas, nunca lidas via `t()`).

### Imprecisões de descrição corrigidas nesta varredura

13. `S/tailnet-hosts.json` fica na **raiz de `S/`**, não em `S/run/` (o mapa dizia `run/`).
14. O auditor **não verifica SID** da tarefa (só `LogonType Interactive`); a prova de SID está no dispatcher, não no auditor.
15. Os PIDs do host (`collectOwnership`) são **lidos, não verificados** contra creation-time; a verificação ±1 s vive no launcher/instalador.
16. O "lock de migração" dispara com **qualquer subdiretório** em `migration/`, inclusive transação já finalizada (`Finalize` mantém o diretório).

## 12. Invariantes de operação

- Só a cópia **staged** supervisiona/instala; o checkout nunca registra ou remove a tarefa de produção.
- Instalar/parar de dentro da árvore viva do DSH é proibido (`taskkill /T` colhe o chamador).
- Restart pelo RPC: `inside` + supervisor vivo → saída programada; `outside` + supervisor vivo → `-Restart` destacado; `unknown` ou gerenciado sem supervisor vivo → erro (a recuperação pode tentar rearmar a tarefa antes).
- Recuperação de perfil só para patch **inteiramente NUL**, só com checkpoint verificado, nunca escolhendo backup antigo sozinho.
- PS1/CMD staged: ASCII puro, sem BOM. Sem caminho de usuário hardcoded em `src/`/`lib/index.js`/`scripts/`.
- Nunca logar tokens, cookies, XML de tarefa ou linhas de comando completas com segredo; saúde só afirma `200` + corpo `ok`.
- Alterou um arquivo staged → atualizar allowlist em `src/startup.js`, `package.json`, as **duas** listas do `split-cutover.ps1` e os testes de paridade.
- Alterou `src/client/*` → `npm run build` obrigatório (`lib/client.js`).
- Alterou PowerShell → só vale depois de re-sync **e** restart do supervisor (ou novo logon); a própria UI sinaliza com `supervisorOutdated`.
- Fronteira de camadas (proibido misturar): host (`src/*.js`, `lib/index.js`) nunca toca DOM/`window`/`document` — plataforma só via `node:` e PowerShell destacado; cliente (`src/client/*`) nunca importa `node:`, `child_process` nem acessa disco; staged (`autostart/`) nunca é editado pelo Host em runtime, só republicado por SHA-256.
- Arquivo novo/removido em produção exige **ao menos uma** linha nova/removida nas tabelas de inventário (§2, §4, §5, §7, §8, §10) — exatamente uma em tabela não chaveada, podendo repetir por símbolo em tabela chaveada — + os 4 lugares da allowlist quando for staged; só o gerado (`lib/client.js`) fica fora; estático em escopo (`icon.svg`, `locale/*.json`) entra em tabela.
