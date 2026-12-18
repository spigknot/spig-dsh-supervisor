using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;
using System.Windows.Forms.Automation;

// Spig DSH Setup. This window only collects choices and displays engine reports.
// All downloads and machine changes happen in the injected, blocking run callback.
internal class Wizard : Form
{
    private readonly Action<bool, bool, Action<string>> run;
    private readonly Color ink = Color.FromArgb(29, 37, 51);
    private readonly Color muted = Color.FromArgb(84, 98, 118);
    private readonly Color accent = Color.FromArgb(0, 102, 204);

    private readonly RadioButton localChoice;
    private readonly RadioButton lanChoice;
    private readonly CheckBox consentOption;
    private readonly CheckBox toolkitOption;
    private readonly Label lanWarning;
    private readonly Label introLabel;
    private readonly Label toolkitHint;
    private readonly Label featuresLabel;
    private readonly Button installButton;
    private readonly Button closeButton;
    private readonly Panel bodyPanel;
    private readonly FlowLayoutPanel bodyFlow;
    private readonly Panel progressPanel;
    private readonly ProgressBar progressBar;
    private readonly Label statusLabel;
    private readonly TextBox logTextBox;
    private readonly Label urlLabel;

    private bool busy;
    private bool finished;

    public Wizard(string version, Action<bool, bool, Action<string>> run)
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
        MinimumSize = new Size(600, 560);
        ClientSize = new Size(720, 700);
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
        page.RowCount = 3;
        page.BackColor = Color.White;
        page.Margin = new Padding(0);
        page.Padding = new Padding(0);
        page.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        page.RowStyles.Add(new RowStyle(SizeType.Percent, 100F));
        page.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        Controls.Add(page);

        page.Controls.Add(MakeHeader(version), 0, 0);

        bodyPanel = new Panel();
        bodyPanel.Name = "bodyPanel";
        bodyPanel.Dock = DockStyle.Fill;
        bodyPanel.AutoScroll = true;
        bodyPanel.BackColor = Color.White;
        bodyPanel.Margin = new Padding(0);
        bodyPanel.Padding = new Padding(0);
        page.Controls.Add(bodyPanel, 0, 1);

        bodyFlow = new FlowLayoutPanel();
        bodyFlow.Name = "bodyFlow";
        bodyFlow.Dock = DockStyle.Top;
        bodyFlow.FlowDirection = FlowDirection.TopDown;
        bodyFlow.WrapContents = false;
        bodyFlow.AutoSize = true;
        bodyFlow.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        bodyFlow.BackColor = Color.White;
        bodyFlow.Margin = new Padding(0);
        bodyFlow.Padding = new Padding(0);
        bodyFlow.Padding = new Padding(0, 0, 8, 8);

        introLabel = MakeLabel("Escolha como o DSH será acessado. Você poderá alterar a opção de rede depois nas configurações do Supervisor.", muted);
        introLabel.Name = "introLabel";
        bodyFlow.Controls.Add(introLabel);
        bodyFlow.Controls.Add(MakeHeading("Acesso ao DSH"));

        localChoice = new RadioButton();
        localChoice.Name = "localChoice";
        localChoice.Text = "Somente neste computador (127.0.0.1) — recomendado";
        localChoice.AutoSize = true;
        localChoice.Checked = true;
        localChoice.AccessibleName = "Acesso somente neste computador, endereço 127.0.0.1";
        localChoice.AccessibleDescription = "O navegador usa a porta 3080 somente neste computador.";
        localChoice.Margin = new Padding(0, 2, 0, 2);
        localChoice.CheckedChanged += delegate { NetworkChanged(); };
        bodyFlow.Controls.Add(localChoice);

        lanChoice = new RadioButton();
        lanChoice.Name = "lanChoice";
        lanChoice.Text = "LAN + Tailscale — acesso de outros dispositivos";
        lanChoice.AutoSize = true;
        lanChoice.AccessibleName = "Acesso pela rede local e Tailscale sem login";
        lanChoice.AccessibleDescription = "Não recomendado: expõe a porta 3080 sem autenticação a outros dispositivos da rede e ao Tailscale.";
        lanChoice.Margin = new Padding(0, 2, 0, 2);
        lanChoice.CheckedChanged += delegate { NetworkChanged(); };
        bodyFlow.Controls.Add(lanChoice);

        lanWarning = new Label();
        lanWarning.Name = "lanWarning";
        lanWarning.AutoSize = true;
        lanWarning.MaximumSize = new Size(620, 0);
        lanWarning.Text = "Atenção: LAN + Tailscale expõe a porta 3080 sem login a toda a LAN e aos dispositivos Tailscale. O instalador não cria regras de firewall. Ative apenas em uma rede confiável.";
        lanWarning.ForeColor = Color.FromArgb(155, 61, 0);
        lanWarning.BackColor = Color.FromArgb(255, 246, 232);
        lanWarning.Padding = new Padding(8);
        lanWarning.Margin = new Padding(22, 6, 0, 8);
        lanWarning.Visible = false;
        lanWarning.AccessibleName = "Aviso de risco da opção LAN e Tailscale";
        lanWarning.AccessibleRole = AccessibleRole.Alert;
        bodyFlow.Controls.Add(lanWarning);

        consentOption = new CheckBox();
        consentOption.Name = "consentOption";
        consentOption.Text = "Aceito o risco de expor a porta 3080 sem login em toda a LAN.";
        consentOption.AutoSize = true;
        consentOption.Margin = new Padding(22, 0, 0, 4);
        consentOption.Visible = false;
        consentOption.Enabled = false;
        consentOption.AccessibleName = "Aceitar o risco de expor a porta 3080 sem login em toda a LAN";
        consentOption.CheckedChanged += delegate { NetworkChanged(); };
        bodyFlow.Controls.Add(consentOption);

        bodyFlow.Controls.Add(MakeHeading("Componentes opcionais"));

        toolkitOption = new CheckBox();
        toolkitOption.Name = "toolkitOption";
        toolkitOption.Text = "Instalar também o Spig DSH Toolkit";
        toolkitOption.AutoSize = true;
        toolkitOption.Checked = false;
        toolkitOption.Margin = new Padding(0, 2, 0, 2);
        toolkitOption.AccessibleName = "Instalar o Spig DSH Toolkit opcional";
        bodyFlow.Controls.Add(toolkitOption);

        toolkitHint = MakeLabel("O Toolkit é opcional e vem desligado. Ele adiciona recursos extras à interface e não é necessário para abrir o DSH.", muted);
        toolkitHint.Name = "toolkitHint";
        toolkitHint.Margin = new Padding(0, 2, 0, 12);
        bodyFlow.Controls.Add(toolkitHint);

        bodyFlow.Controls.Add(MakeHeading("O que será preparado"));

        featuresLabel = MakeLabel("• Baixa o DSH Desktop e o Node.js LTS (para o Supervisor) somente se estiverem ausentes; requer internet.\r\n• Prepara o DSH Web na porta 3080.\r\n• Cria a tarefa de inicialização no logon atual do Windows; não inicia antes do login.\r\n• Ao concluir, abre o DSH no navegador e cria um atalho.\r\n• Contas de IA são configuradas separadamente; o instalador não pede senhas nem tokens.", ink);
        featuresLabel.Name = "featuresLabel";
        featuresLabel.Margin = new Padding(0, 2, 0, 8);
        bodyFlow.Controls.Add(featuresLabel);
        bodyPanel.Controls.Add(bodyFlow);

        TableLayoutPanel footer = new TableLayoutPanel();
        footer.Name = "footerLayout";
        footer.Dock = DockStyle.Fill;
        footer.ColumnCount = 1;
        footer.RowCount = 3;
        footer.AutoSize = true;
        footer.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        footer.BackColor = Color.White;
        footer.Margin = new Padding(0);
        footer.Padding = new Padding(0);
        footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
        footer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        footer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        footer.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        page.Controls.Add(footer, 0, 2);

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

        urlLabel = new Label();
        urlLabel.Name = "urlLabel";
        urlLabel.Text = "Ao final, o instalador abre o DSH em http://127.0.0.1:3080 no navegador e cria o atalho automaticamente.";
        urlLabel.AutoSize = false;
        urlLabel.Dock = DockStyle.Fill;
        urlLabel.Height = 34;
        urlLabel.TextAlign = ContentAlignment.MiddleLeft;
        urlLabel.ForeColor = muted;
        urlLabel.BackColor = Color.White;
        urlLabel.Margin = new Padding(0, 6, 0, 0);
        urlLabel.Padding = new Padding(0, 2, 0, 2);
        urlLabel.AccessibleName = "Ao final, o instalador abre o DSH na porta 3080 e cria o atalho";
        footer.Controls.Add(urlLabel, 0, 2);

        CancelButton = closeButton;
        bodyPanel.Resize += delegate { UpdateWrapWidths(); };
        Shown += delegate
        {
            UpdateWrapWidths();
            if (localChoice.Enabled) localChoice.Focus();
        };
        ApplyNetworkState();
        StyleInstallButton();
        ResumeLayout(true);
    }

    private Panel MakeHeader(string version)
    {
        Panel header = new Panel();
        header.Dock = DockStyle.Top;
        header.AutoSize = true;
        header.AutoSizeMode = AutoSizeMode.GrowAndShrink;
        header.Padding = new Padding(0, 0, 0, 14);
        header.BackColor = Color.White;

        Label title = new Label();
        title.AutoSize = true;
        title.Text = "Spig DSH Setup";
        title.Font = new Font("Segoe UI", 20F, FontStyle.Bold, GraphicsUnit.Point);
        title.ForeColor = ink;
        title.AccessibleRole = AccessibleRole.StaticText;
        title.AccessibleName = "Spig DSH Setup";
        title.Location = new Point(0, 0);
        header.Controls.Add(title);

        Label subtitle = new Label();
        subtitle.AutoSize = true;
        subtitle.Text = "Prepare o DeepSeek Harness para abrir no navegador deste computador.";
        subtitle.Font = new Font("Segoe UI", 10F, FontStyle.Regular, GraphicsUnit.Point);
        subtitle.ForeColor = muted;
        subtitle.Location = new Point(0, 44);
        header.Controls.Add(subtitle);

        Label versionLabel = new Label();
        versionLabel.Name = "versionLabel";
        versionLabel.AutoSize = true;
        versionLabel.Text = "Versão do instalador: " + (String.IsNullOrEmpty(version) ? "não informada" : version);
        versionLabel.ForeColor = muted;
        versionLabel.Location = new Point(0, 73);
        header.Controls.Add(versionLabel);
        header.Height = 100;
        return header;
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
        introLabel.MaximumSize = maximum;
        lanWarning.MaximumSize = new Size(Math.Max(160, width - 30), 0);
        consentOption.MaximumSize = new Size(Math.Max(160, width - 30), 0);
        toolkitOption.MaximumSize = maximum;
        toolkitHint.MaximumSize = maximum;
        featuresLabel.MaximumSize = maximum;
        localChoice.MaximumSize = maximum;
        lanChoice.MaximumSize = maximum;
        bodyFlow.ResumeLayout(true);
        bodyPanel.ResumeLayout(true);
    }

    private bool LanRequested()
    {
        return lanChoice.Checked && !localChoice.Checked;
    }

    private void ApplyNetworkState()
    {
        bool lan = LanRequested();
        consentOption.Visible = lan;
        consentOption.Enabled = lan && !busy && !finished;
        if (!lan && consentOption.Checked) consentOption.Checked = false;
        lanWarning.Visible = lan;
        bool ready = !busy && !finished &&
            (localChoice.Checked || (lan && consentOption.Checked));
        installButton.Enabled = ready;
        StyleInstallButton();
        bodyFlow.PerformLayout();
        bodyPanel.PerformLayout();
        UpdateWrapWidths();
    }

    private void NetworkChanged()
    {
        if (busy || finished) return;
        ApplyNetworkState();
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
        bool lan = LanRequested();
        if (!localChoice.Checked && !(lan && consentOption.Checked)) return;
        busy = true;
        finished = false;
        localChoice.Enabled = false;
        lanChoice.Enabled = false;
        toolkitOption.Enabled = false;
        consentOption.Enabled = false;
        installButton.Enabled = false;
        closeButton.Enabled = false;
        StyleInstallButton();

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
                run(lan, toolkit, delegate(string message) { PostReport(message); });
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
        localChoice.Enabled = false;
        lanChoice.Enabled = false;
        toolkitOption.Enabled = false;
        consentOption.Enabled = false;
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
