using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;
using System.Windows.Forms.Automation;

// Spig DSH Setup. This window only collects choices and displays engine reports.
// All downloads and machine changes happen in the injected, blocking run callback.
internal class Wizard : Form
{
    private readonly Action<bool, Action<string>> run;
    private readonly Color ink = Color.FromArgb(29, 37, 51);
    private readonly Color muted = Color.FromArgb(84, 98, 118);
    private readonly Color accent = Color.FromArgb(0, 102, 204);

    private readonly CheckBox toolkitOption;
    private readonly Label featuresLabel;
    private readonly Button installButton;
    private readonly Button closeButton;
    private readonly Panel bodyPanel;
    private readonly FlowLayoutPanel bodyFlow;
    private readonly Panel progressPanel;
    private readonly ProgressBar progressBar;
    private readonly Label statusLabel;
    private readonly TextBox logTextBox;

    private bool busy;
    private bool finished;

    public Wizard(string version, Action<bool, Action<string>> run)
    {
        if (run == null) throw new ArgumentNullException("run");
        this.run = run;

        SuspendLayout();
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new SizeF(96F, 96F);
        AutoSize = false;
        Font = new Font("Segoe UI", 9F, FontStyle.Regular, GraphicsUnit.Point);
        Text = "Spig DSH Setup" + (String.IsNullOrEmpty(version) ? "" : " — versão " + version);
        StartPosition = FormStartPosition.CenterScreen;
        MinimumSize = new Size(500, 310);
        ClientSize = new Size(530, 305);
        BackColor = Color.White;
        ForeColor = ink;
        Padding = new Padding(20);
        KeyPreview = true;
        FormBorderStyle = FormBorderStyle.Sizable;
        MaximizeBox = true;
        MinimizeBox = true;
        ShowInTaskbar = true;

        TableLayoutPanel page = new TableLayoutPanel();
        page.Name = "pageLayout";
        page.Dock = DockStyle.Fill;
        page.ColumnCount = 1;
        page.RowCount = 2;
        page.BackColor = Color.White;
        page.Margin = new Padding(0);
        page.Padding = new Padding(0);
        page.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        page.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        Controls.Add(page);

        bodyPanel = new Panel();
        bodyPanel.Name = "bodyPanel";
        bodyPanel.Dock = DockStyle.Fill;
        bodyPanel.AutoScroll = true;
        bodyPanel.BackColor = Color.White;
        bodyPanel.Margin = new Padding(0);
        bodyPanel.Padding = new Padding(0);
        page.Controls.Add(bodyPanel, 0, 0);

        bodyFlow = new FlowLayoutPanel();
        bodyFlow.Name = "bodyFlow";
        bodyFlow.Dock = DockStyle.Top;
        bodyFlow.FlowDirection = FlowDirection.TopDown;
        bodyFlow.WrapContents = false;
        bodyFlow.AutoSize = true;
        bodyFlow.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        bodyFlow.BackColor = Color.White;
        bodyFlow.Margin = new Padding(0);
        bodyFlow.Padding = new Padding(0, 0, 8, 8);

        toolkitOption = new CheckBox();
        toolkitOption.Name = "toolkitOption";
        toolkitOption.Text = "Instalar também o Spig DSH Toolkit (versão mais recente do GitHub)";
        toolkitOption.AutoSize = true;
        toolkitOption.Checked = true;
        toolkitOption.Margin = new Padding(0, 2, 0, 2);
        toolkitOption.AccessibleName = "Instalar o Spig DSH Toolkit opcional";
        bodyFlow.Controls.Add(toolkitOption);

        bodyFlow.Controls.Add(MakeHeading("O que será preparado"));
        featuresLabel = MakeLabel(
            "• DSH Desktop 0.3.0-rc.5 e Node.js, se necessário. Requer internet.\r\n" +
            "• Inicia o DSH no logon e adiciona o controle na bandeja.\r\n" +
            "• Integra a parada à desinstalação padrão por usuário.\r\n" +
            "• Libera o acesso sem senha na porta 3080 pela LAN e pelo Tailscale.\r\n" +
            "  Use apenas redes confiáveis. O instalador não altera o firewall.\r\n" +
            "• Cria um atalho e abre http://127.0.0.1:3080 no navegador.\r\n" +
            "• As contas de IA são configuradas separadamente.", ink);
        featuresLabel.Name = "featuresLabel";
        featuresLabel.Margin = new Padding(0, 2, 0, 8);
        bodyFlow.Controls.Add(featuresLabel);
        bodyPanel.Controls.Add(bodyFlow);

        TableLayoutPanel footer = new TableLayoutPanel();
        footer.Name = "footerLayout";
        footer.Dock = DockStyle.Fill;
        footer.ColumnCount = 1;
        footer.RowCount = 2;
        footer.AutoSize = true;
        footer.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        footer.BackColor = Color.White;
        footer.Margin = new Padding(0);
        footer.Padding = new Padding(0);
        footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        footer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        footer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        page.Controls.Add(footer, 0, 1);

        progressPanel = new Panel();
        progressPanel.Name = "progressPanel";
        progressPanel.Dock = DockStyle.Fill;
        progressPanel.AutoSize = true;
        progressPanel.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        progressPanel.BackColor = Color.FromArgb(247, 249, 252);
        progressPanel.Padding = new Padding(10);
        progressPanel.Margin = new Padding(0, 8, 0, 0);
        progressPanel.Visible = false;
        progressPanel.AccessibleName = "Progresso da instalação";

        TableLayoutPanel progressLayout = new TableLayoutPanel();
        progressLayout.Name = "progressLayout";
        progressLayout.Dock = DockStyle.Fill;
        progressLayout.ColumnCount = 1;
        progressLayout.RowCount = 3;
        progressLayout.AutoSize = true;
        progressLayout.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        progressLayout.BackColor = Color.Transparent;
        progressLayout.Margin = new Padding(0);
        progressLayout.Padding = new Padding(0);
        progressLayout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        progressLayout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        progressLayout.RowStyles.Add(new RowStyle(SizeType.Absolute, 22F));
        progressLayout.RowStyles.Add(new RowStyle(SizeType.Absolute, 54F));
        progressPanel.Controls.Add(progressLayout);

        statusLabel = new Label();
        statusLabel.Name = "statusLabel";
        statusLabel.AutoSize = true;
        statusLabel.Dock = DockStyle.Fill;
        statusLabel.Text = "Pronto para iniciar.";
        statusLabel.Font = new Font("Segoe UI", 9F, FontStyle.Bold, GraphicsUnit.Point);
        statusLabel.ForeColor = ink;
        statusLabel.LiveSetting = AutomationLiveSetting.Polite;
        statusLabel.AccessibleRole = AccessibleRole.StaticText;
        statusLabel.Margin = new Padding(0);
        progressLayout.Controls.Add(statusLabel, 0, 0);

        progressBar = new ProgressBar();
        progressBar.Name = "progressBar";
        progressBar.Dock = DockStyle.Fill;
        progressBar.Height = 16;
        progressBar.Style = ProgressBarStyle.Marquee;
        progressBar.Minimum = 0;
        progressBar.Maximum = 100;
        progressBar.Margin = new Padding(0, 4, 0, 2);
        progressBar.AccessibleName = "Instalação em andamento";
        progressBar.AccessibleRole = AccessibleRole.ProgressBar;
        progressLayout.Controls.Add(progressBar, 0, 1);

        logTextBox = new TextBox();
        logTextBox.Name = "logTextBox";
        logTextBox.Multiline = true;
        logTextBox.ReadOnly = true;
        logTextBox.ScrollBars = ScrollBars.Vertical;
        logTextBox.TabStop = false;
        logTextBox.Dock = DockStyle.Fill;
        logTextBox.BackColor = Color.White;
        logTextBox.ForeColor = muted;
        logTextBox.Margin = new Padding(0);
        logTextBox.AccessibleName = "Mensagens da instalação";
        logTextBox.AccessibleDescription = "Mensagens relatadas durante a instalação.";
        progressLayout.Controls.Add(logTextBox, 0, 2);
        footer.Controls.Add(progressPanel, 0, 0);

        FlowLayoutPanel buttons = new FlowLayoutPanel();
        buttons.Name = "buttonRow";
        buttons.Dock = DockStyle.Fill;
        buttons.FlowDirection = FlowDirection.RightToLeft;
        buttons.WrapContents = false;
        buttons.AutoSize = true;
        buttons.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        buttons.BackColor = Color.White;
        buttons.Margin = new Padding(0, 10, 0, 0);
        buttons.Padding = new Padding(0);

        closeButton = new Button();
        closeButton.Name = "closeButton";
        closeButton.Text = "Fechar";
        closeButton.AutoSize = true;
        closeButton.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        closeButton.MinimumSize = new Size(100, 36);
        closeButton.Padding = new Padding(10, 4, 10, 4);
        closeButton.Margin = new Padding(0);
        closeButton.AccessibleName = "Fechar o instalador";
        closeButton.Click += delegate { if (!busy) Close(); };
        buttons.Controls.Add(closeButton);

        installButton = new Button();
        installButton.Name = "installButton";
        installButton.Text = "Instalar";
        installButton.AutoSize = true;
        installButton.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        installButton.MinimumSize = new Size(165, 36);
        installButton.Padding = new Padding(12, 4, 12, 4);
        installButton.Font = new Font("Segoe UI", 9F, FontStyle.Bold, GraphicsUnit.Point);
        installButton.FlatStyle = FlatStyle.Flat;
        installButton.FlatAppearance.BorderSize = 0;
        installButton.Margin = new Padding(0, 0, 10, 0);
        installButton.AccessibleName = "Instalar o DSH e o Supervisor";
        installButton.AccessibleDescription = "Inicia a preparação dos componentes. Não cancele antes do término.";
        installButton.EnabledChanged += delegate { StyleInstallButton(); };
        installButton.Click += delegate { BeginRun(); };
        buttons.Controls.Add(installButton);
        footer.Controls.Add(buttons, 0, 1);

        CancelButton = closeButton;
        bodyPanel.Resize += delegate { UpdateWrapWidths(); };
        Shown += delegate
        {
            UpdateWrapWidths();
            toolkitOption.Focus();
        };
        StyleInstallButton();
        ResumeLayout(true);
    }

    private static Label MakeHeading(string text)
    {
        Label heading = new Label();
        heading.AutoSize = true;
        heading.Text = text;
        heading.Font = new Font("Segoe UI", 10F, FontStyle.Bold, GraphicsUnit.Point);
        heading.ForeColor = Color.FromArgb(29, 37, 51);
        heading.Margin = new Padding(0, 12, 0, 4);
        heading.AccessibleRole = AccessibleRole.StaticText;
        heading.AccessibleName = text;
        return heading;
    }

    private static Label MakeLabel(string text, Color color)
    {
        Label label = new Label();
        label.AutoSize = true;
        label.Text = text;
        label.ForeColor = color;
        label.BackColor = Color.White;
        label.Margin = new Padding(0, 2, 0, 6);
        return label;
    }

    private void UpdateWrapWidths()
    {
        if (bodyPanel == null || bodyFlow == null) return;
        int width = bodyPanel.ClientSize.Width - SystemInformation.VerticalScrollBarWidth - 12;
        if (width < 200) width = 200;
        bodyPanel.SuspendLayout();
        bodyFlow.SuspendLayout();
        Size maximum = new Size(width, 0);
        toolkitOption.MaximumSize = maximum;
        featuresLabel.MaximumSize = maximum;
        bodyFlow.ResumeLayout(true);
        bodyPanel.ResumeLayout(true);
    }

    private void StyleInstallButton()
    {
        if (installButton == null) return;
        bool enabled = installButton.Enabled;
        installButton.BackColor = enabled ? accent : Color.FromArgb(221, 226, 235);
        installButton.ForeColor = enabled ? Color.White : Color.FromArgb(100, 110, 125);
    }

    private void BeginRun()
    {
        if (busy || finished) return;
        busy = true;
        finished = false;
        toolkitOption.Enabled = false;
        installButton.Enabled = false;
        closeButton.Enabled = false;
        StyleInstallButton();

        // Only expand for progress; keep the initial choices compact.
        int required = bodyFlow.PreferredSize.Height + closeButton.Height + Padding.Vertical + 155;
        if (ClientSize.Height < required && WindowState == FormWindowState.Normal)
            ClientSize = new Size(ClientSize.Width, Math.Min(required, Screen.FromControl(this).WorkingArea.Height - 60));
        progressPanel.Visible = true;
        progressBar.Style = ProgressBarStyle.Marquee;
        statusLabel.Text = "Instalando… Não feche esta janela.";
        statusLabel.ForeColor = ink;
        logTextBox.Clear();

        bool toolkit = toolkitOption.Checked;
        Thread worker = new Thread(delegate()
        {
            try
            {
                run(toolkit, delegate(string message) { PostReport(message); });
                PostFinished(null);
            }
            catch (Exception error)
            {
                PostFinished(error);
            }
        });
        worker.IsBackground = true;
        worker.Name = "Spig DSH Setup engine";
        worker.Start();
    }

    private void PostReport(string message)
    {
        if (IsDisposed || !IsHandleCreated) return;
        try
        {
            BeginInvoke((MethodInvoker)delegate { AppendReport(message); });
        }
        catch (InvalidOperationException) { }
    }

    private void AppendReport(string message)
    {
        if (IsDisposed || message == null) return;
        string line = message.Replace("\r\n", " ").Replace("\n", " ").Replace("\r", " ").Trim();
        if (line.Length == 0) return;
        if (logTextBox.TextLength > 0) logTextBox.AppendText(Environment.NewLine);
        logTextBox.AppendText(line);
        logTextBox.SelectionStart = logTextBox.TextLength;
        logTextBox.ScrollToCaret();
    }

    private void PostFinished(Exception error)
    {
        if (IsDisposed || !IsHandleCreated) return;
        try
        {
            BeginInvoke((MethodInvoker)delegate { Complete(error); });
        }
        catch (InvalidOperationException) { }
    }

    private void Complete(Exception error)
    {
        if (IsDisposed) return;
        busy = false;
        finished = true;
        progressBar.Style = ProgressBarStyle.Continuous;
        if (error == null)
        {
            progressBar.Value = 100;
            statusLabel.Text = "Instalação concluída. O DSH foi aberto no navegador.";
            statusLabel.ForeColor = Color.FromArgb(0, 98, 54);
        }
        else
        {
            progressBar.Value = 0;
            statusLabel.Text = "Não foi possível concluir a instalação.";
            statusLabel.ForeColor = Color.FromArgb(155, 32, 32);
            string message = (error.Message ?? "").Trim();
            if (message.Length == 0) message = "A instalação não foi concluída.";
            if (message.Length > 4000) message = message.Substring(0, 4000);
            AppendReport("Erro: " + message);
        }
        installButton.Enabled = false;
        toolkitOption.Enabled = false;
        closeButton.Enabled = true;
        StyleInstallButton();
        closeButton.Focus();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (busy)
        {
            e.Cancel = true;
            return;
        }
        base.OnFormClosing(e);
    }
}
