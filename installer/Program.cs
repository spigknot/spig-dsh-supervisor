using System;
using System.Threading;
using System.Windows.Forms;

static class Program {
    [STAThread]
    static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool owner;
        using (var mutex = new Mutex(true, @"Local\Spig.DSH.Setup", out owner)) {
            if (!owner) {
                MessageBox.Show("O instalador já está aberto.", "Spig DSH Setup");
                return;
            }
            Application.Run(new Wizard(Application.ProductVersion, Bootstrap.Run));
        }
    }
}
