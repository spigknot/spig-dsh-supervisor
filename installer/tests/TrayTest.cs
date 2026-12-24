using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

internal static class TrayTest
{
    private static int passes;
    private static int failures;

    [STAThread]
    private static int Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Run("contrato Tray.Run e rejeições", Contrato);
        Run("icone DSH legivel", Icone);
        Run("parado oferece Iniciar e despacha Start", ParadoInicia);
        Run("rodando oferece Reiniciar e Parar", RodandoAcoes);
        Run("pausado oferece Retomar e Parar", PausadoAcoes);
        Run("desconhecido seguro e tenta novamente", DesconhecidoSeguroRetry);
        Run("atualizacao assincrona nao bloqueia a UI", AtualizacaoAssincrona);
        Run("falha do dispatch nao encerra e recupera", FalhaDispatchRecupera);
        Run("tray continua apos Stop", ContinuaAposStop);
        Run("abrir menu atualiza sem reconstruir aberto", AberturaMenuAtualiza);
        Run("encerra no evento shutdown", EncerraNoShutdown);
        Run("encerra no shutdown com status pendente", EncerraNoShutdownComStatusPendente);
        Console.WriteLine("TrayTest: " + passes + " ok, " + failures + " falhas");
        return failures == 0 ? 0 : 1;
    }

    private static void Run(string name, Action test)
    {
        try
        {
            test();
            passes++;
            Console.WriteLine("PASS " + name);
        }
        catch (Exception ex)
        {
            failures++;
            Console.WriteLine("FAIL " + name + ": " + ex.Message);
        }
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    private static void AssertThrows<T>(Action action, string message) where T : Exception
    {
        try { action(); }
        catch (T) { return; }
        catch (Exception ex) { throw new Exception(message + " (recebeu " + ex.GetType().Name + ")"); }
        throw new Exception(message + " (nenhuma exceção)");
    }

    private static int Read(ref int value)
    {
        return Interlocked.CompareExchange(ref value, 0, 0);
    }

    private static void Contrato()
    {
        Type type = typeof(Tray);
        Assert(type.IsClass && type.IsAbstract && type.IsSealed, "Tray deve ser classe estatica");
        Assert(!type.IsPublic && !type.IsNested, "Tray deve ser internal global");
        Assert(type.GetMethod("Main", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic) == null, "Tray nao pode ter Main");
        MethodInfo run = type.GetMethod("Run", BindingFlags.Static | BindingFlags.NonPublic, null,
            new Type[] { typeof(Func<string>), typeof(Action<string>), typeof(WaitHandle) }, null);
        Assert(run != null && run.ReturnType == typeof(void), "Run(Func<string>, Action<string>, WaitHandle) internal static void");
        Assert(Tray.DefaultRefreshIntervalMs == 60000, "polling ocioso deve ser 60s");
        Assert(Tray.DefaultUnknownRetryIntervalMs == 15000, "retry em falha/desconhecido deve ser 15s");

        using (ManualResetEvent never = new ManualResetEvent(false))
        {
            Action<string> dispatch = delegate { };
            Func<string> status = delegate { return "stopped"; };
            AssertThrows<ArgumentNullException>(delegate { Tray.Run(null, dispatch, never); }, "status nulo");
            AssertThrows<ArgumentNullException>(delegate { Tray.Run(status, null, never); }, "dispatch nulo");
            AssertThrows<ArgumentNullException>(delegate { Tray.Run(status, dispatch, null); }, "shutdown nulo");
        }

        Exception mtaError = null;
        using (ManualResetEvent never = new ManualResetEvent(false))
        {
            Thread mta = new Thread(delegate()
            {
                try { Tray.Run(delegate { return "stopped"; }, delegate { }, never); }
                catch (Exception ex) { mtaError = ex; }
            });
            mta.SetApartmentState(ApartmentState.MTA);
            mta.Start();
            Assert(mta.Join(3000), "thread MTA nao retornou");
            Assert(mtaError is InvalidOperationException, "Run deve exigir STA antes de criar a bandeja");
        }
    }

    private static void Icone()
    {
        using (Icon icon = Tray.CreateDshIcon())
        {
            Assert(icon != null, "icone ausente");
            Assert(icon.Width == 32 && icon.Height == 32, "icone deve ter 32x32");
            using (Bitmap bitmap = icon.ToBitmap())
            {
                int blue = 0;
                int white = 0;
                for (int y = 0; y < bitmap.Height; y++)
                {
                    for (int x = 0; x < bitmap.Width; x++)
                    {
                        Color c = bitmap.GetPixel(x, y);
                        if (c.A > 200 && c.B > 140 && c.B - c.R > 80) blue++;
                        if (c.A > 200 && c.R > 215 && c.G > 215 && c.B > 215) white++;
                    }
                }
                Assert(blue > 150, "fundo azul insuficiente: " + blue);
                Assert(white > 12, "texto claro insuficiente: " + white);
            }
        }
    }

    private static void ParadoInicia()
    {
        int dispatches = 0;
        string command = null;
        int dispatchThread = 0;
        int statusThread = 0;
        Func<string> status = delegate
        {
            Interlocked.Exchange(ref statusThread, Thread.CurrentThread.ManagedThreadId);
            return "stopped";
        };
        Action<string> dispatch = delegate(string cmd)
        {
            command = cmd;
            Interlocked.Exchange(ref dispatchThread, Thread.CurrentThread.ManagedThreadId);
            Interlocked.Increment(ref dispatches);
        };
        WithTray(status, dispatch, 60, 30, delegate(Scenario s)
        {
            int uiThread = s.Surface.UiThreadId;
            WaitForEnabledMenu(s, new string[] { "Iniciar" }, 3000);
            Assert(s.Surface.Visible, "icone deve estar visivel");
            Assert(s.Surface.Icon != null, "icone aplicado");
            Assert(s.Surface.ToolTip.IndexOf("DSH", StringComparison.Ordinal) >= 0, "tooltip contem DSH");
            Assert(Read(ref statusThread) != 0 && Read(ref statusThread) != uiThread, "status deve rodar fora da UI");
            s.Surface.Click("Iniciar");
            WaitFor(delegate { return Read(ref dispatches) == 1; }, 3000, "Start nao foi despachado");
            Assert(command == "Start", "comando Iniciar deve ser Start: " + command);
            Assert(Read(ref dispatchThread) != uiThread, "dispatch deve rodar fora da UI");
            WaitForEnabledMenu(s, new string[] { "Iniciar" }, 3000);
        });
        Assert(Read(ref dispatches) == 1, "uma unica chamada");
        Assert(command == "Start", "comando final Start");
    }

    private static void RodandoAcoes()
    {
        List<string> commands = new List<string>();
        int count = 0;
        Action<string> dispatch = delegate(string cmd)
        {
            lock (commands) commands.Add(cmd);
            Interlocked.Increment(ref count);
        };
        WithTray(delegate { return "running"; }, dispatch, 60, 30, delegate(Scenario s)
        {
            WaitForEnabledMenu(s, new string[] { "Reiniciar", "Parar" }, 3000);
            Assert(s.Surface.ToolTip.IndexOf("execu", StringComparison.OrdinalIgnoreCase) >= 0, "tooltip em execucao");
            s.Surface.Click("Reiniciar");
            WaitFor(delegate { return Read(ref count) == 1; }, 3000, "Restart nao despachado");
            WaitForEnabledMenu(s, new string[] { "Reiniciar", "Parar" }, 3000);
            s.Surface.Click("Parar");
            WaitFor(delegate { return Read(ref count) == 2; }, 3000, "Stop nao despachado");
            WaitForEnabledMenu(s, new string[] { "Reiniciar", "Parar" }, 3000);
        });
        lock (commands)
        {
            Assert(commands.Count == 2, "quantidade de comandos: " + commands.Count);
            Assert(commands[0] == "Restart", "primeiro comando: " + commands[0]);
            Assert(commands[1] == "Stop", "segundo comando: " + commands[1]);
        }
    }

    private static void PausadoAcoes()
    {
        List<string> commands = new List<string>();
        int count = 0;
        Action<string> dispatch = delegate(string cmd)
        {
            lock (commands) commands.Add(cmd);
            Interlocked.Increment(ref count);
        };
        WithTray(delegate { return "paused"; }, dispatch, 60, 30, delegate(Scenario s)
        {
            WaitForEnabledMenu(s, new string[] { "Retomar", "Parar" }, 3000);
            Assert(s.Surface.ToolTip.IndexOf("pausado", StringComparison.OrdinalIgnoreCase) >= 0, "tooltip pausado");
            s.Surface.Click("Retomar");
            WaitFor(delegate { return Read(ref count) == 1; }, 3000, "Retomar nao despachado");
            WaitForEnabledMenu(s, new string[] { "Retomar", "Parar" }, 3000);
            s.Surface.Click("Parar");
            WaitFor(delegate { return Read(ref count) == 2; }, 3000, "Parar nao despachado");
            WaitForEnabledMenu(s, new string[] { "Retomar", "Parar" }, 3000);
        });
        lock (commands)
        {
            Assert(commands.Count == 2, "quantidade de comandos: " + commands.Count);
            Assert(commands[0] == "Start", "Retomar deve enviar Start: " + commands[0]);
            Assert(commands[1] == "Stop", "Parar deve enviar Stop: " + commands[1]);
        }
    }

    private const string UnknownLabel = "Estado desconhecido — tentando novamente…";

    private static void AberturaMenuAtualiza()
    {
        object gate = new object();
        bool armed = false;
        int calls = 0;
        Func<string> status = delegate
        {
            Interlocked.Increment(ref calls);
            lock (gate) return armed ? "running" : "stopped";
        };
        WithTray(status, delegate { }, 60000, 15000, delegate(Scenario s)
        {
            WaitForEnabledMenu(s, new string[] { "Iniciar" }, 2500);
            int before = Read(ref calls);
            lock (gate) armed = true;
            s.Surface.Open();
            WaitFor(delegate { return Read(ref calls) > before; }, 2000, "abrir menu deve atualizar o status");
            WaitFor(delegate { return s.Surface.ToolTip.IndexOf("em execução", StringComparison.OrdinalIgnoreCase) >= 0; },
                2000, "status novo deve atualizar tooltip mesmo com menu aberto");
            Assert(SameLabels(s.Surface.MenuLabels(), new string[] { "Iniciar" }),
                "menu aberto nao deve ser reconstruido enquanto esta aberto");
            s.Surface.CloseMenu();
            WaitForEnabledMenu(s, new string[] { "Reiniciar", "Parar" }, 2000);
        });
    }

    private static void DesconhecidoSeguroRetry()
    {
        ManualResetEvent allowRecovery = new ManualResetEvent(false);
        int calls = 0;
        int dispatchCount = 0;
        Func<string> status = delegate
        {
            int n = Interlocked.Increment(ref calls);
            if (n == 1) return "garbage";
            if (n == 2) throw new InvalidOperationException("falha simulada de status");
            if (!allowRecovery.WaitOne(0)) return "ainda-desconhecido";
            return "stopped";
        };
        Action<string> dispatch = delegate { Interlocked.Increment(ref dispatchCount); };
        try
        {
            WithTray(status, dispatch, 80, 20, delegate(Scenario s)
            {
                WaitFor(delegate { return Read(ref calls) >= 2; }, 2000, "retry de status nao ocorreu");
                WaitForMenu(s, new string[] { UnknownLabel }, false, 2000);
                bool[] enabled = s.Surface.MenuEnabled();
                Assert(enabled.Length == 1 && !enabled[0], "menu desconhecido deve ficar desabilitado");
                Assert(s.Surface.TryClick(UnknownLabel), "placeholder desconhecido ausente");
                Assert(Read(ref dispatchCount) == 0, "desconhecido nao pode despachar comando");
                allowRecovery.Set();
                WaitForEnabledMenu(s, new string[] { "Iniciar" }, 3000);
                Assert(Read(ref calls) >= 3, "retry automatico nao consultou status de novo");
                Assert(Read(ref dispatchCount) == 0, "desconhecido nao pode enviar comando ao recuperar");
            });
        }
        finally
        {
            allowRecovery.Set();
            allowRecovery.Close();
        }
    }

    private static void AtualizacaoAssincrona()
    {
        ManualResetEvent entered = new ManualResetEvent(false);
        ManualResetEvent release = new ManualResetEvent(false);
        int statusThread = 0;
        Func<string> status = delegate
        {
            Interlocked.Exchange(ref statusThread, Thread.CurrentThread.ManagedThreadId);
            entered.Set();
            release.WaitOne(4000);
            return "stopped";
        };
        try
        {
            WithTray(status, delegate { }, 80, 40, delegate(Scenario s)
            {
                Assert(entered.WaitOne(2000), "status nao iniciou");
                Assert(Read(ref statusThread) != s.Surface.UiThreadId, "status nao pode rodar na thread da UI");
                string[] labels = s.Surface.MenuLabels();
                Assert(labels.Length == 1 && labels[0].IndexOf("desconhecido", StringComparison.OrdinalIgnoreCase) >= 0,
                    "enquanto status bloqueia, menu deve estar seguro");
                Assert(!s.Surface.MenuEnabled()[0], "sem acoes enquanto status pendente");
                release.Set();
                WaitForEnabledMenu(s, new string[] { "Iniciar" }, 3000);
            });
        }
        finally
        {
            release.Set();
            entered.Close();
            release.Close();
        }
    }

    private static void FalhaDispatchRecupera()
    {
        ManualResetEvent entered = new ManualResetEvent(false);
        ManualResetEvent release = new ManualResetEvent(false);
        int dispatchCount = 0;
        int dispatchThread = 0;
        Action<string> dispatch = delegate
        {
            Interlocked.Exchange(ref dispatchThread, Thread.CurrentThread.ManagedThreadId);
            entered.Set();
            release.WaitOne(3000);
            Interlocked.Increment(ref dispatchCount);
            throw new InvalidOperationException("falha simulada de dispatch");
        };
        try
        {
            WithTray(delegate { return "stopped"; }, dispatch, 70, 30, delegate(Scenario s)
            {
                WaitForEnabledMenu(s, new string[] { "Iniciar" }, 2500);
                s.Surface.Click("Iniciar");
                Assert(entered.WaitOne(2000), "dispatch nao iniciou");
                Assert(Read(ref dispatchThread) != s.Surface.UiThreadId, "dispatch nao pode rodar na thread da UI");
                WaitFor(delegate
                {
                    bool[] enabled = s.Surface.MenuEnabled();
                    return enabled.Length == 1 && !enabled[0];
                }, 1500, "menu deve ficar desabilitado durante o dispatch");
                Assert(s.Surface.MenuLabels()[0] == "Iniciar", "item deve continuar visivel durante o dispatch");
                release.Set();
                WaitFor(delegate { return Read(ref dispatchCount) == 1; }, 2000, "dispatch nao terminou");
                WaitForEnabledMenu(s, new string[] { "Iniciar" }, 3000);
                Assert(s.Surface.Visible, "tray deve continuar visivel apos erro de dispatch");
                string notice = s.Surface.LastError;
                Assert(!String.IsNullOrEmpty(notice), "falha de comando deve ser avisada na superficie");
                Assert(notice.IndexOf("comando", StringComparison.OrdinalIgnoreCase) >= 0, "aviso deve mencionar o comando");
                Assert(notice.IndexOf("falha simulada", StringComparison.OrdinalIgnoreCase) < 0, "aviso nao deve vazar o erro interno");
            });
        }
        finally
        {
            release.Set();
            entered.Close();
            release.Close();
        }
    }

    private static void ContinuaAposStop()
    {
        object gate = new object();
        string state = "running";
        int dispatches = 0;
        Func<string> status = delegate
        {
            lock (gate) return state;
        };
        Action<string> dispatch = delegate(string cmd)
        {
            lock (gate)
            {
                if (cmd == "Stop") state = "stopped";
                else if (cmd == "Start") state = "running";
            }
            Interlocked.Increment(ref dispatches);
        };
        WithTray(status, dispatch, 60, 30, delegate(Scenario s)
        {
            WaitForEnabledMenu(s, new string[] { "Reiniciar", "Parar" }, 2500);
            s.Surface.Click("Parar");
            WaitFor(delegate { return Read(ref dispatches) == 1; }, 2000, "Stop nao foi despachado");
            WaitForEnabledMenu(s, new string[] { "Iniciar" }, 3000);
            Assert(s.Surface.Visible, "tray deve continuar apos Stop");
            s.Surface.Click("Iniciar");
            WaitFor(delegate { return Read(ref dispatches) == 2; }, 2000, "Start nao foi despachado");
            WaitForEnabledMenu(s, new string[] { "Reiniciar", "Parar" }, 3000);
        });
    }

    private static void EncerraNoShutdown()
    {
        int dispatchCount = 0;
        Scenario s = StartScenario(delegate { return "stopped"; }, delegate { Interlocked.Increment(ref dispatchCount); }, 100, 50);
        try
        {
            WaitForEnabledMenu(s, new string[] { "Iniciar" }, 2500);
            s.Shutdown.Set();
            Assert(s.Exited.WaitOne(3000), "Tray.Run nao encerrou no evento shutdown");
            Assert(s.Thread.Join(1000), "thread do tray ainda ativa");
            Assert(s.Error == null, "Tray.Run lancou: " + (s.Error == null ? "" : s.Error.Message));
            Assert(s.Surface.Disposed, "superficie nao foi descartada no shutdown");
            Assert(!s.Surface.Visible, "icone deveria ser ocultado no shutdown");
            Assert(Read(ref dispatchCount) == 0, "shutdown nao pode despachar comando");
        }
        finally
        {
            s.Close();
        }
    }

    private static void EncerraNoShutdownComStatusPendente()
    {
        ManualResetEvent entered = new ManualResetEvent(false);
        ManualResetEvent release = new ManualResetEvent(false);
        Scenario s = StartScenario(delegate
        {
            entered.Set();
            release.WaitOne(5000);
            return "running";
        }, delegate { }, 100, 50);
        try
        {
            Assert(entered.WaitOne(2000), "status nao iniciou");
            s.Shutdown.Set();
            Assert(s.Exited.WaitOne(3000), "shutdown nao pode esperar o status pendente");
            Assert(s.Error == null, "Tray.Run lancou: " + (s.Error == null ? "" : s.Error.Message));
            Assert(s.Surface.Disposed, "superficie nao foi descartada");
        }
        finally
        {
            release.Set();
            entered.Close();
            release.Close();
            s.Close();
        }
    }

    private static void WithTray(Func<string> status, Action<string> dispatch, int refreshMs, int retryMs, Action<Scenario> body)
    {
        Scenario scenario = StartScenario(status, dispatch, refreshMs, retryMs);
        try { body(scenario); }
        finally { scenario.Close(); }
        if (scenario.Error != null)
            throw new Exception("Tray.Run falhou: " + scenario.Error.Message, scenario.Error);
    }

    private static Scenario StartScenario(Func<string> status, Action<string> dispatch, int refreshMs, int retryMs)
    {
        Scenario scenario = new Scenario();
        Tray.SurfaceFactory = delegate
        {
            scenario.Surface = new FakeSurface();
            scenario.SurfaceReady.Set();
            return scenario.Surface;
        };
        Tray.RefreshIntervalMs = refreshMs;
        Tray.UnknownRetryIntervalMs = retryMs;
        scenario.Thread = new Thread(delegate()
        {
            try { Tray.Run(status, dispatch, scenario.Shutdown); }
            catch (Exception ex) { scenario.Error = ex; }
            finally { scenario.Exited.Set(); }
        });
        scenario.Thread.SetApartmentState(ApartmentState.STA);
        scenario.Thread.IsBackground = true;
        scenario.Thread.Start();
        int signaled = WaitHandle.WaitAny(new WaitHandle[] { scenario.SurfaceReady, scenario.Exited }, 5000);
        if (signaled == WaitHandle.WaitTimeout)
        {
            scenario.Close();
            throw new Exception("Tray nao iniciou em 5s");
        }
        if (signaled == 1)
        {
            Exception error = scenario.Error;
            scenario.Close();
            throw new Exception(error == null ? "Tray encerrou antes de criar a superficie" : error.Message, error);
        }
        return scenario;
    }

    private static void WaitForMenu(Scenario s, string[] labels, bool requireEnabled, int timeoutMs)
    {
        string last = null;
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (DateTime.UtcNow < deadline)
        {
            string[] current = s.Surface.MenuLabels();
            bool[] enabled = s.Surface.MenuEnabled();
            last = string.Join(" | ", current);
            if (SameLabels(current, labels))
            {
                if (!requireEnabled) return;
                bool all = true;
                for (int i = 0; i < enabled.Length; i++) if (!enabled[i]) all = false;
                if (all) return;
            }
            Thread.Sleep(15);
        }
        throw new Exception("menu esperado [" + string.Join(" | ", labels) + "], atual [" + last + "]");
    }

    private static void WaitForEnabledMenu(Scenario s, string[] labels, int timeoutMs)
    {
        WaitForMenu(s, labels, true, timeoutMs);
    }

    private static void WaitFor(Func<bool> condition, int timeoutMs, string message)
    {
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (DateTime.UtcNow < deadline)
        {
            if (condition()) return;
            Thread.Sleep(15);
        }
        if (!condition()) throw new Exception(message);
    }

    private static bool SameLabels(string[] left, string[] right)
    {
        if (left == null || right == null || left.Length != right.Length) return false;
        for (int i = 0; i < left.Length; i++)
            if (!String.Equals(left[i], right[i], StringComparison.Ordinal)) return false;
        return true;
    }

    private sealed class Scenario
    {
        internal readonly ManualResetEvent Shutdown = new ManualResetEvent(false);
        internal readonly ManualResetEvent Exited = new ManualResetEvent(false);
        internal readonly ManualResetEvent SurfaceReady = new ManualResetEvent(false);
        internal FakeSurface Surface;
        internal Exception Error;
        internal Thread Thread;
        private bool closed;

        internal void Close()
        {
            if (closed) return;
            closed = true;
            try
            {
                Shutdown.Set();
                if (!Exited.WaitOne(4000)) throw new Exception("Tray nao encerrou em 4s");
                if (Thread != null) Thread.Join(1000);
            }
            finally
            {
                Tray.SurfaceFactory = null;
                Tray.RefreshIntervalMs = Tray.DefaultRefreshIntervalMs;
                Tray.UnknownRetryIntervalMs = Tray.DefaultUnknownRetryIntervalMs;
                Shutdown.Close();
                Exited.Close();
                SurfaceReady.Close();
            }
        }
    }

    private sealed class TestMenu : ContextMenuStrip
    {
        internal void RaiseOpening()
        {
            OnOpening(new CancelEventArgs(false));
        }

        internal void RaiseClosed()
        {
            OnClosed(new ToolStripDropDownClosedEventArgs(ToolStripDropDownCloseReason.CloseCalled));
        }
    }

    private sealed class FakeSurface : ITraySurface
    {
        private readonly TestMenu menu = new TestMenu();
        private readonly Control marshal = new Control();
        private readonly object sync = new object();
        private Icon icon;
        private string tooltip = "";
        private string lastError = "";
        private bool visible;
        private bool disposed;
        internal readonly int UiThreadId;

        internal FakeSurface()
        {
            UiThreadId = Thread.CurrentThread.ManagedThreadId;
            IntPtr ignored = marshal.Handle;
        }

        public ContextMenuStrip Menu { get { return menu; } }

        public void ShowError(string message)
        {
            lock (sync) lastError = message == null ? "" : message;
        }

        public void SetIcon(Icon value) { lock (sync) icon = value; }
        public void SetToolTip(string value) { lock (sync) tooltip = value == null ? "" : value; }
        public void SetVisible(bool value) { lock (sync) visible = value; }

        public void Dispose()
        {
            lock (sync)
            {
                if (disposed) return;
                disposed = true;
                visible = false;
            }
            try { menu.Dispose(); } catch { }
            try { marshal.Dispose(); } catch { }
        }

        internal Icon Icon { get { lock (sync) return icon; } }
        internal string ToolTip { get { lock (sync) return tooltip; } }
        internal bool Visible { get { lock (sync) return visible; } }
        internal bool Disposed { get { lock (sync) return disposed; } }
        internal string LastError { get { lock (sync) return lastError; } }
        internal int UiThread { get { return UiThreadId; } }

        internal void Open()
        {
            UiGet(delegate
            {
                menu.RaiseOpening();
                return true;
            });
        }

        internal void CloseMenu()
        {
            UiGet(delegate
            {
                menu.RaiseClosed();
                return true;
            });
        }

        internal string[] MenuLabels()
        {
            return UiGet(delegate()
            {
                string[] result = new string[menu.Items.Count];
                for (int i = 0; i < menu.Items.Count; i++) result[i] = menu.Items[i].Text;
                return result;
            });
        }

        internal bool[] MenuEnabled()
        {
            return UiGet(delegate()
            {
                bool[] result = new bool[menu.Items.Count];
                for (int i = 0; i < menu.Items.Count; i++) result[i] = menu.Items[i].Enabled;
                return result;
            });
        }

        internal void Click(string label)
        {
            UiGet(delegate()
            {
                ToolStripItem item = Find(label);
                if (item == null) throw new Exception("item ausente: " + label);
                if (!item.Enabled) throw new Exception("item desabilitado: " + label);
                item.PerformClick();
                return true;
            });
        }

        internal bool TryClick(string label)
        {
            return UiGet(delegate()
            {
                ToolStripItem item = Find(label);
                if (item == null) return false;
                item.PerformClick();
                return true;
            });
        }

        private ToolStripItem Find(string label)
        {
            foreach (ToolStripItem item in menu.Items)
                if (String.Equals(item.Text, label, StringComparison.Ordinal)) return item;
            return null;
        }

        private T UiGet<T>(Func<T> action)
        {
            if (marshal.IsDisposed) throw new Exception("superficie ja descartada");
            if (!marshal.InvokeRequired) return action();
            ManualResetEvent done = new ManualResetEvent(false);
            T result = default(T);
            Exception error = null;
            try
            {
                marshal.BeginInvoke((MethodInvoker)delegate()
                {
                    try { result = action(); }
                    catch (Exception ex) { error = ex; }
                    finally { done.Set(); }
                });
            }
            catch (Exception ex)
            {
                done.Close();
                throw new Exception("UI indisponivel: " + ex.Message);
            }
            if (!done.WaitOne(4000))
            {
                done.Close();
                throw new Exception("UI nao respondeu em 4s");
            }
            done.Close();
            if (error != null) throw new Exception("Falha na UI: " + error.Message, error);
            return result;
        }
    }
}
