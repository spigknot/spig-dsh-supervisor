# Recuperação de emergência do DSH Web (Windows)

Abra um **PowerShell pelo menu Iniciar**, fora do DSH. Não reinstale o DSH nem apague o perfil.

## 1. Tente subir pela instalação existente

```powershell
Set-Location D:\Projetos\spig-dsh-supervisor
$H = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$S = Join-Path $H 'plugins\spig-dsh-supervisor\autostart'
$ctl = '.\autostart\dsh-autostart\setup.cmd'
& $ctl -Status -ProbeHealth -DshHome $H
& $ctl -Start -DshHome $H
```

Aguarde e repita o `-Status -ProbeHealth`. Se `healthOk` for `true`, abra **http://127.0.0.1:3080/**. Se o comando recusar a tarefa ou a cópia instalada estiver ausente/desatualizada, **não instale pelo checkout**: confira o destino da tarefa `DSH Browser Supervisor` no Agendador. Ela deve apontar para `$S\runtime\dsh-autostart\dsh-web-launcher.ps1`, não para o repositório. Se já apontar para lá, você pode acioná-la pelo Agendador e verificar `http://127.0.0.1:3080/__dsh_health` (`200 ok`).

## 2. Restaure o YAML só se a corrupção estiver confirmada

Se o status mostrar `zero-filled` e a recuperação automática não funcionar, pause com `& $ctl -Pause -DshHome $H` e confirme `paused: true`. Se esse comando não estiver disponível, encerre a tarefa no Agendador e confirme que ela não está mais em execução. Feche qualquer editor ou outra instância do DSH que use esse perfil. **Não restaure o YAML por erro de plugin, porta ocupada ou timeout.**

Se houver uma cópia de recuperação, use `latest.json` (ou `previous.json` se a mais recente estiver inválida). O comando confere o checksum e preserva o YAML deslocado ao substituir:

```powershell
$patch = Join-Path $H 'profiles\web\cordis.patch.yml'
$backup = Join-Path $S 'backup\profile-web\latest.json'
$doc = Get-Content -LiteralPath $backup -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
$bytes = [Convert]::FromBase64String($doc.contentBase64)
$sha = [Security.Cryptography.SHA256]::Create()
try { $hash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '') }
finally { $sha.Dispose() }
if ($doc.version -ne 1 -or $doc.profile -ne 'web' -or $hash -ne $doc.sha256 -or
    $bytes.Length -eq 0 -or ($bytes -contains 0)) { throw 'Cópia inválida; não prossiga.' }
$active = [IO.File]::ReadAllBytes($patch)
if ($active.Length -eq 0 -or ($active | Where-Object { $_ -ne 0 } | Select-Object -First 1)) {
    throw 'O arquivo ativo não está inteiramente zerado; não prossiga.'
}
$id = [guid]::NewGuid().ToString('N')
[IO.File]::WriteAllBytes("$patch.$id.tmp", $bytes)
[IO.File]::Replace("$patch.$id.tmp", $patch, "$patch.corrupt-$id")
```

**Sem cópia verificada:** procure um backup conhecido do YAML desse mesmo perfil. Não use um arquivo vazio, não recrie o perfil e não mexa em credenciais ou sessões. Se não houver backup confiável, preserve os arquivos e consulte os logs em `$S\logs` e `$H\logs`.

## 3. Confirme a recuperação

Execute `& $ctl -Start -DshHome $H` e depois `& $ctl -Status -ProbeHealth -DshHome $H`. O critério de recuperação é **`200 ok` em `/__dsh_health`**, não apenas a tarefa estar em execução. Não descarte o arquivo `.corrupt-*`.
