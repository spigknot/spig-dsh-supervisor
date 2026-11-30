import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';

const RELOAD = 'app-boot/config-reload';
const MAX_PATCH_BYTES = 2 * 1024 * 1024;
const CHECKPOINT_MARKER = '[string]$CheckpointHash';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const samePath = (path, canonical) => typeof path === 'string' && isAbsolute(path)
  && resolve(path).toLowerCase() === canonical.toLowerCase();

// Bound even a read of a file which grows between metadata and open.
function readBoundedFile(path, maxBytes) {
  if (!lstatSync(path).isFile()) return;
  const fd = openSync(path, 'r');
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.size === 0 || before.size > maxBytes) return;
    const buffer = Buffer.allocUnsafe(before.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(fd, buffer, length, buffer.length - length, length);
      if (count === 0) break;
      length += count;
    }
    const after = fstatSync(fd);
    if (length !== before.size || after.size !== length
        || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) return;
    return buffer.subarray(0, length);
  } finally {
    closeSync(fd);
  }
}

function readRecord(path) {
  const text = readBoundedFile(path, 64 * 1024)?.toString('utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text ?? 'null');
}

function verifiedStage(target, parentPid) {
  const run = join(target.stateDir, 'run');
  // Reject junctions/symlinks in canonical state ancestors before executing.
  if (!samePath(realpathSync.native(target.scripts), target.scripts)
      || !samePath(realpathSync.native(run), run)) return;
  const tracked = readRecord(join(run, 'dsh-web.json'));
  // The worker independently revalidates process creation, ancestry and port.
  if (!Number.isSafeInteger(parentPid) || parentPid < 1 || tracked?.pid !== parentPid
      || tracked.kind !== 'custom' || !Number.isFinite(Date.parse(tracked.startTimeUtc))) return false;
  const manifest = readRecord(join(target.stateDir, 'runtime', 'manifest.json'));
  if (manifest?.version !== 2 || !lstatSync(join(target.scripts, 'profile-recovery.ps1')).isFile()) return false;
  const launcher = readBoundedFile(target.launcher, 1024 * 1024);
  // An older PowerShell script may accept an unknown argument as $args and
  // enter supervision instead of checkpointing. Never dispatch to mixed staging.
  if (launcher?.includes(CHECKPOINT_MARKER) && manifest.launcherSha256 === sha256(launcher)) return tracked.startTimeUtc;
}

/** Best effort: only send the digest of the profile patch observed at reload. */
export function registerProfileCheckpoint(ctx, {
  stateDir, platform = process.platform, env = process.env, parentPid = process.ppid,
  spawnChild = spawn, debounceMs = 400, retryMs = 500,
} = {}) {
  if (platform !== 'win32') return;
  const windows = env.SystemRoot || env.windir;
  if (typeof windows !== 'string' || !isAbsolute(windows)) return;
  const powershell = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

  function snapshot() {
    const profile = ctx.get('profileContext');
    if (profile?.name !== 'web' || typeof profile.home !== 'string' || !isAbsolute(profile.home)) return;
    const home = resolve(profile.home);
    const canonical = join(home, 'plugins', 'spig-dsh-supervisor', 'autostart');
    const dir = join(home, 'profiles', 'web');
    const patch = join(dir, 'cordis.patch.yml');
    if (!samePath(stateDir, canonical) || !samePath(env.DSH_AUTOSTART_STATE_DIR, canonical)
        || !samePath(profile.dir, dir) || !samePath(profile.patchPath, patch)
        || !samePath(realpathSync.native(dir), dir)) return;
    const scripts = join(canonical, 'runtime', 'dsh-autostart');
    const launcher = join(scripts, 'dsh-web-launcher.ps1');
    const target = { home, stateDir: canonical, scripts, launcher };
    const wrapperStartedAt = verifiedStage(target, parentPid);
    if (!wrapperStartedAt) return;
    const bytes = readBoundedFile(patch, MAX_PATCH_BYTES);
    if (bytes && !bytes.includes(0)) return { ...target, wrapperStartedAt, digest: sha256(bytes) };
  }

  ctx.effect(() => {
    let timer;
    let queued;
    let active = false;
    let disposed = false;
    let generation = 0;

    function schedule(ms) {
      timer = setTimeout(dispatch, ms);
      timer.unref();
    }

    function dispatch() {
      timer = undefined;
      if (disposed || active || !queued) return;
      const request = queued;
      queued = undefined;
      const { candidate } = request;
      let finished = false;
      function done(code) {
        if (finished) return;
        finished = true;
        active = false;
        if (disposed) return;
        if (code === 75 && request.generation === generation && request.retries < 2) {
          queued = { ...request, retries: request.retries + 1 };
          schedule(retryMs);
        } else if (queued && !timer) {
          schedule(0);
        }
      }
      try {
        if (verifiedStage(candidate, parentPid) !== candidate.wrapperStartedAt) return;
        active = true;
        const child = spawnChild(powershell, [
          '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', candidate.launcher,
          // If the staged script regresses after verification, fall back to a read-only command.
          '-Status', '-CheckpointHash', candidate.digest, '-StateDir', candidate.stateDir, '-DshHome', candidate.home,
        ], { windowsHide: true, stdio: 'ignore' });
        child.once('error', done);
        child.once('exit', done);
        child.unref?.();
      } catch { done(); } // Never log paths, child output, or profile data.
    }

    const off = ctx.on(RELOAD, () => {
      clearTimeout(timer);
      timer = undefined;
      queued = undefined;
      generation++;
      try {
        // Sample while the emitter still holds its writer lock when applicable.
        // The event also fires on pre-write/rollback reconcile and has no hash;
        // external editors need not honor the lock. The worker rechecks the digest.
        const candidate = snapshot();
        if (!candidate) return;
        queued = { candidate, generation, retries: 0 };
        schedule(debounceMs);
      } catch {} // Read failure must not interfere with DSH's reload.
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      queued = undefined;
      off();
      // An active helper must release its own writer lock normally.
    };
  });
}
