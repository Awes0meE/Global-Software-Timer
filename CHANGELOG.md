# Changelog

## v0.5.3 - 2026-12-07

- Fix (timeline): the `回放` transition no longer breaks up when the 视窗 is zoomed in or 此刻 stands near the right-hand end of the band, as it does at `自动` on today. The quarter-hour cars kept the width a quarter hour has in a zoomed band (a quarter of the band at `1小时`) and the turn down at the band's end could shrink to 34 px, so the train bent at a right angle and the long cars, smeared by their speed, stood off the turn like spines. The cars now close up to the length a quarter hour has at `24小时`, and the turn is at least 120 px wide (it begins left of 此刻 when there is no room right of it).
- Perf: the `概览` software list and the `软件` page no longer read and parse every recorded session on each refresh. Sessions already read stay in memory and only new and still-open ones are read again, since a session is never written again once it has ended. On a six-month database a refresh of the `概览` list went from about 44 ms to 8 ms and of the `软件` page from about 29 ms to 10 ms, and it no longer grows with the history.
- Fix (deps): `cookie` 0.18.3 (Dependabot alert #51). GST does not build the affected private-cookie code.

## v0.5.2 - 2026-12-05

- Fix (tracking): 活跃 now ends at the last keyboard or mouse input when you walk away. GST waits five minutes without input before it calls you away, and until now those five minutes were all counted as 活跃; now, once it sees you are away, the time since your last input is counted as 挂机 instead, in the day's 活跃, each software's 活跃 and the timeline alike. Pauses shorter than five minutes still count as 活跃. New records only: earlier days keep what they recorded.
- Fix (tracking): a locked session (Win+L, or Windows locking itself) is no longer 活跃. Until now the first five minutes on the lock screen counted as 活跃. 运行 and 窗口 keep counting while locked, as before. GST reads only whether the session is locked.
- Fix (tracking): the same software installed in several folders is now one software, history included. Until now each folder was its own entry, so a program installed on two drives showed twice with the same name. Two installs are folded when their program files have the same name and the company names in the files do not disagree; generic names such as `launcher.exe` or `setup.exe` are never folded. The first start after the upgrade backs up the database to `backups\GST-合并前-*.db` before it folds anything. GST reads the company name from the program file for this and does not store it.
- Fix (tracking): a last-input time stamped a moment after GST read the clock no longer reads as weeks of idle.

## v0.5.1 - 2026-12-04

- Fix (tracking): GST no longer stops recording when its window goes away without anyone quitting. Closing to the tray was handled only by the page, and the app ended whenever its only window was really closed, so on 2026-12-04 it stopped for 18 minutes with no crash and no one quitting it. Now only the tray's 退出, closing the window with 关闭窗口时 set to exit, 从备份恢复 and 更新并重启 end GST; if the window disappears any other way, recording goes on and GST builds the window again, hidden, so the tray's 打开仪表盘 or starting GST again shows it (at most once every 10 seconds, so a window that keeps failing cannot spin).
- GST now writes why it stopped into its local log (`run_events`): a `tracker_stopped` event with the way it left (`tray_quit`, `close_window`, `restore`, `update`, or `other`, such as Windows ending the session), a `window_lost` event when the window went away without an exit, and a `tracker_started` event with `update_failed` when an update's installer could not start and recording went on. Nothing leaves the computer.
- Fix: the selected key's glide in the sidebar no longer stutters on the first visit to a page, and the key no longer blinks when the glide ends. The glide now runs on transform alone wherever the keys are the same size, so a page loading on the main thread cannot hold it up; and at the end the key gets its face back before its own colour transition returns, instead of fading in again from transparent. Segmented controls keep gliding their width as before.
- Fix (tracking): a program that has only a tray icon is now credited 窗口, not 后台, while it is the one in focus. Its focused window is not on the taskbar (a launcher's popup, a game-streaming client's full-screen view), so it used to collect 专注 with no 窗口 at all, and the `软件` page could show hours of 专注 next to 0 窗口, against 运行 ⊇ 窗口 ⊇ 专注 in `docs/time-naming.md`. Its status reads `窗口运行` while it is in focus. New records only: earlier days keep what they recorded, and the timeline still counts 专注 as 窗口 for them. No schema change (still schema 3).

## v0.5.0 - 2026-12-03

- The `时间轴` page opens in the sidebar (`Ctrl+5`). It shows one day, to the second, from the local timeline GST has recorded since v0.3.1, and has the same `‹ date ›` keys, calendar and `今天` key as `概览` and `后台` (`Ctrl+←` / `Ctrl+→` too); the day it shows is its own and is never saved, so opening the page from the sidebar always starts on today. It opens at `自动`, which fits the 视窗 to the part of the day that has records (a short stretch far from the rest becomes a small label at the left end); the header also offers `24小时`, `6小时`, `1小时` and `10分钟`.
- At the top of the page an e-ink screen holds the `回放` key and four readings about the whole day: `最长连续专注` (with that stretch's software and times), `专注软件`, `挂机` and `切换`. The `回放` key is a thin ring of the day's 专注 (00:00 at the top, clockwise) around a play triangle, with a tower-clock hand pointing at the moment shown.
- Under it, `全天轨迹` draws the 专注 band: each stretch of 专注 in its software's colour, with its icon and, zoomed in, its name; 挂机 inside a stretch (专注 without keyboard or mouse input for 5 minutes or more) is a faint 45° twill, and blanks say why nothing was recorded (machine off, sleep, a clock change, desktop or unrecognised software, hidden software). Under the band a thin 活跃 strip and a 运行 curve (how many software were running) follow, then each software has its own lane, showing at every instant one of 未运行, 运行, 挂机 and 活跃. The five software with the most 专注 in the 视窗 are shown (four in a short window), in the day's order; `展开其他窗口 N 个` adds every other software that had a 窗口 in the 视窗, and then `展开后台 N 个` the ones that only ran in the background.
- Colours come from a software's place in the day's list, so they stay the same at every zoom and on every part of the page: a rainbow from red to purple down the list, spaced by each software's share of the day's 专注, with signal orange left out because it still means 此刻 only. Background-only software go through the same hues once more, paler.
- `视窗台账` under the track lists what the 视窗 holds, with each software's 专注, 其中活跃, 窗口 and 切换进入: the top five software (four in a short window) with `展开其他 N 个` for the rest, and under the table the 视窗's `切换` count with its most frequent pairs and its `最长连续活跃` stretches.
- Pointing at a software, on the band, a lane or a ledger row, frames it in a faint thin accent line, without dimming anything; clicking it spotlights it (everything else steps back) until a click elsewhere or `Esc`. A grey line follows the pointer over the track. Ticking `这一刻` in the panel head (off by default) makes a white line, its time and the `这一刻` card (what was in 专注, 本段, what was running) follow the pointer instead. The wheel zooms over the band and the lanes, a drag pans, a double click shows the whole day, and with the track focused `←` / `→` pan (or move the 这一刻 line a minute, `Shift` ten) and `+` / `-` zoom. The `包含隐藏软件` switch works as on `统计` and `成就`.
- `回放` turns the 专注 band into a train of quarter hours that runs off the right end of the band, loops round and rolls up into the replay dial, and the way back plays the same path in reverse. With `减少动画` (or Windows reduced motion) the two pages just dissolve into each other in 250 ms. The dial has 96 bars, one per quarter hour, longer the more of it was 活跃 and hollow where 挂机 ruled; the bars swell under the hand, and under the pointer, like a dock. The middle shows the software in 专注 at that moment, ringed by the software running with it, and the e-ink screen beside it reads `回放到`, `这一刻`, the running and window counts and `截至这一刻专注`, `挂机` and `切换`. Play, pause, `从头开始` and three speeds (`10分钟/秒`, `30分钟/秒`, `1小时/秒`) run it; clicking the ring or dragging the hand jumps anywhere, `空格` plays or pauses, `←` / `→` step a quarter hour and `Esc` returns to the timeline.
- On `成就`, clicking a recorded day on the heatmap (or pressing `Enter` on it; the arrows move a day or a week) opens that day's timeline.
- `启动时打开` can open `时间轴`. The page shortcuts follow the sidebar: `Ctrl+5` is now `时间轴`, `成就` moves to `Ctrl+6` and `设置` to `Ctrl+7`; `Ctrl+,` still opens `设置`.
- On the timeline, 专注 time also counts as 窗口. A tray-only program whose fullscreen window has no taskbar button (a game-streaming client, for example) had 专注 without 窗口, so its lane and its ledger row could show more 专注 than 窗口. This is how the page reads the records only: the `软件` page, the daily tables, `统计` and the exports still count taskbar windows alone. Where the clock was set back and two records cover the same instants, close-in 专注 tiles stay side by side instead of overlapping, and the `这一刻` card's `本段` reads the band of the software it shows.
- Fix (tracking): 专注 is no longer credited while the foreground window cannot be seen. A dismissed tray popup or launcher bar could stay the foreground window while hidden, so after the user left the computer it kept collecting 专注 (mostly 挂机) for hours. A foreground window that is hidden, minimized, cloaked by Windows or at most 1 pixel wide or high now counts as no software's 专注 (the desktop or unrecognised software); recorded and active time are unchanged, and visible popups, tool windows and fullscreen windows still count. This affects new records only: what was recorded before stays as it is. GST reads only the window's visibility, minimized and cloaked state and its size for this, never its title.
- Days from before the per-segment records (v0.3.1) show only which software ran, without 专注, 活跃 or 窗口; a day without any record says `这一天没有记录`. Today's timeline refreshes every minute without moving the 视窗, the line or the spotlight.
- The page only reads the existing `get_timeline_summary` command: no new collection, no schema change (still schema 3), no new plugin and no network access.
- Tried as `v0.5.0-beta.1` (2026-11-30), the first beta published from the version branch; it ran for three days with no problem reported.

## v0.4.11 - 2026-11-29

- Fix: on the `后台` page, a past day's strip showed `当日后台时长` as some two thousand hours. It added up the background time of every background software of that day (about 150 of them, some 14 hours each), and that total is no length of time. The strip shows `峰值进程数` there instead: each software's highest process count of the day, added up like `峰值内存` beside it, and explained in the same `?` bubble. The `当日后台时长` column of the table, one figure per software, is unchanged, and so is what GST records.

## v0.4.10 - 2026-11-28

- Fix: after updating to v0.4.9 from an earlier version, GST recorded nothing. v0.4.9 added the `tray_seconds` column only when it built a new database, so a database carried over from v0.4.8 or earlier never got it, and every recording step failed on the missing column and was rolled back. GST now adds the column at every start when it is missing, so updating to v0.4.10 makes recording work again. The time between the update to v0.4.9 and the update to v0.4.10 was not recorded and cannot be recovered; everything recorded before it is intact. A new database (a fresh install of v0.4.9) was not affected.

## v0.4.9 - 2026-11-28

- The `今日分布` bar glows again in the dark theme: each segment has the soft 12 px halo in its own colour that v0.4.1 had removed. The segments were checked pixel by pixel at 125% scaling, with and without GPU drawing: they share the same rows, glow or not, so a bright red segment that looks a little higher than the blue one beside it is an effect of colour on a dark ground. To even that out by eye, the dark theme draws the red and yellow segments (identity colours 2 and 5, wherever they fall in the bar) half a physical pixel lower at 100%, 125%, 150%, 175% and 200% scaling. The light theme stays without glow or nudge, as before.
- The `成就` heatmap spreads its shades further apart: the faintest used day now starts at 30% ink instead of 20%, and the full ink is reached at 10 hours of active time instead of 12. The legend strip reads `10小时`.
- On the `设置` screen, `已记录` and `本机数据` are larger (labels 15px, figures 34px, units 17px) and sit in the middle of the screen, level with the clock and the slogan, instead of slightly above it.
- Times have one name each, written down in `docs/time-naming.md`: 记录, 运行, 窗口, 后台, 专注 and 活跃. The `软件` page's `今日活跃` / `共计活跃` were the time a window had focus, idle or not, so they read `今日专注` / `累计专注` now; `活跃` is only ever 专注 with keyboard or mouse input in the last 5 minutes, as on `概览`. `前台` and `窗口开着` became `窗口` (`今日窗口`, `累计窗口`, the `统计` legend and both statistics CSVs), `共计` became `累计`, and the `统计` and `成就` pages' `焦点` (rankings, 开着没用, milestones, records, the statistics CSVs) became `专注`, which the software CSV and the 成就海报 already used. The status `前台运行` reads `窗口运行`; `托盘运行` reads `后台运行` and shares its lamp, since a program with only a notification-area icon is running in the background too. The close dialog's `最小化到状态栏` reads `最小化到后台`, as in `设置`. Nothing about how time is recorded changed.
- GST now also records, per software and day, how much of its background time it spent with only a notification-area icon (`tray_seconds` in `daily_software_runtime_usage`). The interface still shows all of it as `后台`; the figure is kept for later versions. Days before the upgrade, and rows the upgrade day already had, leave it empty rather than 0, since it was not recorded apart then. The column is added in place, so the schema stays at 3 and v0.4.8 still opens the database.

## v0.4.8 - 2026-11-27

- Moving between pages, days and ranges no longer cuts from one screen to the next. Choosing a page in the sidebar, stepping the day on `概览` and `后台` (`‹ ›`, the calendar, `Ctrl+←` / `Ctrl+→`), changing the range on `统计` and the heatmap range on `成就` now dissolve the content into the new one in place, over 0.4 s, so the window never goes blank in between. The sidebar's raised key and every segmented control's selected thumb glide from the old choice to the new one. Dialogs open from a little smaller and, when closed, fade with their scrim and sink slightly instead of vanishing; the calendar and the export menus fold back towards their key. GST draws all of this with the browser engine Windows already has (view transitions and the Web Animations API), with no animation library.
- A quick read no longer dims the figures first: going to another day or range shows the new numbers as soon as they are read, and only a read that takes longer than 0.3 s dims the figures on screen (and, on `统计`, says `正在读取…`). Coming back to `软件`, `后台`, `统计` or `成就` shows what the page showed last at once and swaps in the fresh read, instead of a loading line first. Those last reads are kept in memory while GST runs, not stored.
- `设置` → `显示` has `动画速度`: `快`, `中` (the default) or `慢`. It times the page, day and range swaps, the gliding keys and the dialog, menu and notice animations (0.6×, 1× or 1.5×). It is greyed out while `减少动画` is on or Windows has animation effects off, either of which still turns all of them off. Settings files carry it, and older files import as before.
- On `成就`, a lit milestone plate under the pointer now rises instead of glowing in the accent colour. On the light theme it turns white with a soft grey halo and a shadow below; on the dark theme it lightens a step, its edge turns a quiet grey and a pale grey glow falls below it, the light counterpart of the light theme's shadow. The `终极成就` plate keeps its accent outline.
- The icon of `最常用` on the `概览` screen (and the clock on the `设置` screen) is shown in its own colours. It used to be printed half desaturated to look inked on the e-ink screen, which made a colourful icon such as Claude's look washed out.
- Numbers outside the e-ink screens (durations in the tables, statistics, records, milestones, dates and the version) are set in Oxanium at weight 500 instead of Inter, drawn 8% larger so they stand as tall as Inter's numbers did, with a hairline of space before a unit (`412.6 小时`, `18 分钟前`). The dates and the 活跃 / 记录 values under the `统计` trend chart use it too. Oxanium is bundled with the app (17 KB, SIL OFL 1.1, `src/assets/fonts/oxanium/`); units such as `小时` next to them are set in Noto Sans SC like the rest of the interface instead of the system font. The e-ink screens and the posters keep their fonts.

## v0.4.7 - 2026-11-26

- Security: the update plugin moves from tauri-plugin-updater 2.12.0 to 2.14.1, which replaces the `zip` 4.6.1 library flagged by three advisories (one critical) with `zip` 9.8.2. GST never handled zip archives in an update, and every download is checked against the update signature first, so this was not exploitable, but the flagged code is gone. The plugin needs a newer Tauri, so the app also moves from Tauri 2.11.2 to 2.12.7 (with its window, tray and WebView2 libraries) and the frontend packages to `@tauri-apps/api` 2.12.5 and `@tauri-apps/cli` 2.12.6.
- The top of each page (the title and the empty space beside the date and export keys) moves the window like the title bar, and dragging across the page no longer selects the labels and readouts. Text fields and error notices can still be selected.
- The small notices in the bottom right (`已复制群号`, `已保存` and the like) rise in and sink out instead of appearing and vanishing at once, and sit on a lighter surface tinted with the accent colour (red for a failure), so they stand out from the dark glass under them. `减少动画` turns the motion off.
- `检查更新…` now ends every check in a dialog closed with `确定` instead of a small notice: `已是最新版本` (with the current version), `无法连接到 GitHub`, or `更新没有完成` when an update fails.
- On `成就`, a lit milestone plate is a key: pointing at it brightens its edge, and clicking it opens every software that has reached that tier, most focus first, with its focus time and either the day it reached this tier or the higher tier it has reached since. `×`, `Esc` or a click outside closes it. Unlit plates stay inert.
- The `成就` heatmap shades a used day in proportion to its active time instead of in three steps (under 1 hour, under 3 hours, 3 hours or more): the shade deepens in a straight line up to 12 hours, which gets the full ink. Unused days stay an empty frame and days still to come a dashed one. The legend reads `没用`, a light-to-full strip up to `12小时`, and `未到`.
- `概览` → `今日分布` drops its large total. It added up only the active time spent in software GST lists, so it came out below `今日活跃` (time in GST itself, on the desktop or in hidden software is left out) and read as a second, contradicting total. The bar and the list stay, and each row keeps its percentage at every window width (narrow windows and `文字大小 大` used to hide it), with room for four rows at `大`.
- The screen at the top of `设置` now reads `已记录` (days since the first local record, today included), `本机数据` (the database and its write-ahead log on disk, read from the data folder when the page opens) and the project's line, `绝对隐私，数据只存本地` over `不联网、不登录、零遥测、零请求`. The version is shown once, in `关于与反馈` → `当前版本`.

## v0.4.6 - 2026-11-26

- The license changes from MIT to GPL-3.0-or-later for this and later versions. You may still use, study, change and share GST freely, but a changed version you distribute must also be GPL with its full source. v0.4.5 and earlier stay MIT. The names 全局软件计时器, Global Software Timer and GST and the clock icons are not licensed with the code: a changed version needs its own name and icon (`TRADEMARKS.md`).
- `设置` → `关于与反馈` → `当前版本` has `检查更新…`. GST still never goes online by itself: the key first asks whether it may (`检查更新需要联网。GST 只会向 GitHub 查询最新的版本号，不会发送任何使用记录。`), every time, and only `联网检查` sends the request. It says `已是最新版本`, or `无法连接到 GitHub` when the check fails. A newer stable release opens `发现新版本` with the current and new version and the installer size; `更新并重启` saves a full copy of the data to `backups\GST-更新前-<version>-<date>-<time>.db` (only the newest is kept), downloads the installer with a progress bar, checks its signature, installs it and restarts GST. `取消` stops the download and installs nothing; when anything fails it says `更新没有完成` and the current version keeps running. Releases now carry a signed `latest.json`. Versions up to v0.4.5 cannot update themselves: install v0.4.6 by hand once.
- `设置` has a new group, `关于与反馈`, above `隐私`. `当前版本` shows the version and opens the release notes (`更新日志`). `报告问题` and `提建议` open the GitHub problem and suggestion forms. `QQ 交流群` shows 937943526, copies it (`复制群号`) and opens the group invite (`加入`). The pages open in your default browser, and GST itself still does not connect: it hands one of four fixed addresses (three GitHub pages and the QQ invite) to Windows and can open nothing else.

## v0.4.5 - 2026-11-26

- The last explanatory small print is gone. The sidebar drops `本地软件时长记录` and `数据只保存在本机`; `设置` → `数据存储` still reads `仅本机`. The rows in `设置` show only their titles. Empty lists show only their one-line title, without the hint below it. The first-close dialog keeps a single line, `GST 在状态栏里运行时才会记录，退出后就不再记录。`, so you know that exiting stops the recording. The two warnings in the `从备份恢复` dialog and the privacy note at the bottom of `设置` stay.
- The database shrinks from about 200 MB to a few MB on a long-used install. Versions up to v0.1.x logged a heartbeat event for every running app on every scan. Nothing reads that log, and the sessions keep their own heartbeat. The first start of this version removes those rows and compacts the file, which takes about two seconds on a six-month database. It first saves a full copy as `backups\GST-清理前-<date>-<time>.db` in the data folder, and only the newest such copy is kept. If the copy cannot be made, nothing is removed. Upgrade backups, `备份全部数据` and `从备份恢复` all get faster with the smaller file. Restoring an older backup brings the rows back, and the next start removes them the same way.
- `概览` refreshes about four times faster: on a six-month database its 5-second summary took 44 ms and now takes 12 ms. Each software's name, identity and best executable path are now worked out once per software instead of once per recorded session. The last of these checks the disk, so it was the costliest. The numbers shown are unchanged.
- The interface is set in Inter and Noto Sans SC (思源黑体) instead of Segoe UI, Microsoft YaHei UI and Bahnschrift. They are the same bundled font files the posters already use, so the installer does not grow. Both are variable fonts, so titles, software names and table heads now get a true semibold instead of YaHei's only bold, and every weight is one step lighter: titles and names 600, secondary emphasis 500, body 400. Numbers use Inter's tabular digits everywhere. The pixel font on the e-ink screens is unchanged.
- The `今天` lamp under the `统计` trend chart no longer touches its date label.
- E-ink screens now sit an even 8 px inside their panels on every page (they were 8 to 14 px) with 8 px corners, so screen and panel corners share one centre, as Apple's guidelines ask for nested shapes.
- Text outside the e-ink screens uses one size ladder, Apple's macOS steps plus Windows' 14 px body: dialog titles and the trend totals are 17 px (were 18), the `今日分布` total and personal-record figures 26 px (were 30 and 28), milestone tiers 22 px (were 24).
- Chinese titles, table heads and labels are no longer letter-spaced; only Latin capitals such as `CSV` and the version, figures and the `终极成就` plaque keep their tracking.
- Scrolling lists inside panels fade out over their last 16 px where more rows continue past the edge, instead of cutting a row in half; a list that fits, or the end you have scrolled to, has no fade. The `后台` table, with its sticky head, fades only at the bottom. `统计`, `成就` and `设置`, which scroll as a whole page, fade at the top under the page title once you scroll down.
- Commands that ask for more before they run end with an ellipsis, as Apple's guidelines ask: `添加…` on `软件` and `导出成就…` on `成就` open a dialog, and every export that opens the Windows save dialog reads `导出软件清单…`, `导出后台记录…`, `日报海报…`, `当日明细…`, `区间汇总…`, `每日明细…`, `导出设置…` and `备份全部数据…`. Keys that only open a menu (`导出日报`, `导出报表`, `迁移与备份`) keep their name.
- `软件` has one dark primary key: the `添加…` of `隐藏软件列表` is now a light secondary key like the `编辑` beside it.
- Keyboard shortcuts: `Ctrl+1` to `Ctrl+6` open the sidebar's pages in order (the unavailable `时间轴` is skipped), `Ctrl+,` opens `设置`, and `Ctrl+←` / `Ctrl+→` step the day on `概览` and `后台`, stopping where the `‹ ›` keys stop. Text fields and open dialogs keep their keys. The README lists them.
- `设置` → `显示` has `文字大小`: `标准` (the default) or `大`. `大` zooms the whole interface, text, icons and e-ink screens alike, to 125%, as Windows display scaling would, so the pixel digits stay crisp. The smallest window then grows to 1280 × 800 (a smaller window is enlarged), which leaves the layout its usual room, and the sidebar folds into its icons. It applies at once, at startup before the page shows, and after `导入设置…`; settings files carry it, and older files import as before. Apple asks apps to let people enlarge text; GST does it this way because its layout and pixel screens are drawn to fixed sizes.
- The sidebar can fold into a strip of icons: the key to the right of the version under the nav folds and opens it, and pointing at an icon (or tabbing to it) shows the page name. The choice is remembered. When the window is narrower than 1200 px of interface (the smallest window, or 文字大小 大), the sidebar folds by itself; opening it then lasts until the window crosses that width again.
- The sidebar floats as a glass card, inset 10 px from the top and bottom of the window and 12 px from its left edge, with rounded corners and the panels' edge and shadow, so the background glow runs on beneath it. The content panels keep their glass.
- The round `?` help keys keep their 16 px look but react to clicks and hover within 28 px, Apple's default pointer target.

## v0.4.4 - 2026-11-26

- `设置` has two new groups. `外观` holds `主题`, `主题色` and `墨水屏配色`, and `数据` holds `数据文件夹` and `从备份恢复`. `运行` gains `启动时打开`, and `显示` gains `每周起始日` and `减少动画`. The other rows keep their text and behaviour.
- `主题色` offers eight choices: 跟随 Windows, 蓝, 青, 绿, 紫, 玫红, 琥珀 and 石墨.
  - The accent colours the toggles, selected items, the current nav icon, focus rings, text selection and search hits.
  - Every choice except 蓝 also tints the background glow. The tint is a little lighter than in the mockups, so text over the glow stays as readable as before.
  - 蓝 is the default and looks exactly like v0.4.3.
  - 跟随 Windows uses the Windows accent colour, made lighter or darker where needed to keep contrast. When the colour cannot be read it uses 蓝's colours, still with the tinted glow. GST reads it again each time the window is shown.
  - The orange "now" lamps, software colours, warnings and posters stay the same.
- `墨水屏配色` offers five paper and ink palettes for every e-ink screen: 极光 (the default, today's look), 石墨, 夜蓝, 暖纸 and 墨绿. Each has its own light and dark paper. Posters keep their own look.
- `每周起始日` (周一 or 周日) sets the first day of the week in five places: the date-picker calendars, the 统计 `本周` preset, the 成就 heatmap months, the weekly labels on the 每日趋势 recorder, and the 软件 page's `这周X` / `上周X` last-opened text. Weekday names, 工作日 and 周末, CSV exports, posters and the 统计 comparison range do not change.
- `启动时打开` (概览, 软件, 后台, 统计 or 成就) picks the page shown when GST starts: at login, when you open it yourself, or when it restarts after a restore. GST opens straight on that page, without showing 概览 first. Opening the window from the tray keeps the page you left.
- `减少动画` turns motion off even when Windows does not ask for it.
  - Switches, dialogs and notices still change, but instantly. The recording lamp stays lit without breathing.
  - When it is off, the Windows setting applies as before.
- `数据文件夹` → `打开` shows the folder that holds the database in File Explorer. If Explorer cannot open it, you see `无法打开数据文件夹`.
- `从备份恢复` → `选择备份…` restores a full data backup from inside the app. There is no need to replace the file by hand any more.
  - Pick a `.db`, `.sqlite3` or `.sqlite` file. GST checks a copy of it and never touches the current data at this step.
  - A dialog shows the file name, the recorded range, the number of software and the file size. `恢复并重启` then replaces the data and restarts GST.
  - Before the data is replaced, the current data is saved to `backups\` in the data folder as `GST-恢复前-<date>-<time>.db`. The three newest such copies are kept.
  - Backups from older versions are upgraded. A backup from a newer version, a damaged file, or the database GST is using is refused with a message, and nothing changes.
  - After the restart, a notice reads `已从备份恢复`. If the restored data cannot be opened, the original data is kept and the notice reads `恢复没有完成，已保留原来的数据`.
  - If a data file stays locked during the swap (for example by antivirus), GST shows a message and opens nothing until the next start finishes the job. No data is lost.
  - The backup's own settings apply after the restart, startup at login included.
  - A read-only backup file can now be restored as well.
- `导出设置` and `导入设置…` include the five new settings. Older settings files import as before.
- Keyboard and contrast themes:
  - `启动时打开`, `每周起始日`, `主题`, `主题色` and `墨水屏配色` each take one Tab stop. The arrow keys, Home and End move between choices and select them.
  - In Windows contrast themes, the chosen colour or palette has a highlight-colour ring.
  - `选择备份…` is dimmed while the backup is being checked.
- Icons are read only from programs on a lettered local drive. Software that runs from a network share shows its first letter instead of its icon.
- Tracking, metrics and the database schema (still 3) are unchanged. No plugin is added and nothing is fetched from the network. For 跟随 Windows and its swatch, GST reads the Windows accent colour from the registry read-only. The colour is not stored in the database.

## v0.4.3 - 2026-11-25

- Save a day as a share poster: `导出日报` on `概览` is now a menu with `日报海报` (PNG) and `当日明细` (the v0.4.2 day CSV, unchanged). The poster is a 1080×1440 PNG of the viewed day: the date, that day's active time as one large figure under `今日活跃` or `当日活跃`, a bar of active over recorded time with `记录 X 小时` under it, and the day's top three software by active time (by runtime on a day without active time). Hidden software is left out, as on the page.
- Save one software's focus milestone as a poster: `成就` has a new `导出成就` key that opens the `成就海报` dialog, a live preview of the poster next to a list of every software that reached a milestone, highest tier first. The software that reached its tier most recently is selected; ↑, ↓, Home, End and typing a name move the selection, and Enter, a double-click or `保存图片` saves. The poster shows the software's icon and name, its highest tier and the date it was reached, `使用 N 天` and `累计专注 X 小时`. The list follows the page's `包含隐藏软件` switch; while no software has a milestone the key is dimmed and its tooltip reads `暂无里程碑`.
- Posters follow the app's current light or dark theme on an opaque painted glow, and show software names, icons, hours, days and dates only, never program paths or process names. They are set in Inter and Noto Sans SC (思源黑体), bundled with the app as subsets and used only for posters; the app's own fonts are unchanged. Icons come from the local icon cache; a software without one gets its first letter on a tile. The PNG carries no DPI tag, so Word and PowerPoint place it at its pixel size.
- `导出报表` on `统计` is now a menu. `区间汇总` lists every software with focus, window or background time in the range instead of only those on the three lists, adds `后台(小时)` and `使用天数` (days with at least 5 minutes of focus; window-only or background-only days do not count), and puts ranked software first in `排名` order. The new `每日明细` CSV has one row per day and software with that day's focus, window and background hours. Both follow the range and the `包含隐藏软件` switch.
- Posters are saved through the same Windows save dialog and `已保存` / `保存失败` notice as the CSV files. The notice now shows above an open dialog, so a failed save stays readable while the poster dialog stays open, and the first-close dialog can open over the poster dialog. In Windows contrast themes a dialog's primary key is drawn in the highlight colour.
- Tracking, metrics and the database schema (still 3) are unchanged, and nothing is fetched from the network. Posters are drawn by modern-screenshot 4.7.0 (MIT), loaded only when a poster is exported; Inter and Noto Sans SC are licensed under the SIL Open Font License 1.1, with their licence texts in `src/assets/fonts/poster/`.

## v0.4.2 - 2026-11-25

- Look at a past day on `概览` and `后台`. The page header has a date key group (`‹ 前一天`, the date, `› 后一天`) whose date key opens a calendar; a `今天` key appears while a past day is shown. A past day is a read-only view of what was stored: the readout and table read `当日记录`, `当日活跃` and `当日`, the `正在运行` panel is hidden and `当日分布` fills the right rail, and `后台` shows that day's peak process count and memory instead of current CPU and status. The viewed day is not saved, so the app opens on today again after a restart; today's view stays live and follows midnight.
- The calendar is a plain date picker printed on an e-ink screen: Monday first, a month view behind the `2026年11月` caption, and only today, the selected day, other-month days and days outside the recorded range (after today or before the first record) marked. The `统计` custom range now opens the same calendar in range mode instead of two date boxes.
- Export from the page header: `导出日报` on `概览` and `导出后台记录` on `后台` save the viewed day, `导出软件清单` on `软件` saves every software once under 特别关注, 隐藏 or 已发现, and `导出报表` on `统计` saves one row per software for the chosen range, following the `包含隐藏软件` switch. The files are CSV (UTF-8 with BOM, durations in hours with two decimals) and hold no program paths; a cell that a spreadsheet could run as a formula gets a leading `'`.
- `设置` has a `迁移与备份` menu: `导出设置` saves the theme, duration format and close behaviour you chose plus the 特别关注 and 隐藏 lists as JSON; `导入设置…` shows what a settings file would change and adds to the lists without removing anything; `备份全部数据` saves a full copy of the database. There is no restore button yet; the README describes how to restore a backup by hand.
- Every file goes through the Windows save dialog, which opens in Downloads, and is written only to the path picked there, through a temporary file so a failed save never leaves a half-written file. A saved file shows an `已保存` notice with `在文件夹中显示`; cancelling does nothing and a failure shows `保存失败`.
- The header and the `今日分布` and `正在运行` panels no longer have `更多` buttons, and headers carry no unavailable placeholder keys. Header keys are raised keys like the selected sidebar item.
- The `后台` e-ink strip is taller, with more room between labels and digits.
- Tracking, metrics and the database schema (still 3) are unchanged. The calendar uses react-day-picker 10.0.2 (MIT); the native dialogs use tauri-plugin-dialog 2.7.3.

## v0.4.1 - 2026-11-24

- The selected sidebar item is now a raised key instead of a side bar, and the sticky heads of the 特别关注 and 后台 tables are a raised key strip that no longer sinks into near-black in the dark theme.
- The 后台 summary is now an e-ink strip of six pixel readings: 正在后台运行, 进程, 当前合计 CPU, 当前合计内存, 今日 CPU 时间 and 今日出现, all from data the page already had.
- The achievements heatmap gives every month the same width, and its streak and range readings and legend move to a strip along the bottom of the screen.
- Removed the explanatory small print across the app: under the overview readings and the 今日分布 total, on the 后台, 统计 and 成就 pages, and under each row of the hidden software list. Where an explanation is still needed, a ? bubble beside the title now holds it (隐藏软件列表, 后台进程, 开着没用, 作息); the counting rules for the 统计 and 成就 figures are in the README metrics table.
- The 统计 page now shows 作息 right after 每日趋势, and 会话 last.
- The 今日分布 bar segments are drawn flat without the dark-theme glow, so bright and dark segments are the same height. This reverses the v0.4.0 design decision to give each segment a glow of its own colour in the dark theme.
- The 每日趋势 recorder loses the roller strips at both ends; the 今日活跃 legend key now matches the dial's inner ring.
- In the light theme, software icons get a thin outline that follows each icon instead of a grey well, so white icons stay visible.
- Fixes: the heatmap's row rule runs the full width when the last row of months is short; pixel readings on the 后台 strip and the heatmap stay sharp at 125% display scaling and their labels are no longer clipped; contrast themes drop the raised key's sheen, rule the 后台 head off from its rows and drop the light icon outline. Data, schema and metrics are unchanged.

## v0.4.0 - 2026-11-24

- Redesigned the whole app as a Mica-like glass shell with matte e-ink screens for the readouts, in both light and dark themes. Nothing about the data, metrics or layout changes.
- The overview dial gains 96 quarter-hour ticks; the two large overview readouts keep a faint ghost of the previous value; the ghost clears when the day changes or a reading drops.
- Panels turn opaque when Windows transparency effects are off (applied the next time the window is shown), when reduced transparency is requested, or when blur is unsupported; high-contrast themes keep text and focus rings visible. GST reads the Windows transparency effects setting only to choose how panels look; it is not stored.
- Signal orange now marks only what is happening now; selection and focus use a blue accent, and errors and warnings use their own red.

## v0.3.1 - 2026-11-22

- Recorded a local timeline of focus and activity segments, and of when each software had a window, in the new `timeline_segments` and `timeline_window_spans` tables (schema version 3); nothing in the UI changes yet.
- Databases upgraded to schema 3 cannot be opened by v0.3.0 or earlier.

## v0.3.0 - 2026-11-22

- Opened the `统计` page. Pick 近 7 天 (default), 本周, 本月, 近 30 天, 今年 or a custom range of up to 366 days; every total is compared with the previous range of the same length.
- Drew daily recorded and active time as a paper-strip recorder chart, with the active ratio as a trace and the daily average active time as a dashed rule.
- Ranked software by focus time in the range and marked 新上榜, rises and falls. `开着没用` lists software whose window was open for at least 5 hours but focused for under 5% of that time; tray and background time do not count.
- Added per-software sessions (opens, average and longest) and a rhythm panel: weekday and weekend average active time, average tracker uptime, and the median first and last record time.
- Days recorded before per-software detail began are marked 无软件明细; they are left out of software figures instead of counted as zero.
- Opened the `成就` page. An LCD month-by-month activity heatmap covers the last 90 days, half a year or a year, next to the current and longest streak.
- Days with under 5 active minutes count as 没用, so switching the computer on for a moment is not recorded as use. The page only records: no targets, countdowns, streak reminders or notifications.
- Added personal records (longest active day, longest focus day for a single app), focus-time milestone plates at 10, 50, 100, 500 and 1000 hours plus a 6666-hour ultimate milestone, and software comings and goings over the last 30 days. Software with under a minute of total window time, such as installers, is left out of comings and goings.
- Both pages leave hidden software out by default and offer a 包含隐藏软件 switch; machine-wide totals are unaffected. Both read existing local data only, without schema or tracking changes.
- The unfinished single-day date button in the page header now appears only on `概览` and `后台`; `软件`, `统计`, `成就` and `设置` no longer show it.

## v0.2.4 - 2026-11-21

- Hide more noise from 已发现软件 and the tracked runtime: always-on services (SQL Server, Wacom, Bonjour, Office Click-to-Run, FlexNet, ASUS GameSDK, Microsoft Gaming Services), helpers next to tracked apps (BitDock, Eternal, MATLAB, SolidWorks, Sogou, WPS), command-line tools started by other programs (git, rustup, Codex runtimes), and installers run from Temp, Downloads or an updater folder. The 后台 page still lists them and stored history is unchanged.
- Read executable icons at their largest embedded size (up to 256px) and scale them to a shared 96px, so they stay sharp at 125% and 150% display scaling. Restore the straight alpha that Windows drawing premultiplies, which had darkened antialiased icon edges, and keep the black outlines of legacy icons that have no alpha channel.
- Serve icons through a local `gsticon` protocol instead of embedding them in every summary refresh, and keep them on disk between restarts. Icons appear as soon as they are read rather than on the next refresh; software without an icon keeps its initial.
- Sort the 后台 table by clicking a column header. The first click sorts high to low and the next one reverses it; rows without a value stay at the bottom. The default order is still today's CPU time.
- Keep the 今日活跃 help bubble in the 特别关注 table fully visible: it opens above the button when there is no room below and stays inside the window while the table scrolls.
- Update `serde_with`, which Tauri depends on, from 3.20.0 to 3.21.0 to resolve advisory GHSA-7gcf-g7xr-8hxj. Neither Tauri nor this app uses the affected `KeyValueMap` serializer, so behavior is unchanged.

## v0.2.3 - 2026-11-21

- Hide the NVIDIA Overlay, AsHotplugCtrl, Razer Synapse Service Process and BitCenter helpers by default, so their runtime recorded by v0.1.4 no longer heads the overview. Their main apps stay tracked, the 后台 page still lists the helpers, and stored history is unchanged.
- Choose 最常用 from today's active time, falling back to today's runtime, instead of all-time runtime, so an always-running tray app no longer wins. The note under it shows the figure used.
- Show seconds or minutes for small CPU times on the 后台 page instead of `0.0小时` or `0分钟`.
- Preload the LCD pixel font so the readout does not briefly render in the fallback font.
- Set an explicit icon on the Start menu shortcut and taskbar pin during installation and notify Windows, so the taskbar shows the current clock icon after an in-place upgrade.

## v0.2.2 - 2026-11-21

- Split the initial frontend bundle and read the latest completed sample independently of ongoing scans. Software rows outside the viewport defer layout and painting.
- Use the detailed desktop clock for Windows taskbar and launcher icons in ten resolutions. The notification area retains its small-size artwork.

- Distinguish loading, read errors and empty results on the overview and background pages. The sidebar now reports the latest tracking scan and the running list identifies tray apps.
- Keep package names and icons stable across scan order, retry failed icon reads, recover from a failed scan and recognize the main window across installation paths.
- Align background metrics with the selected duration format, label peak memory for exited apps and improve keyboard access to scrollable lists.
- Run native QA against a private SQLite snapshot, including committed WAL data.

## v0.2.1 - 2026-11-21

- Count Microsoft Edge runtime when a taskbar window opens on a process launched by startup boost. A preloaded browser without a confirmed window, Chromium child processes, and embedded WebViews remain background helpers.

## v0.2.0 — UI 分支版本，随 v0.2.1 首次公开发布

- Redesigned the desktop UI as a desk instrument: aluminium/graphite panels, keycap navigation, indicator lamps and an aligned software ledger.
- Added a dot-matrix LCD readout for today's recorded time, active time and most-used software, set in the bundled Ark Pixel 12px font (SIL OFL 1.1), with a segmented 24-hour dial.
- Added light and dark themes; Settings offers 跟随系统 / 浅色 / 深色 (default follows Windows), saved locally as `ui.theme`, and the native title bar follows the theme.
- Redrew the app mark as a skeuomorphic clock and regenerated the app, installer and tray icons from it.
- Moved the unavailable 日期 and 导出 controls from the bottom bar into the page header.
- Fixed the add-software dialog focus trap to follow document order.
- Added a browser-only UI preview with synthetic data (`npm run preview:ui`).
- Load native icons in the background on the dashboard, software and background pages. Keep the v0.1.5 tracking and database schema.
- Fixed rapid theme changes, header tooltip clipping, narrow-window duration wrapping and light icon contrast; revised navigation spacing, settings layout and the small tray mark.

## v0.1.5 - 2026-11-20

- Recorded tray apps: an app showing a notification-area icon now counts as running (`托盘运行`) like a windowed app. Detection uses the Windows 11 tray registry and the user's session; Windows 10 keeps the previous behavior.
- Added the `后台` page: third-party processes with neither a window nor a tray icon, grouped by software, with live CPU/memory and today's background time and CPU time. Child processes of apps the user can see stay with that app. Data is stored in the new `daily_background_usage` table (schema version 2).

- Counted only taskbar-style app windows as `前台运行`; overlays, docks, tool and hidden host windows (for example NVIDIA Overlay, Razer, BitDock) are no longer credited as foreground runtime. UWP frame windows and the UWP foreground window are attributed to the hosted app.
- Fixed Chromium/Electron helper detection, which never ran because process command lines were not loaded; any `--type=` child (ChatGPT, Discord and similar) is now a background helper. Command lines are only checked in memory.
- Kept one software identity across updates: packaged apps group by package family, and version or hash install directories are ignored. Existing per-version identities, aggregates and focused/hidden marks are folded together at startup.
- Kept original executable casing in display names (`ChatGPT`, not `chatgpt`).
- Stopped dropping the sub-second part of every tracker tick, which undercounted daily totals by 1-6%.
- Moved commands off the UI thread, removed per-session filesystem checks from summaries, added a SQLite busy timeout, and recovered poisoned locks.
- Read only the PE header for icon checks and made alpha-less legacy icons visible.
- Replaced startup panics with an error dialog, and made a second launch show the running window.
- Stopped re-enabling startup at login when saved settings cannot be read.

## v0.1.4 - 2026-11-17

- Prevented long scan gaps and clock rollback from inflating session and daily time; credited counters now split at local midnight.
- Removed new heartbeat event rows, deduplicated per-executable heartbeats, and made scans/ticks atomic with in-memory rollback.
- Added normal-exit session closure and versioned transactional schema migration with forward-version rejection.
- Moved summary reads to an independent read-only connection and removed query-time identity writes while preserving historical totals.
- Paused hidden-page polling, refreshed visible software totals, and prevented stale software responses from undoing list mutations.
- Stopped release staging on failed checks/builds and added release-script regression checks to local and CI gates.
- Set metadata/sidebar to 0.1.4; release installers are built and hashed by the verified Windows workflow.

- Reconciled documentation and project memory with the code, documented metric semantics and remaining reliability work, and aligned development commands and branch naming.
- Added a Settings switch for global Chinese duration display: default decimal hours or concrete hours/minutes.
- Improved default noise filtering for ASUS Armoury Crate helper processes and NVIDIA container background processes while keeping the main Armoury Crate app visible.
- Added a strict local development workflow with reusable check and release-build scripts.
- Upgraded the Vite/Vitest/jsdom frontend toolchain, clearing the npm audit findings checked on 2026-06-18. On 2026-11-17, local audit could not reach the registry and Windows CI's dependency installation reported 7 vulnerabilities (2 moderate, 5 high); compatible lockfile updates resolved these findings and the release audit reports zero vulnerabilities.
- Documented the non-Windows `glib` Dependabot alert and upstream Tauri dependency constraint observed on 2026-06-18; current advisory status needs an online recheck.

## v0.1.3 - 2026-06-05

- Bumped app metadata and the sidebar version display to `V0.1.3`.
- Added the `软件` page with focused software, hidden software, discovered software, and local search.
- Added software-page foreground/background runtime split for focused software rows.
- Added software-page focused active time based on the foreground Windows-focused software identity, without changing overview active-time semantics.
- Added hidden software filtering for default dashboard summaries while preserving local raw history.
- Fixed last-opened time formatting so tests and UI helpers are deterministic across machine time zones.

## v0.1.2 - 2026-06-04

- Added a Settings page while keeping the existing left navigation layout.
- Added startup-at-login control, enabled by default through the current-user autostart mechanism.
- Added a Settings control for close-window behavior: minimize to tray or exit directly.
- Kept the first-close choice dialog, now saving the user's choice automatically and noting that it can be changed later in Settings.
- Preserved the privacy model: no telemetry, no network upload, no administrator permission for startup at login, and no window-title/document-title/webpage-title collection.

## v0.1.1 - 2026-05-31

- Improved default filtering for installer, package-manager, sandbox, toolchain, and background helper processes.
- Stabilized dashboard runtime status after one day of local validation on Windows.
- Refined app grouping and icon lookup for WPS Office, Codex, and packaged Windows apps.
- Kept the privacy model unchanged: local-only storage, no telemetry, no window-title/document-title/webpage-title collection.

## v0.1.0 - 2026-05-30

- Initial Windows-first release of Global Software Timer.
- Added tray-based background tracking, local SQLite storage, runtime sessions, active computer time, and the Steam-like dashboard.
- Added privacy documentation, contribution materials, CI, and Windows release bundles.
