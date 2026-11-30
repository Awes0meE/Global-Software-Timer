// v0.1.4: a tick takes the observation time (every write uses it), the
// tracker has shutdown(); ProcessSnapshot has no Default yet.
use global_software_timer_lib::tracker::run_tracker_tick_with_foreground;

const ERA: &str = "adapter v0.1.4";
const SESSIONS_USE_WALL_CLOCK: bool = false;

fn snapshot(pid: u32, _parent: Option<u32>, name: &str, path: &str, kind: Kind) -> ProcessSnapshot {
    ProcessSnapshot {
        pid,
        process_name: name.to_string(),
        executable_path: path.to_string(),
        is_background_helper: matches!(kind, Kind::Helper),
        has_visible_window: matches!(kind, Kind::Window),
    }
}

fn tick(tracker: &mut Tracker<FakeSource>, foreground: &Foreground, activity: &Activity, at: DateTime<Local>) {
    run_tracker_tick_with_foreground(tracker, activity, foreground, at, TICK, ACTIVE_THRESHOLD)
        .expect("tick");
}

fn shutdown(tracker: &mut Tracker<FakeSource>) {
    tracker.shutdown().expect("shutdown");
}

fn mark_lists(store: &Store, focused: &str, hidden: &str) {
    store.add_focused_software_identities(&[focused.to_string()]).expect("focused");
    store.add_hidden_software_identities(&[hidden.to_string()]).expect("hidden");
}

fn before_start(_db: &Path, _backups: &Path) {}
