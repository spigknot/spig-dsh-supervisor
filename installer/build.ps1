# Build from a checked-out Supervisor; the plugin itself never runs this script.
param([Parameter(Mandatory)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dest = [IO.Path]::GetFullPath($OutputDir)
$version = (Get-Content (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim()
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Expected setup version X.Y.Z' }
$csc = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$common = @('/nologo','/codepage:65001','/platform:x64','/optimize+','/warnaserror+','/r:System.Drawing.dll','/r:System.Windows.Forms.dll','/r:System.Web.Extensions.dll')
[void][IO.Directory]::CreateDirectory($dest)
$work = Join-Path ([IO.Path]::GetTempPath()) ('spig-build-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($work)
$exe = Join-Path $dest 'Spig-DSH-Setup.exe'
Push-Location $root
try {
    foreach ($name in @('Bootstrap','Wizard','Tray','Uninstall','Integration')) {
        $test = Join-Path $work ($name + 'Test.exe')
        $sources = @("installer\$name.cs", "installer\tests\${name}Test.cs")
        if ($name -eq 'Bootstrap') { $sources += 'installer\Integration.cs' }
        & $csc @common "/out:$test" @sources
        if ($LASTEXITCODE) { throw "Cannot compile $name test" }
        & $test
        if ($LASTEXITCODE) { throw "$name test failed" }
    }
    $pack = npm.cmd pack --ignore-scripts --json --pack-destination $work
    if ($LASTEXITCODE) { throw 'npm pack failed' }
    $pkg = ($pack -join "`n" | ConvertFrom-Json)[0]
    $archive = Join-Path $work $pkg.filename
    if ($pkg.name -ne 'spig-dsh-supervisor' -or ($pkg.files.path -match '^installer/') -or 'lib/client.js' -notin $pkg.files.path) { throw 'Incorrect plugin package' }
    $pluginOut = Join-Path $dest $pkg.filename
    Copy-Item -LiteralPath $archive -Destination $pluginOut -Force
    ((Get-FileHash -LiteralPath $pluginOut).Hash.ToLowerInvariant() + '  ' + $pkg.filename) | Set-Content "$pluginOut.sha256" -Encoding ascii
    $info = Join-Path $work 'AssemblyInfo.cs'
    @"
using System.Reflection;
[assembly: AssemblyTitle("Spig DSH Setup")]
[assembly: AssemblyProduct("Spig DSH Setup")]
[assembly: AssemblyVersion("$version.0")]
[assembly: AssemblyFileVersion("$version.0")]
[assembly: AssemblyInformationalVersion("$version")]
"@ | Set-Content $info -Encoding ascii
    $toolkit = Join-Path $PSScriptRoot 'vendor\spig-dsh-toolkit-2.6.0-rc.11.tgz'
    if ((Get-FileHash -LiteralPath $toolkit).Hash -ne '81c24427bdc9e7408cc3b229ffce4f0aa3654e94d4335d095b6cd57d77dd8fb4') { throw 'Unexpected Toolkit archive' }
    $resources = @("/resource:$archive,spig-dsh-supervisor.tgz", "/resource:$toolkit,spig-dsh-toolkit.tgz")
    foreach ($file in @('main.mjs','setup.mjs','windows.mjs','toolkit.mjs')) { $resources += "/resource:installer\$file,$file" }
    & $csc @common /target:winexe "/out:$exe" @resources $info installer\Program.cs installer\Bootstrap.cs installer\Wizard.cs installer\Integration.cs installer\Tray.cs installer\Uninstall.cs
    if ($LASTEXITCODE) { throw 'Compilation failed' }
    ((Get-FileHash $exe).Hash.ToLowerInvariant() + '  Spig-DSH-Setup.exe') | Set-Content "$exe.sha256" -Encoding ascii
    & .\installer\tests\PackageTest.ps1 -OutputDir $dest
    Write-Output "Setup $version + plugin $($pkg.version) : $exe | $pluginOut"
} finally {
    Pop-Location
    if ((Split-Path $work -Leaf) -match '^spig-build-[a-f0-9]{32}$' -and (Split-Path $work -Parent) -eq [IO.Path]::GetTempPath().TrimEnd('\')) {
        [IO.Directory]::Delete($work, $true)
    }
}
