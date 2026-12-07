//! The overview and the 软件 page keep the sessions they have read in memory and read only new and
//! still-open rows on the next call. Their answers must stay the same as a fresh connection's at every step.
use chrono::{DateTime, Duration, TimeZone, Utc};
use global_software_timer_lib::storage::Store;
use std::collections::HashMap;
use std::path::Path;
use tempfile::NamedTempFile;

fn day_start() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 5, 29, 0, 0, 0).unwrap()
}

/// What the two pages show, as text (the software-page rows have no `PartialEq`).
fn answers(store: &Store, now: DateTime<Utc>) -> (String, String) {
    let start = day_start();
    let overview = store
        .app_usage_summary_for_date(start, now, start.date_naive())
        .expect("overview");
    let past_day = store
        .app_usage_summary_for_past_day(
            start - Duration::days(1),
            start,
            (start - Duration::days(1)).date_naive(),
        )
        .expect("past day");
    let software = store
        .software_page_rows(start, now, start.date_naive(), &HashMap::new())
        .expect("software page");
    (
        format!("{overview:?}\n{past_day:?}"),
        format!("{software:?}"),
    )
}

fn assert_like_fresh(reader: &Store, path: &Path, now: DateTime<Utc>, step: &str) {
    let fresh = Store::open_read_only(path).expect("fresh reader");
    assert_eq!(answers(reader, now), answers(&fresh, now), "{step}");
}

fn app(store: &Store, process: &str, name: &str) -> i64 {
    store
        .upsert_app(
            process,
            &format!(r"C:\Program Files\{name}\{process}"),
            name,
        )
        .expect("app")
        .id
}

#[test]
fn a_long_lived_reader_follows_new_heartbeats_closed_and_recovered_sessions() {
    let db_file = NamedTempFile::new().expect("temp db");
    let writer = Store::open(db_file.path()).expect("open store");
    writer.migrate().expect("migrate");
    let reader = Store::open_read_only(db_file.path()).expect("reader");
    let at = |minutes: i64| day_start() + Duration::minutes(minutes);

    let code = app(&writer, "Code.exe", "Visual Studio Code");
    let word = app(&writer, "WINWORD.EXE", "Microsoft Word");
    let old = writer.start_session(code, at(-90)).unwrap();
    writer
        .close_session(old, at(-30), "process_closed", false)
        .unwrap();
    let across_midnight = writer.start_session(word, at(-20)).unwrap();
    writer.heartbeat_session(across_midnight, at(10)).unwrap();
    assert_like_fresh(&reader, db_file.path(), at(10), "first read");

    writer.heartbeat_session(across_midnight, at(40)).unwrap();
    let overlapping = writer.start_session(code, at(20)).unwrap();
    writer.heartbeat_session(overlapping, at(40)).unwrap();
    assert_like_fresh(
        &reader,
        db_file.path(),
        at(40),
        "heartbeats and a new session",
    );

    writer
        .close_session(across_midnight, at(50), "process_closed", false)
        .unwrap();
    writer
        .close_session(overlapping, at(45), "process_closed", false)
        .unwrap();
    let excel = app(&writer, "EXCEL.EXE", "Microsoft Excel");
    let fresh_app = writer.start_session(excel, at(55)).unwrap();
    writer.heartbeat_session(fresh_app, at(60)).unwrap();
    let again = writer.start_session(code, at(46)).unwrap();
    writer
        .close_session(again, at(58), "process_closed", false)
        .unwrap();
    assert_like_fresh(
        &reader,
        db_file.path(),
        at(60),
        "closed sessions and a new app",
    );

    writer.recover_open_sessions().unwrap();
    assert_like_fresh(&reader, db_file.path(), at(70), "open sessions recovered");
}

#[test]
fn a_session_written_and_rolled_back_on_the_same_connection_leaves_no_trace() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open store");
    store.migrate().expect("migrate");
    let at = |minutes: i64| day_start() + Duration::minutes(minutes);
    let code = app(&store, "Code.exe", "Visual Studio Code");
    let kept = store.start_session(code, at(0)).unwrap();
    store
        .close_session(kept, at(10), "process_closed", false)
        .unwrap();
    assert_like_fresh(&store, db_file.path(), at(30), "before");

    {
        let savepoint = store.savepoint().unwrap();
        let phantom = store.start_session(code, at(12)).unwrap();
        store
            .close_session(phantom, at(20), "process_closed", false)
            .unwrap();
        let open_phantom = store.start_session(code, at(21)).unwrap();
        store.heartbeat_session(open_phantom, at(25)).unwrap();
        // Read while the rows exist, then let the savepoint roll them back.
        answers(&store, at(30));
        drop(savepoint);
    }
    assert_like_fresh(&store, db_file.path(), at(30), "after the rollback");

    let later = store.start_session(code, at(40)).unwrap();
    store
        .close_session(later, at(45), "process_closed", false)
        .unwrap();
    assert_like_fresh(
        &store,
        db_file.path(),
        at(50),
        "a new session reuses the rolled-back id",
    );
}

#[test]
fn a_session_whose_app_row_is_missing_is_left_out_of_the_overview() {
    let db_file = NamedTempFile::new().expect("temp db");
    let store = Store::open(db_file.path()).expect("open store");
    store.migrate().expect("migrate");
    let at = |minutes: i64| day_start() + Duration::minutes(minutes);
    let code = app(&store, "Code.exe", "Visual Studio Code");
    let word = app(&store, "WINWORD.EXE", "Microsoft Word");
    let kept = store.start_session(code, at(0)).unwrap();
    store
        .close_session(kept, at(10), "process_closed", false)
        .unwrap();
    let orphan = store.start_session(word, at(0)).unwrap();
    store
        .close_session(orphan, at(10), "process_closed", false)
        .unwrap();
    drop(store);
    // A hand-edited backup could hold such a row; GST itself keeps foreign keys on.
    let raw = rusqlite::Connection::open(db_file.path()).unwrap();
    raw.execute_batch("PRAGMA foreign_keys = OFF;").unwrap();
    raw.execute("DELETE FROM apps WHERE id = ?1", [word])
        .unwrap();
    drop(raw);

    let reader = Store::open_read_only(db_file.path()).expect("reader");
    let start = day_start();
    let rows = reader
        .app_usage_summary_for_date(start, at(30), start.date_naive())
        .expect("the overview still answers");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].display_name, "Visual Studio Code");
}
