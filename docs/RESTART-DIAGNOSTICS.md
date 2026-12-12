# Diagnóstico do botão Reiniciar

## O que deve acontecer

Um clique no endereço supervisionado abre uma espera que não depende do componente do botão. O cliente registra uma tentativa, faz **um** RPC e só navega quando o proxy anuncia uma geração diferente da anterior. O documento de destino instala a própria espera antes do JavaScript do DSH. A espera só termina quando o cliente do Supervisor renderiza sua contribuição no shell e consegue completar um RPC na nova conexão. Se o documento não confirmar a abertura, são permitidas até duas novas tentativas de abrir a interface, nunca um novo RPC de reinício. Se a recuperação falhar, fica disponível um link para abrir manualmente.

`/__dsh_health` exige HTTP 200 com corpo exato `ok`, sem redirecionamento. Assim como a consulta de `ready`, inicia um login no upstream ou acompanha um já em andamento; não aceita um resultado anterior do cache de cinco minutos. Não comprova que a interface está disponível. `GET /__dsh_restart_status` informa `protocol`, `revision` (hash curto do proxy), `generation` (identidade do processo) e `ready` (credenciais disponíveis). Não contém tokens. Compare a revisão servida com o hash do proxy staged; `supervisorOutdated` só cobre o launcher PowerShell. Se o novo botão não reconhecer o protocolo do proxy, ele recusa o reinício. Atualize o runtime antes de recarregar o wrapper pela rota de manutenção descrita em [PROFILE-RECOVERY.md](PROFILE-RECOVERY.md). Não confunda atualizar a aba com recarregar o wrapper.

## Distinguir queda, conflito de porta e falha de controle

- Compare o horário local de `logs/launcher-*.log` com o UTC de `run/restart-attempts.log`. Um pedido aceito não comprova que a nova instância abriu.
- `ready-collision` significa que o wrapper atende à sonda local, mas há outros processos em endereços diferentes na mesma porta. Verifique o acesso externo separadamente. Não encerre processos com base em PIDs históricos. O supervisor preserva a instância e adia o checkpoint até a posse exclusiva.
- `unknown` não prova indisponibilidade. Investigue o inventário TCP e a propriedade do loopback antes de intervir. Apenas `not-ready` repetido três vezes após a carência de 180 s justifica reinício por saúde.
- `healthDetail` em `-Status -ProbeHealth` identifica donos, exclusividade no loopback e o resultado da sonda (`ok`, `skipped`, `timeout`, `http-503`, `body-invalid` ou `error`). O código HTTP varia conforme a resposta.
- `stop unconfirmed` indica que a parada não foi comprovada. Confira a identidade e o horário de criação do processo antes de outra tentativa; não apague o registro para forçar uma partida.
- `could not reserve restart` indica falha de acesso ao estado, carimbo inválido ou bloqueio. Verifique permissões e concorrência antes de tentar de novo. Não apague o bloqueio de um processo ativo.
- Ao investigar uma falha, registre somente horário, PIDs, categoria da escuta, resultado HTTP e etapa da operação. Não publique endereços privados, cookies, comandos brutos ou conteúdos de respostas.

## Capturar uma falha sem perder a evidência

1. Na aba afetada, habilite **Preserve log** no Console e no Network do DevTools. Use cache normal na primeira tentativa. Anote T0, a revisão e geração de `GET /__dsh_restart_status` e clique uma só vez. Só faça a tentativa no ambiente real com autorização.
2. Registre a hora do `Reconnecting`, do eventual branco e da primeira UI interativa. No Console filtre `[supervisor/restart]`: `request`, `rpc-accepted` ou `rpc-unconfirmed`, `navigate`, `document`, `document-unavailable`, `ui-timeout`, `retry`, `ui-ready`. Junte o ID opaco ao `request id=…` de `run/restart-attempts.log`. Cruze a troca de geração com `run/boot-trace.log` (início do wrapper, porta disponível e primeiro health).
3. No Network, confirme se houve uma requisição **Document** no topo; o fetch de status não conta. Se não houve, investigue o último estágio do runner e compare as gerações. Se houve 404, verifique origem e revisão carregada pelo proxy. Se houve 503, veja se foi indisponibilidade do upstream, mudança de geração ou documento incompatível. Se o documento chegou mas faltou `ui-ready`, registre a primeira falha de script, de conexão ou de RPC, e se o shell chegou a montar. Não atribua o sintoma a um temporizador apenas pela duração.
4. Só depois da captura, abra pelo link manual e compare o resultado com a tentativa automática. Compartilhe apenas horários, IDs opacos, rotas sanitizadas, status e mensagens sem credenciais. Não compartilhe HAR bruto, cookies, tokens, URLs com parâmetros sensíveis nem linhas de comando completas.

## Verificação segura

Rode `npm run build`, `npm run check` e `npm test`. Os testes de Restart usam RPC simulado e HTTP em portas efêmeras; não devem tocar no Scheduler, no perfil efetivo ou na porta 3080. A verificação com Chromium em fixture é separada da aceitação no DSH real. Para executá-la, defina `SPIG_RESTART_BROWSER` com o caminho de um Chromium instalado e `SPIG_RESTART_BROWSER_TMP` com o diretório temporário autorizado; rode `npm test -- test/restart-browser.test.mjs`. Sem essas variáveis o cenário é opcional. O teste usa o watchdog real e clica no documento que ficou visível. Para aceitar a implantação, registre a revisão do cliente e do proxy em execução e confirme, no mesmo navegador e na mesma aba, que a UI ficou interativa após um só clique, sem F5. Health 200, iframe oculto e spinner não atendem a esse critério. Se só o gate local passou, mantenha a aceitação real pendente.
