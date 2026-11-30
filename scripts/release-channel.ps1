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

# CI only (needs gh with GH_TOKEN and GH_REPO): whether the fixed beta-channel prerelease exists, and the version
# in its latest-beta.json ($null while it has none), downloaded into $Directory. A missing release or file is an
# answer; any other gh failure throws, so a broken request never passes for "no channel yet".
function Get-GstChannelManifest {
    param([Parameter(Mandatory = $true)] [string] $Directory)
    $view = gh release view beta-channel --json tagName 2>&1
    if ($LASTEXITCODE -ne 0) {
        $global:LASTEXITCODE = 0
        if ("$view" -match 'release not found') { return [pscustomobject]@{ Exists = $false; Version = $null } }
        throw "Could not read the beta-channel release: $view"
    }
    New-Item -ItemType Directory -Force -Path $Directory | Out-Null
    $download = gh release download beta-channel --pattern latest-beta.json --dir $Directory --clobber 2>&1
    if ($LASTEXITCODE -ne 0) {
        $global:LASTEXITCODE = 0
        if ("$download" -match 'no assets match') { return [pscustomobject]@{ Exists = $true; Version = $null } }
        throw "Could not download latest-beta.json: $download"
    }
    $manifest = Get-Content -Raw -LiteralPath (Join-Path $Directory 'latest-beta.json') | ConvertFrom-Json
    Split-GstVersion $manifest.version | Out-Null
    return [pscustomobject]@{ Exists = $true; Version = [string] $manifest.version }
}
