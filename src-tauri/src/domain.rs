use chrono::{DateTime, NaiveDate, Utc};
use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppIdentity {
    pub id: i64,
    pub process_name: String,
    pub executable_path: String,
    pub display_name: String,
    pub normalized_key: String,
    pub is_hidden: bool,
    pub is_user_renamed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct SoftwareIdentity {
    pub identity_key: String,
    pub display_name: String,
    pub process_name: String,
    pub representative_executable_path: String,
    pub last_opened_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SoftwareMark {
    None,
    Focused,
    Hidden,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RunEventKind {
    TrackerStarted,
    TrackerStopped,
    AppSeenStarted,
    AppSeenStopped,
    AppHeartbeat,
    SessionRecovered,
    ScanError,
    DatabaseError,
    WindowLost,
}

impl RunEventKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::TrackerStarted => "tracker_started",
            Self::TrackerStopped => "tracker_stopped",
            Self::AppSeenStarted => "app_seen_started",
            Self::AppSeenStopped => "app_seen_stopped",
            Self::AppHeartbeat => "app_heartbeat",
            Self::SessionRecovered => "session_recovered",
            Self::ScanError => "scan_error",
            Self::DatabaseError => "database_error",
            Self::WindowLost => "window_lost",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct UsageSession {
    pub id: i64,
    pub app_id: i64,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
    pub last_heartbeat_at: DateTime<Utc>,
    pub duration_seconds: i64,
    pub close_reason: Option<String>,
    pub recovered: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DailyAppUsage {
    pub date: NaiveDate,
    pub app_id: i64,
    pub runtime_seconds: i64,
    pub active_seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DailySystemUsage {
    pub date: NaiveDate,
    pub recorded_seconds: i64,
    pub active_seconds: i64,
    pub tracker_uptime_seconds: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AppRuntimeStatus {
    /// Owns a taskbar app window.
    Foreground,
    /// No window, but its notification-area icon is showing.
    Tray,
    /// Still running with neither a window nor a tray icon.
    Background,
    Closed,
}

impl AppRuntimeStatus {
    /// Higher wins when several processes or apps share one row.
    pub fn rank(self) -> u8 {
        match self {
            Self::Closed => 0,
            Self::Background => 1,
            Self::Tray => 2,
            Self::Foreground => 3,
        }
    }

    pub fn is_user_facing(self) -> bool {
        matches!(self, Self::Foreground | Self::Tray)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AppUsageSummary {
    pub app_id: i64,
    pub app_ids: Vec<i64>,
    pub display_name: String,
    pub process_name: String,
    pub executable_path: String,
    pub total_seconds: i64,
    pub today_seconds: i64,
    pub active_today_seconds: i64,
    pub is_running: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SoftwarePageRows {
    pub focused: Vec<SoftwarePageRow>,
    pub hidden: Vec<SoftwarePageRow>,
    pub discovered: Vec<SoftwarePageRow>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SoftwarePageRow {
    pub identity_key: String,
    pub display_name: String,
    pub process_name: String,
    pub executable_path: String,
    pub app_ids: Vec<i64>,
    pub total_runtime_seconds: i64,
    pub today_runtime_seconds: i64,
    pub total_foreground_seconds: i64,
    pub today_foreground_seconds: i64,
    pub total_background_seconds: i64,
    pub today_background_seconds: i64,
    pub total_focused_seconds: i64,
    pub today_focused_seconds: i64,
    pub last_opened_at: Option<DateTime<Utc>>,
    pub mark: String,
}
