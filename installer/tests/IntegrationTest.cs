using System;
using System.IO;
class IntegrationTest {
    static void Assert(bool ok) { if (!ok) throw new Exception("Integration assertion failed"); }
    static void Main() {
        string root = @"C:\Example User\Programs\DeepSeek Harness";
        string official = "\"" + Path.Combine(root,"Uninstall DeepSeek Harness.exe") + "\" /currentuser";
        Assert(Integration.Accept(root,official,null));
        Assert(!Integration.Accept(root,official+" /S",null));
        Assert(!Integration.Accept(root,official.Replace("Programs","Other"),null));
        Assert(!Integration.Accept(root,"arbitrary",official));
        Assert(Integration.Accept(root,Integration.Command("uninstall"),official));
        Assert(!Integration.Accept(root,Integration.Command("uninstall"),"arbitrary"));
        Assert(Integration.Command("tray").EndsWith("\" --tray"));
        Assert(Integration.State("{\"port\":3080,\"dshRunning\":true,\"supervisorRunning\":true,\"paused\":false}")=="running");
        Assert(Integration.State("{\"port\":3080,\"dshRunning\":true,\"supervisorRunning\":false,\"paused\":true}")=="paused");
        Assert(Integration.State("{\"port\":3080,\"dshRunning\":false,\"supervisorRunning\":false,\"paused\":true}")=="stopped");
        foreach(string s in new[]{"{}","bad","{\"port\":3080,\"dshRunning\":\"false\"}"}) Assert(Integration.State(s)=="unknown");
        int writes=0;
        Integration.WithTask(delegate { return false; },delegate { writes++; },true);
        Assert(writes==0);
        Integration.WithTask(delegate { return true; },delegate { writes++; },true);
        Assert(writes==1);
        try { Integration.WithTask(delegate { return false; },delegate { writes++; },false); throw new Exception("missing task accepted for Stop"); } catch (InvalidOperationException) { }
        Assert(writes==1);
        string launched=null;
        Integration.StartTray(delegate(string file,string args,string cwd) {
            Assert(Path.GetDirectoryName(file)==cwd);
            launched="\"" + file + "\" " + args;
        });
        Assert(launched==Integration.Command("tray"));
        int count=0;
        Integration.Exclusive("Local\\Spig.Test."+Guid.NewGuid().ToString("N"),delegate { count++; });
        string operation="Local\\Spig.Test."+Guid.NewGuid().ToString("N");
        Integration.Exclusive(operation,delegate {
            try { Integration.Exclusive(operation,delegate { count++; }); throw new Exception("concurrent control allowed"); }
            catch(InvalidOperationException) { }
        });
        Integration.Exclusive(operation,delegate { count++; });
        Assert(count==2);
        int reads=0;
        Integration.WaitForStart(delegate { reads++; return reads<2 ? "stopped" : "running"; },delegate {},3);
        Assert(reads==2);
        try { Integration.WaitForStart(delegate {return "stopped";},delegate {},2); throw new Exception("false success"); } catch(InvalidOperationException) { }
        Console.WriteLine("Integration OK");
    }
}
