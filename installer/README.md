# Spig DSH Setup — projeto e manutenção

**Objetivo:** um bootstrapper gráfico por usuário para Windows x64, separado do bundle. O instalador atende à primeira instalação; não migra tarefas de outra árvore nem reinstala o Desktop por cima de uma versão diferente. O padrão é só 127.0.0.1. LAN + Tailscale exige autorização explícita e não cria regras de firewall. A tarefa entra no logon interativo, não no boot pré-login.

## Desenho

1. WinForms no .NET Framework do Windows. Um EXE, sem exigir Git, npm, PowerShell 7 ou Node prévio. O usuário escolhe a rede e, opcionalmente, o Toolkit. Não pede credenciais de IA.
2. Verificar colisões antes de alterar o perfil. Buscar binários oficiais fixados por versão e SHA-256; aproveitar o Desktop compatível e Node adequado quando presentes. Node portátil local para o Supervisor, sem substituir o Node da máquina. Não alterar exigências de versão dos plugins.
3. Empacotar o Supervisor do próprio commit via `npm pack` com sua lista de distribuição. Manter os tarballs em pasta persistente, pois o perfil referencia as dependências locais. Usar a CLI do Desktop no perfil `web`, conferir a seleção dos bundles e usar a sincronização do próprio Supervisor, nunca duplicar a lista de arquivos, a tarefa ou o proxy no assistente.
4. Instalar a partir da árvore staged. Verificar a saúde com prova de propriedade antes de abrir a URL. Falhas são interrompidas por etapa; não apagar nem resetar o perfil. Testes offline usam diretórios temporários e processos simulados. O fluxo manual continua disponível sem o EXE.

## Compatibilidade e manutenção

- Windows 10/11 x64 com .NET Framework 4.8, Windows PowerShell, Agendador e VBScript (recurso opcional nas versões mais recentes). Execute pelo Explorador, com o usuário de destino, fora de um terminal do próprio DSH. Use o instalador oficial do Desktop para uma instalação em local não padrão; este assistente procura somente os locais padrão.
- DSH Desktop `0.2.2-rc.5` do canal oficial, Node ≥22.15 dos diretórios padrão ou `24.24.0` portátil, Toolkit opcional `2.4.0-rc.1` (`f6084cb`). São versões fixas, não uma solicitação de downgrade. Não há bloqueio de atualizações que o próprio Desktop venha a fazer. Uma mudança no arquivo remoto gera recusa por SHA-256, não execução sem verificação.
- `%LOCALAPPDATA%\Programs\nodejs\node.exe` é o destino do Node portátil quando necessário, reconhecido pelo Supervisor; `%LOCALAPPDATA%\Spig\DSH Setup` guarda os arquivos de instalação e, se o destino do Node já estiver ocupado por uma versão antiga, uma cópia portátil separada. **Não remova essa pasta enquanto usar a instalação.** O `DSH_HOME` padrão é `%USERPROFILE%\.dsh`. O instalador não substitui tarefas existentes; para desativar o logon use Configurações → Supervisor antes de remover o plugin. O Node privado não substitui uma instalação global do Node para desenvolvimento.
- Se o perfil já recebeu o plugin mas a criação da tarefa falhou, não apague o perfil. Abra o Web pelo comando original `"%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd" web` no Prompt de Comando, confirme os plugins, instale Node LTS se necessário e ative o logon em Configurações → Supervisor. Para erros após o registro, consulte [recuperação](../RECOVERY.md). O assistente não promete rollback das instalações de terceiros.

## Build e checklist de release

No Windows, a partir da raiz, com Node 24, npm, Git e .NET Framework 4.8:

```powershell
npm run build && npm run check && npm test
./installer/build.ps1 -OutputDir "$env:TEMP\spig-output"
```

O build executa testes do bootstrap e da janela com instalações simuladas, empacota o plugin (sem `installer/`), compila o EXE e confere entradas, versão, recursos e hash. O CI Windows também roda em mudanças do Supervisor; não executa uma instalação no host do desenvolvedor.

Antes de distribuir uma adaptação:

1. Revisar o contrato: `dsh plugin --profile web add`, formato do manifesto Web, dependências, `syncAutostartRuntime`, `SupervisorStore`, `-BindMode`, `-NodePath`, `-DshInstallDir`, tarefa, porta e resposta de `-Status -ProbeHealth`. Ao trocar downloads, conferir origem, assinatura dos binários oficiais e hashes. Não desativar gates de versão do DSH.
2. Incrementar `installer/VERSION` e testar ambos os modos, o padrão local e os bloqueios. No Windows descartável, validar instalação completa, logoff/logon, `http://127.0.0.1:3080/__dsh_health` (`200 ok`), botão reiniciar e ativação dos plugins. Nunca usar o host ativo para esse teste.
3. Após aprovação para publicar, a partir de commit limpo no GitHub e CI verde, publicar um **novo** tag `setup-vX.Y.Z` para aquele SHA, com `Spig-DSH-Setup.exe` e `Spig-DSH-Setup.exe.sha256`. Não substituir assets de releases antigas. Validar o download público e o hash. Se o GitHub criar um rascunho, concluir com `gh release edit setup-vX.Y.Z --draft=false`. Manter a release do Setup como latest para o link estável da raiz.

## Decisões de distribuição

Versão do instalador independente de `package.json`. Uma alteração de contrato do Supervisor requer revisão do instalador, incremento de versão e nova release `setup-vX.Y.Z`. O CI compara o código de produção em `installer/` com a última tag `setup-v*` e recusa reutilizar uma versão já publicada após mudanças no assistente. Ele não identifica sozinho toda incompatibilidade semântica no Supervisor: revisar o checklist. Mudanças internas do plugin não publicam nada automaticamente. A publicação é intencional e o plugin continua instalável diretamente pelo GitHub. O executável não contém o Desktop nem o Node, apenas o pacote do plugin, o assistente e o código de integração.
