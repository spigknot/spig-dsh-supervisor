import { readFileSync } from "node:fs";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

const STORE_VERSION = 1;

export const DEFAULT_SUPERVISOR_SETTINGS = Object.freeze({
  restartButton: false,
});

export function defaultSupervisorSettingsPath(dshHomePathFn) {
  if (typeof dshHomePathFn === "function") {
    try {
      return dshHomePathFn("plugins", "spig-dsh-supervisor", "settings.json");
    } catch {}
  }
  const base = process.env.DSH_HOME && process.env.DSH_HOME.trim().length > 0
    ? process.env.DSH_HOME.trim()
    : join(homedir(), ".dsh");
  return join(base, "plugins", "spig-dsh-supervisor", "settings.json");
}

function normalizeSettings(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    restartButton: typeof src.restartButton === "boolean" ? src.restartButton : DEFAULT_SUPERVISOR_SETTINGS.restartButton,
  };
}

/**
 * Read a legacy toolkit `general-configs.json` snapshot and extract the
 * sidebar restartButton preference, if present. Understands both the current
 * toolkit shape (`{ settings: { sidebarBottom: { restartButton } } }`) and
 * the flat legacy shape (`{ sidebarBottom: { restartButton } }`).
 * Returns `true`/`false` when found, `undefined` otherwise.
 */
export function readLegacyRestartButton(snapshot) {
  try {
    const root = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot : null;
    if (!root) return undefined;
    const container = root.settings && typeof root.settings === "object" && !Array.isArray(root.settings) ? root.settings : root;
    const sb = container.sidebarBottom;
    if (!sb || typeof sb !== "object" || Array.isArray(sb)) return undefined;
    return typeof sb.restartButton === "boolean" ? sb.restartButton : undefined;
  } catch {
    return undefined;
  }
}

export class SupervisorStore {
  constructor({ filePath, onWarn } = {}) {
    this.filePath = filePath ?? defaultSupervisorSettingsPath();
    this.onWarn = onWarn ?? ((msg) => console.warn("[spig-dsh-supervisor]", msg));
    this.state = this._loadSync();
    this._writes = Promise.resolve();
  }

  _loadSync() {
    let raw;
    try {
      raw = readFileSync(this.filePath, "utf8");
    } catch (error) {
      if (error && error.code === "ENOENT") return normalizeSettings(null);
      this.onWarn(`failed to read supervisor settings at ${this.filePath}: ${error instanceof Error ? error.message : String(error)}`);
      return normalizeSettings(null);
    }
    try {
      const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
      const parsed = JSON.parse(clean);
      const payload = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed.settings && typeof parsed.settings === "object" ? parsed.settings : parsed)
        : {};
      return normalizeSettings(payload);
    } catch (error) {
      this.onWarn(`corrupted supervisor settings at ${this.filePath}; falling back to defaults: ${error instanceof Error ? error.message : String(error)}`);
      return normalizeSettings(null);
    }
  }

  snapshot() {
    return { ...this.state };
  }

  update(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      return Promise.reject(new Error("supervisor settings patch must be an object"));
    }
    const merged = normalizeSettings({ ...this.state, ...patch });
    const run = this._writes.then(async () => {
      this.state = merged;
      await this._persist();
      return this.snapshot();
    });
    this._writes = run.catch(() => undefined);
    return run;
  }

  /**
   * One-time migration of the legacy toolkit sidebar preference.
   * Imports `true` or `false` only when this store does not exist yet on
   * disk; an existing store always wins. Returns the imported value or
   * `undefined` when nothing was imported.
   */
  async importLegacyRestartButton(legacyFilePath) {
    if (!legacyFilePath) return undefined;
    try {
      await import("node:fs/promises").then(() => {});
    } catch {}
    let raw;
    try {
      raw = readFileSync(legacyFilePath, "utf8");
    } catch (error) {
      if (error && error.code === "ENOENT") return undefined;
      throw error;
    }
    let snapshot = null;
    try {
      const clean = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
      snapshot = JSON.parse(clean);
    } catch {
      return undefined;
    }
    const value = readLegacyRestartButton(snapshot);
    if (typeof value !== "boolean") return undefined;
    try {
      readFileSync(this.filePath, "utf8");
      return undefined; // destination exists: never overwrite an explicit choice
    } catch (error) {
      if (!error || error.code !== "ENOENT") throw error;
    }
    this.state = { restartButton: value };
    await this._persist();
    return value;
  }

  async _persist() {
    await mkdir(dirname(this.filePath), { recursive: true });
    const payload = JSON.stringify({
      version: STORE_VERSION,
      settings: this.state,
    }, null, 2) + "\n";
    const tmp = `${this.filePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
    try {
      await writeFile(tmp, payload, "utf8");
      await rename(tmp, this.filePath);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }
}
