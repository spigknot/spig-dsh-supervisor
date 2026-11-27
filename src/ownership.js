import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function powershellExe() {
  const systemRoot = process.env.SystemRoot || process.env.windir || "C:\\Windows";
  const abs = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  if (process.platform === "win32" && existsSync(abs)) return abs;
  return "powershell.exe";
}

function readJsonSafe(filePath) {
  try {
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/u, "");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function normPath(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    let p = value.trim().replace(/^"+|"+$/g, "");
    return p.toLowerCase().replace(/\//g, "\\");
  } catch {
    return null;
  }
}

function isToolkitPath(value) {
  const p = normPath(value);
  return Boolean(p && p.includes("spig-dsh-toolkit"));
}

function isLegacyDeepSeekHarnessPath(value) {
  const p = normPath(value);
  return Boolean(p && p.includes("deepseekharness") && p.includes("dsh-autostart"));
}

/**
 * Pure ownership classifier. All inputs are plain data so tests can drive
 * every branch with fakes; no process, registry, or network access here.
 *
 * @param {object} input
 * @param {boolean} input.taskInstalled — our `DSH Browser Supervisor` task exists
 * @param {string|null} input.taskLauncherPath — `-File` target of the task action
 * @param {string|null} input.taskStateDir — `-StateDir` of the task action
 * @param {string} input.ownLauncherPath — our staged launcher absolute path
 * @param {string} input.ownStateDir — our state dir absolute path
 * @param {boolean} input.runtimeManifestPresent — our R/manifest.json exists
 * @param {boolean} input.transitionLockPresent — P/migration/<GUID> lock active
 * @param {number[]} input.portOwnerPids — PIDs listening on 3080 (deduped)
 * @param {number|null} input.ownWrapperPid — verified wrapper PID from our run/dsh-web.json
 * @param {number|null} input.ownSupervisorPid — verified supervisor PID from our run/supervisor.json
 * @param {object|null} input.legacyEvidence — { launcherPath, wrapperAlive } when an old tree is detected
 */
export function classifyOwnership(input = {}) {
  const {
    taskInstalled = false,
    taskLauncherPath = null,
    taskStateDir = null,
    ownLauncherPath = "",
    ownStateDir = "",
    runtimeManifestPresent = false,
    transitionLockPresent = false,
    portOwnerPids = [],
    ownWrapperPid = null,
    ownSupervisorPid = null,
    legacyEvidence = null,
  } = input;

  if (transitionLockPresent) {
    return { ownership: "transition", reason: "migration lock active; mutations are serialized until Finalize" };
  }

  const ownLauncher = normPath(ownLauncherPath);
  const ownState = normPath(ownStateDir);
  const taskLauncher = normPath(taskLauncherPath);
  const taskState = normPath(taskStateDir);
  const taskPointsAtUs = Boolean(taskInstalled && taskLauncher && ownLauncher && taskLauncher === ownLauncher && taskState && ownState && taskState === ownState);

  if (taskPointsAtUs) {
    return { ownership: "owned", reason: null };
  }

  if (taskInstalled && (isToolkitPath(taskLauncherPath) || isToolkitPath(taskStateDir))) {
    return { ownership: "legacy-staged", reason: "scheduled task still points at the pre-split spig-dsh-toolkit staged runtime" };
  }
  if (taskInstalled && (isLegacyDeepSeekHarnessPath(taskLauncherPath) || isLegacyDeepSeekHarnessPath(taskStateDir))) {
    return { ownership: "legacy-staged", reason: "scheduled task still points at the historic DeepSeekHarness autostart directory" };
  }
  if (legacyEvidence && (legacyEvidence.wrapperAlive || legacyEvidence.launcherAlive)) {
    return { ownership: "legacy-active", reason: "a pre-split supervisor tree is still alive" };
  }

  const owners = (Array.isArray(portOwnerPids) ? portOwnerPids : []).filter((n) => Number.isSafeInteger(n) && n > 0);
  const ownPids = [ownWrapperPid, ownSupervisorPid].filter((n) => Number.isSafeInteger(n) && n > 0);
  const foreignOwners = owners.filter((pid) => !ownPids.includes(pid));
  if (taskInstalled && !taskPointsAtUs) {
    return { ownership: "foreign", reason: "scheduled task points at an unrelated launcher" };
  }
  if (foreignOwners.length > 0) {
    return { ownership: "foreign", reason: `port 3080 is owned by unrelated pid(s) ${foreignOwners.join(",")}` };
  }
  if (!taskInstalled && !runtimeManifestPresent && owners.length === 0) {
    return { ownership: "clean", reason: null };
  }
  if (!taskInstalled && runtimeManifestPresent) {
    return { ownership: "owned", reason: "staged runtime present without a logon task (portable state, enable to install)" };
  }
  return { ownership: "unknown", reason: "could not prove task, runtime, or port identity" };
}

async function defaultQueryTask(taskName) {
  if (process.platform !== "win32") return { installed: false, launcherPath: null, stateDir: null, rawState: "unsupported" };
  try {
    const { stdout } = await execFileAsync("schtasks.exe", ["/Query", "/TN", taskName, "/FO", "LIST", "/V"], { windowsHide: true, timeout: 8000 });
    const text = String(stdout || "");
    const argMatch = text.match(/Task To Run:\s*(.+)$/im) || text.match(/Action:\s*(.+)$/im);
    const args = argMatch ? argMatch[1].trim() : "";
    const fileMatch = args.match(/-File\s+(?:"([^"]+)"|(\S+))/i);
    const stateMatch = args.match(/-StateDir\s+(?:"([^"]+)"|(\S+))/i);
    const statusMatch = text.match(/^(?:Status|Estado):\s*(.+)$/im);
    return {
      installed: true,
      launcherPath: fileMatch ? (fileMatch[1] ?? fileMatch[2] ?? null) : null,
      stateDir: stateMatch ? (stateMatch[1] ?? stateMatch[2] ?? null) : null,
      rawState: statusMatch ? statusMatch[1].trim() : "Ready",
    };
  } catch {
    return { installed: false, launcherPath: null, stateDir: null, rawState: "Not installed" };
  }
}

async function defaultListPortOwners(port) {
  if (process.platform !== "win32") return [];
  try {
    const { stdout } = await execFileAsync(
      powershellExe(),
      ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
        `Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique`],
      { windowsHide: true, timeout: 8000 },
    );
    return String(stdout || "").split(/[\s,;]+/).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  } catch {
    return [];
  }
}

function defaultReadVerifiedPid(jsonPath) {
  // Synchronous best-effort: parsed PID only (creation-time verification
  // happens in the PowerShell installer where CIM is cheap). The Host treats
  // an unverified PID as a hint, never as proof of ownership.
  try {
    const record = readJsonSafe(jsonPath);
    const pid = Number(record?.pid);
    return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Collect live ownership evidence with injectable runners (offline-testable).
 */
export async function collectOwnership({ stateDir, taskName, port = 3080, runners = {} } = {}) {
  const queryTask = runners.queryTask ?? defaultQueryTask;
  const listPortOwners = runners.listPortOwners ?? defaultListPortOwners;
  const readVerifiedPid = runners.readVerifiedPid ?? defaultReadVerifiedPid;
  const runtimeDir = join(stateDir, "runtime");
  const runtimeAutostartDir = join(runtimeDir, "dsh-autostart");
  const ownLauncherPath = join(runtimeAutostartDir, "dsh-web-launcher.ps1");
  const manifestPresent = existsSync(join(runtimeDir, "manifest.json"));
  const migrationDir = join(stateDir, "..", "migration");
  let transitionLockPresent = false;
  try {
    const { readdirSync } = await import("node:fs");
    transitionLockPresent = readdirSync(migrationDir, { withFileTypes: true }).some((e) => e.isDirectory());
  } catch {
    transitionLockPresent = false;
  }

  const [task, portOwnerPids] = await Promise.all([
    queryTask(taskName).catch(() => ({ installed: false, launcherPath: null, stateDir: null, rawState: "unknown" })),
    listPortOwners(port).catch(() => []),
  ]);
  const ownWrapperPid = readVerifiedPid(join(stateDir, "run", "dsh-web.json"));
  const ownSupervisorPid = readVerifiedPid(join(stateDir, "run", "supervisor.json"));

  return {
    task,
    portOwnerPids,
    ownWrapperPid,
    ownSupervisorPid,
    classification: classifyOwnership({
      taskInstalled: task.installed === true,
      taskLauncherPath: task.launcherPath ?? null,
      taskStateDir: task.stateDir ?? null,
      ownLauncherPath,
      ownStateDir: stateDir,
      runtimeManifestPresent: manifestPresent,
      transitionLockPresent,
      portOwnerPids,
      ownWrapperPid,
      ownSupervisorPid,
    }),
  };
}

/**
 * Detect a concurrently installed pre-split toolkit that still owns the
 * autostart/restart surface. Returns `{ conflict, detail }` where conflict
 * is true when the old generation is present and re-activatable.
 *
 * @param {object} ctx Cordis context (defensive: never throws)
 */
export function detectToolkitConflict(ctx) {
  try {
    const names = new Set();
    let toolkitVersion = null;
    // 1. Live Cordis registry.
    try {
      const registry = ctx?.root?.registry;
      if (registry && typeof registry.entries === "function") {
        for (const [plugin, fork] of registry.entries()) {
          if (!plugin || (fork && fork.disposed)) continue;
          const name = plugin?.name ?? fork?.runtime?.name;
          if (typeof name === "string" && name.length > 0) {
            names.add(name);
            if (name === "spig-dsh-toolkit:general-configs" && fork?.runtime?.generalApiVersion !== undefined) {
              toolkitVersion = `generalApi:${fork.runtime.generalApiVersion}`;
            }
          }
        }
      }
    } catch {}
    // 2. Plugin manager inventory (installed but maybe not mounted).
    try {
      const pm = ctx?.get?.("pluginManager");
      const result = pm && typeof pm.listBundles === "function" ? pm.listBundles() : null;
      const entries = Array.isArray(result?.entries) ? result.entries : Array.isArray(result) ? result : [];
      for (const entry of entries) {
        if (entry && typeof entry.name === "string" && entry.name === "spig-dsh-toolkit") {
          names.add("spig-dsh-toolkit");
          if (entry.version && toolkitVersion === null) toolkitVersion = String(entry.version);
        }
      }
    } catch {}
    const present = names.has("spig-dsh-toolkit") || names.has("spig-dsh-toolkit:general-configs");
    if (!present) return { conflict: false, detail: null };
    // Generation 2: the cleaned toolkit exposes generalApiVersion: 2 on its
    // mounted descriptor or ships bundle version >= 2.0.0.
    const generation2 = toolkitVersion === "generalApi:2"
      || (/^\d+\./.test(toolkitVersion ?? "") && Number(toolkitVersion.split(".")[0]) >= 2);
    if (generation2) return { conflict: false, detail: null };
    return {
      conflict: true,
      detail: {
        code: "supervisor/conflict",
        message: "A pre-split spig-dsh-toolkit (< 2.0.0) is still installed and owns the autostart/restart surface. Update it to >= 2.0.0 or remove it before managing startup here.",
      },
    };
  } catch {
    return { conflict: false, detail: null };
  }
}
