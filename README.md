# spig-dsh-supervisor

Windows logon supervision, staged browser runtime, and restart controls for [DeepSeek Harness](https://github.com/spigknot) (DSH).

This plugin owns the machine-critical surface that must keep working even while
other plugins change every day:

- **Supervised startup** — a per-user Scheduled Task (`DSH Browser Supervisor`)
  boots the DSH browser bridge on port **3080 without login** after Windows
  logon, in the interactive session (never SYSTEM session 0).
- **Staged runtime** — the wrapper (`dsh-navegador.mjs`), the local proxy
  (`local-web-proxy.mjs`), and the supervisor scripts are shipped inside this
  package and synced by SHA-256 into
  `$DSH_HOME/plugins/spig-dsh-supervisor/autostart/runtime/`. The bundle is
  immutable; the staged copy is the only thing Windows ever executes.
- **Restart control** — a red restart button in the sidebar footer (opt-in via
  Settings) plus a **Restart now** action. Both require confirmation, wait for
  a new proxy generation, and verify the reloaded UI with a Supervisor RPC.
- **Network modes** — `loopback` (default on fresh installs, 127.0.0.1 only)
  or `lan-tailscale` (LAN + Tailscale peers, still no login page).
- **HTTPS over Tailscale** — browsers only allow the microphone on HTTPS or
  localhost. In `lan-tailscale` mode, run
  `tailscale serve --bg --https=443 http://127.0.0.1:3080` and open
  `https://<machine>.<tailnet>.ts.net/`. Every device your tailnet lets reach
  this machine gets in without login; Tailscale Funnel requests are refused.
- **Web profile recovery** — keep two verified YAML revisions; repair a zero-filled
  Web patch before boot, preserving the displaced file. Use the installed control
  panel or `autostart\dsh-autostart\setup.cmd -Status -ProbeHealth` if Web is down.
  See [the recovery runbook](docs/PROFILE-RECOVERY.md).

Installing the plugin does **not** enable autostart. Disabling the plugin does
**not** uninstall the logon task. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
and [docs/CUTOVER.md](docs/CUTOVER.md).

## Windows x64 — instalação do zero

**[Baixar Spig DSH Setup](https://github.com/spigknot/spig-dsh-supervisor/releases/latest/download/Spig-DSH-Setup.exe)** · [SHA-256](https://github.com/spigknot/spig-dsh-supervisor/releases/latest/download/Spig-DSH-Setup.exe.sha256) · [Versões](https://github.com/spigknot/spig-dsh-supervisor/releases)

1. Execute o assistente na conta do Windows que usará o DSH. Requer internet. O EXE do projeto não tem assinatura digital; confira o SHA-256 antes de executar.
2. A partir do Setup **1.1.0**, o instalador sempre configura **LAN + Tailscale**. Qualquer dispositivo que alcançar a porta 3080 poderá controlar o DSH sem senha. Use somente redes confiáveis e não encaminhe essa porta para a internet. O instalador não instala o Tailscale nem abre o firewall. Para acesso exclusivamente local, use a instalação manual abaixo.
3. A partir do Setup **1.6.0**, com a caixa do **Toolkit** marcada (padrão), o assistente baixa do GitHub a versão mais recente compatível com o DSH deste Setup e confere o SHA-256. Se o GitHub não responder, usa a cópia **2.6.0-rc.11** incluída no EXE e avisa. Desmarque se quiser uma instalação nova sem ele ou manter a versão já instalada. O assistente prepara o Node, o Desktop **0.3.0-rc.5**, o Supervisor **1.1.3** no perfil Web, o botão de reinício e a tarefa no **logon**. Ao concluir, use o atalho **DSH Web** ou `http://127.0.0.1:3080/`. Configure separadamente sua conta ou chave do provedor de IA.

**Reinstalação (Setup 1.1.1 ou superior):** se você desinstalou o Desktop, execute o Setup novamente na mesma conta do Windows. Ele reconhece a tarefa LAN + Tailscale da mesma instalação e reaproveita o perfil Web e os plugins instalados pelo Setup ou atualizados pelo botão **Instalar** no DSH. Não apague `.dsh` nem exclua a tarefa manualmente. Desmarcar o Toolkit não remove uma instalação anterior. Este Setup requer `0.3.0-rc.5`. Se o Desktop for de outra versão, faça backup a frio e atualize-o pelo instalador oficial primeiro. Pare o Web antes de trocar pacotes. Não fazemos downgrade nem substituímos instalações manuais. Veja [reinstalação e desinstalação](installer/README.md#reinstalação-e-desinstalação).

**Bandeja e desinstalação (Setup 1.2.0):** clique com o botão direito no ícone do DSH junto ao relógio (se necessário, abra os ícones ocultos). Use **Parar** ou **Reiniciar** com o Web ativo e **Iniciar** quando parado. Para remover, escolha **Configurações do Windows → Aplicativos instalados → DeepSeek Harness → Desinstalar**. Na instalação padrão por usuário, confirme **Sim** para encerrar o DSH e prosseguir ou **Não** para cancelar. Salve o trabalho antes. Abrir diretamente o desinstalador do fabricante não aciona essa confirmação.

**Publicação de versões (Setup 1.5.3 ou superior):** crie e envie a tag anotada `setup-vX.Y.Z`; o workflow **Windows Setup** compila, testa e publica na mesma release o EXE (`Spig-DSH-Setup.exe`) e o tarball do plugin (`spig-dsh-supervisor-<versão>.tgz`), ambos com `.sha256`. O procedimento completo está em [UPDATE.md](UPDATE.md).

## Manual plugin installation — no Setup required

1. Install [DeepSeek Harness Desktop](https://deepseek.com/download/) 0.3.0-rc.5 and [Node.js LTS](https://nodejs.org/) 24.24.0. Start `dsh web` and use the **Web** profile, not the separate Desktop profile.
2. In the Web sidebar open **Plugins → Add plugin**. Paste `https://github.com/spigknot/spig-dsh-supervisor/archive/refs/heads/main.tar.gz` or use an absolute local checkout path. Install and enable the bundle.
3. Open **Settings → Supervisor**. Keep `loopback` unless you are on a trusted network and explicitly want `lan-tailscale` (the warning in Settings explains the exposure).
4. Enable **Start DSH after Windows logon**.
5. Log off and back on: DSH comes up on `http://127.0.0.1:3080` with no console
   window and no login page.

## Development

```powershell
npm run build   # rebuild lib/client.js (UI)
npm run check   # syntax + ASCII + allowlist + client parity + both code-map gates
npm test        # full offline test suite
```

The code map is enforced, not decorative: `MAPA-SUPERVISOR.md` (root) is the
task router and `docs/MAPA-SUPERVISOR.md` holds the file inventory. Both gates
run inside `npm run check` and in CI on every push/pull request; run them alone
with `node scripts/code-map.mjs --check` and
`node scripts/check-map-inventory.mjs`. There is no git hook here — do not
install one.

> **Note (Windows / DSH):** if the inherited environment sets `GIT_CONFIG_COUNT`
> without matching keys, prefix git commands with `$env:GIT_CONFIG_COUNT='0'`.
