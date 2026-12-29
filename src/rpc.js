/**
 * Host RPC routes for `spig-dsh-supervisor` under `/api/spig-supervisor.<endpoint>`.
 * Uses the exact same Fetch route envelope as DSH's `/api` channel so the
 * browser client can call `rpc.call('/api', 'spig-supervisor.status', {})`.
 */
import { createVersionChecker, createVersionInstaller } from "./versions.js";

export const SUPERVISOR_RPC_PREFIX = "spig-supervisor.";
export const SUPERVISOR_RPC_ENDPOINTS = [
  "get",
  "update",
  "status",
  "setStartup",
  "querySupervisor",
  "restart",
  "checkVersions",
  "installVersion",
];

function readEnvelope(body) {
  if (typeof body !== "object" || body === null) return undefined;
  if (body.type !== "client-request" || typeof body.rpcId !== "string" || typeof body.method !== "string") {
    return undefined;
  }
  return { type: "client-request", rpcId: body.rpcId, method: body.method, payload: body.payload };
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const BROWSER_OWNER_DEVICE_KINDS = new Set(["phone", "desktop", "browser", "unknown"]);

/**
 * DSH 0.3 admits each browser login as its own live Peer and binds that exact
 * Peer in DeviceHub. API `/connect` owners also have principal owner, so the
 * principal alone is not UI authority. Connection's browserPeer is only the
 * trusted in-process owner; never infer authority from ids or headers.
 */
function isBrowserOwnerPeer(connection, peer) {
  try {
    if (peer?.principal?.kind !== "owner" || peer.signal?.aborted) return false;
    if (peer === connection?.browserPeer) return true;
    if (peer.signal?.aborted !== false) return false;
    const device = peer.ctx?.get?.("deviceHub")?.lookup?.(peer);
    return Boolean(device?.id) && BROWSER_OWNER_DEVICE_KINDS.has(device.kind);
  } catch {
    return false;
  }
}

function admittedBrowserOwner(connection, request) {
  try {
    if (request?.signal?.aborted || typeof connection?.admit !== "function") return false;
    const admission = connection.admit(request);
    return admission?.rejection === undefined && isBrowserOwnerPeer(connection, admission?.peer);
  } catch {
    return false;
  }
}

function rpcError(code, message, details = {}) {
  return {
    ok: false,
    error: {
      code: String(code),
      message: String(message),
      details: isRecord(details) ? details : {},
    },
  };
}

function serverResponse(rpcId, result) {
  const normalized = result && result.ok === false && isRecord(result.error)
    ? rpcError(result.error.code, result.error.message, result.error.details)
    : result;
  return Response.json({ type: "server-response", rpcId, result: normalized });
}

function strictObject(payload) {
  if (payload === undefined) return {};
  if (payload && typeof payload === "object" && !Array.isArray(payload)) return payload;
  return null;
}

export async function dispatchSupervisorRpc(deps, endpoint, payload) {
  try {
    const blocked = typeof deps?.conflictCheck === "function" ? deps.conflictCheck() : null;
    if (blocked && endpoint !== "status" && endpoint !== "get" && endpoint !== "querySupervisor" && endpoint !== "checkVersions") {
      return rpcError("supervisor/conflict", blocked.message ?? "Supervised startup is managed by a conflicting plugin generation.");
    }
    switch (endpoint) {
      case "get": {
        return { ok: true, value: { settings: deps.store.snapshot() } };
      }
      case "update": {
        const body = strictObject(payload);
        if (body === null || typeof body.restartButton !== "boolean") {
          return rpcError("supervisor/bad-request", "update requires { restartButton: boolean }");
        }
        const settings = await deps.store.update({ restartButton: body.restartButton });
        return { ok: true, value: { settings } };
      }
      case "status": {
        const [status, ownership] = await Promise.all([
          deps.startup.getStatus(),
          typeof deps.getOwnership === "function" ? deps.getOwnership() : Promise.resolve(null),
        ]);
        return { ok: true, value: { ...status, ...(ownership ? { ownership: ownership.ownership ?? ownership, ownershipReason: ownership.reason ?? null } : {}) } };
      }
      case "setStartup": {
        const body = strictObject(payload);
        if (body === null || typeof body.enabled !== "boolean") {
          return rpcError("supervisor/bad-request", "setStartup requires { enabled: boolean, bindMode?: 'loopback' | 'lan-tailscale' }");
        }
        if (body.bindMode !== undefined && body.bindMode !== "loopback" && body.bindMode !== "lan-tailscale") {
          return rpcError("supervisor/bad-request", "bindMode must be 'loopback' or 'lan-tailscale'");
        }
        if (body.enabled !== true && body.bindMode !== undefined) {
          return rpcError("supervisor/bad-request", "bindMode is only accepted together with enabled: true");
        }
        try {
          if (body.enabled === true && body.bindMode !== undefined) {
            // Changing the network mode of a live installation is a
            // maintenance operation (task action, shim, and launcher env all
            // change): refuse and guide through Remove + Install instead of
            // half-rewriting the task.
            const current = await deps.startup.getStatus().catch(() => null);
            if (current && current.installed === true && typeof current.bindMode === "string"
              && current.bindMode !== body.bindMode) {
              return rpcError(
                "supervisor/maintenance-required",
                `Startup is installed with bindMode "${current.bindMode}". Disable startup first, then enable it again with bindMode "${body.bindMode}".`,
              );
            }
          }
          const status = await deps.startup.setEnabled(body.enabled, body.bindMode !== undefined ? { bindMode: body.bindMode } : {});
          return { ok: true, value: status };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/another mode|already installed|maintenance/i.test(message)) {
            return rpcError("supervisor/maintenance-required", message);
          }
          throw error;
        }
      }
      case "querySupervisor": {
        const query = await deps.startup.querySupervisor();
        return { ok: true, value: query };
      }
      case "restart": {
        const id = payload?.attemptId;
        if (id !== undefined && (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))) {
          return rpcError('supervisor/bad-request', 'invalid restart attempt id');
        }
        const result = await deps.startup.requestRestart(id);
        return { ok: true, value: result };
      }
      case "checkVersions": {
        const body = strictObject(payload);
        if (body === null) {
          return rpcError("supervisor/bad-request", "checkVersions requires an object payload");
        }
        const checker = deps.versionChecker ?? createVersionChecker();
        return { ok: true, value: await checker.check({ force: body.force === true }) };
      }
      case "installVersion": {
        const body = strictObject(payload);
        if (body === null || typeof body.version !== "string" || body.version.trim() === "") {
          return rpcError("supervisor/bad-request", "installVersion requires { version: string }");
        }
        const installer = deps.versionInstaller;
        if (!installer || typeof installer.install !== "function") {
          return rpcError("supervisor/unavailable", "Version installer is unavailable.");
        }
        const outcome = await installer.install({ version: body.version.trim() });
        if (!outcome?.ok) {
          return rpcError("supervisor/install-failed", outcome?.message ?? "Installation failed.", {
            code: outcome?.code ?? "install-failed",
            restored: Boolean(outcome?.restored),
            ...(outcome?.from ? { from: outcome.from } : {}),
            ...(outcome?.to ? { to: outcome.to } : {}),
          });
        }
        return { ok: true, value: outcome.value };
      }
      default:
        return rpcError("supervisor/not-found", `unknown endpoint "${endpoint}"`);
    }
  } catch (error) {
    return rpcError("supervisor/error", error instanceof Error ? error.message : String(error));
  }
}

function fetchRouteFor(endpoint, deps, connection) {
  const method = `${SUPERVISOR_RPC_PREFIX}${endpoint}`;
  return {
    path: `/api/${method}`,
    methods: ["POST"],
    requestBody: "buffered",
    fetch: async (request) => {
      // The Fetch handler does not receive the admitted Peer. Re-admit these
      // headers and require the live owner Peer bound by the browser login.
      if (!admittedBrowserOwner(connection, request)) {
        return new Response("forbidden", { status: 403 });
      }
      if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
        return new Response("content type must be application/json", { status: 415 });
      }
      let body;
      try {
        body = await request.json();
      } catch {
        return new Response("body is not JSON", { status: 400 });
      }
      const envelope = readEnvelope(body);
      if (envelope === undefined) {
        const rawId = body?.rpcId;
        return serverResponse(typeof rawId === "string" ? rawId : "invalid-request", {
          ok: false,
          error: { code: "gateway/bad-request", message: "invalid client-request message", details: { issues: [] } },
        });
      }
      if (envelope.method !== method) {
        return serverResponse(envelope.rpcId, {
          ok: false,
          error: { code: "gateway/bad-request", message: `expected method ${method}, got ${envelope.method}` },
        });
      }
      const result = await dispatchSupervisorRpc(deps, endpoint, envelope.payload);
      return serverResponse(envelope.rpcId, result);
    },
  };
}

export function registerSupervisorRpc(ctx, deps) {
  const getPluginManager = deps.getPluginManager ?? (() => ctx?.get?.("pluginManager"));
  const hasHmr = deps.hasHmr ?? (() => ctx?.get?.("hmr") !== undefined);
  const versionChecker = deps.versionChecker ?? createVersionChecker({ getPluginManager });
  const versionInstaller = deps.versionInstaller ?? createVersionInstaller({
    versionChecker,
    getPluginManager,
    hasHmr,
  });
  const wiredDeps = { ...deps, versionChecker, versionInstaller };
  // DSH 0.3: connection.admit() reads the authentication service in this route's Cordis scope.
  ctx.inject(["connection", "connection.authentication"], (connCtx) => {
    const connection = connCtx.get("connection");
    const register = connection?.fetch?.register;
    if (typeof register !== "function") return;
    for (const endpoint of SUPERVISOR_RPC_ENDPOINTS) {
      connCtx.effect(
        () => register(fetchRouteFor(endpoint, wiredDeps, connection)),
        `spig-dsh-supervisor: /api/${SUPERVISOR_RPC_PREFIX}${endpoint} route`,
      );
    }
  });
}
