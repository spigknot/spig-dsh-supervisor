# Spig DSH Setup — projeto e manutenção

**Objetivo:** um bootstrapper gráfico por usuário para Windows x64, separado do bundle. O instalador atende à primeira instalação e ao reparo da mesma instalação; não migra tarefas de outra árvore nem reinstala o Desktop por cima de uma versão diferente. Desde a versão 1.1.0, o Setup sempre registra `lan-tailscale`: dispositivos que alcançarem a porta 3080 pela LAN ou pelo Tailscale poderão controlar o DSH sem senha. O Setup não instala o Tailscale nem cria regras de firewall. A instalação manual do plugin mantém o padrão local. A tarefa entra no logon interativo, não no boot pré-login.

## Desenho

1. WinForms no .NET Framework do Windows. Um EXE, sem exigir Git, npm, PowerShell 7 ou Node prévio. O Toolkit vem incluído e marcado por padrão; a caixa permite não o instalar em perfis novos. Não pede credenciais de IA.
2. Verificar colisões antes de alterar o perfil. Buscar binários oficiais fixados por versão e SHA-256; aproveitar o Desktop compatível e Node adequado quando presentes. Node portátil local para o Supervisor, sem substituir o Node da máquina. Não alterar exigências de versão dos plugins.
3. Empacotar o Supervisor do próprio commit via `npm pack` com sua lista de distribuição. Manter os tarballs em pasta persistente, pois o perfil referencia as dependências locais. Usar a CLI do Desktop no perfil `web`, conferir a seleção dos bundles e usar a sincronização do próprio Supervisor, nunca duplicar a lista de arquivos, a tarefa ou o proxy no assistente.
4. Instalar a partir da árvore staged. Verificar a saúde com prova de propriedade antes de abrir a URL. Falhas são interrompidas por etapa; não apagar nem resetar o perfil. Testes offline usam diretórios temporários e processos simulados. O fluxo manual continua disponível sem o EXE.

## Compatibilidade e manutenção

- Windows 10/11 x64 com .NET Framework 4.8, Windows PowerShell, Agendador e VBScript (recurso opcional nas versões mais recentes). Execute pelo Explorador, com o usuário de destino, fora de um terminal do próprio DSH. Use o instalador oficial do Desktop para uma instalação em local não padrão; este assistente procura somente os locais padrão.
- Setup `1.5.0`: DSH Desktop `0.3.0-rc.5` do canal oficial, Node `^24.22.3 || >=26.13.1` dos diretórios padrão ou `24.24.0` portátil, Supervisor `1.1.0` e Toolkit `2.5.0-rc.1` incorporados no EXE. São versões fixas, não uma solicitação de downgrade. Não há bloqueio de atualizações que o próprio Desktop venha a fazer. Uma mudança no arquivo remoto gera recusa por SHA-256, não execução sem verificação.
- `%LOCALAPPDATA%\Programs\nodejs\node.exe` é o destino do Node portátil quando necessário, reconhecido pelo Supervisor; `%LOCALAPPDATA%\Spig\DSH Setup` guarda os arquivos de instalação e, se o destino do Node já estiver ocupado por uma versão antiga, uma cópia portátil separada. **Não remova essa pasta enquanto usar a instalação.** O `DSH_HOME` padrão é `%USERPROFILE%\.dsh`. O instalador só repara a tarefa se ela corresponder ao usuário e à instalação reconhecidos; para desativar o logon use Configurações → Supervisor antes de remover o plugin. O Node privado não substitui uma instalação global do Node para desenvolvimento.
- Se o perfil já recebeu o plugin mas a criação da tarefa falhou, não apague o perfil. Abra o Web pelo comando original `"%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" web` no Prompt de Comando, confirme os plugins, instale Node LTS se necessário e ative o logon em Configurações → Supervisor. Para erros após o registro, consulte [recuperação](../RECOVERY.md). O assistente não promete rollback das instalações de terceiros.

## Reinstalação e desinstalação

O desinstalador do DeepSeek Harness Desktop não é o desinstalador do Supervisor. No Windows ele normalmente preserva o `DSH_HOME` e a tarefa de logon é registrada separadamente pelo plugin. **Não apague `.dsh` nem exclua uma tarefa apenas pelo nome.**

- **Para reinstalar:** a partir do Setup 1.1.1, execute o EXE novamente pelo Explorador, com o mesmo usuário, perfil e diretório padrão. Não é preciso remover a tarefa LAN + Tailscale antes. O assistente verifica a identidade e a ação completa, repara o registro quando a porta está livre e não reinicia um serviço já reconhecido na 3080. A abertura depende da prova de saúde do Supervisor. Marcar Toolkit adiciona o plugin; desmarcar não remove um Toolkit já instalado.
- **Perfil preservado:** só são reaproveitados plugins ativos com dependência `file:` de `packages/<GUID>/<nome>.tgz` do próprio Setup. Pare o Web antes de alterar os pacotes. Com o Desktop já na versão alvo, a CLI reinstala pacotes incompletos e substitui o Supervisor 1.0.0 e o Toolkit 2.4.0-rc.1 gerenciados. Se a tarefa já estiver servindo o Web ou se a versão for desconhecida, a troca é recusada. A reinstalação não faz uma limpeza geral nem migra plugins manuais. Não edite o manifesto para contornar um bloqueio.
- **Bloqueios intencionais:** tarefa de outra conta, perfil, local ou nível de privilégio; tarefa desativada, modo somente local ou argumentos inesperados; porta em disputa; plugin manual ou desativado; Desktop incompatível. Confira o Agendador de Tarefas e o DSH Control. Uma tarefa local antiga não é convertida silenciosamente em acesso pela LAN.
- **Para desinstalar sem o auxiliar do Setup 1.2.0:** desative primeiro *Iniciar o DSH após o logon no Windows* em Configurações → Supervisor. Desativar apenas o plugin não remove a tarefa. Feche o DSH, remova o plugin se desejado e só então desinstale o Desktop. Seus dados ficam separados do aplicativo.

## Bandeja e remoção assistida (Setup 1.2.0)

O Setup instala um auxiliar WinForms independente da árvore do Web. O registro `Run` da conta inicia uma única bandeja no logon; fechar o Web pelo menu não encerra o auxiliar. O controle usa o dispatcher staged e não faz busca por nome de processo para parar o Web. A bandeja e a desinstalação serializam comandos; uma leitura inconclusiva não autoriza matar processos.

Para a instalação padrão por usuário, a ação interativa **Aplicativos instalados → DeepSeek Harness → Desinstalar** chama o auxiliar antes do desinstalador oficial. Somente a entrada HKCU reconhecida e o caminho oficial fixo são aceitos. O comando original fica registrado para recuperação; não há substituição de binários nem alteração do comando silencioso. A confirmação precede a parada, e a remoção do logon só ocorre após confirmar a saída do desinstalador e a remoção do aplicativo. O perfil e os pacotes persistentes continuam disponíveis para reinstalar. Se a remoção falhar após parar, use **Iniciar** na bandeja.

O executável oficial aberto diretamente, desinstalações silenciosas, instalações por máquina e versões que reescrevam a entrada do Windows não passam pelo auxiliar. Nesses casos use **Parar** antes. Execute novamente o Setup compatível para restaurar a integração.

## Build e checklist de release

No Windows, a partir da raiz, com Node 24, npm, Git e .NET Framework 4.8:

```powershell
npm run build && npm run check && npm test
./installer/build.ps1 -OutputDir "$env:TEMP\spig-output"
```

O build executa testes do bootstrap e da janela com instalações simuladas, empacota o plugin (sem `installer/`), compila o EXE e confere entradas, versão, recursos e hash. O CI Windows também roda em mudanças do Supervisor; não executa uma instalação no host do desenvolvedor.

Antes de distribuir uma adaptação:

1. Revisar o contrato: `dsh plugin --profile web add`, formato do manifesto Web, dependências, `syncAutostartRuntime`, `SupervisorStore`, `-BindMode`, `-NodePath`, `-DshInstallDir`, tarefa, porta e resposta de `-Status -ProbeHealth`. Ao trocar downloads, conferir origem, assinatura dos binários oficiais e hashes. Não desativar gates de versão do DSH.
2. Incrementar `installer/VERSION` e testar com e sem Toolkit, conferindo `lan-tailscale` nos dois casos e os bloqueios de segurança. No Windows descartável, validar instalação completa, logoff/logon, `http://127.0.0.1:3080/__dsh_health` (`200 ok`), botão reiniciar e ativação dos plugins. Conferir também a bandeja após fechar o assistente: Parar → Iniciar → Reiniciar, logon seguinte, desinstalar pelo Windows com **Não** (nada muda), depois **Sim** (verificar saída do Web e Desktop, remoção da tarefa e do ícone), e reinstalar preservando o perfil. Nunca usar o host ativo para esse teste.
3. Após aprovação para publicar, a partir de commit limpo no GitHub e CI verde, crie e envie uma **nova tag anotada** `setup-vX.Y.Z` para aquele SHA. O workflow **Windows Setup** compila e publica automaticamente `Spig-DSH-Setup.exe` e `Spig-DSH-Setup.exe.sha256`, mantendo a release como latest. Não substitua assets de releases antigas. O procedimento completo, com validação de tag, build, publicação e verificação pública, está em [UPDATE.md](../UPDATE.md). Se o GitHub criar um rascunho, conclua com `gh release edit setup-vX.Y.Z --draft=false`.

## Decisões de distribuição

Versão do instalador independente de `package.json`. Uma alteração de contrato do Supervisor requer revisão do instalador, incremento de versão e nova release `setup-vX.Y.Z`. O CI compara o código de produção em `installer/` com a última tag `setup-v*` e recusa reutilizar uma versão já publicada após mudanças no assistente. Ele não identifica sozinho toda incompatibilidade semântica no Supervisor: revisar o checklist. Mudanças internas do plugin não publicam nada automaticamente. A publicação é intencional e o plugin continua instalável diretamente pelo GitHub. O executável não contém o Desktop nem o Node. Ele incorpora o Supervisor e o Toolkit, o assistente e o código de integração. O Toolkit vem de `installer/vendor/spig-dsh-toolkit-2.5.0-rc.1.tgz` (SHA-256 `6aef5f77d1dfe5f9f0b02a31b513c69214a4870ea7b939c008529b6c1359e264`); conferir o pacote ao mudar de versão, inclusive patches e metadados. Ver [desenho de migração](../docs/dsh-030-windows.md).
