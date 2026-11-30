// Builds one synthetic upgrade-matrix sample with the code of the checkout it
// is copied into: that version's own Store::open/migrate/recover start-up, its
// own tracker ticks and its own settings/list writes. The data is made up
// (fake processes, fixed dates); no real database is read.
//
// make-sample.ps1 copies this file to <checkout>/src-tauri/tests/ and the
// matching adapter to <checkout>/src-tauri/tests/upgrade_sample/adapter.rs,
// then runs `cargo test --test make_upgrade_sample`. Inputs (environment):
//   GST_SAMPLE_OUT       the .sqlite3 file to write; an existing file is
//                        continued (the chained sample) instead of created
//   GST_SAMPLE_DAY1/2    the two local dates to record (YYYY-MM-DD), or
//                        `next`: the two days after the file's last recorded day
//   GST_SAMPLE_SETTINGS  `key=value;key=value` rows this version's settings
//                        page could have written
//   GST_SAMPLE_BACKUPS   folder for the copy a v0.4.5+ start-up cleanup makes
//   GST_SAMPLE_START_ONLY  `1`: run the start-up only, record nothing

use chrono::{DateTime, Local, NaiveDate, TimeZone};
use global_software_timer_lib::activity::ActivitySource;
use global_software_timer_lib::foreground::ForegroundWindowSource;
use global_software_timer_lib::process_source::{ProcessSnapshot, ProcessSource};
use global_software_timer_lib::storage::Store;
use global_software_timer_lib::tracker::Tracker;
use std::path::{Path, PathBuf};
use std::time::Duration;

#[allow(dead_code)]
enum Kind {
    Window,
    Helper,
    Tray,
    Background,
}

struct FakeSource {
    snapshots: Vec<ProcessSnapshot>,
}

impl ProcessSource for FakeSource {
    fn snapshot(&mut self) -> Vec<ProcessSnapshot> {
        self.snapshots.clone()
    }
}

struct Activity {
    idle: Duration,
}

impl ActivitySource for Activity {
    fn idle_duration(&self) -> Duration {
        self.idle
    }
}

struct Foreground {
    pid: Option<u32>,
}

impl ForegroundWindowSource for Foreground {
    fn foreground_pid(&self) -> Option<u32> {
        self.pid
    }
}

include!("upgrade_sample/adapter.rs");

const CODE_PID: u32 = 101;
const EDGE_PID: u32 = 102;
const TICK: Duration = Duration::from_secs(5);
const ACTIVE_THRESHOLD: Duration = Duration::from_secs(300);

fn processes() -> Vec<ProcessSnapshot> {
    vec![
        snapshot(
            CODE_PID,
            None,
            "Code.exe",
            r"C:\Users\sample\AppData\Local\Programs\Microsoft VS Code\Code.exe",
            Kind::Window,
        ),
        snapshot(
            EDGE_PID,
            None,
            "msedge.exe",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            Kind::Window,
        ),
        snapshot(
            103,
            Some(EDGE_PID),
            "msedge.exe",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            Kind::Helper,
        ),
        snapshot(
            104,
            None,
            "TrayNote.exe",
            r"C:\Program Files\TrayNote\TrayNote.exe",
            Kind::Tray,
        ),
        snapshot(
            105,
            None,
            "SyncAgent.exe",
            r"C:\Program Files\SyncAgent\SyncAgent.exe",
            Kind::Background,
        ),
    ]
}

fn env_date(name: &str, db: &Path, offset: u64) -> NaiveDate {
    let value = std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"));
    if value != "next" {
        return NaiveDate::parse_from_str(&value, "%Y-%m-%d").expect("YYYY-MM-DD");
    }
    let conn = rusqlite::Connection::open(db).expect("read the last day");
    let last: String = conn
        .query_row("SELECT max(usage_date) FROM daily_system_usage", [], |row| {
            row.get(0)
        })
        .expect("a recorded day to continue after");
    NaiveDate::parse_from_str(&last, "%Y-%m-%d").expect("usage date") + chrono::Days::new(offset)
}

fn at(date: NaiveDate, hour: u32, minute: u32, second: u32) -> DateTime<Local> {
    Local
        .from_local_datetime(&date.and_hms_opt(hour, minute, second).expect("time"))
        .earliest()
        .expect("local time")
}

/// What the app does at every start: (v0.4.5+ cleanup), open, migrate, recover.
fn start(db: &Path, backups: &Path) -> Tracker<FakeSource> {
    before_start(db, backups);
    let store = Store::open(db).expect("open");
    store.migrate().expect("migrate");
    store.recover_open_sessions().expect("recover");
    Tracker::new(
        store,
        FakeSource {
            snapshots: processes(),
        },
    )
}

fn identity_key(db: &Path, process_name: &str) -> Option<String> {
    let conn = rusqlite::Connection::open(db).expect("read identities");
    conn.query_row(
        "SELECT identity_key FROM software_identities WHERE lower(process_name) = lower(?1) ORDER BY identity_key LIMIT 1",
        [process_name],
        |row| row.get(0),
    )
    .ok()
}

fn pause() {
    // Versions before v0.1.4 time sessions with the wall clock.
    if SESSIONS_USE_WALL_CLOCK {
        std::thread::sleep(Duration::from_millis(1100));
    }
}

#[test]
fn make_upgrade_sample() {
    let db = PathBuf::from(std::env::var("GST_SAMPLE_OUT").expect("GST_SAMPLE_OUT"));
    let backups = PathBuf::from(std::env::var("GST_SAMPLE_BACKUPS").expect("GST_SAMPLE_BACKUPS"));
    let day1 = env_date("GST_SAMPLE_DAY1", &db, 1);
    let day2 = env_date("GST_SAMPLE_DAY2", &db, 2);
    let settings = std::env::var("GST_SAMPLE_SETTINGS").unwrap_or_default();
    if std::env::var("GST_SAMPLE_START_ONLY").is_ok_and(|value| value == "1") {
        // A version that could not record into this file: only its start-up ran.
        drop(start(&db, &backups));
        println!("started {} without recording ({})", db.display(), ERA);
        return;
    }

    let active = Activity {
        idle: Duration::from_secs(2),
    };
    let idle = Activity {
        idle: Duration::from_secs(3600),
    };
    let code = Foreground {
        pid: Some(CODE_PID),
    };
    let edge = Foreground {
        pid: Some(EDGE_PID),
    };

    // Day 1: a short active stretch in Code, idle, then Edge; a clean exit.
    let mut tracker = start(&db, &backups);
    for (second, foreground, activity) in [
        (0, &code, &active),
        (5, &code, &active),
        (10, &code, &idle),
        (15, &edge, &active),
    ] {
        tick(&mut tracker, foreground, activity, at(day1, 12, 0, second));
        pause();
    }
    for pair in settings.split(';').filter(|pair| !pair.is_empty()) {
        let (key, value) = pair.split_once('=').expect("key=value");
        tracker
            .store()
            .set_setting_value(key, value)
            .expect("setting");
    }
    // Before v0.1.5 a windowless tray app is not tracked, so Edge is hidden instead.
    if let (Some(focused), Some(hidden)) = (
        identity_key(&db, "Code.exe"),
        identity_key(&db, "TrayNote.exe").or_else(|| identity_key(&db, "msedge.exe")),
    ) {
        mark_lists(tracker.store(), &focused, &hidden);
    }
    shutdown(&mut tracker);
    drop(tracker);

    // Day 2: Code in front, then the process is killed (sessions stay open).
    let mut tracker = start(&db, &backups);
    for second in [0, 5, 10] {
        tick(&mut tracker, &code, &active, at(day2, 9, 30, second));
        pause();
    }
    drop(tracker);

    let wal = PathBuf::from(format!("{}-wal", db.display()));
    assert!(
        !wal.exists() || std::fs::metadata(&wal).expect("wal").len() == 0,
        "the last connection must checkpoint the WAL into the file"
    );
    println!("wrote {} ({})", db.display(), ERA);
}
