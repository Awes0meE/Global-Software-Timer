$ErrorActionPreference = 'Stop'
$scripts = $PSScriptRoot
$fixture = Join-Path ([System.IO.Path]::GetTempPath()) ('gst-release-test-' + [guid]::NewGuid().ToString('N'))
$fixtureScripts = Join-Path $fixture 'scripts'
New-Item -ItemType Directory -Path $fixtureScripts | Out-Null
foreach ($name in @('release-build.ps1', 'release-channel.ps1')) {
    Copy-Item -LiteralPath (Join-Path $scripts $name) -Destination (Join-Path $fixtureScripts $name)
}
Set-Content -LiteralPath (Join-Path $fixtureScripts 'dev-env.ps1') -Value ''
$releaseBuild = Join-Path $fixtureScripts 'release-build.ps1'
function Set-FixtureVersion([string] $version) {
    Set-Content -LiteralPath (Join-Path $fixture 'package.json') -Encoding ASCII -Value ('{"version":"' + $version + '"}')
}
$originalLocation = Get-Location
try {
    . (Join-Path $scripts 'release-channel.ps1')

    # Semver order without [semver]: numeric identifiers by value, a release above its prereleases.
    foreach ($case in @(
            @('0.5.0-beta.1', '0.5.0-beta.2', -1),
            @('0.5.0-beta.9', '0.5.0-beta.10', -1),
            @('0.5.0-beta.10', '0.5.0-beta.9', 1),
            @('0.5.0-beta.2', '0.5.0', -1),
            @('0.5.0', '0.5.0-beta.3', 1),
            @('0.5.0', '0.5.1-beta.1', -1),
            @('0.4.12', '0.5.0-beta.1', -1),
            @('0.4.11', '0.4.9', 1),
            @('0.10.0', '0.9.0', 1),
            @('0.5.0', '0.5.0', 0),
            @('0.5.0-beta.2', '0.5.0-beta.2', 0),
            @('0.5.0-alpha.1', '0.5.0-beta.1', -1),
            @('0.5.0-beta', '0.5.0-beta.1', -1),
            @('0.5.0-1', '0.5.0-beta', -1)
        )) {
        $order = Compare-GstVersion $case[0] $case[1]
        if ($order -ne $case[2]) { throw "Compare-GstVersion $($case[0]) $($case[1]) gave $order, not $($case[2])" }
    }
    foreach ($bad in @('0.5', 'v0.5.0', '0.5.0-', '0.5.0-beta..1', '01.5.0')) {
        $caught = $null
        try { Compare-GstVersion $bad '0.5.0' | Out-Null } catch { $caught = $_ }
        if (-not $caught) { throw "Compare-GstVersion accepted $bad" }
    }
    'PASS: version order'

    # Which branch may publish which version.
    foreach ($case in @(
            @('main', '0.5.0', 'stable'),
            @('main', '0.4.12', 'stable'),
            @('feat/v0.5.0', '0.5.0-beta.1', 'beta'),
            @('feat/v0.5.0', '0.5.0-beta.10', 'beta'),
            @('feat/v1.2.0', '1.2.0-beta.3', 'beta')
        )) {
        $kind = Get-GstReleaseKind -Branch $case[0] -Version $case[1]
        if ($kind -ne $case[2]) { throw "$($case[0]) + $($case[1]) is $kind, not $($case[2])" }
    }
    foreach ($case in @(
            @('main', '0.5.0-beta.1'),
            @('feat/v0.5.0', '0.5.1-beta.1'),
            @('feat/v0.5.1', '0.5.1-beta.1'),
            @('feat/v0.5.0', '0.5.0'),
            @('feat/v0.5.0', '0.5.0-beta.0'),
            @('feat/v0.5.0', '0.6.0-beta.1'),
            @('feat/v0.5.0-beta-channel', '0.5.0-beta.1'),
            @('Main', '0.5.0'),
            @('feat/v0.5.0', '0.5.0-rc.1'),
            @('feat/v0.5.0', '0.5.0-beta.65536'),
            @('main', '0.5')
        )) {
        $caught = $null
        try { Get-GstReleaseKind -Branch $case[0] -Version $case[1] | Out-Null } catch { $caught = $_ }
        if (-not $caught) { throw "$($case[0]) + $($case[1]) was accepted" }
    }
    'PASS: release branch and version combinations'

    # latest-beta.json is overwritten only by a newer version, so it holds the newer of stable and beta.
    foreach ($case in @(
            @($null, '0.5.0-beta.1', $true),
            @('', '0.5.0-beta.1', $true),
            @('0.5.0-beta.1', '0.5.0-beta.2', $true),
            @('0.5.0-beta.9', '0.5.0-beta.10', $true),
            @('0.5.0-beta.3', '0.5.0', $true),
            @('0.5.0', '0.5.1-beta.1', $true),
            @('0.5.0-beta.1', '0.4.12', $false),
            @('0.5.0-beta.2', '0.5.0-beta.2', $false),
            @('0.5.0-beta.10', '0.5.0-beta.9', $false),
            @('0.5.0', '0.5.0-beta.3', $false)
        )) {
        $update = Test-GstChannelManifestUpdate -Current $case[0] -Candidate $case[1]
        if ($update -ne $case[2]) { throw "Channel manifest $($case[0]) -> $($case[1]) gave $update" }
    }
    if ((Get-GstManifestName 'stable') -ne 'latest.json' -or (Get-GstManifestName 'beta') -ne 'latest-beta.json') {
        throw 'Unexpected manifest names'
    }
    'PASS: channel manifest overwrite'

    foreach ($case in @(@('0.5.0-beta.1', '0.5.0.1'), @('0.5.0-beta.12', '0.5.0.12'), @('1.2.0-beta.65535', '1.2.0.65535'))) {
        $msi = Get-GstMsiVersion $case[0]
        if ($msi -ne $case[1]) { throw "MSI version for $($case[0]) is $msi" }
    }
    if ($null -ne (Get-GstMsiVersion '0.5.0')) { throw 'A stable build got an MSI version' }
    foreach ($bad in @('0.5.0-beta.0', '0.5.1-beta.1', '0.5.0-rc.1', '0.5.0-beta.65536')) {
        $caught = $null
        try { Get-GstMsiVersion $bad | Out-Null } catch { $caught = $_ }
        if (-not $caught) { throw "Get-GstMsiVersion accepted $bad" }
    }
    'PASS: MSI version derivation'

    # Reading the beta channel: a missing release or file is an answer, any other gh failure stops the publish.
    function global:gh {
        $verb = "$($args[0]) $($args[1])"
        $answer = $global:gstGh[$verb]
        if ($verb -eq 'release download' -and $answer -is [string] -and $answer -match '^\d') {
            $dir = $args[[array]::IndexOf($args, '--dir') + 1]
            Set-Content -LiteralPath (Join-Path $dir 'latest-beta.json') -Value ('{"version":"' + $answer + '"}')
            $global:LASTEXITCODE = 0
            return
        }
        if ($answer) { $global:LASTEXITCODE = 1; return $answer }
        $global:LASTEXITCODE = 0
    }
    $channelDir = Join-Path $fixture 'channel'
    foreach ($case in @(
            @{ view = 'release not found'; download = $null; exists = $false; version = $null },
            @{ view = $null; download = 'no assets match the file pattern'; exists = $true; version = $null },
            @{ view = $null; download = '0.5.0-beta.2'; exists = $true; version = '0.5.0-beta.2' }
        )) {
        $global:gstGh = @{ 'release view' = $case.view; 'release download' = $case.download }
        $channel = Get-GstChannelManifest -Directory $channelDir
        if ($channel.Exists -ne $case.exists -or $channel.Version -ne $case.version) {
            throw "Unexpected channel for $($case.view) / $($case.download): $($channel.Exists) $($channel.Version)"
        }
    }
    foreach ($failure in @(@{ 'release view' = 'HTTP 502: Bad Gateway' }, @{ 'release view' = $null; 'release download' = 'HTTP 401: Bad credentials' })) {
        $global:gstGh = $failure
        $caught = $null
        try { Get-GstChannelManifest -Directory $channelDir | Out-Null } catch { $caught = $_ }
        if (-not $caught) { throw 'A failed gh request passed for an answer' }
    }
    Remove-Item Function:\gh
    $global:LASTEXITCODE = 0
    'PASS: beta channel reading'

    function global:npm.cmd {
        param([string] $verb, [string] $task)
        $global:gstCalls += $task
        if ($task -eq 'tauri:build') {
            $global:gstArgs = @($args)
            # The temporary MSI config exists while the build runs: keep its path and contents.
            $index = [array]::IndexOf($global:gstArgs, '--config')
            while ($index -ge 0) {
                $path = $global:gstArgs[$index + 1]
                if ($path -ne 'src-tauri/tauri.updater.conf.json') {
                    $global:gstMsiConfig = $path
                    $global:gstMsiJson = Get-Content -Raw -LiteralPath $path
                }
                $index = [array]::IndexOf($global:gstArgs, '--config', $index + 1)
            }
        }
        $global:LASTEXITCODE = if ($task -eq $global:gstFailure) { 17 } else { 0 }
    }

    Set-FixtureVersion '0.4.11'
    foreach ($failure in @('check', 'tauri:build')) {
        $global:gstFailure = $failure
        $global:gstCalls = @()
        $caught = $null
        try { & $releaseBuild } catch { $caught = $_ }
        if (-not $caught -or $caught.ToString() -notlike "*npm.cmd run $failure failed with exit code 17*") {
            throw "Release did not stop at $failure with its exit code: $caught"
        }
        $expected = if ($failure -eq 'check') { 'check' } else { 'check,tauri:build' }
        if (($global:gstCalls -join ',') -ne $expected) { throw 'Unexpected command ran after failure' }
        'PASS: stops after ' + $failure
    }

    # -Updater merges the updater config into the build; a plain stable build passes no extra arguments and
    # no MSI version. (This stand-in is a PowerShell function, which drops the `--` that the real npm.cmd
    # receives.)
    foreach ($updater in @($false, $true)) {
        $global:gstFailure = 'tauri:build'
        $global:gstCalls = @()
        $global:gstArgs = @()
        $global:gstMsiConfig = $null
        try { & $releaseBuild -Updater:$updater } catch {}
        $expected = if ($updater) { '--config src-tauri/tauri.updater.conf.json' } else { '' }
        if (($global:gstArgs -join ' ') -ne $expected) { throw "Unexpected tauri:build arguments: $($global:gstArgs -join ' ')" }
        if ($global:gstMsiConfig) { throw 'A stable build passed an MSI version config' }
        'PASS: stable tauri:build arguments with -Updater:' + $updater
    }

    # A beta adds a temporary config with the numeric MSI version after the updater config, outside the
    # fixture and release-staging, and removes it once the build is over, also when it fails.
    Set-FixtureVersion '0.5.0-beta.1'
    foreach ($updater in @($false, $true)) {
        foreach ($failure in @('tauri:build', 'none')) {
            $global:gstFailure = $failure
            $global:gstCalls = @()
            $global:gstArgs = @()
            $global:gstMsiConfig = $null
            $global:gstMsiJson = $null
            # A passing build goes on to copy installers that do not exist here; only the arguments matter.
            try { & $releaseBuild -Updater:$updater } catch {}
            $config = $global:gstMsiConfig
            $expected = @()
            if ($updater) { $expected += @('--config', 'src-tauri/tauri.updater.conf.json') }
            $expected += @('--config', $config)
            if (-not $config -or ($global:gstArgs -join ' ') -ne ($expected -join ' ')) {
                throw "Unexpected beta tauri:build arguments: $($global:gstArgs -join ' ')"
            }
            $wix = $global:gstMsiJson | ConvertFrom-Json
            if ($wix.bundle.windows.wix.version -ne '0.5.0.1') { throw "Unexpected MSI config: $($global:gstMsiJson)" }
            $full = [System.IO.Path]::GetFullPath($config)
            if ($full.StartsWith([System.IO.Path]::GetFullPath($fixture), [System.StringComparison]::OrdinalIgnoreCase)) {
                throw "The MSI config was written inside the repository: $full"
            }
            if (Test-Path -LiteralPath $config) { throw "The MSI config was left behind: $config" }
            'PASS: beta tauri:build arguments with -Updater:' + $updater + ', build ' + $failure
        }
    }

    # An invalid version stops the release before anything runs.
    Set-FixtureVersion '0.5.1-beta.1'
    $global:gstFailure = 'none'
    $global:gstCalls = @()
    $caught = $null
    try { & $releaseBuild } catch { $caught = $_ }
    if (-not $caught -or $global:gstCalls.Count -ne 0) { throw 'A patch beta was built' }
    'PASS: refuses a patch beta before building'
} finally {
    Set-Location $originalLocation
    Remove-Item Function:\npm.cmd -ErrorAction SilentlyContinue
    Remove-Item Function:\gh -ErrorAction SilentlyContinue
    Remove-Variable gstFailure, gstCalls, gstArgs, gstMsiConfig, gstMsiJson, gstGh -Scope Global -ErrorAction SilentlyContinue
    $resolved = [System.IO.Path]::GetFullPath($fixture)
    $tempRoot = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath())
    if (-not $resolved.StartsWith($tempRoot, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe fixture path' }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
