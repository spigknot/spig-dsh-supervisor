/**
 * Spig DSH Supervisor — Client component.
 * Bundled into `lib/client.js` by `scripts/build.mjs`.
 *
 * Owns: Settings → Supervisor page (status/install/bind/toggle/restart-now)
 * and the red restart button in the sidebar footer slot.
 * Ordinary UI mounts through Cordis slots. Once restart is requested, the
 * tab owns a temporary recovery surface independent of the Cordis tree.
 */
function createSupervisorClient(require) {
  const React = require("react");
  const h = React.createElement;
  const { useState, useEffect, useCallback, useRef } = React;

  const NS = "settings.spigSupervisor";
  const RED = "#ff0000";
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
      restartButtonHint: "Shows a red restart button in the sidebar footer with confirmation before restarting the supervised DSH.",
      restartNow: "Restart now",
      restartNowHint: "Works even with the footer button hidden. Asks for confirmation first.",
      restartConfirmTitle: "Restart the harness?",
      restartConfirmHint: "The supervised DSH will briefly go offline. Keep this tab open so it can reopen automatically.",
      restartConfirmNo: "No",
      restartConfirmYes: "Yes, restart",
      restartRestarting: "Requesting a restart…",
      restartWaiting: "Waiting for DSH to come back…",
      restartUnconfirmed: "Restart request not confirmed. Checking whether DSH comes back…",
      restartManual: "Open DSH manually",
      restartJoining: "Another restart is already running — following it…",
      restartOpening: "Opening the DSH interface…",
      restartAlreadyUp: "The harness is already back — no reload needed.",
      restartFailed: "DSH did not confirm its return in time. You can try opening the page without restarting the server again.",
      restartUnmanaged: "This host is not supervisor-managed; reloading the page instead.",
      restartDoNotClose: "Don't close this page — it reloads automatically. Don't start another restart meanwhile.",
      restartProtocolMissing: "The proxy in use does not support safe restart. Update the staged runtime and restart the wrapper from its maintenance route.",
      restartInProgress: "Restart already in progress…",
      restartOfflineError: "DSH proxy/host appears offline and no restart was requested.",
      cancel: "Cancel",
      versionsTitle: "Versions",
      versionsRecheck: "Check again",
      versionsChecking: "Checking for updates...",
      versionsLatest: "Up to date",
      versionsAvailable: "Update available: v{version}",
      versionsPublished: "Published {date}",
      versionsCheckedAt: "Checked at {time}",
      versionsNewerCount: "{count} newer",
      versionsCollapse: "Hide",
      versionsInstalledTag: "Installed",
      versionsPrereleaseTag: "Pre-release",
      versionsViewRelease: "Release",
      versionsFailedNetwork: "Could not reach GitHub",
      versionsFailedRateLimit: "GitHub rate limit reached",
      versionsFailedOther: "Update check failed",
      versionsRetry: "Retry",
      versionsSourceLabel: "Source: GitHub",
      versionsInstall: "Install",
      versionsInstalling: "Installing v{version}...",
      versionsConfirmTitle: "Install v{version}?",
      versionsConfirmBody: "Replace v{from} with v{to} from GitHub Releases. A DSH restart is recommended afterward so all changes take effect cleanly.",
      versionsConfirmLinkWarning: "Current installation uses a local development link (link:). Installing will replace it with the published release package.",
      versionsConfirmAction: "Confirm install",
      versionsInstalledRebootTitle: "v{version} installed — restart DSH",
      versionsInstalledRebootBody: "Restart DeepSeek Harness to ensure all supervisor and UI changes take full effect. Launcher updates also apply on the next logon or supervisor restart.",
      versionsInstallFailed: "Failed to install v{version}",
      versionsInstallRestored: "The previous version (v{from}) was restored.",
      versionsNoTarball: "No .tgz attached",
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
      restartButtonHint: "Exibe o botão vermelho ⟳ no rodapé da barra lateral com confirmação antes de reiniciar o DSH supervisionado.",
      restartNow: "Reiniciar agora",
      restartNowHint: "Funciona mesmo com o botão do rodapé oculto. Pede confirmação antes.",
      restartConfirmTitle: "Reiniciar o harness?",
      restartConfirmHint: "O DSH supervisionado ficará indisponível por um momento. Mantenha esta aba aberta: ela voltará automaticamente.",
      restartConfirmNo: "Não",
      restartConfirmYes: "Sim, reiniciar",
      restartRestarting: "Solicitando o reinício…",
      restartWaiting: "Aguardando o DSH voltar…",
      restartUnconfirmed: "Pedido não confirmado. Verificando se o DSH volta…",
      restartManual: "Abrir o DSH manualmente",
      restartJoining: "Outro reinício já está em curso — acompanhando…",
      restartOpening: "Abrindo a interface do DSH…",
      restartAlreadyUp: "O harness já voltou — sem necessidade de recarregar.",
      restartFailed: "O DSH não confirmou o retorno a tempo. Você pode tentar abrir a página sem reiniciar o servidor de novo.",
      restartUnmanaged: "Este host não é gerenciado pelo supervisor; recarregando a página.",
      restartDoNotClose: "Não feche esta página — ela recarrega sozinha. Não inicie outro reinício nesse meio-tempo.",
      restartProtocolMissing: "O proxy em execução não suporta o retorno seguro. Atualize o runtime e reinicie o wrapper pela rota de manutenção.",
      restartInProgress: "Reinício já em andamento…",
      restartOfflineError: "O proxy/host do DSH parece offline e nenhum reinício foi pedido.",
      cancel: "Cancelar",
      versionsTitle: "Versões",
      versionsRecheck: "Verificar novamente",
      versionsChecking: "Verificando atualizações...",
      versionsLatest: "Atualizado",
      versionsAvailable: "Atualização disponível: v{version}",
      versionsPublished: "Publicado em {date}",
      versionsCheckedAt: "Verificado às {time}",
      versionsNewerCount: "{count} mais recente(s)",
      versionsCollapse: "Ocultar",
      versionsInstalledTag: "Instalada",
      versionsPrereleaseTag: "Pré-lançamento",
      versionsViewRelease: "Release",
      versionsFailedNetwork: "Não foi possível conectar ao GitHub",
      versionsFailedRateLimit: "Limite de requisições do GitHub atingido",
      versionsFailedOther: "Falha ao verificar atualizações",
      versionsRetry: "Tentar novamente",
      versionsSourceLabel: "Fonte: GitHub",
      versionsInstall: "Instalar",
      versionsInstalling: "Instalando v{version}...",
      versionsConfirmTitle: "Instalar v{version}?",
      versionsConfirmBody: "Substituir v{from} por v{to} via GitHub Releases. É recomendado reiniciar o DSH após a instalação para garantir que tudo entre em vigor.",
      versionsConfirmLinkWarning: "A instalação atual usa um link local de desenvolvimento (link:). Instalar vai substituí-lo pelo pacote publicado da release.",
      versionsConfirmAction: "Confirmar instalação",
      versionsInstalledRebootTitle: "v{version} instalada — reinicie o DSH",
      versionsInstalledRebootBody: "Reinicie o DeepSeek Harness para garantir que todas as alterações do supervisor e da interface entrem em vigor. Alterações no launcher também aplicam no próximo logon ou reinício do supervisor.",
      versionsInstallFailed: "Falha ao instalar v{version}",
      versionsInstallRestored: "A versão anterior (v{from}) foi restaurada.",
      versionsNoTarball: "Sem .tgz anexado",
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

  const ATTEMPT_KEY = "spig-dsh-supervisor.restart.v1";
  const GENERATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
  let tabRestart = false;

  function readAttempt(store) {
    try {
      const record = JSON.parse(store?.getItem(ATTEMPT_KEY));
      if (GENERATION_ID.test(record?.id) && GENERATION_ID.test(record?.generation) && Number.isFinite(record?.expires)) return record;
    } catch {}
    return null;
  }

  function clearAttempt(store, id) {
    try { if (readAttempt(store)?.id === id) store.removeItem(ATTEMPT_KEY); } catch {}
  }

  function showRestartSurface(t) {
    const el = document.createElement("section");
    el.setAttribute("aria-label", "DSH restart");
    el.style.cssText = "position:fixed;inset:0;z-index:2147483647;display:flex;align-items:flex-end;box-sizing:border-box;padding:clamp(12px,3vw,24px);background:var(--dsw-alias-bg-base,Canvas);color:var(--dsw-alias-label-primary,CanvasText);font:14px system-ui";
    const card = document.createElement("div");
    card.style.cssText = "box-sizing:border-box;width:min(100%,340px);padding:16px;border-radius:16px;border:1px solid var(--dsw-alias-border-l1,GrayText);background:var(--dsw-alias-bg-layer-1,Canvas);box-shadow:0 14px 36px #0003;overflow-wrap:anywhere";
    const heading = document.createElement("div");
    heading.style.cssText = "display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:.02em";
    const spinner = document.createElement("span");
    spinner.setAttribute("aria-hidden", "true");
    spinner.style.cssText = "width:16px;height:16px;border:2px solid var(--dsw-alias-border-l2,GrayText);border-top-color:var(--dsw-alias-brand-primary,LinkText);border-radius:100%;box-sizing:border-box";
    const label = document.createElement("span");
    label.textContent = "DeepSeek Harness";
    heading.append(spinner, label);
    const msg = document.createElement("p");
    msg.setAttribute("role", "status");
    msg.style.cssText = "margin:8px 0;color:var(--dsw-alias-label-secondary,CanvasText)";
    const track = document.createElement("div");
    track.setAttribute("aria-hidden", "true");
    track.style.cssText = "margin-top:12px;height:3px;border-radius:8px;overflow:hidden;background:var(--dsw-alias-bg-layer-2,GrayText)";
    const bar = document.createElement("div");
    bar.style.cssText = "height:100%;width:34%;border-radius:inherit;background:var(--dsw-alias-brand-primary,LinkText)";
    track.append(bar);
    const link = document.createElement("a");
    link.href = "/";
    link.textContent = t("restartManual");
    link.style.color = "var(--dsw-alias-brand-primary,LinkText)";
    link.hidden = true;
    card.append(heading, msg, track, link);
    el.append(card);
    document.body.append(el);
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let animations = [];
    let failed = false;
    function motion() {
      animations.forEach(animation => animation.cancel());
      animations = media.matches || failed ? [] : [
        spinner.animate([{ transform: "rotate(0deg)" }, { transform: "rotate(360deg)" }], { duration: 1000, iterations: Infinity }),
        bar.animate([{ transform: "translateX(-100%)" }, { transform: "translateX(300%)" }], { duration: 1650, iterations: Infinity, easing: "ease-in-out" }),
      ];
    }
    motion();
    media.addEventListener("change", motion);
    return {
      update(text, terminal = false) {
        msg.textContent = text;
        if (terminal && !failed) { failed = true; spinner.hidden = track.hidden = true; link.hidden = false; motion(); }
      },
      close() { media.removeEventListener("change", motion); animations.forEach(a => a.cancel()); el.remove(); },
    };
  }

  function createRestartRunner({ connection, t, onPhase, onError, onDone, storage, nowMs, wait = sleep, surface = showRestartSurface }) {
    const now = nowMs ?? Date.now;
    let inFlight = false;
    async function proxyState() {
      try {
        const res = await fetch("/__dsh_restart_status", { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(4000) });
        const state = res.ok && await res.json();
        if (state?.protocol === 1 && GENERATION_ID.test(state.generation)) return state;
      } catch {}
      return null;
    }
    async function run() {
      if (tabRestart) return { started: false, reason: t("restartInProgress") };
      tabRestart = inFlight = true;
      const store = storage === undefined ? storageGetWindow() : storage;
      let record = readAttempt(store);
      let view;
      let navigating = false;
      let waiting = "restartJoining";
      const phase = (key, failure = false) => {
        const text = t(key);
        view?.update(text, failure);
        if (!failure) onPhase(text);
      };
      const trace = stage => console.info("[supervisor/restart]", record?.id, record?.generation, stage);
      try {
        if (!record || record.expires <= now()) {
          record = null;
          const baseline = await proxyState();
          if (!baseline?.ready) {
            // A directly connected (unmanaged) DSH may safely report its mode;
            // only the supervised bridge requires the versioned handoff.
            const url = new URL(window.location.href);
            if (url.port !== "3080") {
              const status = await connection.rpc.call("/api", "spig-supervisor.querySupervisor", {});
              if (status?.ok && status.value?.managed === false) {
                onDone({ unmanaged: true });
                return { started: true, mode: "unmanaged" };
              }
            }
            throw new Error(t("restartProtocolMissing"));
          }
          const hex = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, "0")).join("");
          record = { id: hex.replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5"), generation: baseline.generation, expires: now() + RESTART_MARKER_TTL_MS };
          // Another tab can have claimed the restart during our preflight.
          const concurrent = readAttempt(store);
          if (!concurrent || concurrent.expires <= now()) {
            try { store?.setItem(ATTEMPT_KEY, JSON.stringify(record)); } catch {}
            view = surface(t);
            phase("restartRestarting");
            trace("request");
            let timeout;
            const timeoutToken = Symbol();
            let result;
            try {
              result = await Promise.race([
                connection.rpc.call("/api", "spig-supervisor.restart", { attemptId: record.id }),
                new Promise(resolve => { timeout = setTimeout(() => resolve(timeoutToken), 10000); }),
              ]);
            } catch { result = timeoutToken; }
            finally { clearTimeout(timeout); }
            if (result === timeoutToken) { waiting = "restartUnconfirmed"; trace("rpc-unconfirmed"); }
            else if (result?.ok && result.value?.mode === "supervisor") { waiting = "restartWaiting"; trace("rpc-accepted"); }
            else if (result?.ok && result.value?.mode === "unmanaged") {
              view.close();
              onDone({ unmanaged: true, detail: result.value.supervisor?.reason });
              return { started: true, mode: "unmanaged" };
            } else throw new Error(result?.error?.message || t("restartFailed"));
          } else record = concurrent;
        }
        view ??= surface(t);
        phase(waiting);
        while (now() < record.expires) {
          const state = await proxyState();
          if (state?.ready && state.generation !== record.generation) {
            const current = new URL(window.location.href);
            const target = new URL("/", current.origin);
            target.search = current.search;
            target.hash = current.hash;
            target.searchParams.set("_dsh_resume", `${record.id}.${state.generation}.0`);
            phase("restartOpening");
            trace("navigate:" + state.generation);
            window.location.replace(target.href);
            navigating = true;
            return { started: true, mode: "supervisor" };
          }
          await wait(1500);
        }
        throw new Error(t("restartFailed"));
      } catch (err) {
        trace("terminal");
        if (view) view.update(err.message, true);
        onError(err.message);
        return { started: false, reason: err.message };
      } finally {
        if (!navigating) {
          if (record) clearAttempt(store, record.id);
          tabRestart = inFlight = false;
        }
      }
    }
    return { run, get inFlight() { return inFlight; } };
  }

  function storageGetWindow() {
    try { return window.localStorage; } catch { return null; }
  }

  function RestartReady({ connection }) {
    useEffect(() => {
      const commit = window.__spigRestartReady;
      if (typeof commit !== "function") return;
      let disposed = false;
      // This effect runs only after the shell slot is committed. Require a
      // successful business RPC on the new connection before exposing it.
      connection.rpc.call("/api", "spig-supervisor.get", {}).then(result => {
        if (!disposed && result?.ok) commit();
      }).catch(() => {});
      return () => { disposed = true; };
    }, [connection]);
    return null;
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
        onDone: ({ unmanaged, detail, alreadyUp }) => {
          if (cancelRef.current) return;
          if (alreadyUp) {
            setUnmanagedNote(t("restartAlreadyUp"));
            setBusy(false);
            return;
          }
          if (unmanaged) {
            setUnmanagedNote(detail ? `${t("restartUnmanaged")} [${detail}]` : t("restartUnmanaged"));
            setBusy(false);
            setTimeout(() => { if (!cancelRef.current) window.location.reload(); }, 2500);
            return;
          }

        },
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
        onDone: ({ unmanaged, detail, alreadyUp }) => {
          if (cancelRef.current) return;
          if (alreadyUp) {
            setUnmanagedNote(t("restartAlreadyUp"));
            setBusy(false);
            return;
          }
          if (unmanaged) {
            setUnmanagedNote(detail ? `${t("restartUnmanaged")} [${detail}]` : t("restartUnmanaged"));
            setBusy(false);
            setTimeout(() => { if (!cancelRef.current) window.location.reload(); }, 2500);
            return;
          }

        },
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

  function fmtTemplate(template, vars) {
    return String(template).replace(/\{(\w+)\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{${k}}`));
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatDay(ts) {
    if (typeof ts !== "number" || !Number.isFinite(ts)) return null;
    const d = new Date(ts);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function formatTime(ts) {
    if (typeof ts !== "number" || !Number.isFinite(ts)) return "--:--";
    const d = new Date(ts);
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }

  function SpigSupervisorVersionsSection({ subject, controller, connection, t }) {
    if (subject?.kind !== "bundle" || subject?.pkg?.name !== "spig-dsh-supervisor") return null;
    const [state, setState] = useState({ phase: "idle", data: null });
    const [expanded, setExpanded] = useState(false);
    const [confirmEntry, setConfirmEntry] = useState(null);
    const [installState, setInstallState] = useState({ phase: "idle", version: null, result: null, error: null });
    const [restartConfirmOpen, setRestartConfirmOpen] = useState(false);
    const [restartBusy, setRestartBusy] = useState(false);
    const [restartPhase, setRestartPhase] = useState("");
    const [restartError, setRestartError] = useState(null);
    const [restartNote, setRestartNote] = useState(null);
    const mountedRef = useRef(true);
    const restartCancelRef = useRef(false);

    useEffect(() => {
      mountedRef.current = true;
      return () => {
        mountedRef.current = false;
        restartCancelRef.current = true;
      };
    }, []);

    const runCheck = useCallback(async (force) => {
      setState((prev) => ({ phase: "checking", data: prev.data }));
      try {
        const data = await controller.checkVersions({ force });
        if (mountedRef.current) setState({ phase: "done", data });
      } catch (err) {
        if (mountedRef.current) {
          setState({
            phase: "done",
            data: {
              status: "refused",
              installed: subject.pkg?.version ?? "0.0.0",
              checkedAt: Date.now(),
              problem: "unknown",
              reason: err instanceof Error ? err.message : String(err),
            },
          });
        }
      }
    }, [controller, subject.pkg?.version]);

    useEffect(() => {
      void runCheck(false);
    }, [runCheck]);

    const handleConfirmInstall = useCallback(async () => {
      const target = confirmEntry;
      if (!target || installState.phase === "installing") return;
      setConfirmEntry(null);
      setInstallState({ phase: "installing", version: target.version, result: null, error: null });
      try {
        const res = await controller.installVersion(target.version);
        if (mountedRef.current) {
          setInstallState({ phase: "done", version: target.version, result: res, error: null });
          void runCheck(true);
        }
      } catch (err) {
        if (mountedRef.current) {
          setInstallState({
            phase: "error",
            version: target.version,
            result: null,
            error: {
              message: err instanceof Error ? err.message : String(err),
              restored: Boolean(err?.details?.restored),
              from: err?.details?.from ?? state.data?.installed ?? subject.pkg?.version ?? "0.0.0",
            },
          });
        }
      }
    }, [confirmEntry, controller, installState.phase, runCheck, state.data?.installed, subject.pkg?.version]);

    const confirmRestart = useCallback(async () => {
      restartCancelRef.current = false;
      setRestartBusy(true);
      setRestartError(null);
      setRestartNote(null);
      const runner = createRestartRunner({
        connection, t,
        onPhase: (p) => { if (!restartCancelRef.current) setRestartPhase(p); },
        onError: (m) => { if (!restartCancelRef.current) setRestartError(m); },
        onDone: ({ unmanaged, detail, alreadyUp }) => {
          if (restartCancelRef.current) return;
          if (alreadyUp) {
            setRestartNote(t("restartAlreadyUp"));
            setRestartBusy(false);
            return;
          }
          if (unmanaged) {
            setRestartNote(detail ? `${t("restartUnmanaged")} [${detail}]` : t("restartUnmanaged"));
            setRestartBusy(false);
            setTimeout(() => { if (!restartCancelRef.current) window.location.reload(); }, 2500);
          }
        },
      });
      await runner.run();
      if (!restartCancelRef.current) setRestartBusy(false);
    }, [connection, t]);

    const checking = state.phase === "idle" || state.phase === "checking";
    const installing = installState.phase === "installing";
    const data = state.data;
    const refused = !checking && data?.status === "refused" ? data : null;
    const listed = !checking && data?.status === "listed" ? data : null;
    const newer = listed?.versions ?? [];
    const latest = newer[0] ?? null;
    const pendingRestart = (installState.phase === "done" && installState.result)
      ? installState.result
      : (data?.pendingRestart ?? null);
    const isLocalLink = data?.installKind === "link" || String(subject.pkg?.source ?? "").startsWith("link:");
    const installedVersion = data?.installed ?? subject.pkg?.version ?? "0.0.0";

    let dotColor = "var(--dsh-text-muted, #94a3b8)";
    let summaryTitle = t("versionsChecking");
    let summarySub = null;
    if (installing) {
      dotColor = "var(--dsh-accent, #38bdf8)";
      summaryTitle = fmtTemplate(t("versionsInstalling"), { version: installState.version });
      summarySub = t("versionsSourceLabel");
    } else if (refused) {
      dotColor = "#ef4444";
      const key = refused.problem === "network"
        ? "versionsFailedNetwork"
        : refused.problem === "rate-limit"
          ? "versionsFailedRateLimit"
          : "versionsFailedOther";
      summaryTitle = t(key);
      summarySub = refused.reason || null;
    } else if (listed && latest) {
      dotColor = "var(--dsh-accent, #38bdf8)";
      summaryTitle = fmtTemplate(t("versionsAvailable"), { version: latest.version });
      const day = formatDay(latest.publishedAt);
      summarySub = day ? fmtTemplate(t("versionsPublished"), { date: day }) : t("versionsSourceLabel");
    } else if (listed) {
      dotColor = "#22c55e";
      summaryTitle = `${t("versionsLatest")} (v${listed.installed})`;
      summarySub = `${fmtTemplate(t("versionsCheckedAt"), { time: formatTime(listed.checkedAt) })} · ${t("versionsSourceLabel")}`;
    }

    const installBtnStyle = (disabled) => ({
      padding: "4px 10px",
      borderRadius: "6px",
      border: "1px solid var(--dsh-accent, #38bdf8)",
      background: "var(--dsh-accent, #38bdf8)",
      color: "#0f172a",
      fontSize: "12px",
      fontWeight: 600,
      cursor: disabled ? "default" : "pointer",
      opacity: disabled ? 0.55 : 1,
      flexShrink: 0,
    });

    const outlineBtnStyle = (disabled) => ({
      padding: "4px 10px",
      borderRadius: "6px",
      border: "1px solid var(--dsh-border, rgba(148,163,184,0.3))",
      background: "transparent",
      color: "inherit",
      fontSize: "12px",
      cursor: disabled ? "default" : "pointer",
      opacity: disabled ? 0.6 : 1,
      flexShrink: 0,
    });

    return h(
      "section",
      {
        "data-spig-supervisor-versions": "",
        style: { display: "flex", flexDirection: "column", gap: "10px", maxWidth: "760px", marginTop: "4px" },
      },
      h("style", null, "section[data-plugin-versions] ~ section[data-spig-supervisor-versions], section[data-plugin-versions] ~ * section[data-spig-supervisor-versions] { display: none; }"),
      h(
        "div",
        { style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px" } },
        h("h4", { style: { margin: 0, fontSize: "14px", fontWeight: 600 } }, t("versionsTitle")),
        !refused && h(
          "button",
          {
            type: "button",
            disabled: checking || installing,
            onClick: () => void runCheck(true),
            style: outlineBtnStyle(checking || installing),
          },
          t("versionsRecheck"),
        ),
      ),
      pendingRestart && h(
        "div",
        {
          role: "status",
          "data-spig-supervisor-reboot-notice": pendingRestart.to ?? "",
          style: {
            padding: "10px 14px",
            borderRadius: "10px",
            border: "1px solid rgba(245,158,11,0.45)",
            background: "rgba(245,158,11,0.12)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "12px",
            fontSize: "12px",
          },
        },
        h(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 } },
          h("strong", { style: { fontSize: "13px" } }, fmtTemplate(t("versionsInstalledRebootTitle"), { version: pendingRestart.to })),
          h("span", { style: { opacity: 0.9 } }, t("versionsInstalledRebootBody")),
        ),
        h(
          "button",
          {
            type: "button",
            "data-spig-supervisor-reboot-btn": "1",
            disabled: restartBusy,
            onClick: () => { setRestartError(null); setRestartNote(null); setRestartPhase(""); setRestartConfirmOpen(true); },
            style: {
              padding: "6px 12px", borderRadius: "8px", fontSize: "12px", fontWeight: 600,
              cursor: restartBusy ? "wait" : "pointer", border: "1px solid transparent",
              background: RED, color: "#1b1c1f", flexShrink: 0,
            },
          },
          t("restartNow"),
        ),
      ),
      installState.phase === "error" && installState.error && h(
        "div",
        {
          role: "alert",
          "data-spig-supervisor-install-error": "",
          style: {
            padding: "10px 14px",
            borderRadius: "10px",
            border: "1px solid rgba(239,68,68,0.45)",
            background: "rgba(239,68,68,0.1)",
            display: "flex",
            flexDirection: "column",
            gap: "4px",
            fontSize: "12px",
          },
        },
        h("strong", { style: { fontSize: "13px" } }, fmtTemplate(t("versionsInstallFailed"), { version: installState.version })),
        h("span", null, installState.error.message),
        installState.error.restored && h("span", { style: { opacity: 0.85 } }, fmtTemplate(t("versionsInstallRestored"), { from: installState.error.from })),
      ),
      h(
        "div",
        {
          style: {
            borderRadius: "10px",
            border: "1px solid var(--dsh-border, rgba(148,163,184,0.22))",
            background: "var(--dsh-surface, rgba(15,23,42,0.04))",
            overflow: "hidden",
          },
        },
        h(
          "div",
          {
            role: "status",
            style: {
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
              padding: "12px 14px",
            },
          },
          h(
            "div",
            { style: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0 } },
            h("span", {
              "aria-hidden": "true",
              style: {
                width: "8px",
                height: "8px",
                borderRadius: "50%",
                background: dotColor,
                flexShrink: 0,
              },
            }),
            h(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 } },
              h("span", { style: { fontSize: "13px", fontWeight: 500 } }, summaryTitle),
              summarySub && h("span", { style: { fontSize: "12px", opacity: 0.7 } }, summarySub),
            ),
          ),
          refused
            ? h("button", { type: "button", onClick: () => void runCheck(true), style: outlineBtnStyle(false) }, t("versionsRetry"))
            : newer.length > 0 && h(
              "span",
              { style: { display: "inline-flex", alignItems: "center", gap: "8px", flexShrink: 0 } },
              latest?.assetUrl && pendingRestart?.to !== latest.version && h(
                "button",
                {
                  type: "button",
                  "data-spig-supervisor-install-latest": latest.version,
                  disabled: installing,
                  onClick: () => setConfirmEntry(latest),
                  style: installBtnStyle(installing),
                },
                t("versionsInstall"),
              ),
              h(
                "button",
                {
                  type: "button",
                  "aria-expanded": expanded,
                  onClick: () => setExpanded((v) => !v),
                  style: outlineBtnStyle(false),
                },
                expanded ? t("versionsCollapse") : fmtTemplate(t("versionsNewerCount"), { count: newer.length }),
              ),
            ),
        ),
        confirmEntry && !installing && h(
          "div",
          {
            "data-spig-supervisor-install-confirm": confirmEntry.version,
            style: {
              padding: "10px 14px",
              borderTop: "1px solid var(--dsh-border, rgba(148,163,184,0.16))",
              background: "rgba(56,189,248,0.06)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              fontSize: "12px",
            },
          },
          h("strong", null, fmtTemplate(t("versionsConfirmTitle"), { version: confirmEntry.version })),
          h("span", { style: { opacity: 0.85 } }, fmtTemplate(t("versionsConfirmBody"), { from: installedVersion, to: confirmEntry.version })),
          isLocalLink && h("span", { style: { color: "#f59e0b" } }, t("versionsConfirmLinkWarning")),
          h(
            "div",
            { style: { display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "8px" } },
            h("button", { type: "button", onClick: () => setConfirmEntry(null), style: outlineBtnStyle(false) }, t("cancel")),
            h("button", { type: "button", "data-spig-supervisor-install-confirm-btn": confirmEntry.version, onClick: () => void handleConfirmInstall(), style: installBtnStyle(false) }, t("versionsConfirmAction")),
          ),
        ),
        expanded && listed && newer.length > 0 && h(
          "ul",
          {
            style: {
              listStyle: "none",
              margin: 0,
              padding: "0 14px 10px",
              borderTop: "1px solid var(--dsh-border, rgba(148,163,184,0.16))",
              display: "flex",
              flexDirection: "column",
              gap: "6px",
            },
          },
          ...newer.map((entry) => h(
            "li",
            {
              key: entry.version,
              "data-spig-supervisor-version": entry.version,
              style: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", paddingTop: "8px", fontSize: "12px" },
            },
            h(
              "span",
              { style: { display: "inline-flex", alignItems: "center", gap: "6px" } },
              h("strong", null, `v${entry.version}`),
              entry.prerelease && h("span", { style: { fontSize: "11px", opacity: 0.75, padding: "1px 6px", borderRadius: "999px", border: "1px solid var(--dsh-border, rgba(148,163,184,0.3))" } }, t("versionsPrereleaseTag")),
            ),
            h(
              "span",
              { style: { display: "inline-flex", alignItems: "center", gap: "10px" } },
              formatDay(entry.publishedAt) && h("span", { style: { opacity: 0.65 } }, formatDay(entry.publishedAt)),
              entry.url && h("a", { href: entry.url, target: "_blank", rel: "noreferrer", style: { color: "var(--dsh-accent, #38bdf8)", textDecoration: "none" } }, t("versionsViewRelease")),
              entry.assetUrl
                ? h(
                  "button",
                  {
                    type: "button",
                    "data-spig-supervisor-install-version": entry.version,
                    disabled: installing || pendingRestart?.to === entry.version,
                    onClick: () => setConfirmEntry(entry),
                    style: installBtnStyle(installing || pendingRestart?.to === entry.version),
                  },
                  t("versionsInstall"),
                )
                : h("span", { style: { opacity: 0.55, fontSize: "11px" } }, t("versionsNoTarball")),
            ),
          )),
          h(
            "li",
            {
              key: `installed:${listed.installed}`,
              style: { display: "flex", alignItems: "center", gap: "6px", paddingTop: "8px", fontSize: "12px", opacity: 0.75 },
            },
            h("span", null, `v${listed.installed}`),
            h("span", { style: { fontSize: "11px", padding: "1px 6px", borderRadius: "999px", background: "rgba(148,163,184,0.16)" } }, t("versionsInstalledTag")),
          ),
        ),
      ),
      restartConfirmOpen && h(RestartConfirmModal, {
        t, busy: restartBusy, phase: restartPhase, error: restartError, unmanagedNote: restartNote,
        onNo: () => { if (!restartBusy) { restartCancelRef.current = true; setRestartConfirmOpen(false); setRestartError(null); setRestartNote(null); } },
        onYes: confirmRestart,
        onClose: () => { if (!restartBusy) { restartCancelRef.current = true; setRestartConfirmOpen(false); } },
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

    const checkVersions = async ({ force = false } = {}) => {
      const res = await connection.rpc.call("/api", "spig-supervisor.checkVersions", { force: Boolean(force) });
      if (!res || !res.ok) throw new Error(res?.error?.message ?? "Failed to check versions");
      return res.value;
    };

    const installVersion = async (version) => {
      const res = await connection.rpc.call("/api", "spig-supervisor.installVersion", { version: String(version) });
      if (!res || !res.ok) {
        const err = new Error(res?.error?.message ?? "Failed to install version");
        err.code = res?.error?.code;
        err.details = res?.error?.details ?? {};
        throw err;
      }
      return res.value;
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
      checkVersions,
      installVersion,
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

    ctx.slots.inject("plugins.detail.section", () => ctx.slots.register({
      name: "plugins.detail.section",
      id: "spig-dsh-supervisor-versions",
      order: 10,
      inject: () => ({ controller, connection, t }),
    }, SpigSupervisorVersionsSection));

    ctx.slots.inject("shell.overlay", () => ctx.slots.register({
      name: "shell.overlay", id: "spig-supervisor-restart-ready", inject: () => ({ connection }),
    }, RestartReady));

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
