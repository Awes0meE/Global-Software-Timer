//! v0.5.1: why GST stopped is written to the local `run_events` log, and a
//! window that disappears without an explicit exit does not stop tracking.

use global_software_timer_lib::app_state::{
    exit_reason_for, note_window_lost, prevents_exit, rebuild_allowed, request_exit,
    resume_tracker, shutdown_tracker, take_requested_exit, AppState, ExitReason,
    WINDOW_REBUILD_SPACING,
};
use std::time::{Duration, Instant};

fn payloads(db: &std::path::Path, kind: &str) -> Vec<Option<String>> {
    let conn = rusqlite::Connection::open(db).unwrap();
    let mut statement = conn
        .prepare("SELECT payload_json FROM run_events WHERE event_kind = ?1 ORDER BY id")
        .unwrap();
    let rows = statement
        .query_map([kind], |row| row.get(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    rows
}

#[test]
fn stopping_the_tracker_records_why_once() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("gst.sqlite3");
    let state = AppState::new(db.clone()).unwrap();

    shutdown_tracker(&state.tracker, ExitReason::TrayQuit);
    // The update path stops the tracker before the app's own exit runs it again.
    shutdown_tracker(&state.tracker, ExitReason::Other);

    assert_eq!(
        payloads(&db, "tracker_stopped"),
        vec![Some(r#"{"reason":"tray_quit"}"#.to_string())]
    );
}

#[test]
fn only_a_window_going_away_by_itself_is_refused() {
    // Tauri asks with no code when the last window was destroyed; `exit_app`,
    // a restart and the updater's own exit always carry one.
    assert!(prevents_exit(None));
    assert!(!prevents_exit(Some(0)));
    assert!(!prevents_exit(Some(i32::MAX)));
}

#[test]
fn a_requested_reason_is_read_once() {
    request_exit(ExitReason::CloseWindow);
    assert_eq!(take_requested_exit(), Some(ExitReason::CloseWindow));
    assert_eq!(take_requested_exit(), None);
}

#[test]
fn an_update_that_could_not_start_records_that_recording_went_on() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("gst.sqlite3");
    let state = AppState::new(db.clone()).unwrap();

    shutdown_tracker(&state.tracker, ExitReason::Update);
    resume_tracker(&state.tracker, "update_failed");
    // Nothing to undo when the tracker never stopped.
    resume_tracker(&state.tracker, "update_failed");
    shutdown_tracker(&state.tracker, ExitReason::TrayQuit);

    assert_eq!(
        payloads(&db, "tracker_stopped"),
        vec![
            Some(r#"{"reason":"update"}"#.to_string()),
            Some(r#"{"reason":"tray_quit"}"#.to_string()),
        ]
    );
    assert_eq!(
        payloads(&db, "tracker_started"),
        vec![Some(r#"{"reason":"update_failed"}"#.to_string())]
    );
}

#[test]
fn a_window_that_keeps_going_away_is_not_rebuilt_in_a_loop() {
    let now = Instant::now();
    assert!(rebuild_allowed(None, now));
    assert!(!rebuild_allowed(Some(now), now + Duration::from_secs(1)));
    assert!(rebuild_allowed(Some(now), now + WINDOW_REBUILD_SPACING));
}

#[test]
fn an_exit_nobody_asked_for_is_recorded_as_other() {
    // `app.exit` from one of GST's own paths names itself; anything else that ends
    // the event loop (Windows ending the session, for one) is `other`.
    assert_eq!(exit_reason_for(None), ExitReason::Other);
    assert_eq!(
        exit_reason_for(Some(ExitReason::Restore)),
        ExitReason::Restore
    );
}

#[test]
fn a_lost_window_is_recorded_and_tracking_goes_on() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("gst.sqlite3");
    let state = AppState::new(db.clone()).unwrap();

    note_window_lost(&state.tracker);

    assert_eq!(payloads(&db, "window_lost"), vec![None]);
    assert!(payloads(&db, "tracker_stopped").is_empty());
    let tracker = state.tracker.lock().unwrap();
    assert!(!tracker.is_stopped());
}
