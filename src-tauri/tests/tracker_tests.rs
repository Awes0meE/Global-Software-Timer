use chrono::{
    DateTime, FixedOffset, LocalResult, NaiveDate, NaiveDateTime, Offset, SecondsFormat, TimeZone,
    Utc,
};
use global_software_timer_lib::activity::ActivitySource;
use global_software_timer_lib::app_state::AppState;
use global_software_timer_lib::commands::local_date_bounds_in;
use global_software_timer_lib::domain::AppRuntimeStatus;
use global_software_timer_lib::foreground::ForegroundWindowSource;
use global_software_timer_lib::process_source::{ProcessSnapshot, ProcessSource};
use global_software_timer_lib::storage::{CompanyReader, Store};
use global_software_timer_lib::tracker::{
    run_tracker_tick, run_tracker_tick_with_foreground, Tracker, TrackerResult,
};
use global_software_timer_lib::window_info::{
    classify_foreground_window, WindowFacts, WindowVerdict,
};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tempfile::NamedTempFile;

struct FakeProcessSource {
    snapshots: Vec<Vec<ProcessSnapshot>>,
    index: usize,
}

impl FakeProcessSource {
    fn new(snapshots: Vec<Vec<ProcessSnapshot>>) -> Self {
        Self {
            snapshots,
            index: 0,
        }
    }
}

impl ProcessSource for FakeProcessSource {
    fn snapshot(&mut self) -> Vec<ProcessSnapshot> {
        let current = self.snapshots.get(self.index).cloned().unwrap_or_default();
        self.index += 1;
        current
    }
}

struct FakeActivitySource {
    idle_duration: Duration,
}

impl ActivitySource for FakeActivitySource {
    fn idle_duration(&self) -> Duration {
        self.idle_duration
    }
}

struct FakeForegroundWindowSource {
    pid: Option<u32>,
}

impl ForegroundWindowSource for FakeForegroundWindowSource {
    fn foreground_pid(&self) -> Option<u32> {
        self.pid
    }
}

fn code_process() -> ProcessSnapshot {
    ProcessSnapshot {
        pid: 42,
        process_name: "Code.exe".to_string(),
        executable_path: r"C:\Users\dev\AppData\Local\Programs\Microsoft VS Code\Code.exe"
            .to_string(),
        is_background_helper: false,
        has_visible_window: true,
        ..Default::default()
    }
}

fn edge_process(pid: u32, is_background_helper: bool, has_visible_window: bool) -> ProcessSnapshot {
    ProcessSnapshot {
        pid,
        process_name: "msedge.exe".to_string(),
        executable_path: r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
            .to_string(),
        is_background_helper,
        has_visible_window,
        ..Default::default()
    }
}

#[test]
fn tracker_tick_records_foreground_active_time_for_matching_process() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");
    let source = FakeProcessSource::new(vec![vec![code_process()]]);
    let mut tracker = Tracker::new(store, source);
    let activity = FakeActivitySource {
        idle_duration: Duration::from_secs(60),
    };
    let foreground = FakeForegroundWindowSource { pid: Some(42) };
    let now = Utc.with_ymd_and_hms(2026, 5, 29, 9, 0, 0).unwrap();

    run_tracker_tick_with_foreground(
        &mut tracker,
        &activity,
        &foreground,
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .expect("tick");

    let rows = tracker
        .store()
        .app_usage_summary_for_date(now, now, now.date_naive())
        .expect("usage summary");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].active_today_seconds, 5);
}

#[test]
fn tracker_records_software_focus_time_even_when_machine_is_idle() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");
    let source = FakeProcessSource::new(vec![vec![code_process()]]);
    let mut tracker = Tracker::new(store, source);
    let activity = FakeActivitySource {
        idle_duration: Duration::from_secs(3600),
    };
    let foreground = FakeForegroundWindowSource { pid: Some(42) };
    let now = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();

    run_tracker_tick_with_foreground(
        &mut tracker,
        &activity,
        &foreground,
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .expect("tick");

    let identity = tracker
        .store()
        .upsert_software_identity_for_app(
            tracker.store().all_sessions().expect("sessions")[0].app_id,
        )
        .expect("identity");
    assert_eq!(
        tracker
            .store()
            .software_focus_seconds_for_date(now.date_naive())
            .expect("focus seconds")
            .get(&identity.identity_key)
            .copied(),
        Some(5)
    );

    let overview_usage = tracker
        .store()
        .daily_system_usage(now.date_naive())
        .expect("daily usage")
        .expect("daily usage row");
    assert_eq!(overview_usage.active_seconds, 0);
}

#[test]
fn tracker_rolls_back_whole_tick_when_software_focus_write_fails() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");
    let corrupt_conn = rusqlite::Connection::open(db_file.path()).expect("open corrupt conn");
    corrupt_conn
        .execute("DROP TABLE daily_software_focus_usage", [])
        .expect("drop focus usage table");
    drop(corrupt_conn);

    let source = FakeProcessSource::new(vec![vec![code_process()]]);
    let mut tracker = Tracker::new(store, source);
    let activity = FakeActivitySource {
        idle_duration: Duration::from_secs(60),
    };
    let foreground = FakeForegroundWindowSource { pid: Some(42) };
    let now = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();

    let result = run_tracker_tick_with_foreground(
        &mut tracker,
        &activity,
        &foreground,
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    );

    assert!(result.is_err());
    assert!(tracker
        .store()
        .daily_system_usage(now.date_naive())
        .unwrap()
        .is_none());
    assert!(tracker.store().all_sessions().unwrap().is_empty());
    assert!(tracker.runtime_status_by_app_id().is_empty());
    assert_eq!(
        tracker
            .store()
            .count_run_events("app_seen_started")
            .unwrap(),
        0
    );
}

#[test]
fn tracker_creates_and_closes_sessions_from_process_changes() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");

    let source = FakeProcessSource::new(vec![vec![code_process()], vec![code_process()], vec![]]);
    let mut tracker = Tracker::new(store, source);

    tracker.scan_once().expect("first scan starts session");
    tracker.scan_once().expect("second scan heartbeats session");
    tracker.scan_once().expect("third scan closes session");

    let sessions = tracker.store().all_sessions().expect("sessions");
    assert_eq!(sessions.len(), 1);
    assert!(sessions[0].ended_at.is_some());
    assert_eq!(sessions[0].close_reason.as_deref(), Some("process_closed"));
}

#[test]
fn tracker_closes_browser_session_when_only_background_helpers_remain() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");

    let source = FakeProcessSource::new(vec![
        vec![
            edge_process(100, false, true),
            edge_process(101, true, false),
        ],
        vec![edge_process(101, true, false)],
    ]);
    let mut tracker = Tracker::new(store, source);

    tracker.scan_once().expect("first scan starts session");
    tracker
        .scan_once()
        .expect("second scan closes session without visible process");

    let sessions = tracker.store().all_sessions().expect("sessions");
    assert_eq!(sessions.len(), 1);
    assert!(sessions[0].ended_at.is_some());
    assert_eq!(sessions[0].close_reason.as_deref(), Some("process_closed"));
}

#[test]
fn tracker_closes_session_when_process_remains_without_visible_windows() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");

    let source = FakeProcessSource::new(vec![
        vec![edge_process(100, false, true)],
        vec![edge_process(100, false, false)],
        vec![],
    ]);
    let mut tracker = Tracker::new(store, source);

    tracker.scan_once().expect("first scan starts session");
    let app_id = tracker.store().all_sessions().expect("sessions")[0].app_id;
    assert_eq!(
        tracker.runtime_status_by_app_id().get(&app_id),
        Some(&AppRuntimeStatus::Foreground)
    );

    tracker
        .scan_once()
        .expect("second scan closes session without visible windows");
    assert_eq!(
        tracker.runtime_status_by_app_id().get(&app_id),
        Some(&AppRuntimeStatus::Background)
    );

    let sessions = tracker.store().all_sessions().expect("sessions");
    assert_eq!(sessions.len(), 1);
    assert!(sessions[0].ended_at.is_some());
    assert_eq!(sessions[0].close_reason.as_deref(), Some("process_closed"));

    tracker
        .scan_once()
        .expect("third scan has no process presence");
    assert_eq!(tracker.runtime_status_by_app_id().get(&app_id), None);
}

#[test]
fn tracker_deduplicates_snapshots_for_the_same_normalized_key() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");

    let source = FakeProcessSource::new(vec![vec![code_process(), code_process()], vec![]]);
    let mut tracker = Tracker::new(store, source);

    tracker.scan_once().expect("scan starts one session");
    tracker.scan_once().expect("scan closes one session");

    let sessions = tracker.store().all_sessions().expect("sessions");
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].close_reason.as_deref(), Some("process_closed"));
}

#[test]
fn close_session_stores_exact_duration_seconds() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");
    let app = store
        .upsert_app(
            "Code.exe",
            code_process().executable_path.as_str(),
            "Visual Studio Code",
        )
        .expect("app");
    let started_at = Utc.with_ymd_and_hms(2026, 5, 28, 10, 0, 0).unwrap();
    let ended_at = Utc.with_ymd_and_hms(2026, 5, 28, 10, 1, 30).unwrap();
    let session_id = store.start_session(app.id, started_at).expect("start");

    store
        .close_session(session_id, ended_at, "process_closed", false)
        .expect("close");

    let sessions = store.all_sessions().expect("sessions");
    assert_eq!(sessions[0].duration_seconds, 90);
}

#[test]
fn stale_session_updates_return_errors() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");
    let app = store
        .upsert_app(
            "Code.exe",
            code_process().executable_path.as_str(),
            "Visual Studio Code",
        )
        .expect("app");
    let started_at = Utc.with_ymd_and_hms(2026, 5, 28, 10, 0, 0).unwrap();
    let ended_at = Utc.with_ymd_and_hms(2026, 5, 28, 10, 1, 0).unwrap();
    let session_id = store.start_session(app.id, started_at).expect("start");
    store
        .close_session(session_id, ended_at, "process_closed", false)
        .expect("close");

    assert!(store.heartbeat_session(session_id, ended_at).is_err());
    assert!(store
        .close_session(session_id, ended_at, "process_closed", false)
        .is_err());
}

#[test]
fn tracker_tick_scans_and_records_daily_active_time() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");
    let source = FakeProcessSource::new(vec![vec![code_process()]]);
    let mut tracker = Tracker::new(store, source);
    let activity = FakeActivitySource {
        idle_duration: Duration::from_secs(60),
    };
    let now = Utc.with_ymd_and_hms(2026, 5, 29, 9, 0, 0).unwrap();

    run_tracker_tick(
        &mut tracker,
        &activity,
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .expect("tick");

    let usage = tracker
        .store()
        .daily_system_usage(now.date_naive())
        .expect("daily usage")
        .expect("daily usage row");
    assert_eq!(usage.recorded_seconds, 5);
    assert_eq!(usage.active_seconds, 5);
    assert_eq!(usage.tracker_uptime_seconds, 5);
    assert_eq!(tracker.store().all_sessions().expect("sessions").len(), 1);
}

#[test]
fn tracker_tick_records_software_foreground_runtime_for_visible_windows() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");
    let source = FakeProcessSource::new(vec![vec![code_process()]]);
    let mut tracker = Tracker::new(store, source);
    let activity = FakeActivitySource {
        idle_duration: Duration::from_secs(60),
    };
    let now = Utc.with_ymd_and_hms(2026, 5, 29, 9, 0, 0).unwrap();

    run_tracker_tick(
        &mut tracker,
        &activity,
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .expect("tick");

    let rows = tracker
        .store()
        .software_page_rows(
            now,
            now,
            now.date_naive(),
            tracker.runtime_status_by_app_id(),
        )
        .expect("software rows");

    assert_eq!(rows.discovered.len(), 1);
    assert_eq!(rows.discovered[0].today_foreground_seconds, 5);
    assert_eq!(rows.discovered[0].today_background_seconds, 0);
}

#[test]
fn tracker_tick_records_software_background_runtime_for_known_background_processes() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open");
    store.migrate().expect("migrate");
    store
        .upsert_app(
            "Code.exe",
            code_process().executable_path.as_str(),
            "Visual Studio Code",
        )
        .expect("known app");
    let mut background_code = code_process();
    background_code.has_visible_window = false;
    let source = FakeProcessSource::new(vec![vec![background_code]]);
    let mut tracker = Tracker::new(store, source);
    let activity = FakeActivitySource {
        idle_duration: Duration::from_secs(60),
    };
    let now = Utc.with_ymd_and_hms(2026, 5, 29, 9, 0, 0).unwrap();

    run_tracker_tick(
        &mut tracker,
        &activity,
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .expect("tick");

    let rows = tracker
        .store()
        .software_page_rows(
            now,
            now,
            now.date_naive(),
            tracker.runtime_status_by_app_id(),
        )
        .expect("software rows");

    assert_eq!(rows.discovered.len(), 1);
    assert_eq!(rows.discovered[0].today_foreground_seconds, 0);
    assert_eq!(rows.discovered[0].today_background_seconds, 5);
    assert!(tracker.store().all_sessions().expect("sessions").is_empty());
}

#[test]
fn app_state_startup_recovers_open_sessions_at_last_heartbeat() {
    let db_file = NamedTempFile::new().expect("temp db");
    let db_path = db_file.path().to_path_buf();
    {
        let store = Store::open(&db_path).expect("open");
        store.migrate().expect("migrate");
        let app = store
            .upsert_app(
                "Code.exe",
                code_process().executable_path.as_str(),
                "Visual Studio Code",
            )
            .expect("app");
        let started_at = Utc.with_ymd_and_hms(2026, 5, 29, 9, 0, 0).unwrap();
        let heartbeat_at = Utc.with_ymd_and_hms(2026, 5, 29, 9, 0, 45).unwrap();
        let session_id = store.start_session(app.id, started_at).expect("start");
        store
            .heartbeat_session(session_id, heartbeat_at)
            .expect("heartbeat");
    }

    let state = AppState::new(db_path).expect("state");
    let tracker = state.tracker.lock().expect("tracker");
    let sessions = tracker.store().all_sessions().expect("sessions");

    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].ended_at, Some(sessions[0].last_heartbeat_at));
    assert_eq!(sessions[0].duration_seconds, 45);
    assert_eq!(
        sessions[0].close_reason.as_deref(),
        Some("tracker_restarted")
    );
    assert!(sessions[0].recovered);
    assert_eq!(
        tracker
            .store()
            .count_run_events("session_recovered")
            .expect("recovered events"),
        1
    );
}

#[test]
fn repeated_scans_do_not_append_heartbeat_events() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut second_process = code_process();
    second_process.pid = 43;
    let snapshots = vec![code_process(), second_process];
    let mut tracker = Tracker::new(
        store,
        FakeProcessSource::new(vec![snapshots.clone(), snapshots]),
    );
    tracker.scan_once().unwrap();
    let conn = rusqlite::Connection::open(db_file.path()).unwrap();
    conn.execute_batch("CREATE TABLE heartbeat_writes (session_id INTEGER); CREATE TRIGGER count_heartbeat AFTER UPDATE OF last_heartbeat_at ON usage_sessions BEGIN INSERT INTO heartbeat_writes VALUES (NEW.id); END;").unwrap();
    let outcome = tracker.scan_once().unwrap();
    assert_eq!(outcome.app_ids_by_pid.len(), 2);
    assert_eq!(tracker.store().all_sessions().unwrap().len(), 1);
    assert_eq!(
        tracker.store().count_run_events("app_heartbeat").unwrap(),
        0
    );
    let updates: i64 = conn
        .query_row("SELECT COUNT(*) FROM heartbeat_writes", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(updates, 1);
}

#[test]
fn scan_gap_and_clock_rollback_close_at_the_last_reliable_heartbeat() {
    for (offset, reason) in [(11, "scan_gap"), (-1, "clock_rollback")] {
        let db_file = NamedTempFile::new().unwrap();
        let store = Store::open(db_file.path()).unwrap();
        store.migrate().unwrap();
        let mut tracker =
            Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 3]));
        let start = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
        tracker.scan_once_at(start).unwrap();
        let heartbeat = start + chrono::Duration::seconds(5);
        tracker.scan_once_at(heartbeat).unwrap();
        let resumed = heartbeat + chrono::Duration::seconds(offset);
        tracker.scan_once_at(resumed).unwrap();
        let sessions = tracker.store().all_sessions().unwrap();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].ended_at, Some(heartbeat));
        assert_eq!(sessions[0].duration_seconds, 5);
        assert_eq!(sessions[0].close_reason.as_deref(), Some(reason));
        assert!(!sessions[0].recovered);
        assert_eq!(sessions[1].started_at, resumed);
    }
}

#[test]
fn ten_second_scan_gap_is_still_continuous() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 2]));
    let now = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    tracker.scan_once_at(now).unwrap();
    tracker
        .scan_once_at(now + chrono::Duration::seconds(10))
        .unwrap();
    assert_eq!(tracker.store().all_sessions().unwrap().len(), 1);
}

#[test]
fn long_tick_credits_no_unknown_sleep_time_and_resumes_next_tick() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 3]));
    let activity = FakeActivitySource {
        idle_duration: Duration::ZERO,
    };
    let foreground = FakeForegroundWindowSource { pid: Some(42) };
    let start = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    for (offset, elapsed) in [(0, 5), (3600, 3600), (3605, 5)] {
        run_tracker_tick_with_foreground(
            &mut tracker,
            &activity,
            &foreground,
            start + chrono::Duration::seconds(offset),
            Duration::from_secs(elapsed),
            Duration::from_secs(300),
        )
        .unwrap();
    }
    let daily = tracker
        .store()
        .daily_system_usage(start.date_naive())
        .unwrap()
        .unwrap();
    assert_eq!(daily.recorded_seconds, 10);
    assert_eq!(daily.active_seconds, 10);
    assert_eq!(daily.tracker_uptime_seconds, 10);
    let sessions = tracker.store().all_sessions().unwrap();
    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0].ended_at, Some(start));
    assert_eq!(
        sessions[1].last_heartbeat_at,
        start + chrono::Duration::seconds(3605)
    );
}

#[test]
fn midnight_splits_every_credited_counter_using_the_injected_timezone() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]]));
    let activity = FakeActivitySource {
        idle_duration: Duration::ZERO,
    };
    let foreground = FakeForegroundWindowSource { pid: Some(42) };
    let timezone = FixedOffset::east_opt(8 * 3600).unwrap();
    let now = timezone.with_ymd_and_hms(2026, 6, 6, 0, 0, 2).unwrap();
    run_tracker_tick_with_foreground(
        &mut tracker,
        &activity,
        &foreground,
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .unwrap();
    let app_id = tracker.store().all_sessions().unwrap()[0].app_id;
    let identity = tracker
        .store()
        .upsert_software_identity_for_app(app_id)
        .unwrap();
    let conn = rusqlite::Connection::open(db_file.path()).unwrap();
    for (date, seconds) in [
        (now.date_naive().pred_opt().unwrap(), 3),
        (now.date_naive(), 2),
    ] {
        let daily = tracker.store().daily_system_usage(date).unwrap().unwrap();
        assert_eq!(daily.recorded_seconds, seconds);
        assert_eq!(daily.active_seconds, seconds);
        assert_eq!(daily.tracker_uptime_seconds, seconds);
        assert_eq!(
            tracker
                .store()
                .software_focus_seconds_for_date(date)
                .unwrap()[&identity.identity_key],
            seconds
        );
        let app_seconds: i64 = conn
            .query_row(
                "SELECT active_seconds FROM daily_app_usage WHERE usage_date=?1 AND app_id=?2",
                rusqlite::params![date.to_string(), app_id],
                |row| row.get(0),
            )
            .unwrap();
        let runtime: (i64, i64) = conn.query_row("SELECT foreground_seconds, background_seconds FROM daily_software_runtime_usage WHERE usage_date=?1",
            [date.to_string()], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
        assert_eq!(app_seconds, seconds);
        assert_eq!(runtime, (seconds, 0));
    }
}

#[test]
fn failed_scan_restores_heartbeat_maps_and_can_retry() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(
        store,
        FakeProcessSource::new(vec![vec![code_process()], vec![], vec![]]),
    );
    let now = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    tracker.scan_once_at(now).unwrap();
    let conn = rusqlite::Connection::open(db_file.path()).unwrap();
    conn.execute_batch("CREATE TRIGGER fail_stop BEFORE INSERT ON run_events WHEN NEW.event_kind='app_seen_stopped' BEGIN SELECT RAISE(ABORT, 'injected failure'); END;").unwrap();
    assert!(tracker
        .scan_once_at(now + chrono::Duration::seconds(5))
        .is_err());
    assert!(tracker.store().all_sessions().unwrap()[0]
        .ended_at
        .is_none());
    assert_eq!(tracker.runtime_status_by_app_id().len(), 1);
    conn.execute_batch("DROP TRIGGER fail_stop").unwrap();
    tracker
        .scan_once_at(now + chrono::Duration::seconds(6))
        .unwrap();
    assert!(tracker.store().all_sessions().unwrap()[0]
        .ended_at
        .is_some());
    assert!(tracker.runtime_status_by_app_id().is_empty());
}

#[test]
fn graceful_shutdown_closes_at_heartbeat_and_prevents_new_sessions() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 3]));
    let now = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    tracker.scan_once_at(now).unwrap();
    tracker
        .scan_once_at(now + chrono::Duration::seconds(5))
        .unwrap();
    tracker.shutdown().unwrap();
    tracker.shutdown().unwrap();
    tracker
        .scan_once_at(now + chrono::Duration::seconds(10))
        .unwrap();
    let sessions = tracker.store().all_sessions().unwrap();
    assert_eq!(sessions.len(), 1);
    assert_eq!(
        sessions[0].ended_at,
        Some(now + chrono::Duration::seconds(5))
    );
    assert_eq!(
        sessions[0].close_reason.as_deref(),
        Some("tracker_shutdown")
    );
    assert!(!sessions[0].recovered);
}

#[test]
fn resuming_after_a_shutdown_opens_new_sessions() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 3]));
    let now = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    tracker.scan_once_at(now).unwrap();
    tracker.shutdown().unwrap();
    tracker.resume();
    tracker
        .scan_once_at(now + chrono::Duration::seconds(5))
        .unwrap();
    let sessions = tracker.store().all_sessions().unwrap();
    assert_eq!(sessions.len(), 2);
    assert_eq!(
        sessions[0].close_reason.as_deref(),
        Some("tracker_shutdown")
    );
    assert_eq!(sessions[1].ended_at, None);
    tracker.shutdown().unwrap();
    assert_eq!(
        tracker.store().all_sessions().unwrap()[1]
            .close_reason
            .as_deref(),
        Some("tracker_shutdown")
    );
}

#[test]
fn tick_failure_restores_an_existing_heartbeat_and_retries_without_partial_counters() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 3]));
    let activity = FakeActivitySource {
        idle_duration: Duration::ZERO,
    };
    let foreground = FakeForegroundWindowSource { pid: Some(42) };
    let start = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    run_tracker_tick_with_foreground(
        &mut tracker,
        &activity,
        &foreground,
        start,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .unwrap();
    let conn = rusqlite::Connection::open(db_file.path()).unwrap();
    conn.execute_batch("CREATE TRIGGER fail_focus BEFORE UPDATE ON daily_software_focus_usage BEGIN SELECT RAISE(ABORT, 'injected failure'); END;").unwrap();
    let second = start + chrono::Duration::seconds(5);
    assert!(run_tracker_tick_with_foreground(
        &mut tracker,
        &activity,
        &foreground,
        second,
        Duration::from_secs(5),
        Duration::from_secs(300)
    )
    .is_err());
    assert_eq!(
        tracker.store().all_sessions().unwrap()[0].last_heartbeat_at,
        start
    );
    assert_eq!(
        tracker
            .store()
            .daily_system_usage(start.date_naive())
            .unwrap()
            .unwrap()
            .recorded_seconds,
        5
    );
    assert_eq!(tracker.runtime_status_by_app_id().len(), 1);
    conn.execute_batch("DROP TRIGGER fail_focus").unwrap();
    run_tracker_tick_with_foreground(
        &mut tracker,
        &activity,
        &foreground,
        second,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .unwrap();
    assert_eq!(tracker.store().all_sessions().unwrap().len(), 1);
    assert_eq!(
        tracker.store().all_sessions().unwrap()[0].last_heartbeat_at,
        second
    );
    assert_eq!(
        tracker
            .store()
            .daily_system_usage(start.date_naive())
            .unwrap()
            .unwrap()
            .recorded_seconds,
        10
    );
}

#[test]
fn delayed_first_tick_and_clock_rollback_never_credit_unknown_time() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 3]));
    let activity = FakeActivitySource {
        idle_duration: Duration::ZERO,
    };
    let start = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    for (offset, elapsed) in [(0, 3600), (5, 5), (4, 5)] {
        run_tracker_tick(
            &mut tracker,
            &activity,
            start + chrono::Duration::seconds(offset),
            Duration::from_secs(elapsed),
            Duration::from_secs(300),
        )
        .unwrap();
    }
    let daily = tracker
        .store()
        .daily_system_usage(start.date_naive())
        .unwrap()
        .unwrap();
    assert_eq!(daily.recorded_seconds, 5);
    assert_eq!(daily.active_seconds, 5);
    let sessions = tracker.store().all_sessions().unwrap();
    assert_eq!(sessions.len(), 2);
    assert_eq!(sessions[0].close_reason.as_deref(), Some("clock_rollback"));
    assert_eq!(sessions[0].duration_seconds, 5);
}

#[test]
fn fractional_tick_after_zero_credit_or_scan_only_start_does_not_double_count_runtime() {
    for start_with_scan_only in [false, true] {
        let db_file = NamedTempFile::new().unwrap();
        let store = Store::open(db_file.path()).unwrap();
        store.migrate().unwrap();
        let mut tracker =
            Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 2]));
        let activity = FakeActivitySource {
            idle_duration: Duration::ZERO,
        };
        let start = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
        if start_with_scan_only {
            tracker.scan_once_at(start).unwrap();
        } else {
            run_tracker_tick(
                &mut tracker,
                &activity,
                start,
                Duration::from_secs(3600),
                Duration::from_secs(300),
            )
            .unwrap();
        }
        let now = start + chrono::Duration::milliseconds(5500);
        run_tracker_tick(
            &mut tracker,
            &activity,
            now,
            Duration::from_millis(5500),
            Duration::from_secs(300),
        )
        .unwrap();
        let rows = tracker
            .store()
            .software_page_rows(
                start,
                now,
                start.date_naive(),
                tracker.runtime_status_by_app_id(),
            )
            .unwrap();
        assert_eq!(
            rows.discovered[0].today_foreground_seconds, 5,
            "scan-only start: {start_with_scan_only}"
        );
        assert_eq!(
            rows.discovered[0].total_foreground_seconds, 5,
            "scan-only start: {start_with_scan_only}"
        );
    }
}

#[test]
fn split_boundary_preserves_genuine_legacy_sessions_from_the_same_day() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let start = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    let legacy_start = start - chrono::Duration::hours(1);
    let app = store
        .upsert_app(
            "Code.exe",
            &code_process().executable_path,
            "Visual Studio Code",
        )
        .unwrap();
    let session = store.start_session(app.id, legacy_start).unwrap();
    store
        .close_session(
            session,
            legacy_start + chrono::Duration::seconds(42),
            "closed",
            false,
        )
        .unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 2]));
    tracker.scan_once_at(start).unwrap();
    let activity = FakeActivitySource {
        idle_duration: Duration::ZERO,
    };
    let now = start + chrono::Duration::milliseconds(5500);
    run_tracker_tick(
        &mut tracker,
        &activity,
        now,
        Duration::from_millis(5500),
        Duration::from_secs(300),
    )
    .unwrap();
    let rows = tracker
        .store()
        .software_page_rows(
            legacy_start,
            now,
            start.date_naive(),
            tracker.runtime_status_by_app_id(),
        )
        .unwrap();
    assert_eq!(rows.discovered[0].today_foreground_seconds, 47);
    assert_eq!(rows.discovered[0].total_foreground_seconds, 47);
}

#[test]
fn fractional_tick_credit_is_carried_instead_of_dropped() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![code_process()]; 5]));
    let activity = FakeActivitySource {
        idle_duration: Duration::ZERO,
    };
    let start = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    tracker.scan_once_at(start).unwrap();
    let mut now = start;
    for _ in 0..4 {
        now += chrono::Duration::milliseconds(5_500);
        run_tracker_tick(
            &mut tracker,
            &activity,
            now,
            Duration::from_millis(5_500),
            Duration::from_secs(300),
        )
        .unwrap();
    }

    let usage = tracker
        .store()
        .daily_system_usage(start.date_naive())
        .unwrap()
        .expect("system usage");
    // 4 x 5.5s = 22s; truncating each tick would have recorded only 20s.
    assert_eq!(usage.recorded_seconds, 22);
    assert_eq!(usage.active_seconds, 22);
}

fn tray_weixin() -> ProcessSnapshot {
    ProcessSnapshot {
        pid: 70,
        process_name: "Weixin.exe".to_string(),
        executable_path: r"D:\Software\Weixin\Weixin.exe".to_string(),
        has_tray_icon: true,
        ..Default::default()
    }
}

fn background_service() -> ProcessSnapshot {
    ProcessSnapshot {
        pid: 80,
        process_name: "RazerCentralService.exe".to_string(),
        executable_path:
            r"C:\Program Files (x86)\Razer\Razer Services\Razer Central\RazerCentralService.exe"
                .to_string(),
        cpu_percent: 50.0,
        memory_bytes: 64 * 1024 * 1024,
        ..Default::default()
    }
}

#[test]
fn tray_apps_are_recorded_as_running_and_background_processes_are_logged_separately() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(
        store,
        FakeProcessSource::new(vec![vec![tray_weixin(), background_service()]; 3]),
    );
    let activity = FakeActivitySource {
        idle_duration: Duration::ZERO,
    };
    let start = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    tracker.scan_once_at(start).unwrap();
    let now = start + chrono::Duration::seconds(5);
    run_tracker_tick(
        &mut tracker,
        &activity,
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .unwrap();

    let sessions = tracker.store().all_sessions().unwrap();
    assert_eq!(
        sessions.len(),
        1,
        "only the tray app gets a runtime session"
    );
    assert!(tracker
        .runtime_status_by_app_id()
        .values()
        .any(|status| *status == AppRuntimeStatus::Tray));

    let background = tracker
        .store()
        .background_usage_for_date(start.date_naive())
        .unwrap();
    assert_eq!(background.len(), 1);
    assert_eq!(background[0].display_name, "RazerCentralService");
    assert_eq!(background[0].running_seconds, 5);
    assert!((background[0].cpu_core_seconds - 2.5).abs() < 1e-9);
    assert_eq!(background[0].peak_memory_bytes, 64 * 1024 * 1024);
    assert_eq!(tracker.background_live().len(), 1);
}

/// The foreground window as the Win32 source sees it: its PID counts only when
/// `classify_foreground_window` says the user can see the window.
struct FakeForegroundWindow {
    pid: u32,
    facts: WindowFacts<'static>,
}

impl ForegroundWindowSource for FakeForegroundWindow {
    fn foreground_pid(&self) -> Option<u32> {
        match classify_foreground_window(&self.facts) {
            WindowVerdict::Ignore => None,
            WindowVerdict::OwnProcess | WindowVerdict::UwpFrame => Some(self.pid),
        }
    }
}

/// A launcher-style search bar owned by the tray app `tray_weixin()`.
fn tray_popup(visible: bool) -> FakeForegroundWindow {
    FakeForegroundWindow {
        pid: tray_weixin().pid,
        facts: WindowFacts {
            visible,
            has_visible_owner: false,
            ex_style: 0x80, // WS_EX_TOOLWINDOW
            cloaked: 0,
            iconic: false,
            width: 680,
            height: 64,
            class_name: "Qt51517QWindowToolSaveBits",
        },
    }
}

#[derive(Debug, PartialEq)]
struct TrayTickRecord {
    focus: std::collections::HashMap<String, i64>,
    /// (recorded, active) seconds for the whole machine.
    system: (i64, i64),
    app_active_seconds: i64,
    /// (credited seconds, focus identity, is_active, start reason) per segment.
    segments: Vec<(i64, Option<String>, bool, String)>,
}

/// One active 5 s tick with only the tray app running, then what it wrote.
fn tray_tick_record<F: ForegroundWindowSource>(foreground: &F) -> TrayTickRecord {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![vec![tray_weixin()]]));
    let now = Utc.with_ymd_and_hms(2026, 11, 30, 9, 0, 0).unwrap();
    run_tracker_tick_with_foreground(
        &mut tracker,
        &FakeActivitySource {
            idle_duration: Duration::ZERO,
        },
        foreground,
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .unwrap();
    let date = now.date_naive();
    let store = tracker.store();
    let system = store.daily_system_usage(date).unwrap().expect("system row");
    let conn = rusqlite::Connection::open(db_file.path()).unwrap();
    let mut statement = conn
        .prepare(
            "SELECT credited_seconds, focus_identity_key, is_active, start_reason
             FROM timeline_segments ORDER BY id",
        )
        .unwrap();
    let segments = statement
        .query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    TrayTickRecord {
        focus: store.software_focus_seconds_for_date(date).unwrap(),
        system: (system.recorded_seconds, system.active_seconds),
        app_active_seconds: store
            .app_usage_summary_for_date(now, now, date)
            .unwrap()
            .iter()
            .map(|row| row.active_today_seconds)
            .sum(),
        segments,
    }
}

#[test]
fn a_hidden_tray_window_left_in_front_earns_no_focus() {
    let hidden = tray_tick_record(&tray_popup(false));
    let no_foreground = tray_tick_record(&FakeForegroundWindowSource { pid: None });

    assert!(hidden.focus.is_empty(), "{hidden:?}");
    assert_eq!(hidden.app_active_seconds, 0);
    assert_eq!(hidden.system, (5, 5));
    assert_eq!(
        hidden.segments,
        vec![(5, None, true, "tracker_started".to_string())]
    );
    // Credited exactly as a tick with no foreground app (桌面或未识别).
    assert_eq!(hidden, no_foreground);
}

#[test]
fn a_visible_tray_popup_in_front_earns_focus() {
    let visible = tray_tick_record(&tray_popup(true));

    assert_eq!(visible.focus.len(), 1, "{visible:?}");
    let (identity_key, seconds) = visible.focus.iter().next().unwrap();
    assert!(
        identity_key.to_lowercase().contains("weixin"),
        "{identity_key}"
    );
    assert_eq!(*seconds, 5);
    assert_eq!(visible.app_active_seconds, 5);
    assert_eq!(
        visible.segments,
        vec![(
            5,
            Some(identity_key.clone()),
            true,
            "tracker_started".to_string()
        )]
    );
}

/// (window, background, tray) seconds on `date` of the identity whose key contains `needle`.
fn runtime_split(path: &std::path::Path, date: &str, needle: &str) -> (i64, i64, Option<i64>) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.query_row(
        "SELECT foreground_seconds, background_seconds, tray_seconds FROM daily_software_runtime_usage
         WHERE usage_date = ?1 AND identity_key LIKE ?2",
        rusqlite::params![date, format!("%{needle}%")],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .unwrap()
}

#[test]
fn tray_time_is_recorded_apart_inside_background_time() {
    let db_file = NamedTempFile::new().unwrap();
    let store = Store::open(db_file.path()).unwrap();
    store.migrate().unwrap();
    store
        .upsert_app(
            "Code.exe",
            code_process().executable_path.as_str(),
            "Visual Studio Code",
        )
        .unwrap();
    let mut background_code = code_process();
    background_code.has_visible_window = false;
    let mut tracker = Tracker::new(
        store,
        FakeProcessSource::new(vec![
            vec![tray_weixin(), background_code],
            vec![tray_weixin(), code_process()],
        ]),
    );
    let activity = FakeActivitySource {
        idle_duration: Duration::ZERO,
    };
    let start = Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap();
    for now in [start, start + chrono::Duration::seconds(5)] {
        run_tracker_tick(
            &mut tracker,
            &activity,
            now,
            Duration::from_secs(5),
            Duration::from_secs(300),
        )
        .unwrap();
    }

    let date = start.date_naive().to_string();
    // The tray app: all background, all of it tray.
    assert_eq!(
        runtime_split(db_file.path(), &date, "weixin"),
        (0, 10, Some(10))
    );
    // No window and no tray icon, then a window: background without tray time.
    assert_eq!(
        runtime_split(db_file.path(), &date, "code.exe"),
        (5, 5, Some(0))
    );
}

#[test]
fn overlapping_package_versions_only_credit_one_tick() {
    let file = NamedTempFile::new().unwrap();
    let store = Store::open(file.path()).unwrap();
    store.migrate().unwrap();
    let snapshots = [("1.0.0.0", 41), ("2.0.0.0", 42)].map(|(version, pid)| ProcessSnapshot {
        pid,
        executable_path: format!(
            r"C:\Program Files\WindowsApps\Test.App_{version}_x64__publisher\Code.exe"
        ),
        ..code_process()
    });
    let mut tracker = Tracker::new(store, FakeProcessSource::new(vec![snapshots.to_vec()]));
    let now = Utc.with_ymd_and_hms(2026, 5, 29, 9, 0, 0).unwrap();
    run_tracker_tick(
        &mut tracker,
        &FakeActivitySource {
            idle_duration: Duration::ZERO,
        },
        now,
        Duration::from_secs(5),
        Duration::from_secs(300),
    )
    .unwrap();
    let rows = tracker
        .store()
        .software_page_rows(
            now,
            now,
            now.date_naive(),
            tracker.runtime_status_by_app_id(),
        )
        .unwrap();
    assert_eq!(rows.discovered.len(), 1);
    assert_eq!(rows.discovered[0].today_foreground_seconds, 5);
}

/// A fixed-rule DST zone for tests: `summer` applies from `summer_starts`
/// (inclusive) to `summer_ends` (exclusive), both UTC; `standard` otherwise.
#[derive(Clone, Copy, Debug, PartialEq)]
struct TestDst {
    standard: FixedOffset,
    summer: FixedOffset,
    summer_starts: NaiveDateTime,
    summer_ends: NaiveDateTime,
}

/// Carries the rule so `TimeZone::from_offset` can rebuild the zone.
#[derive(Clone, Copy, Debug)]
struct TestDstOffset {
    zone: TestDst,
    offset: FixedOffset,
}

impl Offset for TestDstOffset {
    fn fix(&self) -> FixedOffset {
        self.offset
    }
}

impl TestDst {
    fn utc_instant(value: &str) -> NaiveDateTime {
        DateTime::parse_from_rfc3339(value).unwrap().naive_utc()
    }

    /// +01:00 / +02:00, changing at 01:00 UTC like the EU rule.
    fn eu_like() -> Self {
        Self {
            standard: FixedOffset::east_opt(3600).unwrap(),
            summer: FixedOffset::east_opt(2 * 3600).unwrap(),
            summer_starts: Self::utc_instant("2026-03-29T01:00:00Z"),
            summer_ends: Self::utc_instant("2026-10-25T01:00:00Z"),
        }
    }

    /// Springs forward at local 00:00 (so 2026-03-29 has no midnight) and falls
    /// back at local 01:00 (so 00:00-00:59 on 2026-10-25 happens twice).
    fn midnight_switch() -> Self {
        Self {
            standard: FixedOffset::east_opt(3600).unwrap(),
            summer: FixedOffset::east_opt(2 * 3600).unwrap(),
            summer_starts: Self::utc_instant("2026-03-28T23:00:00Z"),
            summer_ends: Self::utc_instant("2026-10-24T23:00:00Z"),
        }
    }

    fn offset_at(&self, utc: &NaiveDateTime) -> FixedOffset {
        if self.summer_starts <= *utc && *utc < self.summer_ends {
            self.summer
        } else {
            self.standard
        }
    }

    fn wrap(&self, offset: FixedOffset) -> TestDstOffset {
        TestDstOffset {
            zone: *self,
            offset,
        }
    }
}

impl TimeZone for TestDst {
    type Offset = TestDstOffset;

    fn from_offset(offset: &TestDstOffset) -> Self {
        offset.zone
    }

    fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> TestDstOffset {
        self.wrap(self.offset_at(utc))
    }

    fn offset_from_utc_date(&self, utc: &NaiveDate) -> TestDstOffset {
        self.offset_from_utc_datetime(&utc.and_hms_opt(0, 0, 0).unwrap())
    }

    fn offset_from_local_datetime(&self, local: &NaiveDateTime) -> LocalResult<TestDstOffset> {
        // A local time is valid under an offset when the instant it names
        // really has that offset; none means skipped, two means repeated.
        let mut valid: Vec<(NaiveDateTime, FixedOffset)> = [self.standard, self.summer]
            .into_iter()
            .map(|offset| (*local - offset, offset))
            .filter(|(utc, offset)| self.offset_at(utc) == *offset)
            .collect();
        valid.sort_by_key(|(utc, _)| *utc);
        valid.dedup();
        match valid.as_slice() {
            [] => LocalResult::None,
            [(_, only)] => LocalResult::Single(self.wrap(*only)),
            [(_, earlier), (_, later)] => {
                LocalResult::Ambiguous(self.wrap(*earlier), self.wrap(*later))
            }
            _ => unreachable!("two offsets give at most two instants"),
        }
    }

    fn offset_from_local_date(&self, local: &NaiveDate) -> LocalResult<TestDstOffset> {
        self.offset_from_local_datetime(&local.and_hms_opt(0, 0, 0).unwrap())
    }
}

fn utc_at(value: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(value)
        .unwrap()
        .with_timezone(&Utc)
}

#[test]
fn timeline_dst_day_bounds_are_23_and_25_hours() {
    let eu = TestDst::eu_like();
    let spring = NaiveDate::from_ymd_opt(2026, 3, 29).unwrap();
    let autumn = NaiveDate::from_ymd_opt(2026, 10, 25).unwrap();
    assert_eq!(
        local_date_bounds_in(spring, &eu),
        (
            utc_at("2026-03-28T23:00:00Z"),
            utc_at("2026-03-29T22:00:00Z")
        )
    );
    assert_eq!(
        local_date_bounds_in(autumn, &eu),
        (
            utc_at("2026-10-24T22:00:00Z"),
            utc_at("2026-10-25T23:00:00Z")
        )
    );
    let (start, end) = local_date_bounds_in(spring, &eu);
    assert_eq!((end - start).num_hours(), 23);
    let (start, end) = local_date_bounds_in(autumn, &eu);
    assert_eq!((end - start).num_hours(), 25);
    // Consecutive days share their boundary.
    assert_eq!(
        local_date_bounds_in(spring.pred_opt().unwrap(), &eu).1,
        local_date_bounds_in(spring, &eu).0
    );

    let switch = TestDst::midnight_switch();
    // No local midnight on the spring day: it starts at 01:00 (+02:00).
    assert_eq!(
        local_date_bounds_in(spring, &switch).0,
        utc_at("2026-03-28T23:00:00Z")
    );
    // Midnight repeats on the autumn day: the earlier instant wins.
    assert_eq!(
        local_date_bounds_in(autumn, &switch).0,
        utc_at("2026-10-24T22:00:00Z")
    );
}

/// Hands the tracker whatever processes the test set for the next tick.
#[derive(Clone, Default)]
struct SharedProcessSource(Arc<Mutex<Vec<ProcessSnapshot>>>);

impl ProcessSource for SharedProcessSource {
    fn snapshot(&mut self) -> Vec<ProcessSnapshot> {
        self.0.lock().unwrap().clone()
    }
}

/// A timeline segment row, read back with a separate connection.
#[derive(Debug, Clone, PartialEq)]
struct Segment {
    date: String,
    start: String,
    end: String,
    seconds: i64,
    focus: Option<String>,
    active: bool,
    reason: String,
}

/// One tracker over a temp database, fed one scripted tick at a time.
struct Rig {
    db: NamedTempFile,
    processes: SharedProcessSource,
    tracker: Tracker<SharedProcessSource>,
    /// The active threshold handed to every tick; 300 s as in the app.
    threshold: Duration,
}

impl Rig {
    fn new() -> Self {
        let db = NamedTempFile::new().expect("temp db");
        let processes = SharedProcessSource::default();
        let tracker = Self::open_tracker(&db, &processes);
        Self {
            db,
            processes,
            tracker,
            threshold: Duration::from_secs(300),
        }
    }

    fn open_tracker(
        db: &NamedTempFile,
        processes: &SharedProcessSource,
    ) -> Tracker<SharedProcessSource> {
        let store = Store::open(db.path()).expect("open");
        store.migrate().expect("migrate");
        Tracker::new(store, processes.clone())
    }

    /// A new tracker on the same database, as after the app restarts.
    fn restart(&mut self) {
        self.tracker = Self::open_tracker(&self.db, &self.processes);
    }

    /// A new tracker whose store reads companies with `reader`; `backups`
    /// set runs the app's startup migration (which folds install folders).
    fn reopen_with(&mut self, reader: CompanyReader, backups: Option<&std::path::Path>) {
        let mut store = Store::open(self.db.path()).expect("open");
        store.set_company_reader(reader);
        match backups {
            Some(dir) => store
                .migrate_at_startup(dir, after(0).naive_utc())
                .expect("startup"),
            None => store.migrate().expect("migrate"),
        }
        self.tracker = Tracker::new(store, self.processes.clone());
    }

    /// The identity key of the app with this executable path.
    fn identity_of_path(&self, path: &str) -> String {
        let app_id: i64 = self
            .conn()
            .query_row(
                "SELECT id FROM apps WHERE executable_path = ?1",
                [path],
                |r| r.get(0),
            )
            .expect("app");
        self.tracker
            .store()
            .software_identity_key_for_app(app_id)
            .unwrap()
            .expect("key")
    }

    fn try_tick<Tz: TimeZone>(
        &mut self,
        now: DateTime<Tz>,
        tick: Duration,
        processes: &[ProcessSnapshot],
        focus_pid: Option<u32>,
        active: bool,
    ) -> TrackerResult<()> {
        let idle_duration = if active {
            Duration::ZERO
        } else {
            Duration::from_secs(600)
        };
        self.try_tick_with(
            now,
            tick,
            processes,
            focus_pid,
            &FakeActivitySource { idle_duration },
        )
    }

    fn try_tick_with<Tz: TimeZone, A: ActivitySource>(
        &mut self,
        now: DateTime<Tz>,
        tick: Duration,
        processes: &[ProcessSnapshot],
        focus_pid: Option<u32>,
        activity: &A,
    ) -> TrackerResult<()> {
        *self.processes.0.lock().unwrap() = processes.to_vec();
        run_tracker_tick_with_foreground(
            &mut self.tracker,
            activity,
            &FakeForegroundWindowSource { pid: focus_pid },
            now,
            tick,
            self.threshold,
        )
    }

    /// A tick whose last keyboard or mouse input was `idle` ago.
    fn tick_idle<Tz: TimeZone>(
        &mut self,
        now: DateTime<Tz>,
        tick: Duration,
        processes: &[ProcessSnapshot],
        focus_pid: Option<u32>,
        idle: Duration,
    ) {
        self.try_tick_with(
            now,
            tick,
            processes,
            focus_pid,
            &FakeActivitySource {
                idle_duration: idle,
            },
        )
        .expect("tick");
    }

    fn tick<Tz: TimeZone>(
        &mut self,
        now: DateTime<Tz>,
        tick: Duration,
        processes: &[ProcessSnapshot],
        focus_pid: Option<u32>,
        active: bool,
    ) {
        self.try_tick(now, tick, processes, focus_pid, active)
            .expect("tick");
    }

    fn conn(&self) -> rusqlite::Connection {
        rusqlite::Connection::open(self.db.path()).expect("raw open")
    }

    fn segments(&self) -> Vec<Segment> {
        self.conn()
            .prepare(
                "SELECT usage_date, start_utc, end_utc, credited_seconds, focus_identity_key, is_active, start_reason
                 FROM timeline_segments ORDER BY id",
            )
            .unwrap()
            .query_map([], |r| {
                Ok(Segment {
                    date: r.get(0)?,
                    start: r.get(1)?,
                    end: r.get(2)?,
                    seconds: r.get(3)?,
                    focus: r.get(4)?,
                    active: r.get(5)?,
                    reason: r.get(6)?,
                })
            })
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    fn identity(&self, process_name: &str) -> String {
        self.conn()
            .query_row(
                "SELECT m.identity_key FROM software_identity_members m
                 JOIN apps a ON a.id = m.app_id WHERE lower(a.process_name) = lower(?1)",
                [process_name],
                |r| r.get(0),
            )
            .expect("identity")
    }

    fn recorded_seconds(&self, date: &str) -> i64 {
        self.conn()
            .query_row(
                "SELECT recorded_seconds FROM daily_system_usage WHERE usage_date = ?1",
                [date],
                |r| r.get(0),
            )
            .expect("daily row")
    }
}

fn ms<Tz: TimeZone>(value: DateTime<Tz>) -> String {
    value
        .with_timezone(&Utc)
        .to_rfc3339_opts(SecondsFormat::Millis, false)
}

fn t0() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 6, 5, 9, 0, 0).unwrap()
}

fn after(seconds: i64) -> DateTime<Utc> {
    t0() + chrono::Duration::seconds(seconds)
}

const FIVE: Duration = Duration::from_secs(5);

fn reasons(segments: &[Segment]) -> Vec<&str> {
    segments.iter().map(|s| s.reason.as_str()).collect()
}

#[test]
fn timeline_consecutive_ticks_extend_one_segment() {
    let mut rig = Rig::new();
    for k in 0..3 {
        rig.tick(after(5 * k), FIVE, &[code_process()], Some(42), true);
    }
    assert_eq!(
        rig.segments(),
        vec![Segment {
            date: "2026-06-05".to_string(),
            start: ms(after(-5)),
            end: ms(after(10)),
            seconds: 15,
            focus: Some(rig.identity("Code.exe")),
            active: true,
            reason: "tracker_started".to_string(),
        }]
    );
}

#[test]
fn timeline_focus_change_opens_a_focus_changed_segment() {
    let mut rig = Rig::new();
    let processes = [code_process(), edge_process(100, false, true)];
    // The away tick takes back the active ticks before it (v0.5.2), so the
    // focus change that also flips activity is the return to Code.
    for (k, (pid, active)) in [(42, true), (42, true), (100, false), (42, true)]
        .into_iter()
        .enumerate()
    {
        rig.tick(after(5 * k as i64), FIVE, &processes, Some(pid), active);
    }
    let segments = rig.segments();
    let (code, edge) = (rig.identity("Code.exe"), rig.identity("msedge.exe"));
    assert_eq!(
        reasons(&segments),
        ["tracker_started", "focus_changed", "focus_changed"]
    );
    let shape: Vec<_> = segments
        .iter()
        .map(|s| (s.focus.clone(), s.active, s.seconds))
        .collect();
    assert_eq!(
        shape,
        vec![
            (Some(code.clone()), false, 10),
            (Some(edge), false, 5),
            (Some(code), true, 5),
        ]
    );
}

#[test]
fn timeline_activity_change_opens_an_activity_changed_segment() {
    let mut rig = Rig::new();
    for (k, active) in [true, false, true].into_iter().enumerate() {
        rig.tick(
            after(5 * k as i64),
            FIVE,
            &[code_process()],
            Some(42),
            active,
        );
    }
    let segments = rig.segments();
    // The away tick (last input 600 s ago) takes back the active tick before
    // it (v0.5.2), so the first segment turns inactive and is extended.
    assert_eq!(reasons(&segments), ["tracker_started", "activity_changed"]);
    let code = rig.identity("Code.exe");
    assert!(segments.iter().all(|s| s.focus.as_ref() == Some(&code)));
    assert_eq!(
        segments
            .iter()
            .map(|s| (s.active, s.seconds))
            .collect::<Vec<_>>(),
        [(false, 10), (true, 5)]
    );
}

fn windows_notepad() -> ProcessSnapshot {
    ProcessSnapshot {
        pid: 50,
        process_name: "notepad.exe".to_string(),
        executable_path: r"C:\Windows\System32\notepad.exe".to_string(),
        has_visible_window: true,
        ..Default::default()
    }
}

#[test]
fn timeline_focus_is_null_without_a_countable_foreground_app() {
    let mut rig = Rig::new();
    let processes = [
        code_process(),
        windows_notepad(),
        edge_process(101, true, false),
    ];
    // Code, then: no foreground window, a Windows process, a background
    // helper, and a PID missing from the snapshot.
    for (k, pid) in [Some(42), None, None, Some(50), Some(101), Some(999)]
        .into_iter()
        .enumerate()
    {
        rig.tick(after(5 * k as i64), FIVE, &processes, pid, true);
    }
    let segments = rig.segments();
    assert_eq!(reasons(&segments), ["tracker_started", "focus_changed"]);
    assert_eq!(segments[1].focus, None);
    assert_eq!(segments[1].seconds, 25);
}

#[test]
fn timeline_records_hidden_list_and_tray_focus() {
    let mut rig = Rig::new();
    let processes = [code_process(), tray_weixin()];
    rig.tick(after(0), FIVE, &processes, Some(42), true);
    let code = rig.identity("Code.exe");
    rig.tracker
        .store()
        .add_hidden_software_identities(std::slice::from_ref(&code))
        .expect("hide");
    rig.tick(after(5), FIVE, &processes, Some(42), true);
    rig.tick(after(10), FIVE, &processes, Some(70), true);
    let shape: Vec<_> = rig
        .segments()
        .into_iter()
        .map(|s| (s.focus, s.seconds))
        .collect();
    assert_eq!(
        shape,
        vec![(Some(code), 10), (Some(rig.identity("Weixin.exe")), 5)]
    );
}

#[test]
fn timeline_midnight_splits_segments_with_day_changed() {
    let mut rig = Rig::new();
    let zone = FixedOffset::east_opt(8 * 3600).unwrap();
    let now = zone.with_ymd_and_hms(2026, 6, 6, 0, 0, 2).unwrap();
    rig.tick(now, FIVE, &[code_process()], Some(42), true);
    let segments = rig.segments();
    let shape: Vec<_> = segments
        .iter()
        .map(|s| {
            (
                s.date.as_str(),
                s.start.as_str(),
                s.end.as_str(),
                s.seconds,
                s.reason.as_str(),
            )
        })
        .collect();
    assert_eq!(
        shape,
        vec![
            (
                "2026-06-05",
                "2026-06-05T15:59:57.000+00:00",
                "2026-06-05T16:00:00.000+00:00",
                3,
                "tracker_started"
            ),
            (
                "2026-06-06",
                "2026-06-05T16:00:00.000+00:00",
                "2026-06-05T16:00:02.000+00:00",
                2,
                "day_changed"
            ),
        ]
    );
    assert_eq!(rig.recorded_seconds("2026-06-05"), 3);
    assert_eq!(rig.recorded_seconds("2026-06-06"), 2);
}

#[test]
fn timeline_long_gaps_write_nothing_and_reopen_with_scan_gap() {
    // (seconds after the last tick, tick_duration): a wall-clock jump, an
    // overlong tick, and a sleep.
    for (jump, tick) in [(11, 5), (5, 11), (3600, 3600)] {
        let mut rig = Rig::new();
        rig.tick(after(0), FIVE, &[code_process()], Some(42), true);
        rig.tick(after(5), FIVE, &[code_process()], Some(42), true);
        let before = rig.segments();
        let gap_at = 5 + jump;
        rig.tick(
            after(gap_at),
            Duration::from_secs(tick),
            &[code_process()],
            Some(42),
            true,
        );
        assert_eq!(rig.segments(), before, "jump {jump}, tick {tick}");
        rig.tick(after(gap_at + 5), FIVE, &[code_process()], Some(42), true);
        let segments = rig.segments();
        assert_eq!(segments[0], before[0]);
        assert_eq!(reasons(&segments), ["tracker_started", "scan_gap"]);
        assert_eq!(segments[1].start, ms(after(gap_at)));
        assert_eq!(segments[1].seconds, 5);
    }
}

#[test]
fn timeline_ten_second_gap_still_extends() {
    let mut rig = Rig::new();
    rig.tick(after(0), FIVE, &[code_process()], Some(42), true);
    rig.tick(
        after(10),
        Duration::from_secs(10),
        &[code_process()],
        Some(42),
        true,
    );
    let segments = rig.segments();
    assert_eq!(reasons(&segments), ["tracker_started"]);
    assert_eq!(segments[0].seconds, 15);
}

#[test]
fn timeline_newer_break_reason_replaces_an_earlier_one() {
    let mut rig = Rig::new();
    rig.tick(after(0), FIVE, &[code_process()], Some(42), true);
    rig.tick(after(20), FIVE, &[code_process()], Some(42), true); // scan gap
    rig.tick(after(15), FIVE, &[code_process()], Some(42), true); // rollback
    rig.tick(after(20), FIVE, &[code_process()], Some(42), true);
    assert_eq!(
        reasons(&rig.segments()),
        ["tracker_started", "clock_rollback"]
    );
}

#[test]
fn timeline_first_tick_break_keeps_tracker_started() {
    let mut rig = Rig::new();
    rig.tick(
        after(0),
        Duration::from_secs(3600),
        &[code_process()],
        Some(42),
        true,
    );
    assert!(rig.segments().is_empty());
    rig.tick(after(5), FIVE, &[code_process()], Some(42), true);
    let segments = rig.segments();
    assert_eq!(reasons(&segments), ["tracker_started"]);
    assert_eq!(segments[0].seconds, 5);
    let spans = window_spans(&rig);
    assert_eq!(spans.len(), 1);
    assert_eq!(spans[0].reason, "tracker_started");
}

#[test]
fn timeline_clock_rollback_reopens_and_may_overlap() {
    let mut rig = Rig::new();
    rig.tick(after(0), FIVE, &[code_process()], Some(42), true);
    rig.tick(after(5), FIVE, &[code_process()], Some(42), true);
    rig.tick(after(4), FIVE, &[code_process()], Some(42), true);
    rig.tick(after(9), FIVE, &[code_process()], Some(42), true);
    let segments = rig.segments();
    assert_eq!(reasons(&segments), ["tracker_started", "clock_rollback"]);
    assert_eq!(segments[0].end, ms(after(5)));
    assert_eq!(segments[1].start, ms(after(4)));
    assert!(segments[1].start < segments[0].end);
    assert_eq!((segments[0].seconds, segments[1].seconds), (10, 5));
}

#[test]
fn timeline_restart_never_extends_the_previous_segment() {
    let mut rig = Rig::new();
    rig.tick(after(0), FIVE, &[code_process()], Some(42), true);
    rig.tick(after(5), FIVE, &[code_process()], Some(42), true);
    rig.restart();
    rig.tick(after(10), FIVE, &[code_process()], Some(42), true);
    let segments = rig.segments();
    assert_eq!(reasons(&segments), ["tracker_started", "tracker_started"]);
    assert_eq!((segments[0].seconds, segments[1].seconds), (10, 5));
}

/// A timeline window span row, read back with a separate connection.
#[derive(Debug, Clone, PartialEq)]
struct WindowSpan {
    date: String,
    identity: String,
    start: String,
    end: String,
    seconds: i64,
    reason: String,
}

fn window_spans(rig: &Rig) -> Vec<WindowSpan> {
    rig.conn()
        .prepare(
            "SELECT usage_date, identity_key, start_utc, end_utc, credited_seconds, start_reason
             FROM timeline_window_spans ORDER BY id",
        )
        .unwrap()
        .query_map([], |r| {
            Ok(WindowSpan {
                date: r.get(0)?,
                identity: r.get(1)?,
                start: r.get(2)?,
                end: r.get(3)?,
                seconds: r.get(4)?,
                reason: r.get(5)?,
            })
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// (identity, start, end, seconds, reason) of every window span, by id.
fn span_shape(rig: &Rig) -> Vec<(String, String, String, i64, String)> {
    window_spans(rig)
        .into_iter()
        .map(|s| (s.identity, s.start, s.end, s.seconds, s.reason))
        .collect()
}

fn span(
    identity: &str,
    start: i64,
    end: i64,
    seconds: i64,
    reason: &str,
) -> (String, String, String, i64, String) {
    (
        identity.to_string(),
        ms(after(start)),
        ms(after(end)),
        seconds,
        reason.to_string(),
    )
}

fn windowed_weixin() -> ProcessSnapshot {
    ProcessSnapshot {
        has_visible_window: true,
        ..tray_weixin()
    }
}

#[test]
fn timeline_window_span_follows_window_then_tray_then_window() {
    let mut rig = Rig::new();
    let window = [windowed_weixin()];
    let tray = [tray_weixin()];
    // Window, window, window, tray, tray, window, gone, window; the user looks
    // elsewhere (no countable foreground app) while it sits in the tray.
    let script: [(&[ProcessSnapshot], Option<u32>); 8] = [
        (&window, Some(70)),
        (&window, Some(70)),
        (&window, Some(70)),
        (&tray, None),
        (&tray, None),
        (&window, Some(70)),
        (&[], Some(70)),
        (&window, Some(70)),
    ];
    for (k, (processes, focus)) in script.into_iter().enumerate() {
        rig.tick(after(5 * k as i64), FIVE, processes, focus, true);
    }
    let weixin = rig.identity("Weixin.exe");
    assert_eq!(
        span_shape(&rig),
        vec![
            span(&weixin, -5, 10, 15, "tracker_started"),
            span(&weixin, 20, 25, 5, "window_opened"),
            span(&weixin, 30, 35, 5, "window_opened"),
        ]
    );
    let shape: Vec<_> = rig
        .segments()
        .into_iter()
        .map(|s| (s.focus, s.seconds))
        .collect();
    assert_eq!(
        shape,
        vec![
            (Some(weixin.clone()), 15),
            (None, 10),
            (Some(weixin.clone()), 5),
            (None, 5),
            (Some(weixin), 5),
        ]
    );
}

/// 运行 ⊇ 窗口 ⊇ 专注 (docs/time-naming.md): software the user is looking at has a
/// window, even when that window is not on the taskbar (a tray app's popup, a
/// full-screen streaming view). Its focused ticks count as 窗口, not 后台.
#[test]
fn a_focused_tray_app_is_credited_window_time_not_background() {
    let mut rig = Rig::new();
    let tray = [tray_weixin()];
    // In front, in front, then the user looks elsewhere while it stays in the tray.
    rig.tick(after(0), FIVE, &tray, Some(70), true);
    rig.tick(after(5), FIVE, &tray, Some(70), true);
    rig.tick(after(10), FIVE, &tray, None, true);
    let weixin = rig.identity("Weixin.exe");
    let date = rig.segments()[0].date.clone();

    // (window, background, tray): the two focused ticks are window time.
    assert_eq!(
        runtime_split(rig.db.path(), &date, "weixin"),
        (10, 5, Some(5))
    );
    // The window span covers exactly the focused stretch.
    assert_eq!(
        span_shape(&rig),
        vec![span(&weixin, -5, 5, 10, "tracker_started")]
    );
    // The promotion is redone every tick: out of focus it is back in the tray.
    let app_id: i64 = rig
        .conn()
        .query_row(
            "SELECT id FROM apps WHERE lower(process_name) = 'weixin.exe'",
            [],
            |r| r.get(0),
        )
        .expect("app id");
    assert_eq!(
        rig.tracker.runtime_status_by_app_id().get(&app_id),
        Some(&AppRuntimeStatus::Tray)
    );
    // While it is in front, the live status reads 窗口运行.
    rig.tick(after(15), FIVE, &tray, Some(70), true);
    assert_eq!(
        rig.tracker.runtime_status_by_app_id().get(&app_id),
        Some(&AppRuntimeStatus::Foreground)
    );
}

#[test]
fn a_window_span_runs_on_while_the_app_drops_to_the_tray_in_focus() {
    let mut rig = Rig::new();
    let window = [windowed_weixin()];
    let tray = [tray_weixin()];
    // Window, then tray while still in focus (a full-screen view), then window.
    for (k, processes) in [&window[..], &tray, &tray, &window].into_iter().enumerate() {
        rig.tick(after(5 * k as i64), FIVE, processes, Some(70), true);
    }
    let weixin = rig.identity("Weixin.exe");
    assert_eq!(
        span_shape(&rig),
        vec![span(&weixin, -5, 15, 20, "tracker_started")]
    );
}

fn packaged_test_app(pid: u32, version: &str) -> ProcessSnapshot {
    ProcessSnapshot {
        pid,
        process_name: "TestApp.exe".to_string(),
        executable_path: format!(
            r"C:\Program Files\WindowsApps\Test.App_{version}_x64__publisher\TestApp.exe"
        ),
        has_visible_window: true,
        ..Default::default()
    }
}

#[test]
fn timeline_window_spans_per_identity_not_per_process() {
    let mut rig = Rig::new();
    // Two apps that have a window on the first tick, so they have identities,
    // and then turn into a helper (window and all) and a windowless process.
    let notes = ProcessSnapshot {
        pid: 91,
        process_name: "Notes.exe".to_string(),
        executable_path: r"D:\Apps\Notes\Notes.exe".to_string(),
        has_visible_window: true,
        ..Default::default()
    };
    let paint = ProcessSnapshot {
        pid: 90,
        process_name: "Paint.exe".to_string(),
        executable_path: r"D:\Apps\Paint\Paint.exe".to_string(),
        has_visible_window: true,
        ..Default::default()
    };
    let shared = [
        code_process(),
        // One identity, two processes: a window and a tray icon.
        edge_process(100, false, true),
        ProcessSnapshot {
            has_tray_icon: true,
            ..edge_process(102, false, false)
        },
        edge_process(101, true, false),
        // One identity, two versions: a window and a tray icon.
        packaged_test_app(141, "1.0.0.0"),
        ProcessSnapshot {
            has_visible_window: false,
            has_tray_icon: true,
            ..packaged_test_app(142, "2.0.0.0")
        },
        windows_notepad(),
    ];
    let mut first = shared.to_vec();
    first.extend([notes.clone(), paint.clone()]);
    let mut second = shared.to_vec();
    second.extend([
        ProcessSnapshot {
            is_background_helper: true,
            ..notes
        },
        ProcessSnapshot {
            has_visible_window: false,
            ..paint
        },
    ]);
    rig.tick(after(0), FIVE, &first, Some(42), true);
    let code = rig.identity("Code.exe");
    // Hiding only affects display; the span keeps growing.
    rig.tracker
        .store()
        .add_hidden_software_identities(std::slice::from_ref(&code))
        .expect("hide");
    rig.tick(after(5), FIVE, &second, Some(42), true);

    let mut shape = span_shape(&rig);
    shape.sort();
    let mut expected = vec![
        span(&code, -5, 5, 10, "tracker_started"),
        span(&rig.identity("msedge.exe"), -5, 5, 10, "tracker_started"),
        span(&rig.identity("TestApp.exe"), -5, 5, 10, "tracker_started"),
        // A helper with a window and a windowless process get no window time.
        span(&rig.identity("Notes.exe"), -5, 0, 5, "tracker_started"),
        span(&rig.identity("Paint.exe"), -5, 0, 5, "tracker_started"),
    ];
    expected.sort();
    assert_eq!(shape, expected);
}

#[test]
fn timeline_window_spans_restart_with_tracker_started() {
    let mut rig = Rig::new();
    rig.tick(after(0), FIVE, &[code_process()], Some(42), true);
    rig.tick(after(5), FIVE, &[code_process()], Some(42), true);
    rig.restart();
    rig.tick(after(10), FIVE, &[code_process()], Some(42), true);
    let code = rig.identity("Code.exe");
    assert_eq!(
        span_shape(&rig),
        vec![
            span(&code, -5, 5, 10, "tracker_started"),
            span(&code, 5, 10, 5, "tracker_started"),
        ]
    );
}

#[test]
fn timeline_window_spans_break_on_gaps_but_not_on_focus_or_idle() {
    let mut rig = Rig::new();
    let processes = [code_process(), edge_process(100, false, true)];
    rig.tick(after(0), FIVE, &processes, Some(42), true);
    rig.tick(after(5), FIVE, &processes, Some(42), true);
    rig.tick(after(10), FIVE, &processes, Some(100), true); // focus change
    rig.tick(after(15), FIVE, &processes, Some(100), false); // goes idle
    rig.tick(after(26), FIVE, &processes, Some(100), false); // 11 s gap
    rig.tick(after(31), FIVE, &processes, Some(100), false);
    rig.tick(after(30), FIVE, &processes, Some(100), false); // rollback
    rig.tick(after(35), FIVE, &processes, Some(100), false);
    rig.tick(
        after(45),
        Duration::from_secs(10),
        &processes,
        Some(100),
        false,
    ); // exactly 10 s still extends
    let mut expected = Vec::new();
    for identity in [rig.identity("Code.exe"), rig.identity("msedge.exe")] {
        expected.push(span(&identity, -5, 15, 20, "tracker_started"));
        expected.push(span(&identity, 26, 31, 5, "scan_gap"));
        expected.push(span(&identity, 30, 45, 15, "clock_rollback"));
    }
    expected.sort_by(|a, b| (&a.1, &a.0).cmp(&(&b.1, &b.0)));
    let mut shape = span_shape(&rig);
    shape.sort_by(|a, b| (&a.1, &a.0).cmp(&(&b.1, &b.0)));
    assert_eq!(shape, expected);
}

#[test]
fn timeline_window_spans_split_at_midnight() {
    let mut rig = Rig::new();
    let zone = FixedOffset::east_opt(8 * 3600).unwrap();
    let now = zone.with_ymd_and_hms(2026, 6, 6, 0, 0, 2).unwrap();
    let processes = [code_process(), edge_process(100, false, true)];
    rig.tick(now, FIVE, &processes, Some(42), true);
    let mut shape: Vec<_> = window_spans(&rig)
        .into_iter()
        .map(|s| (s.identity, s.date, s.start, s.end, s.seconds, s.reason))
        .collect();
    shape.sort();
    let mut expected = Vec::new();
    for identity in [rig.identity("Code.exe"), rig.identity("msedge.exe")] {
        expected.push((
            identity.clone(),
            "2026-06-05".to_string(),
            "2026-06-05T15:59:57.000+00:00".to_string(),
            "2026-06-05T16:00:00.000+00:00".to_string(),
            3,
            "tracker_started".to_string(),
        ));
        expected.push((
            identity,
            "2026-06-06".to_string(),
            "2026-06-05T16:00:00.000+00:00".to_string(),
            "2026-06-05T16:00:02.000+00:00".to_string(),
            2,
            "day_changed".to_string(),
        ));
    }
    expected.sort();
    assert_eq!(shape, expected);
}

#[test]
fn timeline_sub_second_tick_moves_nothing() {
    let mut rig = Rig::new();
    let processes = [code_process(), edge_process(100, false, true)];
    rig.tick(after(0), FIVE, &processes, Some(42), true);
    // Credits 0 whole seconds and is no break: Edge's focus must not show up.
    rig.tick(
        after(0) + chrono::Duration::milliseconds(500),
        Duration::from_millis(500),
        &processes,
        Some(100),
        true,
    );
    rig.tick(
        after(5) + chrono::Duration::milliseconds(500),
        FIVE,
        &processes,
        Some(42),
        true,
    );
    let segments = rig.segments();
    assert_eq!(reasons(&segments), ["tracker_started"]);
    assert_eq!(segments[0].seconds, 10);
    let spans = window_spans(&rig);
    assert_eq!(spans.len(), 2);
    assert!(spans
        .iter()
        .all(|s| s.seconds == 10 && s.reason == "tracker_started"));
}

fn parse_ms(value: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(value)
        .unwrap()
        .with_timezone(&Utc)
}

/// `daily_system_usage.recorded_seconds` for `date`, if the row exists.
fn daily_recorded(rig: &Rig, date: &str) -> Option<i64> {
    rig.conn()
        .query_row(
            "SELECT recorded_seconds FROM daily_system_usage WHERE usage_date = ?1",
            [date],
            |r| r.get(0),
        )
        .ok()
}

fn first_heartbeat(rig: &Rig) -> DateTime<Utc> {
    let value: String = rig
        .conn()
        .query_row(
            "SELECT last_heartbeat_at FROM usage_sessions ORDER BY id LIMIT 1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    parse_ms(&value)
}

fn add_failing_trigger(rig: &Rig, name: &str, event: &str) {
    rig.conn()
        .execute_batch(&format!(
            "CREATE TRIGGER {name} {event} BEGIN SELECT RAISE(ABORT, 'injected failure'); END;"
        ))
        .unwrap();
}

/// The tick failed, and because of the injected trigger rather than anything else.
fn assert_injected_failure(result: TrackerResult<()>) {
    let error = result.expect_err("the tick should fail");
    assert!(error.to_string().contains("injected failure"), "{error}");
}

/// Everything a failed tick must leave untouched.
#[derive(Debug, PartialEq)]
struct TickWrites {
    segments: Vec<Segment>,
    spans: Vec<WindowSpan>,
    daily: Vec<(String, i64)>,
    heartbeats: Vec<String>,
}

fn tick_writes(rig: &Rig) -> TickWrites {
    let conn = rig.conn();
    let daily = conn
        .prepare("SELECT usage_date, recorded_seconds FROM daily_system_usage ORDER BY usage_date")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let heartbeats = conn
        .prepare("SELECT last_heartbeat_at FROM usage_sessions ORDER BY id")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    TickWrites {
        segments: rig.segments(),
        spans: window_spans(rig),
        daily,
        heartbeats,
    }
}

fn drop_trigger(rig: &Rig, name: &str) {
    rig.conn()
        .execute_batch(&format!("DROP TRIGGER {name};"))
        .unwrap();
}

/// Each day's segment seconds against `daily_system_usage`, over the same set of dates.
fn assert_segments_match_daily_totals(rig: &Rig) {
    let mut by_day = std::collections::BTreeMap::<String, i64>::new();
    for segment in rig.segments() {
        *by_day.entry(segment.date).or_default() += segment.seconds;
    }
    let daily: std::collections::BTreeMap<String, i64> = rig
        .conn()
        .prepare("SELECT usage_date, recorded_seconds FROM daily_system_usage WHERE recorded_seconds > 0")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(by_day, daily);
}

#[test]
fn timeline_fractional_ticks_keep_span_within_a_second_of_credit() {
    let mut rig = Rig::new();
    let start =
        Utc.with_ymd_and_hms(2026, 6, 5, 9, 59, 52).unwrap() + chrono::Duration::milliseconds(300);
    rig.tick(start, FIVE, &[code_process()], Some(42), true);
    for k in 1..=4 {
        // 09:59:57.8, 10:00:03.3, ... crosses the hour without splitting.
        rig.tick(
            start + chrono::Duration::milliseconds(5_500 * k),
            Duration::from_millis(5_500),
            &[code_process()],
            Some(42),
            true,
        );
    }
    let segments = rig.segments();
    assert_eq!(reasons(&segments), ["tracker_started"]);
    let segment = &segments[0];
    assert_eq!(Some(segment.seconds), daily_recorded(&rig, "2026-06-05"));
    let span_ms = (parse_ms(&segment.end) - parse_ms(&segment.start)).num_milliseconds();
    assert!(
        (span_ms - segment.seconds * 1000).abs() < 1000,
        "span {span_ms} ms vs {} s",
        segment.seconds
    );
}

#[test]
fn timeline_dst_segments_follow_daily_totals() {
    let eu = TestDst::eu_like();
    // (first tick in UTC, ticks, expected reasons): across local midnight
    // and across each clock change.
    let runs = [
        (
            "2026-03-28T22:59:30Z",
            12,
            &["tracker_started", "day_changed"][..],
        ),
        ("2026-03-29T00:59:30Z", 12, &["tracker_started"][..]),
        (
            "2026-10-24T21:59:30Z",
            12,
            &["tracker_started", "day_changed"][..],
        ),
        ("2026-10-25T00:59:30Z", 12, &["tracker_started"][..]),
    ];
    for (first, ticks, expected) in runs {
        let mut rig = Rig::new();
        let first = utc_at(first);
        for k in 0..ticks {
            let now = (first + chrono::Duration::seconds(5 * k)).with_timezone(&eu);
            rig.tick(now, FIVE, &[code_process()], Some(42), true);
        }
        assert_eq!(reasons(&rig.segments()), expected, "run from {first}");
        assert_segments_match_daily_totals(&rig);
    }
}

#[test]
fn timeline_failed_segment_write_rolls_back_the_whole_tick() {
    let mut rig = Rig::new();
    let processes = [code_process(), edge_process(100, false, true)];
    rig.tick(after(0), FIVE, &processes, Some(42), true);

    // An extension that fails after both window spans were extended.
    let before = tick_writes(&rig);
    add_failing_trigger(&rig, "fail_segment", "BEFORE UPDATE ON timeline_segments");
    assert_injected_failure(rig.try_tick(after(5), FIVE, &processes, Some(42), true));
    assert_eq!(tick_writes(&rig), before);
    assert_eq!(first_heartbeat(&rig), after(0));
    drop_trigger(&rig, "fail_segment");
    rig.tick(after(5), FIVE, &processes, Some(42), true);
    let segments = rig.segments();
    assert_eq!(segments.len(), 1);
    assert_eq!(segments[0].seconds, 10);
    assert!(window_spans(&rig).iter().all(|s| s.seconds == 10));

    // A new segment that fails.
    let before = tick_writes(&rig);
    add_failing_trigger(&rig, "fail_insert", "BEFORE INSERT ON timeline_segments");
    assert_injected_failure(rig.try_tick(after(10), FIVE, &processes, Some(100), true));
    assert_eq!(tick_writes(&rig), before);
    drop_trigger(&rig, "fail_insert");
    rig.tick(after(10), FIVE, &processes, Some(100), true);
    assert_eq!(
        reasons(&rig.segments()),
        ["tracker_started", "focus_changed"]
    );
    assert!(window_spans(&rig).iter().all(|s| s.seconds == 15));
}

fn plus_eight(hour: u32, minute: u32, second: u32, day: u32) -> DateTime<FixedOffset> {
    FixedOffset::east_opt(8 * 3600)
        .unwrap()
        .with_ymd_and_hms(2026, 6, day, hour, minute, second)
        .unwrap()
}

#[test]
fn timeline_failed_second_chunk_rolls_back_the_first() {
    let mut rig = Rig::new();
    rig.tick(
        plus_eight(23, 59, 58, 5),
        FIVE,
        &[code_process()],
        Some(42),
        true,
    );
    let before = tick_writes(&rig);
    add_failing_trigger(
        &rig,
        "fail_day2",
        "BEFORE INSERT ON timeline_segments WHEN NEW.start_reason = 'day_changed'",
    );
    // 2 s extend the first day's rows, the second day's window span is
    // inserted, and then the second day's segment fails.
    assert_injected_failure(rig.try_tick(
        plus_eight(0, 0, 3, 6),
        FIVE,
        &[code_process()],
        Some(42),
        true,
    ));
    assert_eq!(tick_writes(&rig), before);
    assert_eq!(daily_recorded(&rig, "2026-06-06"), None);

    // The retry must not see the rolled-back window span in the cursor.
    drop_trigger(&rig, "fail_day2");
    rig.tick(
        plus_eight(0, 0, 3, 6),
        FIVE,
        &[code_process()],
        Some(42),
        true,
    );
    let segments = rig.segments();
    assert_eq!(reasons(&segments), ["tracker_started", "day_changed"]);
    assert_eq!((segments[0].seconds, segments[1].seconds), (7, 3));
    let spans: Vec<_> = window_spans(&rig)
        .into_iter()
        .map(|s| (s.seconds, s.reason))
        .collect();
    assert_eq!(
        spans,
        vec![
            (7, "tracker_started".to_string()),
            (3, "day_changed".to_string())
        ]
    );
}

#[test]
fn timeline_failed_daily_write_leaves_no_segment() {
    let mut rig = Rig::new();
    let processes = [code_process(), edge_process(100, false, true)];
    rig.tick(plus_eight(23, 59, 58, 5), FIVE, &processes, Some(42), true);
    let before = tick_writes(&rig);
    // The second day has no row yet, so its daily total is an insert.
    add_failing_trigger(
        &rig,
        "fail_day2",
        "BEFORE INSERT ON daily_system_usage WHEN NEW.usage_date = '2026-06-06'",
    );
    // Focus moves to Edge, so the first day's 2 s open a new segment (and the
    // cursor points at it) before the second day's daily total fails.
    assert_injected_failure(rig.try_tick(
        plus_eight(0, 0, 3, 6),
        FIVE,
        &processes,
        Some(100),
        true,
    ));
    assert_eq!(tick_writes(&rig), before);

    drop_trigger(&rig, "fail_day2");
    rig.tick(plus_eight(0, 0, 3, 6), FIVE, &processes, Some(100), true);
    let segments = rig.segments();
    assert_eq!(
        reasons(&segments),
        ["tracker_started", "focus_changed", "day_changed"]
    );
    let seconds: Vec<_> = segments.iter().map(|s| s.seconds).collect();
    assert_eq!(seconds, [5, 2, 3]);
    assert_eq!(segments[0], before.segments[0]);
    // Each window span: 7 s on the first day, 3 s on the second.
    let mut spans: Vec<_> = window_spans(&rig)
        .into_iter()
        .map(|s| (s.identity, s.seconds))
        .collect();
    spans.sort();
    let (code, edge) = (rig.identity("Code.exe"), rig.identity("msedge.exe"));
    let mut expected = vec![(code.clone(), 7), (code, 3), (edge.clone(), 7), (edge, 3)];
    expected.sort();
    assert_eq!(spans, expected);
}

#[test]
fn timeline_ticks_after_shutdown_write_nothing() {
    let mut rig = Rig::new();
    rig.tick(after(0), FIVE, &[code_process()], Some(42), true);
    rig.tick(after(5), FIVE, &[code_process()], Some(42), true);
    let (segments, spans) = (rig.segments(), window_spans(&rig));
    rig.tracker.shutdown().expect("shutdown");
    rig.tick(after(10), FIVE, &[code_process()], Some(42), true);
    assert_eq!(rig.segments(), segments);
    assert_eq!(window_spans(&rig), spans);
}

#[test]
fn timeline_failed_window_span_write_rolls_back_the_whole_tick() {
    let mut rig = Rig::new();
    rig.tick(after(0), FIVE, &[code_process()], Some(42), true);

    let before = tick_writes(&rig);
    add_failing_trigger(&rig, "fail_span", "BEFORE UPDATE ON timeline_window_spans");
    assert_injected_failure(rig.try_tick(after(5), FIVE, &[code_process()], Some(42), true));
    assert_eq!(tick_writes(&rig), before);
    assert_eq!(first_heartbeat(&rig), after(0));
    drop_trigger(&rig, "fail_span");
    rig.tick(after(5), FIVE, &[code_process()], Some(42), true);
    let spans = window_spans(&rig);
    assert_eq!(spans.len(), 1);
    assert_eq!(spans[0].seconds, 10);
}

#[test]
fn timeline_failed_window_span_after_other_timeline_writes_rolls_back_the_tick() {
    let mut rig = Rig::new();
    let processes = [code_process(), edge_process(100, false, true)];
    rig.tick(plus_eight(23, 59, 58, 5), FIVE, &processes, Some(42), true);
    let before = tick_writes(&rig);
    // The first day's segment and spans are extended, and only then does the
    // second day's first window span fail.
    add_failing_trigger(
        &rig,
        "fail_day2_span",
        "BEFORE INSERT ON timeline_window_spans WHEN NEW.start_reason = 'day_changed'",
    );
    assert_injected_failure(rig.try_tick(plus_eight(0, 0, 3, 6), FIVE, &processes, Some(42), true));
    assert_eq!(tick_writes(&rig), before);

    drop_trigger(&rig, "fail_day2_span");
    rig.tick(plus_eight(0, 0, 3, 6), FIVE, &processes, Some(42), true);
    let segments = rig.segments();
    assert_eq!(reasons(&segments), ["tracker_started", "day_changed"]);
    assert_eq!((segments[0].seconds, segments[1].seconds), (7, 3));
    let mut seconds: Vec<_> = window_spans(&rig).iter().map(|s| s.seconds).collect();
    seconds.sort();
    assert_eq!(seconds, [3, 3, 7, 7]);
}

/// xorshift64: a fixed-seed sequence without adding a `rand` dependency.
struct XorShift(u64);

impl XorShift {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn below(&mut self, bound: u64) -> u64 {
        self.next() % bound
    }
}

/// Runs a mixed tick sequence from `start` in `tz`: routine 5 s ticks, focus
/// changes (including no foreground and a background helper), idle toggles, a
/// window that turns into a tray icon and back, an app exiting and reopening,
/// long gaps, clock rollbacks and 5.5 s ticks. One package runs two versions
/// at once, both windowed or one of them in the tray.
///
/// Long gaps cover most of the wall time, so they would skip any given instant.
/// Each `keep_ticking` window `[from, to)` is reached instead: a gap that would
/// jump over `from` stops there, and inside the window every break becomes a
/// routine tick.
fn run_seeded_sequence<Tz: TimeZone>(
    tz: &Tz,
    start: DateTime<Utc>,
    seed: u64,
    ticks: usize,
    keep_ticking: &[(DateTime<Utc>, DateTime<Utc>)],
) -> Rig {
    let mut rng = XorShift(seed);
    let mut rig = Rig::new();
    // Short enough that active stretches outlast it between breaks.
    rig.threshold = Duration::from_secs(20);
    let mut now = start;
    let mut focus = Some(42);
    let mut active = true;
    let mut last_input = start;
    let mut paint_windowed = true;
    let mut code_running = true;
    let focus_choices = [
        Some(42),
        Some(100),
        Some(90),
        Some(70),
        Some(101),
        Some(141),
        None,
    ];
    for _ in 0..ticks {
        let mut step = chrono::Duration::seconds(5);
        let mut tick = FIVE;
        let mut breaks = false;
        match rng.below(100) {
            0..=71 => {}
            72..=76 => focus = focus_choices[rng.below(focus_choices.len() as u64) as usize],
            77..=80 => active = !active,
            81..=83 => paint_windowed = !paint_windowed,
            84..=85 => code_running = !code_running,
            86..=88 => {
                // Sleep long enough that the run crosses local midnight.
                let gap = 3_600 + rng.below(3_601) as i64;
                step = chrono::Duration::seconds(gap);
                tick = Duration::from_secs(gap as u64);
                breaks = true;
            }
            89 => {
                step = chrono::Duration::seconds(11 + rng.below(50) as i64);
                breaks = true;
            }
            90..=91 => {
                step = -chrono::Duration::seconds(1 + rng.below(30) as i64);
                breaks = true;
            }
            _ => {
                step = chrono::Duration::milliseconds(5_500);
                tick = Duration::from_millis(5_500);
            }
        }
        if breaks
            && keep_ticking
                .iter()
                .any(|(from, to)| *from <= now && now < *to)
        {
            step = chrono::Duration::seconds(5);
            tick = FIVE;
        } else if let Some((from, _)) = keep_ticking
            .iter()
            .find(|(from, _)| now < *from && *from < now + step)
        {
            // Land on the window's start; still a gap, since `step` was long.
            step = *from - now;
            tick = step.to_std().unwrap();
        }
        now += step;
        let mut processes = vec![
            edge_process(100, false, true),
            edge_process(101, true, false),
            tray_weixin(),
            ProcessSnapshot {
                pid: 90,
                process_name: "Paint.exe".to_string(),
                executable_path: r"D:\Apps\Paint\Paint.exe".to_string(),
                has_visible_window: paint_windowed,
                has_tray_icon: !paint_windowed,
                ..Default::default()
            },
            // Two versions of one package: both windowed, or one in the tray.
            packaged_test_app(141, "1.0.0.0"),
            ProcessSnapshot {
                has_visible_window: paint_windowed,
                has_tray_icon: !paint_windowed,
                ..packaged_test_app(142, "2.0.0.0")
            },
        ];
        if code_running {
            processes.push(code_process());
        }
        // An away tick reads a last input 20.7 s before the last active tick, so a
        // departure (v0.5.2) cuts a segment inside a chunk, and may reach back
        // across a midnight or to a break.
        let idle = if active {
            last_input = now;
            Duration::ZERO
        } else {
            idle_since(now, last_input) + Duration::from_millis(20_700)
        };
        rig.tick_idle(now.with_timezone(tz), tick, &processes, focus, idle);
    }
    rig
}

fn sums_by<K: Ord>(rows: impl IntoIterator<Item = (K, i64)>) -> std::collections::BTreeMap<K, i64> {
    let mut sums = std::collections::BTreeMap::new();
    for (key, seconds) in rows {
        *sums.entry(key).or_insert(0) += seconds;
    }
    sums.retain(|_, seconds| *seconds > 0);
    sums
}

fn query_pairs<K: rusqlite::types::FromSql + Ord>(rig: &Rig, sql: &str) -> Vec<(K, i64)> {
    rig.conn()
        .prepare(sql)
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// The spec's four equalities, day by day (and identity by identity), plus:
/// every timeline row is dated on a day the daily summary has.
fn assert_timeline_matches_daily_totals(rig: &Rig) {
    let segments = rig.segments();
    let spans = window_spans(rig);

    let recorded = sums_by(segments.iter().map(|s| (s.date.clone(), s.seconds)));
    let active = sums_by(
        segments
            .iter()
            .filter(|s| s.active)
            .map(|s| (s.date.clone(), s.seconds)),
    );
    assert_eq!(
        recorded,
        sums_by(query_pairs(
            rig,
            "SELECT usage_date, recorded_seconds FROM daily_system_usage"
        )),
        "recorded"
    );
    assert_eq!(
        recorded,
        sums_by(query_pairs(
            rig,
            "SELECT usage_date, tracker_uptime_seconds FROM daily_system_usage"
        )),
        "uptime"
    );
    assert_eq!(
        active,
        sums_by(query_pairs(
            rig,
            "SELECT usage_date, active_seconds FROM daily_system_usage"
        )),
        "active"
    );

    let focus = sums_by(
        segments
            .iter()
            .filter_map(|s| Some(((s.date.clone(), s.focus.clone()?), s.seconds))),
    );
    let focus_daily = sums_by(
        rig.conn()
            .prepare(
                "SELECT usage_date, identity_key, focused_seconds FROM daily_software_focus_usage",
            )
            .unwrap()
            .query_map([], |r| {
                Ok(((r.get::<_, String>(0)?, r.get::<_, String>(1)?), r.get(2)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap(),
    );
    assert_eq!(focus, focus_daily, "focus");

    let windows = sums_by(
        spans
            .iter()
            .map(|s| ((s.date.clone(), s.identity.clone()), s.seconds)),
    );
    let windows_daily = sums_by(
        rig.conn()
            .prepare("SELECT usage_date, identity_key, foreground_seconds FROM daily_software_runtime_usage")
            .unwrap()
            .query_map([], |r| Ok(((r.get::<_, String>(0)?, r.get::<_, String>(1)?), r.get(2)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap(),
    );
    assert_eq!(windows, windows_daily, "window");
    // 运行 ⊇ 窗口 ⊇ 专注 (v0.5.1): the software in focus always has a window.
    for (key, seconds) in &focus_daily {
        assert!(
            *seconds <= windows_daily.get(key).copied().unwrap_or(0),
            "focus exceeds window for {key:?}"
        );
    }

    let days: std::collections::BTreeSet<String> = rig
        .conn()
        .prepare("SELECT usage_date FROM daily_system_usage")
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    for date in segments
        .iter()
        .map(|s| &s.date)
        .chain(spans.iter().map(|s| &s.date))
    {
        assert!(
            days.contains(date),
            "timeline row dated {date} has no daily row"
        );
    }
}

/// Guards against a generator that degenerates into routine ticks.
fn assert_every_reason_occurs(rig: &Rig) {
    // Ticks fall on whole or half seconds; only a departure's cutoff (v0.5.2) does not.
    assert!(
        rig.segments().iter().any(|s| !s.active
            && s.reason == "activity_changed"
            && !parse_ms(&s.start)
                .timestamp_subsec_millis()
                .is_multiple_of(500)),
        "no departure cut a segment"
    );
    let segment_reasons: std::collections::BTreeSet<String> =
        rig.segments().into_iter().map(|s| s.reason).collect();
    for reason in [
        "tracker_started",
        "scan_gap",
        "clock_rollback",
        "day_changed",
        "focus_changed",
        "activity_changed",
    ] {
        assert!(segment_reasons.contains(reason), "no segment {reason}");
    }
    let span_reasons: std::collections::BTreeSet<String> =
        window_spans(rig).into_iter().map(|s| s.reason).collect();
    for reason in [
        "tracker_started",
        "scan_gap",
        "clock_rollback",
        "day_changed",
        "window_opened",
    ] {
        assert!(span_reasons.contains(reason), "no window span {reason}");
    }
    // Window time came from a window that went to the tray and back, and from
    // a package with two windowed versions.
    let paint = rig.identity("Paint.exe");
    assert!(
        window_spans(rig)
            .iter()
            .any(|s| s.identity == paint && s.reason == "window_opened"),
        "Paint never reopened a window"
    );
    assert!(window_spans(rig)
        .iter()
        .any(|s| s.identity == rig.identity("TestApp.exe")));
}

/// Ten minutes of routine ticks centred on `instant`.
fn around(instant: &str) -> (DateTime<Utc>, DateTime<Utc>) {
    let instant = utc_at(instant);
    (
        instant - chrono::Duration::minutes(5),
        instant + chrono::Duration::minutes(5),
    )
}

/// A local midnight crossed by routine ticks: `date`'s rows open there. Credit
/// is split at whole seconds counted back from a possibly fractional `now`, so
/// the first row starts within a second after midnight.
fn assert_day_changed_at(rig: &Rig, date: &str, midnight: &str) {
    let midnight_utc = utc_at(midnight);
    let opens_at_midnight = |row_date: &str, reason: &str, start: &str| {
        let start = parse_ms(start);
        row_date == date
            && reason == "day_changed"
            && midnight_utc <= start
            && start < midnight_utc + chrono::Duration::seconds(1)
    };
    assert!(
        rig.segments()
            .iter()
            .any(|s| opens_at_midnight(&s.date, &s.reason, &s.start)),
        "no day_changed segment dated {date} at {midnight}"
    );
    assert!(
        window_spans(rig)
            .iter()
            .any(|s| opens_at_midnight(&s.date, &s.reason, &s.start)),
        "no day_changed window span dated {date} at {midnight}"
    );
}

#[test]
fn timeline_seeded_sequence_matches_daily_totals() {
    let zone = FixedOffset::east_opt(8 * 3600).unwrap();
    // Local midnights at 16:00 UTC.
    let midnights = ["2026-06-05T16:00:00Z", "2026-06-06T16:00:00Z"];
    let rig = run_seeded_sequence(
        &zone,
        utc_at("2026-06-05T14:30:00Z"),
        0x5eed_7172_0001,
        1_500,
        &midnights.map(around),
    );
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);
    assert_every_reason_occurs(&rig);
    assert_day_changed_at(&rig, "2026-06-06", midnights[0]);
    assert_day_changed_at(&rig, "2026-06-07", midnights[1]);
}

#[test]
fn timeline_seeded_sequence_matches_daily_totals_across_dst() {
    let eu = TestDst::eu_like();
    // 2026-10-25 is 25 hours long: it starts at 22:00 UTC (+02:00), the clocks
    // fall back at 01:00 UTC, and it ends at 23:00 UTC (+01:00).
    let (start_of_day, fall_back, end_of_day) = (
        "2026-10-24T22:00:00Z",
        "2026-10-25T01:00:00Z",
        "2026-10-25T23:00:00Z",
    );
    let rig = run_seeded_sequence(
        &eu,
        utc_at("2026-10-24T20:30:00Z"),
        0x5eed_7172_0002,
        1_500,
        &[around(start_of_day), around(fall_back), around(end_of_day)],
    );
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);
    assert_every_reason_occurs(&rig);
    assert_day_changed_at(&rig, "2026-10-25", start_of_day);
    assert_day_changed_at(&rig, "2026-10-26", end_of_day);
    // Routine ticks through the clock change: one segment spans it unsplit.
    let fall_back = utc_at(fall_back);
    assert!(
        rig.segments().iter().any(|s| s.date == "2026-10-25"
            && parse_ms(&s.start) < fall_back
            && fall_back < parse_ms(&s.end)),
        "no segment runs through the clock change"
    );
}

// v0.5.2 spec §A: 活跃 ends at the last input, not when the threshold runs out.

fn after_ms(milliseconds: i64) -> DateTime<Utc> {
    t0() + chrono::Duration::milliseconds(milliseconds)
}

/// The idle reading at `now` when the last input was at `last_input`.
fn idle_since(now: DateTime<Utc>, last_input: DateTime<Utc>) -> Duration {
    (now - last_input).to_std().unwrap_or_default()
}

fn system_active(rig: &Rig, date: &str) -> i64 {
    rig.conn()
        .query_row(
            "SELECT active_seconds FROM daily_system_usage WHERE usage_date = ?1",
            [date],
            |r| r.get(0),
        )
        .expect("daily row")
}

fn app_active(rig: &Rig, date: &str, process_name: &str) -> i64 {
    rig.conn()
        .query_row(
            "SELECT COALESCE(SUM(d.active_seconds), 0) FROM daily_app_usage d
             JOIN apps a ON a.id = d.app_id
             WHERE d.usage_date = ?1 AND lower(a.process_name) = lower(?2)",
            [date, process_name],
            |r| r.get(0),
        )
        .unwrap()
}

/// (start, end, seconds, active, reason) of every segment, by start: a
/// segment cut by a departure keeps its id and the tail gets a newer one.
fn segment_shape(rig: &Rig) -> Vec<(String, String, i64, bool, String)> {
    let mut shape: Vec<_> = rig
        .segments()
        .into_iter()
        .map(|s| (s.start, s.end, s.seconds, s.active, s.reason))
        .collect();
    shape.sort();
    shape
}

fn shaped(
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    seconds: i64,
    active: bool,
    reason: &str,
) -> (String, String, i64, bool, String) {
    (ms(start), ms(end), seconds, active, reason.to_string())
}

/// Per day and identity, the active focus segments against `daily_app_usage.active_seconds`.
fn assert_app_active_matches_timeline(rig: &Rig) {
    let timeline = sums_by(
        rig.segments()
            .into_iter()
            .filter(|s| s.active)
            .filter_map(|s| Some(((s.date, s.focus?), s.seconds))),
    );
    let daily = sums_by(
        rig.conn()
            .prepare(
                "SELECT d.usage_date, m.identity_key, d.active_seconds FROM daily_app_usage d
                 JOIN software_identity_members m ON m.app_id = d.app_id",
            )
            .unwrap()
            .query_map([], |r| {
                Ok(((r.get::<_, String>(0)?, r.get::<_, String>(1)?), r.get(2)?))
            })
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap(),
    );
    assert_eq!(timeline, daily, "app active");
}

#[test]
fn a_departure_credits_active_time_only_up_to_the_last_input() {
    let mut rig = Rig::new();
    // The last input is at 102.5 s; the tick at 405 s is the first past the 300 s threshold.
    let last_input = after_ms(102_500);
    for t in (5..=420).step_by(5) {
        let now = after(t);
        let idle = idle_since(now, last_input);
        rig.tick_idle(now, FIVE, &[code_process()], Some(42), idle);
    }
    assert_eq!(rig.recorded_seconds("2026-06-05"), 420);
    // Whole seconds: the chunk holding the last input gives back its 2.5 s as 3.
    assert_eq!(system_active(&rig, "2026-06-05"), 102);
    assert_eq!(app_active(&rig, "2026-06-05", "Code.exe"), 102);
    assert_eq!(
        segment_shape(&rig),
        vec![
            shaped(after(0), last_input, 102, true, "tracker_started"),
            shaped(last_input, after(420), 318, false, "activity_changed"),
        ]
    );
    assert!(rig
        .segments()
        .iter()
        .all(|s| s.focus.as_deref() == Some(rig.identity("Code.exe").as_str())));
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);
}

#[test]
fn a_pause_shorter_than_the_threshold_stays_active() {
    let mut rig = Rig::new();
    // Input at 0 s, a 297 s pause (idle reaches 295 s at a tick), input at 297 s,
    // then away: only the time after the second input is taken back.
    let second_input = after(297);
    for t in (5..=610).step_by(5) {
        let now = after(t);
        let idle = if now < second_input {
            idle_since(now, after(0))
        } else {
            idle_since(now, second_input)
        };
        rig.tick_idle(now, FIVE, &[code_process()], Some(42), idle);
    }
    assert_eq!(rig.recorded_seconds("2026-06-05"), 610);
    assert_eq!(system_active(&rig, "2026-06-05"), 297);
    assert_eq!(app_active(&rig, "2026-06-05", "Code.exe"), 297);
    assert_eq!(
        segment_shape(&rig),
        vec![
            shaped(after(0), second_input, 297, true, "tracker_started"),
            shaped(second_input, after(610), 313, false, "activity_changed"),
        ]
    );
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);
}

#[test]
fn a_departure_across_midnight_takes_back_from_both_days() {
    let mut rig = Rig::new();
    let base = Utc.with_ymd_and_hms(2026, 6, 5, 23, 55, 2).unwrap();
    let at = |t: i64| base + chrono::Duration::seconds(t);
    let last_input = Utc.with_ymd_and_hms(2026, 6, 5, 23, 58, 0).unwrap();
    let midnight = Utc.with_ymd_and_hms(2026, 6, 6, 0, 0, 0).unwrap();
    // The tick at 00:00:02 is split 3 s + 2 s; the first away tick is at 00:03:02.
    for t in (5..=485).step_by(5) {
        let idle = idle_since(at(t), last_input);
        rig.tick_idle(at(t), FIVE, &[code_process()], Some(42), idle);
    }
    assert_eq!(rig.recorded_seconds("2026-06-05"), 298);
    assert_eq!(rig.recorded_seconds("2026-06-06"), 187);
    assert_eq!(system_active(&rig, "2026-06-05"), 178);
    assert_eq!(system_active(&rig, "2026-06-06"), 0);
    assert_eq!(app_active(&rig, "2026-06-05", "Code.exe"), 178);
    assert_eq!(app_active(&rig, "2026-06-06", "Code.exe"), 0);
    let mut dates: Vec<_> = rig
        .segments()
        .into_iter()
        .map(|s| (s.start, s.date))
        .collect();
    dates.sort();
    assert_eq!(
        dates.into_iter().map(|(_, date)| date).collect::<Vec<_>>(),
        ["2026-06-05", "2026-06-05", "2026-06-06"]
    );
    assert_eq!(
        segment_shape(&rig),
        vec![
            shaped(at(0), last_input, 178, true, "tracker_started"),
            shaped(last_input, midnight, 120, false, "activity_changed"),
            shaped(midnight, at(485), 187, false, "day_changed"),
        ]
    );
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);
}

#[test]
fn a_scan_break_inside_the_journal_window_takes_nothing_back() {
    let last_input = after(50);
    let idle_at = |t: i64| idle_since(after(t), last_input);

    // Asleep from 100 s to 410 s, waking up away: the sleep cleared the journal.
    let mut rig = Rig::new();
    for t in (5..=100).step_by(5) {
        rig.tick_idle(after(t), FIVE, &[code_process()], Some(42), idle_at(t));
    }
    rig.tick_idle(
        after(410),
        Duration::from_secs(310),
        &[code_process()],
        Some(42),
        idle_at(410),
    );
    for t in [415, 420] {
        rig.tick_idle(after(t), FIVE, &[code_process()], Some(42), idle_at(t));
    }
    assert_eq!(system_active(&rig, "2026-06-05"), 100);
    assert_eq!(app_active(&rig, "2026-06-05", "Code.exe"), 100);
    assert_eq!(
        segment_shape(&rig),
        vec![
            shaped(after(0), after(100), 100, true, "tracker_started"),
            shaped(after(410), after(420), 10, false, "scan_gap"),
        ]
    );
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);

    // A 20 s gap, then active ticks until the threshold runs out at 355 s: the
    // last input is before the gap, so only the ticks after it are taken back.
    let mut rig = Rig::new();
    for t in (5..=100).step_by(5) {
        rig.tick_idle(after(t), FIVE, &[code_process()], Some(42), idle_at(t));
    }
    for t in (120..=355).step_by(5) {
        rig.tick_idle(after(t), FIVE, &[code_process()], Some(42), idle_at(t));
    }
    assert_eq!(system_active(&rig, "2026-06-05"), 100);
    assert_eq!(app_active(&rig, "2026-06-05", "Code.exe"), 100);
    assert_eq!(
        segment_shape(&rig),
        vec![
            shaped(after(0), after(100), 100, true, "tracker_started"),
            shaped(after(120), after(355), 235, false, "scan_gap"),
        ]
    );
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);
}

#[test]
fn a_failed_departure_rolls_back_the_whole_tick_and_retries() {
    let mut rig = Rig::new();
    let last_input = after(100);
    let idle_at = |t: i64| idle_since(after(t), last_input);
    for t in (5..=400).step_by(5) {
        rig.tick_idle(after(t), FIVE, &[code_process()], Some(42), idle_at(t));
    }
    let before = (tick_writes(&rig), system_active(&rig, "2026-06-05"));
    // The cutoff falls inside the only segment, so the departure inserts its
    // tail after taking back the daily counters.
    add_failing_trigger(&rig, "fail_take_back", "BEFORE INSERT ON timeline_segments");
    assert_injected_failure(rig.try_tick_with(
        after(405),
        FIVE,
        &[code_process()],
        Some(42),
        &FakeActivitySource {
            idle_duration: idle_at(405),
        },
    ));
    assert_eq!(
        (tick_writes(&rig), system_active(&rig, "2026-06-05")),
        before
    );
    drop_trigger(&rig, "fail_take_back");
    rig.tick_idle(after(406), FIVE, &[code_process()], Some(42), idle_at(406));
    assert_eq!(system_active(&rig, "2026-06-05"), 100);
    assert_eq!(app_active(&rig, "2026-06-05", "Code.exe"), 100);
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);
}

// v0.5.2 spec §B: a locked session is never active.

struct LockableActivity {
    idle: Duration,
    locked: bool,
}

impl ActivitySource for LockableActivity {
    fn idle_duration(&self) -> Duration {
        self.idle
    }

    fn is_locked(&self) -> bool {
        self.locked
    }
}

fn foreground_seconds(rig: &Rig, date: &str, process_name: &str) -> i64 {
    rig.conn()
        .query_row(
            "SELECT foreground_seconds FROM daily_software_runtime_usage
             WHERE usage_date = ?1 AND identity_key = ?2",
            [date, rig.identity(process_name).as_str()],
            |r| r.get(0),
        )
        .unwrap()
}

#[test]
fn locked_ticks_are_inactive() {
    let mut rig = Rig::new();
    // Input just now, but the session is locked: 运行, 窗口 and 专注 go on, 活跃 does not.
    for t in (5..=30).step_by(5) {
        rig.try_tick_with(
            after(t),
            FIVE,
            &[code_process()],
            Some(42),
            &LockableActivity {
                idle: Duration::ZERO,
                locked: true,
            },
        )
        .expect("tick");
    }
    assert_eq!(rig.recorded_seconds("2026-06-05"), 30);
    assert_eq!(system_active(&rig, "2026-06-05"), 0);
    assert_eq!(app_active(&rig, "2026-06-05", "Code.exe"), 0);
    assert_eq!(foreground_seconds(&rig, "2026-06-05", "Code.exe"), 30);
    assert_eq!(
        segment_shape(&rig),
        vec![shaped(after(0), after(30), 30, false, "tracker_started")]
    );
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);
}

#[test]
fn locking_after_activity_takes_back_from_the_last_input() {
    let mut rig = Rig::new();
    // The last input (Win+L) is at 60 s; the lock is seen from the tick at 105 s,
    // long before the idle threshold would run out.
    let last_input = after(60);
    for t in (5..=120).step_by(5) {
        rig.try_tick_with(
            after(t),
            FIVE,
            &[code_process()],
            Some(42),
            &LockableActivity {
                idle: idle_since(after(t), last_input),
                locked: t >= 105,
            },
        )
        .expect("tick");
    }
    assert_eq!(rig.recorded_seconds("2026-06-05"), 120);
    assert_eq!(system_active(&rig, "2026-06-05"), 60);
    assert_eq!(app_active(&rig, "2026-06-05", "Code.exe"), 60);
    assert_eq!(foreground_seconds(&rig, "2026-06-05", "Code.exe"), 120);
    assert_eq!(
        segment_shape(&rig),
        vec![
            shaped(after(0), last_input, 60, true, "tracker_started"),
            shaped(last_input, after(120), 60, false, "activity_changed"),
        ]
    );
    assert_timeline_matches_daily_totals(&rig);
    assert_app_active_matches_timeline(&rig);
}

const SW_OLD: &str = r"E:\software\SolidWorks\MAIN\SOLIDWORKS\SLDWORKS.exe";
const SW_NEW: &str = r"D:\Program Files\SOLIDWORKS Corp\SOLIDWORKS\SLDWORKS.exe";

fn solidworks(pid: u32, path: &str) -> ProcessSnapshot {
    ProcessSnapshot {
        pid,
        process_name: "SLDWORKS.exe".to_string(),
        executable_path: path.to_string(),
        has_visible_window: true,
        ..Default::default()
    }
}

fn company_reader(pairs: &[(&'static str, &'static str)]) -> CompanyReader {
    let pairs = pairs.to_vec();
    Box::new(move |path: &str| {
        pairs
            .iter()
            .find(|(known, _)| known.eq_ignore_ascii_case(path))
            .map(|(_, company)| company.to_string())
    })
}

/// 窗口 ≤ 记录 and 窗口 + 后台 ≤ 记录 for every identity and day: two
/// install folders that ran at once must not add up past the day.
fn assert_runtime_within_recorded(rig: &Rig) {
    let rows: Vec<(String, String, i64, i64, i64)> = rig
        .conn()
        .prepare(
            "SELECT r.usage_date, r.identity_key, r.foreground_seconds, r.background_seconds,
                    d.recorded_seconds
             FROM daily_software_runtime_usage r
             JOIN daily_system_usage d ON d.usage_date = r.usage_date",
        )
        .unwrap()
        .query_map([], |r| {
            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
        })
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert!(!rows.is_empty());
    for (date, key, window, background, recorded) in rows {
        assert!(
            window <= recorded,
            "{date} {key}: 窗口 {window} > 记录 {recorded}"
        );
        assert!(
            window + background <= recorded,
            "{date} {key}: 窗口 {window} + 后台 {background} > 记录 {recorded}"
        );
    }
}

fn identity_count(rig: &Rig) -> i64 {
    rig.conn()
        .query_row("SELECT COUNT(*) FROM software_identities", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn startup_fold_of_two_install_folders_keeps_the_timeline_equalities() {
    let mut rig = Rig::new();
    // Before v0.5.2 the two folders were two identities.
    rig.reopen_with(
        company_reader(&[(SW_OLD, "Old vendor"), (SW_NEW, "New vendor")]),
        None,
    );
    for t in (0..60).step_by(5) {
        rig.tick(after(t), FIVE, &[solidworks(1, SW_OLD)], Some(1), true);
    }
    let both = [solidworks(1, SW_OLD), solidworks(2, SW_NEW)];
    for t in (60..120).step_by(5) {
        rig.tick(after(t), FIVE, &both, Some(2), true);
    }
    for t in (120..150).step_by(5) {
        rig.tick(after(t), FIVE, &both, Some(1), true);
    }
    let old_key = rig.identity_of_path(SW_OLD);
    assert_ne!(old_key, rig.identity_of_path(SW_NEW));
    assert_timeline_matches_daily_totals(&rig);
    assert_runtime_within_recorded(&rig);
    // The D: identity is the newer one, though its key sorts first.
    rig.conn()
        .execute(
            "UPDATE software_identities SET created_at = '2026-01-01 00:00:00' WHERE identity_key = ?1",
            [&old_key],
        )
        .unwrap();

    let backups = tempfile::TempDir::new().unwrap();
    rig.reopen_with(
        company_reader(&[(SW_OLD, "SolidWorks Corp"), (SW_NEW, "solidworks corp")]),
        Some(backups.path()),
    );
    assert_eq!(identity_count(&rig), 1);
    assert_eq!(rig.identity_of_path(SW_NEW), old_key);
    assert_timeline_matches_daily_totals(&rig);
    assert_runtime_within_recorded(&rig);
    assert_eq!(std::fs::read_dir(backups.path()).unwrap().count(), 1);

    // Tracking goes on into the one identity.
    for t in (150..180).step_by(5) {
        rig.tick(after(t), FIVE, &both, Some(2), true);
    }
    assert_eq!(identity_count(&rig), 1);
    assert_timeline_matches_daily_totals(&rig);
    assert_runtime_within_recorded(&rig);
}

#[test]
fn a_new_install_folder_seen_while_tracking_credits_the_existing_identity() {
    let mut rig = Rig::new();
    rig.reopen_with(
        company_reader(&[(SW_OLD, "SolidWorks Corp"), (SW_NEW, "SolidWorks Corp")]),
        None,
    );
    for t in (0..30).step_by(5) {
        rig.tick(after(t), FIVE, &[solidworks(1, SW_OLD)], Some(1), true);
    }
    for t in (30..60).step_by(5) {
        rig.tick(
            after(t),
            FIVE,
            &[solidworks(1, SW_OLD), solidworks(2, SW_NEW)],
            Some(2),
            true,
        );
    }
    let key = rig.identity_of_path(SW_OLD);
    assert_eq!(rig.identity_of_path(SW_NEW), key);
    assert_eq!(identity_count(&rig), 1);
    let other_rows: i64 = rig
        .conn()
        .query_row(
            "SELECT (SELECT COUNT(*) FROM daily_software_runtime_usage WHERE identity_key <> ?1)
                  + (SELECT COUNT(*) FROM daily_software_focus_usage WHERE identity_key <> ?1)
                  + (SELECT COUNT(*) FROM timeline_window_spans WHERE identity_key <> ?1)",
            [&key],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(other_rows, 0);
    assert_timeline_matches_daily_totals(&rig);
}
