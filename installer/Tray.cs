using System;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

internal interface ITraySurface : IDisposable
{
    ContextMenuStrip Menu { get; }
    void SetIcon(Icon icon);
    void SetToolTip(string text);
    void SetVisible(bool visible);
    void ShowError(string message);
}

internal sealed class NotifyIconSurface : ITraySurface
{
    private readonly NotifyIcon notifyIcon = new NotifyIcon();
    private readonly ContextMenuStrip menu = new ContextMenuStrip();
    private bool disposed;

    internal NotifyIconSurface()
    {
        notifyIcon.ContextMenuStrip = menu;
    }

    public ContextMenuStrip Menu { get { return menu; } }

    public void SetIcon(Icon icon) { notifyIcon.Icon = icon; }
    public void SetToolTip(string text) { notifyIcon.Text = text; }
    public void SetVisible(bool visible) { notifyIcon.Visible = visible; }

    public void ShowError(string message)
    {
        if (disposed || String.IsNullOrEmpty(message)) return;
        try { notifyIcon.ShowBalloonTip(5000, "Spig DSH", message, ToolTipIcon.Warning); }
        catch { }
    }

    public void Dispose()
    {
        if (disposed) return;
        disposed = true;
        try { notifyIcon.Visible = false; } catch { }
        try { notifyIcon.Dispose(); } catch { }
        try { menu.Dispose(); } catch { }
    }
}

internal static class Tray
{
    internal const int DefaultRefreshIntervalMs = 60000;
    internal const int DefaultUnknownRetryIntervalMs = 15000;

    internal static Func<ITraySurface> SurfaceFactory = null;
    internal static int RefreshIntervalMs = DefaultRefreshIntervalMs;
    internal static int UnknownRetryIntervalMs = DefaultUnknownRetryIntervalMs;

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr handle);

    internal static void Run(Func<string> status, Action<string> dispatch, WaitHandle shutdown)
    {
        if (status == null) throw new ArgumentNullException("status");
        if (dispatch == null) throw new ArgumentNullException("dispatch");
        if (shutdown == null) throw new ArgumentNullException("shutdown");
        if (Thread.CurrentThread.GetApartmentState() != ApartmentState.STA)
            throw new InvalidOperationException("Tray.Run exige uma thread STA.");

        Func<ITraySurface> factory = SurfaceFactory;
        ITraySurface surface = factory != null ? factory() : new NotifyIconSurface();
        if (surface == null) throw new InvalidOperationException("SurfaceFactory retornou null.");
        TrayApplicationContext context = null;
        try
        {
            int refresh = RefreshIntervalMs > 0 ? RefreshIntervalMs : DefaultRefreshIntervalMs;
            int retry = UnknownRetryIntervalMs > 0 ? UnknownRetryIntervalMs : DefaultUnknownRetryIntervalMs;
            context = new TrayApplicationContext(status, dispatch, shutdown, surface, refresh, retry);
            context.Start();
            Application.Run(context);
        }
        finally
        {
            if (context != null) context.Dispose();
            else surface.Dispose();
        }
    }

    internal static string NormalizeStatus(string value)
    {
        if (value == null) return "unknown";
        string text = value.Trim().ToLowerInvariant();
        if (text == "running" || text == "stopped" || text == "paused") return text;
        return "unknown";
    }

    internal static string TooltipFor(string state, bool dispatching)
    {
        if (dispatching) return "Spig DSH — executando comando…";
        if (state == "running") return "Spig DSH — em execução";
        if (state == "stopped") return "Spig DSH — parado";
        if (state == "paused") return "Spig DSH — pausado (supervisão parada)";
        return "Spig DSH — estado desconhecido; tentando novamente";
    }

    internal static Icon CreateDshIcon()
    {
        const int size = 32;
        using (Bitmap bitmap = new Bitmap(size, size, PixelFormat.Format32bppArgb))
        {
            using (Graphics graphics = Graphics.FromImage(bitmap))
            {
                graphics.SmoothingMode = SmoothingMode.AntiAlias;
                graphics.Clear(Color.Transparent);
                using (GraphicsPath path = new GraphicsPath())
                {
                    int radius = 7;
                    path.AddArc(0, 0, radius, radius, 180, 90);
                    path.AddArc(size - radius, 0, radius, radius, 270, 90);
                    path.AddArc(size - radius, size - radius, radius, radius, 0, 90);
                    path.AddArc(0, size - radius, radius, radius, 90, 90);
                    path.CloseFigure();
                    using (SolidBrush background = new SolidBrush(Color.FromArgb(21, 101, 192)))
                        graphics.FillPath(background, path);
                }
                using (Font font = new Font("Segoe UI", 11F, FontStyle.Bold, GraphicsUnit.Pixel))
                using (SolidBrush foreground = new SolidBrush(Color.White))
                using (StringFormat format = new StringFormat())
                {
                    format.Alignment = StringAlignment.Center;
                    format.LineAlignment = StringAlignment.Center;
                    graphics.DrawString("DSH", font, foreground, new RectangleF(0, 0, size, size), format);
                }
            }
            IntPtr handle = bitmap.GetHicon();
            try
            {
                using (Icon temporary = Icon.FromHandle(handle))
                    return (Icon)temporary.Clone();
            }
            finally
            {
                DestroyIcon(handle);
            }
        }
    }
}

internal sealed class TrayApplicationContext : ApplicationContext
{
    private readonly Func<string> status;
    private readonly Action<string> dispatch;
    private readonly WaitHandle shutdown;
    private readonly ITraySurface surface;
    private readonly Control marshal;
    private readonly System.Windows.Forms.Timer timer;
    private readonly Icon icon;
    private readonly int refreshMs;
    private readonly int retryMs;
    private RegisteredWaitHandle shutdownWait;
    private string state = "unknown";
    private bool refreshing;
    private bool dispatching;
    private bool exiting;
    private bool disposed;
    private bool menuNeedsRefresh = true;
    private bool menuOpen;
    private bool cleaned;
    private int epoch;

    internal TrayApplicationContext(Func<string> status, Action<string> dispatch, WaitHandle shutdown,
        ITraySurface surface, int refreshMs, int retryMs)
    {
        if (surface.Menu == null) throw new InvalidOperationException("Superficie do tray sem menu.");
        this.status = status;
        this.dispatch = dispatch;
        this.shutdown = shutdown;
        this.surface = surface;
        this.refreshMs = refreshMs < 1 ? 1 : refreshMs;
        this.retryMs = retryMs < 1 ? 1 : retryMs;
        this.icon = Tray.CreateDshIcon();
        this.marshal = new Control();
        IntPtr handle = this.marshal.Handle;
        this.timer = new System.Windows.Forms.Timer();
        this.timer.Tick += OnTimerTick;
        surface.Menu.Opening += OnMenuOpening;
        surface.Menu.Closed += OnMenuClosed;
    }

    internal void Start()
    {
        if (disposed) return;
        surface.SetIcon(icon);
        surface.SetToolTip(Tray.TooltipFor(state, dispatching));
        RenderMenu();
        surface.SetVisible(true);
        shutdownWait = ThreadPool.RegisterWaitForSingleObject(shutdown, OnShutdown, null, Timeout.Infinite, true);
        timer.Interval = 1;
        timer.Start();
    }

    private void OnTimerTick(object sender, EventArgs e)
    {
        timer.Stop();
        if (exiting || disposed || dispatching || refreshing) return;
        StartRefresh();
    }

    private void StartRefresh()
    {
        if (exiting || disposed || dispatching || refreshing) return;
        refreshing = true;
        timer.Stop();
        int requestEpoch = epoch;
        ThreadPool.QueueUserWorkItem(delegate(object ignored)
        {
            string next = "unknown";
            try { next = Tray.NormalizeStatus(status()); }
            catch { next = "unknown"; }
            Post(delegate { CompleteRefresh(requestEpoch, next); });
        });
    }

    private void CompleteRefresh(int requestEpoch, string next)
    {
        refreshing = false;
        if (exiting || disposed) return;
        if (dispatching || requestEpoch != epoch)
        {
            if (!dispatching) StartRefresh();
            return;
        }
        string previous = state;
        state = next;
        surface.SetToolTip(Tray.TooltipFor(state, dispatching));
        if (previous != state || menuNeedsRefresh) RenderMenu();
        ScheduleNext();
    }

    private void ScheduleNext()
    {
        if (exiting || disposed || dispatching || refreshing) return;
        timer.Interval = state == "unknown" ? retryMs : refreshMs;
        timer.Start();
    }

    private void BeginDispatch(string command)
    {
        if (exiting || disposed || dispatching) return;
        dispatching = true;
        menuNeedsRefresh = true;
        epoch++;
        timer.Stop();
        RenderMenu();
        surface.SetToolTip(Tray.TooltipFor(state, true));
        ThreadPool.QueueUserWorkItem(delegate(object ignored)
        {
            bool failed = false;
            try { dispatch(command); }
            catch { failed = true; }
            Post(delegate { CompleteDispatch(failed); });
        });
    }

    private void CompleteDispatch(bool failed)
    {
        if (exiting || disposed) return;
        dispatching = false;
        epoch++;
        menuNeedsRefresh = true;
        if (failed)
            surface.ShowError("Não foi possível executar o comando. O estado será verificado novamente.");
        surface.SetToolTip("Spig DSH — atualizando estado…");
        if (!refreshing) StartRefresh();
    }

    private void OnMenuOpening(object sender, CancelEventArgs e)
    {
        if (exiting || disposed)
        {
            e.Cancel = true;
            return;
        }
        menuOpen = true;
        if (!dispatching && !refreshing) StartRefresh();
    }

    private void OnMenuClosed(object sender, ToolStripDropDownClosedEventArgs e)
    {
        menuOpen = false;
        if (exiting || disposed) return;
        if (menuNeedsRefresh) RenderMenu();
    }

    private void OnShutdown(object stateObject, bool timedOut)
    {
        if (timedOut) return;
        Post(RequestExit);
    }

    private void RequestExit()
    {
        if (exiting || disposed) return;
        exiting = true;
        timer.Stop();
        ExitThread();
    }

    private void Post(Action action)
    {
        if (disposed || exiting || marshal.IsDisposed) return;
        try
        {
            if (marshal.InvokeRequired)
            {
                marshal.BeginInvoke((MethodInvoker)delegate()
                {
                    if (!disposed && !exiting) action();
                });
            }
            else
            {
                action();
            }
        }
        catch (InvalidOperationException) { }
    }

    private void RenderMenu()
    {
        if (menuOpen)
        {
            menuNeedsRefresh = true;
            return;
        }
        menuNeedsRefresh = false;
        ContextMenuStrip menu = surface.Menu;
        menu.SuspendLayout();
        try
        {
            menu.Items.Clear();
            if (state == "stopped")
            {
                AddAction(menu, "Iniciar", "Start", "startItem", !dispatching);
            }
            else if (state == "running")
            {
                AddAction(menu, "Reiniciar", "Restart", "restartItem", !dispatching);
                AddAction(menu, "Parar", "Stop", "stopItem", !dispatching);
            }
            else if (state == "paused")
            {
                AddAction(menu, "Retomar", "Start", "resumeItem", !dispatching);
                AddAction(menu, "Parar", "Stop", "stopItem", !dispatching);
            }
            else
            {
                ToolStripMenuItem unknown = new ToolStripMenuItem("Estado desconhecido — tentando novamente…");
                unknown.Name = "unknownItem";
                unknown.Enabled = false;
                menu.Items.Add(unknown);
            }
        }
        finally
        {
            menu.ResumeLayout();
        }
    }

    private void AddAction(ContextMenuStrip menu, string label, string command, string name, bool enabled)
    {
        ToolStripMenuItem item = new ToolStripMenuItem(label);
        item.Name = name;
        item.Enabled = enabled;
        if (enabled)
        {
            item.Click += delegate { BeginDispatch(command); };
        }
        menu.Items.Add(item);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !cleaned)
        {
            cleaned = true;
            exiting = true;
            disposed = true;
            try { timer.Stop(); } catch { }
            try { timer.Dispose(); } catch { }
            if (shutdownWait != null)
            {
                try { shutdownWait.Unregister(null); } catch { }
                shutdownWait = null;
            }
            try { surface.Menu.Opening -= OnMenuOpening; } catch { }
            try { surface.Menu.Closed -= OnMenuClosed; } catch { }
            try { surface.SetVisible(false); } catch { }
            try { surface.Dispose(); } catch { }
            try { icon.Dispose(); } catch { }
            try { marshal.Dispose(); } catch { }
        }
        base.Dispose(disposing);
    }
}
