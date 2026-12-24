using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

internal static class Uninstall
{
    internal const string ConfirmationTitle = "Desinstalar DeepSeek Harness";
    internal const string ActiveConfirmation = "O DSH está rodando. Deseja fechar o processo e concluir a desinstalação?";
    internal const string InactiveConfirmation = "Deseja desinstalar o DeepSeek Harness e remover a inicialização automática do DSH?";

    internal const string InvalidArgumentsMessage = "Não foi possível iniciar a desinstalação.";
    internal const string StateFailureMessage = "Não foi possível verificar o estado do DSH. A desinstalação não foi iniciada.";
    internal const string ScanFailureMessage = "Não foi possível verificar os processos do DeepSeek Harness. A desinstalação não foi iniciada.";
    internal const string ConfirmFailureMessage = "Não foi possível confirmar a desinstalação.";
    internal const string StopFailureMessage = "Não foi possível interromper o DSH. A desinstalação não foi iniciada.";
    internal const string PauseFailureMessage = "Não foi possível pausar a inicialização automática do DSH. A desinstalação não foi iniciada.";
    internal const string StopTimeoutMessage = "O DSH não confirmou a parada. Nenhum processo foi fechado.";
    internal const string CloseFailureMessage = "Não foi possível fechar o DeepSeek Harness. A desinstalação não foi iniciada.";
    internal const string OfficialFailureMessage = "Não foi possível concluir a desinstalação do DeepSeek Harness.";
    internal const string RemoveFailureMessage = "O DeepSeek Harness foi desinstalado, mas não foi possível remover a inicialização automática do DSH.";
    internal const string NewActivityMessage = "O DSH iniciou após a confirmação. A desinstalação foi interrompida sem fechar processos; tente novamente para confirmar com o DSH em execução.";

    internal const int StopTimeoutMilliseconds = 15000;
    internal const int CloseTimeoutMilliseconds = 5000;
    internal const int KillTimeoutMilliseconds = 3000;
    internal const int PollMilliseconds = 100;

    internal interface IEnvironment
    {
        string CurrentUserSid { get; }
        int CurrentSessionId { get; }
        DateTime UtcNow { get; }
        bool Confirm(string title, string message, bool defaultNo, bool active);
        IList<DesktopProcess> FindDesktopProcesses(string executablePath);
        void Sleep(int milliseconds);
    }

    internal abstract class DesktopProcess
    {
        internal abstract int Id { get; }
        internal abstract string ExecutablePath { get; }
        internal abstract int SessionId { get; }
        internal abstract string OwnerSid { get; }
        internal abstract bool IsAlive();
        internal abstract bool RequestClose();
        internal abstract void Kill();
        internal virtual void Dispose() { }
    }

    internal static bool Run(string desktop, Func<string> status, Action<string> dispatch, Action invokeOfficial)
    {
        string executable = ValidateExecutablePath(desktop);
        ValidateCallbacks(status, dispatch, invokeOfficial);
        return RunCore(executable, status, dispatch, invokeOfficial, new WindowsEnvironment());
    }

    internal static bool Run(string desktop, Func<string> status, Action<string> dispatch, Action invokeOfficial, IEnvironment environment)
    {
        string executable = ValidateExecutablePath(desktop);
        ValidateCallbacks(status, dispatch, invokeOfficial);
        if (environment == null) throw new InvalidOperationException(InvalidArgumentsMessage);
        return RunCore(executable, status, dispatch, invokeOfficial, environment);
    }

    private static void ValidateCallbacks(Func<string> status, Action<string> dispatch, Action invokeOfficial)
    {
        if (status == null || dispatch == null || invokeOfficial == null)
        {
            throw new InvalidOperationException(InvalidArgumentsMessage);
        }
    }

    internal static string ValidateExecutablePath(string desktop)
    {
        if (String.IsNullOrEmpty(desktop) || desktop.Trim().Length == 0) throw new InvalidOperationException(InvalidArgumentsMessage);
        string path = desktop.Trim();
        if (!IsAbsolutePath(path) || !Path.IsPathRooted(path)) throw new InvalidOperationException(InvalidArgumentsMessage);
        try
        {
            return Path.GetFullPath(Path.Combine(path, "DeepSeek Harness.exe"));
        }
        catch (Exception)
        {
            throw new InvalidOperationException(InvalidArgumentsMessage);
        }
    }

    private static bool RunCore(string executable, Func<string> status, Action<string> dispatch, Action invokeOfficial, IEnvironment environment)
    {
        string webState = ReadStatus(status, StateFailureMessage);
        if (webState == "unknown") throw Failure(StateFailureMessage);

        bool desktopActive = false;
        List<DesktopProcess> desktop = null;
        try
        {
            desktop = FindTargets(executable, environment);
            foreach (DesktopProcess process in desktop)
            {
                if (SafeIsAlive(process))
                {
                    desktopActive = true;
                    break;
                }
            }
        }
        finally
        {
            if (desktop != null) DisposeAll(desktop);
        }
        bool webActive = webState == "running" || webState == "paused";
        bool active = webActive || desktopActive;
        bool confirmed;
        try
        {
            confirmed = environment.Confirm(ConfirmationTitle, active ? ActiveConfirmation : InactiveConfirmation, true, active);
        }
        catch (Exception)
        {
            throw Failure(ConfirmFailureMessage);
        }
        if (!confirmed) return false;

        webState = ReadStatus(status, StateFailureMessage);
        if (webState == "unknown") throw Failure(StateFailureMessage);
        if (!active && ((webState == "running" || webState == "paused") || HasActiveDesktop(executable, environment)))
        {
            throw Failure(NewActivityMessage);
        }
        if (webState == "running" || webState == "paused")
        {
            Dispatch(dispatch, "Stop", StopFailureMessage);
            WaitForStopped(status, environment);
        }
        else
        {
            Dispatch(dispatch, "Pause", PauseFailureMessage);
            if (!active)
            {
                string afterPause = ReadStatus(status, StateFailureMessage);
                if (afterPause == "unknown") throw Failure(StateFailureMessage);
                if (afterPause != "stopped") throw Failure(NewActivityMessage);
            }
        }

        CloseDesktop(executable, environment, !active);
        try
        {
            invokeOfficial();
        }
        catch (OperationCanceledException)
        {
            return false;
        }
        catch (Exception)
        {
            throw Failure(OfficialFailureMessage);
        }
        Dispatch(dispatch, "Remove", RemoveFailureMessage);
        return true;
    }

    private static void Dispatch(Action<string> dispatch, string command, string failureMessage)
    {
        try
        {
            dispatch(command);
        }
        catch (Exception)
        {
            throw Failure(failureMessage);
        }
    }

    private static void WaitForStopped(Func<string> status, IEnvironment environment)
    {
        DateTime deadline = SafeNow(environment).AddMilliseconds(StopTimeoutMilliseconds);
        while (true)
        {
            string state = ReadStatus(status, StateFailureMessage);
            if (state == "unknown") throw Failure(StateFailureMessage);
            if (state == "stopped") return;
            if (SafeNow(environment) >= deadline) throw Failure(StopTimeoutMessage);
            SafeSleep(environment, StopTimeoutMessage);
        }
    }

    private static bool HasActiveDesktop(string executable, IEnvironment environment)
    {
        List<DesktopProcess> targets = null;
        try
        {
            targets = FindTargets(executable, environment);
            foreach (DesktopProcess process in targets)
            {
                if (SafeIsAlive(process)) return true;
            }
            return false;
        }
        finally
        {
            if (targets != null) DisposeAll(targets);
        }
    }

    private static void CloseDesktop(string executable, IEnvironment environment, bool rejectNewActivity)
    {
        List<DesktopProcess> targets = FindTargets(executable, environment);
        try
        {
            List<DesktopProcess> alive = new List<DesktopProcess>();
            foreach (DesktopProcess process in targets)
            {
                if (SafeIsAlive(process)) alive.Add(process);
            }
            if (alive.Count == 0) return;
            if (rejectNewActivity) throw Failure(NewActivityMessage);

            bool closeRequested = false;
            foreach (DesktopProcess process in alive)
            {
                bool accepted = false;
                try
                {
                    accepted = process.RequestClose();
                }
                catch (Exception)
                {
                    accepted = false;
                }
                if (accepted) closeRequested = true;
            }
            if (closeRequested && WaitAllDead(alive, environment, CloseTimeoutMilliseconds, CloseFailureMessage))
            {
                return;
            }

            List<DesktopProcess> remaining = new List<DesktopProcess>();
            foreach (DesktopProcess process in alive)
            {
                if (SafeIsAlive(process)) remaining.Add(process);
            }
            if (remaining.Count == 0) return;
            foreach (DesktopProcess process in remaining)
            {
                try
                {
                    process.Kill();
                }
                catch (Exception)
                {
                    // A verificacao seguinte decide se o processo realmente saiu.
                }
            }
            if (!WaitAllDead(alive, environment, KillTimeoutMilliseconds, CloseFailureMessage))
            {
                throw Failure(CloseFailureMessage);
            }
        }
        finally
        {
            DisposeAll(targets);
        }
    }

    private static void DisposeAll(IList<DesktopProcess> processes)
    {
        foreach (DesktopProcess process in processes)
        {
            if (process == null) continue;
            try
            {
                process.Dispose();
            }
            catch (Exception)
            {
            }
        }
    }

    private static bool WaitAllDead(IList<DesktopProcess> processes, IEnvironment environment, int timeoutMilliseconds, string failureMessage)
    {
        DateTime deadline = SafeNow(environment).AddMilliseconds(timeoutMilliseconds);
        while (true)
        {
            bool anyAlive = false;
            foreach (DesktopProcess process in processes)
            {
                if (SafeIsAlive(process))
                {
                    anyAlive = true;
                    break;
                }
            }
            if (!anyAlive) return true;
            if (SafeNow(environment) >= deadline) return false;
            SafeSleep(environment, failureMessage);
        }
    }

    private static DateTime SafeNow(IEnvironment environment)
    {
        try
        {
            return environment.UtcNow;
        }
        catch (Exception)
        {
            throw Failure(StateFailureMessage);
        }
    }

    private static void SafeSleep(IEnvironment environment, string failureMessage)
    {
        try
        {
            environment.Sleep(PollMilliseconds);
        }
        catch (Exception)
        {
            throw Failure(failureMessage);
        }
    }

    internal static string ReadStatus(Func<string> status, string failureMessage)
    {
        string raw;
        try
        {
            raw = status();
        }
        catch (Exception)
        {
            throw Failure(failureMessage);
        }
        if (raw == null) return "unknown";
        string value = raw.Trim().ToLowerInvariant();
        if (value == "running" || value == "paused" || value == "stopped") return value;
        return "unknown";
    }

    private static List<DesktopProcess> FindTargets(string executable, IEnvironment environment)
    {
        IList<DesktopProcess> candidates;
        string sid;
        int session;
        try
        {
            sid = environment.CurrentUserSid;
            session = environment.CurrentSessionId;
            candidates = environment.FindDesktopProcesses(executable);
        }
        catch (Exception)
        {
            throw Failure(ScanFailureMessage);
        }
        List<DesktopProcess> targets = new List<DesktopProcess>();
        if (candidates == null) return targets;
        foreach (DesktopProcess process in candidates)
        {
            bool targeted = false;
            if (!String.IsNullOrEmpty(sid))
            {
                try
                {
                    targeted = IsTarget(process, executable, sid, session);
                }
                catch (Exception)
                {
                    targeted = false;
                }
            }
            if (targeted) targets.Add(process);
            else if (process != null)
            {
                try { process.Dispose(); } catch (Exception) { }
            }
        }
        return targets;
    }

    internal static bool IsTarget(DesktopProcess process, string executable, string currentSid, int currentSession)
    {
        if (process == null || process.Id <= 0) return false;
        if (String.IsNullOrEmpty(currentSid) || String.IsNullOrEmpty(process.OwnerSid)) return false;
        if (!String.Equals(process.OwnerSid, currentSid, StringComparison.OrdinalIgnoreCase)) return false;
        if (process.SessionId != currentSession) return false;
        string candidate = process.ExecutablePath;
        if (String.IsNullOrEmpty(candidate) || !IsAbsolutePath(candidate) || !Path.IsPathRooted(candidate)) return false;
        try
        {
            return String.Equals(Path.GetFullPath(candidate), executable, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception)
        {
            return false;
        }
    }

    private static bool SafeIsAlive(DesktopProcess process)
    {
        try
        {
            return process.IsAlive();
        }
        catch (Exception)
        {
            return true;
        }
    }

    private static bool IsAbsolutePath(string path)
    {
        if (String.IsNullOrEmpty(path)) return false;
        if (path.Length >= 3 && Char.IsLetter(path[0]) && path[1] == ':' && (path[2] == '\\' || path[2] == '/')) return true;
        return path.Length > 2 && (path[0] == '\\' || path[0] == '/') && (path[1] == '\\' || path[1] == '/');
    }

    internal static InvalidOperationException Failure(string message)
    {
        return new InvalidOperationException(message);
    }

    private const uint MB_YESNO = 0x4;
    private const uint MB_ICONQUESTION = 0x20;
    private const uint MB_ICONWARNING = 0x30;
    private const uint MB_DEFBUTTON1 = 0x0;
    private const uint MB_DEFBUTTON2 = 0x100;
    private const uint MB_SETFOREGROUND = 0x10000;
    private const int IDYES = 6;

    internal static uint PromptFlags(bool defaultNo, bool active)
    {
        return MB_YESNO | (active ? MB_ICONWARNING : MB_ICONQUESTION) |
            (defaultNo ? MB_DEFBUTTON2 : MB_DEFBUTTON1) | MB_SETFOREGROUND;
    }

    private const uint PROCESS_TERMINATE = 0x1;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint SYNCHRONIZE = 0x00100000;
    private const uint WAIT_OBJECT_0 = 0;
    private const uint WAIT_TIMEOUT = 0x102;
    private const uint TOKEN_QUERY = 0x8;
    private const int TOKEN_USER_CLASS = 1;
    private const uint STILL_ACTIVE = 259;

    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int MessageBoxW(IntPtr hWnd, string text, string caption, uint type);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint desiredAccess, [MarshalAs(UnmanagedType.Bool)] bool inheritHandle, int processId);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, StringBuilder exeName, ref int size);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentProcessId();

    [DllImport("kernel32.dll")]
    private static extern bool CloseHandle(IntPtr handle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool ProcessIdToSessionId(uint processId, out uint sessionId);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

    [DllImport("kernel32.dll")]
    private static extern IntPtr LocalFree(IntPtr memory);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool OpenProcessToken(IntPtr process, uint desiredAccess, out IntPtr token);

    [DllImport("advapi32.dll", SetLastError = true)]
    private static extern bool GetTokenInformation(IntPtr token, int infoClass, IntPtr info, int length, out int returnLength);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool ConvertSidToStringSidW(IntPtr sid, out IntPtr stringSid);

    private sealed class WindowsEnvironment : IEnvironment
    {
        public string CurrentUserSid
        {
            get
            {
                string sid = CurrentProcessSid();
                if (String.IsNullOrEmpty(sid)) throw new InvalidOperationException();
                return sid;
            }
        }

        public int CurrentSessionId
        {
            get
            {
                int session;
                if (!TrySessionId(unchecked((int)GetCurrentProcessId()), out session)) throw new InvalidOperationException();
                return session;
            }
        }

        public DateTime UtcNow { get { return DateTime.UtcNow; } }

        public bool Confirm(string title, string message, bool defaultNo, bool active)
        {
            return MessageBoxW(IntPtr.Zero, message, title, PromptFlags(defaultNo, active)) == IDYES;
        }

        public IList<DesktopProcess> FindDesktopProcesses(string executablePath)
        {
            string processName = Path.GetFileNameWithoutExtension(executablePath);
            Process[] processes = Process.GetProcessesByName(processName);
            List<DesktopProcess> result = new List<DesktopProcess>();
            foreach (Process process in processes)
            {
                bool keep = false;
                try
                {
                    DesktopProcess candidate = WindowsDesktopProcess.TryCreate(process);
                    if (candidate != null)
                    {
                        result.Add(candidate);
                        keep = true;
                    }
                }
                catch (Exception)
                {
                    keep = false;
                }
                finally
                {
                    if (!keep)
                    {
                        try { process.Dispose(); } catch (Exception) { }
                    }
                }
            }
            return result;
        }

        public void Sleep(int milliseconds)
        {
            if (milliseconds > 0) Thread.Sleep(milliseconds);
        }
    }

    private sealed class WindowsDesktopProcess : DesktopProcess
    {
        private readonly Process process;
        private IntPtr handle;
        private readonly int id;
        private readonly string path;
        private readonly int sessionId;
        private readonly string ownerSid;

        private WindowsDesktopProcess(Process process, IntPtr handle, int id, string path, int sessionId, string ownerSid)
        {
            this.process = process;
            this.handle = handle;
            this.id = id;
            this.path = path;
            this.sessionId = sessionId;
            this.ownerSid = ownerSid;
        }

        internal static WindowsDesktopProcess TryCreate(Process process)
        {
            int id = process.Id;
            // Keep this handle from identity validation through TerminateProcess;
            // the handle keeps referring to the verified process, not a recycled PID.
            IntPtr handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE | SYNCHRONIZE, false, id);
            if (handle == IntPtr.Zero) return null;
            bool keep = false;
            try
            {
                string path = GetExecutablePath(handle);
                if (String.IsNullOrEmpty(path)) return null;
                string owner = GetProcessOwnerSid(handle);
                if (String.IsNullOrEmpty(owner)) return null;
                int session;
                if (!TrySessionId(id, out session)) return null;
                WindowsDesktopProcess created = new WindowsDesktopProcess(process, handle, id, path, session, owner);
                keep = true;
                return created;
            }
            finally
            {
                if (!keep) CloseHandle(handle);
            }
        }

        internal override int Id { get { return id; } }
        internal override string ExecutablePath { get { return path; } }
        internal override int SessionId { get { return sessionId; } }
        internal override string OwnerSid { get { return ownerSid; } }

        internal override bool IsAlive()
        {
            if (handle == IntPtr.Zero) return false;
            uint wait = WaitForSingleObject(handle, 0);
            if (wait == WAIT_TIMEOUT) return true;
            if (wait == WAIT_OBJECT_0) return false;
            uint exitCode;
            if (GetExitCodeProcess(handle, out exitCode)) return exitCode == STILL_ACTIVE;
            return true;
        }

        internal override bool RequestClose()
        {
            try
            {
                if (!IsAlive()) return false;
                process.Refresh();
                return process.CloseMainWindow();
            }
            catch (Exception)
            {
                return false;
            }
        }

        internal override void Kill()
        {
            if (handle == IntPtr.Zero) throw new InvalidOperationException();
            if (!TerminateProcess(handle, 1)) throw new InvalidOperationException();
        }

        internal override void Dispose()
        {
            if (handle != IntPtr.Zero)
            {
                CloseHandle(handle);
                handle = IntPtr.Zero;
            }
            try { process.Dispose(); } catch (Exception) { }
        }
    }

    private static string GetExecutablePath(IntPtr processHandle)
    {
        StringBuilder builder = new StringBuilder(32768);
        int size = builder.Capacity;
        if (QueryFullProcessImageNameW(processHandle, 0, builder, ref size) && size > 0)
        {
            return builder.ToString(0, size);
        }
        return null;
    }

    private static string GetProcessOwnerSid(IntPtr processHandle)
    {
        IntPtr token;
        if (!OpenProcessToken(processHandle, TOKEN_QUERY, out token)) return null;
        try
        {
            return TokenUserSid(token);
        }
        finally
        {
            CloseHandle(token);
        }
    }

    private static string CurrentProcessSid()
    {
        IntPtr token;
        if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, out token)) return null;
        try
        {
            return TokenUserSid(token);
        }
        finally
        {
            CloseHandle(token);
        }
    }

    private static string TokenUserSid(IntPtr token)
    {
        int needed = 0;
        GetTokenInformation(token, TOKEN_USER_CLASS, IntPtr.Zero, 0, out needed);
        if (needed <= 0) return null;
        IntPtr buffer = Marshal.AllocHGlobal(needed);
        try
        {
            int actual;
            if (!GetTokenInformation(token, TOKEN_USER_CLASS, buffer, needed, out actual)) return null;
            IntPtr sidPointer = Marshal.ReadIntPtr(buffer);
            if (sidPointer == IntPtr.Zero) return null;
            IntPtr stringPointer;
            if (!ConvertSidToStringSidW(sidPointer, out stringPointer)) return null;
            try
            {
                return Marshal.PtrToStringUni(stringPointer);
            }
            finally
            {
                LocalFree(stringPointer);
            }
        }
        finally
        {
            Marshal.FreeHGlobal(buffer);
        }
    }

    private static bool TrySessionId(int id, out int sessionId)
    {
        uint value;
        if (ProcessIdToSessionId((uint)id, out value))
        {
            sessionId = (int)value;
            return true;
        }
        sessionId = -1;
        return false;
    }
}
