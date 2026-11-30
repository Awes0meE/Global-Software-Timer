// v0.4.5 and later: as v0.1.5, plus the start-up cleanup of legacy heartbeat
// events (maintenance::prune_legacy_heartbeats) before the store opens.
use global_software_timer_lib::tracker::run_tracker_tick_with_foreground;

const ERA: &str = "adapter v0.4.5";
const SESSIONS_USE_WALL_CLOCK: bool = false;

fn snapshot(pid: u32, parent: Option<u32>, name: &str, path: &str, kind: Kind) -> ProcessSnapshot {
    ProcessSnapshot {
        pid,
        parent_pid: parent,
        process_name: name.to_string(),
        executable_path: path.to_string(),
        is_background_helper: matches!(kind, Kind::Helper),
        has_visible_window: matches!(kind, Kind::Window),
        has_tray_icon: matches!(kind, Kind::Tray),
        cpu_percent: if matches!(kind, Kind::Background) { 3.0 } else { 1.0 },
        memory_bytes: 64 * 1024 * 1024,
        ..Default::default()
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

fn before_start(db: &Path, backups: &Path) {
    global_software_timer_lib::maintenance::prune_legacy_heartbeats(db, backups, Local::now().naive_local())
        .expect("heartbeat cleanup");
}
