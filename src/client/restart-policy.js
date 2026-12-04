/**
 * Pure restart-coordination policy shared by the browser client and the host.
 *
 * No imports, no DOM access: every side-effectful input (storage, clock) is
 * injected so offline tests can drive every branch with fakes.
 *
 * NOTE (bundling): scripts/build.mjs concatenates this file into
 * lib/client.js after stripping leading `export ` tokens, so keep this
 * module dependency-free and avoid top-level `import` / `export default`.
 */

/** localStorage key marking an in-flight supervised restart. */
export const RESTART_MARKER_KEY = "spig-dsh-supervisor.restart";

/** How long a restart marker suppresses duplicate restart requests. */
export const RESTART_MARKER_TTL_MS = 180000;

/**
 * A marker older than this with the port already back up is treated as an
 * orphan (owning tab closed mid-restart): the restart already finished.
 */
export const RESTART_ORPHAN_AGE_MS = 120000;

/** Consecutive healthy polls required before the comeback counts as stable. */
export const RESTART_STABLE_REQUIRED = 3;

/** Quiet period after stability before reloading into the fresh host. */
export const RESTART_SETTLE_MS = 5000;

/** Minimum interval between two host-side restart suicides. */
export const RESTART_MIN_INTERVAL_MS = 120000;

function storageGet(storage, key) {
  try {
    if (!storage || typeof storage.getItem !== "function") return null;
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function storageSet(storage, key, value) {
  try {
    if (!storage || typeof storage.setItem !== "function") return false;
    storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function storageDel(storage, key) {
  try {
    if (!storage || typeof storage.removeItem !== "function") return false;
    storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function parseMarker(raw, nowMs) {
  const at = Number(raw);
  if (!Number.isFinite(at) || at <= 0) return null;
  return { at, ageMs: nowMs - at };
}

export function readRestartMarker(storage, nowMs) {
  const parsed = parseMarker(storageGet(storage, RESTART_MARKER_KEY), nowMs);
  return parsed ? parsed.at : null;
}

export function writeRestartMarker(storage, nowMs) {
  return storageSet(storage, RESTART_MARKER_KEY, String(nowMs));
}

export function clearRestartMarker(storage) {
  return storageDel(storage, RESTART_MARKER_KEY);
}

/**
 * Decide whether this click should join an already-running restart instead
 * of issuing a new suicide. Returns `{ join, ageMs }`; `join` is false when
 * no live marker exists (or storage is unavailable).
 */
export function shouldJoinRestart(storage, nowMs, ttlMs = RESTART_MARKER_TTL_MS) {
  const parsed = parseMarker(storageGet(storage, RESTART_MARKER_KEY), nowMs);
  if (!parsed) return { join: false, ageMs: null };
  if (parsed.ageMs < ttlMs) return { join: true, ageMs: Math.max(0, parsed.ageMs) };
  return { join: false, ageMs: Math.max(0, parsed.ageMs) };
}

/**
 * Stability counter for the comeback wait: a single 200 is not enough (the
 * upstream may still be warming up, or a stacked second restart may be about
 * to kill it again). Returns `{ okCount, stable }`.
 */
export function nextStability(okCount, isUp, required = RESTART_STABLE_REQUIRED) {
  if (!isUp) return { okCount: 0, stable: false };
  const next = okCount + 1;
  return { okCount: next, stable: next >= required };
}

/**
 * Host-side stacking guard: refuse a new suicide while the previous one may
 * still be rebooting. Returns `{ allowed, ageMs }`; unknown history allows.
 */
export function hostRestartAllowed(lastAtMs, nowMs, minIntervalMs = RESTART_MIN_INTERVAL_MS) {
  const last = Number(lastAtMs);
  if (!Number.isFinite(last) || last <= 0) return { allowed: true, ageMs: null };
  const ageMs = nowMs - last;
  if (ageMs < minIntervalMs) return { allowed: false, ageMs: Math.max(0, ageMs) };
  return { allowed: true, ageMs: Math.max(0, ageMs) };
}

/** HTML attribute text, so `&amp;rev=` becomes the `&rev=` the browser requests. */
export function decodeHtmlAttribute(raw) {
  return String(raw)
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, "\"")
    .replace(/&#0*39;/g, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

/**
 * Script URLs the boot document will execute. Entity-encoded plugin bundles
 * must be decoded; requesting the raw `&amp;` form 404s and a reload then
 * lands on the white boot background with no script running.
 */
export function bootScriptPaths(html, limit = 8) {
  const paths = [];
  const re = /<script\b[^>]*\bsrc="([^"]+)"/gi;
  let match;
  while ((match = re.exec(String(html))) && paths.length < limit) {
    const raw = decodeHtmlAttribute(match[1]);
    if (!raw || raw.startsWith("#") || raw.startsWith("data:")) continue;
    let abs;
    try {
      abs = new URL(raw, "http://local.invalid/");
    } catch {
      continue;
    }
    if (abs.origin !== "http://local.invalid") continue;
    const requestPath = abs.pathname + abs.search;
    if (!requestPath.startsWith("/plugins/") && !requestPath.startsWith("/assets/")) continue;
    if (!requestPath.includes(".js")) continue;
    const path = requestPath;
    if (!paths.includes(path)) paths.push(path);
  }
  return paths;
}

export function isJavaScriptContentType(header) {
  const type = String(header || "").toLowerCase();
  return type.includes("javascript") || type.includes("ecmascript");
}

/**
 * A normal reload can reuse the empty document cached during the outage.
 * A unique query forces the navigation the manual refresh succeeds with.
 */
export function cacheBustedLocation(pathname, search, hash, nowMs) {
  const params = new URLSearchParams(String(search || "").replace(/^\?/, ""));
  params.set("_dsh_restart", String(nowMs));
  const query = params.toString();
  const path = pathname && pathname.startsWith("/") ? pathname : "/";
  return path + (query ? `?${query}` : "") + (hash || "");
}
