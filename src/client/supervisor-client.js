/**
 * Spig DSH Supervisor — Client component.
 * Bundled into `lib/client.js` by `scripts/build.mjs`.
 *
 * Owns: Settings → Supervisor page (status/install/bind/toggle/restart-now)
 * and the red restart button in the sidebar footer slot.
 * No DOM overlays, no MutationObserver, no polling of foreign markup:
 * everything mounts through Cordis slots with per-contribution forks.
 */
function createSupervisorClient(require) {
  const React = require("react");
  const h = React.createElement;
  const { useState, useEffect, useCallback, useRef } = React;

  const NS = "settings.spigSupervisor";
  const RED = "#ff6b6b";
  const RESTART_ICON = "M4 4v6h6M20 20v-6h-6M19.5 9a7.5 7.5 0 0 0-13-3.5L4 8M4.5 15a7.5 7.5 0 0 0 13 3.5L20 16";

  const LOCALES = {
    en: {
      nav: "Supervisor",
      title: "Spig Supervisor",
      subtitle: "Windows logon supervision for the DSH browser bridge (port 3080, no login). Installing the plugin is not enabling autostart; disabling the plugin never uninstalls the logon task.",
      refresh: "Refresh",
      conflictTitle: "Conflicting toolkit generation",
      statusTitle: "Supervised startup",
      statusHint: "Runs the DSH browser bridge on port 3080 after Windows logon, in your interactive session. The PC must stay awake, signed in, and connected to serve LAN/Tailscale.",
      startupLabel: "Start DSH after Windows logon",
      startupActive: "Installed & healthy",
      startupInstalled: "Task installed",
      startupNotInstalled: "Not installed",
      startupUnavailable: "Installer not found in this bundle",
      startupUnsupported: "Windows only",
      healthOk: "Health: OK",
      healthDown: "Health: offline",
      bindLabel: "Network mode",
      bindLoopback: "Loopback only (127.0.0.1)",
      bindLan: "LAN + Tailscale (no login)",
      bindLockedHint: "Disable startup to change the network mode.",
      bindLanWarning: "Exposes port 3080 without login on the local network and Tailscale. Enable only on trusted networks.",
      outdatedWarning: "The running supervisor predates the staged launcher. It updates on the next logon or supervisor restart.",
      ownershipLabel: "Authority",
      enable: "Enable",
      disable: "Disable",
      enabling: "Working…",
      restartButtonLabel: "Restart button",
      restartButtonHint: "Shows a red restart button in the sidebar footer with confirmation (restarts the supervised harness, ~15s).",
      restartNow: "Restart now",
      restartNowHint: "Works even with the footer button hidden. Asks for confirmation first.",
      restartConfirmTitle: "Restart the harness?",
      restartConfirmHint: "The supervised DSH stops and boots again (~15s).",
      restartConfirmNo: "No",
      restartConfirmYes: "Yes, restart",
      restartRestarting: "Restarting the harness…",
      restartWaiting: "Waiting for port 3080 to come back…",
      restartFailed: "Port 3080 did not come back in time. Check the supervisor window/logs.",
      restartUnmanaged: "This host is not supervisor-managed; reloading the page instead.",
      restartDoNotClose: "Don't close this page — it reloads automatically.",
      restartInProgress: "Restart already in progress…",
      restartOfflineError: "DSH proxy/host appears offline and no restart was requested.",
      cancel: "Cancel",
    },
    "pt-BR": {
      nav: "Supervisor",
      title: "Spig Supervisor",
      subtitle: "Supervisão de logon do Windows para a ponte do navegador DSH (porta 3080, sem login). Instalar o plugin não ativa o autostart; desativar o plugin nunca desinstala a tarefa de logon.",
      refresh: "Atualizar",
      conflictTitle: "Geração conflitante do toolkit",
      statusTitle: "Inicialização supervisionada",
      statusHint: "Roda a ponte do navegador DSH na porta 3080 após o logon, na sua sessão interativa. O PC precisa ficar ligado, logado e conectado para servir LAN/Tailscale.",
      startupLabel: "Iniciar o DSH após o logon no Windows",
      startupActive: "Instalado e ativo",
      startupInstalled: "Tarefa instalada",
      startupNotInstalled: "Não instalado",
      startupUnavailable: "Instalador não encontrado neste pacote",
      startupUnsupported: "Somente Windows",
      healthOk: "Saúde: OK",
      healthDown: "Saúde: offline",
      bindLabel: "Modo de rede",
      bindLoopback: "Somente loopback (127.0.0.1)",
      bindLan: "LAN + Tailscale (sem login)",
      bindLockedHint: "Desative a inicialização para trocar o modo de rede.",
      bindLanWarning: "Expõe a porta 3080 sem login na rede local e no Tailscale. Ative só em redes confiáveis.",
      outdatedWarning: "O supervisor em execução é anterior ao launcher staged. Ele atualiza no próximo logon ou reinício do supervisor.",
      ownershipLabel: "Autoridade",
      enable: "Ativar",
      disable: "Desativar",
      enabling: "Trabalhando…",
      restartButtonLabel: "Botão reiniciar",
      restartButtonHint: "Exibe o botão vermelho ⟳ no rodapé da barra lateral com confirmação (reinicia o harness supervisionado, ~15s).",
      restartNow: "Reiniciar agora",
      restartNowHint: "Funciona mesmo com o botão do rodapé oculto. Pede confirmação antes.",
      restartConfirmTitle: "Reiniciar o harness?",
      restartConfirmHint: "O DSH supervisionado encerra e sobe de novo (~15s).",
      restartConfirmNo: "Não",
      restartConfirmYes: "Sim, reiniciar",
      restartRestarting: "Reiniciando o harness…",
      restartWaiting: "Aguardando a porta 3080 voltar…",
      restartFailed: "A porta 3080 não voltou a tempo. Verifique a janela/logs do supervisor.",
      restartUnmanaged: "Este host não é gerenciado pelo supervisor; recarregando a página.",
      restartDoNotClose: "Não feche esta página — ela recarrega sozinha.",
      restartInProgress: "Reinício já em andamento…",
      restartOfflineError: "O proxy/host do DSH parece offline e nenhum reinício foi pedido.",
      cancel: "Cancelar",
    },
  };

  function ToggleSwitch({ checked, disabled, onChange, label }) {
    return h(
      "button",
      {
        type: "button",
        role: "switch",
        "aria-checked": checked,
        "aria-label": label,
        disabled,
        onClick: () => !disabled && onChange(!checked),
        style: {
          position: "relative",
          display: "inline-flex",
          alignItems: "center",
          width: "44px",
          height: "24px",
          borderRadius: "999px",
          border: "1px solid var(--dsh-border, rgba(148,163,184,0.35))",
          background: checked ? "var(--dsh-accent, #38bdf8)" : "var(--dsh-surface-muted, rgba(148,163,184,0.22))",
          cursor: disabled ? "not-allowed" : "pointer",
          opacity: disabled ? 0.6 : 1,
          transition: "background 150ms ease",
          padding: "2px",
          flexShrink: 0,
        },
      },
      h("span", {
        style: {
          display: "block",
          width: "18px",
          height: "18px",
          borderRadius: "50%",
          background: "#ffffff",
          transform: checked ? "translateX(20px)" : "translateX(0px)",
          transition: "transform 150ms ease",
          boxShadow: "0 1px 2px rgba(0,0,0,0.25)",
        },
      }),
    );
  }

  function ensureSupervisorStyle() {
    if (typeof document === "undefined") return;
    if (document.getElementById("spig-supervisor-style")) return;
    const style = document.createElement("style");
    style.id = "spig-supervisor-style";
    style.textContent = [
      "@keyframes spig-supervisor-spin { to { transform: rotate(360deg); } }",
      "@keyframes spig-supervisor-slide { 0% { transform: translateX(-110%); } 100% { transform: translateX(320%); } }",
      "@keyframes spig-supervisor-pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.45; } }",
      "[data-spig-supervisor-restart][data-spig-supervisor-busy='1'] svg { animation: spig-supervisor-spin 1.1s linear infinite; }",
    ].join("\n");
    document.head.appendChild(style);
  }

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function healthUp() {
    try {
      const res = await fetch("/__dsh_health", { signal: AbortSignal.timeout(3000) });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Shared restart state machine (single in-flight operation).
   * `run()` tolerates a lost RPC response: if the host already went down,
   * the restart is treated as started and the client polls for the comeback.
   */
  function createRestartRunner({ connection, t, onPhase, onError, onDone, isCancelled }) {
    let inFlight = false;
    const cancelled = () => (typeof isCancelled === "function" ? isCancelled() : false);

    async function run() {
      if (inFlight) return { started: false, reason: t("restartInProgress") };
      inFlight = true;
      onError(null);
      try {
        onPhase(t("restartRestarting"));
        let mode = "unknown";
        let detail = null;
        try {
          const res = await Promise.race([
            connection.rpc.call("/api", "spig-supervisor.restart", {}),
            sleep(10000).then(() => ({ __timeout: true })),
          ]);
          if (res && res.ok) {
            mode = res.value?.mode || "unknown";
            detail = res.value?.supervisor?.reason || res.value?.supervisor?.dir || null;
          } else if (res && res.__timeout) {
            mode = "supervisor"; // host likely died mid-restart: treat as started
          } else {
            throw new Error(res?.error?.message || "restart request failed");
          }
        } catch (callErr) {
          const wentDown = !(await healthUp());
          if (!wentDown && /paus/i.test(callErr instanceof Error ? callErr.message : String(callErr))) throw callErr;
          if (!wentDown) throw callErr;
          mode = "supervisor";
        }
        if (cancelled()) return { started: false, reason: "cancelled" };
        if (mode === "unmanaged") {
          onDone({ unmanaged: true, detail });
          return { started: true, mode };
        }
        // Real supervised restart (~15s): wait for the proxy to drop, then come back.
        onPhase(t("restartRestarting"));
        const downDeadline = Date.now() + 25000;
        while (Date.now() < downDeadline) {
          if (cancelled()) return { started: false, reason: "cancelled" };
          if (!(await healthUp())) break;
          await sleep(1000);
        }
        onPhase(t("restartWaiting"));
        const upDeadline = Date.now() + 180000;
        for (;;) {
          if (cancelled()) return { started: false, reason: "cancelled" };
          if (await healthUp()) break;
          if (Date.now() > upDeadline) throw new Error(t("restartFailed"));
          await sleep(2000);
        }
        onDone({ unmanaged: false });
        return { started: true, mode };
      } catch (err) {
        onError(err instanceof Error ? err.message : String(err));
        return { started: false, reason: err instanceof Error ? err.message : String(err) };
      } finally {
        inFlight = false;
      }
    }

    return { run, get inFlight() { return inFlight; } };
  }

  function RestartConfirmModal({ t, busy, phase, error, unmanagedNote, onNo, onYes, onClose }) {
    const noRef = useRef(null);
    useEffect(() => {
      ensureSupervisorStyle();
      if (noRef.current && typeof noRef.current.focus === "function") {
        try { noRef.current.focus(); } catch {}
      }
      const onKey = (e) => {
        if (e.key === "Escape" && !busy) onClose();
      };
      document.addEventListener("keydown", onKey, true);
      return () => document.removeEventListener("keydown", onKey, true);
    }, [busy, onClose]);
    return h(
      "div",
      {
        "data-spig-supervisor-modal": "1",
        role: "dialog",
        "aria-modal": "true",
        "aria-label": t("restartConfirmTitle"),
        style: {
          position: "fixed", left: "12px", bottom: "56px", zIndex: 2147483000,
          width: "248px", boxSizing: "border-box", padding: "12px", borderRadius: "12px",
          background: "var(--dsh-surface-elevated, #26282d)",
          border: "1px solid var(--dsh-border, rgba(255,255,255,0.14))",
          boxShadow: "0 10px 30px rgba(0,0,0,0.45)",
          color: "var(--dsh-text, #e6e7ea)", fontSize: "13px", lineHeight: 1.35,
        },
      },
      h("div", { style: { fontWeight: 600, marginBottom: "4px" } }, t("restartConfirmTitle")),
      !busy && h("div", { style: { opacity: 0.72, fontSize: "11.5px", marginBottom: "10px" } }, t("restartConfirmHint")),
      busy && h(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "8px", marginBottom: "10px" } },
        h(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "10px" } },
          h("div", {
            "aria-hidden": "true",
            style: {
              flex: "0 0 auto", width: "22px", height: "22px", borderRadius: "50%",
              border: "3px solid rgba(148,163,184,0.3)", borderTopColor: RED,
              animation: "spig-supervisor-spin 0.9s linear infinite",
            },
          }),
          h("div", { style: { fontSize: "12.5px", fontWeight: 600, animation: "spig-supervisor-pulse 1.6s ease-in-out infinite" } }, phase),
        ),
        h(
          "div",
          { style: { height: "4px", borderRadius: "999px", background: "rgba(148,163,184,0.25)", overflow: "hidden" } },
          h("div", {
            style: {
              height: "100%", width: "30%", borderRadius: "999px", background: RED,
              animation: "spig-supervisor-slide 1.2s ease-in-out infinite",
            },
          }),
        ),
        h("div", { style: { fontSize: "11px", opacity: 0.7 } }, t("restartDoNotClose")),
      ),
      error && h("div", { style: { color: RED, fontSize: "11.5px", marginBottom: "8px" } }, error),
      unmanagedNote && h("div", { style: { fontSize: "11.5px", opacity: 0.85, marginBottom: "8px" } }, unmanagedNote),
      h(
        "div",
        { style: { display: "flex", gap: "8px" } },
        h(
          "button",
          {
            ref: noRef, type: "button", disabled: busy, onClick: onNo,
            style: {
              flex: 1, minHeight: "32px", borderRadius: "8px", fontSize: "13px",
              cursor: busy ? "not-allowed" : "pointer",
              border: "1px solid rgba(255,255,255,0.16)", background: "transparent", color: "inherit",
            },
          },
          busy ? t("cancel") : t("restartConfirmNo"),
        ),
        h(
          "button",
          {
            type: "button", disabled: busy, onClick: onYes,
            style: {
              flex: 1, minHeight: "32px", borderRadius: "8px", fontSize: "13px", fontWeight: 600,
              cursor: busy ? "wait" : "pointer",
              border: "1px solid transparent", background: RED, color: "#1b1c1f",
            },
          },
          t("restartConfirmYes"),
        ),
      ),
    );
  }

  function RestartFooterButton({ controller, connection, t, wide }) {
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [phase, setPhase] = useState("");
    const [error, setError] = useState(null);
    const [unmanagedNote, setUnmanagedNote] = useState(null);
    const cancelRef = useRef(false);

    useEffect(() => () => { cancelRef.current = true; }, []);
    useEffect(() => { ensureSupervisorStyle(); }, []);

    const close = useCallback(() => {
      if (busy) return;
      cancelRef.current = true;
      setOpen(false);
      setError(null);
      setUnmanagedNote(null);
    }, [busy]);

    const confirm = useCallback(async () => {
      cancelRef.current = false;
      setBusy(true);
      setError(null);
      setUnmanagedNote(null);
      const runner = createRestartRunner({
        connection, t,
        onPhase: (p) => { if (!cancelRef.current) setPhase(p); },
        onError: (m) => { if (!cancelRef.current) setError(m); },
        onDone: ({ unmanaged, detail }) => {
          if (cancelRef.current) return;
          if (unmanaged) {
            setUnmanagedNote(detail ? `${t("restartUnmanaged")} [${detail}]` : t("restartUnmanaged"));
            setBusy(false);
            setTimeout(() => { if (!cancelRef.current) window.location.reload(); }, 2500);
            return;
          }
          window.location.reload();
        },
        isCancelled: () => cancelRef.current,
      });
      await runner.run();
      if (!cancelRef.current) setBusy(false);
    }, [connection, t]);

    const rail = wide === false;
    return h(
      "div",
      {
        "data-spig-supervisor-restart": "1",
        style: rail
          ? { display: "flex", alignItems: "center", justifyContent: "center", width: "100%", minHeight: "36px", padding: "0", boxSizing: "border-box" }
          : { position: "fixed", left: "12px", bottom: "6px", zIndex: 2, display: "flex", alignItems: "center", height: "36px", padding: "0", boxSizing: "border-box" },
      },
      h(
        "button",
        {
          type: "button",
          "data-spig-supervisor-restart-btn": "1",
          "data-spig-supervisor-busy": busy ? "1" : "0",
          title: t("restartNow"),
          "aria-label": t("restartNow"),
          onClick: () => { cancelRef.current = false; setError(null); setUnmanagedNote(null); setPhase(""); setOpen((v) => !v); },
          style: {
            width: "32px", height: "32px", borderRadius: "999px", border: "none", background: "transparent",
            display: "grid", placeItems: "center", padding: 0, cursor: "pointer", color: RED, flexShrink: 0,
          },
        },
        h(
          "svg",
          { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: "1.8", strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": "true" },
          h("path", { d: RESTART_ICON }),
        ),
      ),
      open && h(RestartConfirmModal, {
        t, busy, phase, error, unmanagedNote,
        onNo: close, onYes: confirm, onClose: close,
      }),
    );
  }

  function SupervisorPage({ controller, connection, t }) {
    const initialStatus = controller.getStatus();
    const [settings, setSettings] = useState(controller.getSettings());
    const [status, setStatus] = useState(initialStatus);
    const [bindMode, setBindMode] = useState(typeof initialStatus?.bindMode === "string" ? initialStatus.bindMode : "loopback");
    const [busyKey, setBusyKey] = useState(null);
    const [error, setError] = useState(null);
    const [notice, setNotice] = useState(null);
    const [confirmOpen, setConfirmOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [phase, setPhase] = useState("");
    const [restartError, setRestartError] = useState(null);
    const [unmanagedNote, setUnmanagedNote] = useState(null);
    const cancelRef = useRef(false);

    useEffect(() => () => { cancelRef.current = true; }, []);

    const refreshAll = useCallback(async () => {
      await Promise.all([
        controller.refresh()
          .then((next) => { if (!cancelRef.current) setSettings(next); })
          .catch((err) => { if (!cancelRef.current) setError(err instanceof Error ? err.message : String(err)); }),
        controller.refreshStatus()
          .then((nextStatus) => {
            if (!cancelRef.current && nextStatus) {
              setStatus(nextStatus);
              if (typeof nextStatus.bindMode === "string") setBindMode(nextStatus.bindMode);
            }
          })
          .catch((err) => { if (!cancelRef.current) setError(err instanceof Error ? err.message : String(err)); }),
      ]);
    }, [controller]);

    useEffect(() => {
      const unsub = controller.subscribe((next) => { if (!cancelRef.current) setSettings(next); });
      refreshAll();
      return unsub;
    }, [controller, refreshAll]);

    const toggleButton = async (nextVal) => {
      setBusyKey("restartButton");
      setError(null);
      try {
        await controller.update(nextVal);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyKey(null);
      }
    };

    const toggleStartup = async (nextVal) => {
      setBusyKey("startup");
      setError(null);
      setNotice(null);
      try {
        const payload = nextVal ? { enabled: true, ...(bindMode ? { bindMode } : {}) } : { enabled: false };
        const res = await connection.rpc.call("/api", "spig-supervisor.setStartup", payload);
        if (!res || !res.ok) throw new Error(res?.error?.message ?? "Failed to update Windows startup");
        controller.setStatus?.(res.value);
        setStatus(res.value);
        if (res.value?.output) setNotice(String(res.value.output).slice(0, 2000));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyKey(null);
      }
    };

    const confirmRestart = useCallback(async () => {
      cancelRef.current = false;
      setBusy(true);
      setRestartError(null);
      setUnmanagedNote(null);
      const runner = createRestartRunner({
        connection, t,
        onPhase: (p) => { if (!cancelRef.current) setPhase(p); },
        onError: (m) => { if (!cancelRef.current) setRestartError(m); },
        onDone: ({ unmanaged, detail }) => {
          if (cancelRef.current) return;
          if (unmanaged) {
            setUnmanagedNote(detail ? `${t("restartUnmanaged")} [${detail}]` : t("restartUnmanaged"));
            setBusy(false);
            setTimeout(() => { if (!cancelRef.current) window.location.reload(); }, 2500);
            return;
          }
          window.location.reload();
        },
        isCancelled: () => cancelRef.current,
      });
      await runner.run();
      if (!cancelRef.current) setBusy(false);
    }, [connection, t]);

    const conflict = status && status.ownership === "foreign" ? status.ownershipReason
      : error && /conflict/i.test(error) ? error
      : null;
    const statusLine = !status
      ? "…"
      : !status.supported ? t("startupUnsupported")
      : !status.available ? t("startupUnavailable")
      : `${status.installed ? (status.healthOk ? t("startupActive") : `${t("startupInstalled")} (${status.taskState})`) : t("startupNotInstalled")} · ${status.healthOk ? t("healthOk") : t("healthDown")}`;

    const cardStyle = {
      padding: "14px 16px", borderRadius: "10px",
      border: "1px solid var(--dsh-border, rgba(148,163,184,0.22))",
      background: "var(--dsh-surface, rgba(15,23,42,0.04))",
      display: "flex", flexDirection: "column", gap: "12px",
    };
    const rowStyle = { display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" };

    return h(
      "div",
      { style: { display: "flex", flexDirection: "column", gap: "16px", maxWidth: "760px" } },
      h(
        "div",
        { style: { display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" } },
        h(
          "div",
          null,
          h("h2", { style: { margin: "0 0 6px 0", fontSize: "18px", fontWeight: 600 } }, t("title")),
          h("p", { style: { margin: 0, fontSize: "13px", opacity: 0.78, lineHeight: 1.5 } }, t("subtitle")),
        ),
        h(
          "button",
          {
            type: "button",
            onClick: () => { setError(null); refreshAll().catch(() => {}); },
            style: {
              padding: "6px 12px", borderRadius: "8px",
              border: "1px solid var(--dsh-border, rgba(148,163,184,0.3))",
              background: "transparent", color: "inherit", fontSize: "12px", cursor: "pointer", flexShrink: 0,
            },
          },
          t("refresh"),
        ),
      ),
      error && h(
        "div",
        {
          style: {
            padding: "10px 12px", borderRadius: "8px", background: "rgba(239,68,68,0.12)",
            border: "1px solid rgba(239,68,68,0.35)", color: "#ef4444", fontSize: "13px",
          },
        },
        error,
      ),
      conflict && h(
        "div",
        {
          style: {
            padding: "10px 12px", borderRadius: "8px", background: "rgba(245,158,11,0.12)",
            border: "1px solid rgba(245,158,11,0.35)", color: "#f59e0b", fontSize: "13px",
          },
        },
        h("strong", null, `${t("conflictTitle")}: `),
        conflict,
      ),
      notice && h(
        "div",
        { style: { padding: "10px 12px", borderRadius: "8px", fontSize: "12px", opacity: 0.8, border: "1px solid var(--dsh-border, rgba(148,163,184,0.3))", whiteSpace: "pre-wrap" } },
        notice,
      ),
      h(
        "div",
        { style: cardStyle },
        h("strong", { style: { fontSize: "14px" } }, t("statusTitle")),
        h(
          "div",
          { style: rowStyle },
          h(
            "div",
            null,
            h("div", { style: { fontSize: "13px", fontWeight: 500 } }, t("startupLabel")),
            h("div", { style: { fontSize: "12px", opacity: 0.78, marginTop: "2px" } }, statusLine),
          ),
          h(ToggleSwitch, {
            checked: Boolean(status?.installed),
            disabled: busyKey === "startup" || !status?.available,
            label: t("startupLabel"),
            onChange: toggleStartup,
          }),
        ),
        h(
          "div",
          { style: rowStyle },
          h(
            "div",
            null,
            h("div", { style: { fontSize: "13px", fontWeight: 500 } }, t("bindLabel")),
            status?.installed
              ? h("div", { style: { fontSize: "12px", opacity: 0.72 } }, t("bindLockedHint"))
              : bindMode === "lan-tailscale" && h("div", { style: { fontSize: "12px", color: "#f59e0b", marginTop: "2px" } }, t("bindLanWarning")),
          ),
          h(
            "select",
            {
              value: bindMode,
              disabled: busyKey === "startup" || Boolean(status?.installed),
              onChange: (e) => setBindMode(e.target.value),
              "aria-label": t("bindLabel"),
              style: {
                padding: "6px 10px", borderRadius: "8px", fontSize: "13px",
                border: "1px solid var(--dsh-border, rgba(148,163,184,0.3))",
                background: "var(--dsh-surface, transparent)", color: "inherit", cursor: "pointer",
              },
            },
            h("option", { value: "loopback" }, t("bindLoopback")),
            h("option", { value: "lan-tailscale" }, t("bindLan")),
          ),
        ),
        status?.supervisorOutdated && h(
          "div",
          {
            style: {
              fontSize: "12px", padding: "8px 10px", borderRadius: "6px",
              background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.3)", color: "#f59e0b",
            },
          },
          t("outdatedWarning"),
        ),
        h("p", { style: { margin: 0, fontSize: "12px", opacity: 0.72, lineHeight: 1.45 } }, t("statusHint")),
      ),
      h(
        "div",
        { style: cardStyle },
        h(
          "div",
          { style: rowStyle },
          h(
            "div",
            null,
            h("div", { style: { fontSize: "13px", fontWeight: 500 } }, t("restartButtonLabel")),
            h("div", { style: { fontSize: "12px", opacity: 0.72 } }, t("restartButtonHint")),
          ),
          h(ToggleSwitch, {
            checked: Boolean(settings.restartButton),
            disabled: busyKey === "restartButton",
            label: t("restartButtonLabel"),
            onChange: (next) => toggleButton(next),
          }),
        ),
        h(
          "div",
          { style: rowStyle },
          h(
            "div",
            null,
            h("div", { style: { fontSize: "13px", fontWeight: 500 } }, t("restartNow")),
            h("div", { style: { fontSize: "12px", opacity: 0.72 } }, t("restartNowHint")),
          ),
          h(
            "button",
            {
              type: "button",
              disabled: busy,
              onClick: () => { setRestartError(null); setUnmanagedNote(null); setPhase(""); setConfirmOpen(true); },
              style: {
                padding: "6px 12px", borderRadius: "8px", fontSize: "12px", fontWeight: 600,
                cursor: busy ? "wait" : "pointer", border: "1px solid transparent",
                background: RED, color: "#1b1c1f",
              },
            },
            t("restartNow"),
          ),
        ),
        (restartError || unmanagedNote) && h(
          "div",
          { style: { fontSize: "12px", color: restartError ? RED : "inherit", opacity: restartError ? 1 : 0.8 } },
          restartError || unmanagedNote,
        ),
      ),
      confirmOpen && h(RestartConfirmModal, {
        t, busy, phase, error: restartError, unmanagedNote,
        onNo: () => { if (!busy) { cancelRef.current = true; setConfirmOpen(false); setRestartError(null); setUnmanagedNote(null); } },
        onYes: confirmRestart,
        onClose: () => { if (!busy) { cancelRef.current = true; setConfirmOpen(false); } },
      }),
    );
  }

  function createSupervisorController(ctx, connection, t) {
    let settings = { restartButton: false };
    let statusCache = null;
    const listeners = new Set();
    let footerFork = null;
    let mountGeneration = 0;

    const notify = () => {
      for (const fn of listeners) { try { fn(settings); } catch {} }
    };

    const syncFooterFork = () => {
      const gen = ++mountGeneration;
      const shouldMount = settings.restartButton === true;
      const existing = footerFork;
      if (shouldMount && !existing) {
        try {
          const fork = ctx.plugin({
            name: "spig-dsh-supervisor:client:restart-button",
            inject: ["slots"],
            apply: (slotCtx) => {
              slotCtx.slots.inject("sidebar.footer.action", () => slotCtx.slots.register({
                name: "sidebar.footer.action",
                id: "spig-supervisor-restart",
                order: 10000,
                inject: () => ({ controller: api, connection, t }),
              }, RestartFooterButton));
            },
          });
          if (gen !== mountGeneration) {
            try { fork.dispose?.(); } catch {}
            return;
          }
          footerFork = fork;
        } catch (err) {
          console.warn("[spig-dsh-supervisor] failed to mount footer restart button", err);
        }
      } else if (!shouldMount && existing) {
        footerFork = null;
        try { existing.dispose?.(); } catch {}
      }
    };

    let statusInFlight = null;

    const refreshStatus = async () => {
      if (statusInFlight) return statusInFlight;
      statusInFlight = (async () => {
        const res = await connection.rpc.call("/api", "spig-supervisor.status", {});
        if (res && res.ok) {
          statusCache = res.value ?? null;
          return statusCache;
        }
        throw new Error(res?.error?.message ?? "Failed to load supervisor status");
      })().finally(() => { statusInFlight = null; });
      return statusInFlight;
    };

    const setStatus = (next) => {
      statusCache = next ?? null;
    };

    const refresh = async () => {
      const res = await connection.rpc.call("/api", "spig-supervisor.get", {});
      if (res && res.ok && res.value?.settings) {
        settings = { restartButton: res.value.settings.restartButton === true };
        syncFooterFork();
        notify();
      } else if (res && !res.ok) {
        throw new Error(res.error?.message ?? "Failed to load supervisor settings");
      }
      return settings;
    };

    const update = async (restartButton) => {
      const res = await connection.rpc.call("/api", "spig-supervisor.update", { restartButton });
      if (!res || !res.ok) throw new Error(res?.error?.message ?? "Failed to update supervisor settings");
      settings = { restartButton: res.value.settings.restartButton === true };
      syncFooterFork();
      notify();
      return settings;
    };

    const disposeAll = () => {
      mountGeneration += 1;
      if (footerFork) {
        const fork = footerFork;
        footerFork = null;
        try { fork.dispose?.(); } catch {}
      }
    };

    const api = {
      getSettings: () => settings,
      getStatus: () => statusCache,
      setStatus,
      subscribe: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
      refresh,
      refreshStatus,
      update,
      disposeAll,
    };
    return api;
  }

  const name = "spig-dsh-supervisor";
  const inject = ["slots", "connection", "locale"];

  function mountSupervisor(ctx, connection) {
    ctx.effect(() => ctx.locale.register(NS, LOCALES), "spig-dsh-supervisor: locales");
    ensureSupervisorStyle();
    const t = ctx.locale.bind(NS);
    const controller = createSupervisorController(ctx, connection, t);

    ctx.effect(() => () => controller.disposeAll(), "spig-dsh-supervisor: footer fork");

    ctx.slots.inject("settings.section", () => ctx.slots.register({
      name: "settings.section",
      id: "spig-supervisor",
      order: 86,
      label: () => t("nav"),
      inject: () => ({ controller, connection, t }),
    }, SupervisorPage));

    controller.refresh().catch((err) => {
      console.warn("[spig-dsh-supervisor] initial load failed:", err);
    });
    controller.refreshStatus().catch(() => {});
    return controller;
  }

  function apply(ctx) {
    mountSupervisor(ctx, ctx.get("connection"));
  }

  return { name, inject, apply, mountSupervisor, createSupervisorClientController: createSupervisorController, createRestartRunner, SUPERVISOR_SETTINGS_NS: NS };
}
