param(
    # CI only: also sign the installers for the in-app updater (writes the .sig files).
    # Needs TAURI_SIGNING_PRIVATE_KEY and TAURI_SIGNING_PRIVATE_KEY_PASSWORD; a local build leaves it off.
    [switch] $Updater
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$repoRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $repoRoot

. "$PSScriptRoot\dev-env.ps1"
. "$PSScriptRoot\release-channel.ps1"

$package = Get-Content -Raw -Encoding UTF8 -LiteralPath (Join-Path $repoRoot "package.json") | ConvertFrom-Json
$version = $package.version
# A beta (X.Y.0-beta.N) needs a numeric MSI version, X.Y.0.N. It goes in a temporary config outside the
# repository and release-staging, passed as one more --config; a stable build passes none.
$msiVersion = Get-GstMsiVersion $version

npm.cmd run check
if ($LASTEXITCODE -ne 0) { throw "npm.cmd run check failed with exit code $LASTEXITCODE" }
$buildConfigs = @()
if ($Updater) { $buildConfigs += @('--config', 'src-tauri/tauri.updater.conf.json') }
$msiConfig = $null
try {
    if ($msiVersion) {
        $msiConfig = Join-Path ([System.IO.Path]::GetTempPath()) ('gst-msi-version-' + [guid]::NewGuid().ToString('N') + '.json')
        $wix = @{ bundle = @{ windows = @{ wix = @{ version = $msiVersion } } } }
        Set-Content -LiteralPath $msiConfig -Encoding ASCII -Value ($wix | ConvertTo-Json -Depth 5 -Compress)
        $buildConfigs += @('--config', $msiConfig)
    }
    if ($buildConfigs.Count -gt 0) {
        npm.cmd run tauri:build -- @buildConfigs
    } else {
        npm.cmd run tauri:build
    }
    if ($LASTEXITCODE -ne 0) { throw "npm.cmd run tauri:build failed with exit code $LASTEXITCODE" }
} finally {
    if ($msiConfig) { Remove-Item -LiteralPath $msiConfig -Force -ErrorAction SilentlyContinue }
}

$staging = Join-Path $repoRoot "release-staging"
New-Item -ItemType Directory -Force -Path $staging | Out-Null

$setupSource = Join-Path $repoRoot "src-tauri\target\release\bundle\nsis\Global Software Timer_${version}_x64-setup.exe"
$msiSource = Join-Path $repoRoot "src-tauri\target\release\bundle\msi\Global Software Timer_${version}_x64_en-US.msi"
$setupTarget = Join-Path $staging "Global.Software.Timer_${version}_x64-setup.exe"
$msiTarget = Join-Path $staging "Global.Software.Timer_${version}_x64_en-US.msi"

Copy-Item -LiteralPath $setupSource -Destination $setupTarget -Force
Copy-Item -LiteralPath $msiSource -Destination $msiTarget -Force

Get-ChildItem -LiteralPath $staging | Select-Object Name, Length, LastWriteTime | Format-Table -AutoSize
$hashes = foreach ($installerPath in @($setupTarget, $msiTarget)) {
    $stream = [System.IO.File]::OpenRead($installerPath)
    $sha256 = [System.Security.Cryptography.SHA256]::Create()
    try {
        [PSCustomObject]@{
            Algorithm = "SHA256"
            Hash = [System.BitConverter]::ToString($sha256.ComputeHash($stream)).Replace("-", "")
            Path = $installerPath
        }
    } finally {
        $sha256.Dispose()
        $stream.Dispose()
    }
}
$hashes | Format-Table -AutoSize
