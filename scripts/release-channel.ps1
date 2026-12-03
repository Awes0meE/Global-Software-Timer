# Release channel rules (v0.5.0 beta channel, docs/superpowers/specs/2026-11-30-beta-channel-design.md sections 2-3).
# Dot-sourced by release-build.ps1 and the Windows release workflow; tested by test-release-build.ps1.
# Runs on Windows PowerShell 5.1 and PowerShell 7, and never relies on [semver] to order prerelease identifiers.

# A release version as its three numbers and its prerelease identifiers (none for a stable release).
function Split-GstVersion {
    param([Parameter(Mandatory = $true)] [string] $Version)
    if ($Version -notmatch '^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$') {
        throw "Not a release version: $Version"
    }
    $pre = @()
    if ($Matches[4]) { $pre = @($Matches[4] -split '\.') }
    [pscustomobject]@{
        Core = @([decimal] $Matches[1], [decimal] $Matches[2], [decimal] $Matches[3])
        Pre = $pre
    }
}

# Semver precedence: -1, 0 or 1. 0.5.0-beta.9 < 0.5.0-beta.10 < 0.5.0 < 0.5.1-beta.1 (numeric identifiers
# compare as numbers, a release ranks above its prereleases).
function Compare-GstVersion {
    param(
        [Parameter(Mandatory = $true)] [string] $Left,
        [Parameter(Mandatory = $true)] [string] $Right
    )
    $a = Split-GstVersion $Left
    $b = Split-GstVersion $Right
    for ($i = 0; $i -lt 3; $i++) {
        if ($a.Core[$i] -ne $b.Core[$i]) { return [Math]::Sign($a.Core[$i] - $b.Core[$i]) }
    }
    $aPre = @($a.Pre)
    $bPre = @($b.Pre)
    if ($aPre.Count -eq 0 -and $bPre.Count -eq 0) { return 0 }
    if ($aPre.Count -eq 0) { return 1 }
    if ($bPre.Count -eq 0) { return -1 }
    for ($i = 0; $i -lt [Math]::Min($aPre.Count, $bPre.Count); $i++) {
        $x = [string] $aPre[$i]
        $y = [string] $bPre[$i]
        $xNumeric = $x -match '^\d+$'
        $yNumeric = $y -match '^\d+$'
        if ($xNumeric -and $yNumeric) {
            $order = ([decimal] $x).CompareTo([decimal] $y)
        } elseif ($xNumeric) {
            $order = -1
        } elseif ($yNumeric) {
            $order = 1
        } else {
            $order = [Math]::Sign([string]::CompareOrdinal($x, $y))
        }
        if ($order -ne 0) { return [Math]::Sign($order) }
    }
    return [Math]::Sign($aPre.Count - $bPre.Count)
}

# What a branch may publish: 'stable' (X.Y.Z from main) or 'beta' (X.Y.0-beta.N, N from 1, from feat/vX.Y.0
# with the same X.Y.0). Anything else throws: a beta on main, a stable release or a patch beta on a version
# branch, beta.0, or a version that is neither.
function Get-GstReleaseKind {
    param(
        [Parameter(Mandatory = $true)] [string] $Branch,
        [Parameter(Mandatory = $true)] [string] $Version
    )
    if ($Version -match '^\d+\.\d+\.\d+$') {
        if ($Branch -ceq 'main') { return 'stable' }
        throw "Stable release $Version is published from main only, not from $Branch"
    }
    if ($Version -match '^(\d+)\.(\d+)\.0-beta\.([1-9]\d*)$') {
        $minor = "$($Matches[1]).$($Matches[2]).0"
        if ([decimal] $Matches[3] -gt 65535) { throw "Beta number above 65535 cannot be an MSI version: $Version" }
        if ($Branch -ceq "feat/v$minor") { return 'beta' }
        throw "Beta $Version is published from feat/v$minor only, not from $Branch"
    }
    throw "Invalid release version: $Version (X.Y.Z, or X.Y.0-beta.N with N from 1)"
}

# What a build validates as: a release commit (its subject starts with 'chore(release): publish ') must pass
# Get-GstReleaseKind. Any other push only builds to validate, so a version branch merged into main before its
# own release commit (main still carrying X.Y.0-beta.N for one push) builds as that version's kind instead of
# failing; the publish job still refuses anything that is not a release commit.
function Get-GstBuildKind {
    param(
        [Parameter(Mandatory = $true)] [string] $Branch,
        [Parameter(Mandatory = $true)] [string] $Version,
        [AllowNull()] [AllowEmptyString()] [string] $HeadMessage
    )
    $subject = if ($HeadMessage) { ($HeadMessage -split "`r?`n", 2)[0] } else { '' }
    if ($subject.StartsWith('chore(release): publish ')) { return Get-GstReleaseKind -Branch $Branch -Version $Version }
    return Get-GstVersionKind $Version
}

# The updater manifest a release publishes beside its installers.
function Get-GstManifestName {
    param([Parameter(Mandatory = $true)] [ValidateSet('stable', 'beta')] [string] $Kind)
    if ($Kind -eq 'beta') { return 'latest-beta.json' }
    return 'latest.json'
}

# Whether a release may write its manifest over latest-beta.json on the beta-channel release, whose manifest is
# for $Current (empty when there is none yet): only a newer version, so the channel always holds the newer of
# the latest stable and the latest beta release.
function Test-GstChannelManifestUpdate {
    param(
        [AllowNull()] [AllowEmptyString()] [string] $Current,
        [Parameter(Mandatory = $true)] [string] $Candidate
    )
    if (-not $Current) { return $true }
    return (Compare-GstVersion $Candidate $Current) -gt 0
}

# WiX needs a numeric MSI version: X.Y.0-beta.N builds as X.Y.0.N. A stable version needs none ($null), so a
# stable build passes no extra config and keeps its own X.Y.Z.
function Get-GstMsiVersion {
    param([Parameter(Mandatory = $true)] [string] $Version)
    if ($Version -match '^\d+\.\d+\.\d+$') { return $null }
    if ($Version -match '^(\d+)\.(\d+)\.0-beta\.([1-9]\d*)$') {
        if ([decimal] $Matches[3] -gt 65535) { throw "Beta number above 65535 cannot be an MSI version: $Version" }
        return "$($Matches[1]).$($Matches[2]).0.$($Matches[3])"
    }
    throw "No MSI version for $Version (X.Y.Z, or X.Y.0-beta.N with N from 1)"
}

# 'beta' for a prerelease version such as 0.5.0-beta.2, 'stable' otherwise.
function Get-GstVersionKind {
    param([Parameter(Mandatory = $true)] [string] $Version)
    if (@((Split-GstVersion $Version).Pre).Count -gt 0) { return 'beta' }
    return 'stable'
}

# What the publish job does with latest-beta.json on the beta-channel release, whose manifest is for $Current
# (empty when it has none):
#   create  no channel yet and this is a beta: open the channel, then upload
#   upload  this version is newer
#   skip    no channel yet for a stable release, the same version again (a rerun), or an older stable release
#           (a hotfix published while a newer beta is out)
#   refuse  an older beta, or the same beta when its own release does not exist yet
function Get-GstChannelAction {
    param(
        [Parameter(Mandatory = $true)] [ValidateSet('stable', 'beta')] [string] $Kind,
        [Parameter(Mandatory = $true)] [bool] $Exists,
        [AllowNull()] [AllowEmptyString()] [string] $Current,
        [Parameter(Mandatory = $true)] [string] $Candidate
    )
    if (-not $Exists) {
        if ($Kind -eq 'beta') { return 'create' }
        return 'skip'
    }
    if ($Current -and $Current -ceq $Candidate) { return 'skip' }
    if (Test-GstChannelManifestUpdate -Current $Current -Candidate $Candidate) { return 'upload' }
    if ($Kind -eq 'beta') { return 'refuse' }
    return 'skip'
}

# The newest GST release version among release tags (vX.Y.Z or vX.Y.Z-pre), leaving out $Exclude; $null when
# there is none. Used when beta-channel has lost its latest-beta.json.
function Get-GstNewestReleaseVersion {
    param(
        [AllowEmptyCollection()] [string[]] $Tags = @(),
        [AllowEmptyString()] [string] $Exclude = ''
    )
    $newest = $null
    foreach ($tag in @($Tags)) {
        if ($tag -ceq $Exclude -or $tag -notmatch '^v(.+)$') { continue }
        $version = $Matches[1]
        try { Split-GstVersion $version | Out-Null } catch { continue }
        if (-not $newest -or (Compare-GstVersion $version $newest) -gt 0) { $newest = $version }
    }
    return $newest
}

# A property of a parsed JSON object, or $null when the object is $null or has no such property. Reads every
# optional field, so a missing one is absent rather than an error under a caller's Set-StrictMode -Version Latest.
function Get-GstProperty {
    param(
        [AllowNull()] $Object,
        [Parameter(Mandatory = $true)] [string] $Name
    )
    if ($null -eq $Object) { return $null }
    $property = $Object.PSObject.Properties[$Name]
    if (-not $property) { return $null }
    return $property.Value
}

# Differences between two updater manifests: the version, and per platform its url, size and signature. Empty
# when latest-beta.json is exactly the manifest published with that version's release.
function Compare-GstManifest {
    param(
        [Parameter(Mandatory = $true)] $Channel,
        [Parameter(Mandatory = $true)] $Release
    )
    $differences = @()
    if ([string] (Get-GstProperty $Channel 'version') -cne [string] (Get-GstProperty $Release 'version')) { $differences += 'version' }
    $ourPlatforms = Get-GstProperty $Channel 'platforms'
    $theirPlatforms = Get-GstProperty $Release 'platforms'
    foreach ($platform in @('windows-x86_64', 'windows-x86_64-nsis', 'windows-x86_64-msi')) {
        $ours = Get-GstProperty $ourPlatforms $platform
        $theirs = Get-GstProperty $theirPlatforms $platform
        if (-not $ours -or -not $theirs) { $differences += "$platform missing"; continue }
        foreach ($field in @('url', 'size', 'signature')) {
            if ([string] (Get-GstProperty $ours $field) -cne [string] (Get-GstProperty $theirs $field)) { $differences += "$platform $field" }
        }
    }
    return $differences
}

# CI only (gh with GH_TOKEN and GH_REPO). Runs gh and returns its exit code and output, stderr included. The local
# Continue keeps Windows PowerShell 5.1 from turning gh's stderr into a terminating NativeCommandError under a
# caller's Stop, so this works on 5.1 and 7.
function Invoke-GstGh {
    $ErrorActionPreference = 'Continue'
    $lines = @(& gh @args 2>&1 | ForEach-Object { "$_" })
    $exitCode = $global:LASTEXITCODE
    $global:LASTEXITCODE = 0
    [pscustomobject]@{ ExitCode = $exitCode; Text = ($lines -join "`n") }
}

# CI only: the release with this tag (tagName, isDraft, isPrerelease), or $null when there is none. Any other gh
# failure throws, so a broken request never passes for "no release".
function Get-GstRelease {
    param([Parameter(Mandatory = $true)] [string] $Tag)
    $view = Invoke-GstGh release view $Tag --json 'tagName,isDraft,isPrerelease'
    if ($view.ExitCode -ne 0) {
        if ($view.Text -match 'release not found') { return $null }
        throw "Could not read release ${Tag}: $($view.Text)"
    }
    return $view.Text | ConvertFrom-Json
}

# CI only: downloads one asset of a release into $Directory and returns its path, or $null when the release has
# no such asset.
function Save-GstReleaseAsset {
    param(
        [Parameter(Mandatory = $true)] [string] $Tag,
        [Parameter(Mandatory = $true)] [string] $Name,
        [Parameter(Mandatory = $true)] [string] $Directory
    )
    New-Item -ItemType Directory -Force -Path $Directory | Out-Null
    $download = Invoke-GstGh release download $Tag --pattern $Name --dir $Directory --clobber
    if ($download.ExitCode -ne 0) {
        if ($download.Text -match 'no assets match') { return $null }
        throw "Could not download $Name from ${Tag}: $($download.Text)"
    }
    return (Join-Path $Directory $Name)
}

# CI only: whether the fixed beta-channel prerelease exists, and the version the channel stands at. That is the
# version in its latest-beta.json (downloaded to Path), or, when the file is gone, the newest published
# non-draft release other than $ExcludeTag, so a lost manifest never lets an older version in.
function Get-GstChannelManifest {
    param(
        [Parameter(Mandatory = $true)] [string] $Directory,
        [AllowEmptyString()] [string] $ExcludeTag = ''
    )
    if (-not (Get-GstRelease 'beta-channel')) {
        return [pscustomobject]@{ Exists = $false; Version = $null; FromManifest = $false; Path = $null }
    }
    $path = Save-GstReleaseAsset -Tag 'beta-channel' -Name 'latest-beta.json' -Directory $Directory
    if ($path) {
        $manifest = Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
        $manifestVersion = [string] (Get-GstProperty $manifest 'version')
        if (-not $manifestVersion) { throw 'latest-beta.json on beta-channel has no version' }
        Split-GstVersion $manifestVersion | Out-Null
        return [pscustomobject]@{ Exists = $true; Version = $manifestVersion; FromManifest = $true; Path = $path }
    }
    $list = Invoke-GstGh release list --exclude-drafts --limit 200 --json tagName
    if ($list.ExitCode -ne 0) { throw "Could not list the releases: $($list.Text)" }
    $tags = @(($list.Text | ConvertFrom-Json) | ForEach-Object { [string] (Get-GstProperty $_ 'tagName') })
    $newest = Get-GstNewestReleaseVersion -Tags $tags -Exclude $ExcludeTag
    return [pscustomobject]@{ Exists = $true; Version = $newest; FromManifest = $false; Path = $null }
}
