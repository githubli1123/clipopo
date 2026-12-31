# Run only on a disposable Windows runner with no existing installation or data.
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Requires 64-bit PowerShell on Windows' }
$dist = Join-Path $PSScriptRoot '..\dist'
$setup = Join-Path $dist 'installers\Clipopo-windows-x64.exe'
$archive = Join-Path $dist 'updates\Clipopo-win32-x64.zip'
$version = (Get-Content (Join-Path $PSScriptRoot '..\package.json') -Raw | ConvertFrom-Json).version
$root = Join-Path $env:LOCALAPPDATA 'Programs\Clipopo'
$exe = Join-Path $root 'app\Clipopo.exe'
$uninstall = Join-Path $root 'Uninstall.exe'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Clipopo'
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Clipopo.lnk'
$desktop = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Clipopo.lnk'
$workspace = Join-Path $env:APPDATA 'Clipopo Workspace'
$marker = Join-Path $workspace 'installer-test.txt'
$obsolete = Join-Path $root 'app\obsolete.txt'

function Assert-CleanInstallation {
    foreach ($path in $root, $key, $menu, $desktop) {
        if (Test-Path -LiteralPath $path) { throw "Unexpected existing installation at $path" }
    }
}

function Invoke-Installer([string]$file) {
    $process = Start-Process -FilePath $file -ArgumentList '/S' -Wait -PassThru
    if ($process.ExitCode -ne 0) { throw "$file returned $($process.ExitCode)" }
}

function Get-ArchiveHashes {
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $hashes = @{}
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName.Replace('\', '/') -replace '^\./', ''
            if ($name -notin 'Clipopo.exe', 'resources/app.asar') { continue }
            $stream = $entry.Open()
            try { $hashes[$name] = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash }
            finally { $stream.Dispose() }
        }
        if ($hashes.Count -ne 2) { throw 'Missing application files in the update ZIP' }
        return $hashes
    } finally { $zip.Dispose() }
}

function Assert-Installed {
    $entry = Get-ItemProperty -LiteralPath $key
    if ($entry.DisplayName -ne 'Clipopo' -or $entry.DisplayVersion -ne $version -or
        $entry.InstallLocation -ne $root -or $entry.UninstallString -ne ('"' + $uninstall + '"') -or
        $entry.QuietUninstallString -ne ('"' + $uninstall + '" /S') -or !(Test-Path $uninstall)) {
        throw 'Missing or incorrect Windows uninstall entry'
    }
    $shell = New-Object -ComObject WScript.Shell
    foreach ($path in $menu, $desktop) {
        if (!(Test-Path -LiteralPath $path) -or $shell.CreateShortcut($path).TargetPath -ne $exe) {
            throw "Incorrect shortcut at $path"
        }
    }
    foreach ($file in $original.Keys) {
        $installed = Get-FileHash -LiteralPath (Join-Path $root "app\$file")
        if ($original[$file] -ne $installed.Hash) { throw "Installed file differs from $file" }
    }
}

Assert-CleanInstallation
if (Test-Path -LiteralPath $workspace) { throw 'Refusing to test with an existing workspace' }
$original = Get-ArchiveHashes
New-Item -ItemType Directory -Path $workspace | Out-Null
Set-Content -LiteralPath $marker -Value 'keep'
Invoke-Installer $setup
Assert-Installed
Set-Content -LiteralPath $obsolete -Value 'old'
Invoke-Installer $setup
Assert-Installed
if (Test-Path -LiteralPath $obsolete) { throw 'Reinstall did not replace the old app directory' }
& node (Join-Path $PSScriptRoot 'smoke.mjs') --installed $exe
if ($LASTEXITCODE) { throw 'Installed desktop failed its startup check' }
Invoke-Installer $uninstall
Assert-CleanInstallation
if ((Get-Content -LiteralPath $marker) -ne 'keep') { throw 'Uninstaller changed user data' }
Remove-Item -LiteralPath $marker
[IO.Directory]::Delete($workspace)
Write-Host 'NSIS installation, replacement, startup, uninstallation and data retention passed'
