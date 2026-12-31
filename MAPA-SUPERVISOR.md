# MAPA-SUPERVISOR — spig-dsh-supervisor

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

## Rotas por tarefa

| id | pedido/sinônimos | primeiro arquivo | prova/teste ou guia |
|---|---|---|---|
| setup-windows | instalação limpa, reinstalação, desinstalação, bandeja, tarefa já existe, Spig DSH Setup, instalador EXE, Toolkit mais recente, versão e publicação automática | [setup.mjs](installer/setup.mjs) `run`, [windows.mjs](installer/windows.mjs) `windows`, [toolkit.mjs](installer/toolkit.mjs) `latestToolkit` | [installer.test.mjs](test/installer.test.mjs), [installer-toolkit.test.mjs](test/installer-toolkit.test.mjs), [manual](installer/README.md), [release](UPDATE.md) |
| restart-botao | reiniciar pela sidebar, botão vermelho, Restart now, modal de confirmação | [supervisor-client.js](src/client/supervisor-client.js) `createRestartRunner`, `RestartFooterButton` | [restart-runner.test.mjs](test/restart-runner.test.mjs), [RESTART-DIAGNOSTICS.md](docs/RESTART-DIAGNOSTICS.md) |
| restart-host | RPC de reinício, suicídio do processo, -Restart destacado, cooldown, recuperar supervisor | [startup.js](src/startup.js) `requestRestart`, `provenAncestry`, `reserveRestartWindow`, `tryRecoverSupervisor` | [restart-cooldown.test.mjs](test/restart-cooldown.test.mjs), [supervisor-rpc.test.mjs](test/supervisor-rpc.test.mjs) |
| rpc-contrato | endpoints /api/spig-supervisor, envelope client-request, códigos supervisor/ | [rpc.js](src/rpc.js) `dispatchSupervisorRpc`, `registerSupervisorRpc` | [supervisor-rpc.test.mjs](test/supervisor-rpc.test.mjs), [docs/MAPA-SUPERVISOR.md](docs/MAPA-SUPERVISOR.md) |
| atualizacoes-versoes | verificar updates, GitHub releases, instalar versão, botão Install, aviso de reboot | [versions.js](src/versions.js) `createVersionChecker`, `createVersionInstaller` | [versions.test.mjs](test/versions.test.mjs), [client-lifecycle.test.mjs](test/client-lifecycle.test.mjs) |
| status-saude | status da instalação, supervisorOutdated, webHealth, healthDetail, querySupervisor | [startup.js](src/startup.js) `getStatus`, `querySupervisor`, [supervisor-control.ps1](autostart/dsh-autostart/supervisor-control.ps1) (dono de `webHealth`/`healthDetail`) | [autostart-startup.test.mjs](test/autostart-startup.test.mjs), [RESTART-DIAGNOSTICS.md](docs/RESTART-DIAGNOSTICS.md) |
| autostart-instalar | ligar/desligar no logon, tarefa DSH Browser Supervisor, bindMode | [install-supervisor.ps1](autostart/dsh-autostart/install-supervisor.ps1), [startup.js](src/startup.js) `setEnabled` | [autostart-startup.test.mjs](test/autostart-startup.test.mjs), [dsh-autostart/README.md](autostart/dsh-autostart/README.md) |
| runtime-staged | re-sync do runtime, manifest v2, allowlist SHA-256, cópia staged, arquivo adulterado | [startup.js](src/startup.js) `syncAutostartRuntime`, `AUTOSTART_RUNTIME_FILES` | [autostart-startup.test.mjs](test/autostart-startup.test.mjs) (reparo com SHA), [ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| launcher-supervisor | supervisor PowerShell vivo, mutex, spawn, health, backoff, pause | [dsh-web-launcher.ps1](autostart/dsh-autostart/dsh-web-launcher.ps1) | [supervisor-control.test.mjs](test/supervisor-control.test.mjs), [RESTART-DIAGNOSTICS.md](docs/RESTART-DIAGNOSTICS.md) |
| controle-manual | painel DSH Control, dispatcher -Start/-Stop/-Pause/-Restart, atalho | [supervisor-control.ps1](autostart/dsh-autostart/supervisor-control.ps1), [dsh-control.ps1](autostart/dsh-autostart/dsh-control.ps1) | [supervisor-control.test.mjs](test/supervisor-control.test.mjs), [RECOVERY.md](RECOVERY.md) |
| proxy-3080 | porta 3080, proxy local, cookie dsh-auth, x-dsh-local, watchdog de retorno | [local-web-proxy.mjs](autostart/local-web-proxy.mjs) `LocalWeb`, `restartWatchdog` | [restart-return.test.mjs](test/restart-return.test.mjs), [restart-browser.test.mjs](test/restart-browser.test.mjs) |
| wrapper-boot | dsh-navegador, porta efêmera, patch do picker, tailscale | [dsh-navegador.mjs](autostart/dsh-navegador.mjs), [dsh-picker-browse.patch.yml](autostart/dsh-picker-browse.patch.yml) | [ARCHITECTURE.md](docs/ARCHITECTURE.md), [RESTART-DIAGNOSTICS.md](docs/RESTART-DIAGNOSTICS.md) |
| ownership-conflito | dono da instalação, legado, conflito com toolkit, migration | [ownership.js](src/ownership.js) `classifyOwnership`, `detectToolkitConflict` | [ownership-restart.test.mjs](test/ownership-restart.test.mjs), [CUTOVER.md](docs/CUTOVER.md) |
| perfil-recovery | YAML zerado, checkpoint, restauração do patch, boot | [profile-recovery.ps1](autostart/dsh-autostart/profile-recovery.ps1), [profile-checkpoint.js](src/profile-checkpoint.js) | [profile-recovery.test.mjs](test/profile-recovery.test.mjs), [profile-checkpoint.test.mjs](test/profile-checkpoint.test.mjs), [PROFILE-RECOVERY.md](docs/PROFILE-RECOVERY.md) |
| preferencias | settings.json, restartButton, import da preferência do toolkit | [store.js](src/store.js) `SupervisorStore` | [store-migration.test.mjs](test/store-migration.test.mjs), [docs/MAPA-SUPERVISOR.md](docs/MAPA-SUPERVISOR.md) |
| settings-ui | página Settings do Supervisor, toggles, avisos, overlay de retorno | [supervisor-client.js](src/client/supervisor-client.js) `SupervisorPage`, `RestartReady` | [client-lifecycle.test.mjs](test/client-lifecycle.test.mjs), [restart-return.test.mjs](test/restart-return.test.mjs) |
| politica-restart | constantes de política, marker do restart, TTL | [restart-policy.js](src/client/restart-policy.js) | [restart-policy.test.mjs](test/restart-policy.test.mjs), [restart-cooldown.test.mjs](test/restart-cooldown.test.mjs) |
| bundle-build | regerar lib/client.js, paridade do bundle, build | [build.mjs](scripts/build.mjs) `buildClientBundle` | [bundle-parity-contract.test.mjs](test/bundle-parity-contract.test.mjs), [check.mjs](scripts/check.mjs) |
| gates | validação antes do commit, rodar todos os testes, npm run check | [check.mjs](scripts/check.mjs), [run-tests.mjs](scripts/run-tests.mjs) | [AGENTS.md](AGENTS.md), [package.json](package.json) |
| cutover-auditoria | handoff split, rollback, auditoria da máquina real | [split-cutover.ps1](ops/split-cutover.ps1), [audit-supervisor.ps1](ops/audit-supervisor.ps1) | [cutover-rollback.test.mjs](test/cutover-rollback.test.mjs), [CUTOVER.md](docs/CUTOVER.md) |
| mapa-manutencao | atualizar mapa, deriva de inventário, rota nova, bloco espelhado, teto do AGENTS.md, .ignore, R1 R2 R3 R4 | [code-map.mjs](scripts/code-map.mjs), [check-map-inventory.mjs](scripts/check-map-inventory.mjs) | [code-map.test.mjs](test/code-map.test.mjs), [check-map-inventory.test.mjs](test/check-map-inventory.test.mjs), [AGENTS.md](AGENTS.md) |

IDs são kebab-case ASCII e estáveis. A 3ª coluna é o primeiro arquivo a abrir
(símbolo quando ajuda) e a 4ª é a prova (teste) ou o guia; os destinos são
caminhos relativos à raiz deste repositório. O detalhe por seção de cada rota
está em [docs/MAPA-SUPERVISOR.md](docs/MAPA-SUPERVISOR.md), junto do inventário
arquivo→função consumido pelo gate de cobertura.

## Onde a verificação de mapa roda

| Onde | Disparo | Comando |
|---|---|---|
| Local, todo comando | `npm run check` | `node scripts/check.mjs`: sintaxe JS, ASCII de PS1/CMD, vias banidas, staged presentes/publicados, paridade de `lib/client.js` em memória, gates de mapa (rotas + R1–R4 + inventário) |
| Direto, sem o resto do gate | manual | `node scripts/code-map.mjs --check` (rotas + espelho + R1–R4) |
| Direto, inventário | manual | `node scripts/check-map-inventory.mjs` (órfã/fantasma/duplicata/célula inválida) |
| CI (`push`/`pull_request`) | [code-map.yml](.github/workflows/code-map.yml) | 4 passos: `build.mjs --check`, `code-map.mjs --check`, inventário, testes dos dois gates de mapa. O CI **não** roda `npm run check` integral nem a suíte completa — o gate completo segue manual/local |

Não há hook de git neste repositório e nenhum deve ser instalado — nem alterando o
`git config` do usuário. Fora do CI, o gate é por comando, na máquina de quem altera.

O CI usa só a stdlib do Node: sem `npm install`, sem artefato de build, sem deploy,
sem segredo.

## Manutenção

1. Rota nova/alterada → edite **só** a tabela acima (id kebab-case único e
   estável; sem pipes nas células; destinos relativos sem espaço, âncora,
   drive, URL, barra inicial, backslash ou `..`; destino tem de existir, ser
   arquivo e estar rastreado).
2. Arquivo de produção novo/removido/movido → ajuste o inventário em
   [docs/MAPA-SUPERVISOR.md](docs/MAPA-SUPERVISOR.md); o gate acusa fonte sem
   linha (órfã), linha sem arquivo (fantasma), duplicata em tabela não
   chaveada e célula que não é caminho relativo exato.
3. Bloco `code-map` → `node scripts/code-map.mjs --sync` e depois `--check`.
4. Antes do commit: `npm run build && npm run check && npm test`.
