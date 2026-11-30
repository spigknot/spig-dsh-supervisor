# Recovery of the supervised Web profile

On 29 November 2026 the launcher started at logon, but DSH rejected a 52,110-byte `cordis.patch.yml` containing only NUL bytes. Restarting the child could not recover the file. A separate issue arose when troubleshooting registered the task against a checkout rather than the installed runtime. This change does not identify which process wrote the file, repair the cause of a Windows crash, or guarantee durability of other DSH state.

## Scope and safety

- Only the staged Windows supervisor for `dsh web` on port 3080 can repair `$DSH_HOME/profiles/web/cordis.patch.yml`. There is no recovery write for Desktop, a custom child, a standalone wrapper, or a development checkout.
- Keep the two most recent distinct revisions observed at a healthy, owned boot or after successful DSH configuration reconciliation. Each slot is self-contained and checksummed. Write and flush a sibling temporary file, then publish it atomically. Store it under the supervisor's private `autostart/backup/profile-web/`, never in the repository. These are local backups, not encrypted archives; do not share them.
- Auto-repair only a nonempty, entirely NUL-filled regular file. Missing files, invalid syntax other than this signature, access errors, unrelated plugin failures, and port collisions do not authorize a rollback. No historical `.bak` file is searched or restored automatically.
- Coordinate with DSH's profile writer lock. Recheck the target and pause marker before changing it. Use Windows `File.Replace` to preserve the exact displaced bytes next to the active file. Persist the attempted recovery before replacing the file. A second automatic replacement cannot occur until a healthy boot is confirmed; an interrupted or failed recovery requires local inspection. Uncoordinated manual editors and storage failure remain outside the lock protocol.
- Keep the last successful checkpoint intact on transient startup or checkpoint failures. Never modify credentials, sessions, the home-wide patch, plugin files, Task Scheduler, or bind mode as part of profile recovery.

## Local operation when the browser is down

From a normal Windows command shell, use `autostart\dsh-autostart\setup.cmd -Status` in the checkout, or the installed DSH Control shortcut. `-Status` is read-only; `-Status -ProbeHealth` also checks for the owned server and `200 ok`. A task/process in the Running state is not proof that the web server booted. `-Start` asks the verified existing task to run; it does not install the checkout or replace the task. Use `-DshHome` for a non-default home.

A missing checkpoint or an unconfirmed attempt is not permission to create a default profile. With the supervisor paused and all profile writers stopped, inspect the status and the recovery receipt. Choose a trusted copy explicitly if manual restoration is necessary, preserve the displaced file, restore only the Web YAML, and resume the installed task. Check `-Status -ProbeHealth` before assuming DSH is back. Do not run `--from-default-profile` to repair this incident.

## Activation and proof

Run `npm run build`, `npm run check`, and `npm test` before deploying. A Supervisor plugin remount syncs an existing installation; for maintenance without a Host, sync explicitly from the checked release via `createStartupController().syncRuntimeIfInstalled()` in `src/startup.js` with the intended `DSH_HOME`. Staging does not install a task or restart a process. Then arrange a supervisor restart from outside the live DSH process tree, or sign out and back in. A browser refresh or child-only restart does not reload the PowerShell supervisor in memory. The registered task already pointing at the staged runtime does not need to be recreated.

After the first healthy boot, run `setup.cmd -Status -ProbeHealth` and check both `healthOk: true` and `profileRecovery.checkpoint`. The checkpoint can take a few seconds. Until then, the new installation might not have a recoverable copy. Do not induce a real Windows crash or corrupt the active profile to test this.
