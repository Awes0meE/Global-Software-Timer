# v0.5.2 Capture Accuracy Design

Status: binding, 2026-12-05. The user picked items 1, 2 and 5 of the capture review on 2026-12-05 (「先做125」) and approved the merge list in §C as written (「按清单合并」).

This spec is written in English. Every UI string is given in Chinese exactly as it must appear. v0.5.2 is a patch release: it corrects how existing numbers are counted and adds no feature, no setting and no UI.

The review compared GST with ActivityWatch (aw-watcher-window, aw-watcher-afk, aw-server-rust, aw-core, aw-webui) and Tai (Planshit/Tai). Its findings are summarised in §E.

## Goal and scope

| Do | Do not |
| --- | --- |
| A. End 活跃 at the last input when the user walks away, not five minutes later | Change the five-minute threshold |
| B. End 活跃 as soon as the session is locked | Change 运行 or 窗口 while locked (CURRENT_STATE: 锁屏不等于睡眠) |
| C. Fold the same software installed in several folders into one identity, history included | Add a merge or split UI; merge by product name alone |
| Keep the four timeline equalities true every day | Rewrite days recorded before the upgrade for A and B |
| | Event-driven focus (review item 4) and gamepad input (item 3): later |
| | 有声音算活跃 (roadmap 0.6.1) |

## A. 活跃 ends at the last input

**Today.** A tick is active when `GetLastInputInfo` says the last input was at most 300 s ago (`ACTIVE_IDLE_THRESHOLD`, `lib.rs`). When the user walks away, the next 300 s are still credited as 活跃 and only then does activity stop. Every departure adds up to five minutes of 活跃 that should be 挂机.

**New rule.** When a tick finds the user away after being active, the time from the last input up to this tick is re-credited as inactive. ActivityWatch does the same (`aw-watcher-afk/afk.py`: the AFK event starts at `last_input`). Pauses shorter than the threshold stay active, as today: a user who stops typing to read for two minutes and then types again is active the whole time.

**Mechanism.**

- The tracker keeps an in-memory journal of the active chunks it credited in the last `threshold + MAX_TICK_CREDIT`: for each chunk the date, start, credited seconds, the focused app id (if any) and the timeline segment id. Inactive ticks clear the journal; a scan break clears it.
- On the first away tick after an active one, `cutoff = now − idle`. For every journaled chunk ending after `cutoff`, the seconds after `cutoff` are taken back from:
  - `daily_system_usage.active_seconds` for the chunk's date;
  - `daily_app_usage.active_seconds` for the chunk's date and focused app;
  - the timeline: a segment wholly after `cutoff` turns inactive; the segment that contains `cutoff` is cut there, its tail becoming a new inactive segment (same date and focus, `start_reason = "activity_changed"`).
- The tick's own chunk is then recorded as inactive as usual, and the segment cursor points at the last converted segment so the chunk extends it.
- Everything happens in the tick's savepoint, so a crash leaves either the old or the new numbers.
- Seconds are whole: a chunk's taken-back seconds are `min(chunk seconds, ceil(chunk_end − cutoff))`, never negative.
- After a restart the journal is empty, so a departure that straddles a restart is not taken back. This is acceptable.

**Effects.** 活跃 and the streaks built on it can only go down; 专注, 窗口, 运行, 记录 are unchanged; 挂机 = 专注 − 活跃 grows by the same amount. The live 今日活跃 readout drops by up to five minutes at the moment the departure is detected. Days before the upgrade keep their numbers.

## B. 活跃 ends when the session locks

**Today.** On the lock screen the foreground window is LockApp, a system process, so no app gets 专注. But `GetLastInputInfo` keeps counting from the last input, so the first five minutes of the lock are still 活跃.

**New rule.** A locked session is never active. The lock state is read on every tick with `WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTSSessionInfoEx)`: `WTSINFOEXW.Level1.SessionFlags == WTS_SESSIONSTATE_LOCK` means locked; unknown or failure means not locked. No window, hook or message loop is needed; the `Win32_System_RemoteDesktop` feature is already enabled.

**Interaction with A.** Locking is a departure: the first locked tick after an active one takes back from the last input, as in A. Pressing Win+L is itself input, so this usually takes back only the seconds between the key press and the tick.

运行 and 窗口 keep counting while locked: apps keep running and keep their windows.

## C. One software, several install folders

**Today.** An identity is `app:` plus the version-insensitive executable path (`software_family_key`). The same program installed in two folders becomes two rows with the same name. On the user's machine: SolidWorks ×2 (`E:\software\...` and `D:\Program Files\...`), Plain Craft Launcher 2 ×3, python ×3, git ×3, transocks ×2, POOLS ×2, ezbookkeeping ×2, pubkey_verify ×2, FIND YOU test ×2.

**Rule.** Two `app:` identities are the same software when all of these hold:

1. Their executables have the same file name, ignoring case.
2. The name is not a generic one: `launcher`, `game`, `start`, `client`, `main`, `app`, `run`, `play`, `setup`, `install`, `installer`, `update`, `updater`, `uninstall`, `unins000`, `bootstrap`, `helper`, `host`, `server`, `service`, `electron`.
3. Their companies do not conflict: when both executables still exist and both carry a non-empty `CompanyName` in their version resource, the two must be equal (case-insensitive, trimmed). A missing file or an empty company is no conflict.

Product names are not compared: they carry versions (`SOLIDWORKS 2022` vs `SOLIDWORKS 2026`). `known:` identities (WPS) are never folded further.

On the user's machine the rule folds SolidWorks, Plain Craft Launcher 2, python, git, transocks, POOLS, ezbookkeeping, pubkey_verify and FIND YOU test; it keeps the two `launcher.exe` (Wallpaper Engine, Rockstar Games Launcher) and the two TranslucentTB (different companies) apart.

**Storage.** A new table, created by `migrate()` on every start (`CREATE TABLE IF NOT EXISTS`, schema stays 3):

```sql
CREATE TABLE IF NOT EXISTS software_identity_aliases (
    alias_key TEXT PRIMARY KEY,
    canonical_key TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

An app's identity becomes `alias(computed key)` or the computed key. Aliases are decided once and never re-decided, so a deleted executable cannot make a merge flip later. The canonical identity is the oldest one (`software_identities.created_at`, then key).

**When.**

- At startup, inside the existing maintenance savepoint, before `consolidate_software_identities`: group the `app:` identities by the rule, write aliases, and let the existing consolidation fold them with `merge_software_identity` (runtime, focus, timeline segments and spans, 特别关注 and 隐藏 lists; hidden wins; the 86 400 s cap per day stays).
- Before the first merge on a database, back it up with `VACUUM INTO backups\GST-合并前-<date>-<time>.db`, as the v0.4.5 cleanup did. No backup when nothing merges.
- While tracking: when a scan meets a new install folder, its identity is checked against existing identities before the first credit, so it never starts a row of its own.
- The display name of a folded identity follows the existing member preference (`prefer_identity_member`); a user rename on any member wins.

**Settings files.** Exports list canonical keys. On import, a digest that matches an alias key maps to its canonical identity.

**No UI.** There is no way to split a merged identity in v0.5.2. The generic-name list and the company check keep false merges rare; the pre-merge backup is the way back.

## D. Tests and acceptance

- A: a scripted tracker run (fake activity source) — active, then idle past the threshold — credits 活跃 only up to the last input; the four equalities hold on the result; a pause shorter than the threshold stays active; a day boundary inside the taken-back stretch takes back from both dates; a break inside the journal window takes nothing back.
- B: a fake lock source — locked ticks are inactive; locking after activity takes back from the last input; unknown lock state counts as unlocked.
- C: the rule on the machine's real cases (as fixtures with fake companies), generic names, company conflict, missing files; startup folds history into the oldest identity and the four equalities still hold; an import file with an alias digest lands on the canonical identity; running the fold twice changes nothing.
- Upgrade matrix: v0.5.1's `storage.rs` is identical to v0.4.11's, so the v0.4.11 sample already stands for it. v0.5.2 changes `storage.rs`, so the release adds a v0.5.2 sample with `scripts/upgrade-matrix/make-sample.ps1 -Tag v0.5.2 -Chain`.
- After installing: on a read-only copy of the user's database, the four equalities for the days after the upgrade, the folded identities, and the backup.

## E. Review findings kept for later

- **Event-driven focus.** Tai hooks `EVENT_SYSTEM_FOREGROUND` (`AppObserver.cs`); GST samples the foreground every 5 s, so visits shorter than a tick are hit or miss and timeline edges can be off by up to 5 s. Totals average out.
- **Gamepad input.** `GetLastInputInfo` sees only keyboard and mouse. Unverified: a game played on a controller may lose 活跃 after five minutes. XInput's packet number would show it.
- **有声音算活跃** stays in 0.6.1. Tai's device-wide peak meter credits any app's sound to the foreground app; use per-app audio sessions instead.
- Already fine in GST, worse elsewhere: elevated processes are read (Tai drops them), the current session survives a crash (Tai loses it), identity is the path (both others use the bare name, which merges unrelated `launcher.exe`).
