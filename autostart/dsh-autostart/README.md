# DSH autostart and recovery

This Windows supervisor is adapted from [Ghost011118/dsh-autostart](https://github.com/Ghost011118/dsh-autostart) (MIT). It launches this project's `dsh-navegador.mjs` wrapper, not a second direct `dsh web` instance.

The wrapper keeps the existing authentication bridge on port 3080. The browser URL does not ask for the DSH token. The default bind is loopback; private LAN and Tailscale access require the existing explicit `lan-tailscale` setting.

The staged `install-supervisor.ps1` installs `DSH Browser Supervisor` for the current user with an interactive logon trigger. The launcher distinguishes a running process from a ready Web server (`200 ok` from the owned bridge), increases the delay between repeated pre-readiness failures, and retains its startup grace before restarting an unhealthy process. Task Scheduler can restart the supervisor itself. The user-level `dsh` shim opens the fixed Web endpoint; other DSH commands still use the original Desktop command.

## Commands

These commands work without the browser. From a checkout they address the installed runtime, never start or install a second copy. For a custom installation home use `-DshHome <path>` on the checkout command.

- `setup.cmd -Status` — report supervisor, managed process and Web profile state without writes or a network request.
- `setup.cmd -Status -ProbeHealth` — additionally check for the owned Web bridge and a direct `200 ok`.
- `setup.cmd -Start` — resume the verified existing logon task; does not register a task.
- `setup.cmd -Pause` — leave DSH running but pause automatic restarts.
- `setup.cmd -Restart` / `setup.cmd -Stop` — restart / stop the tracked process from an external terminal after ownership and ancestry checks.
- `setup.cmd -Control` — open the installed control panel.

Enable or remove autostart in DSH's Supervisor settings. For out-of-band maintenance, use the staged installer from outside the DSH tree. Running `setup.cmd` without an action never installs anything.

The supervisor keeps two checksummed Web profile checkpoints. It repairs only an entirely NUL-filled patch using one of those checkpoints, keeps the original bytes beside the patch and records whether a subsequent healthy boot was proved. If it cannot recover safely, inspect `-Status` and `logs` and repair the Web patch manually; do not reset the DSH profile.
