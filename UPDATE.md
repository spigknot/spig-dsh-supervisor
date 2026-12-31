# UPDATE.md — publicação de versão do Spig DSH Setup

Este documento é o procedimento operacional para publicar uma nova versão do
instalador Windows (`Spig-DSH-Setup.exe`). A partir do Setup **1.4.0**, a
publicação é iniciada por uma **tag anotada `setup-vX.Y.Z`** enviada ao GitHub,
e o workflow **Windows Setup** compila, testa, cria a release e envia os dois
assets automaticamente.

> Regra de ouro: nunca reutilize uma versão já publicada. `installer/VERSION`,
> a tag `setup-vX.Y.Z` e o título da release devem usar exatamente o mesmo
> `X.Y.Z`.

## Política de versões (obrigatória)

O Setup ([installer/VERSION](installer/VERSION)) e o plugin Supervisor
([package.json](package.json)) têm versões independentes. Antes de publicar,
classifique a mudança desde a última tag `setup-v*` e siga a tabela:

| O que mudou | `installer/VERSION` | `package.json` (plugin) | Release |
|---|---|---|---|
| Só o instalador (assistente, integração, build, empacotamento, dependências do Setup) | Incrementar | Manter | Novo Setup `setup-vX.Y.Z`, só com a nova versão do Setup |
| O plugin Supervisor (qualquer arquivo publicado do pacote: `src/`, `lib/`, `autostart/`, `locale/`, patches, `package.json` etc.) | Incrementar | Incrementar | Novo Setup `setup-vX.Y.Z`, já embutindo o plugin novo; o tarball do plugin sai na versão nova |
| Instalador e plugin | Incrementar | Incrementar | Novo Setup `setup-vX.Y.Z` com o plugin novo embutido |

- **Plugin mudou ⇒ Setup novo.** Toda versão nova do plugin Supervisor deve
  ser publicada junto com um Setup novo, na mesma tag, para que instalações
  novas e offline recebam o plugin atualizado embutido. O `installer/build.ps1`
  roda `npm pack` no commit da tag, portanto o EXE já embute o plugin desse
  commit; não edite nem copie o tarball à mão.
- **Só o instalador mudou ⇒ plugin não muda de versão.** Não incremente
  `package.json` só porque o Setup mudou. O build regera o tarball do plugin na
  mesma versão (para o asset avulso da release); ele continua sendo o mesmo
  plugin, e não há release de plugin só por causa do Setup. É natural que os
  bytes do `.tgz` sejam diferentes, por exemplo quando o `README.md`
  empacotado muda.
- **Sem mudança publicada, sem release.** Alterações restritas a testes,
  documentação ou CI que não alterem o instalador nem o pacote publicado do
  plugin não exigem nova versão de nenhum dos dois.
- **Toolkit embutido é sempre renovado.** Sempre que o Setup for atualizado —
  por mudança só no instalador ou por mudança no plugin Supervisor — o
  procedimento busca no GitHub a versão mais recente do Toolkit
  (`spigknot/spig-dsh-toolkit`) compatível com o DSH que o Setup instala e
  deixa essa cópia embutida no instalador. Não reaproveite a cópia de reserva
  de uma release anterior: ela precisa ser a versão mais recente compatível
  encontrada no momento da preparação, com o SHA-256 publicado conferido. A
  busca feita durante a instalação (com a caixa do Toolkit marcada) continua
  existindo; a cópia embutida é a reserva para quando o GitHub não responder e
  fica na mesma versão renovada.
- O gate automático `node installer/version.mjs` compara apenas `installer/`
  com a última tag `setup-v*`: ele exige subir `installer/VERSION` quando o
  instalador muda, mas não detecta mudanças do plugin. A regra
  "plugin mudou ⇒ Setup novo" é conferida no checklist abaixo antes de taguear
  (e pode vir a ser automatizada no CI).

## Automação

O gatilho é a tag — não é necessário executar o build ou `gh release create`
manualmente:

```powershell
$version = (Get-Content installer/VERSION -Raw).Trim()
git tag -a "setup-v$version" -m "Spig DSH Setup $version"
git push origin "setup-v$version"
```

O workflow `.github/workflows/setup.yml` reage a essa tag e executa, em
`windows-latest`:

1. checkout completo do commit marcado;
2. validação da versão contra as tags `setup-v*` já existentes;
3. testes de instalação e contratos do Supervisor;
4. `installer/build.ps1`, que compila o executável, gera o `.sha256` e verifica
   o pacote, além de exportar o tarball avulso do plugin (`spig-dsh-supervisor-<versão>.tgz`) e seu `.sha256`;
5. upload do EXE, do tarball do plugin e dos respectivos checksums como assets da release `setup-vX.Y.Z`;
6. verificação pública do download e dos hashes antes de concluir.

A automação não é executada pelo build local nem pelo instalador: ela vive no
workflow e é disparada pela tag (ou por `workflow_dispatch`). Nenhuma tag é
criada automaticamente pelo repositório; criar e enviar a tag é o ato
deliberado de publicar uma versão nova.

Também é possível iniciar a publicação manualmente em **Actions → Windows
Setup → Run workflow**, informando a tag `setup-vX.Y.Z` (ou deixando vazio para
usar `installer/VERSION`). O workflow recusa tags que não sejam estritamente
maiores que a última tag de release e tags que já existam.

## Preparação de uma nova versão

1. Classifique a mudança desde a última tag `setup-v*` (`git diff setup-v<última> -- installer package.json src lib autostart locale cordis.patch.yml subagent-presets.patch.yml`)
   e aplique a política de versões:
   - **só instalador:** incremente [installer/VERSION](installer/VERSION) no
     padrão `X.Y.Z` e mantenha `package.json`;
   - **plugin Supervisor (ou ambos):** incremente `package.json` (versão nova,
     nunca reutilizada) e `installer/VERSION`; o novo Setup passa a embutir o
     plugin novo.
2. Atualize o Toolkit embutido, em toda release do Setup (mesmo quando só o
   instalador mudou): busque no GitHub a versão mais recente do Toolkit
   compatível com o DSH que este Setup instala, como faz
   `installer/toolkit.mjs`, conferindo o SHA-256 publicado. Substitua
   `installer/vendor/spig-dsh-toolkit-<versão>.tgz` pelo tarball dessa versão
   e atualize a versão e o hash de reserva em `installer/toolkit.mjs`,
   `installer/build.ps1`, `installer/tests/PackageTest.ps1` e nas referências
   de documentação. Não publique Setup com a reserva antiga.
3. Rode localmente, com Node 24, npm, Git e .NET Framework 4.8:

   ```powershell
   npm run build
   npm run check
   npm test
   ./installer/build.ps1 -OutputDir "$env:TEMP\spig-output"
   ```

4. Confira o resultado do build local (o EXE, o `.sha256` e o `Package OK`) e
   se o `package.json` do plugin embutido no EXE tem a versão esperada: a nova,
   se o plugin mudou; a mesma de antes, se só o instalador mudou.
5. Faça commit na `main` e envie para o GitHub. Aguarde os workflows de
   validação ficarem verdes.
6. Crie e envie a tag `setup-vX.Y.Z` conforme a seção anterior. Não publique
   uma versão nova do plugin sem a tag de Setup correspondente.

## O que o workflow garante

- O executável é compilado no commit exato da tag, sem artefato local antigo.
- O EXE embute o plugin Supervisor empacotado desse mesmo commit (`npm pack`),
  e o tarball avulso da release é o mesmo pacote empacotado ali.
- O nome e a versão de arquivo do EXE correspondem a `installer/VERSION`.
- O `.sha256` é gerado a partir do EXE recém-compilado.
- Os testes offline de bootstrap, assistente, bandeja, desinstalação e
  integração são executados antes da publicação.
- Releases anteriores não são sobrescritas: uma tag já existente falha no gate
  de versão.
- A release só é concluída depois da verificação pública dos dois assets.

## Checklist de verificação

Após a tag ser enviada:

```powershell
gh run list --repo spigknot/spig-dsh-supervisor --workflow setup.yml --limit 5
gh release view "setup-vX.Y.Z" --repo spigknot/spig-dsh-supervisor
```

Confira também os downloads públicos:

```powershell
Invoke-WebRequest `
  "https://github.com/spigknot/spig-dsh-supervisor/releases/latest/download/Spig-DSH-Setup.exe" `
  -OutFile "$env:TEMP\Spig-DSH-Setup.exe"
Get-FileHash "$env:TEMP\Spig-DSH-Setup.exe" -Algorithm SHA256
```

O hash precisa ser igual ao do asset `Spig-DSH-Setup.exe.sha256` da release.

## Limites e cuidados

- Não apague nem mova tags/releases já publicadas.
- O executável não é assinado digitalmente; valide sempre o SHA-256.
- O workflow não realiza instalação real no Windows; os testes são offline e
  usam fixtures e processos simulados.
- Se o workflow falhar depois de criar a tag, corrija o código, incremente a
  versão e publique uma tag nova. Não force a tag antiga.
- O Setup continua sempre usando **LAN + Tailscale, porta 3080, sem login**;
  qualquer dispositivo que alcance essa porta pode controlar o DSH sem senha.

## Referências

- Guia técnico do instalador: [installer/README.md](installer/README.md)
- Workflow: [.github/workflows/setup.yml](.github/workflows/setup.yml)
- Rede `/latest`: `https://github.com/spigknot/spig-dsh-supervisor/releases/latest`
