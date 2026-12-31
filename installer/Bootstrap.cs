using System;
using System.IO;
using System.Net;
using System.Text;
using System.Diagnostics;
using System.Reflection;
using System.Security.Cryptography;

internal static class Bootstrap {
    const string NodeHash = "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e";
    const string NodeUrl = "https://nodejs.org/dist/v24.24.0/win-x64/node.exe";
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string Programs = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
    static readonly string Root = Path.Combine(Local, "Spig", "DSH Setup");
    internal static string Home(string configured, string profile) {
        return String.IsNullOrEmpty(configured) ? Path.Combine(profile,".dsh") : configured;
    }
    internal static string Options(bool toolkit) {
        return toolkit ? "toolkit" : "basic";
    }
    internal static bool Supported(string text) {
        Version v;
        return Version.TryParse(text.Trim().TrimStart('v'), out v) && v.Build >= 0 && v.Revision < 0
            && ((v.Major == 24 && v >= new Version(24, 22, 3)) || v >= new Version(26, 13, 1));
    }
    internal static string Hash(string path) {
        using (var input = File.OpenRead(path)) using (var sha = SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
    }
    static ProcessStartInfo StartInfo(string file, string args, string cwd) {
        var info = new ProcessStartInfo(file, args) {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = cwd,
            RedirectStandardOutput = true, StandardOutputEncoding = new UTF8Encoding(false)
        };
        info.EnvironmentVariables.Remove("NODE_OPTIONS");
        info.EnvironmentVariables.Remove("NODE_PATH");
        info.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
        return info;
    }
    // Also discoverable by install-supervisor.ps1 after a disable/enable cycle.
    internal static string Portable(string local) { return Path.Combine(local, "Programs", "nodejs", "node.exe"); }
    internal static string SetupNodePath(string local) { return Path.Combine(local, "Spig", "DSH Setup", "node-v24.24.0", "node.exe"); }
    static string Node(Action<string> report) {
        foreach (var baseDir in new [] { Programs, Path.Combine(Local, "Programs") }) {
            var candidate = Path.Combine(baseDir, "nodejs", "node.exe");
            if (!File.Exists(candidate)) continue;
            using (var p = Process.Start(StartInfo(candidate, "--version", Root))) {
                if (p.WaitForExit(10000) && p.ExitCode == 0 && Supported(p.StandardOutput.ReadToEnd())) return candidate;
            }
        }
        var path = Portable(Local);
        if (File.Exists(path)) path = SetupNodePath(Local); // Never replace a user's existing Node.
        Directory.CreateDirectory(Path.GetDirectoryName(path));
        if (!File.Exists(path)) {
            report("Baixando o Node.js LTS para o Supervisor…");
            var part = path + Guid.NewGuid().ToString("N");
            try {
                ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
                using (var web = new WebClient()) web.DownloadFile(NodeUrl, part);
                if (Hash(part) != NodeHash) throw new InvalidDataException();
                File.Move(part, path);
            } finally { if (File.Exists(part)) File.Delete(part); }
        }
        if (Hash(path) != NodeHash) throw new InvalidDataException();
        return path;
    }
    internal static void Extract(string dir) {
        Directory.CreateDirectory(dir);
        foreach (string name in new [] { "main.mjs", "windows.mjs", "setup.mjs", "toolkit.mjs", "spig-dsh-supervisor.tgz", "spig-dsh-toolkit.tgz" }) {
            using (var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream(name))
            using (var output = new FileStream(Path.Combine(dir,name), FileMode.CreateNew, FileAccess.Write)) resource.CopyTo(output);
        }
    }
    internal static void Run(bool toolkit, Action<string> report) {
        string home = Home(Environment.GetEnvironmentVariable("DSH_HOME"), Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
        string error = null;
        int status;
        try {
            report("Verificando o Node.js…");
            Directory.CreateDirectory(Root);
            string node = Node(report);
            string dir = Path.Combine(Root, "packages", Guid.NewGuid().ToString("N"));
            Extract(dir);
            string shortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "DSH Web.url");
            var info = StartInfo(node, "main.mjs " + Options(toolkit), dir);
            info.EnvironmentVariables["SPIG_SHORTCUT"] = shortcut;
            info.EnvironmentVariables["DSH_HOME"] = home;
            using (var p = Process.Start(info)) {
                string line;
                while ((line = p.StandardOutput.ReadLine()) != null) {
                    if (line.StartsWith("STEP ")) report(line.Substring(5));
                    if (line.StartsWith("ERROR ")) error = line.Substring(6);
                }
                p.WaitForExit(); status = p.ExitCode;
            }
        } catch (InvalidDataException) { throw new Exception("Integridade do Node.js inválida. O arquivo não foi executado."); }
        catch (WebException) { throw new Exception("Não foi possível baixar o Node.js em nodejs.org. Confira a internet e tente novamente."); }
        catch { throw new Exception("Falha ao preparar o instalador. Verifique a permissão de gravação e o espaço em disco."); }
        if (status != 0) throw new Exception(error ?? "A instalação foi interrompida. Verifique a versão do Node.js e tente novamente.");
        report("Preparando a bandeja e a desinstalação do Windows…");
        try {
            if (!Integration.Install(Path.GetFullPath(home))) report("Desktop fora da instalação padrão por usuário. Use Parar na bandeja antes de desinstalar.");
        } catch { throw new Exception("O DSH está pronto, mas não foi possível configurar a bandeja ou a desinstalação. Execute novamente o Setup."); }
        try { Process.Start(new ProcessStartInfo("http://127.0.0.1:3080/") { UseShellExecute = true }); }
        catch { throw new Exception("Instalação concluída. Abra manualmente http://127.0.0.1:3080/ no navegador."); }
    }
}
