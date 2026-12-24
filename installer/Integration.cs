using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using Microsoft.Win32;

internal static class Integration {
    const string Entry = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\1bf39983-50d0-5fe0-9ef4-cece76f67c5e";
    const string Startup = @"Software\Microsoft\Windows\CurrentVersion\Run";
    const string Label = "Spig DSH Tray";
    const string Backup = "SpigOriginalUninstall";
    const string SavedHome = "SpigDshHome";
    const string Original = "Uninstall DeepSeek Harness.exe";
    internal const string Gate = @"Local\Spig.DSH.Operation";
    internal static void Exclusive(string name, Action action) {
        bool free;
        using (var gate = new Mutex(true,name,out free)) {
            if (!free) throw new InvalidOperationException("Aguarde o término da outra operação do DSH.");
            try { action(); } finally { gate.ReleaseMutex(); }
        }
    }
    const string Single = @"Local\Spig.DSH.Tray";
    const string ExitEvent = @"Local\Spig.DSH.Tray.Exit";
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string Root = Path.Combine(Local,"Spig","DSH Setup");
    static readonly string Desktop = Path.Combine(Local,"Programs","DeepSeek Harness");
    static readonly string Helper = Path.Combine(Root,"Spig-DSH-Control.exe");
    static readonly string PowerShell = Path.Combine(Environment.SystemDirectory,@"WindowsPowerShell\v1.0\powershell.exe");
    static string Quote(string value) { return "\"" + value + "\""; }
    internal static string Command(string mode) { return Quote(Helper) + " --" + mode; }
    static bool Same(string a,string b) { return String.Equals(a,b,StringComparison.OrdinalIgnoreCase); }
    internal static bool Accept(string desktop,string command,string backup) {
        string expected = Quote(Path.Combine(desktop,Original)) + " /currentuser";
        return Same(command,expected) || (Same(command,Command("uninstall")) && Same(backup,expected));
    }
    internal static string State(string json) {
        try {
            var value = new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(json);
            if ((int)value["port"] != 3080) return "unknown";
            bool running = (bool)value["dshRunning"], supervised = (bool)value["supervisorRunning"], paused = (bool)value["paused"];
            return !running ? "stopped" : supervised && !paused ? "running" : "paused";
        } catch { return "unknown"; }
    }
    static void Check(bool ok) { if (!ok) throw new InvalidOperationException("Não foi possível confirmar a instalação do DSH desta conta."); }
    static bool Valid(RegistryKey key) {
        return key != null && Same(key.GetValue("InstallLocation") as string,Desktop) &&
            Accept(Desktop,key.GetValue("UninstallString") as string,key.GetValue(Backup) as string) && File.Exists(Path.Combine(Desktop,Original));
    }
    static void CloseTray() {
        using (var stop = new EventWaitHandle(false, EventResetMode.ManualReset,ExitEvent))
        using (var mutex = new Mutex(false, Single)) {
            stop.Set();
            try { Check(mutex.WaitOne(10000)); } catch (AbandonedMutexException) { }
            stop.Reset(); mutex.ReleaseMutex();
        }
    }
    internal static bool Install(string home) {
        using (var entry = Registry.CurrentUser.OpenSubKey(Entry,true))
        using (var run = Registry.CurrentUser.CreateSubKey(Startup)) {
            bool assisted = Valid(entry);
            string previous = run.GetValue(Label) as string;
            Check(previous == null || Same(previous,Command("tray")));
            CloseTray();
            string source = System.Reflection.Assembly.GetExecutingAssembly().Location;
            if (!Same(source,Helper)) {
                string temp = Helper + Guid.NewGuid().ToString("N");
                File.Copy(source,temp);
                if (File.Exists(Helper)) File.Replace(temp,Helper,null); else File.Move(temp,Helper);
            }
            using (var config = Registry.CurrentUser.CreateSubKey(@"Software\Spig\DSH Setup")) config.SetValue(SavedHome,home);
            run.SetValue(Label,Command("tray"));
            if (assisted) {
                string current = (string)entry.GetValue("UninstallString");
                if (!Same(current,Command("uninstall"))) entry.SetValue(Backup,current);
                entry.SetValue("UninstallString",Command("uninstall"));
            }
            StartTray(LaunchFromExplorer);
            return assisted;
        }
    }
    internal static void StartTray(Action<string,string,string> launch) { launch(Helper,"--tray",Root); }
    static void LaunchFromExplorer(string file,string args,string cwd) {
        // The launcher checks ancestry before Stop/Restart. The short-lived Setup
        // must not be the tray parent after the wizard is closed.
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application",true));
        object location = 0, empty = Type.Missing;
        int hwnd;
        dynamic desktopWindow = shell.Windows().FindWindowSW(ref location,ref empty,8,out hwnd,1);
        desktopWindow.Document.Application.ShellExecute(file,args,cwd,"open",1);
    }
    static string Home() {
        using (var config = Registry.CurrentUser.OpenSubKey(@"Software\Spig\DSH Setup")) {
            string path = config == null ? null : config.GetValue(SavedHome) as string;
            Check(!String.IsNullOrEmpty(path) && Path.IsPathRooted(path) && Same(Path.GetFullPath(path),path));
            return path;
        }
    }
    static string Invoke(string action) {
        string home = Home();
        string state = Path.Combine(home,@"plugins\spig-dsh-supervisor\autostart");
        bool remove = action == "Remove";
        string file = Path.Combine(state,@"runtime\dsh-autostart",remove ? "install-supervisor.ps1" : "supervisor-control.ps1");
        string args = remove ? " -Action Remove -StateDir " + Quote(state) : " -" + action;
        var info = new ProcessStartInfo(PowerShell,"-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File " + Quote(file) + args) {
            UseShellExecute=false, CreateNoWindow=true, RedirectStandardOutput=true, RedirectStandardError=true, WorkingDirectory=Root
        };
        info.EnvironmentVariables["DSH_HOME"]=home;
        using (var p=Process.Start(info)) {
            var output=p.StandardOutput.ReadToEndAsync(); var error=p.StandardError.ReadToEndAsync();
            if (!p.WaitForExit(action=="Status" ? 15000 : 90000) || p.ExitCode!=0 || !output.Wait(3000) || !error.Wait(3000))
                throw new InvalidOperationException("O Supervisor não confirmou o comando. Verifique o DSH Control.");
            return output.Result;
        }
    }
    static string Status() { try { return State(Invoke("Status")); } catch { return "unknown"; } }
    internal static void WithTask(Func<bool> exists, Action perform, bool optional) {
        if (exists()) perform();
        else if (!optional) throw new InvalidOperationException("O logon está desativado. Execute novamente o Setup para restaurá-lo.");
    }
    static bool HasTask() {
        // Read-only lookup. Scheduler errors are not evidence of absence.
        const string query = "-NoLogo -NoProfile -NonInteractive -Command \"$ErrorActionPreference='Stop'; if (Get-ScheduledTask | Where-Object { $_.TaskPath -eq '\\' -and $_.TaskName -eq 'DSH Browser Supervisor' }) { exit 0 }; exit 41\"";
        using (var p=Process.Start(new ProcessStartInfo(PowerShell,query) { UseShellExecute=false,CreateNoWindow=true })) {
            Check(p.WaitForExit(15000) && (p.ExitCode==0 || p.ExitCode==41));
            return p.ExitCode==0;
        }
    }
    internal static void WaitForStart(Func<string> status,Action wait,int attempts) {
        for (int i=0;i<attempts;i++) {
            wait();
            if (status()=="running") return;
        }
        throw new InvalidOperationException("O DSH ainda não confirmou a inicialização.");
    }
    static void Dispatch(string action) {
        if (action=="Start" || action=="Restart") {
            Invoke(action);
            WaitForStart(Status,delegate { Thread.Sleep(1000); },8);
            return;
        }
        if (action=="Stop") { Invoke(action); return; }
        Check(action=="Remove" || action=="Pause");
        WithTask(HasTask,delegate {
            Invoke("Pause"); // validates the canonical action before any removal
            if (action=="Remove") { Invoke("Remove"); Check(!HasTask()); }
        },true);
    }
    internal static void TrayMain(Action<Func<string>,Action<string>,WaitHandle> show) {
        bool owner;
        using (var one = new Mutex(true,Single,out owner)) {
            if (!owner) return;
            try {
                using (var stop = new EventWaitHandle(false,EventResetMode.ManualReset,ExitEvent)) {
                    show(Status, delegate(string action) {
                        Exclusive(Gate,delegate { Dispatch(action); });
                    },stop);
                }
            } finally { one.ReleaseMutex(); }
        }
    }
    static void Official() {
        using (var entry = Registry.CurrentUser.OpenSubKey(Entry)) Check(Valid(entry));
        using (var p=Process.Start(new ProcessStartInfo(Path.Combine(Desktop,Original),"/currentuser /S") {UseShellExecute=false,WorkingDirectory=Root})) {
            p.WaitForExit(); Check(p.ExitCode==0);
        }
        // NSIS can relaunch from TEMP and return before the child finishes.
        for (int i=0;i<480;i++) {
            using (var entry=Registry.CurrentUser.OpenSubKey(Entry)) {
                if (entry==null && !File.Exists(Path.Combine(Desktop,"DeepSeek Harness.exe"))) return;
            }
            Thread.Sleep(250);
        }
        throw new InvalidOperationException("O Windows não confirmou a desinstalação do Desktop.");
    }
    internal static bool Remove(Func<string,Func<string>,Action<string>,Action,bool> uninstall) {
        using (var entry = Registry.CurrentUser.OpenSubKey(Entry)) Check(Valid(entry) && Same(entry.GetValue("UninstallString") as string,Command("uninstall")));
        if (!uninstall(Desktop,Status,Dispatch,Official)) return false;
        using (var run=Registry.CurrentUser.OpenSubKey(Startup,true)) {
            if (run!=null && Same(run.GetValue(Label) as string,Command("tray"))) run.DeleteValue(Label,false);
        }
        CloseTray();
        return true;
    }
}
