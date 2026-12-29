/**
 * GitHub release update checker and installer for `spig-dsh-supervisor`.
 *
 * Supports both unified Setup+Plugin releases (e.g. `setup-v1.5.3` carrying
 * `spig-dsh-supervisor-1.1.3.tgz`) and standalone plugin releases
 * (`plugin-v1.1.3` / `v1.1.3`), extracting the plugin semver from the tarball
 * asset so Setup-only releases never trigger false plugin updates.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const GITHUB_REPO = "spigknot/spig-dsh-supervisor";
export const PACKAGE_NAME = "spig-dsh-supervisor";
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const PENDING_RESTART_KEY = Symbol.for("spig-dsh-supervisor.pending-restart.v1");

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/;
const PLUGIN_TAG_RE = /^(?:plugin-)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/;

export function parseSemver(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const prerelease = match[4] ? match[4].split(".").filter(Boolean) : [];
  return {
    raw: trimmed,
    version: `${major}.${minor}.${patch}${prerelease.length ? `-${prerelease.join(".")}` : ""}`,
    major,
    minor,
    patch,
    prerelease,
  };
}

export function compareSemver(a, b) {
  const pa = typeof a === "string" ? parseSemver(a) : a;
  const pb = typeof b === "string" ? parseSemver(b) : b;
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  const aPre = pa.prerelease;
  const bPre = pb.prerelease;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;
  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i++) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const ai = aPre[i];
    const bi = bPre[i];
    const aNum = /^\d+$/.test(ai);
    const bNum = /^\d+$/.test(bi);
    if (aNum && bNum) {
      const diff = Number(ai) - Number(bi);
      if (diff !== 0) return diff;
    } else if (aNum !== bNum) {
      return aNum ? -1 : 1;
    } else if (ai !== bi) {
      return ai < bi ? -1 : 1;
    }
  }
  return 0;
}

function readPackageVersion() {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    return typeof pkg?.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function isTrustedReleaseTarballUrl(url, repo = GITHUB_REPO) {
  if (typeof url !== "string" || !url.endsWith(".tgz")) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname !== "github.com") return false;
    return parsed.pathname.startsWith(`/${repo}/releases/download/`);
  } catch {
    return false;
  }
}

export function findReleaseTarball(item, { repo = GITHUB_REPO, packageName = PACKAGE_NAME, version = null } = {}) {
  const assets = Array.isArray(item?.assets) ? item.assets : [];
  const pattern = new RegExp(`^${escapeRegExp(packageName)}-(.+)\\.tgz$`);
  let fallback = null;
  for (const asset of assets) {
    if (!asset || typeof asset !== "object") continue;
    const name = typeof asset.name === "string" ? asset.name : "";
    const match = pattern.exec(name);
    if (!match) continue;
    const parsedAsset = parseSemver(match[1]);
    if (!parsedAsset) continue;
    const url = typeof asset.browser_download_url === "string" ? asset.browser_download_url : "";
    if (!isTrustedReleaseTarballUrl(url, repo)) continue;
    const candidate = { assetUrl: url, assetName: name, assetVersion: parsedAsset.version };
    if (version && parsedAsset.version === version) return candidate;
    if (!fallback) fallback = candidate;
  }
  if (fallback && (!version || fallback.assetVersion === version)) return fallback;
  return { assetUrl: null, assetName: null, assetVersion: null };
}

export function classifyInstallSource(source) {
  if (typeof source !== "string" || source.trim() === "") return "unknown";
  const trimmed = source.trim();
  if (trimmed.startsWith("link:")) return "link";
  if (trimmed.startsWith("file:")) return "file";
  if (/^https?:\/\//i.test(trimmed) && /\.(?:tgz|tar\.gz)(?:#.*)?$/i.test(trimmed)) return "tarball";
  if (/^(?:git\+|github:|gitlab:|bitbucket:|git@)/i.test(trimmed)) return "git";
  return "registry";
}

function defaultRestartStore() {
  return {
    get() {
      const record = globalThis[PENDING_RESTART_KEY];
      return record && typeof record === "object" ? record : null;
    },
    set(record) {
      if (record && typeof record === "object") globalThis[PENDING_RESTART_KEY] = record;
      else delete globalThis[PENDING_RESTART_KEY];
    },
  };
}

function normalizeReleaseEntries(items, repo, packageName = PACKAGE_NAME) {
  const byVersion = new Map();
  for (const item of items) {
    if (!item || typeof item !== "object" || item.draft) continue;
    const tag = typeof item.tag_name === "string" ? item.tag_name : typeof item.name === "string" ? item.name : "";
    const tarball = findReleaseTarball(item, { repo, packageName });
    let parsed = tarball.assetVersion ? parseSemver(tarball.assetVersion) : null;
    if (!parsed) {
      // Ignore setup-v* releases that do not attach a plugin tarball.
      const tagMatch = PLUGIN_TAG_RE.exec(tag.trim());
      parsed = tagMatch ? parseSemver(tagMatch[1]) : null;
    }
    if (!parsed) continue;
    const publishedAt = typeof item.published_at === "string" ? Date.parse(item.published_at) : undefined;
    const url = typeof item.html_url === "string" && /^https:\/\//.test(item.html_url)
      ? item.html_url
      : `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`;
    const existing = byVersion.get(parsed.version);
    if (!existing || (!existing.assetUrl && tarball.assetUrl)) {
      byVersion.set(parsed.version, {
        version: parsed.version,
        tag,
        prerelease: Boolean(item.prerelease) || parsed.prerelease.length > 0,
        publishedAt: Number.isFinite(publishedAt) ? publishedAt : undefined,
        url,
        assetUrl: tarball.assetUrl,
        assetName: tarball.assetName,
      });
    }
  }
  return [...byVersion.values()];
}

async function inspectInstalledBundle(getPluginManager, packageName) {
  try {
    const pm = typeof getPluginManager === "function" ? getPluginManager() : null;
    if (typeof pm?.listBundles !== "function") return null;
    const list = await pm.listBundles({ names: [packageName] });
    const entries = Array.isArray(list) ? list : list?.entries;
    if (!Array.isArray(entries)) return null;
    return entries.find((entry) => entry && entry.name === packageName) ?? null;
  } catch {
    return null;
  }
}

export function createVersionChecker({
  getInstalledVersion = readPackageVersion,
  repo = GITHUB_REPO,
  packageName = PACKAGE_NAME,
  fetchImpl = globalThis.fetch,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  now = () => Date.now(),
  getPluginManager = null,
  restartStore = null,
} = {}) {
  const restarts = restartStore ?? defaultRestartStore();
  let cached = null;
  let inFlight = null;

  async function fetchJson(url, installed) {
    const res = await fetchImpl(url, {
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `${packageName}/${installed}`,
      },
      signal: typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined,
    });
    if (!res.ok) {
      const err = new Error(`GitHub HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  }

  async function readRuntimeMetadata(installed) {
    const bundle = await inspectInstalledBundle(getPluginManager, packageName);
    const installKind = bundle ? classifyInstallSource(bundle.source) : undefined;
    let pendingRestart = restarts.get();
    const diskVersion = typeof bundle?.version === "string" ? bundle.version : null;
    const parsedInstalled = parseSemver(installed);
    const parsedDisk = diskVersion ? parseSemver(diskVersion) : null;
    if (!pendingRestart && parsedInstalled && parsedDisk && compareSemver(parsedDisk, parsedInstalled) > 0) {
      pendingRestart = {
        from: installed,
        to: parsedDisk.version,
        application: "restart-required",
        restartReason: "package-moved",
      };
    }
    return { installKind, pendingRestart };
  }

  async function runCheck() {
    const installed = String((typeof getInstalledVersion === "function" ? getInstalledVersion() : null) || readPackageVersion());
    const checkedAt = now();
    const meta = await readRuntimeMetadata(installed);
    if (typeof fetchImpl !== "function") {
      return {
        status: "refused", installed, checkedAt, repo, source: "github", problem: "unknown", reason: "fetch unavailable",
        ...(meta.installKind ? { installKind: meta.installKind } : {}),
        ...(meta.pendingRestart ? { pendingRestart: meta.pendingRestart } : {}),
      };
    }
    try {
      const items = await fetchJson(`https://api.github.com/repos/${repo}/releases?per_page=20`, installed);
      const parsedInstalled = parseSemver(installed);
      const versions = normalizeReleaseEntries(Array.isArray(items) ? items : [], repo, packageName)
        .filter((entry) => !parsedInstalled || compareSemver(entry.version, parsedInstalled) > 0)
        .sort((a, b) => compareSemver(b.version, a.version));
      const result = {
        status: "listed", installed, checkedAt, repo, source: "github", versions,
        ...(meta.installKind ? { installKind: meta.installKind } : {}),
        ...(meta.pendingRestart ? { pendingRestart: meta.pendingRestart } : {}),
      };
      cached = result;
      return result;
    } catch (error) {
      const status = error?.status;
      let problem = "network";
      if (status === 404) problem = "not-found";
      else if (status === 403 || status === 429) problem = "rate-limit";
      else if (typeof status === "number") problem = "unknown";
      const reason = typeof status === "number"
        ? `HTTP ${status}`
        : (error?.name === "TimeoutError" ? "Request timed out" : "Network error");
      return {
        status: "refused", installed, checkedAt, repo, source: "github", problem, reason,
        ...(meta.installKind ? { installKind: meta.installKind } : {}),
        ...(meta.pendingRestart ? { pendingRestart: meta.pendingRestart } : {}),
      };
    }
  }

  return {
    async check({ force = false } = {}) {
      if (!force && cached && (now() - cached.checkedAt) < cacheTtlMs) {
        const livePending = restarts.get();
        if (livePending !== (cached.pendingRestart ?? null)) {
          const next = { ...cached };
          if (livePending) next.pendingRestart = livePending;
          else delete next.pendingRestart;
          cached = next;
        }
        return cached;
      }
      if (!inFlight) {
        inFlight = runCheck().finally(() => { inFlight = null; });
      }
      return inFlight;
    },
    invalidate() {
      cached = null;
    },
  };
}

export function formatInstallFailure(change, fallback = "Installation failed") {
  if (!change || typeof change !== "object") return fallback;
  const error = change.error;
  if (error?.code === "incompatible-version") {
    const first = Array.isArray(error.incompatible) ? error.incompatible[0] : null;
    if (first && first.requirements && typeof first.requirements === "object") {
      const reqs = Object.entries(first.requirements).map(([k, v]) => `${k} ${v}`).join(", ");
      return `Incompatible with DSH ${first.runtimeVersion || "runtime"} (requires ${reqs}).`;
    }
    return "This version is incompatible with the running DSH version.";
  }
  if (error?.code === "unsupported-platform") return "This version does not support the current platform.";
  if (error?.code === "not-bundle") return "The release tarball does not declare a valid DSH bundle.";
  if (error?.code === "unexpected-package") return "The downloaded tarball did not match the expected package name or version.";
  if (error?.code === "already-installed") return "This package specification is already installed.";
  if (Array.isArray(change.pendingBuilds) && change.pendingBuilds.length > 0) {
    return `Pending dependency build approvals required: ${change.pendingBuilds.join(", ")}.`;
  }
  if (typeof error?.diagnostic === "string" && error.diagnostic.trim()) {
    return error.diagnostic.trim().slice(0, 400);
  }
  if (change.packageResult?.kind === "network" || change.packageResult?.kind === "timeout") {
    return "Network error or timeout while downloading the release package.";
  }
  if (typeof error?.code === "string" && error.code) return `Plugin manager error: ${error.code}`;
  return fallback;
}

function isLocalSourceRestorable(source, existsSyncImpl) {
  if (typeof source !== "string" || source.trim() === "") return false;
  const trimmed = source.trim();
  if (trimmed.startsWith("file:") || trimmed.startsWith("link:")) {
    const localPath = trimmed.slice(5);
    if (!localPath) return false;
    try {
      return Boolean(existsSyncImpl(localPath));
    } catch {
      return false;
    }
  }
  return true;
}

async function preflightTarball(url, fetchImpl, userAgent) {
  if (typeof fetchImpl !== "function") return { ok: true };
  const signal = typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(REQUEST_TIMEOUT_MS) : undefined;
  try {
    let res = await fetchImpl(url, {
      method: "HEAD",
      redirect: "follow",
      headers: { "User-Agent": userAgent },
      signal,
    });
    if (res.status === 405 || res.status === 501) {
      res = await fetchImpl(url, {
        method: "GET",
        redirect: "follow",
        headers: { "User-Agent": userAgent, Range: "bytes=0-0" },
        signal,
      });
      try { await res.body?.cancel?.(); } catch {}
    }
    if (res.ok || res.status === 206) return { ok: true };
    return { ok: false, code: "download-unavailable", message: `Release tarball is unavailable (HTTP ${res.status}).` };
  } catch (error) {
    const reason = error?.name === "TimeoutError" ? "timed out" : "could not reach GitHub";
    return { ok: false, code: "network", message: `Could not verify release tarball before install (${reason}).` };
  }
}

function changeFailed(result) {
  return !result || result.application === "failed" || result.application === "cancelled";
}

export function createVersionInstaller({
  versionChecker,
  getPluginManager,
  getInstalledVersion = readPackageVersion,
  hasHmr = () => true,
  repo = GITHUB_REPO,
  packageName = PACKAGE_NAME,
  fetchImpl = globalThis.fetch,
  existsSyncImpl = existsSync,
  restartStore = null,
  now = () => Date.now(),
} = {}) {
  const restarts = restartStore ?? defaultRestartStore();
  let inFlight = null;

  async function runInstall(rawVersion) {
    const parsedTarget = parseSemver(rawVersion);
    if (!parsedTarget) {
      return { ok: false, code: "invalid-version", message: "Invalid target version." };
    }
    const installed = String((typeof getInstalledVersion === "function" ? getInstalledVersion() : null) || readPackageVersion());
    const parsedInstalled = parseSemver(installed);
    if (parsedInstalled && compareSemver(parsedTarget, parsedInstalled) <= 0) {
      return { ok: false, code: "not-newer", message: `Version v${parsedTarget.version} is not newer than installed v${installed}.` };
    }

    const pm = typeof getPluginManager === "function" ? getPluginManager() : null;
    if (!pm || typeof pm.installBundle !== "function") {
      return { ok: false, code: "plugin-manager-unavailable", message: "DSH pluginManager service is unavailable in this runtime." };
    }

    const currentBundle = await inspectInstalledBundle(getPluginManager, packageName);
    if (currentBundle?.version && parseSemver(currentBundle.version)?.version === parsedTarget.version) {
      const record = {
        from: installed,
        to: parsedTarget.version,
        installedAt: now(),
        application: "restart-required",
        restartReason: "package-moved",
      };
      restarts.set(record);
      versionChecker?.invalidate?.();
      return {
        ok: true,
        value: {
          status: "installed",
          alreadyInstalled: true,
          from: installed,
          to: parsedTarget.version,
          application: "restart-required",
          restartReason: "package-moved",
          rebootRequired: true,
          restored: false,
          warnings: [],
        },
      };
    }

    let listed = await versionChecker.check({ force: false });
    let entry = listed?.status === "listed"
      ? listed.versions.find((item) => item.version === parsedTarget.version)
      : null;
    if (!entry) {
      listed = await versionChecker.check({ force: true });
      entry = listed?.status === "listed"
        ? listed.versions.find((item) => item.version === parsedTarget.version)
        : null;
    }
    if (!entry) {
      return { ok: false, code: "version-not-found", message: `Release v${parsedTarget.version} was not found on GitHub.` };
    }
    if (!isTrustedReleaseTarballUrl(entry.assetUrl, repo)) {
      return { ok: false, code: "no-tarball-asset", message: `Release v${parsedTarget.version} has no installable .tgz package attached.` };
    }

    const preflight = await preflightTarball(entry.assetUrl, fetchImpl, `${packageName}/${installed}`);
    if (!preflight.ok) {
      return { ok: false, code: preflight.code, message: preflight.message, restored: false };
    }

    const wasEnabled = currentBundle?.enabled !== false;
    const previousSource = typeof currentBundle?.source === "string" && currentBundle.source.trim() !== ""
      ? currentBundle.source.trim()
      : null;
    const canRemoveAndRestore = Boolean(
      hasHmr?.()
      && typeof pm.removeBundle === "function"
      && currentBundle?.installed === true
      && currentBundle?.removable !== false
      && previousSource
      && isLocalSourceRestorable(previousSource, existsSyncImpl),
    );

    const installOptions = {
      enabled: wasEnabled,
      expected: { name: packageName, version: parsedTarget.version },
    };

    const previousPending = restarts.get();
    let installResult;
    let removed = false;
    try {
      if (canRemoveAndRestore) {
        const removeResult = await pm.removeBundle(packageName);
        if (changeFailed(removeResult)) {
          return {
            ok: false,
            code: removeResult?.error?.code || "remove-failed",
            message: formatInstallFailure(removeResult, `Could not unload current v${installed} before updating.`),
            restored: false,
          };
        }
        removed = true;
      }

      // Record pending restart before installBundle publishes+reloads via HMR,
      // so a freshly remounted version sees the reboot notice immediately.
      restarts.set({
        from: installed,
        to: parsedTarget.version,
        installedAt: now(),
        application: "pending",
        restartReason: null,
      });
      installResult = await pm.installBundle(entry.assetUrl, installOptions);
    } catch (error) {
      installResult = {
        application: "failed",
        stage: "install",
        error: { code: "operation-error", diagnostic: error instanceof Error ? error.message : String(error) },
      };
    }

    if (changeFailed(installResult)) {
      restarts.set(previousPending);
      let restored = false;
      if (removed && previousSource) {
        try {
          if (installResult?.stage === "enable" && typeof pm.removeBundle === "function") {
            await pm.removeBundle(packageName).catch(() => {});
          }
          const restoreResult = await pm.installBundle(previousSource, { enabled: wasEnabled });
          restored = !changeFailed(restoreResult);
        } catch {
          restored = false;
        }
      }
      return {
        ok: false,
        code: installResult?.error?.code || "install-failed",
        message: formatInstallFailure(installResult, `Failed to install v${parsedTarget.version}.`),
        restored,
        from: installed,
        to: parsedTarget.version,
      };
    }

    const application = installResult.application || "applied";
    const restartReason = installResult.restartReason ?? null;
    const record = {
      from: installed,
      to: parsedTarget.version,
      installedAt: now(),
      application,
      restartReason,
    };
    restarts.set(record);
    versionChecker?.invalidate?.();

    return {
      ok: true,
      value: {
        status: "installed",
        alreadyInstalled: false,
        from: installed,
        to: parsedTarget.version,
        application,
        restartReason,
        rebootRequired: true,
        restored: false,
        warnings: Array.isArray(installResult.warnings) ? installResult.warnings : [],
      },
    };
  }

  return {
    async install({ version } = {}) {
      if (inFlight) {
        return { ok: false, code: "install-in-progress", message: "Another installation is already in progress." };
      }
      inFlight = runInstall(version).finally(() => { inFlight = null; });
      return inFlight;
    },
  };
}
