# UPDATE.md — publicação de versão do Spig DSH Setup

Este documento é o procedimento operacional para publicar uma nova versão do
instalador Windows (`Spig-DSH-Setup.exe`). A partir do Setup **1.4.0**, a
publicação é iniciada por uma **tag anotada `setup-vX.Y.Z`** enviada ao GitHub,
e o workflow **Windows Setup** compila, testa, cria a release e envia os dois
assets automaticamente.

> Regra de ouro: nunca reutilize uma versão já publicada. `installer/VERSION`,
> a tag `setup-vX.Y.Z` e o título da release devem usar exatamente o mesmo
> `X.Y.Z`.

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

1. Altere o código do instalador ou do Supervisor e incremente
   [installer/VERSION](installer/VERSION) no padrão `X.Y.Z`.
2. Rode localmente, com Node 24, npm, Git e .NET Framework 4.8:

   ```powershell
   npm run build
   npm run check
   npm test
   ./installer/build.ps1 -OutputDir "$env:TEMP\spig-output"
   ```

3. Confira o resultado do build local (o EXE, o `.sha256` e o `Package OK`).
4. Faça commit na `main` e envie para o GitHub. Aguarde os workflows de
   validação ficarem verdes.
5. Crie e envie a tag `setup-vX.Y.Z` conforme a seção anterior.

## O que o workflow garante

- O executável é compilado no commit exato da tag, sem artefato local antigo.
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
