// v0.1.3: as v0.1.1, plus the 特别关注 / 隐藏 software lists.
use global_software_timer_lib::tracker::run_tracker_tick_with_foreground;

const ERA: &str = "adapter v0.1.3";
const SESSIONS_USE_WALL_CLOCK: bool = true;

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
    run_tracker_tick_with_foreground(tracker, activity, foreground, at.date_naive(), TICK, ACTIVE_THRESHOLD)
        .expect("tick");
}

fn shutdown(_tracker: &mut Tracker<FakeSource>) {}

fn mark_lists(store: &Store, focused: &str, hidden: &str) {
    store.add_focused_software_identities(&[focused.to_string()]).expect("focused");
    store.add_hidden_software_identities(&[hidden.to_string()]).expect("hidden");
}

fn before_start(_db: &Path, _backups: &Path) {}
