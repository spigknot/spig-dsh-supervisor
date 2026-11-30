import z from "@deepseek-ai/schemastery";
import { dshHomePath } from "@deepseek-ai/dsh-home-paths";
import { createStartupController, defaultAutostartStateDir } from "../src/startup.js";
import { SupervisorStore, defaultSupervisorSettingsPath } from "../src/store.js";
import { collectOwnership, detectToolkitConflict } from "../src/ownership.js";
import { registerProfileCheckpoint } from "../src/profile-checkpoint.js";
import { registerSupervisorRpc } from "../src/rpc.js";

export const name = "spig-dsh-supervisor";
export const inject = ["connection"];

export const Config = z.object({
  taskName: z.any(),
  healthUrl: z.any(),
  statePath: z.any(),
  settingsPath: z.any(),
  autostartDir: z.any(),
}).description("Spig DSH Supervisor configuration");

export function apply(ctx, config = {}) {
  const onWarn = (msg) => ctx.logger?.warn?.(msg);
  const stateDir = config.statePath
    ?? config.autostartDir
    ?? defaultAutostartStateDir(dshHomePath, onWarn);
  const store = new SupervisorStore({
    filePath: config.settingsPath ?? defaultSupervisorSettingsPath(dshHomePath),
    onWarn,
  });
  const startup = createStartupController({
    stateDir,
    dshHomePath,
    taskName: config.taskName,
    healthUrl: config.healthUrl,
    onWarn,
  });

  let warnedLegacySettings = false;
  async function importLegacyPreferenceOnce() {
    if (warnedLegacySettings) return;
    warnedLegacySettings = true;
    try {
      const legacyPath = typeof dshHomePath === "function"
        ? dshHomePath("plugins", "spig-dsh-toolkit", "general-configs.json")
        : null;
      if (!legacyPath) return;
      const imported = await store.importLegacyRestartButton(legacyPath).catch(() => undefined);
      if (imported !== undefined) {
        onWarn(`[supervisor] imported sidebar restartButton=${imported} from the pre-split toolkit settings`);
      }
    } catch {}
  }

  // Stage our own runtime only when this installation owns it (manifest
  // present). A clean PC stages nothing until the user enables startup.
  try {
    startup.syncRuntimeIfInstalled();
    void importLegacyPreferenceOnce();
  } catch (err) {
    onWarn("supervisor runtime sync failed: " + (err instanceof Error ? err.message : String(err)));
  }

  const conflictCheck = () => {
    const { conflict, detail } = detectToolkitConflict(ctx);
    return conflict ? detail : null;
  };

  async function getOwnership() {
    try {
      const collected = await collectOwnership({ stateDir, taskName: config.taskName });
      return collected.classification;
    } catch {
      return { ownership: "unknown", reason: "ownership collection failed" };
    }
  }

  registerSupervisorRpc(ctx, { store, startup, conflictCheck, getOwnership });
  registerProfileCheckpoint(ctx, { stateDir });

  return { store, startup };
}
