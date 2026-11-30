//! Release gate (roadmap 质量关卡): every database sample in
//! `tests/fixtures/upgrade/`, each built by a released version's own code
//! (see the README there and `scripts/upgrade-matrix/`), must go through the
//! current start-up path, record a tracker tick and serve every page read,
//! with its old rows unchanged in meaning. This is the check that would have
//! stopped v0.4.9 from shipping a `tray_seconds` column that databases from
//! v0.4.8 and earlier never got, so nothing was recorded (fixed in v0.4.10).

use chrono::{DateTime, Days, FixedOffset, Local, NaiveDate, TimeZone, Utc};
use global_software_timer_lib::activity::ActivitySource;
use global_software_timer_lib::app_state::AppState;
use global_software_timer_lib::commands::page_reads;
use global_software_timer_lib::foreground::ForegroundWindowSource;
use global_software_timer_lib::maintenance;
use global_software_timer_lib::process_source::{ProcessSnapshot, ProcessSource};
use global_software_timer_lib::restore;
use global_software_timer_lib::storage::{Store, SCHEMA_VERSION};
use global_software_timer_lib::tracker::{run_tracker_tick_with_foreground, Tracker};
use rusqlite::{Connection, OpenFlags};
use std::collections::{BTreeMap, BTreeSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::time::Duration;

const CODE: &str = "code.exe";
const CODE_PID: u32 = 101;
const EDGE_PID: u32 = 102;
const TICK: Duration = Duration::from_secs(5);
const ACTIVE_THRESHOLD: Duration = Duration::from_secs(300);
/// Zones (seconds east of UTC) the per-day 概览 checks also run in, whatever
/// zone the machine running the test is in: the samples were made in UTC+8.
const CHECK_OFFSETS: [i32; 6] = [
    -12 * 3600,
    -8 * 3600,
    0,
    5 * 3600 + 1800,
    8 * 3600,
    14 * 3600,
];

/// Columns added in place, without a schema bump, that every database must
/// have after start-up (v0.4.10).
const IN_PLACE_COLUMNS: [(&str, &str); 3] = [
    ("daily_software_runtime_usage", "first_recorded_at"),
    ("daily_software_runtime_usage", "last_recorded_at"),
    ("daily_software_runtime_usage", "tray_seconds"),
];

struct FakeSource;

impl ProcessSource for FakeSource {
    fn snapshot(&mut self) -> Vec<ProcessSnapshot> {
        let process = |pid, parent, name: &str, path: &str| ProcessSnapshot {
            pid,
            parent_pid: parent,
            process_name: name.to_string(),
            executable_path: path.to_string(),
            memory_bytes: 64 * 1024 * 1024,
            cpu_percent: 2.0,
            ..Default::default()
        };
        vec![
            ProcessSnapshot {
                has_visible_window: true,
                ..process(
                    CODE_PID,
                    None,
                    "Code.exe",
                    r"C:\Users\sample\AppData\Local\Programs\Microsoft VS Code\Code.exe",
                )
            },
            ProcessSnapshot {
                has_visible_window: true,
                ..process(
                    EDGE_PID,
                    None,
                    "msedge.exe",
                    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                )
            },
            ProcessSnapshot {
                is_background_helper: true,
                ..process(
                    103,
                    Some(EDGE_PID),
                    "msedge.exe",
                    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                )
            },
            ProcessSnapshot {
                has_tray_icon: true,
                ..process(
                    104,
                    None,
                    "TrayNote.exe",
                    r"C:\Program Files\TrayNote\TrayNote.exe",
                )
            },
            process(
                105,
                None,
                "SyncAgent.exe",
                r"C:\Program Files\SyncAgent\SyncAgent.exe",
            ),
        ]
    }
}

struct Active;

impl ActivitySource for Active {
    fn idle_duration(&self) -> Duration {
        Duration::from_secs(1)
    }
}

struct CodeInFront;

impl ForegroundWindowSource for CodeInFront {
    fn foreground_pid(&self) -> Option<u32> {
        Some(CODE_PID)
    }
}

#[derive(Debug, Clone, PartialEq)]
struct Session {
    app_id: i64,
    started_at: String,
    ended_at: Option<String>,
    duration_seconds: i64,
    close_reason: Option<String>,
}

/// `(usage_date, start, end, seconds, has focus, is_active, start_reason)`;
/// identity keys may be merged by start-up maintenance, so only their presence
/// is compared.
type SegmentRow = (String, String, String, i64, bool, i64, String);
/// `(usage_date, start, end, seconds, start_reason)`.
type SpanRow = (String, String, String, i64, String);

/// What a sample holds, in terms that start-up must not change.
#[derive(Debug, Default, Clone, PartialEq)]
struct Rows {
    sessions: BTreeMap<i64, Session>,
    daily_app: BTreeMap<(String, i64), (i64, i64)>,
    daily_system: BTreeMap<String, (i64, i64, i64)>,
    /// Per date: summed foreground and background seconds.
    runtime: BTreeMap<String, (i64, i64)>,
    /// Per date: summed tray seconds, `None` when not recorded apart.
    tray: BTreeMap<String, Option<i64>>,
    focus: BTreeMap<String, i64>,
    background: BTreeMap<(String, String), (i64, i64, i64)>,
    segments: BTreeMap<i64, SegmentRow>,
    spans: BTreeMap<i64, SpanRow>,
    settings: BTreeMap<String, String>,
    focused: BTreeSet<String>,
    hidden: BTreeSet<String>,
    events: BTreeMap<String, i64>,
}

fn has_table(conn: &Connection, table: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        [table],
        |row| row.get(0),
    )
    .expect("sqlite_master")
}

fn columns(conn: &Connection, table: &str) -> BTreeSet<String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .expect("table_info");
    let names = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .expect("columns")
        .collect::<Result<_, _>>()
        .expect("column names");
    names
}

/// `sql`'s rows, or none when `table` does not exist in this sample.
fn query<T, F>(conn: &Connection, table: &str, sql: &str, map: F) -> Vec<T>
where
    F: FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
{
    if !has_table(conn, table) {
        return Vec::new();
    }
    query_all(conn, sql, map)
}

fn query_all<T, F>(conn: &Connection, sql: &str, map: F) -> Vec<T>
where
    F: FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
{
    let mut stmt = conn
        .prepare(sql)
        .unwrap_or_else(|error| panic!("{sql}: {error}"));
    let rows = stmt
        .query_map([], map)
        .expect("query")
        .collect::<Result<Vec<_>, _>>()
        .expect("rows");
    rows
}

fn read_only(path: &Path) -> Connection {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).expect("open read-only")
}

fn read_rows(path: &Path) -> Rows {
    let conn = read_only(path);
    let mut rows = Rows::default();
    for (id, session) in query(
        &conn,
        "usage_sessions",
        "SELECT id, app_id, started_at, ended_at, duration_seconds, close_reason FROM usage_sessions",
        |row| {
            Ok((
                row.get(0)?,
                Session {
                    app_id: row.get(1)?,
                    started_at: row.get(2)?,
                    ended_at: row.get(3)?,
                    duration_seconds: row.get(4)?,
                    close_reason: row.get(5)?,
                },
            ))
        },
    ) {
        rows.sessions.insert(id, session);
    }
    rows.daily_app = query(
        &conn,
        "daily_app_usage",
        "SELECT usage_date, app_id, runtime_seconds, active_seconds FROM daily_app_usage",
        |row| Ok(((row.get(0)?, row.get(1)?), (row.get(2)?, row.get(3)?))),
    )
    .into_iter()
    .collect();
    rows.daily_system = query(
        &conn,
        "daily_system_usage",
        "SELECT usage_date, recorded_seconds, active_seconds, tracker_uptime_seconds FROM daily_system_usage",
        |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?))),
    )
    .into_iter()
    .collect();
    rows.runtime = query(
        &conn,
        "daily_software_runtime_usage",
        "SELECT usage_date, SUM(foreground_seconds), SUM(background_seconds)
         FROM daily_software_runtime_usage GROUP BY usage_date",
        |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))),
    )
    .into_iter()
    .collect();
    let tray_sql = if has_table(&conn, "daily_software_runtime_usage")
        && columns(&conn, "daily_software_runtime_usage").contains("tray_seconds")
    {
        "SELECT usage_date, SUM(tray_seconds) FROM daily_software_runtime_usage GROUP BY usage_date"
    } else {
        "SELECT usage_date, NULL FROM daily_software_runtime_usage GROUP BY usage_date"
    };
    rows.tray = query(&conn, "daily_software_runtime_usage", tray_sql, |row| {
        Ok((row.get(0)?, row.get(1)?))
    })
    .into_iter()
    .collect();
    rows.focus = query(
        &conn,
        "daily_software_focus_usage",
        "SELECT usage_date, SUM(focused_seconds) FROM daily_software_focus_usage GROUP BY usage_date",
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .into_iter()
    .collect();
    rows.background = query(
        &conn,
        "daily_background_usage",
        "SELECT usage_date, family_key, running_seconds, peak_memory_bytes, peak_process_count
         FROM daily_background_usage",
        |row| {
            Ok((
                (row.get(0)?, row.get(1)?),
                (row.get(2)?, row.get(3)?, row.get(4)?),
            ))
        },
    )
    .into_iter()
    .collect();
    rows.segments = query(
        &conn,
        "timeline_segments",
        "SELECT id, usage_date, start_utc, end_utc, credited_seconds,
                focus_identity_key IS NOT NULL, is_active, start_reason
         FROM timeline_segments",
        |row| {
            Ok((
                row.get(0)?,
                (
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                ),
            ))
        },
    )
    .into_iter()
    .collect();
    rows.spans = query(
        &conn,
        "timeline_window_spans",
        "SELECT id, usage_date, start_utc, end_utc, credited_seconds, start_reason
         FROM timeline_window_spans",
        |row| {
            Ok((
                row.get(0)?,
                (
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ),
            ))
        },
    )
    .into_iter()
    .collect();
    rows.settings = query(
        &conn,
        "app_settings",
        "SELECT setting_key, setting_value FROM app_settings",
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .into_iter()
    .collect();
    for (list, target) in [
        ("focused_software_identities", &mut rows.focused),
        ("hidden_software_identities", &mut rows.hidden),
    ] {
        *target = query(
            &conn,
            list,
            &format!(
                "SELECT lower(s.process_name) FROM {list} l
                 JOIN software_identities s ON s.identity_key = l.identity_key"
            ),
            |row| row.get(0),
        )
        .into_iter()
        .collect();
    }
    rows.events = query(
        &conn,
        "run_events",
        "SELECT event_kind, COUNT(*) FROM run_events GROUP BY event_kind",
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .into_iter()
    .collect();
    rows
}

/// Table -> columns, and the index names, of the database at `path`.
fn schema(path: &Path) -> (BTreeMap<String, BTreeSet<String>>, BTreeSet<String>) {
    let conn = read_only(path);
    let tables = query_all(
        &conn,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        |row| row.get::<_, String>(0),
    );
    let indexes = query_all(
        &conn,
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%'",
        |row| row.get::<_, String>(0),
    );
    let tables = tables
        .into_iter()
        .map(|table| {
            let columns = columns(&conn, &table);
            (table, columns)
        })
        .collect();
    (tables, indexes.into_iter().collect())
}

fn user_version(path: &Path) -> i64 {
    read_only(path)
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .expect("user_version")
}

/// The schema a database built from nothing by the current code has.
fn reference_schema(dir: &Path) -> (BTreeMap<String, BTreeSet<String>>, BTreeSet<String>) {
    let path = dir.join("reference.sqlite3");
    let store = Store::open(&path).expect("open reference");
    store.migrate().expect("migrate reference");
    drop(store);
    schema(&path)
}

/// The app's start-up, as `lib.rs` runs it: the restore swap, the legacy
/// heartbeat cleanup, then `AppState::new` (open, migrate, recover).
fn start_app(data_dir: &Path) {
    let backups = data_dir.join(restore::BACKUPS_DIR_NAME);
    let now = Local::now().naive_local();
    let (state, _status) = restore::run_startup_swap(data_dir, now, |path| {
        maintenance::prune_legacy_heartbeats(path, &backups, now)
            .unwrap_or_else(|error| panic!("legacy heartbeat cleanup failed: {error}"));
        AppState::new(path.to_path_buf())
    });
    match state {
        Ok(state) => drop(state),
        Err(restore::StartupError::Open(error)) => panic!("start-up failed: {error}"),
        Err(_) => panic!("start-up failed: restore stuck"),
    }
}

fn code_app_id(path: &Path) -> Option<i64> {
    read_only(path)
        .query_row(
            "SELECT id FROM apps WHERE lower(process_name) = ?1 ORDER BY id LIMIT 1",
            [CODE],
            |row| row.get(0),
        )
        .ok()
}

fn count(path: &Path, sql: &str, date: &str) -> i64 {
    read_only(path)
        .query_row(sql, [date], |row| row.get(0))
        .unwrap_or_else(|error| panic!("{sql}: {error}"))
}

fn check_schema(path: &Path, reference: &(BTreeMap<String, BTreeSet<String>>, BTreeSet<String>)) {
    assert_eq!(user_version(path), SCHEMA_VERSION, "schema version");
    let (tables, indexes) = schema(path);
    for (table, expected) in &reference.0 {
        let actual = tables
            .get(table)
            .unwrap_or_else(|| panic!("table {table} is missing"));
        let missing = expected.difference(actual).collect::<Vec<_>>();
        assert!(missing.is_empty(), "{table} is missing columns {missing:?}");
    }
    for (table, column) in IN_PLACE_COLUMNS {
        assert!(
            tables
                .get(table)
                .is_some_and(|names| names.contains(column)),
            "in-place column {table}.{column} is missing"
        );
    }
    let missing = reference.1.difference(&indexes).collect::<Vec<_>>();
    assert!(missing.is_empty(), "missing indexes {missing:?}");
}

/// Start-up may close sessions left open and drop legacy heartbeat events;
/// everything else the sample recorded must read the same.
fn check_old_rows_survive(before: &Rows, after: &Rows) {
    for (id, old) in &before.sessions {
        let new = after
            .sessions
            .get(id)
            .unwrap_or_else(|| panic!("session {id} is gone"));
        if old.ended_at.is_some() {
            assert_eq!(new, old, "closed session {id} changed");
        } else {
            assert_eq!(
                (new.app_id, &new.started_at),
                (old.app_id, &old.started_at),
                "open session {id} changed"
            );
            assert!(
                new.ended_at.is_some(),
                "open session {id} was not recovered"
            );
        }
    }
    assert_eq!(after.daily_app, before.daily_app, "daily_app_usage");
    assert_eq!(
        after.daily_system, before.daily_system,
        "daily_system_usage"
    );
    assert_eq!(
        after.runtime, before.runtime,
        "daily_software_runtime_usage"
    );
    assert_eq!(after.tray, before.tray, "tray_seconds of old rows");
    assert_eq!(after.focus, before.focus, "daily_software_focus_usage");
    assert_eq!(
        after.background, before.background,
        "daily_background_usage"
    );
    assert_eq!(after.segments, before.segments, "timeline_segments");
    assert_eq!(after.spans, before.spans, "timeline_window_spans");
    assert_eq!(after.settings, before.settings, "app_settings");
    assert_eq!(after.focused, before.focused, "特别关注 list");
    assert_eq!(after.hidden, before.hidden, "隐藏 list");
    for (kind, old) in &before.events {
        let new = after.events.get(kind).copied().unwrap_or(0);
        if kind == "app_heartbeat" {
            assert_eq!(new, 0, "legacy heartbeats were not cleaned up");
        } else {
            assert!(new >= *old, "{kind} events dropped from {old} to {new}");
        }
    }
}

/// `after` limited to the sample's own rows, for comparing once new days exist.
fn sample_part(after: &Rows, before: &Rows) -> Rows {
    fn keep<K: Ord + Clone, V: Clone, W>(
        map: &BTreeMap<K, V>,
        keys: &BTreeMap<K, W>,
    ) -> BTreeMap<K, V> {
        map.iter()
            .filter(|(key, _)| keys.contains_key(key))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect()
    }
    Rows {
        sessions: after.sessions.clone(),
        daily_app: keep(&after.daily_app, &before.daily_app),
        daily_system: keep(&after.daily_system, &before.daily_system),
        runtime: keep(&after.runtime, &before.runtime),
        tray: keep(&after.tray, &before.tray),
        focus: keep(&after.focus, &before.focus),
        background: keep(&after.background, &before.background),
        segments: keep(&after.segments, &before.segments),
        spans: keep(&after.spans, &before.spans),
        settings: after.settings.clone(),
        focused: after.focused.clone(),
        hidden: after.hidden.clone(),
        events: after.events.clone(),
    }
}

/// One tracker tick pair through the current code on the started database.
fn record(path: &Path, at: DateTime<Local>) {
    let store = Store::open(path).expect("open for tracking");
    let mut tracker = Tracker::new(store, FakeSource);
    for offset in [0, 5] {
        run_tracker_tick_with_foreground(
            &mut tracker,
            &Active,
            &CodeInFront,
            at + chrono::Duration::seconds(offset),
            TICK,
            ACTIVE_THRESHOLD,
        )
        .unwrap_or_else(|error| panic!("tracker tick failed: {error}"));
    }
    tracker.shutdown().expect("tracker shutdown");
}

fn check_recorded(path: &Path, before: &Rows, day: &str) {
    let code = code_app_id(path).expect("Code.exe app row");
    let max_old_session = before.sessions.keys().max().copied().unwrap_or(0);
    let new_sessions = read_only(path)
        .query_row(
            "SELECT COUNT(*) FROM usage_sessions
             WHERE id > ?1 AND app_id = ?2 AND ended_at IS NOT NULL",
            [max_old_session, code],
            |row| row.get::<_, i64>(0),
        )
        .expect("new sessions");
    assert!(new_sessions >= 1, "no closed Code.exe session recorded");
    let after = read_rows(path);
    let (recorded, active, _) = after
        .daily_system
        .get(day)
        .copied()
        .unwrap_or_else(|| panic!("no daily_system_usage row for {day}"));
    assert!(
        recorded > 0 && active > 0,
        "daily_system_usage {day}: {recorded}/{active}"
    );
    assert!(
        after
            .daily_app
            .get(&(day.to_string(), code))
            .is_some_and(|(_, active)| *active > 0),
        "no daily_app_usage active time for Code.exe on {day}"
    );
    assert!(
        after
            .runtime
            .get(day)
            .is_some_and(|(fg, bg)| *fg > 0 && *bg > 0),
        "daily_software_runtime_usage {day}: {:?}",
        after.runtime.get(day)
    );
    assert_eq!(
        count(
            path,
            "SELECT COUNT(*) FROM daily_software_runtime_usage WHERE usage_date = ?1 AND tray_seconds IS NULL",
            day
        ),
        0,
        "new runtime rows must record tray_seconds"
    );
    assert!(
        after.tray.get(day).copied().flatten().unwrap_or(0) > 0,
        "no tray time on {day}"
    );
    assert!(
        after.focus.get(day).is_some_and(|seconds| *seconds > 0),
        "no focus time on {day}"
    );
    assert!(
        after
            .background
            .keys()
            .any(|(date, family)| date == day && family.contains("syncagent")),
        "no background row on {day}"
    );
    for (table, what) in [
        ("timeline_segments", "timeline segment"),
        ("timeline_window_spans", "timeline window span"),
    ] {
        assert!(
            count(
                path,
                &format!("SELECT COUNT(*) FROM {table} WHERE usage_date = ?1"),
                day
            ) > 0,
            "no {what} on {day}"
        );
    }
}

/// The days a sample recorded, as it stored them: every `usage_date` in its
/// daily and timeline tables. The version that made the sample wrote them as
/// local dates of the machine it ran on (UTC+8). The page reads are asked for
/// exactly these dates, never for a date worked out from a stored instant, so
/// the checks do not depend on the zone of the machine running the test.
fn sample_days(rows: &Rows) -> BTreeSet<String> {
    rows.daily_system
        .keys()
        .cloned()
        .chain(rows.daily_app.keys().map(|(date, _)| date.clone()))
        .chain(rows.runtime.keys().cloned())
        .chain(rows.focus.keys().cloned())
        .chain(rows.background.keys().map(|(date, _)| date.clone()))
        .chain(rows.segments.values().map(|segment| segment.0.clone()))
        .chain(rows.spans.values().map(|span| span.0.clone()))
        .collect()
}

/// The past-day 概览 for every stored day, with day bounds in `tz`: its totals
/// are the stored daily_system_usage row, and an app with stored active time
/// (daily_app_usage) that day is listed with exactly that active time.
fn check_dashboard_days<Tz: TimeZone>(
    store: &Store,
    before: &Rows,
    code: i64,
    now: DateTime<Utc>,
    tz: &Tz,
    zone: &str,
) {
    for date in sample_days(before) {
        let day = page_reads::dashboard_in(store, Some(date.as_str()), now, tz)
            .unwrap_or_else(|error| panic!("dashboard {date} ({zone}): {error}"));
        assert!(!day.is_today, "dashboard {date} ({zone}) is today");
        let (recorded, active, _) = before.daily_system.get(&date).copied().unwrap_or_default();
        assert_eq!(
            (day.recorded_today_seconds, day.active_today_seconds),
            (recorded, active),
            "dashboard {date} ({zone}) totals"
        );
        let code_active = before
            .daily_app
            .get(&(date.clone(), code))
            .map(|(_, active)| *active)
            .unwrap_or(0);
        if code_active > 0 {
            let row = day
                .apps
                .iter()
                .find(|app| app.process_name.eq_ignore_ascii_case(CODE))
                .unwrap_or_else(|| {
                    panic!("dashboard {date} ({zone}) lacks Code.exe: {:?}", day.apps)
                });
            assert_eq!(
                row.active_today_seconds, code_active,
                "dashboard {date} ({zone}) Code.exe active time"
            );
        }
    }
}

/// The field `get_app_settings` reports a stored setting under.
fn settings_field(key: &str) -> Option<&'static str> {
    Some(match key {
        "window.close_behavior" => "close_behavior",
        "startup.autostart_enabled" => "autostart",
        "ui.duration_format" => "duration_format",
        "ui.theme" => "theme",
        "ui.accent" => "accent",
        "ui.eink" => "eink",
        "ui.week_start" => "week_start",
        "ui.start_page" => "start_page",
        "ui.reduce_motion" => "reduce_motion",
        "ui.text_size" => "text_size",
        "ui.motion_speed" => "motion_speed",
        _ => return None,
    })
}

fn check_page_reads(path: &Path, before: &Rows, today: NaiveDate, now: DateTime<Utc>) {
    let store = Store::open_read_only(path).expect("open summary store");
    let _read = store.savepoint().expect("read transaction");
    let today_text = today.to_string();
    let first_day = before
        .daily_system
        .keys()
        .next()
        .expect("a sample day")
        .clone();

    // 概览: today, then every sample day.
    let dashboard = page_reads::dashboard(&store, None, now).expect("dashboard today");
    assert_eq!(dashboard.usage_date, today_text);
    assert!(
        dashboard.recorded_today_seconds > 0,
        "dashboard today recorded nothing"
    );
    assert!(
        dashboard
            .apps
            .iter()
            .any(|app| app.process_name.eq_ignore_ascii_case(CODE) && app.today_seconds > 0),
        "dashboard today lacks Code.exe"
    );
    let code = code_app_id(path).expect("Code.exe app row");
    check_dashboard_days(&store, before, code, now, &Local, "local zone");
    for offset in CHECK_OFFSETS {
        let zone = FixedOffset::east_opt(offset).expect("offset");
        check_dashboard_days(&store, before, code, now, &zone, &zone.to_string());
    }

    // 软件: the lists survive and Code.exe is listed.
    let software = page_reads::software_page(&store, now).expect("software page");
    let names = |rows: &[global_software_timer_lib::commands::SoftwarePageRowDto]| {
        rows.iter()
            .map(|row| row.process_name.to_lowercase())
            .collect::<BTreeSet<_>>()
    };
    assert!(
        names(&software.focused).is_superset(&before.focused),
        "特别关注 rows"
    );
    assert!(
        names(&software.hidden).is_superset(&before.hidden),
        "隐藏 rows"
    );
    let all = names(&software.focused)
        .into_iter()
        .chain(names(&software.hidden))
        .chain(names(&software.discovered))
        .collect::<BTreeSet<_>>();
    assert!(all.contains(CODE), "software page lacks Code.exe: {all:?}");

    // 后台: each sample day's rows, then today's.
    let background_days = before
        .background
        .keys()
        .map(|(date, _)| date.clone())
        .collect::<BTreeSet<_>>();
    for date in &background_days {
        let page = page_reads::background_page(&store, Some(date.as_str()), now)
            .unwrap_or_else(|error| panic!("background {date}: {error}"));
        let families = page
            .rows
            .iter()
            .map(|row| row.family_key.clone())
            .collect::<BTreeSet<_>>();
        for (day, family) in before.background.keys() {
            if day == date {
                assert!(
                    families.contains(family),
                    "background {date} lacks {family}"
                );
            }
        }
    }
    let background = page_reads::background_page(&store, None, now).expect("background today");
    assert!(
        background
            .rows
            .iter()
            .any(|row| row.family_key.contains("syncagent")),
        "background today lacks SyncAgent"
    );

    let calendar = page_reads::calendar(&store, today).expect("calendar");
    assert_eq!(
        calendar.data_start_date.as_deref(),
        Some(first_day.as_str())
    );

    // 时间轴: every sample day with segments reads them all; today has the new ones.
    let segment_days = before
        .segments
        .values()
        .map(|segment| segment.0.clone())
        .collect::<BTreeSet<_>>();
    for date in &segment_days {
        let timeline = page_reads::timeline(&store, date, true, now)
            .unwrap_or_else(|error| panic!("timeline {date}: {error}"));
        let stored = before
            .segments
            .values()
            .filter(|segment| &segment.0 == date)
            .collect::<Vec<_>>();
        assert_eq!(
            timeline.segments.len(),
            stored.len(),
            "timeline {date} segments"
        );
        assert_eq!(
            timeline
                .segments
                .iter()
                .map(|segment| segment.seconds)
                .sum::<i64>(),
            stored.iter().map(|segment| segment.3).sum::<i64>(),
            "timeline {date} seconds"
        );
    }
    if segment_days.is_empty() {
        let timeline = page_reads::timeline(&store, &first_day, true, now).expect("timeline");
        assert_eq!(timeline.day_status, "before_collection");
    }
    let timeline = page_reads::timeline(&store, &today_text, true, now).expect("timeline today");
    assert!(
        !timeline.segments.is_empty(),
        "timeline today has no segments"
    );
    assert!(
        !timeline.running.is_empty(),
        "timeline today has no running software"
    );

    // 统计 and its export over the whole sample up to today.
    let statistics =
        page_reads::statistics(&store, &first_day, &today_text, false).expect("statistics");
    for (date, (recorded, active, _)) in &before.daily_system {
        let day = statistics
            .days
            .iter()
            .find(|day| &day.date == date)
            .unwrap_or_else(|| panic!("statistics lacks {date}"));
        assert_eq!(
            (day.recorded_seconds, day.active_seconds),
            (*recorded, *active)
        );
    }
    let export = page_reads::statistics_export(&store, &first_day, &today_text, false)
        .expect("statistics export");
    assert!(
        export
            .software
            .iter()
            .any(|software| software.process_name.eq_ignore_ascii_case(CODE)),
        "statistics export lacks Code.exe"
    );

    // 成就.
    let achievements = page_reads::achievements(&store, 365, false, today).expect("achievements");
    assert_eq!(achievements.heatmap.len(), 365);
    page_reads::milestone_software(&store, false).expect("milestone software");

    // 设置: every stored setting is read back as configured with its value.
    let settings = serde_json::to_value(page_reads::app_settings(&store).expect("settings"))
        .expect("settings json");
    for (key, value) in &before.settings {
        let Some(field) = settings_field(key) else {
            continue;
        };
        assert_eq!(
            settings[format!("{field}_configured")],
            serde_json::Value::Bool(true),
            "{key} is not read as configured"
        );
        let read = if field == "autostart" {
            settings["autostart_enabled"].to_string()
        } else {
            settings[field].as_str().unwrap_or_default().to_string()
        };
        assert_eq!(&read, value, "{key}");
    }
}

fn run_sample(fixture: &Path) {
    let dir = tempfile::tempdir().expect("temp dir");
    let db = dir.path().join(restore::DB_FILE_NAME);
    std::fs::copy(fixture, &db).expect("copy sample");
    let reference = reference_schema(dir.path());

    let before = read_rows(&db);
    assert!(!before.sessions.is_empty(), "the sample has no sessions");
    assert!(
        !before.daily_system.is_empty(),
        "the sample has no recorded day"
    );
    if user_version(&db) >= 3 {
        assert!(
            !before.segments.is_empty(),
            "a schema 3 sample has no timeline"
        );
    }

    // Two starts: the upgrade, then the next ordinary launch.
    start_app(dir.path());
    check_schema(&db, &reference);
    check_old_rows_survive(&before, &read_rows(&db));
    start_app(dir.path());
    check_schema(&db, &reference);
    let started = read_rows(&db);
    check_old_rows_survive(&before, &started);

    // A week after the sample's last day, at local noon.
    let last_day = before
        .daily_system
        .keys()
        .next_back()
        .expect("a sample day");
    let today = NaiveDate::parse_from_str(last_day, "%Y-%m-%d").expect("date") + Days::new(7);
    let at = Local
        .from_local_datetime(&today.and_hms_opt(12, 0, 0).expect("noon"))
        .earliest()
        .expect("local noon");
    record(&db, at);
    check_recorded(&db, &started, &today.to_string());
    check_old_rows_survive(&before, &sample_part(&read_rows(&db), &before));

    check_page_reads(
        &db,
        &before,
        today,
        (at + chrono::Duration::seconds(10)).with_timezone(&Utc),
    );
}

fn fixtures() -> Vec<PathBuf> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/upgrade");
    let mut files = std::fs::read_dir(&dir)
        .unwrap_or_else(|error| panic!("{}: {error}", dir.display()))
        .map(|entry| entry.expect("fixture entry").path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "sqlite3"))
        .collect::<Vec<_>>();
    files.sort();
    files
}

#[test]
fn sample_days_are_the_stored_usage_dates_not_instants() {
    let mut rows = Rows::default();
    rows.daily_system
        .insert("2026-11-26".to_string(), (20, 10, 20));
    rows.daily_app.insert(("2026-11-27".to_string(), 1), (0, 5));
    rows.segments.insert(
        1,
        (
            "2026-11-28".to_string(),
            "2026-11-28T15:59:55.000+00:00".to_string(),
            "2026-11-28T16:00:05.000+00:00".to_string(),
            10,
            true,
            1,
            "tracker_started".to_string(),
        ),
    );
    // Instants that are another calendar day in UTC+8 or UTC-8 add no day.
    for (id, instant) in [
        (1, "2026-11-26T20:00:00+00:00"),
        (2, "2026-12-31T23:30:00+00:00"),
    ] {
        rows.sessions.insert(
            id,
            Session {
                app_id: 1,
                started_at: instant.to_string(),
                ended_at: Some(instant.to_string()),
                duration_seconds: 0,
                close_reason: None,
            },
        );
    }
    let expected = ["2026-11-26", "2026-11-27", "2026-11-28"]
        .map(str::to_string)
        .into_iter()
        .collect::<BTreeSet<_>>();
    assert_eq!(sample_days(&rows), expected);

    // Every fixture's days are exactly the usage_date values its tables hold.
    // A copy is read: opening a WAL database leaves -wal/-shm files beside it.
    let dir = tempfile::tempdir().expect("temp dir");
    for source in fixtures() {
        let fixture = dir.path().join(source.file_name().expect("file name"));
        std::fs::copy(&source, &fixture).expect("copy sample");
        let conn = read_only(&fixture);
        let mut stored = BTreeSet::new();
        for table in [
            "daily_system_usage",
            "daily_app_usage",
            "daily_software_runtime_usage",
            "daily_software_focus_usage",
            "daily_background_usage",
            "timeline_segments",
            "timeline_window_spans",
        ] {
            stored.extend(query(
                &conn,
                table,
                &format!("SELECT DISTINCT usage_date FROM {table}"),
                |row| row.get::<_, String>(0),
            ));
        }
        assert_eq!(
            sample_days(&read_rows(&fixture)),
            stored,
            "{}",
            source.display()
        );
    }
}

#[test]
fn every_release_sample_upgrades_records_and_reads() {
    let fixtures = fixtures();
    let names = fixtures
        .iter()
        .map(|path| path.file_stem().unwrap().to_string_lossy().into_owned())
        .collect::<BTreeSet<_>>();
    let mut failures = Vec::new();
    // The samples the matrix was introduced with; later releases add theirs.
    for required in ["v0.1.0", "v0.1.4", "v0.4.8", "v0.4.9", "v0.4.11", "chain"] {
        if !names.contains(required) {
            failures.push(format!("{required}.sqlite3: the sample is missing"));
        }
    }
    for fixture in &fixtures {
        let name = fixture.file_name().unwrap().to_string_lossy().into_owned();
        match catch_unwind(AssertUnwindSafe(|| run_sample(fixture))) {
            Ok(()) => println!("upgrade matrix: {name} ok"),
            Err(panic) => {
                let message = panic
                    .downcast_ref::<String>()
                    .cloned()
                    .or_else(|| panic.downcast_ref::<&str>().map(|text| text.to_string()))
                    .unwrap_or_default();
                failures.push(format!("{name}: {message}"));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "upgrade matrix: {} failures over {} samples:\n{}",
        failures.len(),
        fixtures.len(),
        failures.join("\n")
    );
}
