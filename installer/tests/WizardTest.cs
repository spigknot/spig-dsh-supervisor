using System;
using System.Drawing;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;
using System.Windows.Forms.Automation;

internal static class WizardTest
{
    private static int failures;
    private static int passes;

    [STAThread]
    private static int Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Run("contrato interno global", Contrato);
        Run("padroes, textos e versao", Padroes);
        Run("autorizacao explicita de LAN", Autorizacao);
        Run("execucao fora da UI e bloqueio", ExecucaoForaDaUi);
        Run("erro seguro sem reexecucao", ErroSeguro);
        Run("acessibilidade, DPI e largura minima", Acessibilidade);
        Console.WriteLine("WizardTest: " + passes + " ok, " + failures + " falhas");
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

    private static void ShowOffscreen(Wizard wizard)
    {
        wizard.StartPosition = FormStartPosition.Manual;
        wizard.Location = new Point(-32000, -32000);
        wizard.ShowInTaskbar = false;
        wizard.Show();
        Application.DoEvents();
    }

    private static Control Find(Control root, string name)
    {
        Control[] matches = root.Controls.Find(name, true);
        Assert(matches.Length == 1, "controle unico " + name + " (encontrados: " + matches.Length + ")");
        return matches[0];
    }

    private static string Text(Control root, string name)
    {
        string value = Find(root, name).Text;
        return value == null ? String.Empty : value;
    }

    private static void Click(Button button)
    {
        Assert(button.Enabled, "botao desabilitado: " + button.Name);
        button.PerformClick();
    }

    private static bool WaitUntil(Func<bool> condition, int milliseconds)
    {
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(milliseconds);
        while (DateTime.UtcNow < deadline)
        {
            Application.DoEvents();
            if (condition()) return true;
            Thread.Sleep(10);
        }
        Application.DoEvents();
        return condition();
    }

    private static void Contrato()
    {
        Type type = typeof(Wizard);
        Assert(type.IsSubclassOf(typeof(Form)), "Wizard deve derivar de Form");
        Assert(!type.IsPublic && !type.IsNested, "Wizard deve ser internal global");
        Assert(type.GetMethod("Main", BindingFlags.Static | BindingFlags.Public | BindingFlags.NonPublic) == null,
            "Wizard nao pode ter Main");
        ConstructorInfo ctor = type.GetConstructor(BindingFlags.Public | BindingFlags.Instance, null,
            new Type[] { typeof(string), typeof(Action<bool, bool, Action<string>>) }, null);
        Assert(ctor != null, "construtor publico Wizard(string, Action<bool,bool,Action<string>>)");
    }

    private static void Padroes()
    {
        int calls = 0;
        using (Wizard wizard = new Wizard("1.2.6789", delegate(bool lan, bool toolkit, Action<string> report)
        {
            Interlocked.Increment(ref calls);
        }))
        {
            ShowOffscreen(wizard);
            Assert(wizard.Text.IndexOf("Spig DSH Setup", StringComparison.Ordinal) >= 0, "titulo da janela");
            Assert(Text(wizard, "versionLabel").IndexOf("1.2.6789", StringComparison.Ordinal) >= 0, "versao visivel");
            RadioButton local = (RadioButton)Find(wizard, "localChoice");
            RadioButton lan = (RadioButton)Find(wizard, "lanChoice");
            CheckBox toolkit = (CheckBox)Find(wizard, "toolkitOption");
            CheckBox consent = (CheckBox)Find(wizard, "consentOption");
            Label warning = (Label)Find(wizard, "lanWarning");
            Button install = (Button)Find(wizard, "installButton");
            Panel progress = (Panel)Find(wizard, "progressPanel");
            Assert(local.Checked && !lan.Checked, "padrao local");
            Assert(!consent.Checked && !consent.Enabled, "consentimento nao marcado no local");
            Assert(!warning.Visible, "aviso de LAN oculto no local");
            Assert(!toolkit.Checked, "Toolkit desligado por padrao");
            Assert(install.Enabled, "instalacao local disponivel");
            Assert(!progress.Visible, "progresso apenas depois de iniciar");
            string features = Text(wizard, "featuresLabel");
            Assert(features.IndexOf("Desktop", StringComparison.OrdinalIgnoreCase) >= 0, "menciona DSH Desktop");
            Assert(features.IndexOf("Node", StringComparison.OrdinalIgnoreCase) >= 0, "menciona Node ausente");
            Assert(features.IndexOf("3080", StringComparison.Ordinal) >= 0, "menciona Web 3080");
            Assert(features.IndexOf("logon atual", StringComparison.OrdinalIgnoreCase) >= 0, "menciona tarefa no logon atual");
            Assert(features.IndexOf("Atalho", StringComparison.OrdinalIgnoreCase) >= 0, "menciona atalho");
            Assert(features.IndexOf("internet", StringComparison.OrdinalIgnoreCase) >= 0, "menciona internet");
            Assert(features.IndexOf("contas", StringComparison.OrdinalIgnoreCase) >= 0, "menciona contas separadas");
            Assert(Text(wizard, "toolkitHint").IndexOf("opcional", StringComparison.OrdinalIgnoreCase) >= 0, "Toolkit explicado como opcional");
            wizard.Close();
        }
        Assert(calls == 0, "abrir a janela nao pode chamar run");
    }

    private static void Autorizacao()
    {
        int calls = 0;
        using (Wizard wizard = new Wizard("1.0", delegate(bool lan, bool toolkit, Action<string> report)
        {
            Interlocked.Increment(ref calls);
        }))
        {
            ShowOffscreen(wizard);
            RadioButton local = (RadioButton)Find(wizard, "localChoice");
            RadioButton lan = (RadioButton)Find(wizard, "lanChoice");
            CheckBox consent = (CheckBox)Find(wizard, "consentOption");
            Label warning = (Label)Find(wizard, "lanWarning");
            Button install = (Button)Find(wizard, "installButton");
            lan.Checked = true;
            Application.DoEvents();
            Assert(lan.Checked && !local.Checked, "LAN selecionada");
            Assert(warning.Visible, "aviso de LAN visivel");
            string warningText = Text(wizard, "lanWarning");
            Assert(warningText.IndexOf("sem login", StringComparison.OrdinalIgnoreCase) >= 0, "risco sem login");
            Assert(warningText.IndexOf("toda a LAN", StringComparison.OrdinalIgnoreCase) >= 0, "risco em toda a LAN");
            Assert(warningText.IndexOf("firewall", StringComparison.OrdinalIgnoreCase) >= 0, "explica ausencia de regra de firewall");
            Assert(consent.Enabled && !consent.Checked, "aceite pendente");
            Assert(!install.Enabled, "LAN bloqueada sem aceite");
            consent.Checked = true;
            Application.DoEvents();
            Assert(install.Enabled, "LAN liberada com aceite explicito");
            local.Checked = true;
            Application.DoEvents();
            Assert(local.Checked && !warning.Visible, "retorno ao local");
            Assert(!consent.Checked && !consent.Enabled, "local limpa o aceite");
            Assert(install.Enabled, "local livre");
            lan.Checked = true;
            Application.DoEvents();
            Assert(!install.Enabled, "novo aceite exigido ao voltar para LAN");
            wizard.Close();
        }
        Assert(calls == 0, "selecionar opcoes nao pode executar a instalacao");
    }

    private static void ExecucaoForaDaUi()
    {
        int uiThread = Thread.CurrentThread.ManagedThreadId;
        int runThread = 0;
        int calls = 0;
        bool gotLan = true;
        bool gotToolkit = false;
        ManualResetEvent started = new ManualResetEvent(false);
        ManualResetEvent release = new ManualResetEvent(false);
        using (Wizard wizard = new Wizard("1.0", delegate(bool lan, bool toolkit, Action<string> report)
        {
            Interlocked.Increment(ref calls);
            runThread = Thread.CurrentThread.ManagedThreadId;
            gotLan = lan;
            gotToolkit = toolkit;
            report("Baixando componentes oficiais");
            started.Set();
            release.WaitOne(10000);
        }))
        {
            ShowOffscreen(wizard);
            CheckBox toolkit = (CheckBox)Find(wizard, "toolkitOption");
            Button install = (Button)Find(wizard, "installButton");
            Button close = (Button)Find(wizard, "closeButton");
            Panel progress = (Panel)Find(wizard, "progressPanel");
            Assert(calls == 0, "run nao deve executar antes do clique");
            toolkit.Checked = true;
            try
            {
                Click(install);
                Assert(started.WaitOne(3000), "run nao iniciou");
                Assert(runThread != uiThread, "run deve executar fora da thread da UI");
                Assert(!gotLan && gotToolkit, "opcoes do wizard entregues ao engine");
                Assert(WaitUntil(delegate { return Text(wizard, "logTextBox").IndexOf("Baixando componentes oficiais", StringComparison.Ordinal) >= 0; }, 2000),
                    "relato do engine publicado na UI");
                Assert(calls == 1, "uma unica execucao");
                Assert(!install.Enabled && !close.Enabled, "botoes bloqueados durante execucao");
                Assert(!toolkit.Enabled && !((RadioButton)Find(wizard, "localChoice")).Enabled &&
                    !((CheckBox)Find(wizard, "consentOption")).Enabled, "opcoes bloqueadas durante execucao");
                Assert(progress.Visible, "progresso visivel");
                Assert(Text(wizard, "statusLabel").IndexOf("Instalando", StringComparison.OrdinalIgnoreCase) >= 0,
                    "estado de progresso");
                install.PerformClick();
                Assert(calls == 1, "clique repetido nao reexecuta");
                wizard.Close();
                Application.DoEvents();
                Assert(wizard.Visible && !wizard.IsDisposed, "fechamento bloqueado durante execucao");
                Assert(calls == 1, "execucao unica ate o fim");
            }
            finally
            {
                release.Set();
            }
            Assert(WaitUntil(delegate { return close.Enabled; }, 3000), "execucao nao terminou na UI");
            Assert(Text(wizard, "statusLabel").IndexOf("concluida", StringComparison.OrdinalIgnoreCase) >= 0 ||
                Text(wizard, "statusLabel").IndexOf("concluída", StringComparison.OrdinalIgnoreCase) >= 0, "estado de sucesso");
            Assert(!install.Enabled, "instalar continua bloqueado ao terminar");
            Assert(!toolkit.Enabled, "selecoes continuam bloqueadas ao terminar");
            install.PerformClick();
            Application.DoEvents();
            Assert(calls == 1, "continuar clicando nao reexecuta");
            wizard.Close();
        }
    }

    private static void ErroSeguro()
    {
        int calls = 0;
        using (Wizard wizard = new Wizard("1.0", delegate(bool lan, bool toolkit, Action<string> report)
        {
            Interlocked.Increment(ref calls);
            throw new InvalidOperationException("Nao foi possivel baixar o Node.js. Confira a internet e tente novamente.");
        }))
        {
            ShowOffscreen(wizard);
            Button install = (Button)Find(wizard, "installButton");
            Button close = (Button)Find(wizard, "closeButton");
            Click(install);
            Assert(WaitUntil(delegate { return close.Enabled; }, 3000), "erro nao terminou");
            Assert(Text(wizard, "statusLabel").IndexOf("Nao foi possivel concluir", StringComparison.OrdinalIgnoreCase) >= 0 ||
                Text(wizard, "statusLabel").IndexOf("Não foi possível concluir", StringComparison.OrdinalIgnoreCase) >= 0, "estado de erro");
            string log = Text(wizard, "logTextBox");
            Assert(log.IndexOf("Nao foi possivel baixar o Node.js", StringComparison.OrdinalIgnoreCase) >= 0 ||
                log.IndexOf("Não foi possível baixar o Node.js", StringComparison.OrdinalIgnoreCase) >= 0, "mensagem segura visivel");
            Assert(log.IndexOf("InvalidOperationException", StringComparison.Ordinal) < 0, "tipo da excecao nao aparece");
            Assert(log.IndexOf("WizardTest", StringComparison.Ordinal) < 0, "detalhes internos nao aparecem");
            Assert(!install.Enabled, "nao reexecutar depois de erro");
            Assert(close.Enabled, "fechar liberado depois de erro");
            install.PerformClick();
            Application.DoEvents();
            Assert(calls == 1, "cliques repetidos nao reexecutam depois de erro");
            wizard.Close();
        }
    }

    private static void Acessibilidade()
    {
        using (Wizard wizard = new Wizard("1.0", delegate(bool lan, bool toolkit, Action<string> report) { }))
        {
            Assert(wizard.AutoScaleMode == AutoScaleMode.Dpi, "AutoScaleMode deve ser Dpi");
            ShowOffscreen(wizard);
            string[] named = new string[]
            {
                "localChoice", "lanChoice", "consentOption", "toolkitOption",
                "installButton", "closeButton", "progressBar", "logTextBox"
            };
            for (int i = 0; i < named.Length; i++)
            {
                Control control = Find(wizard, named[i]);
                Assert(!String.IsNullOrEmpty(control.AccessibleName), "AccessibleName ausente em " + named[i]);
            }
            Label status = (Label)Find(wizard, "statusLabel");
            Assert(status.LiveSetting != AutomationLiveSetting.Off, "estado deve ser anunciado por leitor de tela");
            Control log = Find(wizard, "logTextBox");
            Assert(!log.TabStop, "log nao deve entrar na navegacao por Tab");
            wizard.ClientSize = new Size(740, 620);
            for (int i = 0; i < 4; i++) Application.DoEvents();
            Panel body = (Panel)Find(wizard, "bodyPanel");
            Assert(!body.HorizontalScroll.Visible, "sem rolagem horizontal na largura minima");
            Assert(wizard.Visible, "janela continua visivel");
            Assert(((Button)Find(wizard, "installButton")).Width > 0, "acao principal com largura");
            wizard.Close();
        }
    }
}
