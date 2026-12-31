param([Parameter(Mandatory)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
$exe = Join-Path $OutputDir 'Spig-DSH-Setup.exe'
if (!(Test-Path -LiteralPath $exe)) { throw 'Missing Setup EXE' }
$version = (Get-Content (Join-Path $PSScriptRoot '..\VERSION') -Raw).Trim()
$pluginVersion = ((Get-Content (Join-Path $PSScriptRoot '..\..\package.json') -Raw) | ConvertFrom-Json).version
if ((Get-Item $exe).VersionInfo.ProductVersion -ne $version) { throw 'Wrong setup version' }
if ((Get-FileHash $exe).Hash.ToLowerInvariant() + '  Spig-DSH-Setup.exe' -cne (Get-Content "$exe.sha256" -Raw).Trim()) { throw 'Wrong EXE checksum' }
$pluginTgzName = "spig-dsh-supervisor-$pluginVersion.tgz"
$pluginTgz = Join-Path $OutputDir $pluginTgzName
if (!(Test-Path -LiteralPath $pluginTgz)) { throw 'Missing standalone plugin tarball' }
if ((Get-FileHash -LiteralPath $pluginTgz).Hash.ToLowerInvariant() + "  $pluginTgzName" -cne (Get-Content "$pluginTgz.sha256" -Raw).Trim()) { throw 'Wrong plugin tarball checksum' }
$assembly = [Reflection.Assembly]::Load([IO.File]::ReadAllBytes($exe))
if (!$assembly.EntryPoint -or $assembly.EntryPoint.DeclaringType.Name -ne 'Program') { throw 'Wrong executable entrypoint' }
foreach ($type in @('Tray','Uninstall','Integration')) {
    if (!$assembly.GetType($type)) { throw "Missing installed helper: $type" }
}
if ($assembly.EntryPoint.GetParameters().Count -ne 1) { throw 'Missing helper mode dispatch' }
$names = $assembly.GetManifestResourceNames()
foreach ($file in @('main.mjs','setup.mjs','windows.mjs','toolkit.mjs','spig-dsh-supervisor.tgz')) {
    if ($file -notin $names -or $assembly.GetManifestResourceStream($file).Length -lt 100) { throw "Missing payload: $file" }
}
if ($names.Count -ne 6 -or 'spig-dsh-toolkit.tgz' -notin $names) { throw 'Expected both Supervisor and Toolkit in the Setup' }
$dir = Join-Path ([IO.Path]::GetTempPath()) ('spig-package-' + [guid]::NewGuid().ToString('N'))
try {
    $flags = [Reflection.BindingFlags]'NonPublic, Static'
    $assembly.GetType('Bootstrap').GetMethod('Extract', $flags).Invoke($null, [object[]]@($dir.PSObject.BaseObject))
    foreach ($file in @('main.mjs','setup.mjs','windows.mjs','toolkit.mjs')) {
        if ((Get-FileHash (Join-Path $dir $file)).Hash -ne (Get-FileHash (Join-Path $PSScriptRoot "..\$file")).Hash) { throw "Wrong embedded code: $file" }
    }
    $toolkit = Join-Path $dir 'spig-dsh-toolkit.tgz'
    if ((Get-FileHash -LiteralPath $toolkit).Hash -ne '81c24427bdc9e7408cc3b229ffce4f0aa3654e94d4335d095b6cd57d77dd8fb4') { throw 'Incorrect embedded Toolkit' }
    if ((Get-FileHash -LiteralPath (Join-Path $dir 'spig-dsh-supervisor.tgz')).Hash -ne (Get-FileHash -LiteralPath $pluginTgz).Hash) { throw 'Embedded Supervisor tarball differs from standalone release tarball' }
    foreach ($pkg in @('spig-dsh-supervisor', 'spig-dsh-toolkit')) {
        $manifest = tar.exe -xOf (Join-Path $dir "$pkg.tgz") package/package.json
        if ($LASTEXITCODE) { throw "Cannot read embedded manifest: $pkg" }
        $meta = ($manifest -join "`n") | ConvertFrom-Json
        $expected = if ($pkg -eq 'spig-dsh-supervisor') { '1.1.3' } else { '2.6.0-rc.11' }
        if ($meta.name -cne $pkg -or $meta.version -cne $expected -or $meta.engines.dsh -cne '0.3.0-rc.5') { throw "Wrong DSH compatibility or version: $pkg" }
    }
    $entries = tar.exe -tf (Join-Path $dir 'spig-dsh-supervisor.tgz')
    if ($LASTEXITCODE -or ($entries -match '^package/installer/')) { throw 'Invalid standalone plugin' }
    foreach ($required in @('src/startup.js','src/store.js','src/versions.js','lib/client.js','lib/index.js','autostart/dsh-autostart/install-supervisor.ps1','cordis.patch.yml')) {
        if ("package/$required" -notin $entries) { throw "Missing in the packaged plugin: $required" }
    }
} finally {
    if ((Test-Path -LiteralPath $dir) -and (Split-Path $dir -Leaf) -match '^spig-package-[a-f0-9]{32}$' -and (Split-Path $dir -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
        [IO.Directory]::Delete($dir, $true)
    }
}
'Package OK'
