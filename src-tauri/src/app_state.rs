use crate::background::BackgroundProcessGroup;
use crate::domain::{AppRuntimeStatus, RunEventKind};
use crate::process_source::SysinfoProcessSource;
use crate::storage::Store;
use crate::tracker::Tracker;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

pub type SharedTracker = Arc<Mutex<Tracker<SysinfoProcessSource>>>;

/// UI readers take a reference to the last completed sample without waiting for
/// process enumeration, SQLite writes or icon discovery in the next scan.
#[derive(Default)]
pub struct LiveSample {
    pub statuses: HashMap<i64, AppRuntimeStatus>,
    pub last_scan_succeeded: Option<bool>,
    pub background: Vec<BackgroundProcessGroup>,
}

pub type SharedSample = Arc<Mutex<Arc<LiveSample>>>;

impl LiveSample {
    pub fn publish(tracker: &Tracker<SysinfoProcessSource>, sample: &SharedSample) {
        let next = Self {
            statuses: tracker.runtime_status_by_app_id().clone(),
            last_scan_succeeded: tracker.last_scan_succeeded(),
            background: tracker.background_live().to_vec(),
        };
        *lock_recovering(sample) = Arc::new(next);
    }
}

pub struct AppState {
    pub live: SharedSample,
    pub db_path: PathBuf,
    pub tracker: SharedTracker,
    pub summary_store: Mutex<Store>,
    pub export_session: crate::export::ExportSession,
    pub restore: crate::restore::RestoreSession,
    pub update: crate::update::UpdateSession,
}

impl AppState {
    pub fn new(db_path: PathBuf) -> Result<Self, crate::storage::StoreError> {
        let store = Store::open(&db_path)?;
        let backups_dir = db_path
            .parent()
            .unwrap_or_else(|| std::path::Path::new("."))
            .join(crate::restore::BACKUPS_DIR_NAME);
        store.migrate_at_startup(&backups_dir, chrono::Local::now().naive_local())?;
        store.recover_open_sessions()?;
        let summary_store = Mutex::new(Store::open_read_only(&db_path)?);
        let tracker = Tracker::new(store, SysinfoProcessSource::new());
        Ok(Self {
            db_path,
            live: Default::default(),
            tracker: Arc::new(Mutex::new(tracker)),
            summary_store,
            export_session: Default::default(),
            restore: Default::default(),
            update: Default::default(),
        })
    }
}

/// A panic while holding a lock must not stop tracking for the rest of the
/// session. Tracker state is only replaced after a committed tick, so the data
/// behind a poisoned lock is still the last consistent state.
pub fn lock_recovering<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Which way GST is leaving, written to the local `run_events` log with the
/// `tracker_stopped` event (v0.5.1), so a stop nobody asked for can be traced.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExitReason {
    /// The tray menu's 退出.
    TrayQuit,
    /// Closing the window with 关闭窗口时 set to exit.
    CloseWindow,
    /// 从备份恢复, which restarts the app.
    Restore,
    /// 更新并重启, before the installer takes over.
    Update,
    /// Anything else that ended the event loop, Windows ending the session for one.
    Other,
}

impl ExitReason {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TrayQuit => "tray_quit",
            Self::CloseWindow => "close_window",
            Self::Restore => "restore",
            Self::Update => "update",
            Self::Other => "other",
        }
    }
}

/// The reason the last explicit `exit_app` gave, read once when the event loop ends.
static REQUESTED_EXIT: Mutex<Option<ExitReason>> = Mutex::new(None);

/// The reason to record for the exit now ending the event loop.
pub fn exit_reason_for(requested: Option<ExitReason>) -> ExitReason {
    requested.unwrap_or(ExitReason::Other)
}

/// Exits the app on purpose. Only these exits end GST: a window that goes away
/// by itself is kept from ending it (see `prevents_exit`).
pub fn exit_app(app: &tauri::AppHandle, reason: ExitReason) {
    request_exit(reason);
    app.exit(0);
}

/// Leaves the reason for the exit about to be requested.
pub fn request_exit(reason: ExitReason) {
    *lock_recovering(&REQUESTED_EXIT) = Some(reason);
}

/// Whether an exit request must be refused: Tauri asks with no code only when the
/// last window went away by itself; `exit_app` (and a restart) always pass one.
pub fn prevents_exit(code: Option<i32>) -> bool {
    code.is_none()
}

/// A window that keeps going away is rebuilt at most once in this long, so a
/// webview that fails on load cannot spin.
pub const WINDOW_REBUILD_SPACING: Duration = Duration::from_secs(10);

/// Whether a lost window may be rebuilt now, given the last rebuild.
pub fn rebuild_allowed(last: Option<Instant>, now: Instant) -> bool {
    last.is_none_or(|last| now.duration_since(last) >= WINDOW_REBUILD_SPACING)
}

static LAST_WINDOW_REBUILD: Mutex<Option<Instant>> = Mutex::new(None);

/// Claims a window rebuild now, if `rebuild_allowed`.
pub fn claim_window_rebuild() -> bool {
    let mut last = lock_recovering(&LAST_WINDOW_REBUILD);
    let now = Instant::now();
    if !rebuild_allowed(*last, now) {
        return false;
    }
    *last = Some(now);
    true
}

/// Takes the reason `exit_app` left, if any.
pub fn take_requested_exit() -> Option<ExitReason> {
    lock_recovering(&REQUESTED_EXIT).take()
}

/// Closes the open sessions before the process exits and records why, once:
/// the update path stops the tracker before the app's own exit runs this again.
pub fn shutdown_tracker(tracker: &SharedTracker, reason: ExitReason) {
    let mut tracker = lock_tracker(tracker);
    if tracker.is_stopped() {
        return;
    }
    if let Err(error) = tracker.shutdown() {
        // Still running: a later call tries again and records the stop then.
        eprintln!("tracker shutdown failed: {error}");
        return;
    }
    let payload = format!(r#"{{"reason":"{}"}}"#, reason.as_str());
    if let Err(error) =
        tracker
            .store()
            .insert_run_event(None, RunEventKind::TrackerStopped, Some(&payload))
    {
        eprintln!("could not record why the tracker stopped: {error}");
    }
}

/// Undoes `shutdown_tracker` for an exit that did not happen (the update's
/// installer could not start), and records that recording goes on.
pub fn resume_tracker(tracker: &SharedTracker, reason: &str) {
    let mut tracker = lock_tracker(tracker);
    if !tracker.is_stopped() {
        return;
    }
    tracker.resume();
    let payload = format!(r#"{{"reason":"{reason}"}}"#);
    if let Err(error) =
        tracker
            .store()
            .insert_run_event(None, RunEventKind::TrackerStarted, Some(&payload))
    {
        eprintln!("could not record that the tracker resumed: {error}");
    }
}

/// The last window went away without an explicit exit (v0.5.1). GST keeps
/// recording, and a hidden window is built again so the tray and a second
/// launch can still show it.
pub fn note_window_lost(tracker: &SharedTracker) {
    let tracker = lock_tracker(tracker);
    if let Err(error) = tracker
        .store()
        .insert_run_event(None, RunEventKind::WindowLost, None)
    {
        eprintln!("could not record the lost window: {error}");
    }
}

pub fn lock_tracker(tracker: &SharedTracker) -> MutexGuard<'_, Tracker<SysinfoProcessSource>> {
    lock_recovering(tracker)
}
