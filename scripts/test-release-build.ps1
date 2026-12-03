$ErrorActionPreference = 'Stop'
# check.ps1 calls this under StrictMode and release-build.ps1 sets it too, so the tests run under it as well.
Set-StrictMode -Version Latest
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
    # Only a release commit is held to the branch rules; any other push builds as its version's kind.
    foreach ($case in @(
            @('main', '0.5.0-beta.1', 'docs(readme): retake the timeline screenshots at v0.5.0', 'beta'),
            @('main', '0.5.0-beta.1', $null, 'beta'),
            @('main', '0.5.0', "chore(release): publish 0.5.0`n`nbody", 'stable'),
            @('feat/v0.5.0', '0.5.0-beta.2', 'chore(release): publish 0.5.0-beta.2', 'beta'),
            @('main', '0.4.11', 'fix: something', 'stable')
        )) {
        $kind = Get-GstBuildKind -Branch $case[0] -Version $case[1] -HeadMessage $case[2]
        if ($kind -ne $case[3]) { throw "Build kind of $($case[0]) + $($case[1]) + '$($case[2])' is $kind" }
    }
    foreach ($case in @(
            @('main', '0.5.0-beta.1', 'chore(release): publish 0.5.0-beta.1'),
            @('feat/v0.5.0', '0.5.0', 'chore(release): publish 0.5.0'),
            @('main', '0.5', 'docs: x')
        )) {
        $caught = $null
        try { Get-GstBuildKind -Branch $case[0] -Version $case[1] -HeadMessage $case[2] | Out-Null } catch { $caught = $_ }
        if (-not $caught) { throw "Build kind accepted $($case -join ' + ')" }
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

    # What the publish job does with latest-beta.json.
    foreach ($case in @(
            @('beta', $false, $null, '0.5.0-beta.1', 'create'),
            @('stable', $false, $null, '0.4.12', 'skip'),
            @('beta', $true, '', '0.5.0-beta.1', 'upload'),
            @('beta', $true, '0.5.0-beta.1', '0.5.0-beta.2', 'upload'),
            @('stable', $true, '0.5.0-beta.3', '0.5.0', 'upload'),
            @('beta', $true, '0.5.0', '0.5.1-beta.1', 'upload'),
            @('beta', $true, '0.5.0-beta.2', '0.5.0-beta.2', 'skip'),
            @('stable', $true, '0.5.0', '0.5.0', 'skip'),
            @('stable', $true, '0.5.0-beta.1', '0.4.12', 'skip'),
            @('beta', $true, '0.5.0-beta.2', '0.5.0-beta.1', 'refuse'),
            @('beta', $true, '0.5.0', '0.5.0-beta.3', 'refuse')
        )) {
        $action = Get-GstChannelAction -Kind $case[0] -Exists $case[1] -Current $case[2] -Candidate $case[3]
        if ($action -ne $case[4]) { throw "Channel action for $($case -join ' ') is $action" }
    }
    foreach ($case in @(@('0.5.0', 'stable'), @('0.5.0-beta.2', 'beta'))) {
        if ((Get-GstVersionKind $case[0]) -ne $case[1]) { throw "Version kind of $($case[0])" }
    }
    'PASS: channel action'

    # A lost latest-beta.json falls back to the newest published release other than the one being published.
    $tags = @('v0.4.11', 'v0.5.0-beta.2', 'beta-channel', 'v0.5.0-beta.10', 'v0.4.9', 'archive/x', 'vnext')
    if ((Get-GstNewestReleaseVersion -Tags $tags) -ne '0.5.0-beta.10') { throw 'Newest release version' }
    if ((Get-GstNewestReleaseVersion -Tags $tags -Exclude 'v0.5.0-beta.10') -ne '0.5.0-beta.2') { throw 'Newest release version without its own tag' }
    if ($null -ne (Get-GstNewestReleaseVersion -Tags @('beta-channel'))) { throw 'A release version from no releases' }
    'PASS: newest release version'

    # latest-beta.json must be exactly the manifest published with that version's release.
    function New-TestManifest([string] $version, [int] $size, [string] $signature) {
        $setup = [pscustomobject]@{ url = "https://example.invalid/v$version/setup.exe"; size = $size; signature = $signature }
        $msiEntry = [pscustomobject]@{ url = "https://example.invalid/v$version/x.msi"; size = 7; signature = 'msi-sig' }
        [pscustomobject]@{
            version = $version
            platforms = [pscustomobject]@{ 'windows-x86_64' = $setup; 'windows-x86_64-nsis' = $setup; 'windows-x86_64-msi' = $msiEntry }
        }
    }
    $published = New-TestManifest '0.5.0-beta.2' 6 'sig-a'
    if (@(Compare-GstManifest (New-TestManifest '0.5.0-beta.2' 6 'sig-a') $published).Count -ne 0) { throw 'Equal manifests differ' }
    $rebuilt = @(Compare-GstManifest (New-TestManifest '0.5.0-beta.2' 9 'sig-b') $published)
    if (($rebuilt -join ',') -ne 'windows-x86_64 size,windows-x86_64 signature,windows-x86_64-nsis size,windows-x86_64-nsis signature') {
        throw "Unexpected manifest differences: $($rebuilt -join ',')"
    }
    if (@(Compare-GstManifest ([pscustomobject]@{ version = '0.5.0-beta.2' }) $published) -notcontains 'windows-x86_64 missing') {
        throw 'A manifest without platforms matched'
    }
    if (@(Compare-GstManifest (New-TestManifest '0.5.0-beta.1' 6 'sig-a') $published) -notcontains 'version') { throw 'Versions not compared' }
    $unsigned = New-TestManifest '0.5.0-beta.2' 6 'sig-a'
    $unsigned.platforms.'windows-x86_64-msi' = [pscustomobject]@{ url = 'https://example.invalid/v0.5.0-beta.2/x.msi'; size = 7 }
    if ((@(Compare-GstManifest $unsigned $published) -join ',') -ne 'windows-x86_64-msi signature') { throw 'A platform without a signature matched' }
    if (@(Compare-GstManifest ([pscustomobject]@{ platforms = $published.platforms }) $published) -notcontains 'version') { throw 'A manifest without a version matched' }
    'PASS: manifest comparison'

    # Reading releases through gh: a missing release or file is an answer, any other gh failure stops the
    # publish. Failures come from a real native process writing to stderr, as gh does, under Stop: Windows
    # PowerShell 5.1 must not turn that into a NativeCommandError.
    function global:gh {
        $verb = "$($args[0]) $($args[1])"
        $answer = $global:gstGh[$verb]
        if ($answer -is [string] -and $answer.StartsWith('fail:')) {
            cmd.exe /c "echo $($answer.Substring(5)) 1>&2 & exit /b 1"
            return
        }
        if ($verb -eq 'release download' -and $answer) {
            $dir = $args[[array]::IndexOf($args, '--dir') + 1]
            Set-Content -LiteralPath (Join-Path $dir 'latest-beta.json') -Value ('{"version":"' + $answer + '"}')
        } elseif ($answer) {
            Write-Output $answer
        }
        $global:LASTEXITCODE = 0
    }
    $ErrorActionPreference = 'Stop'
    $channelDir = Join-Path $fixture 'channel'
    $listed = '[{"tagName":"v0.4.11"},{"tagName":"v0.5.0-beta.1"},{"tagName":"beta-channel"}]'
    $viewed = '{"tagName":"beta-channel","isDraft":false,"isPrerelease":true}'
    $lost = @{ 'release view' = $viewed; 'release download' = 'fail:no assets match the file pattern'; 'release list' = $listed }
    foreach ($case in @(
            @{ gh = @{ 'release view' = 'fail:release not found' }; exclude = ''; exists = $false; version = $null; manifest = $false },
            @{ gh = $lost; exclude = 'v0.5.0-beta.3'; exists = $true; version = '0.5.0-beta.1'; manifest = $false },
            @{ gh = $lost; exclude = 'v0.5.0-beta.1'; exists = $true; version = '0.4.11'; manifest = $false },
            @{ gh = @{ 'release view' = $viewed; 'release download' = '0.5.0-beta.2' }; exclude = ''; exists = $true; version = '0.5.0-beta.2'; manifest = $true }
        )) {
        $global:gstGh = $case.gh
        $channel = Get-GstChannelManifest -Directory $channelDir -ExcludeTag $case.exclude
        if ($channel.Exists -ne $case.exists -or $channel.Version -ne $case.version -or $channel.FromManifest -ne $case.manifest) {
            throw "Unexpected channel: $($channel.Exists) $($channel.Version) $($channel.FromManifest)"
        }
        if ($case.manifest -and -not (Test-Path -LiteralPath $channel.Path)) { throw 'The channel manifest was not kept' }
        if ($global:LASTEXITCODE -ne 0) { throw 'A handled gh failure left a failing exit code' }
    }
    $global:gstGh = @{ 'release view' = '{"tagName":"v0.5.0-beta.2","isDraft":true,"isPrerelease":true}' }
    if (-not (Get-GstRelease 'v0.5.0-beta.2').isDraft) { throw 'A draft release was not reported as one' }
    $global:gstGh = @{ 'release view' = 'fail:release not found' }
    if ($null -ne (Get-GstRelease 'v0.5.0-beta.2')) { throw 'A missing release was found' }
    foreach ($failure in @(
            @{ 'release view' = 'fail:HTTP 502: Bad Gateway' },
            @{ 'release view' = $viewed; 'release download' = 'fail:HTTP 401: Bad credentials' },
            @{ 'release view' = $viewed; 'release download' = 'fail:no assets match the file pattern'; 'release list' = 'fail:HTTP 500' }
        )) {
        $global:gstGh = $failure
        $caught = $null
        try { Get-GstChannelManifest -Directory $channelDir | Out-Null } catch { $caught = $_ }
        if (-not $caught) { throw 'A failed gh request passed for an answer' }
    }
    Remove-Item Function:\gh
    $global:LASTEXITCODE = 0
    'PASS: reading releases through gh'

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
