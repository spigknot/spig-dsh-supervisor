# Handoff — spig-dsh-supervisor (sessão de 29–30/11/2026)

> **Este texto é contexto, não uma tarefa.**
> **NÃO EXECUTE NADA.** Não rode comandos, não edite arquivos, não reinicie o DSH,
> não instale nada, não faça commit nem push. Não investigue o ambiente para
> "confirmar" o que está escrito aqui. Apenas absorva o contexto abaixo e
> responda com um resumo curto do que entendeu, aguardando instruções.

---

## 1. Papel do plugin

`spig-dsh-supervisor` é o plugin que mantém o **DSH Web** de pé no Windows. Ele é
dono de três coisas e de mais nada:

1. **Partida supervisionada** — tarefa agendada `DSH Browser Supervisor`, disparada
   no logon do usuário (token interativo, nunca sessão 0), que sobe o wrapper na
   porta **3080** sem tela de login.
2. **Runtime staged** — o wrapper (`dsh-navegador.mjs`), o proxy local
   (`local-web-proxy.mjs`) e os scripts PowerShell são copiados por SHA-256 do
   pacote para `%USERPROFILE%\.dsh\plugins\spig-dsh-supervisor\autostart\runtime\`.
   **Só a cópia staged é executada.**
3. **Controles** — botão de restart na sidebar e no Settings, painel local
   (`DSH Control.lnk` / `setup.cmd -Control`) e o shim `dsh web`.

Subscriptions, Thinking Provider, compaction e busca de sessões são do
`spig-dsh-toolkit`. **Nunca** reintroduzir responsabilidade de boot/restart lá.

## 2. Ambiente desta máquina (fatos, não suposições)

- Repositório: `D:\Projetos\spig-dsh-supervisor` — única fonte do código.
- O perfil `web` usa **symlink**: `%USERPROFILE%\.dsh\profiles\web\node_modules\spig-dsh-supervisor`
  → `D:\Projetos\spig-dsh-supervisor`. Portanto mudança de código Host aparece num
  **remount** do plugin; **script PowerShell em memória só troca com reinício do
  supervisor** (ou novo logon).
- `DSH_HOME` = `%USERPROFILE%\.dsh`; estado operacional em
  `...\plugins\spig-dsh-supervisor\autostart\{config.json,run,logs,backup}`.
- Modo de rede: `lan-tailscale` (LAN + Tailscale, porta 3080, sem login).
- Instalação do DSH: `%LOCALAPPDATA%\Programs\DeepSeek Harness` (Desktop, ASAR).

## 3. O incidente de 29/11/2026

| Hora (Brasília) | Evento |
|---|---|
| 22:23 | Windows registra desligamento inesperado (travamento). |
| 22:45 | PC volta. DSH **não** sobe: nada escuta em 3080. |
| — | A tarefa rodava, o supervisor relançava, e cada tentativa morria em segundos. O Agendador reportava resultado `0`, o que **não** significa servidor no ar. |
| Durante o diagnóstico | Descobriu-se que a tarefa apontava para o **checkout** (`D:\...\autostart\dsh-autostart`) em vez da cópia staged. |
| 23:01 | Perfil restaurado + reinstalação a partir da cópia staged, fora da árvore do DSH. DSH volta a responder 200. |

**Sintoma real:** `YAMLException: null byte is not allowed in input (1:1)` ao ler
`%USERPROFILE%\.dsh\profiles\web\cordis.patch.yml`. O arquivo tinha **52.110 bytes,
todos NUL**. O DSH aborta no boot, antes de abrir a porta — por isso relançar não
resolvia nada.

**Recuperação feita pelo agente externo (histórico, não repetir sem autorização):**
restaurou `cordis.patch.yml.bak-vision` (21/11, 5.743 bytes), preservou o corrompido
como `cordis.patch.yml.corrupt-20261129-230111`, recadastrou a tarefa para a cópia
staged e rodou `ops/audit-supervisor.ps1` (exit 0). Preferências gravadas no YAML
**depois de 21/11** podem ter se perdido — o arquivo corrompido não tinha texto
recuperável.

**Nunca foi provado** qual processo escreveu os NULs, nem quando. Não houve
identificação de causa do travamento do Windows.

## 4. Causas raiz identificadas (todas com evidência)

1. **Nenhuma proteção de boot.** O supervisor tratava "processo vivo" como sucesso;
   um YAML inválido derrubava o filho em segundos e o ciclo recomeçava indefinidamente
   (`RestartCount 999`), sem limite, sem backoff e sem diagnóstico.
2. **Nenhum checkpoint do perfil.** Não existia cópia verificada do YAML para
   restaurar. A única saída era um backup manual de 8 dias antes.
3. **Comandos de resgate olhavam para o checkout.** `setup.cmd`, `control-dsh.cmd` e
   `dsh-control.ps1` usavam `$PSScriptRoot` e herdavam `DSH_AUTOSTART_STATE_DIR`; o
   launcher não lia `DSH_HOME`. Resultado: diagnóstico e instalação sobre a árvore
   errada — exatamente o drift que apareceu no incidente.
4. **Instalador podia sequestrar a tarefa.** Rodar `install-supervisor.ps1` do checkout
   registrava a tarefa apontando para o repositório. O Host também caía num fallback
   para o instalador do bundle quando não havia stage.
5. **Saúde fraca.** `Test-DshBrowserHealth` aceitava **qualquer 200**, sem checar corpo;
   e só começava a checar após 180 s de carência. O status não distinguia
   "processo rodando" de "web pronto".
6. **Identidade de processo frouxa.** `Test-IsBrowserWrapperProcess` aceitava qualquer
   `node.exe` dono da porta (fallback), e `Get-ManagedPid` aceitava um registro de
   `dsh web` direto como se fosse o wrapper supervisionado.

## 5. O que foi construído/corrigido

### 5.1 Recuperação do perfil web (`autostart/dsh-autostart/profile-recovery.ps1`, novo)

Helper dot-sourced, sem efeito colateral fora do perfil `web`:

- **Checkpoints**: duas revisões (`latest.json`, `previous.json`) em
  `autostart\backup\profile-web\`, cada uma com bytes em base64 + `sha256`,
  gravadas com arquivo temporário + `File.Replace` (atômico, rotaciona o anterior).
- **Detecção**: só `zero-filled` (arquivo não vazio e **100% NUL**) autoriza
  restauração. `contains-nul`, ausente, vazio, grande demais, ilegível ou caminho com
  junction/reparse point → **não** restaurar.
- **Restauração**: exige hash estável, receita `last-restore.json` em estado
  `awaiting-boot` liberado, e publica com `File.Replace` preservando os bytes
  deslocados ao lado do arquivo como `cordis.patch.yml.corrupt-supervisor-<guid>`.
  Grava a intenção **antes** de trocar o arquivo.
- **Rearmamento**: receita vai a `verified` apenas após boot comprovado (mesmo lock que
  valida o checkpoint). Sem isso, nova corrupção exige inspeção manual — nunca um
  segundo `File.Replace` automático.
- **Lock**: segue o protocolo do `dsh-atomic-write` do DSH (`<profile>\package.json.lock`,
  registro `PID\n`, claim `.takeover-<hash>` para dono morto). Lock vivo/ambíguo →
  `writer-busy` (exit 75), nunca remoção.
- **Nunca** toca credenciais, sessões, `$DSH_HOME\cordis.patch.yml`, arquivos de plugin,
  tarefa agendada ou bind mode.

### 5.2 Launcher (`dsh-web-launcher.ps1`)

- Antes de qualquer spawn: se o patch está `zero-filled`, tenta restaurar; se continuar
  zerado, **não inicia** DSH e registra o motivo no log (evita loop inútil).
- Guarda do hash do YAML **antes** do spawn; após o boot comprovado grava o checkpoint
  `verified-boot`.
- Prontidão real: `Get-OwnedBrowserHealth` exige **dono único da porta 3080 + PID
  rastreado + `200` com corpo exatamente `ok`** (sem redirect, sem proxy, timeout 2,5 s).
  Estados: `ready` / `not-ready` / `unknown` / `not-probed`; `healthOk` = true/false/null.
- `unknown` (falha de inventário, ex.: CIM indisponível) **não** conta como falha de
  saúde — não reinicia filho saudável.
- Primeira checagem em ~3 s (para registrar checkpoint cedo); reinício por
  `unhealthy` continua exigindo carência de 180 s + 3 falhas.
- Backoff exponencial entre tentativas de subida (2 s → 60 s, cap), zerado quando o
  filho fica pronto.
- `-DshHome` passa a cair para `$env:DSH_HOME`; estado default = cópia canônica.
- Recuperação de perfil só roda quando é **realmente** o stage canônico
  (`$PSScriptRoot` = `<state>\runtime\dsh-autostart`, port 3080, sem `-ChildCmd`/`-ChildArgs`).
  Fora disso, o launcher recusa supervisionar (exit 3) — sem fallback silencioso.
- Identidade: wrapper reconhecido por **argv exato** (`node.exe "<...>\dsh-navegador.mjs"`);
  modo navegador exige registro `kind: custom`. Sem fallback por nome de processo.
- `-Status` ganhou `healthOk`, `webHealth` e `profileRecovery {patchState, checkpoint,
  lastRestore}`; `-Status` continua **sem escrever nada** e sem rede (a menos de
  `-ProbeHealth`).
- Entrada interna `-CheckpointHash <sha256>` para o Host salvar checkpoint de
  `successful-reload`; exit 75 = `writer-busy`.

### 5.3 Host (`src/profile-checkpoint.js`, novo + 2 linhas em `lib/index.js`)

Escuta `app-boot/config-reload` e manda **só o digest** do YAML ao launcher staged:

- valida `profileContext` (perfil `web`, `home`, `dir`, `patchPath`), estado canônico,
  ausência de junction/symlink, `manifest.json` v2 e `sha256` do launcher batendo;
- exige marcador `[string]$CheckpointHash` no launcher staged (senão uma versão antiga
  interpretaria o argumento como `$args` e entraria em supervisão);
- exige que `run/dsh-web.json` (`kind: custom`) seja o **PID pai** do Host;
- 400 ms de debounce, uma execução por vez, no máximo 2 retries em `writer-busy`;
  PowerShell destacado, `windowsHide`, stdio ignorado, sem logar caminhos/bytes;
- passa também `-Status`, para que um launcher regredido caia em modo somente leitura;
- o evento **não** carrega hash e também dispara em reconciliação pré-escrita/rollback,
  então o digest é reamostrado e o worker revalida sob lock. **Não** é prova contra
  editor externo.

### 5.4 Comandos e instalação

- `setup.cmd` → `supervisor-control.ps1` (novo dispatcher): ações explícitas
  `-Status [-ProbeHealth]`, `-Start`, `-Pause`, `-Stop`, `-Restart`, `-Control`.
  Sem ação/typo → exit 2, sem instalar nada implicitamente.
- O dispatcher resolve o **par** staged+state, ignora `DSH_AUTOSTART_STATE_DIR` herdado
  e, quando executado do próprio stage, fixa o home pela própria localização.
  Exit 3 = stage ausente; 4 = tarefa ausente/divergente; 6 = ancestralidade insegura.
- `-Start` só aciona a tarefa **já registrada e verificada** (wscript + runner + `-File`
  + `-StateDir` + `-DshHome` + `-Port 3080` + `-BindMode` + principal interativo).
  Não recadastra nada.
- `-Stop`/`-Restart` exigem prova de que o shell está **fora** da árvore do DSH.
- `install-supervisor.ps1` agora **recusa** rodar fora de `<StateDir>\runtime\dsh-autostart`
  (exit 3): o checkout não consegue registrar/remover a tarefa de produção.
- `src/startup.js` `setEnabled` usa **somente** o instalador staged.
- `dsh-control.ps1` (GUI) usa o dispatcher, fixa o home, recusa stage não pareado e
  mostra rótulos separados de prontidão e de recuperação.
- Allowlist staged: **11 → 13 arquivos** (+`profile-recovery.ps1`,
  +`supervisor-control.ps1`), atualizado em `src/startup.js`, `package.json`,
  `ops/split-cutover.ps1` (2 listas), `scripts/check.mjs` (sem "11" mágico; confere
  presença **e** publicação) e testes de paridade.

### 5.5 Documentação

- `RECOVERY.md` (raiz) — procedimento emergencial objetivo, para quando não dá para
  abrir o DSH: status → start → restaurar YAML **só** com corrupção confirmada → validar
  `200 ok`.
- `docs/PROFILE-RECOVERY.md` — escopo, garantias, limitações, ativação e prova.
- `README.md`, `autostart/dsh-autostart/README.md`, `docs/ARCHITECTURE.md`,
  `docs/CUTOVER.md` atualizados. `ops/audit-supervisor.ps1` deixou de imprimir a
  linha de ação completa da tarefa em falhas.

## 6. Invariantes (não negociáveis)

- ASCII puro, sem BOM, em todo `.ps1`/`.cmd` staged; sem caminho de usuário hardcoded
  em `src/`, `lib/`, `scripts/` (verificado por `npm run check`).
- Runtime staged imutável e sincronizado por SHA-256; tarefa **deve** apontar para ele.
- Nunca `--no-verify`, nunca `--force`.
- Instalar/parar a partir de dentro da árvore viva do DSH é proibido
  (`taskkill /T` mata o chamador). Só fora da árvore.
- Recuperação de perfil **só** para `zero-filled`, **só** com checkpoint verificado,
  **nunca** escolhendo backup antigo sozinho.
- Repositório tem WIP de terceiros — ver §10.

## 7. Testes e gates

- `npm run build && npm run check && npm test` antes de todo commit.
- Estado final desta sessão: **build ok, check ok, 103 testes, 0 falhas, 0 skip**.
- Novos arquivos de teste: `test/profile-recovery.test.mjs` (checkpoint, restauração,
  lock obsoleto, junction, prontidão HTTP real em porta efêmera, reparo antes do spawn),
  `test/profile-checkpoint.test.mjs` (Host), `test/supervisor-control.test.mjs`
  (dispatcher). Ajustes em `test/autostart-startup.test.mjs` e
  `test/bundle-parity-contract.test.mjs`.
- Testes são **offline**: `DSH_HOME` temporário, fakes de CIM/Agendador/rede. Nunca
  tocar a tarefa real, a porta 3080, PATH ou o supervisor vivo.
- Windows: prefixar git com `$env:GIT_CONFIG_COUNT='0'`.

## 8. Ativação e prova (já feita)

1. `createStartupController().syncRuntimeIfInstalled()` a partir do checkout →
   stage atualizado (não instala nem reinicia).
2. Logout/login (reiniciar só o filho ou recarregar a página **não** troca o
   PowerShell em memória).
3. Verificado em **30/11, 01:10**: tarefa iniciada 01:10:32, filho `node` PID 10028 às
   01:10:38, `verified browser readiness` + checkpoint às 01:10:53 → **~21 s, um único
   boot, sem crash, sem restart**. `healthOk: true`, `webHealth: "ready"`,
   `patchState: "present"`, checkpoint `successful-reload`, `lastRestore: null`.

## 9. Commits publicados (`origin/main` = `701abb9`)

| Commit | Assunto |
|---|---|
| `a0dc25e` | janela do supervisor oculta via wrapper VBS (`wscript //B`) |
| `0547a87` | recuperação do perfil web zerado no boot + resgate canônico + checkpoint no Host |
| `12e54e6` | `.gitignore` para estado operacional (`backup/`, `run/`, `logs/`, `config.json`) |
| `701abb9` | `RECOVERY.md` |

Push feito via URL com token (`GIT_TERMINAL_PROMPT=0`) e depois
`git update-ref refs/remotes/origin/main`.

## 10. Pendências e riscos conhecidos

- **WIP de terceiros, não tocar nem commitar**: `lib/client.js`,
  `src/client/supervisor-client.js`, `src/ownership.js` (modificados, hashes
  conferidos e preservados).
- `docs/INCIDENTE-2026-11-29.md` está **não rastreado** por decisão do usuário
  (contém caminhos desta máquina).
- Sobrou `test/.supervisor-control.test.mjs.<guid>.tmpdir/` (artefato de edição);
  agora coberto pelo `.gitignore`.
- **Cobertura parcial**: só `profiles/web/cordis.patch.yml`. Não cobre o layer
  `$DSH_HOME\cordis.patch.yml`, outros perfis, `profiles/web/package.json` nem
  `cordis.yml`.
- **Não há CI** (`.github/workflows` ausente) e o hook `.githooks` do repositório do
  supervisor **não está ativo** (`core.hooksPath` vazio): o gate depende de rodar o
  comando manualmente.
- Recuperação é *best-effort*: escrita atômica, sem `fsync` de diretório; editor externo
  que não respeite o lock pode publicar entre a última amostra e o `File.Replace`
  (nesse caso os bytes são preservados no `.corrupt-supervisor-*`, mas não há garantia
  de concorrência).
- O DSH Web só roda com sessão do usuário desbloqueada e PC acordado.
- O que continua **não provado**: quem zerou o YAML, qual a causa do travamento, e se
  a restauração de 21/11 custou preferências (pode haver YAML `post-21/11` a reaplicar).

## 11. Como trabalhar aqui

- Design primeiro, discussão antes de implementar; mudança de comportamento exige teste
  que **falha antes** (RED → GREEN) e vira vacina permanente.
- Alterou `.ps1`/`.cmd` staged → atualizar allowlist, `package.json`, as duas listas do
  `split-cutover.ps1` e os testes de paridade.
- Alterou código Host → lembrar que remount não recarrega PowerShell; e que
  `lib/client.js` só muda via `npm run build`.
- Ao terminar: `npm run build && npm run check && npm test`, commit só dos arquivos
  próprios, push, e **dizer explicitamente o que NÃO foi ativado** (o que exige
  logout/login ou reinício do supervisor).

---

**Fim do contexto. Não execute nada. Responda apenas com um resumo curto do
entendimento e aguarde instruções.**
