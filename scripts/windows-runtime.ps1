# Windows PowerShell 5.1 or newer. The manifest is embedded in the installer.
param([Parameter(Mandatory=$true)][string]$Destination)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.IO.Compression.FileSystem
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime.json') -Raw | ConvertFrom-Json
$work = Join-Path $PSScriptRoot ([Guid]::NewGuid().ToString('N'))
$stage = Join-Path $work 'stage'
[IO.Directory]::CreateDirectory($work) | Out-Null
try {
    foreach ($item in $manifest) {
        Write-Output "Downloading and verifying $($item.name)"
        $file = Join-Path $work $item.name
        Invoke-WebRequest -UseBasicParsing -Uri $item.url -OutFile $file -TimeoutSec 900
        if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $item.sha) {
            throw "SHA-256 mismatch for $($item.name)"
        }
        switch -Wildcard ($item.name) {
            'electron-*' {
                [IO.Compression.ZipFile]::ExtractToDirectory($file, $stage)
                Rename-Item -LiteralPath (Join-Path $stage 'electron.exe') -NewName 'Codex Desk Tunnel.exe'
                Remove-Item -LiteralPath (Join-Path $stage 'resources/default_app.asar')
            }
            'PowerShell-*' {
                [IO.Compression.ZipFile]::ExtractToDirectory($file, (Join-Path $stage 'resources/vendor/pwsh'))
            }
            'OpenSSH-*' {
                $vendor = Join-Path $stage 'resources/vendor'
                [IO.Compression.ZipFile]::ExtractToDirectory($file, $vendor)
                Rename-Item -LiteralPath (Join-Path $vendor 'OpenSSH-Win64') -NewName 'openssh'
                Rename-Item -LiteralPath (Join-Path $vendor 'openssh/sshd.exe') -NewName 'ccdt-sshd.exe'
            }
            'node-*' {
                $cli = Join-Path $stage 'resources/cxdt'
                [IO.Directory]::CreateDirectory($cli) | Out-Null
                $zip = [IO.Compression.ZipFile]::OpenRead($file)
                try {
                    $entry = $zip.GetEntry([IO.Path]::GetFileNameWithoutExtension($item.name) + '/node.exe')
                    [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $cli 'node.exe'))
                } finally { $zip.Dispose() }
            }
            default { throw 'Unexpected archive' }
        }
        Remove-Item -LiteralPath $file
    }
    foreach ($path in @('Codex Desk Tunnel.exe','resources/vendor/pwsh/pwsh.exe',
        'resources/vendor/openssh/ccdt-sshd.exe','resources/cxdt/node.exe')) {
        if (!(Test-Path -LiteralPath (Join-Path $stage $path))) { throw "Missing $path" }
    }
    [IO.Directory]::CreateDirectory($Destination) | Out-Null
    Get-ChildItem -LiteralPath $stage -Force | Copy-Item -Destination $Destination -Recurse -Force
} finally {
    Remove-Item -LiteralPath $work -Force -Recurse
}
