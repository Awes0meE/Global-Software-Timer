# v0.5.2 Capture Accuracy Plan

Spec: `docs/superpowers/specs/2026-12-05-v052-capture-accuracy-design.md` (binding). Branch `feat/v0.5.2`, worktree `.worktrees/v0.5.2`, from main `5ef1922`. Local only until the user approves a push.

Every task: TDD (a failing test first, reproduced), `cargo fmt`, `cargo clippy --all-targets -- -D warnings`, the touched test targets, commit by path (never `git commit -a`), then an independent review. Run cargo at low priority with at most 2 jobs; load `scripts/dev-env.ps1` first; the shared target dir is `.worktrees/v01-implementation/src-tauri/target`.

## Task 1. Take back 活跃 at a departure (spec §A)

- `tracker.rs`: an active-chunk journal in `TrackingState` (date, chunk start, seconds, focused app id, segment id), pruned to `threshold + MAX_TICK_CREDIT`, cleared on inactive ticks and breaks.
- On the first away tick after an active one: `cutoff = now − idle`; take back seconds after `cutoff` from `daily_system_usage.active_seconds`, `daily_app_usage.active_seconds` and the timeline segments (flip whole segments, cut the one containing `cutoff`); point the segment cursor at the last converted segment.
- `ActivitySource` gains the idle duration at the tick (already there) so the cutoff and the active verdict come from one reading.
- `storage.rs`: decrement helpers (clamped at 0) and a segment split/flip helper.
- Tests in `src-tauri/tests/tracker_tests.rs`: spec §D items for A, plus the four equalities on the scripted run.

## Task 2. Locked session is inactive (spec §B)

- `activity.rs`: `is_locked()` on `ActivitySource` (default `false`), Windows impl with `WTSQuerySessionInformationW` / `WTSSessionInfoEx`; unknown means unlocked.
- Tracker: `away = locked || idle > threshold`; a lock after activity takes back from the last input as in Task 1.
- Tests with a fake source.

## Task 3. Fold one software installed in several folders (spec §C)

- `storage.rs`: `software_identity_aliases` table in `migrate()`; the same-software rule (file name, generic names, company check); company read from the version resource (`GetFileVersionInfoW` / `VerQueryValueW`, behind a trait so tests use fakes); alias resolution wherever an app's identity key is computed (`software_identity_parts_for_app` callers, `tracked_app_names`, the bulk identity map, `consolidate_software_identities`).
- Startup: decide aliases, back up with `VACUUM INTO backups\GST-合并前-*.db` before the first fold, then let `consolidate_software_identities` fold history.
- Tracking: a new install folder joins an existing identity before its first credit.
- `export.rs`: import maps alias digests to canonical identities.
- Tests: spec §D items for C, idempotence, equalities after the fold.

## Task 4. Upgrade sample, docs, checks

- `src-tauri/tests/fixtures/upgrade`: v0.5.1 is covered by the v0.4.11 sample (identical `storage.rs`, README updated); at release, add the v0.5.2 sample per its README.
- Docs: `docs/time-naming.md` (活跃 ends at the last input; locked is never 活跃), `CHANGELOG.md` Unreleased, `docs/CURRENT_STATE.md`, `PRIVACY.md` if the version-resource read needs a line, `memory.md`.
- `scripts/check.ps1` green (run through `powershell.exe -File` with an OS-level redirect).

Release (version bump, notes, push) only with the user's OK.
