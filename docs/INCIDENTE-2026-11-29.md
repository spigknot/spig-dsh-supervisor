# Incidente de 29/11/2026 — DSH indisponível após travamento do Windows

Horários de Brasília. O supervisor foi reativado, a tarefa de logon voltou a apontar para a instalação do plugin e o DSH voltou a responder na porta 3080.

## Linha do tempo

| Horário | Evento |
| --- | --- |
| 17h47 | Última gravação registrada de `cordis.patch.yml`. Esse horário não estabelece quando o conteúdo foi perdido. |
| 22h23 | O Windows registrou um desligamento inesperado. |
| 22h24 | O supervisor da cópia instalada iniciou e tentou relançar o DSH. Os processos encerravam em poucos segundos. |
| 22h45 | O Windows iniciou novamente. O DSH continuou indisponível. |
| Durante o diagnóstico | A tarefa do Agendador apontava para os scripts do repositório. O supervisor dessa cópia também relançava o DSH repetidamente, sem que o servidor abrisse a porta 3080. |
| 23h01 | O arquivo do perfil foi restaurado e o supervisor relançou o DSH com sucesso. Em seguida, a tarefa e os atalhos voltaram a usar a cópia instalada. |

## Diagnóstico

O log de inicialização do DSH mostrou `YAMLException: null byte is not allowed in input (1:1)` ao ler `C:\Users\Gustavo\.dsh\profiles\web\cordis.patch.yml`. A inspeção confirmou que todos os **52.110 bytes** desse arquivo eram nulos. O DSH abortava antes de disponibilizar o servidor web. O supervisor continuava cumprindo a função de relançar o processo, mas cada nova tentativa encontrava o mesmo arquivo inválido. O resultado `0` registrado pelo Agendador para uma execução da tarefa não demonstrava que o servidor web estava pronto.

Os registros confirmam o desligamento inesperado e a corrupção do YAML. Eles não identificam o processo responsável pela gravação nem estabelecem quando o conteúdo foi perdido. O YAML é parte do perfil local do DSH e fica fora dos repositórios dos plugins.

Durante o diagnóstico, a tarefa **DSH Browser Supervisor** apontava para `D:\Projetos\spig-dsh-supervisor\autostart\dsh-autostart`. O plugin espera controlar a cópia preparada em `%USERPROFILE%\.dsh\plugins\spig-dsh-supervisor\autostart\runtime`. Essa divergência afetava o controle da instalação. O erro de leitura do YAML impedia a inicialização do DSH.

## Recuperação

1. Procurei cópias válidas do YAML nos backups do perfil e nos arquivos da migração. A mais recente que encontrei foi `cordis.patch.yml.bak-vision`, de **21/11**, com **5.743 bytes**.
2. Substituí o YAML ativo em uma única operação e preservei o arquivo corrompido na mesma pasta como `cordis.patch.yml.corrupt-20261129-230111`. A restauração se limitou ao YAML do perfil. As credenciais, as sessões e o código dos plugins foram preservados.
3. O supervisor que estava em execução relançou o DSH automaticamente. A rota `http://127.0.0.1:3080/__dsh_health` passou a responder HTTP 200 com corpo `ok`.
4. Executei o instalador da cópia preparada pelo plugin a partir de uma sessão externa à árvore de processos do DSH. O instalador encerrou a instância da cópia de desenvolvimento, recadastrou a tarefa para o logon interativo de `GUSTAVO\Gustavo` e atualizou o atalho do painel e o comando `dsh web`. O modo `lan-tailscale` continuou configurado na porta 3080, sem tela de login do DSH.

## Verificação e limites

O comando `& .\ops\audit-supervisor.ps1 -DshHome "$env:USERPROFILE\.dsh" -ExpectedBindMode lan-tailscale` terminou com código 0. A auditoria confirmou a tarefa, os processos, o dono da porta, a cópia instalada, o comando, o atalho, o modo de rede e a rota de saúde.

A interface do DSH respondeu HTTP 200 neste PC tanto em `http://127.0.0.1:3080/` quanto em `http://taguai.tail362d30.ts.net:3080/`. A tarefa recadastrada iniciou na sessão atual. Um novo reboot para verificar o disparo automático ficou fora dessa validação.

Preferências gravadas no YAML depois de 21/11 podem precisar ser reaplicadas. O arquivo corrompido não continha texto recuperável dessas alterações.
