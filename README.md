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
- **Web profile recovery** — keep two verified YAML revisions; repair a zero-filled
  Web patch before boot, preserving the displaced file. Use the installed control
  panel or `autostart\dsh-autostart\setup.cmd -Status -ProbeHealth` if Web is down.
  See [the recovery runbook](docs/PROFILE-RECOVERY.md).

Installing the plugin does **not** enable autostart. Disabling the plugin does
**not** uninstall the logon task. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)
and [docs/CUTOVER.md](docs/CUTOVER.md).

## Install on a fresh PC

1. In DSH open **Plugins → Add plugin** and install this directory.
2. Open **Settings → Supervisor** and enable **Start DSH after Windows logon**.
3. Keep `loopback` unless you are on a trusted network and explicitly want
   `lan-tailscale` (the warning in Settings explains the exposure).
4. Log off and back on: DSH comes up on `http://127.0.0.1:3080` with no console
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
