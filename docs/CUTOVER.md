# Cutover — Toolkit (< 2.0.0) → Supervisor (one-shot handoff)

This machine ran supervised startup from the pre-split
`spig-dsh-toolkit` staged tree
(`$DSH_HOME/plugins/spig-dsh-toolkit/autostart/`). The authority moves exactly
once to `$DSH_HOME/plugins/spig-dsh-supervisor/autostart/`. The handoff is
performed by `ops/split-cutover.ps1`, **only** as a Task Scheduler worker —
never from a shell that is itself a child of the live `dsh-navegador.mjs`
tree (its `taskkill /T` would reap the caller mid-cutover).

## Interface

```powershell
$SupervisorRepo = '<caminho-do-checkout-deste-repositorio>'
$Ops = Join-Path $SupervisorRepo 'ops\split-cutover.ps1'
$Tx  = [guid]::NewGuid().ToString('D')
& $Ops -Action Prepare -DshHome $H -Transaction $Tx -SupervisorRepo $SupervisorRepo
& $Ops -Action Queue -DshHome $H -Transaction $Tx
# ... approve the outage window ...
# worker runs: Run → journal states → committed
& $Ops -Action QueueRollback -DshHome $H -Transaction $Tx  # only on failure
& $Ops -Action Finalize -DshHome $H -Transaction $Tx       # only on success
```

- `Prepare` records everything (bundle versions, release hashes, task XML,
  PID/UTC/SID identity, port owner, config, preference, sentinels, shim,
  `.lnk`, PATH) into `P/migration/<GUID>/` and verifies the backups read
  back. No Windows mutation.
- `Queue` registers two on-demand tasks (`DSH Split Cutover <GUID>`,
  `DSH Split Recovery <GUID>` with a one-shot +5 min trigger,
  `StartWhenAvailable`) and arms recovery **before** the cutover starts.
- The worker (`Run`) walks the durable journal:
  `prepared → stopping-old → old-stopped → installing-new → verifying → committed`,
  with `rolling-back → rolled-back` / `manual-required` on any failure after
  the stop began. The worker refuses to run with inconclusive ancestry or
  from inside either target tree. No `-Force` bypass exists.
- `Finalize` (terminal verified state only) removes the two temporary tasks
  **after** verifying their action/SID/path, archives the journal, and keeps
  the old Toolkit staged tree recoverable-but-paused until separately
  authorized for disposal. It never deletes the Toolkit or Subscriptions data.

## Rollback

While the backup exists, `QueueRollback` re-arms the same recovery path with
the verified snapshot: stop the new tree (only if proven ours), restore the
original task XML, shim bytes, `.lnk`, sentinels, and PATH entry, restore the
`sessions`/providers selection in the Plugin Manager, and re-verify port,
bind, health, and a functional Host. After backup disposal there is no exact
rollback — only a newly planned migration.

## Verify

```powershell
& (Join-Path $SupervisorRepo 'ops\audit-supervisor.ps1') -DshHome $H -ExpectedBindMode lan-tailscale -Transaction $Tx
```

The auditor is read-only and exits non-zero on any divergence: exactly one
launcher with the staged command line, PID/UTC match with `run/*.json`,
`DSH Browser Supervisor` action/principal/settings, the staged runtime,
shim + `.lnk` destinations, no pause/stop sentinels, canonical
`GET http://127.0.0.1:3080/__dsh_health` → `200 ok`, no `portCollision`, and
no leftover temporary tasks after `Finalize`.
