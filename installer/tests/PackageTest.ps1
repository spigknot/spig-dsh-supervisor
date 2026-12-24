param([Parameter(Mandatory)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $OutputDir 'Spig-DSH-Setup.exe'
if (!(Test-Path -LiteralPath $exe)) { throw 'Missing Setup EXE' }
$version = (Get-Content (Join-Path $PSScriptRoot '..\VERSION') -Raw).Trim()
if ((Get-Item $exe).VersionInfo.ProductVersion -ne $version) { throw 'Wrong setup version' }
if ((Get-FileHash $exe).Hash.ToLowerInvariant() + '  Spig-DSH-Setup.exe' -cne (Get-Content "$exe.sha256" -Raw).Trim()) { throw 'Wrong EXE checksum' }
$assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe))
if (!$assembly.EntryPoint -or $assembly.EntryPoint.DeclaringType.Name -ne 'Program') { throw 'Wrong executable entrypoint' }
foreach ($type in @('Tray','Uninstall','Integration')) {
    if (!$assembly.GetType($type)) { throw "Missing installed helper: $type" }
}
if ($assembly.EntryPoint.GetParameters().Count -ne 1) { throw 'Missing helper mode dispatch' }
$names = $assembly.GetManifestResourceNames()
foreach ($file in @('main.mjs','setup.mjs','windows.mjs','spig-dsh-supervisor.tgz')) {
    if ($file -notin $names -or $assembly.GetManifestResourceStream($file).Length -lt 100) { throw "Missing payload: $file" }
}
if ($names.Count -ne 4) { throw 'Unexpected embedded files' }
$dir = Join-Path ([IO.Path]::GetTempPath()) ('spig-package-' + [guid]::NewGuid().ToString('N'))
try {
    $flags = [Reflection.BindingFlags]'NonPublic, Static'
    $assembly.GetType('Bootstrap').GetMethod('Extract', $flags).Invoke($null, [object[]]@($dir.PSObject.BaseObject))
    foreach ($file in @('main.mjs','setup.mjs','windows.mjs')) {
        if ((Get-FileHash (Join-Path $dir $file)).Hash -ne (Get-FileHash (Join-Path $PSScriptRoot "..\$file")).Hash) { throw "Wrong embedded code: $file" }
    }
    $entries = tar.exe -tf (Join-Path $dir 'spig-dsh-supervisor.tgz')
    if ($LASTEXITCODE -or ($entries -match '^package/installer/')) { throw 'Invalid standalone plugin' }
    foreach ($required in @('src/startup.js','src/store.js','lib/client.js','lib/index.js','autostart/dsh-autostart/install-supervisor.ps1','cordis.patch.yml')) {
        if ("package/$required" -notin $entries) { throw "Missing in the packaged plugin: $required" }
    }
} finally {
    if ((Test-Path -LiteralPath $dir) -and (Split-Path $dir -Leaf) -match '^spig-package-[a-f0-9]{32}$' -and (Split-Path $dir -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
        [IO.Directory]::Delete($dir, $true)
    }
}
'Package OK'
