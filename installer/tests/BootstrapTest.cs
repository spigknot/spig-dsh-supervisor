using System;
using System.IO;
using System.Text;
class BootstrapTest {
    static void Check(bool ok) { if (!ok) throw new Exception("Bootstrap test failed"); }
    static void Main() {
        Check(!Bootstrap.Supported("v22.15.0"));
        Check(!Bootstrap.Supported("v24.18.0"));
        Check(!Bootstrap.Supported("v24.22.2"));
        Check(!Bootstrap.Supported("v25.0.0"));
        Check(!Bootstrap.Supported("v26.13.0"));
        Check(Bootstrap.Supported("v26.13.1"));
        Check(Bootstrap.Supported("v24.24.0"));
        Check(!Bootstrap.Supported("v22.14.0"));
        Check(!Bootstrap.Supported("garbage"));
        var dir = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString());
        Directory.CreateDirectory(dir);
        try {
            var file = Path.Combine(dir,"payload");
            File.WriteAllText(file,"abc", new UTF8Encoding(false));
            Check(Bootstrap.Hash(file) == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
            Check(Bootstrap.Portable(dir) == Path.Combine(dir, "Programs", "nodejs", "node.exe"));
            Check(Bootstrap.Supported("v24.22.3\r\n"));
            Check(!Bootstrap.Supported("v22.15.0-rc.1"));
            Check(Bootstrap.SetupNodePath(dir) == Path.Combine(dir, "Spig", "DSH Setup", "node-v24.24.0", "node.exe"));
            Check(Bootstrap.Options(false) == "basic");
            Check(Bootstrap.Options(true) == "toolkit");
            Check(Bootstrap.Home(null,dir) == Path.Combine(dir,".dsh"));
            Check(Bootstrap.Home(dir,dir) == dir);
        } finally { Directory.Delete(dir,true); }
        Console.WriteLine("Bootstrap OK");
    }
}
