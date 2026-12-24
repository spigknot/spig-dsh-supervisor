using System;
using System.Threading;
using System.Windows.Forms;

static class Program {
    [STAThread]
    static int Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        if (args.Length == 1 && args[0] == "--tray") {
            Integration.TrayMain(Tray.Run);
            return 0;
        }
        if (args.Length > 0 && (args.Length != 1 || args[0] != "--uninstall")) return 2;
        bool owner;
        using (var mutex = new Mutex(true, args.Length==0 ? @"Local\Spig.DSH.Setup" : @"Local\Spig.DSH.Uninstall", out owner)) {
            if (!owner) {
                MessageBox.Show("Há outra operação do DSH em andamento. Aguarde e tente novamente.", "Spig DSH Setup");
                return 1;
            }
            if (args.Length == 1) {
                try {
                    bool removed = false;
                    Integration.Exclusive(Integration.Gate,delegate { removed = Integration.Remove(Uninstall.Run); });
                    if (!removed) return 1;
                    MessageBox.Show("Desinstalação concluída.","DeepSeek Harness");
                } catch (Exception e) {
                    MessageBox.Show("Não foi possível concluir a desinstalação. " + (e is InvalidOperationException ? e.Message : "Confira o DSH Control e tente novamente."),"DeepSeek Harness",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                    return 1;
                }
            } else Application.Run(new Wizard(Application.ProductVersion, (toolkit, report) =>
                Integration.Exclusive(Integration.Gate,delegate { Bootstrap.Run(toolkit,report); })));
            return 0;
        }
    }
}
