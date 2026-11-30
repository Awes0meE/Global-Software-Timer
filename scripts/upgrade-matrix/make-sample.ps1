<#
.SYNOPSIS
Builds upgrade-matrix database samples with the code of released tags.

.DESCRIPTION
For each tag: checks the tag out in a throwaway worktree, drops in
make_upgrade_sample.rs plus the adapter for that tag's API, and runs it with
that version's own Store/migrate/tracker code. The result is a small synthetic
database exactly as that version writes it (fake processes, fixed dates, a few
settings rows). No real database is read.

Each tag's sample goes to src-tauri/tests/fixtures/upgrade/<tag>.sqlite3.
With -Chain the same build also continues fixtures/upgrade/chain.sqlite3, one
file that every release in turn opened and recorded into, the way a
long-time user's database went through each upgrade (list the tag in the
fixtures README when you add it).

When cutting a release, add its sample before publishing:
  . .\scripts\dev-env.ps1
  .\scripts\upgrade-matrix\make-sample.ps1 -Tag v0.5.0 -Chain
then run `cargo test --test upgrade_matrix_tests`. If the release changed the
tracker/ProcessSnapshot API, add an adapter under adapters\ and a branch in
Get-Adapter. If it added a setting, add it to Get-Settings.

.EXAMPLE
.\scripts\upgrade-matrix\make-sample.ps1 -Tag v0.4.8,v0.4.9
#>
param(
    [Parameter(Mandatory = $true)][string[]]$Tag,
    [switch]$Chain,
    [string]$Scratch = (Join-Path $env:TEMP "gst-upgrade-matrix"),
    [switch]$KeepWorktree
)

# Native tools (git, cargo) report progress on stderr: check $LASTEXITCODE instead.
$ErrorActionPreference = "Continue"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$fixtures = Join-Path $repo "src-tauri\tests\fixtures\upgrade"
$worktree = Join-Path $Scratch "checkout"
$target = Join-Path $Scratch "target"
$out = Join-Path $Scratch "out"
New-Item -ItemType Directory -Force $fixtures, $out -ErrorAction Stop | Out-Null

# v0.4.9 could not record into a database built by an earlier release (no
# tray_seconds; fixed in v0.4.10), so on the chain only its start-up runs.
$ChainStartOnly = @("v0.4.9")

# Which adapter matches the tag's tracker/ProcessSnapshot API.
function Get-Adapter([version]$v) {
    if ($v -ge [version]"0.4.5") { return "v0.4.5" }
    if ($v -ge [version]"0.1.5") { return "v0.1.5" }
    if ($v -ge [version]"0.1.4") { return "v0.1.4" }
    if ($v -ge [version]"0.1.3") { return "v0.1.3" }
    if ($v -ge [version]"0.1.1") { return "v0.1.1" }
    return "v0.1.0"
}

# Non-default values for every setting the tag's settings page could store.
function Get-Settings([version]$v) {
    $rows = @("window.close_behavior=exit")
    if ($v -ge [version]"0.1.2") { $rows += "startup.autostart_enabled=false" }
    if ($v -ge [version]"0.1.4") { $rows += "ui.duration_format=hours_minutes" }
    if ($v -ge [version]"0.2.1") { $rows += "ui.theme=dark" }
    if ($v -ge [version]"0.4.4") {
        $rows += "ui.accent=violet", "ui.eink=forest", "ui.week_start=sunday",
            "ui.start_page=statistics", "ui.reduce_motion=reduce"
    }
    if ($v -ge [version]"0.4.5") { $rows += "ui.text_size=large" }
    if ($v -ge [version]"0.4.8") { $rows += "ui.motion_speed=slow" }
    return ($rows -join ";")
}

function Invoke-Generator([string]$manifest, [string]$db, [string]$day1, [string]$day2, [string]$settings, [bool]$startOnly = $false) {
    $env:GST_SAMPLE_START_ONLY = if ($startOnly) { "1" } else { "0" }
    $env:GST_SAMPLE_OUT = $db
    $env:GST_SAMPLE_DAY1 = $day1
    $env:GST_SAMPLE_DAY2 = $day2
    $env:GST_SAMPLE_SETTINGS = $settings
    $env:GST_SAMPLE_BACKUPS = Join-Path $out "backups"
    cargo test --manifest-path $manifest --locked --test make_upgrade_sample -- --nocapture
    if ($LASTEXITCODE -ne 0) { throw "sample generator failed for $db" }
}

if (-not (Test-Path $worktree)) {
    git -C $repo worktree add --detach $worktree $Tag[0]
    if ($LASTEXITCODE -ne 0) { throw "git worktree add failed" }
}

$chainFile = Join-Path $out "chain.sqlite3"
if ($Chain) {
    Remove-Item -Force -ErrorAction SilentlyContinue $chainFile, "$chainFile-wal", "$chainFile-shm"
    $existing = Join-Path $fixtures "chain.sqlite3"
    if (Test-Path $existing) { Copy-Item -ErrorAction Stop $existing $chainFile }
}

$previousTarget = $env:CARGO_TARGET_DIR
try {
    $env:CARGO_TARGET_DIR = $target
    foreach ($name in $Tag) {
        $version = [version]($name.TrimStart("v"))
        $adapter = Get-Adapter $version
        $settings = Get-Settings $version
        $tests = Join-Path $worktree "src-tauri\tests"
        $manifest = Join-Path $worktree "src-tauri\Cargo.toml"

        Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $tests "make_upgrade_sample.rs")
        Remove-Item -Recurse -Force -ErrorAction SilentlyContinue (Join-Path $tests "upgrade_sample")
        git -C $worktree checkout --quiet --detach $name
        if ($LASTEXITCODE -ne 0) { throw "git checkout $name failed" }
        New-Item -ItemType Directory -Force (Join-Path $worktree "dist"), (Join-Path $tests "upgrade_sample") | Out-Null
        Copy-Item -ErrorAction Stop (Join-Path $PSScriptRoot "make_upgrade_sample.rs") $tests
        Copy-Item -ErrorAction Stop (Join-Path $PSScriptRoot "adapters\$adapter.rs") (Join-Path $tests "upgrade_sample\adapter.rs")

        if ($adapter -in @("v0.1.0", "v0.1.1", "v0.1.3")) {
            # Before v0.1.4 sessions use the wall clock, so both days are today.
            $day1 = $day2 = (Get-Date).ToString("yyyy-MM-dd")
        } else {
            # The day before the tag and the tag's own day.
            $released = [datetime](git -C $repo log -1 --format=%cs $name)
            $day1 = $released.AddDays(-1).ToString("yyyy-MM-dd")
            $day2 = $released.ToString("yyyy-MM-dd")
        }

        $db = Join-Path $out "$name.sqlite3"
        Remove-Item -Force -ErrorAction SilentlyContinue $db, "$db-wal", "$db-shm"
        Write-Host "== $name (adapter $adapter, $day1 / $day2)"
        Invoke-Generator $manifest $db $day1 $day2 $settings
        Copy-Item -Force -ErrorAction Stop $db (Join-Path $fixtures "$name.sqlite3")

        if ($Chain) {
            # "next": the two days after the chain's last recorded day.
            $chainDay = if ($adapter -in @("v0.1.0", "v0.1.1", "v0.1.3")) { $day1 } else { "next" }
            Write-Host "== $name continues chain.sqlite3"
            Invoke-Generator $manifest $chainFile $chainDay $chainDay $settings ($name -in $ChainStartOnly)
        }
    }
    if ($Chain) {
        Copy-Item -Force -ErrorAction Stop $chainFile (Join-Path $fixtures "chain.sqlite3")
    }
} finally {
    foreach ($variable in "GST_SAMPLE_START_ONLY", "GST_SAMPLE_OUT", "GST_SAMPLE_DAY1", "GST_SAMPLE_DAY2", "GST_SAMPLE_SETTINGS", "GST_SAMPLE_BACKUPS") {
        Remove-Item -ErrorAction SilentlyContinue "Env:$variable"
    }
    $env:CARGO_TARGET_DIR = $previousTarget
    if (-not $KeepWorktree) {
        git -C $repo worktree remove --force $worktree
    }
}
