using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using System.Threading;

internal static class UninstallTest
{
    private static int passes;
    private static int failures;

    [STAThread]
    private static int Main()
    {
        Run("contrato interno e assinatura", Contract);
        Run("textos exatos da confirmacao", Texts);
        Run("argumentos invalidos falham sem efeitos", InvalidArguments);
        Run("status unknown aborta sem confirmar ou matar", UnknownStatus);
        Run("confirmacao inativa e cancelamento sem efeitos", InactiveCancel);
        Run("confirmacao ativa para Web ou Desktop da sessao", ActivePrompt);
        Run("falhas de status ou confirmacao sao seguras", SafeFailuresBeforeAction);
        Run("fluxo running: Stop, aguarda, fecha, oficial, Remove", RunningFlow);
        Run("fluxo paused usa Stop e stopped usa Pause", PausedAndStoppedFlows);
        Run("status reconsultado apos confirmar; desconhecido aborta", RecheckAfterConfirm);
        Run("aguarda status stopped antes de fechar; timeout e unknown", WaitForStopped);
        Run("somente processo verificado recebe close/kill", OnlyVerifiedProcess);
        Run("close gracioso, kill de sobra e falhas seguras", CloseAndKillSafety);
        Run("cancelamento e falhas do oficial e do Remove", OfficialAndRemoveSafety);
        Run("falhas de Stop/Pause nao fecham nem desinstalam", DispatchFailures);
        Run("nova atividade apos confirmacao parada aborta sem matar", NewActivityAfterInactivePrompt);
        Run("flags do MessageBox, caminho valido e entrada publica", AdapterFlagsAndPath);
        Console.WriteLine("UninstallTest: " + passes + " ok, " + failures + " falhas");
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
        catch (Exception error)
        {
            failures++;
            Console.WriteLine("FAIL " + name + ": " + error.Message);
        }
    }

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    private static void Contract()
    {
        Type type = typeof(Uninstall);
        Check(type.IsAbstract && type.IsSealed && !type.IsPublic && !type.IsNested, "Uninstall deve ser classe estatica internal global");
        MethodInfo method = type.GetMethod("Run", BindingFlags.Static | BindingFlags.NonPublic,
            null, new Type[] { typeof(string), typeof(Func<string>), typeof(Action<string>), typeof(Action) }, null);
        Check(method != null, "Run(string, Func<string>, Action<string>, Action)");
        Check(method.ReturnType == typeof(bool), "Run deve retornar bool");
    }

    private static void Texts()
    {
        Check(Uninstall.ConfirmationTitle == "Desinstalar DeepSeek Harness", "titulo exato");
        Check(Uninstall.ActiveConfirmation == "O DSH está rodando. Deseja fechar o processo e concluir a desinstalação?", "texto ativo exato");
        Check(Uninstall.InactiveConfirmation == "Deseja desinstalar o DeepSeek Harness e remover a inicialização automática do DSH?", "texto inativo exato");
    }

    private static void InvalidArguments()
    {
        int statusCalls = 0, dispatchCalls = 0, officialCalls = 0;
        Func<string> status = delegate { statusCalls++; return "stopped"; };
        Action<string> dispatch = delegate { dispatchCalls++; };
        Action official = delegate { officialCalls++; };
        foreach (string invalid in new string[] { null, "", "   ", "relative\\DeepSeek Harness", "C:relative", "\\rooted-only" })
        {
            ExpectSafeFailure(delegate { Uninstall.Run(invalid, status, dispatch, official); });
        }
        Check(statusCalls == 0 && dispatchCalls == 0 && officialCalls == 0, "caminho invalido nao pode tocar callbacks");
        string desktop = @"C:\Programs\DeepSeek Harness";
        ExpectSafeFailure(delegate { Uninstall.Run(desktop, null, dispatch, official); });
        ExpectSafeFailure(delegate { Uninstall.Run(desktop, status, null, official); });
        ExpectSafeFailure(delegate { Uninstall.Run(desktop, status, dispatch, null); });
        Check(statusCalls == 0 && dispatchCalls == 0 && officialCalls == 0, "callback ausente nao pode ser chamado");
    }

    private const string Desktop = @"C:\Program Files\DeepSeek Harness";
    private const string Executable = @"C:\Program Files\DeepSeek Harness\DeepSeek Harness.exe";
    private const string CurrentSid = "S-1-5-21-1000";
    private const int CurrentSession = 7;

    private static void UnknownStatus()
    {
        FakeEnvironment env = new FakeEnvironment();
        int dispatches = 0, officials = 0;
        Func<string> status = delegate { return "unknown"; };
        ExpectSafeFailure(delegate { Uninstall.Run(Desktop, status, delegate { dispatches++; }, delegate { officials++; }, env); });
        Check(env.ConfirmCalls == 0, "unknown nao pode perguntar");
        Check(dispatches == 0 && officials == 0, "unknown nao pode despachar");
        Check(env.FindCalls == 0, "unknown nao precisa varrer processos");
        Check(env.SleepCalls == 0, "unknown nao pode aguardar");
    }

    private static void InactiveCancel()
    {
        FakeEnvironment env = new FakeEnvironment();
        env.ConfirmAnswer = false;
        int dispatches = 0, officials = 0;
        bool result = Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate { dispatches++; }, delegate { officials++; }, env);
        Check(result == false, "cancelar deve retornar false");
        Check(env.ConfirmCalls == 1, "uma confirmacao");
        Check(env.ConfirmTitle == "Desinstalar DeepSeek Harness", "titulo");
        Check(env.ConfirmMessage == Uninstall.InactiveConfirmation, "texto inativo");
        Check(env.ConfirmDefaultNo && !env.ConfirmActive, "inativo usa default Nao");
        Check(env.LastExecutablePath == Executable, "caminho absoluto do executavel");
        Check(dispatches == 0 && officials == 0, "cancelar nao pode despachar");
        foreach (FakeProcess p in env.Processes) Check(p.CloseCalls == 0 && p.KillCalls == 0, "cancelar nao pode agir em processo");
    }

    private static void ActivePrompt()
    {
        foreach (string activeStatus in new string[] { "running", "paused" })
        {
            FakeEnvironment env = new FakeEnvironment();
            env.ConfirmAnswer = false;
            bool result = Uninstall.Run(Desktop, delegate { return activeStatus; }, delegate { }, delegate { }, env);
            Check(result == false, "cancelamento ativo false");
            Check(env.ConfirmMessage == Uninstall.ActiveConfirmation, "texto ativo para " + activeStatus);
            Check(env.ConfirmDefaultNo && env.ConfirmActive, "ativo usa Nao padrao e aviso");
        }
        FakeEnvironment desktopEnv = new FakeEnvironment();
        FakeProcess owned = FakeProcess.Target(204, Desktop, CurrentSid, CurrentSession);
        desktopEnv.Processes.Add(owned);
        desktopEnv.ConfirmAnswer = false;
        Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate { }, delegate { }, desktopEnv);
        Check(desktopEnv.ConfirmMessage == Uninstall.ActiveConfirmation, "Desktop ativo usa texto ativo");
        Check(owned.CloseCalls == 0 && owned.KillCalls == 0, "cancelar nao fecha processo");
        FakeEnvironment foreignEnv = new FakeEnvironment();
        FakeProcess foreign = FakeProcess.Target(205, Desktop, CurrentSid, CurrentSession + 1);
        foreignEnv.Processes.Add(foreign);
        foreignEnv.ConfirmAnswer = false;
        Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate { }, delegate { }, foreignEnv);
        Check(foreignEnv.ConfirmMessage == Uninstall.InactiveConfirmation, "processo de outra sessao nao conta como ativo");
        Check(foreign.CloseCalls == 0 && foreign.KillCalls == 0, "nunca tocar processo de outra sessao");
    }

    private static void SafeFailuresBeforeAction()
    {
        int calls = 0;
        FakeEnvironment throwingStatus = new FakeEnvironment();
        Action<string> dispatch = delegate { calls++; };
        Action official = delegate { calls++; };
        ExpectSafeFailure(delegate { Uninstall.Run(Desktop, delegate { throw new Exception("raw-status-secret"); }, dispatch, official, throwingStatus); });
        Check(throwingStatus.ConfirmCalls == 0 && calls == 0, "falha de status antes da acao");
        FakeEnvironment throwingConfirm = new FakeEnvironment();
        throwingConfirm.ConfirmThrow = true;
        ExpectSafeFailure(delegate { Uninstall.Run(Desktop, delegate { return "stopped"; }, dispatch, official, throwingConfirm); });
        Check(calls == 0, "falha de confirmacao nao pode agir");
        FakeEnvironment scanFailure = new FakeEnvironment();
        scanFailure.FindThrow = true;
        ExpectSafeFailure(delegate { Uninstall.Run(Desktop, delegate { return "stopped"; }, dispatch, official, scanFailure); });
        Check(calls == 0 && scanFailure.ConfirmCalls == 0, "falha de varredura nao pode perguntar nem agir");
    }

    private static void RunningFlow()
    {
        FakeEnvironment env = new FakeEnvironment();
        List<string> events = new List<string>();
        env.Events = events;
        env.ConfirmAnswer = true;
        env.Processes.Add(FakeProcess.Target(101, Desktop, CurrentSid, CurrentSession));
        FakeProcess window = (FakeProcess)env.Processes[0];
        window.Name = "win";
        window.CloseResult = true;
        window.CloseDelayPolls = 1;
        window.Events = events;
        FakeProcess worker = FakeProcess.Target(102, Desktop, CurrentSid, CurrentSession);
        worker.Name = "worker";
        worker.CloseResult = false;
        worker.Events = events;
        env.Processes.Add(worker);
        string state = "running";
        List<string> dispatchCalls = new List<string>();
        int officials = 0;
        Action<string> dispatch = delegate(string command)
        {
            dispatchCalls.Add(command);
            events.Add("dispatch:" + command);
            if (command == "Stop") state = "stopped";
        };
        Action official = delegate
        {
            officials++;
            events.Add("official");
        };
        bool result = Uninstall.Run(Desktop, delegate { return state; }, dispatch, official, env);
        Check(result, "running deve concluir com true");
        Check(officials == 1, "oficial uma vez");
        Check(dispatchCalls.Count == 2 && dispatchCalls[0] == "Stop" && dispatchCalls[1] == "Remove", "Stop antes e Remove depois");
        Check(window.CloseCalls == 1 && window.KillCalls == 0, "janela fecha graciosamente sem kill");
        Check(worker.CloseCalls == 1 && worker.KillCalls == 1, "processo sem janela recebe kill");
        Check(EnvIndex(events, "confirm") < EnvIndex(events, "dispatch:Stop"), "confirmar antes de Stop");
        Check(EnvIndex(events, "dispatch:Stop") < EnvIndex(events, "win:close"), "Stop antes de fechar");
        Check(EnvIndex(events, "win:close") < EnvIndex(events, "official"), "fechar Desktop antes do oficial");
        Check(EnvIndex(events, "official") < EnvIndex(events, "dispatch:Remove"), "Remove somente depois do oficial");
        Check(env.ConfirmMessage == Uninstall.ActiveConfirmation, "prompt ativo");
    }

    private static void PausedAndStoppedFlows()
    {
        foreach (string initial in new string[] { "paused", "stopped" })
        {
            FakeEnvironment env = new FakeEnvironment();
            env.ConfirmAnswer = true;
            List<string> dispatchCalls = new List<string>();
            string state = initial;
            Action<string> dispatch = delegate(string command)
            {
                dispatchCalls.Add(command);
                if (command == "Stop") state = "stopped";
            };
            bool result = Uninstall.Run(Desktop, delegate { return state; }, dispatch, delegate { }, env);
            Check(result, initial + " deve retornar true");
            if (initial == "paused")
            {
                Check(dispatchCalls.Count == 2 && dispatchCalls[0] == "Stop" && dispatchCalls[1] == "Remove", "paused usa Stop");
            }
            else
            {
                Check(dispatchCalls.Count == 2 && dispatchCalls[0] == "Pause" && dispatchCalls[1] == "Remove", "stopped usa Pause");
            }
        }
    }

    private static void RecheckAfterConfirm()
    {
        FakeEnvironment env = new FakeEnvironment();
        env.ConfirmAnswer = true;
        string state = "running";
        env.OnConfirm = delegate { state = "stopped"; };
        List<string> dispatchCalls = new List<string>();
        bool result = Uninstall.Run(Desktop, delegate { return state; }, delegate(string command) { dispatchCalls.Add(command); }, delegate { }, env);
        Check(result, "mudanca de estado antes do Stop");
        Check(dispatchCalls.Count == 2 && dispatchCalls[0] == "Pause" && dispatchCalls[1] == "Remove", "estado fresco decide Pause");

        FakeEnvironment unknownEnv = new FakeEnvironment();
        unknownEnv.ConfirmAnswer = true;
        string state2 = "paused";
        unknownEnv.OnConfirm = delegate { state2 = "unknown"; };
        int dispatchCalls2 = 0, officialCalls = 0;
        ExpectSafeFailure(delegate
        {
            Uninstall.Run(Desktop, delegate { return state2; }, delegate { dispatchCalls2++; }, delegate { officialCalls++; }, unknownEnv);
        });
        Check(dispatchCalls2 == 0 && officialCalls == 0 && unknownEnv.SleepCalls == 0, "unknown apos confirmar nao pode agir");
    }

    private static void WaitForStopped()
    {
        FakeEnvironment waiting = new FakeEnvironment();
        waiting.ConfirmAnswer = true;
        List<string> events = new List<string>();
        waiting.Events = events;
        FakeProcess target = FakeProcess.Target(111, Desktop, CurrentSid, CurrentSession);
        target.Name = "target";
        target.CloseResult = false;
        target.Events = events;
        waiting.Processes.Add(target);
        int statusCalls = 0;
        string[] sequence = new string[] { "running", "running", "running", "paused", "stopped" };
        Func<string> status = delegate
        {
            string value = sequence[Math.Min(statusCalls, sequence.Length - 1)];
            statusCalls++;
            if (value == "stopped") events.Add("status:stopped");
            return value;
        };
        List<string> dispatchCalls = new List<string>();
        bool result = Uninstall.Run(Desktop, status, delegate(string command)
        {
            dispatchCalls.Add(command);
            events.Add("dispatch:" + command);
        }, delegate { events.Add("official"); }, waiting);
        Check(result, "aguarda parada e conclui");
        Check(statusCalls == 5, "polling de status esperado: " + statusCalls);
        Check(waiting.SleepCalls == 2, "dois intervalos enquanto Web nao para: " + waiting.SleepCalls);
        Check(EnvIndex(events, "dispatch:Stop") < EnvIndex(events, "status:stopped") && EnvIndex(events, "status:stopped") < EnvIndex(events, "target:close"), "fechar somente apos stopped");

        FakeEnvironment timeout = new FakeEnvironment();
        timeout.ConfirmAnswer = true;
        FakeProcess untouched = FakeProcess.Target(112, Desktop, CurrentSid, CurrentSession);
        timeout.Processes.Add(untouched);
        int officialCalls = 0;
        List<string> dispatchTimeout = new List<string>();
        ExpectSafeFailure(delegate
        {
            Uninstall.Run(Desktop, delegate { return "paused"; }, delegate(string command) { dispatchTimeout.Add(command); }, delegate { officialCalls++; }, timeout);
        });
        Check(dispatchTimeout.Count == 1 && dispatchTimeout[0] == "Stop", "timeout aguardando parada");
        Check(timeout.SleepCalls >= 15 && timeout.SleepCalls <= 16, "aguarda ate o timeout simulado: " + timeout.SleepCalls);
        Check(untouched.CloseCalls == 0 && untouched.KillCalls == 0 && officialCalls == 0, "timeout nao toca processos");

        FakeEnvironment unknown = new FakeEnvironment();
        unknown.ConfirmAnswer = true;
        FakeProcess unknownProcess = FakeProcess.Target(113, Desktop, CurrentSid, CurrentSession);
        unknown.Processes.Add(unknownProcess);
        int unknownDispatch = 0;
        string[] unknownSequence = new string[] { "running", "running", "unknown" };
        int unknownCalls = 0;
        ExpectSafeFailure(delegate
        {
            Uninstall.Run(Desktop, delegate { return unknownSequence[Math.Min(unknownCalls++, unknownSequence.Length - 1)]; }, delegate { unknownDispatch++; }, delegate { }, unknown);
        });
        Check(unknownDispatch == 1, "unknown durante espera para no Stop");
        Check(unknownProcess.CloseCalls == 0 && unknownProcess.KillCalls == 0 && unknown.SleepCalls == 0, "unknown durante espera nao mata");
    }

    private static void OnlyVerifiedProcess()
    {
        FakeEnvironment env = new FakeEnvironment();
        env.ConfirmAnswer = true;
        FakeProcess good = FakeProcess.Target(121, Desktop, CurrentSid, CurrentSession);
        good.Name = "good";
        FakeProcess otherPath = FakeProcess.Target(122, Desktop, CurrentSid, CurrentSession);
        otherPath.Name = "otherPath";
        otherPath.Path = @"C:\Other\DeepSeek Harness.exe";
        FakeProcess otherSid = FakeProcess.Target(123, Desktop, "S-1-5-21-9999", CurrentSession);
        otherSid.Name = "otherSid";
        FakeProcess otherSession = FakeProcess.Target(124, Desktop, CurrentSid, CurrentSession + 1);
        otherSession.Name = "otherSession";
        FakeProcess noPath = FakeProcess.Target(125, Desktop, CurrentSid, CurrentSession);
        noPath.Name = "noPath";
        noPath.Path = null;
        FakeProcess dead = FakeProcess.Target(126, Desktop, CurrentSid, CurrentSession);
        dead.Name = "dead";
        dead.Alive = false;
        foreach (FakeProcess p in new FakeProcess[] { good, otherPath, otherSid, otherSession, noPath, dead }) env.Processes.Add(p);
        List<string> dispatchCalls = new List<string>();
        bool result = Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate(string command) { dispatchCalls.Add(command); }, delegate { }, env);
        Check(result, "fluxo conclui");
        Check(good.CloseCalls == 1 && good.KillCalls == 1, "somente o processo verificado e fechado/morto");
        foreach (FakeProcess p in new FakeProcess[] { otherPath, otherSid, otherSession, noPath, dead })
        {
            Check(p.CloseCalls == 0 && p.KillCalls == 0, "processo alheio nao pode ser tocado: " + p.Name);
        }
        Check(env.ConfirmActive == true, "processo verificado conta como Desktop ativo");
        Check(env.ConfirmMessage == Uninstall.ActiveConfirmation, "texto ativo pelo processo verificado");
    }

    private static void CloseAndKillSafety()
    {
        FakeEnvironment graceful = new FakeEnvironment();
        graceful.ConfirmAnswer = true;
        FakeProcess p = FakeProcess.Target(131, Desktop, CurrentSid, CurrentSession);
        p.Name = "grace";
        p.CloseResult = true;
        p.CloseDelayPolls = 2;
        graceful.Processes.Add(p);
        bool ok = Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate { }, delegate { }, graceful);
        Check(ok && p.CloseCalls == 1 && p.KillCalls == 0, "close gracioso antes do timeout evita kill");
        Check(graceful.SleepCalls == 1, "espera uma consulta antes de confirmar saida");

        FakeEnvironment killFail = new FakeEnvironment();
        killFail.ConfirmAnswer = true;
        FakeProcess stuck = FakeProcess.Target(132, Desktop, CurrentSid, CurrentSession);
        stuck.CloseResult = true;
        stuck.CloseDelayPolls = -1;
        stuck.KillThrows = true;
        killFail.Processes.Add(stuck);
        int officials = 0;
        ExpectSafeFailure(delegate
        {
            Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate { }, delegate { officials++; }, killFail);
        });
        Check(stuck.CloseCalls == 1 && stuck.KillCalls == 1 && officials == 0, "falha ao matar impede o oficial");
        Check(killFail.Processes.Count == 1 && stuck.Alive, "processo permaneceu vivo");

        FakeEnvironment survives = new FakeEnvironment();
        survives.ConfirmAnswer = true;
        FakeProcess survivor = FakeProcess.Target(133, Desktop, CurrentSid, CurrentSession);
        survivor.CloseResult = false;
        survivor.KillDies = false;
        survives.Processes.Add(survivor);
        bool survivedOfficial = false;
        ExpectSafeFailure(delegate
        {
            Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate { }, delegate { survivedOfficial = true; }, survives);
        });
        Check(survivor.CloseCalls == 1 && survivor.KillCalls == 1 && !survivedOfficial, "se sobrevive ao kill, nao executa oficial");

        FakeEnvironment closeThrow = new FakeEnvironment();
        closeThrow.ConfirmAnswer = true;
        FakeProcess closeError = FakeProcess.Target(134, Desktop, CurrentSid, CurrentSession);
        closeError.CloseThrows = true;
        closeError.CloseResult = true;
        closeThrow.Processes.Add(closeError);
        bool okAfterCloseThrow = Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate { }, delegate { }, closeThrow);
        Check(okAfterCloseThrow && closeError.CloseCalls == 1 && closeError.KillCalls == 1, "erro no close ainda permite kill verificado");
    }

    private static void OfficialAndRemoveSafety()
    {
        FakeEnvironment cancelled = new FakeEnvironment();
        cancelled.ConfirmAnswer = true;
        List<string> dispatchCalls = new List<string>();
        bool result = Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate(string command) { dispatchCalls.Add(command); }, delegate
        {
            throw new OperationCanceledException("raw-cancel-secret");
        }, cancelled);
        Check(result == false, "cancelamento do oficial retorna false");
        Check(dispatchCalls.Count == 1 && dispatchCalls[0] == "Pause", "cancelamento do oficial nao Remove");

        FakeEnvironment failed = new FakeEnvironment();
        failed.ConfirmAnswer = true;
        List<string> failedDispatch = new List<string>();
        int failedOfficials = 0;
        ExpectSafeFailure(delegate
        {
            Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate(string command) { failedDispatch.Add(command); }, delegate
            {
                failedOfficials++;
                throw new Exception("raw-official-secret");
            }, failed);
        });
        Check(failedOfficials == 1 && failedDispatch.Count == 1 && failedDispatch[0] == "Pause", "falha do oficial nao Remove");

        FakeEnvironment removeFailed = new FakeEnvironment();
        removeFailed.ConfirmAnswer = true;
        List<string> removeDispatch = new List<string>();
        int removeOfficials = 0;
        ExpectSafeFailure(delegate
        {
            Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate(string command)
            {
                removeDispatch.Add(command);
                if (command == "Remove") throw new Exception("raw-remove-secret");
            }, delegate { removeOfficials++; }, removeFailed);
        });
        Check(removeOfficials == 1 && removeDispatch.Count == 2 && removeDispatch[0] == "Pause" && removeDispatch[1] == "Remove", "Remove tentado apos oficial confirmado");
    }

    private static void DispatchFailures()
    {
        foreach (string initial in new string[] { "running", "stopped" })
        {
            FakeEnvironment env = new FakeEnvironment();
            env.ConfirmAnswer = true;
            FakeProcess p = FakeProcess.Target(141, Desktop, CurrentSid, CurrentSession);
            env.Processes.Add(p);
            int officialCalls = 0;
            string expected = initial == "running" ? "Stop" : "Pause";
            List<string> calls = new List<string>();
            ExpectSafeFailure(delegate
            {
                Uninstall.Run(Desktop, delegate { return initial; }, delegate(string command)
                {
                    calls.Add(command);
                    throw new Exception("raw-dispatch-secret");
                }, delegate { officialCalls++; }, env);
            });
            Check(calls.Count == 1 && calls[0] == expected, "so o comando esperado antes da falha: " + initial);
            Check(p.CloseCalls == 0 && p.KillCalls == 0 && officialCalls == 0, "falha de dispatch nao fecha nem desinstala: " + initial);
        }
    }

    private static void NewActivityAfterInactivePrompt()
    {
        FakeEnvironment webStarted = new FakeEnvironment();
        webStarted.ConfirmAnswer = true;
        string state = "stopped";
        webStarted.OnConfirm = delegate { state = "running"; };
        int webDispatch = 0, webOfficial = 0;
        ExpectSafeFailureWithMessage(delegate
        {
            Uninstall.Run(Desktop, delegate { return state; }, delegate { webDispatch++; }, delegate { webOfficial++; }, webStarted);
        }, Uninstall.NewActivityMessage);
        Check(!webStarted.ConfirmActive, "prompt parado antes de abrir Web");
        Check(webDispatch == 0 && webOfficial == 0 && webStarted.SleepCalls == 0, "Web nova nao pode despachar nem matar");

        FakeEnvironment desktopStarted = new FakeEnvironment();
        desktopStarted.ConfirmAnswer = true;
        FakeProcess newDesktop = FakeProcess.Target(151, Desktop, CurrentSid, CurrentSession);
        newDesktop.Name = "newDesktop";
        desktopStarted.OnConfirm = delegate { desktopStarted.Processes.Add(newDesktop); };
        int desktopDispatch = 0, desktopOfficial = 0;
        ExpectSafeFailureWithMessage(delegate
        {
            Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate { desktopDispatch++; }, delegate { desktopOfficial++; }, desktopStarted);
        }, Uninstall.NewActivityMessage);
        Check(newDesktop.CloseCalls == 0 && newDesktop.KillCalls == 0 && desktopDispatch == 0 && desktopOfficial == 0, "Desktop novo nao pode ser fechado");

        FakeEnvironment raceDesktop = new FakeEnvironment();
        raceDesktop.ConfirmAnswer = true;
        FakeProcess lateDesktop = FakeProcess.Target(152, Desktop, CurrentSid, CurrentSession);
        List<string> raceCalls = new List<string>();
        int raceOfficial = 0;
        ExpectSafeFailureWithMessage(delegate
        {
            Uninstall.Run(Desktop, delegate { return "stopped"; }, delegate(string command)
            {
                raceCalls.Add(command);
                if (command == "Pause") raceDesktop.Processes.Add(lateDesktop);
            }, delegate { raceOfficial++; }, raceDesktop);
        }, Uninstall.NewActivityMessage);
        Check(raceCalls.Count == 1 && raceCalls[0] == "Pause" && raceOfficial == 0, "desiste apos Pause sem Stop/Remove");
        Check(lateDesktop.CloseCalls == 0 && lateDesktop.KillCalls == 0, "Desktop aberto depois do Pause nao pode ser morto");

        FakeEnvironment raceWeb = new FakeEnvironment();
        raceWeb.ConfirmAnswer = true;
        string webState = "stopped";
        List<string> raceWebCalls = new List<string>();
        int raceWebOfficial = 0;
        ExpectSafeFailureWithMessage(delegate
        {
            Uninstall.Run(Desktop, delegate { return webState; }, delegate(string command)
            {
                raceWebCalls.Add(command);
                if (command == "Pause") webState = "paused";
            }, delegate { raceWebOfficial++; }, raceWeb);
        }, Uninstall.NewActivityMessage);
        Check(raceWebCalls.Count == 1 && raceWebCalls[0] == "Pause" && raceWebOfficial == 0, "Web aberta depois do Pause aborta sem matar");
    }

    private static void AdapterFlagsAndPath()
    {
        Check(Uninstall.ValidateExecutablePath(Desktop + "\\") == Executable, "caminho absoluto normalizado");
        Check(String.Equals(Uninstall.ValidateExecutablePath(Desktop.ToLowerInvariant()), Executable, StringComparison.OrdinalIgnoreCase), "caminho minusculo tambem e absoluto");
        string unc = Uninstall.ValidateExecutablePath(@"\\server\share\DeepSeek Harness");
        Check(unc == @"\\server\share\DeepSeek Harness\DeepSeek Harness.exe", "UNC absoluto: " + unc);
        uint activeFlags = Uninstall.PromptFlags(true, true);
        Check((activeFlags & 0x4) != 0, "MB_YESNO");
        Check((activeFlags & 0x100) != 0, "default Nao = MB_DEFBUTTON2");
        Check((activeFlags & 0x30) == 0x30, "icone de alerta no ativo");
        Check((activeFlags & 0x10000) != 0, "MB_SETFOREGROUND");
        uint inactiveFlags = Uninstall.PromptFlags(true, false);
        Check((inactiveFlags & 0x30) == 0x20, "icone de pergunta no inativo");
        Check((inactiveFlags & 0x100) != 0, "default Nao no inativo");
        uint defaultYesFlags = Uninstall.PromptFlags(false, false);
        Check((defaultYesFlags & 0x300) == 0, "MB_DEFBUTTON1 quando defaultNo=false");
        ExpectSafeFailureWithMessage(delegate
        {
            Uninstall.Run(Desktop, delegate { return "unknown"; }, delegate { }, delegate { });
        }, Uninstall.StateFailureMessage);
    }

    private static void ExpectSafeFailureWithMessage(Action action, string expectedMessage)
    {
        try
        {
            action();
        }
        catch (InvalidOperationException error)
        {
            Check(error.Message == expectedMessage, "mensagem segura esperada: " + expectedMessage + " / recebida: " + error.Message);
            Check(error.InnerException == null, "nao expor excecao interna");
            return;
        }
        throw new Exception("era esperada falha segura: " + expectedMessage);
    }

    private static int EnvIndex(List<string> events, string value)
    {
        int index = events.IndexOf(value);
        if (index < 0) throw new Exception("evento ausente: " + value + " em " + String.Join(",", events.ToArray()));
        return index;
    }

    private static void ExpectSafeFailure(Action action)
    {
        try
        {
            action();
        }
        catch (InvalidOperationException error)
        {
            Check(!String.IsNullOrEmpty(error.Message), "mensagem segura vazia");
            Check(error.InnerException == null, "nao expor excecao interna");
            Check(error.Message.IndexOf("raw-", StringComparison.OrdinalIgnoreCase) < 0, "nao vazar excecao bruta");
            return;
        }
        throw new Exception("era esperada falha segura");
    }

    private sealed class FakeEnvironment : Uninstall.IEnvironment
    {
        public string CurrentUserSid { get { return CurrentSid; } }
        public int CurrentSessionId { get { return CurrentSession; } }
        public DateTime UtcNow { get { return clock; } }
        public bool ConfirmAnswer;
        public int ConfirmCalls;
        public string ConfirmTitle;
        public string ConfirmMessage;
        public bool ConfirmDefaultNo;
        public bool ConfirmActive;
        public bool ConfirmThrow;
        public Action OnConfirm = null;
        public List<string> Events = null;
        public bool FindThrow;
        public int FindCalls;
        public string LastExecutablePath;
        public int SleepCalls;
        public int SleepAdvanceMs = 1000;
        public readonly List<Uninstall.DesktopProcess> Processes = new List<Uninstall.DesktopProcess>();
        private DateTime clock = new DateTime(2026, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        public bool Confirm(string title, string message, bool defaultNo, bool active)
        {
            ConfirmCalls++;
            ConfirmTitle = title;
            ConfirmMessage = message;
            ConfirmDefaultNo = defaultNo;
            ConfirmActive = active;
            if (Events != null) Events.Add("confirm");
            if (ConfirmThrow) throw new Exception("raw-confirm-secret");
            if (OnConfirm != null) OnConfirm();
            return ConfirmAnswer;
        }

        public IList<Uninstall.DesktopProcess> FindDesktopProcesses(string executablePath)
        {
            FindCalls++;
            LastExecutablePath = executablePath;
            if (FindThrow) throw new Exception("raw-scan-secret");
            return Processes;
        }

        public void Sleep(int milliseconds)
        {
            SleepCalls++;
            clock = clock.AddMilliseconds(SleepAdvanceMs);
        }
    }

    private sealed class FakeProcess : Uninstall.DesktopProcess
    {
        public string Name = "proc";
        public int ProcessId;
        public string Path;
        public string Sid;
        public int Session;
        public bool Alive = true;
        public bool CloseResult = false;
        public int CloseDelayPolls = -1;
        public int PendingClose;
        public bool CloseThrows = false;
        public bool KillThrows = false;
        public bool KillDies = true;
        public int CloseCalls;
        public int KillCalls;
        public int AliveCalls;
        public List<string> Events = null;

        public static FakeProcess Target(int id, string desktop, string sid, int session)
        {
            FakeProcess p = new FakeProcess();
            p.ProcessId = id;
            p.Path = System.IO.Path.Combine(desktop, "DeepSeek Harness.exe");
            p.Sid = sid;
            p.Session = session;
            return p;
        }

        internal override int Id { get { return ProcessId; } }
        internal override string ExecutablePath { get { return Path; } }
        internal override int SessionId { get { return Session; } }
        internal override string OwnerSid { get { return Sid; } }

        internal override bool IsAlive()
        {
            AliveCalls++;
            if (!Alive) return false;
            if (PendingClose > 0)
            {
                PendingClose--;
                if (PendingClose == 0)
                {
                    Alive = false;
                    return false;
                }
            }
            return true;
        }

        internal override bool RequestClose()
        {
            CloseCalls++;
            if (Events != null) Events.Add(Name + ":close");
            if (CloseThrows) throw new Exception("raw-close-secret");
            if (!Alive || !CloseResult) return false;
            if (CloseDelayPolls == 0) Alive = false;
            else if (CloseDelayPolls > 0) PendingClose = CloseDelayPolls;
            return true;
        }

        internal override void Kill()
        {
            KillCalls++;
            if (Events != null) Events.Add(Name + ":kill");
            if (KillThrows) throw new Exception("raw-kill-secret");
            if (KillDies) Alive = false;
        }
    }
}
