use crate::app_state::AppState;
use crate::background::BackgroundProcessGroup;
use crate::domain::{AppRuntimeStatus, AppUsageSummary, DailySystemUsage, SoftwarePageRow};
use crate::native_icon::icon_url;
use crate::statistics::{self, DateRange, SoftwareDate};
use crate::storage::{
    BackgroundUsage, SessionInterval, SoftwareDayUsage, Store, StoreError, TimelineWindowSpan,
};
use chrono::{DateTime, Duration, Local, NaiveDate, NaiveTime, SecondsFormat, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use tauri::{AppHandle, LogicalSize, Manager, State};

pub(crate) const CLOSE_BEHAVIOR_SETTING_KEY: &str = "window.close_behavior";
const AUTOSTART_SETTING_KEY: &str = "startup.autostart_enabled";
pub(crate) const DURATION_FORMAT_SETTING_KEY: &str = "ui.duration_format";
pub(crate) const THEME_SETTING_KEY: &str = "ui.theme";
pub(crate) const ACCENT_SETTING_KEY: &str = "ui.accent";
pub(crate) const EINK_SETTING_KEY: &str = "ui.eink";
pub(crate) const WEEK_START_SETTING_KEY: &str = "ui.week_start";
pub(crate) const START_PAGE_SETTING_KEY: &str = "ui.start_page";
pub(crate) const REDUCE_MOTION_SETTING_KEY: &str = "ui.reduce_motion";
pub(crate) const TEXT_SIZE_SETTING_KEY: &str = "ui.text_size";
pub(crate) const MOTION_SPEED_SETTING_KEY: &str = "ui.motion_speed";
pub(crate) const UPDATE_CHANNEL_SETTING_KEY: &str = "ui.update_channel";
const DEFAULT_CLOSE_BEHAVIOR: CloseBehavior = CloseBehavior::MinimizeToTray;
const DEFAULT_AUTOSTART_ENABLED: bool = true;
const DEFAULT_DURATION_FORMAT: DurationFormat = DurationFormat::DecimalHours;
const DEFAULT_THEME: ThemePreference = ThemePreference::System;
const DEFAULT_ACCENT: AccentPreference = AccentPreference::Blue;
const DEFAULT_EINK: EinkPalette = EinkPalette::Aurora;
const DEFAULT_WEEK_START: WeekStart = WeekStart::Monday;
const DEFAULT_START_PAGE: StartPage = StartPage::Overview;
const DEFAULT_REDUCE_MOTION: ReduceMotion = ReduceMotion::System;
const DEFAULT_TEXT_SIZE: TextSize = TextSize::Standard;
const DEFAULT_MOTION_SPEED: MotionSpeed = MotionSpeed::Normal;
/// Main window minimum logical sizes. 标准 keeps `tauri.conf.json`'s minimum;
/// the layout needs 1024×640 CSS px, which at 大 (125% zoom) is 1280×800.
const STANDARD_MIN_WINDOW_SIZE: (f64, f64) = (1180.0, 760.0);
const LARGE_MIN_WINDOW_SIZE: (f64, f64) = (1280.0, 800.0);
const STANDARD_ZOOM: f64 = 1.0;
const LARGE_ZOOM: f64 = 1.25;
const UI_PREFERENCE_UNKNOWN_KEY: &str = "ui_preference_unknown_key";
const UI_PREFERENCE_INVALID_VALUE: &str = "ui_preference_invalid_value";
const STATISTICS_INVALID_RANGE: &str = "statistics_invalid_range";
const ACHIEVEMENTS_INVALID_HEATMAP_DAYS: &str = "achievements_invalid_heatmap_days";
const TIMELINE_INVALID_DATE: &str = "timeline_invalid_date";
const DAY_INVALID_DATE: &str = "day_invalid_date";

/// The `today_*` readings belong to `usage_date`, which is a past day when
/// `is_today` is false.
#[derive(Debug, Clone, Serialize)]
pub struct DashboardSummary {
    pub last_scan_succeeded: Option<bool>,
    pub product_title: String,
    pub locale: String,
    /// The local calendar date ("YYYY-MM-DD") the today readings below belong to.
    pub usage_date: String,
    pub is_today: bool,
    pub most_used: Option<AppUsageRow>,
    pub recorded_today_seconds: i64,
    pub active_today_seconds: i64,
    pub apps: Vec<AppUsageRow>,
}

#[derive(Debug, Clone, Serialize)]
pub struct AppUsageRow {
    pub app_id: i64,
    pub display_name: String,
    pub process_name: String,
    pub icon_url: Option<String>,
    pub total_seconds: i64,
    pub today_seconds: i64,
    pub active_today_seconds: i64,
    pub status: AppRuntimeStatus,
    pub is_running: bool,
}

/// On a past day the rows are that day's stored totals and peaks only.
#[derive(Debug, Clone, Serialize)]
pub struct BackgroundPageSummary {
    /// Logical processors; `cpu_percent` is already divided by this.
    pub logical_cores: u32,
    pub running_count: usize,
    pub rows: Vec<BackgroundRowDto>,
    /// The local date ("YYYY-MM-DD") the rows belong to.
    pub usage_date: String,
    pub is_today: bool,
}

/// The bounds of the header date picker, as local `YYYY-MM-DD` dates.
#[derive(Debug, Clone, Serialize)]
pub struct CalendarSummary {
    pub today: String,
    pub data_start_date: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct BackgroundRowDto {
    pub family_key: String,
    pub display_name: String,
    pub process_name: String,
    pub icon_url: Option<String>,
    pub is_running: bool,
    pub process_count: u32,
    /// Share of the whole machine's CPU right now (0-100), when running.
    pub cpu_percent: Option<f32>,
    /// Current memory when running, else today's peak.
    pub memory_bytes: u64,
    /// The day's peak process count, including the live sample.
    pub peak_process_count: u32,
    /// The day's peak memory, including the live sample.
    pub peak_memory_bytes: u64,
    pub today_running_seconds: i64,
    /// Core-seconds of CPU used today.
    pub today_cpu_seconds: f64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SoftwarePageSummary {
    pub focused: Vec<SoftwarePageRowDto>,
    pub hidden: Vec<SoftwarePageRowDto>,
    pub discovered: Vec<SoftwarePageRowDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SoftwarePageRowDto {
    pub identity_key: String,
    pub display_name: String,
    pub process_name: String,
    pub icon_url: Option<String>,
    pub today_runtime_seconds: i64,
    pub today_focused_seconds: i64,
    pub total_runtime_seconds: i64,
    pub total_focused_seconds: i64,
    pub today_foreground_seconds: i64,
    pub today_background_seconds: i64,
    pub total_foreground_seconds: i64,
    pub total_background_seconds: i64,
    pub last_opened_at: Option<String>,
    pub status: AppRuntimeStatus,
    pub mark: String,
}

/// Dates are local `YYYY-MM-DD`; timestamps are RFC 3339.
#[derive(Debug, Clone, Serialize)]
pub struct StatisticsSummary {
    pub start: String,
    pub end: String,
    pub days_count: u32,
    pub previous_start: String,
    pub previous_end: String,
    pub data_start_date: Option<String>,
    pub software_detail_start_date: Option<String>,
    pub days_without_software_detail: u32,
    pub system_comparison_available: bool,
    pub software_comparison_available: bool,
    pub previous_recorded_seconds: i64,
    pub previous_active_seconds: i64,
    pub days: Vec<StatisticsDayDto>,
    pub ranking: Vec<RankingRowDto>,
    pub idle_open: Vec<IdleOpenRowDto>,
    pub sessions: Vec<SessionStatRowDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatisticsDayDto {
    pub date: String,
    pub recorded_seconds: i64,
    pub active_seconds: i64,
    pub tracker_uptime_seconds: i64,
    pub first_recorded_at: Option<String>,
    pub last_recorded_at: Option<String>,
    pub has_software_detail: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RankingRowDto {
    pub identity_key: String,
    pub display_name: String,
    pub icon_url: Option<String>,
    pub rank: u32,
    pub previous_rank: Option<u32>,
    pub is_new: bool,
    pub focused_seconds: i64,
    pub previous_focused_seconds: i64,
    pub window_seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct IdleOpenRowDto {
    pub identity_key: String,
    pub display_name: String,
    pub icon_url: Option<String>,
    pub window_seconds: i64,
    pub focused_seconds: i64,
    pub idle_seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SessionStatRowDto {
    pub identity_key: String,
    pub display_name: String,
    pub icon_url: Option<String>,
    pub launch_count: u32,
    pub average_seconds: i64,
    pub longest_seconds: i64,
}

/// Dates are local `YYYY-MM-DD`. Streaks, records and milestones use all history.
#[derive(Debug, Clone, Serialize)]
pub struct AchievementsSummary {
    pub today: String,
    pub heatmap_days: u32,
    pub heatmap: Vec<HeatmapDayDto>,
    pub streak_threshold_seconds: i64,
    pub current_streak_days: u32,
    pub current_streak_start: Option<String>,
    pub longest_streak_days: u32,
    pub longest_streak_start: Option<String>,
    pub longest_streak_end: Option<String>,
    pub best_active_day: Option<DayRecordDto>,
    pub best_software_day: Option<SoftwareDayRecordDto>,
    pub milestone_hours: Vec<i64>,
    pub milestones: Vec<MilestoneRowDto>,
    pub new_software: Vec<SoftwareRefDto>,
    pub dormant_software: Vec<SoftwareRefDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct HeatmapDayDto {
    pub date: String,
    pub active_seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct DayRecordDto {
    pub date: String,
    pub seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SoftwareDayRecordDto {
    pub identity_key: String,
    pub display_name: String,
    pub icon_url: Option<String>,
    pub date: String,
    pub seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MilestoneRowDto {
    pub identity_key: String,
    pub display_name: String,
    pub icon_url: Option<String>,
    pub focused_seconds: i64,
    pub reached_hours: Option<i64>,
    pub reached_on: Option<String>,
    pub next_hours: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SoftwareRefDto {
    pub identity_key: String,
    pub display_name: String,
    pub icon_url: Option<String>,
    pub date: String,
}

/// The `统计` CSV exports for a range. Dates are local `YYYY-MM-DD`.
#[derive(Debug, Clone, Serialize)]
pub struct StatisticsExport {
    pub start: String,
    pub end: String,
    /// Every software with any focus, window or background time in the range,
    /// by focus (highest first), then window, then display name.
    pub software: Vec<StatisticsExportSoftware>,
    /// Every date × software with any nonzero value, by date, then focus
    /// (highest first), then display name.
    pub days: Vec<StatisticsExportDay>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatisticsExportSoftware {
    pub identity_key: String,
    pub display_name: String,
    pub process_name: String,
    pub focused_seconds: i64,
    pub window_seconds: i64,
    pub background_seconds: i64,
    /// Days in the range with at least `STREAK_MIN_ACTIVE_SECONDS` of focus.
    pub used_days: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatisticsExportDay {
    pub date: String,
    pub identity_key: String,
    pub display_name: String,
    pub process_name: String,
    pub focused_seconds: i64,
    pub window_seconds: i64,
    pub background_seconds: i64,
}

/// A software that reached at least one focus milestone, for the `成就海报`.
#[derive(Debug, Clone, Serialize)]
pub struct MilestoneSoftware {
    pub identity_key: String,
    pub display_name: String,
    pub process_name: String,
    pub icon_url: Option<String>,
    /// The highest tier reached, from `statistics::MILESTONE_HOURS`.
    pub tier_hours: u32,
    /// The local date (`YYYY-MM-DD`) the running total first crossed that tier.
    pub reached_on: String,
    pub total_focused_seconds: i64,
    /// All-time days with at least `STREAK_MIN_ACTIVE_SECONDS` of focus.
    pub used_days: u32,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum CloseBehavior {
    Exit,
    MinimizeToTray,
}

impl CloseBehavior {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::Exit => "exit",
            Self::MinimizeToTray => "minimize_to_tray",
        }
    }

    pub(crate) fn from_setting(value: &str) -> Option<Self> {
        match value {
            "exit" => Some(Self::Exit),
            "minimize_to_tray" => Some(Self::MinimizeToTray),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DurationFormat {
    DecimalHours,
    HoursMinutes,
}

impl DurationFormat {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::DecimalHours => "decimal_hours",
            Self::HoursMinutes => "hours_minutes",
        }
    }

    pub(crate) fn from_setting(value: &str) -> Option<Self> {
        match value {
            "decimal_hours" => Some(Self::DecimalHours),
            "hours_minutes" => Some(Self::HoursMinutes),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ThemePreference {
    System,
    Light,
    Dark,
}

impl ThemePreference {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::System => "system",
            Self::Light => "light",
            Self::Dark => "dark",
        }
    }

    pub(crate) fn from_setting(value: &str) -> Option<Self> {
        match value {
            "system" => Some(Self::System),
            "light" => Some(Self::Light),
            "dark" => Some(Self::Dark),
            _ => None,
        }
    }
}

/// A display preference stored as one of a fixed set of values. `from_setting`
/// returns `None` for any other value, which then counts as "not configured".
macro_rules! ui_setting_enum {
    ($(#[$meta:meta])* $name:ident { $($variant:ident => $value:literal),+ $(,)? }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
        #[serde(rename_all = "snake_case")]
        pub enum $name {
            $($variant),+
        }

        impl $name {
            pub(crate) fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $value),+
                }
            }

            pub(crate) fn from_setting(value: &str) -> Option<Self> {
                match value {
                    $($value => Some(Self::$variant),)+
                    _ => None,
                }
            }
        }
    };
}

ui_setting_enum!(
    /// 主题色. `System` follows the Windows accent colour, read live, never stored.
    AccentPreference {
        System => "system",
        Blue => "blue",
        Cyan => "cyan",
        Green => "green",
        Violet => "violet",
        Rose => "rose",
        Amber => "amber",
        Graphite => "graphite",
    }
);

ui_setting_enum!(
    /// 墨水屏配色. `Aurora` is the v0.4.3 look.
    EinkPalette {
        Aurora => "aurora",
        Graphite => "graphite",
        Night => "night",
        Warm => "warm",
        Forest => "forest",
    }
);

ui_setting_enum!(
    /// 每周起始日; only the frontend display follows it.
    WeekStart {
        Monday => "monday",
        Sunday => "sunday",
    }
);

ui_setting_enum!(
    /// 启动时打开, in sidebar order. 设置 is not a start page.
    StartPage {
        Overview => "overview",
        Software => "software",
        Background => "background",
        Statistics => "statistics",
        Timeline => "timeline",
        Achievements => "achievements",
    }
);

ui_setting_enum!(
    /// 减少动画. `System` follows Windows; `Reduce` always reduces.
    ReduceMotion {
        System => "system",
        Reduce => "reduce",
    }
);

ui_setting_enum!(
    /// 动画速度 (v0.4.8); only the frontend's animations follow it.
    MotionSpeed {
        Fast => "fast",
        Normal => "normal",
        Slow => "slow",
    }
);

ui_setting_enum!(
    /// 文字大小. Applied in Rust as the main webview's zoom (`apply_text_size`).
    TextSize {
        Standard => "standard",
        Large => "large",
    }
);

ui_setting_enum!(
    /// 接收测试版 (v0.5.0): which manifest 检查更新… asks for. Saving it never
    /// goes online; unset, it follows the running build (`default_update_channel`).
    UpdateChannel {
        Stable => "stable",
        Beta => "beta",
    }
);

#[derive(Debug, Clone, Serialize)]
pub struct AppSettings {
    pub close_behavior: CloseBehavior,
    pub close_behavior_configured: bool,
    pub autostart_enabled: bool,
    pub autostart_configured: bool,
    pub duration_format: DurationFormat,
    pub duration_format_configured: bool,
    pub theme: ThemePreference,
    pub theme_configured: bool,
    pub accent: AccentPreference,
    pub accent_configured: bool,
    pub eink: EinkPalette,
    pub eink_configured: bool,
    pub week_start: WeekStart,
    pub week_start_configured: bool,
    pub start_page: StartPage,
    pub start_page_configured: bool,
    pub reduce_motion: ReduceMotion,
    pub reduce_motion_configured: bool,
    pub text_size: TextSize,
    pub text_size_configured: bool,
    pub motion_speed: MotionSpeed,
    pub motion_speed_configured: bool,
    /// The stored channel, or when unset the running build's default.
    pub update_channel: UpdateChannel,
    pub update_channel_configured: bool,
}

// Summaries use a read-only transaction and the last published process sample.
/// `date` is a local `YYYY-MM-DD`; missing means today.
#[tauri::command(async)]
pub fn get_dashboard_summary(
    state: State<'_, AppState>,
    date: Option<String>,
) -> Result<DashboardSummary, String> {
    let live = crate::app_state::lock_recovering(&state.live).clone();
    let store = crate::app_state::lock_recovering(&state.summary_store);
    let day = SummaryDay::resolve_in(date.as_deref(), Utc::now(), &Local)?;
    let transaction = store.savepoint().map_err(|error| error.to_string())?;
    let summary =
        dashboard_summary_from_store(&store, day, &live.statuses, live.last_scan_succeeded)
            .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(summary)
}

#[tauri::command(async)]
pub fn get_calendar_summary(state: State<'_, AppState>) -> Result<CalendarSummary, String> {
    let store = crate::app_state::lock_recovering(&state.summary_store);
    let transaction = store.savepoint().map_err(|error| error.to_string())?;
    let summary = calendar_summary_from_store(&store, Local::now().date_naive())
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(summary)
}

#[tauri::command(async)]
pub fn get_software_page_summary(
    state: State<'_, AppState>,
) -> Result<SoftwarePageSummary, String> {
    let live = crate::app_state::lock_recovering(&state.live).clone();
    let store = crate::app_state::lock_recovering(&state.summary_store);
    let transaction = store.savepoint().map_err(|error| error.to_string())?;
    let now_utc = Utc::now();
    let summary =
        software_page_summary_from_store(&store, local_day_start_utc(), now_utc, &live.statuses)
            .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(summary)
}

#[tauri::command(async)]
pub fn get_statistics_summary(
    state: State<'_, AppState>,
    start: String,
    end: String,
    include_hidden: bool,
) -> Result<StatisticsSummary, String> {
    let store = crate::app_state::lock_recovering(&state.summary_store);
    let transaction = store.savepoint().map_err(|error| error.to_string())?;
    let summary = statistics_summary_from_store(&store, &start, &end, include_hidden)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(summary)
}

#[tauri::command(async)]
pub fn get_achievements_summary(
    state: State<'_, AppState>,
    heatmap_days: u32,
    include_hidden: bool,
) -> Result<AchievementsSummary, String> {
    let store = crate::app_state::lock_recovering(&state.summary_store);
    let transaction = store.savepoint().map_err(|error| error.to_string())?;
    let summary = achievements_summary_from_store(
        &store,
        heatmap_days,
        include_hidden,
        Local::now().date_naive(),
    )?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(summary)
}

#[tauri::command(async)]
pub fn get_statistics_export(
    state: State<'_, AppState>,
    start: String,
    end: String,
    include_hidden: bool,
) -> Result<StatisticsExport, String> {
    let store = crate::app_state::lock_recovering(&state.summary_store);
    let transaction = store.savepoint().map_err(|error| error.to_string())?;
    let export = statistics_export_from_store(&store, &start, &end, include_hidden)?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(export)
}

#[tauri::command(async)]
pub fn get_milestone_software(
    state: State<'_, AppState>,
    include_hidden: bool,
) -> Result<Vec<MilestoneSoftware>, String> {
    let store = crate::app_state::lock_recovering(&state.summary_store);
    let transaction = store.savepoint().map_err(|error| error.to_string())?;
    let software =
        milestone_software_from_store(&store, include_hidden).map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(software)
}

/// `date` is a local `YYYY-MM-DD`; missing means today.
#[tauri::command(async)]
pub fn get_background_page_summary(
    state: State<'_, AppState>,
    date: Option<String>,
) -> Result<BackgroundPageSummary, String> {
    let live = crate::app_state::lock_recovering(&state.live).clone();
    let store = crate::app_state::lock_recovering(&state.summary_store);
    let day = SummaryDay::resolve_in(date.as_deref(), Utc::now(), &Local)?;
    let cores = std::thread::available_parallelism()
        .map(|count| count.get() as u32)
        .unwrap_or(1);
    let transaction = store.savepoint().map_err(|error| error.to_string())?;
    let summary = background_page_summary_from_store(&store, day, live.background.clone(), cores)
        .map_err(|error| error.to_string())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(summary)
}

/// Today: stored totals with the live sample on top. A past day: its stored
/// totals and peaks only. Before the data start: no rows.
fn background_page_summary_from_store(
    store: &Store,
    day: SummaryDay,
    live: Vec<BackgroundProcessGroup>,
    logical_cores: u32,
) -> Result<BackgroundPageSummary, StoreError> {
    let (stored, live) = if day.is_today {
        (store.background_usage_for_date(day.date)?, live)
    } else if has_data_on(store, day.date)? {
        (store.background_usage_for_date(day.date)?, Vec::new())
    } else {
        (Vec::new(), Vec::new())
    };
    let rows = background_rows(stored, live, logical_cores);
    Ok(BackgroundPageSummary {
        logical_cores,
        running_count: rows.iter().filter(|(row, _)| row.is_running).count(),
        rows: rows
            .into_iter()
            .map(|(row, path)| BackgroundRowDto {
                icon_url: icon_url(&path),
                ..row
            })
            .collect(),
        usage_date: day.date.to_string(),
        is_today: day.is_today,
    })
}

/// Today's stored totals overlaid with the latest live sample. Sorted by
/// today's CPU use, so the heaviest background software comes first.
fn background_rows(
    stored: Vec<BackgroundUsage>,
    live: Vec<BackgroundProcessGroup>,
    logical_cores: u32,
) -> Vec<(BackgroundRowDto, String)> {
    let mut rows: HashMap<String, (BackgroundRowDto, String)> = HashMap::new();
    for usage in stored {
        let peak_process_count = u32::try_from(usage.peak_process_count).unwrap_or(0);
        let peak_memory_bytes = u64::try_from(usage.peak_memory_bytes).unwrap_or(0);
        rows.insert(
            usage.family_key.clone(),
            (
                BackgroundRowDto {
                    family_key: usage.family_key,
                    display_name: usage.display_name,
                    process_name: usage.process_name,
                    icon_url: None,
                    is_running: false,
                    process_count: peak_process_count,
                    cpu_percent: None,
                    memory_bytes: peak_memory_bytes,
                    peak_process_count,
                    peak_memory_bytes,
                    today_running_seconds: usage.running_seconds,
                    today_cpu_seconds: usage.cpu_core_seconds,
                },
                usage.executable_path,
            ),
        );
    }
    for group in live {
        let (row, path) = rows.entry(group.family_key.clone()).or_insert_with(|| {
            (
                BackgroundRowDto {
                    family_key: group.family_key.clone(),
                    display_name: group.display_name.clone(),
                    process_name: group.process_name.clone(),
                    icon_url: None,
                    is_running: true,
                    process_count: 0,
                    cpu_percent: None,
                    memory_bytes: 0,
                    peak_process_count: 0,
                    peak_memory_bytes: 0,
                    today_running_seconds: 0,
                    today_cpu_seconds: 0.0,
                },
                group.executable_path.clone(),
            )
        });
        row.is_running = true;
        row.display_name = group.display_name;
        row.process_count = group.process_count;
        row.cpu_percent = Some(group.cpu_percent / logical_cores.max(1) as f32);
        row.memory_bytes = group.memory_bytes;
        row.peak_process_count = row.peak_process_count.max(group.process_count);
        row.peak_memory_bytes = row.peak_memory_bytes.max(group.memory_bytes);
        if !group.executable_path.is_empty() {
            *path = group.executable_path;
        }
    }
    let mut rows = rows.into_values().collect::<Vec<_>>();
    rows.sort_by(|(left, _), (right, _)| {
        right
            .today_cpu_seconds
            .total_cmp(&left.today_cpu_seconds)
            .then_with(|| right.is_running.cmp(&left.is_running))
            .then_with(|| right.today_running_seconds.cmp(&left.today_running_seconds))
            .then_with(|| left.family_key.cmp(&right.family_key))
    });
    rows
}

#[tauri::command(async)]
pub fn run_tracker_scan_once(state: State<'_, AppState>) -> Result<(), String> {
    let mut tracker = crate::app_state::lock_tracker(&state.tracker);
    tracker.scan_once().map_err(|error| error.to_string())?;
    crate::app_state::LiveSample::publish(&tracker, &state.live);
    Ok(())
}

#[tauri::command(async)]
pub fn add_focused_software_identities(
    state: State<'_, AppState>,
    identity_keys: Vec<String>,
) -> Result<(), String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    tracker
        .store()
        .add_focused_software_identities(&identity_keys)
        .map_err(software_list_command_error)
}

#[tauri::command(async)]
pub fn remove_focused_software_identity(
    state: State<'_, AppState>,
    identity_key: String,
) -> Result<(), String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    tracker
        .store()
        .remove_focused_software_identity(&identity_key)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn add_hidden_software_identities(
    state: State<'_, AppState>,
    identity_keys: Vec<String>,
) -> Result<(), String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    tracker
        .store()
        .add_hidden_software_identities(&identity_keys)
        .map_err(software_list_command_error)
}

#[tauri::command(async)]
pub fn remove_hidden_software_identity(
    state: State<'_, AppState>,
    identity_key: String,
) -> Result<(), String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    tracker
        .store()
        .remove_hidden_software_identity(&identity_key)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn get_app_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    app_settings_from_store(tracker.store()).map_err(|error| error.to_string())
}

/// Read-only: whether Windows transparency effects are on. Not stored.
#[tauri::command(async)]
pub fn get_transparency_effects_enabled() -> bool {
    crate::appearance::transparency_effects_enabled()
}

/// Read-only: the Windows accent for each app theme, or null. Not stored.
#[tauri::command(async)]
pub fn get_windows_accent() -> Option<crate::appearance::WindowsAccent> {
    crate::appearance::windows_accent()
}

#[tauri::command(async)]
pub fn get_close_behavior_preference(state: State<'_, AppState>) -> Result<Option<String>, String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    let preference = tracker
        .store()
        .setting_value(CLOSE_BEHAVIOR_SETTING_KEY)
        .map_err(|error| error.to_string())?;

    Ok(preference
        .as_deref()
        .and_then(CloseBehavior::from_setting)
        .map(|behavior| behavior.as_str().to_string()))
}

#[tauri::command(async)]
pub fn set_close_behavior_preference(
    state: State<'_, AppState>,
    choice: CloseBehavior,
) -> Result<(), String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    tracker
        .store()
        .set_setting_value(CLOSE_BEHAVIOR_SETTING_KEY, choice.as_str())
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn set_autostart_preference(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    tracker
        .store()
        .set_setting_value(
            AUTOSTART_SETTING_KEY,
            if enabled { "true" } else { "false" },
        )
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn set_duration_format_preference(
    state: State<'_, AppState>,
    duration_format: DurationFormat,
) -> Result<(), String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    save_duration_format_preference(tracker.store(), duration_format)
        .map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn set_theme_preference(
    state: State<'_, AppState>,
    theme: ThemePreference,
) -> Result<(), String> {
    let tracker = crate::app_state::lock_tracker(&state.tracker);
    save_theme_preference(tracker.store(), theme).map_err(|error| error.to_string())
}

/// Saves one display preference. `key` is its settings-file name (`accent`,
/// `eink`, `week_start`, `start_page`, `reduce_motion`, `motion_speed`, `text_size`,
/// `update_channel`); `value` must be one of that key's stored values. A saved
/// `text_size` is applied to the main window right away. Saving `update_channel`
/// only writes the setting: it never goes online or starts a check.
#[tauri::command(async)]
pub fn set_ui_preference(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: String,
) -> Result<(), String> {
    {
        let tracker = crate::app_state::lock_tracker(&state.tracker);
        save_ui_preference(tracker.store(), &key, &value)?;
    }
    if key == "text_size" {
        if let Some(size) = TextSize::from_setting(&value) {
            apply_main_window_text_size(&app, size);
        }
    }
    Ok(())
}

/// The webview zoom and the main window's minimum logical size (width,
/// height) for a text size.
pub(crate) fn text_size_window(size: TextSize) -> (f64, (f64, f64)) {
    match size {
        TextSize::Standard => (STANDARD_ZOOM, STANDARD_MIN_WINDOW_SIZE),
        TextSize::Large => (LARGE_ZOOM, LARGE_MIN_WINDOW_SIZE),
    }
}

/// The logical size to grow a window to so it meets `min`, or `None` when it
/// already does.
pub(crate) fn grown_window_size(current: (f64, f64), min: (f64, f64)) -> Option<(f64, f64)> {
    (current.0 < min.0 || current.1 < min.1).then(|| (current.0.max(min.0), current.1.max(min.1)))
}

/// Applies a text size to the main window, if there is one. Failures are only
/// logged: the setting itself is already saved.
pub(crate) fn apply_main_window_text_size(app: &AppHandle, size: TextSize) {
    if let Some(window) = app.get_webview_window("main") {
        apply_text_size(&window, size);
    }
}

/// Applies the stored 文字大小 to a main window built after start-up (the tray
/// rebuilding a window that went away, v0.5.1).
pub(crate) fn apply_stored_text_size(app: &AppHandle) {
    let state = app.state::<AppState>();
    let size = {
        let tracker = crate::app_state::lock_tracker(&state.tracker);
        app_settings_from_store(tracker.store()).map(|settings| settings.text_size)
    };
    match size {
        Ok(size) => apply_main_window_text_size(app, size),
        Err(error) => eprintln!("could not read the text size: {error}"),
    }
}

/// Sets the webview zoom and the window's minimum size, growing the window
/// when it is smaller than the new minimum.
pub(crate) fn apply_text_size(window: &tauri::WebviewWindow, size: TextSize) {
    let (zoom, (min_width, min_height)) = text_size_window(size);
    if let Err(error) = window.set_zoom(zoom) {
        eprintln!("could not set the text size zoom: {error}");
    }
    if let Err(error) = window.set_min_size(Some(LogicalSize::new(min_width, min_height))) {
        eprintln!("could not set the window minimum size: {error}");
    }
    let current = window
        .inner_size()
        .and_then(|inner| Ok(inner.to_logical::<f64>(window.scale_factor()?)));
    match current {
        Ok(current) => {
            if let Some((width, height)) =
                grown_window_size((current.width, current.height), (min_width, min_height))
            {
                if let Err(error) = window.set_size(LogicalSize::new(width, height)) {
                    eprintln!("could not grow the window to its minimum size: {error}");
                }
            }
        }
        Err(error) => eprintln!("could not read the window size: {error}"),
    }
}

#[tauri::command(async)]
pub fn apply_window_close_choice(
    app: AppHandle,
    state: State<'_, AppState>,
    choice: CloseBehavior,
    remember: bool,
) -> Result<(), String> {
    if remember {
        let tracker = crate::app_state::lock_tracker(&state.tracker);
        tracker
            .store()
            .set_setting_value(CLOSE_BEHAVIOR_SETTING_KEY, choice.as_str())
            .map_err(|error| error.to_string())?;
    }

    match choice {
        CloseBehavior::Exit => {
            crate::app_state::exit_app(&app, crate::app_state::ExitReason::CloseWindow)
        }
        CloseBehavior::MinimizeToTray => {
            if let Some(window) = app.get_webview_window("main") {
                window.hide().map_err(|error| error.to_string())?;
            }
        }
    }

    Ok(())
}

pub(crate) fn app_settings_from_store(store: &Store) -> Result<AppSettings, StoreError> {
    app_settings_for_build(store, &crate::update::running_version())
}

/// The channel 检查更新… uses: the stored one, else the running build's default.
pub(crate) fn update_channel_from_store(
    store: &Store,
    running: &semver::Version,
) -> Result<UpdateChannel, StoreError> {
    Ok(stored_setting(
        store,
        UPDATE_CHANNEL_SETTING_KEY,
        UpdateChannel::from_setting,
    )?
    .unwrap_or_else(|| crate::update::default_update_channel(running)))
}

/// The settings as a build of version `running` shows them.
pub(crate) fn app_settings_for_build(
    store: &Store,
    running: &semver::Version,
) -> Result<AppSettings, StoreError> {
    let stored_close_behavior = store
        .setting_value(CLOSE_BEHAVIOR_SETTING_KEY)?
        .as_deref()
        .and_then(CloseBehavior::from_setting);
    let close_behavior = stored_close_behavior.unwrap_or(DEFAULT_CLOSE_BEHAVIOR);
    let (autostart_enabled, autostart_configured) =
        bool_setting_from_store(store, AUTOSTART_SETTING_KEY, DEFAULT_AUTOSTART_ENABLED)?;
    let stored_duration_format = store
        .setting_value(DURATION_FORMAT_SETTING_KEY)?
        .as_deref()
        .and_then(DurationFormat::from_setting);
    let duration_format = stored_duration_format.unwrap_or(DEFAULT_DURATION_FORMAT);
    let stored_theme = store
        .setting_value(THEME_SETTING_KEY)?
        .as_deref()
        .and_then(ThemePreference::from_setting);
    let stored_accent = stored_setting(store, ACCENT_SETTING_KEY, AccentPreference::from_setting)?;
    let stored_eink = stored_setting(store, EINK_SETTING_KEY, EinkPalette::from_setting)?;
    let stored_week_start = stored_setting(store, WEEK_START_SETTING_KEY, WeekStart::from_setting)?;
    let stored_start_page = stored_setting(store, START_PAGE_SETTING_KEY, StartPage::from_setting)?;
    let stored_reduce_motion =
        stored_setting(store, REDUCE_MOTION_SETTING_KEY, ReduceMotion::from_setting)?;
    let stored_text_size = stored_setting(store, TEXT_SIZE_SETTING_KEY, TextSize::from_setting)?;
    let stored_motion_speed =
        stored_setting(store, MOTION_SPEED_SETTING_KEY, MotionSpeed::from_setting)?;
    let stored_update_channel = stored_setting(
        store,
        UPDATE_CHANNEL_SETTING_KEY,
        UpdateChannel::from_setting,
    )?;

    Ok(AppSettings {
        close_behavior,
        close_behavior_configured: stored_close_behavior.is_some(),
        autostart_enabled,
        autostart_configured,
        duration_format,
        duration_format_configured: stored_duration_format.is_some(),
        theme: stored_theme.unwrap_or(DEFAULT_THEME),
        theme_configured: stored_theme.is_some(),
        accent: stored_accent.unwrap_or(DEFAULT_ACCENT),
        accent_configured: stored_accent.is_some(),
        eink: stored_eink.unwrap_or(DEFAULT_EINK),
        eink_configured: stored_eink.is_some(),
        week_start: stored_week_start.unwrap_or(DEFAULT_WEEK_START),
        week_start_configured: stored_week_start.is_some(),
        start_page: stored_start_page.unwrap_or(DEFAULT_START_PAGE),
        start_page_configured: stored_start_page.is_some(),
        reduce_motion: stored_reduce_motion.unwrap_or(DEFAULT_REDUCE_MOTION),
        reduce_motion_configured: stored_reduce_motion.is_some(),
        text_size: stored_text_size.unwrap_or(DEFAULT_TEXT_SIZE),
        text_size_configured: stored_text_size.is_some(),
        motion_speed: stored_motion_speed.unwrap_or(DEFAULT_MOTION_SPEED),
        motion_speed_configured: stored_motion_speed.is_some(),
        update_channel: stored_update_channel
            .unwrap_or_else(|| crate::update::default_update_channel(running)),
        update_channel_configured: stored_update_channel.is_some(),
    })
}

/// The stored value of `key` when it is one `parse` accepts.
fn stored_setting<T>(
    store: &Store,
    key: &str,
    parse: fn(&str) -> Option<T>,
) -> Result<Option<T>, StoreError> {
    Ok(store.setting_value(key)?.as_deref().and_then(parse))
}

/// The storage key and canonical value for a `set_ui_preference` call.
fn ui_preference_setting(key: &str, value: &str) -> Result<(&'static str, &'static str), String> {
    let (storage_key, stored) = match key {
        "accent" => (
            ACCENT_SETTING_KEY,
            AccentPreference::from_setting(value).map(AccentPreference::as_str),
        ),
        "eink" => (
            EINK_SETTING_KEY,
            EinkPalette::from_setting(value).map(EinkPalette::as_str),
        ),
        "week_start" => (
            WEEK_START_SETTING_KEY,
            WeekStart::from_setting(value).map(WeekStart::as_str),
        ),
        "start_page" => (
            START_PAGE_SETTING_KEY,
            StartPage::from_setting(value).map(StartPage::as_str),
        ),
        "reduce_motion" => (
            REDUCE_MOTION_SETTING_KEY,
            ReduceMotion::from_setting(value).map(ReduceMotion::as_str),
        ),
        "text_size" => (
            TEXT_SIZE_SETTING_KEY,
            TextSize::from_setting(value).map(TextSize::as_str),
        ),
        "motion_speed" => (
            MOTION_SPEED_SETTING_KEY,
            MotionSpeed::from_setting(value).map(MotionSpeed::as_str),
        ),
        "update_channel" => (
            UPDATE_CHANNEL_SETTING_KEY,
            UpdateChannel::from_setting(value).map(UpdateChannel::as_str),
        ),
        _ => return Err(UI_PREFERENCE_UNKNOWN_KEY.to_string()),
    };
    stored
        .map(|stored| (storage_key, stored))
        .ok_or_else(|| UI_PREFERENCE_INVALID_VALUE.to_string())
}

fn save_ui_preference(store: &Store, key: &str, value: &str) -> Result<(), String> {
    let (storage_key, stored) = ui_preference_setting(key, value)?;
    store
        .set_setting_value(storage_key, stored)
        .map_err(|error| error.to_string())
}

fn save_theme_preference(store: &Store, theme: ThemePreference) -> Result<(), StoreError> {
    store.set_setting_value(THEME_SETTING_KEY, theme.as_str())
}

fn save_duration_format_preference(
    store: &Store,
    duration_format: DurationFormat,
) -> Result<(), StoreError> {
    store.set_setting_value(DURATION_FORMAT_SETTING_KEY, duration_format.as_str())
}

fn bool_setting_from_store(
    store: &Store,
    key: &str,
    default_value: bool,
) -> Result<(bool, bool), StoreError> {
    let Some(value) = store.setting_value(key)? else {
        return Ok((default_value, false));
    };

    match value.as_str() {
        "true" => Ok((true, true)),
        "false" => Ok((false, true)),
        _ => Ok((default_value, false)),
    }
}

fn software_list_command_error(error: StoreError) -> String {
    match error {
        StoreError::SoftwareIdentityListConflict {
            conflicting_list: "hidden",
            ..
        } => "software_conflict_hidden".to_string(),
        StoreError::SoftwareIdentityListConflict {
            conflicting_list: "focused",
            ..
        } => "software_conflict_focused".to_string(),
        error => error.to_string(),
    }
}

/// Live statuses apply to today only; on a past day every app is closed.
fn dashboard_summary_from_store(
    store: &Store,
    day: SummaryDay,
    runtime_status_by_app_id: &HashMap<i64, AppRuntimeStatus>,
    last_scan_succeeded: Option<bool>,
) -> Result<DashboardSummary, StoreError> {
    let no_statuses = HashMap::new();
    let (summaries, daily_usage, statuses) = if day.is_today {
        (
            store.app_usage_summary_for_date(day.start, day.until, day.date)?,
            store.daily_system_usage(day.date)?,
            runtime_status_by_app_id,
        )
    } else if has_data_on(store, day.date)? {
        (
            store.app_usage_summary_for_past_day(day.start, day.until, day.date)?,
            store.daily_system_usage(day.date)?,
            &no_statuses,
        )
    } else {
        (Vec::new(), None, &no_statuses)
    };
    let apps = summaries
        .into_iter()
        .map(|summary| AppUsageRow::from_summary(summary, statuses))
        .collect::<Vec<_>>();

    Ok(DashboardSummary {
        last_scan_succeeded,
        product_title: "全局软件计时器".to_string(),
        locale: "zh-CN".to_string(),
        usage_date: day.date.to_string(),
        is_today: day.is_today,
        most_used: most_used_today(&apps),
        recorded_today_seconds: daily_usage
            .as_ref()
            .map(|usage| usage.recorded_seconds)
            .unwrap_or(0),
        active_today_seconds: daily_usage
            .as_ref()
            .map(|usage| usage.active_seconds)
            .unwrap_or(0),
        apps,
    })
}

/// Today's keyboard/mouse-active focus picks the app, so an always-on tray app
/// with large runtime does not win; falls back to today's runtime.
fn most_used_today(apps: &[AppUsageRow]) -> Option<AppUsageRow> {
    apps.iter()
        .filter(|app| app.today_seconds > 0 || app.active_today_seconds > 0)
        .min_by(|left, right| {
            right
                .active_today_seconds
                .cmp(&left.active_today_seconds)
                .then_with(|| right.today_seconds.cmp(&left.today_seconds))
                .then_with(|| left.display_name.cmp(&right.display_name))
        })
        .cloned()
}

fn software_page_summary_from_store(
    store: &Store,
    day_start_utc: DateTime<Utc>,
    now_utc: DateTime<Utc>,
    runtime_status_by_app_id: &HashMap<i64, AppRuntimeStatus>,
) -> Result<SoftwarePageSummary, StoreError> {
    let usage_date = day_start_utc.with_timezone(&Local).date_naive();
    let rows =
        store.software_page_rows(day_start_utc, now_utc, usage_date, runtime_status_by_app_id)?;

    Ok(SoftwarePageSummary {
        focused: rows
            .focused
            .into_iter()
            .map(|row| SoftwarePageRowDto::from_row(row, runtime_status_by_app_id))
            .collect(),
        hidden: rows
            .hidden
            .into_iter()
            .map(|row| SoftwarePageRowDto::from_row(row, runtime_status_by_app_id))
            .collect(),
        discovered: rows
            .discovered
            .into_iter()
            .map(|row| SoftwarePageRowDto::from_row(row, runtime_status_by_app_id))
            .collect(),
    })
}

/// Days before the first `daily_system_usage` row have no data to show.
fn has_data_on(store: &Store, date: NaiveDate) -> Result<bool, StoreError> {
    Ok(store.data_start_date()?.is_some_and(|start| date >= start))
}

fn calendar_summary_from_store(
    store: &Store,
    today: NaiveDate,
) -> Result<CalendarSummary, StoreError> {
    Ok(CalendarSummary {
        today: today.to_string(),
        data_start_date: store.data_start_date()?.map(|date| date.to_string()),
    })
}

/// The local day a date-browsing summary reads: today up to `now`, or a past
/// day up to its end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct SummaryDay {
    date: NaiveDate,
    start: DateTime<Utc>,
    until: DateTime<Utc>,
    is_today: bool,
}

impl SummaryDay {
    /// `date` is the requested local `YYYY-MM-DD` in `tz`; `None` means today.
    fn resolve_in<Tz: TimeZone>(
        date: Option<&str>,
        now: DateTime<Utc>,
        tz: &Tz,
    ) -> Result<Self, String> {
        let today = now.with_timezone(tz).date_naive();
        let date = parse_view_date(date, today)?;
        let (start, end) = local_date_bounds_in(date, tz);
        let is_today = date == today;
        Ok(Self {
            date,
            start,
            until: if is_today { now } else { end },
            is_today,
        })
    }
}

/// `None` is today. A malformed date or one after today is `day_invalid_date`.
fn parse_view_date(value: Option<&str>, today: NaiveDate) -> Result<NaiveDate, String> {
    let Some(value) = value else {
        return Ok(today);
    };
    parse_local_date(value)
        .filter(|date| *date <= today)
        .ok_or_else(|| DAY_INVALID_DATE.to_string())
}

/// DST-safe: where midnight is skipped, the day starts at its first local hour.
fn local_day_start_utc() -> DateTime<Utc> {
    local_date_start_utc(Local::now().date_naive())
}

/// The instant `date` starts in local time.
fn local_date_start_utc(date: NaiveDate) -> DateTime<Utc> {
    local_date_bounds_in(date, &Local).0
}

/// The UTC instants a local date starts and ends in `tz`. Where a DST change
/// skips midnight, a day starts at the first local hour that exists; where it
/// repeats midnight, at the earlier instant.
pub fn local_date_bounds_in<Tz: TimeZone>(
    date: NaiveDate,
    tz: &Tz,
) -> (DateTime<Utc>, DateTime<Utc>) {
    let start_of = |date: NaiveDate| {
        (0..24)
            .find_map(|hour| {
                tz.from_local_datetime(&date.and_hms_opt(hour, 0, 0)?)
                    .earliest()
            })
            .map(|start| start.with_timezone(&Utc))
            .unwrap_or_else(|| Utc.from_utc_datetime(&date.and_time(NaiveTime::MIN)))
    };
    let end = date.succ_opt().map_or(DateTime::<Utc>::MAX_UTC, start_of);
    (start_of(date), end)
}

/// Strict `YYYY-MM-DD`; chrono alone also accepts unpadded fields and signed
/// years of five or more digits, whose range arithmetic can overflow.
fn parse_local_date(value: &str) -> Option<NaiveDate> {
    if value.len() != 10 {
        return None;
    }
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .ok()
        .filter(|date| date.to_string() == value)
}

/// One local day of the timeline. Dates are local `YYYY-MM-DD`; instants are
/// millisecond RFC 3339 ending in `+00:00`, the format the tables store.
#[derive(Debug, Clone, Serialize)]
pub struct TimelineSummary {
    pub date: String,
    pub day_start: String,
    pub day_end: String,
    pub generated_at: String,
    /// `before_collection`, `collection_started` or `collected`.
    pub day_status: String,
    pub collection_started_at: Option<String>,
    pub first_recorded_date: Option<String>,
    pub segments: Vec<TimelineSegmentDto>,
    pub focus_segments: Vec<FocusSegmentDto>,
    pub active_segments: Vec<ActiveSegmentDto>,
    pub running: Vec<RunningSoftwareDto>,
    pub software: Vec<TimelineSoftwareDto>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TimelineSegmentDto {
    pub start: String,
    pub end: String,
    pub seconds: i64,
    pub focus_identity_key: Option<String>,
    pub focus_hidden: bool,
    pub is_active: bool,
    pub start_reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FocusSegmentDto {
    pub start: String,
    pub end: String,
    pub seconds: i64,
    pub focus_identity_key: Option<String>,
    pub focus_hidden: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ActiveSegmentDto {
    pub start: String,
    pub end: String,
    pub seconds: i64,
    pub is_active: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunningSoftwareDto {
    pub identity_key: String,
    pub intervals: Vec<RunningIntervalDto>,
    pub window_intervals: Vec<WindowIntervalDto>,
    pub window_seconds: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct RunningIntervalDto {
    pub start: String,
    pub end: String,
    pub open: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct WindowIntervalDto {
    pub start: String,
    pub end: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct TimelineSoftwareDto {
    pub identity_key: String,
    pub display_name: String,
    pub icon_url: Option<String>,
    pub is_hidden: bool,
}

#[tauri::command(async)]
pub fn get_timeline_summary(
    state: State<'_, AppState>,
    date: String,
    include_hidden: bool,
) -> Result<TimelineSummary, String> {
    let store = crate::app_state::lock_recovering(&state.summary_store);
    let transaction = store.savepoint().map_err(|error| error.to_string())?;
    let summary = timeline_summary_from_store(&store, &date, include_hidden, Utc::now())?;
    transaction.commit().map_err(|error| error.to_string())?;
    Ok(summary)
}

fn timeline_summary_from_store(
    store: &Store,
    date: &str,
    include_hidden: bool,
    now: DateTime<Utc>,
) -> Result<TimelineSummary, String> {
    let date = parse_local_date(date).ok_or_else(|| TIMELINE_INVALID_DATE.to_string())?;
    timeline_summary_for_date(store, date, include_hidden, now).map_err(|error| error.to_string())
}

fn timeline_instant(value: DateTime<Utc>) -> String {
    value.to_rfc3339_opts(SecondsFormat::Millis, false)
}

/// A stored segment as the summary returns it: hidden focus already masked.
#[derive(Debug, Clone)]
struct SummarySegment {
    id: i64,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    seconds: i64,
    focus_identity_key: Option<String>,
    focus_hidden: bool,
    is_active: bool,
    start_reason: String,
}

fn timeline_summary_for_date(
    store: &Store,
    date: NaiveDate,
    include_hidden: bool,
    now: DateTime<Utc>,
) -> Result<TimelineSummary, StoreError> {
    let (day_start, day_end) = local_date_bounds_in(date, &Local);
    let first_segment = store.first_timeline_segment()?;
    let day_status = match first_segment {
        Some((first_date, _)) if date > first_date => "collected",
        Some((first_date, _)) if date == first_date => "collection_started",
        _ => "before_collection",
    };
    let hidden: HashSet<String> = store.hidden_software_identity_keys()?.into_iter().collect();
    // Segments are returned whole: one written under another time zone may
    // reach past this day's bounds, and clipping it would break the totals.
    let segments: Vec<SummarySegment> = store
        .timeline_segments_for_date(date)?
        .into_iter()
        .map(|segment| {
            let focus_hidden = !include_hidden
                && segment
                    .focus_identity_key
                    .as_ref()
                    .is_some_and(|key| hidden.contains(key));
            SummarySegment {
                id: segment.id,
                start: segment.start,
                end: segment.end,
                seconds: segment.credited_seconds,
                focus_identity_key: segment.focus_identity_key.filter(|_| !focus_hidden),
                focus_hidden,
                is_active: segment.is_active,
                start_reason: segment.start_reason,
            }
        })
        .collect();
    let mut by_id = segments.clone();
    by_id.sort_by_key(|segment| segment.id);

    let mut running = running_software(
        store.session_intervals_overlapping(day_start, day_end)?,
        store.timeline_window_spans_for_date(date)?,
        &store.identity_keys_with_tracked_member()?,
        (day_start, day_end),
    );
    if !include_hidden {
        running.retain(|entry| !hidden.contains(&entry.identity_key));
    }

    let mut software_keys: Vec<String> = segments
        .iter()
        .filter_map(|segment| segment.focus_identity_key.clone())
        .chain(running.iter().map(|entry| entry.identity_key.clone()))
        .collect();
    software_keys.sort();
    software_keys.dedup();
    let labels = SoftwareLabels(store.software_identity_labels()?);
    let software = software_keys
        .into_iter()
        .map(|identity_key| TimelineSoftwareDto {
            display_name: labels.display_name(&identity_key),
            icon_url: labels.icon_url(&identity_key),
            is_hidden: hidden.contains(&identity_key),
            identity_key,
        })
        .collect();

    Ok(TimelineSummary {
        date: date.to_string(),
        day_start: timeline_instant(day_start),
        day_end: timeline_instant(day_end),
        generated_at: timeline_instant(now),
        day_status: day_status.to_string(),
        collection_started_at: first_segment.map(|(_, start)| timeline_instant(start)),
        first_recorded_date: store.data_start_date()?.map(|date| date.to_string()),
        segments: segments
            .iter()
            .map(|segment| TimelineSegmentDto {
                start: timeline_instant(segment.start),
                end: timeline_instant(segment.end),
                seconds: segment.seconds,
                focus_identity_key: segment.focus_identity_key.clone(),
                focus_hidden: segment.focus_hidden,
                is_active: segment.is_active,
                start_reason: segment.start_reason.clone(),
            })
            .collect(),
        focus_segments: merge_focus_segments(&by_id),
        active_segments: merge_active_segments(&by_id),
        running,
        software,
    })
}

/// Window spans this close together are one stretch: rows of merged versions
/// overlap, and consecutive rows meet within a fraction of a second.
const WINDOW_SPAN_JOIN_TOLERANCE: Duration = Duration::seconds(1);

/// Per identity, in key order: its sessions clipped to the day and unioned,
/// and its window spans unioned then clipped. `window_seconds` sums the spans'
/// credit unclipped, so it matches the day's `foreground_seconds`. Window spans
/// of identities without a tracked member app are left out, like their sessions.
fn running_software(
    sessions: Vec<SessionInterval>,
    spans: Vec<TimelineWindowSpan>,
    tracked: &HashSet<String>,
    (day_start, day_end): (DateTime<Utc>, DateTime<Utc>),
) -> Vec<RunningSoftwareDto> {
    let mut by_identity: BTreeMap<String, (Vec<SessionInterval>, Vec<TimelineWindowSpan>)> =
        BTreeMap::new();
    for session in sessions {
        by_identity
            .entry(session.identity_key.clone())
            .or_default()
            .0
            .push(session);
    }
    for span in spans {
        if tracked.contains(&span.identity_key) {
            by_identity
                .entry(span.identity_key.clone())
                .or_default()
                .1
                .push(span);
        }
    }
    by_identity
        .into_iter()
        .map(|(identity_key, (sessions, spans))| RunningSoftwareDto {
            intervals: session_union(sessions, day_start, day_end),
            window_seconds: spans.iter().map(|span| span.credited_seconds).sum(),
            window_intervals: window_union(spans, day_start, day_end),
            identity_key,
        })
        // A session that only touched the day's start leaves nothing to show.
        .filter(|entry| !entry.intervals.is_empty() || entry.window_seconds > 0)
        .collect()
}

/// Clips each session to the day, drops closed ones left empty (one that ended
/// exactly at the day's start), keeps an open one even at zero length, and
/// unions the rest; a union is open when any of its sessions is.
fn session_union(
    sessions: Vec<SessionInterval>,
    day_start: DateTime<Utc>,
    day_end: DateTime<Utc>,
) -> Vec<RunningIntervalDto> {
    let mut clipped: Vec<(DateTime<Utc>, DateTime<Utc>, bool)> = sessions
        .into_iter()
        .filter_map(|session| {
            let start = session.start.max(day_start);
            let end = session.end.min(day_end).max(start);
            (end > start || session.open).then_some((start, end, session.open))
        })
        .collect();
    clipped.sort_by_key(|(start, _, _)| *start);
    let mut union: Vec<(DateTime<Utc>, DateTime<Utc>, bool)> = Vec::new();
    for (start, end, open) in clipped {
        match union.last_mut() {
            Some((_, last_end, last_open)) if start <= *last_end => {
                *last_end = (*last_end).max(end);
                *last_open |= open;
            }
            _ => union.push((start, end, open)),
        }
    }
    union
        .into_iter()
        .map(|(start, end, open)| RunningIntervalDto {
            start: timeline_instant(start),
            end: timeline_instant(end),
            open,
        })
        .collect()
}

/// Unions window spans that overlap or nearly meet, then clips them to the day.
fn window_union(
    mut spans: Vec<TimelineWindowSpan>,
    day_start: DateTime<Utc>,
    day_end: DateTime<Utc>,
) -> Vec<WindowIntervalDto> {
    spans.sort_by_key(|span| (span.start, span.id));
    let mut union: Vec<(DateTime<Utc>, DateTime<Utc>)> = Vec::new();
    for span in spans {
        match union.last_mut() {
            Some((_, last_end)) if span.start <= *last_end + WINDOW_SPAN_JOIN_TOLERANCE => {
                *last_end = (*last_end).max(span.end);
            }
            _ => union.push((span.start, span.end)),
        }
    }
    union
        .into_iter()
        .filter_map(|(start, end)| {
            let (start, end) = (start.max(day_start), end.min(day_end));
            (end > start).then(|| WindowIntervalDto {
                start: timeline_instant(start),
                end: timeline_instant(end),
            })
        })
        .collect()
}

/// Folds rows into the row before them by id when `joins` says so, then
/// orders the groups by start and first id. Returns (first row, end, seconds).
fn merge_segments(
    by_id: &[SummarySegment],
    joins: impl Fn(&SummarySegment, &SummarySegment) -> bool,
) -> Vec<(&SummarySegment, DateTime<Utc>, i64)> {
    let mut groups: Vec<(&SummarySegment, DateTime<Utc>, i64)> = Vec::new();
    for segment in by_id {
        match groups.last_mut() {
            Some((first, end, seconds)) if joins(first, segment) => {
                *end = segment.end;
                *seconds += segment.seconds;
            }
            _ => groups.push((segment, segment.end, segment.seconds)),
        }
    }
    groups.sort_by_key(|(first, _, _)| (first.start, first.id));
    groups
}

/// The focus band: an activity change keeps the focus, so it joins the row before.
fn merge_focus_segments(by_id: &[SummarySegment]) -> Vec<FocusSegmentDto> {
    merge_segments(by_id, |_, next| next.start_reason == "activity_changed")
        .into_iter()
        .map(|(first, end, seconds)| FocusSegmentDto {
            start: timeline_instant(first.start),
            end: timeline_instant(end),
            seconds,
            focus_identity_key: first.focus_identity_key.clone(),
            focus_hidden: first.focus_hidden,
        })
        .collect()
}

/// The active band: a focus change that keeps the activity state joins the row before.
fn merge_active_segments(by_id: &[SummarySegment]) -> Vec<ActiveSegmentDto> {
    merge_segments(by_id, |first, next| {
        next.start_reason == "focus_changed" && next.is_active == first.is_active
    })
    .into_iter()
    .map(|(first, end, seconds)| ActiveSegmentDto {
        start: timeline_instant(first.start),
        end: timeline_instant(end),
        seconds,
        is_active: first.is_active,
    })
    .collect()
}

/// Hidden identities to leave out, or none when hidden software is included.
fn excluded_identities(store: &Store, include_hidden: bool) -> Result<HashSet<String>, StoreError> {
    if include_hidden {
        return Ok(HashSet::new());
    }
    Ok(store.hidden_software_identity_keys()?.into_iter().collect())
}

fn without<V>(mut map: HashMap<String, V>, excluded: &HashSet<String>) -> HashMap<String, V> {
    map.retain(|key, _| !excluded.contains(key));
    map
}

/// Display names and icons per identity; unknown identities show their key.
struct SoftwareLabels(HashMap<String, (String, String)>);

impl SoftwareLabels {
    fn display_name(&self, identity_key: &str) -> String {
        self.0
            .get(identity_key)
            .map_or_else(|| identity_key.to_string(), |(name, _)| name.clone())
    }

    fn icon_url(&self, identity_key: &str) -> Option<String> {
        self.0
            .get(identity_key)
            .and_then(|(_, path)| icon_url(path))
    }

    fn display_names(&self) -> HashMap<String, String> {
        self.0
            .iter()
            .map(|(key, (name, _))| (key.clone(), name.clone()))
            .collect()
    }
}

/// `identity_key -> process_name` of every known identity.
fn process_names(store: &Store) -> Result<HashMap<String, String>, StoreError> {
    Ok(store
        .software_identity_names()?
        .into_iter()
        .map(|(key, _, process_name)| (key, process_name))
        .collect())
}

fn parse_statistics_range(start: &str, end: &str) -> Result<DateRange, String> {
    parse_local_date(start)
        .zip(parse_local_date(end))
        .and_then(|(start, end)| DateRange::new(start, end).ok())
        .ok_or_else(|| STATISTICS_INVALID_RANGE.to_string())
}

fn statistics_summary_from_store(
    store: &Store,
    start: &str,
    end: &str,
    include_hidden: bool,
) -> Result<StatisticsSummary, String> {
    let range = parse_statistics_range(start, end)?;
    statistics_summary_for_range(store, range, include_hidden).map_err(|error| error.to_string())
}

fn statistics_export_from_store(
    store: &Store,
    start: &str,
    end: &str,
    include_hidden: bool,
) -> Result<StatisticsExport, String> {
    let range = parse_statistics_range(start, end)?;
    statistics_export_for_range(store, range, include_hidden).map_err(|error| error.to_string())
}

fn statistics_export_for_range(
    store: &Store,
    range: DateRange,
    include_hidden: bool,
) -> Result<StatisticsExport, StoreError> {
    let excluded = excluded_identities(store, include_hidden)?;
    let usage: Vec<SoftwareDayUsage> = store
        .software_daily_usage_range(range.start, range.end)?
        .into_iter()
        .filter(|row| {
            !excluded.contains(&row.identity_key)
                && (row.focused_seconds != 0
                    || row.window_seconds != 0
                    || row.background_seconds != 0)
        })
        .collect();
    let labels = SoftwareLabels(store.software_identity_labels()?);
    let process_names = process_names(store)?;
    let process_name = |key: &str| process_names.get(key).cloned().unwrap_or_default();
    let used_days = statistics::used_days(
        usage
            .iter()
            .map(|row| (row.identity_key.as_str(), row.focused_seconds)),
    );

    // (focus, window, background) per identity
    let mut totals: HashMap<&str, (i64, i64, i64)> = HashMap::new();
    for row in &usage {
        let total = totals.entry(row.identity_key.as_str()).or_default();
        total.0 += row.focused_seconds;
        total.1 += row.window_seconds;
        total.2 += row.background_seconds;
    }
    let mut software: Vec<StatisticsExportSoftware> = totals
        .into_iter()
        .map(
            |(key, (focused, window, background))| StatisticsExportSoftware {
                identity_key: key.to_string(),
                display_name: labels.display_name(key),
                process_name: process_name(key),
                focused_seconds: focused,
                window_seconds: window,
                background_seconds: background,
                used_days: used_days.get(key).copied().unwrap_or(0),
            },
        )
        .collect();
    software.sort_by(|a, b| {
        b.focused_seconds
            .cmp(&a.focused_seconds)
            .then_with(|| b.window_seconds.cmp(&a.window_seconds))
            .then_with(|| a.display_name.cmp(&b.display_name))
            .then_with(|| a.identity_key.cmp(&b.identity_key))
    });

    let mut days: Vec<StatisticsExportDay> = usage
        .into_iter()
        .map(|row| StatisticsExportDay {
            date: row.date.to_string(),
            display_name: labels.display_name(&row.identity_key),
            process_name: process_name(&row.identity_key),
            identity_key: row.identity_key,
            focused_seconds: row.focused_seconds,
            window_seconds: row.window_seconds,
            background_seconds: row.background_seconds,
        })
        .collect();
    // `YYYY-MM-DD` strings sort in date order.
    days.sort_by(|a, b| {
        a.date
            .cmp(&b.date)
            .then_with(|| b.focused_seconds.cmp(&a.focused_seconds))
            .then_with(|| a.display_name.cmp(&b.display_name))
            .then_with(|| a.identity_key.cmp(&b.identity_key))
    });

    Ok(StatisticsExport {
        start: range.start.to_string(),
        end: range.end.to_string(),
        software,
        days,
    })
}

fn statistics_summary_for_range(
    store: &Store,
    range: DateRange,
    include_hidden: bool,
) -> Result<StatisticsSummary, StoreError> {
    let previous = range.previous();
    let data_start = store.data_start_date()?;
    let detail_start = store.software_detail_start_date()?;
    let has_software_detail = |date: NaiveDate| detail_start.is_some_and(|start| date >= start);
    let previous_covered_from =
        |first: Option<NaiveDate>| first.is_some_and(|first| previous.start >= first);
    let software_comparison_available = previous_covered_from(detail_start);

    let system: HashMap<NaiveDate, DailySystemUsage> = store
        .daily_system_usage_range(range.start, range.end)?
        .into_iter()
        .map(|usage| (usage.date, usage))
        .collect();
    let bounds: HashMap<NaiveDate, (DateTime<Utc>, DateTime<Utc>)> = store
        .daily_recorded_bounds_range(range.start, range.end)?
        .into_iter()
        .map(|(date, first, last)| (date, (first, last)))
        .collect();
    let days = range
        .dates()
        .map(|date| {
            let usage = system.get(&date);
            let bound = bounds.get(&date);
            StatisticsDayDto {
                date: date.to_string(),
                recorded_seconds: usage.map_or(0, |usage| usage.recorded_seconds),
                active_seconds: usage.map_or(0, |usage| usage.active_seconds),
                tracker_uptime_seconds: usage.map_or(0, |usage| usage.tracker_uptime_seconds),
                first_recorded_at: bound.map(|(first, _)| first.to_rfc3339()),
                last_recorded_at: bound.map(|(_, last)| last.to_rfc3339()),
                has_software_detail: has_software_detail(date),
            }
        })
        .collect::<Vec<_>>();
    let previous_usage = store.daily_system_usage_range(previous.start, previous.end)?;

    let excluded = excluded_identities(store, include_hidden)?;
    let focus = without(
        store.software_focus_seconds_range(range.start, range.end)?,
        &excluded,
    );
    let previous_focus = without(
        store.software_focus_seconds_range(previous.start, previous.end)?,
        &excluded,
    );
    let window = without(
        store.software_window_seconds_range(range.start, range.end)?,
        &excluded,
    );
    let sessions = store
        .sessions_started_between(
            local_date_start_utc(range.start),
            local_date_start_utc(range.end + Duration::days(1)),
        )?
        .into_iter()
        .filter(|(key, _)| !excluded.contains(key))
        .collect::<Vec<_>>();
    let labels = SoftwareLabels(store.software_identity_labels()?);

    Ok(StatisticsSummary {
        start: range.start.to_string(),
        end: range.end.to_string(),
        days_count: days.len() as u32,
        previous_start: previous.start.to_string(),
        previous_end: previous.end.to_string(),
        data_start_date: data_start.map(|date| date.to_string()),
        software_detail_start_date: detail_start.map(|date| date.to_string()),
        days_without_software_detail: days.iter().filter(|day| !day.has_software_detail).count()
            as u32,
        system_comparison_available: previous_covered_from(data_start),
        software_comparison_available,
        previous_recorded_seconds: previous_usage
            .iter()
            .map(|usage| usage.recorded_seconds)
            .sum(),
        previous_active_seconds: previous_usage
            .iter()
            .map(|usage| usage.active_seconds)
            .sum(),
        days,
        ranking: statistics::rank_software(
            &focus,
            &previous_focus,
            &window,
            &labels.display_names(),
            software_comparison_available,
        )
        .into_iter()
        .map(|entry| RankingRowDto {
            display_name: labels.display_name(&entry.identity_key),
            icon_url: labels.icon_url(&entry.identity_key),
            identity_key: entry.identity_key,
            rank: entry.rank,
            previous_rank: entry.previous_rank,
            is_new: entry.is_new,
            focused_seconds: entry.focused_seconds,
            previous_focused_seconds: entry.previous_focused_seconds,
            window_seconds: entry.window_seconds,
        })
        .collect(),
        idle_open: statistics::idle_open(&window, &focus)
            .into_iter()
            .map(|entry| IdleOpenRowDto {
                display_name: labels.display_name(&entry.identity_key),
                icon_url: labels.icon_url(&entry.identity_key),
                identity_key: entry.identity_key,
                window_seconds: entry.window_seconds,
                focused_seconds: entry.focused_seconds,
                idle_seconds: entry.idle_seconds,
            })
            .collect(),
        sessions: statistics::session_stats(&sessions)
            .into_iter()
            .map(|entry| SessionStatRowDto {
                display_name: labels.display_name(&entry.identity_key),
                icon_url: labels.icon_url(&entry.identity_key),
                identity_key: entry.identity_key,
                launch_count: entry.launch_count,
                average_seconds: entry.average_seconds,
                longest_seconds: entry.longest_seconds,
            })
            .collect(),
    })
}

fn achievements_summary_from_store(
    store: &Store,
    heatmap_days: u32,
    include_hidden: bool,
    today: NaiveDate,
) -> Result<AchievementsSummary, String> {
    if !statistics::HEATMAP_DAY_OPTIONS.contains(&heatmap_days) {
        return Err(ACHIEVEMENTS_INVALID_HEATMAP_DAYS.to_string());
    }
    achievements_summary_for_days(store, heatmap_days, include_hidden, today)
        .map_err(|error| error.to_string())
}

fn achievements_summary_for_days(
    store: &Store,
    heatmap_days: u32,
    include_hidden: bool,
    today: NaiveDate,
) -> Result<AchievementsSummary, StoreError> {
    let active_days: Vec<(NaiveDate, i64)> = match store.data_start_date()? {
        Some(start) => store
            .daily_system_usage_range(start, today)?
            .into_iter()
            .map(|usage| (usage.date, usage.active_seconds))
            .collect(),
        None => Vec::new(),
    };
    let active_by_date: HashMap<NaiveDate, i64> = active_days.iter().copied().collect();
    let heatmap = (today - Duration::days(i64::from(heatmap_days) - 1))
        .iter_days()
        .take(heatmap_days as usize)
        .map(|date| HeatmapDayDto {
            date: date.to_string(),
            active_seconds: active_by_date.get(&date).copied().unwrap_or(0),
        })
        .collect();
    let streaks = statistics::streaks(&active_days, today);
    // The highest value wins; on a tie the earliest day stays the record.
    let best_active_day = active_days
        .iter()
        .filter(|(_, seconds)| *seconds > 0)
        .max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(&a.0)))
        .map(|(date, seconds)| DayRecordDto {
            date: date.to_string(),
            seconds: *seconds,
        });

    let excluded = excluded_identities(store, include_hidden)?;
    let focus_daily = store
        .software_focus_daily()?
        .into_iter()
        .filter(|(key, _, _)| !excluded.contains(key))
        .collect::<Vec<_>>();
    let (new_software, dormant_software) = match store.software_detail_start_date()? {
        Some(detail_start) => statistics::comings_and_goings(
            &without(store.software_window_date_bounds()?, &excluded),
            today,
            detail_start,
        ),
        None => (Vec::new(), Vec::new()),
    };
    let labels = SoftwareLabels(store.software_identity_labels()?);
    let software_ref = |row: SoftwareDate| SoftwareRefDto {
        display_name: labels.display_name(&row.identity_key),
        icon_url: labels.icon_url(&row.identity_key),
        identity_key: row.identity_key,
        date: row.date.to_string(),
    };

    Ok(AchievementsSummary {
        today: today.to_string(),
        heatmap_days,
        heatmap,
        streak_threshold_seconds: statistics::STREAK_MIN_ACTIVE_SECONDS,
        current_streak_days: streaks.current_days,
        current_streak_start: streaks.current_start.map(|date| date.to_string()),
        longest_streak_days: streaks.longest_days,
        longest_streak_start: streaks.longest_start.map(|date| date.to_string()),
        longest_streak_end: streaks.longest_end.map(|date| date.to_string()),
        best_active_day,
        best_software_day: focus_daily
            .iter()
            .max_by(|a, b| {
                a.2.cmp(&b.2)
                    .then_with(|| b.1.cmp(&a.1))
                    .then_with(|| b.0.cmp(&a.0))
            })
            .map(|(key, date, seconds)| SoftwareDayRecordDto {
                identity_key: key.clone(),
                display_name: labels.display_name(key),
                icon_url: labels.icon_url(key),
                date: date.to_string(),
                seconds: *seconds,
            }),
        milestone_hours: statistics::MILESTONE_HOURS.to_vec(),
        milestones: statistics::milestones(&focus_daily)
            .into_iter()
            .map(|entry| MilestoneRowDto {
                display_name: labels.display_name(&entry.identity_key),
                icon_url: labels.icon_url(&entry.identity_key),
                identity_key: entry.identity_key,
                focused_seconds: entry.focused_seconds,
                reached_hours: entry.reached_hours,
                reached_on: entry.reached_on.map(|date| date.to_string()),
                next_hours: entry.next_hours,
            })
            .collect(),
        new_software: new_software.into_iter().map(software_ref).collect(),
        dormant_software: dormant_software.into_iter().map(software_ref).collect(),
    })
}

/// Software with a focus milestone reached, from all history, with the same
/// tier and reached day as the achievements milestone shelf but not limited.
fn milestone_software_from_store(
    store: &Store,
    include_hidden: bool,
) -> Result<Vec<MilestoneSoftware>, StoreError> {
    let excluded = excluded_identities(store, include_hidden)?;
    let focus_daily = store
        .software_focus_daily()?
        .into_iter()
        .filter(|(key, _, _)| !excluded.contains(key))
        .collect::<Vec<_>>();
    let used_days = statistics::used_days(
        focus_daily
            .iter()
            .map(|(key, _, seconds)| (key.as_str(), *seconds)),
    );
    let labels = SoftwareLabels(store.software_identity_labels()?);
    let process_names = process_names(store)?;

    Ok(statistics::reached_milestones(&focus_daily)
        .into_iter()
        .filter_map(|entry| {
            let tier_hours = u32::try_from(entry.reached_hours?).ok()?;
            let reached_on = entry.reached_on?;
            Some(MilestoneSoftware {
                display_name: labels.display_name(&entry.identity_key),
                process_name: process_names
                    .get(&entry.identity_key)
                    .cloned()
                    .unwrap_or_default(),
                icon_url: labels.icon_url(&entry.identity_key),
                tier_hours,
                reached_on: reached_on.to_string(),
                total_focused_seconds: entry.focused_seconds,
                used_days: used_days.get(&entry.identity_key).copied().unwrap_or(0),
                identity_key: entry.identity_key,
            })
        })
        .collect())
}

impl AppUsageRow {
    fn from_summary(
        summary: AppUsageSummary,
        runtime_status_by_app_id: &HashMap<i64, AppRuntimeStatus>,
    ) -> Self {
        let status = runtime_status_for_summary(&summary, runtime_status_by_app_id);

        Self {
            app_id: summary.app_id,
            display_name: summary.display_name,
            process_name: summary.process_name,
            icon_url: icon_url(&summary.executable_path),
            total_seconds: summary.total_seconds,
            today_seconds: summary.today_seconds,
            active_today_seconds: summary.active_today_seconds,
            status,
            is_running: status.is_user_facing(),
        }
    }
}

impl SoftwarePageRowDto {
    fn from_row(
        row: SoftwarePageRow,
        runtime_status_by_app_id: &HashMap<i64, AppRuntimeStatus>,
    ) -> Self {
        let status = runtime_status_for_app_ids(&row.app_ids, runtime_status_by_app_id);

        Self {
            identity_key: row.identity_key,
            display_name: row.display_name,
            process_name: row.process_name,
            icon_url: icon_url(&row.executable_path),
            today_runtime_seconds: row.today_runtime_seconds,
            today_focused_seconds: row.today_focused_seconds,
            total_runtime_seconds: row.total_runtime_seconds,
            total_focused_seconds: row.total_focused_seconds,
            today_foreground_seconds: row.today_foreground_seconds,
            today_background_seconds: row.today_background_seconds,
            total_foreground_seconds: row.total_foreground_seconds,
            total_background_seconds: row.total_background_seconds,
            last_opened_at: row.last_opened_at.map(|value| value.to_rfc3339()),
            status,
            mark: row.mark,
        }
    }
}

fn runtime_status_for_summary(
    summary: &AppUsageSummary,
    runtime_status_by_app_id: &HashMap<i64, AppRuntimeStatus>,
) -> AppRuntimeStatus {
    runtime_status_for_app_ids(&summary.app_ids, runtime_status_by_app_id)
}

fn runtime_status_for_app_ids(
    app_ids: &[i64],
    runtime_status_by_app_id: &HashMap<i64, AppRuntimeStatus>,
) -> AppRuntimeStatus {
    let mut status = AppRuntimeStatus::Closed;

    for app_id in app_ids {
        let candidate = runtime_status_by_app_id
            .get(app_id)
            .copied()
            .unwrap_or(AppRuntimeStatus::Closed);
        if candidate.rank() > status.rank() {
            status = candidate;
        }
    }

    status
}

/// The reads behind the page commands, on a plain `Store` at a given time with
/// no live process sample, for integration tests that cannot build a Tauri
/// `State` (`tests/upgrade_matrix_tests.rs`).
#[doc(hidden)]
pub mod page_reads {
    use super::*;

    /// `get_dashboard_summary`; `date` `None` is the local day of `now`.
    pub fn dashboard(
        store: &Store,
        date: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<DashboardSummary, String> {
        dashboard_in(store, date, now, &Local)
    }

    /// `dashboard` with the day bounds taken in `tz` instead of the machine's zone.
    pub fn dashboard_in<Tz: TimeZone>(
        store: &Store,
        date: Option<&str>,
        now: DateTime<Utc>,
        tz: &Tz,
    ) -> Result<DashboardSummary, String> {
        let day = SummaryDay::resolve_in(date, now, tz)?;
        dashboard_summary_from_store(store, day, &HashMap::new(), None)
            .map_err(|error| error.to_string())
    }

    /// `get_background_page_summary`; `date` `None` is the local day of `now`.
    pub fn background_page(
        store: &Store,
        date: Option<&str>,
        now: DateTime<Utc>,
    ) -> Result<BackgroundPageSummary, String> {
        let day = SummaryDay::resolve_in(date, now, &Local)?;
        background_page_summary_from_store(store, day, Vec::new(), 4)
            .map_err(|error| error.to_string())
    }

    /// `get_software_page_summary` for the local day of `now`.
    pub fn software_page(store: &Store, now: DateTime<Utc>) -> Result<SoftwarePageSummary, String> {
        let day_start = local_date_start_utc(now.with_timezone(&Local).date_naive());
        software_page_summary_from_store(store, day_start, now, &HashMap::new())
            .map_err(|error| error.to_string())
    }

    pub fn calendar(store: &Store, today: NaiveDate) -> Result<CalendarSummary, String> {
        calendar_summary_from_store(store, today).map_err(|error| error.to_string())
    }

    pub fn timeline(
        store: &Store,
        date: &str,
        include_hidden: bool,
        now: DateTime<Utc>,
    ) -> Result<TimelineSummary, String> {
        timeline_summary_from_store(store, date, include_hidden, now)
    }

    pub fn statistics(
        store: &Store,
        start: &str,
        end: &str,
        include_hidden: bool,
    ) -> Result<StatisticsSummary, String> {
        statistics_summary_from_store(store, start, end, include_hidden)
    }

    pub fn statistics_export(
        store: &Store,
        start: &str,
        end: &str,
        include_hidden: bool,
    ) -> Result<StatisticsExport, String> {
        statistics_export_from_store(store, start, end, include_hidden)
    }

    pub fn achievements(
        store: &Store,
        heatmap_days: u32,
        include_hidden: bool,
        today: NaiveDate,
    ) -> Result<AchievementsSummary, String> {
        achievements_summary_from_store(store, heatmap_days, include_hidden, today)
    }

    pub fn milestone_software(
        store: &Store,
        include_hidden: bool,
    ) -> Result<Vec<MilestoneSoftware>, String> {
        milestone_software_from_store(store, include_hidden).map_err(|error| error.to_string())
    }

    pub fn app_settings(store: &Store) -> Result<AppSettings, String> {
        app_settings_from_store(store).map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod background_row_tests {
    use super::*;

    fn usage(key: &str, cpu: f64) -> BackgroundUsage {
        BackgroundUsage {
            family_key: key.into(),
            display_name: key.into(),
            process_name: format!("{key}.exe"),
            executable_path: format!(r"C:\Tools\{key}.exe"),
            running_seconds: 600,
            cpu_core_seconds: cpu,
            peak_memory_bytes: 1_000,
            peak_process_count: 3,
            last_seen_at: "2026-11-20T08:00:00+00:00".into(),
        }
    }

    #[test]
    fn overlays_live_samples_and_sorts_by_cpu_today() {
        let live = vec![BackgroundProcessGroup {
            family_key: "light".into(),
            display_name: "Light".into(),
            process_name: "light.exe".into(),
            executable_path: r"C:\Tools\light.exe".into(),
            process_count: 2,
            cpu_percent: 80.0,
            memory_bytes: 500,
        }];
        let rows = background_rows(vec![usage("light", 5.0), usage("heavy", 90.0)], live, 8);

        assert_eq!(rows[0].0.family_key, "heavy");
        assert!(!rows[0].0.is_running);
        assert_eq!(rows[0].0.memory_bytes, 1_000);
        let light = &rows[1].0;
        assert!(light.is_running);
        assert_eq!(light.process_count, 2);
        assert_eq!(light.cpu_percent, Some(10.0));
        assert_eq!(light.memory_bytes, 500);
        assert_eq!(light.today_running_seconds, 600);
        // The day's peaks stay peaks under the live overlay.
        assert_eq!(light.peak_process_count, 3);
        assert_eq!(light.peak_memory_bytes, 1_000);
    }

    #[test]
    fn a_live_sample_above_the_stored_peak_raises_it() {
        let live = vec![
            BackgroundProcessGroup {
                family_key: "light".into(),
                display_name: "Light".into(),
                process_name: "light.exe".into(),
                executable_path: r"C:\Tools\light.exe".into(),
                process_count: 5,
                cpu_percent: 1.0,
                memory_bytes: 4_000,
            },
            BackgroundProcessGroup {
                family_key: "fresh".into(),
                display_name: "Fresh".into(),
                process_name: "fresh.exe".into(),
                executable_path: r"C:\Tools\fresh.exe".into(),
                process_count: 2,
                cpu_percent: 1.0,
                memory_bytes: 700,
            },
        ];
        let rows = background_rows(vec![usage("light", 5.0)], live, 8);
        let row = |key: &str| {
            &rows
                .iter()
                .find(|(row, _)| row.family_key == key)
                .unwrap()
                .0
        };

        assert_eq!(row("light").peak_process_count, 5);
        assert_eq!(row("light").peak_memory_bytes, 4_000);
        assert_eq!(row("fresh").peak_process_count, 2);
        assert_eq!(row("fresh").peak_memory_bytes, 700);
    }
}

#[cfg(test)]
mod most_used_tests {
    use super::*;

    fn row(name: &str, total: i64, today: i64, active: i64) -> AppUsageRow {
        AppUsageRow {
            app_id: 0,
            display_name: name.into(),
            process_name: format!("{name}.exe"),
            icon_url: None,
            total_seconds: total,
            today_seconds: today,
            active_today_seconds: active,
            status: AppRuntimeStatus::Closed,
            is_running: false,
        }
    }

    fn picked(apps: &[AppUsageRow]) -> Option<String> {
        most_used_today(apps).map(|app| app.display_name)
    }

    #[test]
    fn active_time_beats_an_always_on_tray_app() {
        let apps = vec![
            row("BitDock", 2_000 * 3600, 10 * 3600, 0),
            row("Code", 50 * 3600, 2 * 3600, 600),
            row("Chrome", 80 * 3600, 3 * 3600, 300),
        ];

        assert_eq!(picked(&apps).as_deref(), Some("Code"));
    }

    #[test]
    fn active_ties_fall_back_to_today_then_name() {
        let apps = vec![
            row("Zed", 0, 100, 60),
            row("Code", 0, 200, 60),
            row("Atom", 0, 200, 60),
        ];

        assert_eq!(picked(&apps).as_deref(), Some("Atom"));
    }

    #[test]
    fn without_active_time_uses_largest_today_runtime() {
        let apps = vec![
            row("Legacy", 9_000 * 3600, 0, 0),
            row("BitDock", 100, 4 * 3600, 0),
            row("Code", 100, 3600, 0),
        ];

        assert_eq!(picked(&apps).as_deref(), Some("BitDock"));
    }

    #[test]
    fn nothing_ran_today_means_no_most_used() {
        let apps = vec![row("Legacy", 9_000 * 3600, 0, 0)];

        assert_eq!(picked(&apps), None);
        assert_eq!(picked(&[]), None);
    }
}

#[cfg(test)]
mod tests {
    /// Timing probe for the 5 s page polls on a real database copy. Run with
    /// `GST_BENCH_DB=<copy> cargo test --release bench_page_polls -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs GST_BENCH_DB"]
    fn bench_page_polls() {
        let Ok(path) = std::env::var("GST_BENCH_DB") else {
            return;
        };
        let store = Store::open_read_only(&path).expect("open bench db");
        let now = Utc::now();
        let day = super::SummaryDay::resolve_in(None, now, &Local).expect("today");
        let statuses = HashMap::new();
        let time = |label: &str, run: &mut dyn FnMut()| {
            run();
            let rounds = 20;
            let started = std::time::Instant::now();
            for _ in 0..rounds {
                run();
            }
            println!(
                "{label}: {:.2} ms",
                started.elapsed().as_secs_f64() * 1000.0 / rounds as f64
            );
        };
        time("dashboard", &mut || {
            dashboard_summary_from_store(&store, day, &statuses, Some(true)).expect("dashboard");
        });
        time("software page", &mut || {
            super::software_page_summary_from_store(
                &store,
                local_date_start_utc(day.date),
                now,
                &statuses,
            )
            .expect("software");
        });
        time("background page", &mut || {
            super::background_page_summary_from_store(&store, day, Vec::new(), 8)
                .expect("background");
        });
    }

    use super::{app_settings_for_build, update_channel_from_store, UpdateChannel};
    use super::{
        app_settings_from_store, dashboard_summary_from_store, grown_window_size,
        local_date_start_utc, save_duration_format_preference, save_theme_preference,
        save_ui_preference, software_list_command_error, text_size_window, AccentPreference,
        CloseBehavior, DurationFormat, EinkPalette, MotionSpeed, ReduceMotion, StartPage, TextSize,
        ThemePreference, WeekStart,
    };
    use crate::domain::AppRuntimeStatus;
    use crate::storage::{Store, StoreError};
    use chrono::{DateTime, Duration, Local, NaiveDate, TimeZone, Utc};
    use std::collections::HashMap;
    use tempfile::NamedTempFile;

    /// Today read from `start` up to `now`, dated by the local date of `start`.
    fn today_view(start: DateTime<Utc>, now: DateTime<Utc>) -> super::SummaryDay {
        super::SummaryDay {
            date: start.with_timezone(&Local).date_naive(),
            start,
            until: now,
            is_today: true,
        }
    }

    /// Run in a fresh process to include cold icon-cache behavior.
    #[test]
    #[ignore = "requires GST_BENCH_DB pointing to a disposable database snapshot"]
    fn benchmark_software_first_response() {
        let path = std::env::var("GST_BENCH_DB").expect("set GST_BENCH_DB");
        let store = Store::open_read_only(path).unwrap();
        let started = std::time::Instant::now();
        let transaction = store.savepoint().unwrap();
        let summary = super::software_page_summary_from_store(
            &store,
            super::local_day_start_utc(),
            Utc::now(),
            &HashMap::new(),
        )
        .unwrap();
        let payload = serde_json::to_vec(&summary).unwrap();
        transaction.commit().unwrap();
        println!(
            "{} discovered, {} bytes, {:?} first response",
            summary.discovered.len(),
            payload.len(),
            started.elapsed()
        );
    }

    /// Prints both statistics summaries for a database snapshot as JSON, to
    /// compare with independent SQL, and each call's first and warm median time.
    /// `GST_ACCEPT_END` is the last day (default 2026-11-21): the statistics
    /// range is the 30 days ending then, and achievements use it as today.
    #[test]
    #[ignore = "requires GST_BENCH_DB pointing to a disposable database snapshot"]
    fn real_database_statistics_acceptance() {
        let path = std::env::var("GST_BENCH_DB").expect("set GST_BENCH_DB");
        let end = std::env::var("GST_ACCEPT_END").unwrap_or_else(|_| "2026-11-21".to_string());
        let today = chrono::NaiveDate::parse_from_str(&end, "%Y-%m-%d").expect("GST_ACCEPT_END");
        let start = (today - chrono::Duration::days(29)).to_string();
        let store = Store::open_read_only(path).unwrap();

        // (first call, warm median of five) in milliseconds
        let timings_ms = |run: &dyn Fn()| {
            let mut times: Vec<f64> = (0..6)
                .map(|_| {
                    let started = std::time::Instant::now();
                    run();
                    started.elapsed().as_secs_f64() * 1000.0
                })
                .collect();
            let first = times.remove(0); // also warms the icon cache and SQLite pages
            times.sort_by(f64::total_cmp);
            (first, times[2])
        };
        let statistics_ms = timings_ms(&|| {
            let transaction = store.savepoint().unwrap();
            super::statistics_summary_from_store(&store, &start, &end, false).unwrap();
            transaction.commit().unwrap();
        });
        let achievements_ms = timings_ms(&|| {
            let transaction = store.savepoint().unwrap();
            super::achievements_summary_from_store(&store, 90, false, today).unwrap();
            transaction.commit().unwrap();
        });

        let statistics = super::statistics_summary_from_store(&store, &start, &end, false).unwrap();
        let achievements =
            super::achievements_summary_from_store(&store, 90, false, today).unwrap();
        println!(
            "ACCEPT_JSON {}",
            serde_json::json!({ "statistics": statistics, "achievements": achievements })
        );
        for (name, (first, warm)) in [
            ("statistics", statistics_ms),
            ("achievements", achievements_ms),
        ] {
            println!("{name}: first call {first:.1} ms, warm median of 5 {warm:.1} ms");
        }
    }

    /// Migrates a writable database copy from schema 2 to 3, checks that every
    /// table v0.3.0 had is unchanged, then times the timeline summary for a few
    /// historical dates. `GST_BENCH_DB` must point to a disposable copy, never
    /// the live database; `GST_ACCEPT_DATES` is an optional comma-separated
    /// list of dates (default: the first recorded date, a middle date and
    /// yesterday). Prints only dates, statuses, counts and timings: no
    /// software names, identity keys or durations.
    #[test]
    #[ignore = "requires GST_BENCH_DB pointing to a writable, disposable database copy"]
    fn real_database_timeline_acceptance() {
        let path = std::path::PathBuf::from(
            std::env::var("GST_BENCH_DB").expect("set GST_BENCH_DB to a disposable database copy"),
        );
        let copy = path.canonicalize().expect("GST_BENCH_DB exists");
        if let Ok(appdata) = std::env::var("APPDATA") {
            let live = std::path::Path::new(&appdata).join("com.globalsoftwaretimer.app");
            if let Ok(live) = live.canonicalize() {
                assert!(
                    !copy.starts_with(&live),
                    "GST_BENCH_DB points into the live data folder"
                );
            }
        }

        let raw = rusqlite::Connection::open(&copy).unwrap();
        let user_version = || {
            raw.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))
                .unwrap()
        };
        assert_eq!(user_version(), 2, "expected a v0.3.0 (schema 2) copy");
        let before = old_table_fingerprints(&raw);
        Store::open(&copy).unwrap().migrate().unwrap();
        assert_eq!(user_version(), 3);
        for table in ["timeline_segments", "timeline_window_spans"] {
            let rows: i64 = raw
                .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                    row.get(0)
                })
                .unwrap();
            assert_eq!(rows, 0, "{table} should start empty");
        }
        let after = old_table_fingerprints(&raw);
        for ((table, rows_before, hash_before), (_, rows_after, hash_after)) in
            before.iter().zip(&after)
        {
            assert_eq!(rows_before, rows_after, "{table} row count changed");
            assert_eq!(hash_before, hash_after, "{table} content changed");
        }
        println!("schema 2 -> 3: {} old tables unchanged", before.len());

        let store = Store::open_read_only(&copy).unwrap();
        let dates: Vec<chrono::NaiveDate> = match std::env::var("GST_ACCEPT_DATES") {
            Ok(list) => list
                .split(',')
                .map(|date| {
                    chrono::NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d")
                        .expect("GST_ACCEPT_DATES")
                })
                .collect(),
            Err(_) => {
                let first = store.data_start_date().unwrap().expect("recorded data");
                let yesterday = chrono::Local::now().date_naive() - chrono::Duration::days(1);
                let middle = first + (yesterday - first) / 2;
                vec![first, middle, yesterday]
            }
        };
        let summary_at = |date: chrono::NaiveDate| {
            let transaction = store.savepoint().unwrap();
            let summary =
                super::timeline_summary_from_store(&store, &date.to_string(), false, Utc::now())
                    .unwrap();
            transaction.commit().unwrap();
            summary
        };
        let mut any_running = false;
        for date in dates {
            // (first call, warm median of five) in milliseconds
            let mut times: Vec<f64> = (0..6)
                .map(|_| {
                    let started = std::time::Instant::now();
                    summary_at(date);
                    started.elapsed().as_secs_f64() * 1000.0
                })
                .collect();
            let first = times.remove(0);
            times.sort_by(f64::total_cmp);
            let warm = times[2];
            let summary = summary_at(date);
            assert_eq!(summary.day_status, "before_collection", "{date}");
            any_running |= !summary.running.is_empty();
            println!(
                "{date}: {}, {} running entries, {} segments; first call {first:.1} ms, warm median of 5 {warm:.1} ms",
                summary.day_status,
                summary.running.len(),
                summary.segments.len(),
            );
            assert!(warm < 200.0, "{date}: warm median {warm:.1} ms");
        }
        assert!(any_running, "no checked date had running software");
    }

    /// (table, row count, hash) for every table v0.3.0 had. The hash covers the
    /// table's and its indexes' definitions, then its rows in rowid order.
    /// Startup identity maintenance refreshes `last_seen_at` and `updated_at`
    /// on every launch of any version, so those values are left out.
    fn old_table_fingerprints(conn: &rusqlite::Connection) -> Vec<(String, i64, u64)> {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let tables_on_disk: Vec<String> = conn
            .prepare(
                "SELECT name FROM sqlite_master WHERE type = 'table'
                   AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'timeline_%'
                   AND name <> 'software_identity_aliases'
                 ORDER BY name",
            )
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        let tables: [(&str, &[&str]); 13] = [
            ("apps", &[]),
            ("run_events", &[]),
            ("usage_sessions", &[]),
            ("daily_app_usage", &[]),
            ("daily_system_usage", &[]),
            ("software_identities", &["last_seen_at", "updated_at"]),
            ("software_identity_members", &["updated_at"]),
            ("focused_software_identities", &[]),
            ("hidden_software_identities", &[]),
            ("daily_software_focus_usage", &[]),
            ("daily_software_runtime_usage", &[]),
            ("app_settings", &[]),
            ("daily_background_usage", &[]),
        ];
        let mut listed: Vec<String> = tables.iter().map(|(table, _)| table.to_string()).collect();
        listed.sort();
        assert_eq!(
            tables_on_disk, listed,
            "the copy's tables differ from v0.3.0's"
        );
        tables
            .iter()
            .map(|(table, skipped)| {
                let mut hasher = DefaultHasher::new();
                let definitions: Vec<(String, String, Option<String>)> = conn
                    .prepare(
                        "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = ?1 ORDER BY type, name",
                    )
                    .unwrap()
                    .query_map([table], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap();
                definitions.hash(&mut hasher);
                let columns: Vec<String> = conn
                    .prepare(&format!(
                        "SELECT name FROM pragma_table_info('{table}') ORDER BY cid"
                    ))
                    .unwrap()
                    .query_map([], |row| row.get::<_, String>(0))
                    .unwrap()
                    .collect::<Result<Vec<_>, _>>()
                    .unwrap()
                    .into_iter()
                    .filter(|column| !skipped.contains(&column.as_str()))
                    .collect();
                assert!(!columns.is_empty(), "{table} has no columns");
                let mut statement = conn
                    .prepare(&format!(
                        "SELECT {} FROM {table} ORDER BY rowid",
                        columns.join(", ")
                    ))
                    .unwrap();
                let mut rows = statement.query([]).unwrap();
                let mut count = 0;
                while let Some(row) = rows.next().unwrap() {
                    count += 1;
                    for index in 0..columns.len() {
                        // `Value` has no `Hash` (REAL columns); its debug text does.
                        format!("{:?}", row.get_ref(index).unwrap()).hash(&mut hasher);
                    }
                }
                (table.to_string(), count, hasher.finish())
            })
            .collect()
    }

    #[test]
    fn dashboard_summary_reads_sessions_and_daily_system_usage() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");
        let app = store
            .upsert_app(
                "Code.exe",
                r"X:\Fixtures\Microsoft VS Code\Code.exe",
                "Visual Studio Code",
            )
            .expect("app");
        let started_at = Utc.with_ymd_and_hms(2026, 5, 29, 8, 0, 0).unwrap();
        let ended_at = Utc.with_ymd_and_hms(2026, 5, 29, 8, 1, 0).unwrap();
        let session_id = store.start_session(app.id, started_at).expect("start");
        store
            .close_session(session_id, ended_at, "process_closed", false)
            .expect("close");
        let usage_date = chrono::NaiveDate::from_ymd_opt(2026, 5, 29).unwrap();
        store
            .increment_daily_system_usage(usage_date, 300, 120, 300)
            .expect("system usage");

        let summary = dashboard_summary_from_store(
            &store,
            today_view(
                Utc.with_ymd_and_hms(2026, 5, 29, 0, 0, 0).unwrap(),
                Utc.with_ymd_and_hms(2026, 5, 29, 8, 2, 0).unwrap(),
            ),
            &HashMap::new(),
            Some(true),
        )
        .expect("summary");

        assert_eq!(summary.product_title, "全局软件计时器");
        assert_eq!(summary.locale, "zh-CN");
        // The date whose daily row the readings come from, as the 300 below shows.
        assert_eq!(summary.usage_date, "2026-05-29");
        assert_eq!(summary.recorded_today_seconds, 300);
        assert_eq!(summary.active_today_seconds, 120);
        assert_eq!(summary.apps.len(), 1);
        assert_eq!(
            summary.most_used.as_ref().unwrap().display_name,
            "Visual Studio Code"
        );
        // Rows carry a short protocol URL; the icon itself is fetched lazily.
        assert!(summary.apps[0]
            .icon_url
            .as_deref()
            .is_some_and(|url| url.contains(crate::native_icon::URI_SCHEME) && url.len() < 64));
        assert_eq!(summary.apps[0].status, AppRuntimeStatus::Closed);
    }

    #[test]
    fn dashboard_summary_names_the_local_date_its_today_readings_belong_to() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");
        let yesterday = NaiveDate::from_ymd_opt(2026, 11, 22).unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 11, 23).unwrap();
        store
            .increment_daily_system_usage(yesterday, 3600, 3600, 3600)
            .expect("yesterday");
        store
            .increment_daily_system_usage(today, 600, 300, 600)
            .expect("today");
        // The local start of 2026-11-23 (DST-safe), so the date holds in any time zone.
        let day_start = local_date_start_utc(today);

        let summary = dashboard_summary_from_store(
            &store,
            today_view(day_start, day_start + Duration::minutes(30)),
            &HashMap::new(),
            Some(true),
        )
        .expect("summary");

        assert_eq!(summary.usage_date, "2026-11-23");
        assert_eq!(summary.recorded_today_seconds, 600);
        assert_eq!(summary.active_today_seconds, 300);
    }

    #[test]
    fn dashboard_most_used_comes_from_today_not_the_ledger_leader() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");
        let legacy = store
            .upsert_app("Legacy.exe", r"X:\Fixtures\Legacy\Legacy.exe", "Legacy")
            .expect("legacy app");
        let code = store
            .upsert_app(
                "Code.exe",
                r"X:\Fixtures\Code\Code.exe",
                "Visual Studio Code",
            )
            .expect("code app");
        let legacy_session = store
            .start_session(
                legacy.id,
                Utc.with_ymd_and_hms(2026, 5, 20, 0, 0, 0).unwrap(),
            )
            .expect("legacy start");
        store
            .close_session(
                legacy_session,
                Utc.with_ymd_and_hms(2026, 5, 20, 20, 0, 0).unwrap(),
                "process_closed",
                false,
            )
            .expect("legacy close");
        let code_session = store
            .start_session(code.id, Utc.with_ymd_and_hms(2026, 5, 29, 8, 0, 0).unwrap())
            .expect("code start");
        store
            .close_session(
                code_session,
                Utc.with_ymd_and_hms(2026, 5, 29, 8, 10, 0).unwrap(),
                "process_closed",
                false,
            )
            .expect("code close");

        let summary = dashboard_summary_from_store(
            &store,
            today_view(
                Utc.with_ymd_and_hms(2026, 5, 29, 0, 0, 0).unwrap(),
                Utc.with_ymd_and_hms(2026, 5, 29, 9, 0, 0).unwrap(),
            ),
            &HashMap::new(),
            Some(true),
        )
        .expect("summary");

        assert_eq!(summary.apps[0].display_name, "Legacy");
        assert_eq!(
            summary.most_used.as_ref().unwrap().display_name,
            "Visual Studio Code"
        );
    }

    #[test]
    fn dashboard_summary_overlays_live_background_status() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");
        let app = store
            .upsert_app(
                "msedge.exe",
                r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                "Microsoft Edge",
            )
            .expect("app");
        let started_at = Utc.with_ymd_and_hms(2026, 5, 29, 8, 0, 0).unwrap();
        let ended_at = Utc.with_ymd_and_hms(2026, 5, 29, 8, 1, 0).unwrap();
        let session_id = store.start_session(app.id, started_at).expect("start");
        store
            .close_session(session_id, ended_at, "process_closed", false)
            .expect("close");
        let mut statuses = HashMap::new();
        statuses.insert(app.id, AppRuntimeStatus::Background);

        let summary = dashboard_summary_from_store(
            &store,
            today_view(
                Utc.with_ymd_and_hms(2026, 5, 29, 0, 0, 0).unwrap(),
                Utc.with_ymd_and_hms(2026, 5, 29, 8, 2, 0).unwrap(),
            ),
            &statuses,
            Some(true),
        )
        .expect("summary");

        assert_eq!(summary.apps[0].status, AppRuntimeStatus::Background);
        assert!(!summary.apps[0].is_running);
    }

    #[test]
    fn dashboard_summary_overlays_foreground_status_from_merged_wps_component() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");
        let short_path_wps = store
            .upsert_app(
                "wps.exe",
                r"X:\Fixtures\Kingsoft\WPSOFF~1\1000~1.001\office6\wps.exe",
                "WPS Office",
            )
            .expect("short path app");
        let wps_pdf = store
            .upsert_app(
                "wpspdf.exe",
                r"X:\Fixtures\Kingsoft\WPS Office\1.0.0.1\office6\wpspdf.exe",
                "WPS Office",
            )
            .expect("pdf app");
        let started_at = Utc.with_ymd_and_hms(2026, 5, 29, 8, 0, 0).unwrap();
        let ended_at = Utc.with_ymd_and_hms(2026, 5, 29, 8, 1, 0).unwrap();
        for app_id in [short_path_wps.id, wps_pdf.id] {
            let session_id = store.start_session(app_id, started_at).expect("start");
            store
                .close_session(session_id, ended_at, "process_closed", false)
                .expect("close");
        }
        let mut statuses = HashMap::new();
        statuses.insert(short_path_wps.id, AppRuntimeStatus::Background);
        statuses.insert(wps_pdf.id, AppRuntimeStatus::Foreground);

        let summary = dashboard_summary_from_store(
            &store,
            today_view(
                Utc.with_ymd_and_hms(2026, 5, 29, 0, 0, 0).unwrap(),
                Utc.with_ymd_and_hms(2026, 5, 29, 8, 2, 0).unwrap(),
            ),
            &statuses,
            Some(true),
        )
        .expect("summary");

        assert_eq!(summary.apps.len(), 1);
        assert_eq!(summary.apps[0].display_name, "WPS Office");
        assert_eq!(summary.apps[0].status, AppRuntimeStatus::Foreground);
        assert!(summary.apps[0].is_running);
    }

    #[test]
    fn app_settings_defaults_close_behavior_to_minimize_to_tray() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");

        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.close_behavior, CloseBehavior::MinimizeToTray);
        assert!(!settings.close_behavior_configured);
        assert!(settings.autostart_enabled);
        assert!(!settings.autostart_configured);

        store
            .set_setting_value("window.close_behavior", "exit")
            .expect("set setting");
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.close_behavior, CloseBehavior::Exit);
        assert!(settings.close_behavior_configured);

        store
            .set_setting_value("window.close_behavior", "unexpected")
            .expect("set invalid setting");
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.close_behavior, CloseBehavior::MinimizeToTray);
        assert!(!settings.close_behavior_configured);
    }

    #[test]
    fn app_settings_defaults_autostart_to_enabled() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");

        let settings = app_settings_from_store(&store).expect("settings");
        assert!(settings.autostart_enabled);
        assert!(!settings.autostart_configured);

        store
            .set_setting_value("startup.autostart_enabled", "false")
            .expect("set setting");
        let settings = app_settings_from_store(&store).expect("settings");
        assert!(!settings.autostart_enabled);
        assert!(settings.autostart_configured);

        store
            .set_setting_value("startup.autostart_enabled", "unexpected")
            .expect("set invalid setting");
        let settings = app_settings_from_store(&store).expect("settings");
        assert!(settings.autostart_enabled);
        assert!(!settings.autostart_configured);
    }

    #[test]
    fn app_settings_defaults_duration_format_to_decimal_hours() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");

        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.duration_format, DurationFormat::DecimalHours);
        assert!(!settings.duration_format_configured);

        store
            .set_setting_value("ui.duration_format", "hours_minutes")
            .expect("set setting");
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.duration_format, DurationFormat::HoursMinutes);
        assert!(settings.duration_format_configured);

        store
            .set_setting_value("ui.duration_format", "unexpected")
            .expect("set invalid setting");
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.duration_format, DurationFormat::DecimalHours);
        assert!(!settings.duration_format_configured);
    }

    #[test]
    fn save_duration_format_preference_writes_setting_key() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");

        save_duration_format_preference(&store, DurationFormat::HoursMinutes).expect("save");

        assert_eq!(
            store
                .setting_value("ui.duration_format")
                .expect("read setting")
                .as_deref(),
            Some("hours_minutes")
        );
    }

    #[test]
    fn app_settings_defaults_theme_to_system() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");

        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.theme, ThemePreference::System);
        assert!(!settings.theme_configured);

        store
            .set_setting_value("ui.theme", "dark")
            .expect("set setting");
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.theme, ThemePreference::Dark);
        assert!(settings.theme_configured);

        store
            .set_setting_value("ui.theme", "sepia")
            .expect("set invalid setting");
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.theme, ThemePreference::System);
        assert!(!settings.theme_configured);
    }

    #[test]
    fn save_theme_preference_writes_setting_key() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");

        save_theme_preference(&store, ThemePreference::Light).expect("save");

        assert_eq!(
            store
                .setting_value("ui.theme")
                .expect("read setting")
                .as_deref(),
            Some("light")
        );
    }

    #[test]
    fn ui_preference_enums_round_trip_their_stored_values() {
        for value in [
            "system", "blue", "cyan", "green", "violet", "rose", "amber", "graphite",
        ] {
            assert_eq!(
                AccentPreference::from_setting(value).map(AccentPreference::as_str),
                Some(value)
            );
        }
        for value in ["aurora", "graphite", "night", "warm", "forest"] {
            assert_eq!(
                EinkPalette::from_setting(value).map(EinkPalette::as_str),
                Some(value)
            );
        }
        for value in ["monday", "sunday"] {
            assert_eq!(
                WeekStart::from_setting(value).map(WeekStart::as_str),
                Some(value)
            );
        }
        for value in [
            "overview",
            "software",
            "background",
            "statistics",
            "timeline",
            "achievements",
        ] {
            assert_eq!(
                StartPage::from_setting(value).map(StartPage::as_str),
                Some(value)
            );
        }
        for value in ["system", "reduce"] {
            assert_eq!(
                ReduceMotion::from_setting(value).map(ReduceMotion::as_str),
                Some(value)
            );
        }
        for value in ["standard", "large"] {
            assert_eq!(
                TextSize::from_setting(value).map(TextSize::as_str),
                Some(value)
            );
        }
        for value in ["fast", "normal", "slow"] {
            assert_eq!(
                MotionSpeed::from_setting(value).map(MotionSpeed::as_str),
                Some(value)
            );
        }
        assert_eq!(MotionSpeed::from_setting("instant"), None);
        assert_eq!(AccentPreference::from_setting("red"), None);
        assert_eq!(AccentPreference::from_setting("Blue"), None);
        assert_eq!(EinkPalette::from_setting("sepia"), None);
        assert_eq!(WeekStart::from_setting("saturday"), None);
        // 设置 is never a start page.
        assert_eq!(StartPage::from_setting("settings"), None);
        assert_eq!(StartPage::from_setting("Timeline"), None);
        assert_eq!(ReduceMotion::from_setting("true"), None);
        assert_eq!(TextSize::from_setting("small"), None);
        assert_eq!(TextSize::from_setting("Large"), None);
    }

    #[test]
    fn text_size_window_sets_zoom_and_minimum_size() {
        assert_eq!(text_size_window(TextSize::Standard), (1.0, (1180.0, 760.0)));
        assert_eq!(text_size_window(TextSize::Large), (1.25, (1280.0, 800.0)));
        // At 125% the large minimum still leaves the layout's 1024×640 CSS px.
        let (zoom, (width, height)) = text_size_window(TextSize::Large);
        assert!(width / zoom >= 1024.0 && height / zoom >= 640.0);
    }

    #[test]
    fn grown_window_size_only_grows_the_sides_below_the_minimum() {
        let min = (1280.0, 800.0);
        assert_eq!(grown_window_size((1440.0, 900.0), min), None);
        assert_eq!(grown_window_size((1280.0, 800.0), min), None);
        assert_eq!(
            grown_window_size((1180.0, 900.0), min),
            Some((1280.0, 900.0))
        );
        assert_eq!(
            grown_window_size((1500.0, 760.0), min),
            Some((1500.0, 800.0))
        );
        assert_eq!(
            grown_window_size((1180.0, 760.0), min),
            Some((1280.0, 800.0))
        );
    }

    #[test]
    fn app_settings_default_the_ui_preferences_when_unset_or_invalid() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");

        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.accent, AccentPreference::Blue);
        assert_eq!(settings.eink, EinkPalette::Aurora);
        assert_eq!(settings.week_start, WeekStart::Monday);
        assert_eq!(settings.start_page, StartPage::Overview);
        assert_eq!(settings.reduce_motion, ReduceMotion::System);
        assert_eq!(settings.text_size, TextSize::Standard);
        assert_eq!(settings.motion_speed, MotionSpeed::Normal);
        assert!(!settings.motion_speed_configured);
        assert!(!settings.accent_configured);
        assert!(!settings.eink_configured);
        assert!(!settings.week_start_configured);
        assert!(!settings.start_page_configured);
        assert!(!settings.reduce_motion_configured);
        assert!(!settings.text_size_configured);

        for (key, value) in [
            ("ui.accent", "violet"),
            ("ui.eink", "warm"),
            ("ui.week_start", "sunday"),
            ("ui.start_page", "statistics"),
            ("ui.reduce_motion", "reduce"),
            ("ui.text_size", "large"),
            ("ui.motion_speed", "fast"),
        ] {
            store.set_setting_value(key, value).expect("set setting");
        }
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.accent, AccentPreference::Violet);
        assert_eq!(settings.eink, EinkPalette::Warm);
        assert_eq!(settings.week_start, WeekStart::Sunday);
        assert_eq!(settings.start_page, StartPage::Statistics);
        assert_eq!(settings.reduce_motion, ReduceMotion::Reduce);
        assert_eq!(settings.text_size, TextSize::Large);
        assert_eq!(settings.motion_speed, MotionSpeed::Fast);
        assert!(settings.motion_speed_configured);
        assert!(settings.accent_configured);
        assert!(settings.eink_configured);
        assert!(settings.week_start_configured);
        assert!(settings.start_page_configured);
        assert!(settings.reduce_motion_configured);
        assert!(settings.text_size_configured);

        for (key, value) in [
            ("ui.accent", "red"),
            ("ui.eink", "sepia"),
            ("ui.week_start", "saturday"),
            ("ui.start_page", "settings"),
            ("ui.reduce_motion", "always"),
            ("ui.text_size", "huge"),
            ("ui.motion_speed", "instant"),
        ] {
            store.set_setting_value(key, value).expect("set setting");
        }
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.accent, AccentPreference::Blue);
        assert_eq!(settings.eink, EinkPalette::Aurora);
        assert_eq!(settings.week_start, WeekStart::Monday);
        assert_eq!(settings.start_page, StartPage::Overview);
        assert_eq!(settings.reduce_motion, ReduceMotion::System);
        assert_eq!(settings.text_size, TextSize::Standard);
        assert_eq!(settings.motion_speed, MotionSpeed::Normal);
        assert!(!settings.motion_speed_configured);
        assert!(!settings.accent_configured);
        assert!(!settings.eink_configured);
        assert!(!settings.week_start_configured);
        assert!(!settings.start_page_configured);
        assert!(!settings.reduce_motion_configured);
        assert!(!settings.text_size_configured);

        store
            .set_setting_value("ui.start_page", "settings")
            .expect("set setting");
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.start_page, StartPage::Overview);
        assert!(!settings.start_page_configured);
    }

    #[test]
    fn app_settings_serialize_the_ui_preferences_as_stored_values() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");
        store
            .set_setting_value("ui.week_start", "sunday")
            .expect("set setting");

        let json =
            serde_json::to_value(app_settings_from_store(&store).expect("settings")).expect("json");

        assert_eq!(json["accent"], "blue");
        assert_eq!(json["accent_configured"], false);
        assert_eq!(json["eink"], "aurora");
        assert_eq!(json["week_start"], "sunday");
        assert_eq!(json["week_start_configured"], true);
        assert_eq!(json["start_page"], "overview");
        assert_eq!(json["reduce_motion"], "system");
        assert_eq!(json["text_size"], "standard");
        assert_eq!(json["text_size_configured"], false);
    }

    #[test]
    fn save_ui_preference_writes_the_storage_key_for_each_preference() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");

        for (key, value, storage_key) in [
            ("accent", "system", "ui.accent"),
            ("eink", "forest", "ui.eink"),
            ("week_start", "sunday", "ui.week_start"),
            ("start_page", "achievements", "ui.start_page"),
            ("reduce_motion", "reduce", "ui.reduce_motion"),
            ("text_size", "large", "ui.text_size"),
            ("motion_speed", "slow", "ui.motion_speed"),
            ("update_channel", "beta", "ui.update_channel"),
        ] {
            save_ui_preference(&store, key, value).expect("save");
            assert_eq!(
                store
                    .setting_value(storage_key)
                    .expect("read setting")
                    .as_deref(),
                Some(value),
                "{key}"
            );
        }
        let settings = app_settings_from_store(&store).expect("settings");
        assert_eq!(settings.accent, AccentPreference::System);
        assert!(settings.accent_configured);
    }

    #[test]
    fn save_ui_preference_rejects_unknown_keys_and_values_without_writing() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");

        for key in ["theme", "ui.accent", "glass", ""] {
            assert_eq!(
                save_ui_preference(&store, key, "blue"),
                Err("ui_preference_unknown_key".to_string()),
                "{key}"
            );
        }
        for (key, value) in [
            ("accent", "red"),
            ("accent", "#ff0000"),
            ("eink", "blue"),
            ("week_start", "saturday"),
            ("start_page", "settings"),
            ("start_page", "Timeline"),
            ("reduce_motion", "true"),
            ("reduce_motion", ""),
            ("text_size", "small"),
            ("text_size", "125"),
            ("motion_speed", "medium"),
            ("motion_speed", "400"),
            ("update_channel", "Beta"),
            ("update_channel", "nightly"),
            ("update_channel", "on"),
            ("update_channel", ""),
        ] {
            assert_eq!(
                save_ui_preference(&store, key, value),
                Err("ui_preference_invalid_value".to_string()),
                "{key}={value}"
            );
        }
        for storage_key in [
            "ui.accent",
            "ui.eink",
            "ui.week_start",
            "ui.start_page",
            "ui.reduce_motion",
            "ui.text_size",
            "ui.motion_speed",
            "ui.update_channel",
            "theme",
        ] {
            assert_eq!(
                store.setting_value(storage_key).expect("read setting"),
                None,
                "{storage_key}"
            );
        }
    }

    #[test]
    fn the_update_channel_is_stored_or_follows_the_running_build() {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");
        let stable = semver::Version::parse("0.4.11").unwrap();
        let beta = semver::Version::parse("0.5.0-beta.1").unwrap();

        // Never set: off on a stable build, on on a beta installed by hand.
        let settings = app_settings_for_build(&store, &stable).expect("settings");
        assert_eq!(settings.update_channel, UpdateChannel::Stable);
        assert!(!settings.update_channel_configured);
        let settings = app_settings_for_build(&store, &beta).expect("settings");
        assert_eq!(settings.update_channel, UpdateChannel::Beta);
        assert!(!settings.update_channel_configured);
        assert_eq!(
            update_channel_from_store(&store, &stable).expect("channel"),
            UpdateChannel::Stable
        );
        assert_eq!(
            update_channel_from_store(&store, &beta).expect("channel"),
            UpdateChannel::Beta
        );

        // A stored choice wins on either build.
        for (value, channel) in [
            ("stable", UpdateChannel::Stable),
            ("beta", UpdateChannel::Beta),
        ] {
            save_ui_preference(&store, "update_channel", value).expect("save");
            for running in [&stable, &beta] {
                let settings = app_settings_for_build(&store, running).expect("settings");
                assert_eq!(settings.update_channel, channel, "{value} on {running}");
                assert!(settings.update_channel_configured);
                assert_eq!(
                    update_channel_from_store(&store, running).expect("channel"),
                    channel
                );
            }
        }

        // An unknown stored value counts as never set.
        store
            .set_setting_value("ui.update_channel", "nightly")
            .expect("set setting");
        let settings = app_settings_for_build(&store, &beta).expect("settings");
        assert_eq!(settings.update_channel, UpdateChannel::Beta);
        assert!(!settings.update_channel_configured);
        assert_eq!(
            update_channel_from_store(&store, &stable).expect("channel"),
            UpdateChannel::Stable
        );

        let json = serde_json::to_value(app_settings_for_build(&store, &stable).expect("settings"))
            .expect("json");
        assert_eq!(json["update_channel"], "stable");
        assert_eq!(json["update_channel_configured"], false);
    }

    #[test]
    fn software_list_command_error_returns_stable_conflict_codes() {
        let hidden_error = StoreError::SoftwareIdentityListConflict {
            identity_key: "app:bitdock".to_string(),
            conflicting_list: "hidden",
        };
        let focused_error = StoreError::SoftwareIdentityListConflict {
            identity_key: "app:code".to_string(),
            conflicting_list: "focused",
        };

        assert_eq!(
            software_list_command_error(hidden_error),
            "software_conflict_hidden"
        );
        assert_eq!(
            software_list_command_error(focused_error),
            "software_conflict_focused"
        );
    }
}

#[cfg(test)]
mod statistics_command_tests {
    use super::{
        achievements_summary_from_store, milestone_software_from_store,
        statistics_export_from_store, statistics_summary_from_store, StatisticsExport,
        StatisticsSummary,
    };
    use crate::storage::Store;
    use chrono::{DateTime, Duration, Local, NaiveDate, TimeZone, Utc};
    use tempfile::NamedTempFile;

    const H: i64 = 3600;

    fn migrated_store() -> (NamedTempFile, Store) {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");
        (db_file, store)
    }

    /// `(app_id, identity_key)` for a fixture app.
    fn software(store: &Store, process_name: &str) -> (i64, String) {
        let app_id = store
            .upsert_app(
                process_name,
                &format!(r"X:\Fixtures\{process_name}"),
                process_name,
            )
            .expect("app")
            .id;
        let identity_key = store
            .upsert_software_identity_for_app(app_id)
            .expect("identity")
            .identity_key;
        (app_id, identity_key)
    }

    fn date(year: i32, month: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(year, month, day).unwrap()
    }

    fn local_utc(day: NaiveDate, hour: u32) -> DateTime<Utc> {
        Local
            .from_local_datetime(&day.and_hms_opt(hour, 0, 0).unwrap())
            .single()
            .unwrap()
            .with_timezone(&Utc)
    }

    fn summary(store: &Store, start: &str, end: &str, include_hidden: bool) -> StatisticsSummary {
        statistics_summary_from_store(store, start, end, include_hidden).expect("summary")
    }

    fn system_day(store: &Store, day: NaiveDate, active: i64) {
        store
            .increment_daily_system_usage(day, active * 2, active, active * 3)
            .expect("system usage");
    }

    fn window_day(store: &Store, day: NaiveDate, key: &str, foreground: i64) {
        store
            .increment_daily_software_runtime_usage(day, key, foreground, 0, local_utc(day, 9))
            .expect("runtime usage");
    }

    fn focus_day(store: &Store, day: NaiveDate, key: &str, focused: i64) {
        store
            .increment_daily_software_focus_usage(day, key, focused)
            .expect("focus usage");
    }

    fn session(store: &Store, app_id: i64, day: NaiveDate, seconds: i64) {
        session_at(store, app_id, local_utc(day, 10), seconds);
    }

    fn session_at(store: &Store, app_id: i64, started_at: DateTime<Utc>, seconds: i64) {
        let session_id = store.start_session(app_id, started_at).expect("start");
        store
            .close_session(
                session_id,
                started_at + Duration::seconds(seconds),
                "test",
                false,
            )
            .expect("close");
    }

    fn display_name(store: &Store, identity_key: &str) -> String {
        store.software_identity_labels().expect("labels")[identity_key]
            .0
            .clone()
    }

    fn keys<'a>(rows: impl IntoIterator<Item = &'a String>) -> Vec<&'a str> {
        rows.into_iter().map(String::as_str).collect()
    }

    #[test]
    fn statistics_summary_zero_fills_days_and_flags_days_before_software_detail() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        system_day(&store, date(2026, 11, 1), 600);
        system_day(&store, date(2026, 11, 3), 1200);
        window_day(&store, date(2026, 11, 3), &code, 1800);

        let summary = summary(&store, "2026-11-01", "2026-11-04", false);

        assert_eq!(summary.days_count, 4);
        assert_eq!(
            summary
                .days
                .iter()
                .map(|day| (
                    day.date.as_str(),
                    day.active_seconds,
                    day.has_software_detail
                ))
                .collect::<Vec<_>>(),
            vec![
                ("2026-11-01", 600, false),
                ("2026-11-02", 0, false),
                ("2026-11-03", 1200, true),
                ("2026-11-04", 0, true),
            ]
        );
        assert_eq!(summary.days_without_software_detail, 2);
        assert_eq!(summary.days[0].recorded_seconds, 1200);
        assert_eq!(summary.days[0].tracker_uptime_seconds, 1800);
        assert_eq!(
            summary.days[2].first_recorded_at,
            Some(local_utc(date(2026, 11, 3), 9).to_rfc3339())
        );
        assert_eq!(summary.days[1].first_recorded_at, None);
        assert_eq!(
            (summary.start.as_str(), summary.end.as_str()),
            ("2026-11-01", "2026-11-04")
        );
        assert_eq!(
            (
                summary.previous_start.as_str(),
                summary.previous_end.as_str()
            ),
            ("2026-10-28", "2026-10-31")
        );
        assert_eq!(summary.data_start_date.as_deref(), Some("2026-11-01"));
        assert_eq!(
            summary.software_detail_start_date.as_deref(),
            Some("2026-11-03")
        );
    }

    #[test]
    fn statistics_summary_excludes_hidden_software_unless_requested() {
        let (_file, store) = migrated_store();
        let (code_app, code) = software(&store, "Code.exe");
        let (game_app, game) = software(&store, "Game.exe");
        let day = date(2026, 11, 3);
        system_day(&store, day, 1200);
        for key in [&code, &game] {
            window_day(&store, day, key, 6 * H);
            focus_day(&store, day, key, 60);
        }
        session(&store, code_app, day, 600);
        session(&store, game_app, day, 900);
        store
            .add_hidden_software_identities(std::slice::from_ref(&game))
            .expect("hide");

        let visible = summary(&store, "2026-11-03", "2026-11-03", false);
        let all = summary(&store, "2026-11-03", "2026-11-03", true);

        assert_eq!(
            keys(visible.ranking.iter().map(|row| &row.identity_key)),
            vec![code.as_str()]
        );
        assert_eq!(
            keys(visible.idle_open.iter().map(|row| &row.identity_key)),
            vec![code.as_str()]
        );
        assert_eq!(
            keys(visible.sessions.iter().map(|row| &row.identity_key)),
            vec![code.as_str()]
        );
        assert!(all.ranking.iter().any(|row| row.identity_key == game));
        assert!(all.idle_open.iter().any(|row| row.identity_key == game));
        assert!(all.sessions.iter().any(|row| row.identity_key == game));
        assert_eq!(visible.ranking[0].display_name, display_name(&store, &code));
        let machine = |summary: &StatisticsSummary| {
            summary
                .days
                .iter()
                .map(|day| (day.recorded_seconds, day.active_seconds))
                .collect::<Vec<_>>()
        };
        assert_eq!(machine(&visible), machine(&all));
    }

    #[test]
    fn statistics_summary_counts_sessions_started_on_inclusive_local_days() {
        let (_file, store) = migrated_store();
        let (inside_app, inside) = software(&store, "Code.exe");
        let (before_app, _) = software(&store, "Before.exe");
        let (after_app, _) = software(&store, "After.exe");
        let local_at = |day: NaiveDate, hour: u32, minute: u32| {
            Local
                .from_local_datetime(&day.and_hms_opt(hour, minute, 0).unwrap())
                .single()
                .unwrap()
                .with_timezone(&Utc)
        };
        // range 11-03..11-04: first and last local minutes count, neighbours do not
        session_at(&store, before_app, local_at(date(2026, 11, 2), 23, 30), 60);
        session_at(&store, inside_app, local_at(date(2026, 11, 3), 0, 30), 60);
        session_at(&store, inside_app, local_at(date(2026, 11, 4), 23, 30), 120);
        session_at(&store, after_app, local_at(date(2026, 11, 5), 0, 30), 60);

        let summary = summary(&store, "2026-11-03", "2026-11-04", true);

        assert_eq!(
            summary
                .sessions
                .iter()
                .map(|row| (row.identity_key.as_str(), row.launch_count))
                .collect::<Vec<_>>(),
            vec![(inside.as_str(), 2)]
        );
        assert_eq!(summary.sessions[0].longest_seconds, 120);
    }

    #[test]
    fn statistics_summary_reports_comparison_availability() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        for day in 1..=6 {
            system_day(&store, date(2026, 11, day), 600);
        }
        window_day(&store, date(2026, 11, 3), &code, 600);

        let availability = |start: &str, end: &str| {
            let summary = summary(&store, start, end, false);
            (
                summary.system_comparison_available,
                summary.software_comparison_available,
            )
        };

        // previous 10-31..11-01 starts before the data start
        assert_eq!(availability("2026-11-02", "2026-11-03"), (false, false));
        // previous 11-01..11-02 starts before the software detail start
        assert_eq!(availability("2026-11-03", "2026-11-04"), (true, false));
        // previous 11-03..11-04 is fully covered
        assert_eq!(availability("2026-11-05", "2026-11-06"), (true, true));

        // previous 11-01..11-03
        let summary = summary(&store, "2026-11-04", "2026-11-06", false);
        assert_eq!(summary.previous_active_seconds, 1800);
        assert_eq!(summary.previous_recorded_seconds, 3600);
    }

    #[test]
    fn statistics_summary_rejects_invalid_ranges() {
        let (_file, store) = migrated_store();

        for (start, end) in [
            ("2026-11-05", "2026-11-01"),
            ("2025-01-01", "2026-11-21"),
            ("2026-13-01", "2026-11-21"),
            ("2026/11/01", "2026-11-21"),
            ("2026-11-1", "2026-11-21"),
            ("", "2026-11-21"),
            ("+262142-12-31", "+262142-12-31"),
            ("-262143-01-01", "-262143-01-01"),
            ("+10000-01-01", "+10000-01-01"),
        ] {
            assert_eq!(
                statistics_summary_from_store(&store, start, end, false).err(),
                Some("statistics_invalid_range".to_string()),
                "{start}..{end}"
            );
        }
        assert!(statistics_summary_from_store(&store, "2025-11-21", "2026-11-21", false).is_ok());
    }

    #[test]
    fn achievements_summary_heatmap_has_exactly_requested_days_ending_today() {
        let (_file, store) = migrated_store();
        let today = date(2026, 11, 21);
        system_day(&store, today, 600);
        system_day(&store, today - Duration::days(2), 900);

        for invalid in [0, 30, 91, 366] {
            assert_eq!(
                achievements_summary_from_store(&store, invalid, false, today).err(),
                Some("achievements_invalid_heatmap_days".to_string())
            );
        }
        for days in [90_u32, 180, 365] {
            let summary =
                achievements_summary_from_store(&store, days, false, today).expect("summary");
            assert_eq!(summary.heatmap_days, days);
            assert_eq!(summary.heatmap.len(), days as usize);
            assert_eq!(summary.heatmap.last().unwrap().date, "2026-11-21");
            assert_eq!(
                summary.heatmap[0].date,
                (today - Duration::days(i64::from(days) - 1)).to_string()
            );
        }
        let summary = achievements_summary_from_store(&store, 90, false, today).unwrap();
        assert_eq!(
            summary.heatmap[87..]
                .iter()
                .map(|day| (day.date.as_str(), day.active_seconds))
                .collect::<Vec<_>>(),
            vec![("2026-11-19", 900), ("2026-11-20", 0), ("2026-11-21", 600)]
        );
        assert_eq!(summary.today, "2026-11-21");
        assert_eq!(summary.streak_threshold_seconds, 300);
        assert_eq!(summary.milestone_hours, vec![10, 50, 100, 500, 1000, 6666]);
    }

    #[test]
    fn achievements_summary_picks_best_active_day_and_best_software_day() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        let (_, word) = software(&store, "Word.exe");
        let today = date(2026, 11, 21);
        // Records and streaks use all history, not just the heatmap window.
        for (day, active) in [
            (date(2026, 1, 10), 9 * H),
            (date(2026, 1, 11), 9 * H),
            (date(2026, 11, 19), 2 * H),
            (date(2026, 11, 20), 2 * H),
            (date(2026, 11, 21), 60),
        ] {
            system_day(&store, day, active);
        }
        focus_day(&store, date(2026, 11, 2), &code, 3 * H);
        focus_day(&store, date(2026, 11, 3), &word, 4 * H);
        focus_day(&store, date(2026, 11, 4), &code, 4 * H);

        let summary = achievements_summary_from_store(&store, 90, false, today).unwrap();

        // Equal days: the earlier one stays the record.
        let best = summary.best_active_day.expect("best active day");
        assert_eq!((best.date.as_str(), best.seconds), ("2026-01-10", 9 * H));
        let best_software = summary.best_software_day.expect("best software day");
        assert_eq!(
            (
                best_software.identity_key.as_str(),
                best_software.date.as_str(),
                best_software.seconds
            ),
            (word.as_str(), "2026-11-03", 4 * H)
        );
        assert_eq!(best_software.display_name, display_name(&store, &word));
        assert_eq!(summary.current_streak_days, 2);
        assert_eq!(summary.current_streak_start.as_deref(), Some("2026-11-19"));
        assert_eq!(summary.longest_streak_days, 2);
        assert_eq!(summary.longest_streak_start.as_deref(), Some("2026-01-10"));
        assert_eq!(summary.longest_streak_end.as_deref(), Some("2026-01-11"));
    }

    #[test]
    fn achievements_summary_without_history_has_no_records() {
        let (_file, store) = migrated_store();

        let summary =
            achievements_summary_from_store(&store, 90, false, date(2026, 11, 21)).unwrap();

        assert!(summary.heatmap.iter().all(|day| day.active_seconds == 0));
        assert!(summary.best_active_day.is_none());
        assert!(summary.best_software_day.is_none());
        assert_eq!(summary.current_streak_days, 0);
        assert!(summary.milestones.is_empty());
        assert!(summary.new_software.is_empty() && summary.dormant_software.is_empty());
    }

    #[test]
    fn achievements_summary_excludes_hidden_software_from_milestones_and_comings_goings() {
        let (_file, store) = migrated_store();
        let (_, base) = software(&store, "Base.exe");
        let (_, code) = software(&store, "Code.exe");
        let (_, game) = software(&store, "Game.exe");
        let today = date(2026, 11, 21);
        let recent = today - Duration::days(5);
        window_day(&store, today - Duration::days(100), &base, H);
        for key in [&code, &game] {
            window_day(&store, recent, key, H);
        }
        focus_day(&store, recent, &code, 2 * H);
        focus_day(&store, recent, &game, 12 * H);
        store
            .add_hidden_software_identities(std::slice::from_ref(&game))
            .expect("hide");

        let visible = achievements_summary_from_store(&store, 90, false, today).unwrap();
        let all = achievements_summary_from_store(&store, 90, true, today).unwrap();

        assert_eq!(
            keys(visible.milestones.iter().map(|row| &row.identity_key)),
            vec![code.as_str()]
        );
        assert_eq!(visible.milestones[0].reached_hours, None);
        assert_eq!(visible.milestones[0].next_hours, Some(10));
        assert_eq!(
            keys(visible.new_software.iter().map(|row| &row.identity_key)),
            vec![code.as_str()]
        );
        assert_eq!(visible.new_software[0].date, recent.to_string());
        assert_eq!(
            keys(visible.dormant_software.iter().map(|row| &row.identity_key)),
            vec![base.as_str()]
        );
        assert_eq!(visible.best_software_day.unwrap().identity_key, code);

        assert_eq!(
            keys(all.milestones.iter().map(|row| &row.identity_key)),
            vec![game.as_str(), code.as_str()]
        );
        assert_eq!(all.milestones[0].reached_hours, Some(10));
        assert_eq!(
            all.milestones[0].reached_on.as_deref(),
            Some(recent.to_string().as_str())
        );
        assert_eq!(all.new_software.len(), 2);
        assert_eq!(all.best_software_day.unwrap().identity_key, game);
    }

    fn export(store: &Store, start: &str, end: &str, include_hidden: bool) -> StatisticsExport {
        statistics_export_from_store(store, start, end, include_hidden).expect("export")
    }

    fn background_day(store: &Store, day: NaiveDate, key: &str, background: i64) {
        store
            .increment_daily_software_runtime_usage(day, key, 0, background, local_utc(day, 9))
            .expect("runtime usage");
    }

    fn process_name(store: &Store, identity_key: &str) -> String {
        store
            .software_identity_names()
            .expect("names")
            .into_iter()
            .find(|(key, _, _)| key == identity_key)
            .expect("identity")
            .2
    }

    #[test]
    fn statistics_export_lists_every_software_past_the_ranking_limit() {
        let (_file, store) = migrated_store();
        let day = date(2026, 11, 3);
        let keys: Vec<String> = (1..=25)
            .map(|n| {
                let (_, key) = software(&store, &format!("App{n:02}.exe"));
                focus_day(&store, day, &key, n * 60);
                key
            })
            .collect();

        let export = export(&store, "2026-11-03", "2026-11-03", false);

        assert_eq!(export.software.len(), 25);
        assert_eq!(export.software[0].identity_key, keys[24]);
        assert_eq!(export.software[24].identity_key, keys[0]);
        assert_eq!(
            (export.start.as_str(), export.end.as_str()),
            ("2026-11-03", "2026-11-03")
        );
    }

    #[test]
    fn statistics_export_counts_used_days_from_five_minutes_of_focus_only() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        let (_, viewer) = software(&store, "Viewer.exe");
        let (_, sync) = software(&store, "Sync.exe");
        // code: 299 秒不算，300 秒算，只有窗口的那天不算
        focus_day(&store, date(2026, 11, 1), &code, 299);
        focus_day(&store, date(2026, 11, 2), &code, 300);
        window_day(&store, date(2026, 11, 2), &code, 600);
        window_day(&store, date(2026, 11, 3), &code, 4 * H);
        // 只有窗口、只有后台的软件也列出，但使用天数为 0
        window_day(&store, date(2026, 11, 2), &viewer, 2 * H);
        background_day(&store, date(2026, 11, 2), &sync, 5 * H);

        let export = export(&store, "2026-11-01", "2026-11-03", false);

        let rows = export
            .software
            .iter()
            .map(|row| {
                (
                    row.identity_key.as_str(),
                    row.focused_seconds,
                    row.window_seconds,
                    row.background_seconds,
                    row.used_days,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            rows,
            vec![
                (code.as_str(), 599, 600 + 4 * H, 0, 1),
                (viewer.as_str(), 0, 2 * H, 0, 0),
                (sync.as_str(), 0, 0, 5 * H, 0),
            ]
        );
        assert_eq!(export.software[0].display_name, display_name(&store, &code));
        assert_eq!(export.software[0].process_name, process_name(&store, &code));
    }

    #[test]
    fn statistics_export_days_list_nonzero_rows_by_date_then_focus() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        let (_, word) = software(&store, "Word.exe");
        let (_, idle) = software(&store, "Idle.exe");
        let (d1, d2) = (date(2026, 11, 1), date(2026, 11, 2));
        focus_day(&store, d2, &code, 100);
        focus_day(&store, d2, &word, 200);
        window_day(&store, d2, &word, 900);
        background_day(&store, d1, &code, 50);
        // 全为 0 的行不导出；区间外的天不导出
        window_day(&store, d1, &idle, 0);
        focus_day(&store, d1, &idle, 0);
        focus_day(&store, date(2026, 10, 31), &code, H);
        focus_day(&store, date(2026, 11, 3), &code, H);

        let export = export(&store, "2026-11-01", "2026-11-02", false);

        let days = export
            .days
            .iter()
            .map(|row| {
                (
                    row.date.as_str(),
                    row.identity_key.as_str(),
                    row.focused_seconds,
                    row.window_seconds,
                    row.background_seconds,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            days,
            vec![
                ("2026-11-01", code.as_str(), 0, 0, 50),
                ("2026-11-02", word.as_str(), 200, 900, 0),
                ("2026-11-02", code.as_str(), 100, 0, 0),
            ]
        );
        assert_eq!(export.days[1].display_name, display_name(&store, &word));
        assert_eq!(export.days[1].process_name, process_name(&store, &word));
        assert!(export.software.iter().all(|row| row.identity_key != idle));
    }

    #[test]
    fn statistics_export_ties_sort_by_window_then_display_name() {
        let (_file, store) = migrated_store();
        let (_, beta) = software(&store, "Beta.exe");
        let (_, alpha) = software(&store, "Alpha.exe");
        let (_, wide) = software(&store, "Wide.exe");
        let day = date(2026, 11, 2);
        for key in [&beta, &alpha, &wide] {
            focus_day(&store, day, key, 600);
        }
        window_day(&store, day, &wide, 900);

        let export = export(&store, "2026-11-02", "2026-11-02", false);

        assert_eq!(
            keys(export.software.iter().map(|row| &row.identity_key)),
            vec![wide.as_str(), alpha.as_str(), beta.as_str()]
        );
        assert_eq!(
            keys(export.days.iter().map(|row| &row.identity_key)),
            vec![alpha.as_str(), beta.as_str(), wide.as_str()]
        );
    }

    #[test]
    fn statistics_export_focus_and_window_match_the_summary_ranking() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        let (_, word) = software(&store, "Word.exe");
        let (_, viewer) = software(&store, "Viewer.exe");
        let (_, sync) = software(&store, "Sync.exe");
        let (d1, d2, d3) = (date(2026, 11, 1), date(2026, 11, 2), date(2026, 11, 3));
        for (day, focus) in [(d1, 2 * H), (d2, 299), (d3, H)] {
            focus_day(&store, day, &code, focus);
            window_day(&store, day, &code, focus + 600);
        }
        focus_day(&store, d2, &word, 1200);
        window_day(&store, d2, &word, 3 * H);
        background_day(&store, d3, &word, H);
        // 只有窗口；只有后台
        window_day(&store, d1, &viewer, 2 * H);
        window_day(&store, d3, &viewer, H);
        background_day(&store, d1, &sync, 5 * H);
        background_day(&store, d2, &sync, 4 * H);

        let summary = summary(&store, "2026-11-01", "2026-11-03", false);
        let export = export(&store, "2026-11-01", "2026-11-03", false);

        for rank in &summary.ranking {
            let row = export
                .software
                .iter()
                .find(|row| row.identity_key == rank.identity_key)
                .expect("ranked software in the export");
            assert_eq!(
                (row.focused_seconds, row.window_seconds),
                (rank.focused_seconds, rank.window_seconds),
                "{}",
                rank.identity_key
            );
        }
        let mut ranked = keys(summary.ranking.iter().map(|row| &row.identity_key));
        let mut exported = keys(
            export
                .software
                .iter()
                .filter(|row| row.focused_seconds != 0 || row.window_seconds != 0)
                .map(|row| &row.identity_key),
        );
        ranked.sort_unstable();
        exported.sort_unstable();
        assert_eq!(ranked, exported);
        assert_eq!(ranked.len(), 3);
        assert!(export
            .software
            .iter()
            .any(|row| row.identity_key == sync && row.background_seconds == 9 * H));
    }

    #[test]
    fn statistics_export_excludes_hidden_software_unless_requested() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        let (_, game) = software(&store, "Game.exe");
        let day = date(2026, 11, 3);
        for key in [&code, &game] {
            focus_day(&store, day, key, 600);
            background_day(&store, day, key, 60);
        }
        store
            .add_hidden_software_identities(std::slice::from_ref(&game))
            .expect("hide");

        let visible = export(&store, "2026-11-03", "2026-11-03", false);
        let all = export(&store, "2026-11-03", "2026-11-03", true);

        assert_eq!(
            keys(visible.software.iter().map(|row| &row.identity_key)),
            vec![code.as_str()]
        );
        assert_eq!(
            keys(visible.days.iter().map(|row| &row.identity_key)),
            vec![code.as_str()]
        );
        assert_eq!(all.software.len(), 2);
        assert_eq!(all.days.len(), 2);
    }

    #[test]
    fn statistics_export_rejects_the_same_ranges_as_the_summary() {
        let (_file, store) = migrated_store();

        for (start, end) in [
            ("2026-11-05", "2026-11-01"),
            ("2025-01-01", "2026-11-21"),
            ("2025-11-20", "2026-11-21"), // 367 天
            ("2026-13-01", "2026-11-21"),
            ("2026/11/01", "2026-11-21"),
            ("2026-11-1", "2026-11-21"),
            ("", "2026-11-21"),
            ("+262142-12-31", "+262142-12-31"),
            ("+10000-01-01", "+10000-01-01"),
        ] {
            assert_eq!(
                statistics_export_from_store(&store, start, end, false).err(),
                Some("statistics_invalid_range".to_string()),
                "{start}..{end}"
            );
            assert_eq!(
                statistics_summary_from_store(&store, start, end, false).err(),
                Some("statistics_invalid_range".to_string()),
                "{start}..{end}"
            );
        }
    }

    #[test]
    fn statistics_export_covers_a_365_and_a_366_day_range() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        let (first, last) = (date(2025, 11, 22), date(2026, 11, 21));
        focus_day(&store, first, &code, 600);
        focus_day(&store, last, &code, 600);
        focus_day(&store, first - Duration::days(1), &code, 600);

        let year = export(&store, "2025-11-22", "2026-11-21", false);
        assert_eq!(
            year.days
                .iter()
                .map(|row| row.date.as_str())
                .collect::<Vec<_>>(),
            vec!["2025-11-22", "2026-11-21"]
        );
        assert_eq!(year.software[0].used_days, 2);

        let leap_length = export(&store, "2025-11-21", "2026-11-21", false);
        assert_eq!(leap_length.software[0].used_days, 3);
    }

    #[test]
    fn milestone_software_matches_the_achievements_milestones() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        let (_, word) = software(&store, "Word.exe");
        let (_, short) = software(&store, "Short.exe");
        let today = date(2026, 11, 21);
        // code：7-01 6 小时，7-02 累计 11 跨过 10，7-09 累计 51 跨过 50
        focus_day(&store, date(2026, 7, 1), &code, 6 * H);
        focus_day(&store, date(2026, 7, 2), &code, 5 * H);
        focus_day(&store, date(2026, 7, 9), &code, 40 * H);
        focus_day(&store, date(2026, 7, 10), &code, 299);
        // word：49 小时只到 10 小时档，排在 50 小时档的 code 之后
        focus_day(&store, date(2026, 8, 1), &word, 49 * H);
        // short：不满 10 小时不列
        focus_day(&store, date(2026, 8, 1), &short, 10 * H - 1);

        let software = milestone_software_from_store(&store, false).expect("milestones");
        let summary = achievements_summary_from_store(&store, 90, false, today).unwrap();

        assert_eq!(
            keys(software.iter().map(|row| &row.identity_key)),
            vec![code.as_str(), word.as_str()]
        );
        for row in &software {
            let shelf = summary
                .milestones
                .iter()
                .find(|entry| entry.identity_key == row.identity_key)
                .expect("shelf row");
            assert_eq!(Some(i64::from(row.tier_hours)), shelf.reached_hours);
            assert_eq!(Some(row.reached_on.as_str()), shelf.reached_on.as_deref());
            assert_eq!(row.total_focused_seconds, shelf.focused_seconds);
            assert_eq!(row.display_name, shelf.display_name);
            assert_eq!(row.icon_url, shelf.icon_url);
        }
        assert_eq!(
            (
                software[0].tier_hours,
                software[0].reached_on.as_str(),
                software[0].used_days
            ),
            (50, "2026-07-09", 3)
        );
        assert_eq!(software[0].process_name, process_name(&store, &code));
        assert_eq!((software[1].tier_hours, software[1].used_days), (10, 1));
    }

    #[test]
    fn milestone_software_is_not_limited_and_sorts_by_tier_then_focus() {
        let (_file, store) = migrated_store();
        let day = date(2026, 7, 1);
        let keys_by_hours: Vec<(i64, String)> = (1..=35)
            .map(|n| {
                let (_, key) = software(&store, &format!("App{n:02}.exe"));
                let hours = if n == 1 { 100 } else { 10 + n };
                focus_day(&store, day, &key, hours * H);
                (hours, key)
            })
            .collect();

        let software = milestone_software_from_store(&store, false).expect("milestones");

        assert_eq!(software.len(), 35);
        assert_eq!(software[0].identity_key, keys_by_hours[0].1); // 100 小时档最高
        assert_eq!(software[0].tier_hours, 100);
        assert_eq!(software[1].identity_key, keys_by_hours[34].1); // 45 小时，10 档里焦点最多
        assert!(software[1..].iter().all(|row| row.tier_hours == 10));
        assert!(software[1..]
            .windows(2)
            .all(|pair| pair[0].total_focused_seconds >= pair[1].total_focused_seconds));
    }

    #[test]
    fn milestone_software_excludes_hidden_software_unless_requested() {
        let (_file, store) = migrated_store();
        let (_, code) = software(&store, "Code.exe");
        let (_, game) = software(&store, "Game.exe");
        focus_day(&store, date(2026, 11, 1), &code, 12 * H);
        focus_day(&store, date(2026, 11, 1), &game, 60 * H);
        store
            .add_hidden_software_identities(std::slice::from_ref(&game))
            .expect("hide");

        let visible = milestone_software_from_store(&store, false).expect("visible");
        let all = milestone_software_from_store(&store, true).expect("all");

        assert_eq!(
            keys(visible.iter().map(|row| &row.identity_key)),
            vec![code.as_str()]
        );
        assert_eq!(
            keys(all.iter().map(|row| &row.identity_key)),
            vec![game.as_str(), code.as_str()]
        );
        let (_empty_file, empty) = migrated_store();
        assert!(milestone_software_from_store(&empty, false)
            .expect("empty")
            .is_empty());
    }

    #[test]
    fn achievements_summary_comings_goings_need_a_minute_of_all_time_window() {
        let (_file, store) = migrated_store();
        let (_, base) = software(&store, "Base.exe");
        let (_, installer) = software(&store, "Setup.exe");
        let (_, split) = software(&store, "Split.exe");
        let (_, old_blip) = software(&store, "OldBlip.exe");
        let today = date(2026, 11, 21);
        window_day(&store, today - Duration::days(100), &base, H);
        window_day(&store, today, &base, H);
        window_day(&store, today - Duration::days(3), &installer, 59);
        // 两天各 30 秒，累计恰好 1 分钟
        window_day(&store, today - Duration::days(4), &split, 30);
        window_day(&store, today - Duration::days(2), &split, 30);
        window_day(&store, today - Duration::days(60), &old_blip, 59);

        let summary = achievements_summary_from_store(&store, 90, false, today).unwrap();

        assert_eq!(
            keys(summary.new_software.iter().map(|row| &row.identity_key)),
            vec![split.as_str()]
        );
        assert_eq!(
            summary.new_software[0].date,
            (today - Duration::days(4)).to_string()
        );
        assert!(summary.dormant_software.is_empty());
    }
}

#[cfg(test)]
mod local_date_bounds_tests {
    use super::local_date_bounds_in;
    use chrono::{DateTime, FixedOffset, NaiveDate, Utc};

    fn utc(value: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(value)
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn local_date_bounds_in_spans_one_day_for_fixed_offsets() {
        let date = NaiveDate::from_ymd_opt(2026, 6, 5).unwrap();
        let east = FixedOffset::east_opt(8 * 3600).unwrap();
        assert_eq!(
            local_date_bounds_in(date, &east),
            (utc("2026-06-04T16:00:00Z"), utc("2026-06-05T16:00:00Z"))
        );
        let west = FixedOffset::west_opt(5 * 3600).unwrap();
        assert_eq!(
            local_date_bounds_in(date, &west),
            (utc("2026-06-05T05:00:00Z"), utc("2026-06-06T05:00:00Z"))
        );
    }
}

#[cfg(test)]
mod timeline_command_tests {
    use super::{local_date_bounds_in, timeline_summary_from_store, TimelineSummary};
    use crate::storage::Store;
    use chrono::{DateTime, Duration, Local, NaiveDate, SecondsFormat, TimeZone, Utc};
    use tempfile::NamedTempFile;

    fn migrated_store() -> (NamedTempFile, Store) {
        let db_file = NamedTempFile::new().expect("temp db");
        let store = Store::open(db_file.path()).expect("open store");
        store.migrate().expect("migrate");
        (db_file, store)
    }

    /// `(app_id, identity_key)` for a fixture app.
    fn software(store: &Store, process_name: &str) -> (i64, String) {
        let app_id = store
            .upsert_app(
                process_name,
                &format!(r"X:\Fixtures\{process_name}"),
                process_name,
            )
            .expect("app")
            .id;
        let identity_key = store
            .upsert_software_identity_for_app(app_id)
            .expect("identity")
            .identity_key;
        (app_id, identity_key)
    }

    fn day(day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 6, day).unwrap()
    }

    /// `minutes` after the local start of `date`.
    fn at(date: NaiveDate, minutes: i64) -> DateTime<Utc> {
        local_date_bounds_in(date, &Local).0 + Duration::minutes(minutes)
    }

    fn ms(value: DateTime<Utc>) -> String {
        value.to_rfc3339_opts(SecondsFormat::Millis, false)
    }

    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 6, 20, 12, 0, 0).unwrap()
    }

    /// A segment on `date` from `start` for `minutes`, both in minutes.
    fn segment(
        store: &Store,
        date: NaiveDate,
        start: i64,
        minutes: i64,
        focus: Option<&str>,
        is_active: bool,
        reason: &str,
    ) {
        store
            .insert_timeline_segment(
                date,
                at(date, start),
                at(date, start + minutes),
                minutes * 60,
                focus,
                is_active,
                reason,
            )
            .expect("segment");
    }

    fn summary(store: &Store, date: NaiveDate, include_hidden: bool) -> TimelineSummary {
        timeline_summary_from_store(store, &date.to_string(), include_hidden, now())
            .expect("summary")
    }

    #[test]
    fn timeline_summary_rejects_invalid_dates_and_handles_an_empty_database() {
        let (_db, store) = migrated_store();
        for invalid in ["2026-6-5", "2026-02-30", "+12026-06-05", ""] {
            assert_eq!(
                timeline_summary_from_store(&store, invalid, false, now()).unwrap_err(),
                "timeline_invalid_date",
                "{invalid:?}"
            );
        }
        let empty = summary(&store, day(5), false);
        let (start, end) = local_date_bounds_in(day(5), &Local);
        assert_eq!(empty.date, "2026-06-05");
        assert_eq!((empty.day_start, empty.day_end), (ms(start), ms(end)));
        assert_eq!(empty.generated_at, ms(now()));
        assert_eq!(empty.day_status, "before_collection");
        assert_eq!(empty.collection_started_at, None);
        assert_eq!(empty.first_recorded_date, None);
        assert!(empty.segments.is_empty());
        assert!(empty.focus_segments.is_empty());
        assert!(empty.active_segments.is_empty());
        assert!(empty.running.is_empty());
        assert!(empty.software.is_empty());
    }

    #[test]
    fn timeline_summary_reports_day_status_and_collection_start() {
        let (_db, store) = migrated_store();
        store
            .increment_daily_system_usage(day(1), 10, 5, 10)
            .expect("system usage");
        // Written out of order: the first segment is found by date and start, not by id.
        segment(&store, day(7), 0, 5, None, true, "tracker_started");
        segment(&store, day(5), 90, 5, None, true, "tracker_started");
        segment(&store, day(5), 60, 5, None, true, "clock_rollback");

        let statuses: Vec<String> = [4, 5, 6, 7]
            .into_iter()
            .map(|d| summary(&store, day(d), false).day_status)
            .collect();
        assert_eq!(
            statuses,
            [
                "before_collection",
                "collection_started",
                "collected",
                "collected"
            ]
        );
        let collected = summary(&store, day(6), false);
        assert!(collected.segments.is_empty());
        assert_eq!(collected.collection_started_at, Some(ms(at(day(5), 60))));
        assert_eq!(collected.first_recorded_date.as_deref(), Some("2026-06-01"));
    }

    type FocusShape = (String, String, i64, Option<String>);

    fn focus_shape(result: &TimelineSummary) -> Vec<FocusShape> {
        result
            .focus_segments
            .iter()
            .map(|s| {
                (
                    s.start.clone(),
                    s.end.clone(),
                    s.seconds,
                    s.focus_identity_key.clone(),
                )
            })
            .collect()
    }

    #[test]
    fn timeline_summary_merges_focus_and_active_bands() {
        let (_db, store) = migrated_store();
        let a = software(&store, "a.exe").1;
        let b = software(&store, "b.exe").1;
        let c = software(&store, "c.exe").1;
        let d = day(5);
        segment(&store, d, 0, 10, Some(&a), true, "tracker_started");
        segment(&store, d, 10, 10, Some(&a), false, "activity_changed");
        segment(&store, d, 20, 10, Some(&b), false, "focus_changed");
        segment(&store, d, 30, 10, Some(&c), true, "focus_changed");
        segment(&store, d, 40, 10, Some(&c), false, "activity_changed");

        let result = summary(&store, d, false);
        assert_eq!(
            focus_shape(&result),
            vec![
                (ms(at(d, 0)), ms(at(d, 20)), 1200, Some(a.clone())),
                (ms(at(d, 20)), ms(at(d, 30)), 600, Some(b.clone())),
                (ms(at(d, 30)), ms(at(d, 50)), 1200, Some(c.clone())),
            ]
        );
        let active: Vec<_> = result
            .active_segments
            .iter()
            .map(|s| (s.start.clone(), s.end.clone(), s.seconds, s.is_active))
            .collect();
        assert_eq!(
            active,
            vec![
                (ms(at(d, 0)), ms(at(d, 10)), 600, true),
                (ms(at(d, 10)), ms(at(d, 30)), 1200, false),
                (ms(at(d, 30)), ms(at(d, 40)), 600, true),
                (ms(at(d, 40)), ms(at(d, 50)), 600, false),
            ]
        );

        // After a rollback the row before by start is not the true predecessor:
        // B's activity change (by id) joins B's rollback row, not A's row.
        let e = day(6);
        segment(&store, e, 30, 10, Some(&a), true, "tracker_started");
        segment(&store, e, 28, 5, Some(&b), true, "clock_rollback");
        segment(&store, e, 33, 5, Some(&b), false, "activity_changed");
        let result = summary(&store, e, false);
        let starts: Vec<_> = result.segments.iter().map(|s| s.start.clone()).collect();
        assert_eq!(starts, [ms(at(e, 28)), ms(at(e, 30)), ms(at(e, 33))]);
        assert_eq!(
            focus_shape(&result),
            vec![
                (ms(at(e, 28)), ms(at(e, 38)), 600, Some(b.clone())),
                (ms(at(e, 30)), ms(at(e, 40)), 600, Some(a.clone())),
            ]
        );
        // B's rollback row has A's activity state but is not a focus change.
        assert_eq!(
            active_shape(&result),
            vec![
                (ms(at(e, 28)), ms(at(e, 33)), 300, true),
                (ms(at(e, 30)), ms(at(e, 40)), 600, true),
                (ms(at(e, 33)), ms(at(e, 38)), 300, false),
            ]
        );

        // Rows opened by a break keep their own group even when focus and
        // activity match the row before.
        let f = day(7);
        segment(&store, f, 0, 10, Some(&a), true, "tracker_started");
        segment(&store, f, 20, 10, Some(&a), true, "scan_gap");
        segment(&store, f, 30, 5, Some(&a), false, "activity_changed");
        segment(&store, f, 35, 5, Some(&b), false, "focus_changed");
        segment(&store, f, 40, 5, Some(&b), false, "day_changed");
        let result = summary(&store, f, false);
        assert_eq!(
            focus_shape(&result),
            vec![
                (ms(at(f, 0)), ms(at(f, 10)), 600, Some(a.clone())),
                (ms(at(f, 20)), ms(at(f, 35)), 900, Some(a)),
                (ms(at(f, 35)), ms(at(f, 40)), 300, Some(b.clone())),
                (ms(at(f, 40)), ms(at(f, 45)), 300, Some(b)),
            ]
        );
        assert_eq!(
            active_shape(&result),
            vec![
                (ms(at(f, 0)), ms(at(f, 10)), 600, true),
                (ms(at(f, 20)), ms(at(f, 30)), 600, true),
                (ms(at(f, 30)), ms(at(f, 40)), 600, false),
                (ms(at(f, 40)), ms(at(f, 45)), 300, false),
            ]
        );
    }

    fn active_shape(result: &TimelineSummary) -> Vec<(String, String, i64, bool)> {
        result
            .active_segments
            .iter()
            .map(|s| (s.start.clone(), s.end.clone(), s.seconds, s.is_active))
            .collect()
    }

    #[test]
    fn timeline_summary_returns_segments_past_the_day_bounds_whole() {
        let (_db, store) = migrated_store();
        let d = day(5);
        // Written under another time zone: starts before this day's local start.
        segment(&store, d, -30, 40, None, true, "tracker_started");
        let result = summary(&store, d, false);
        let whole = (ms(at(d, -30)), ms(at(d, 10)), 2400);
        let segment = &result.segments[0];
        assert_eq!(
            (segment.start.clone(), segment.end.clone(), segment.seconds),
            whole
        );
        assert_eq!(
            focus_shape(&result),
            vec![(whole.0.clone(), whole.1.clone(), whole.2, None)]
        );
        assert_eq!(
            active_shape(&result),
            vec![(whole.0, whole.1, whole.2, true)]
        );
    }

    #[test]
    fn timeline_summary_masks_hidden_focus_without_changing_totals() {
        let (_db, store) = migrated_store();
        let a = software(&store, "a.exe").1;
        let b = software(&store, "b.exe").1;
        let d = day(5);
        segment(&store, d, 0, 10, Some(&a), true, "tracker_started");
        segment(&store, d, 10, 10, Some(&b), true, "focus_changed");
        segment(&store, d, 20, 10, None, true, "focus_changed");
        store
            .add_hidden_software_identities(std::slice::from_ref(&a))
            .expect("hide");

        let masked = summary(&store, d, false);
        let rows: Vec<_> = masked
            .segments
            .iter()
            .map(|s| (s.focus_identity_key.clone(), s.focus_hidden, s.seconds))
            .collect();
        assert_eq!(
            rows,
            vec![
                (None, true, 600),
                (Some(b.clone()), false, 600),
                (None, false, 600)
            ]
        );
        let focus: Vec<_> = masked
            .focus_segments
            .iter()
            .map(|s| (s.focus_identity_key.clone(), s.focus_hidden))
            .collect();
        assert_eq!(
            focus,
            vec![(None, true), (Some(b.clone()), false), (None, false)]
        );
        let software: Vec<_> = masked
            .software
            .iter()
            .map(|s| s.identity_key.clone())
            .collect();
        assert_eq!(software, std::slice::from_ref(&b));

        let full = summary(&store, d, true);
        assert_eq!(
            full.segments.iter().map(|s| s.seconds).sum::<i64>(),
            masked.segments.iter().map(|s| s.seconds).sum::<i64>()
        );
        assert!(full.segments.iter().all(|s| !s.focus_hidden));
        assert!(full.focus_segments.iter().all(|s| !s.focus_hidden));
        assert_eq!(
            full.segments[0].focus_identity_key.as_deref(),
            Some(a.as_str())
        );
        let software: Vec<_> = full
            .software
            .iter()
            .map(|s| (s.identity_key.clone(), s.display_name.clone(), s.is_hidden))
            .collect();
        let mut expected = vec![(a, "a".to_string(), true), (b, "b".to_string(), false)];
        expected.sort();
        assert_eq!(software, expected);
    }

    #[test]
    fn timeline_summary_runs_on_a_read_only_connection() {
        let (db, store) = migrated_store();
        segment(&store, day(5), 0, 10, None, true, "tracker_started");
        let reader = Store::open_read_only(db.path()).expect("read-only");
        let transaction = reader.savepoint().expect("savepoint");
        let result = summary(&reader, day(5), false);
        transaction.commit().expect("commit");
        assert_eq!(result.segments.len(), 1);
        assert_eq!(result.day_status, "collection_started");
    }

    /// A usage session; `end: None` leaves it open at `heartbeat`.
    fn session(
        store: &Store,
        app_id: i64,
        start: DateTime<Utc>,
        end: Option<DateTime<Utc>>,
        heartbeat: DateTime<Utc>,
    ) {
        let id = store.start_session(app_id, start).expect("session");
        store.heartbeat_session(id, heartbeat).expect("heartbeat");
        if let Some(end) = end {
            store
                .close_session(id, end, "process_closed", false)
                .expect("close");
        }
    }

    fn hide_app(db: &NamedTempFile, app_id: i64) {
        rusqlite::Connection::open(db.path())
            .expect("raw open")
            .execute("UPDATE apps SET is_hidden = 1 WHERE id = ?1", [app_id])
            .expect("hide app");
    }

    /// `(app_id, identity_key)` for a version of one packaged app.
    fn packaged(store: &Store, version: &str) -> (i64, String) {
        let app_id = store
            .upsert_app(
                "TestApp.exe",
                &format!(
                    r"C:\Program Files\WindowsApps\Test.App_{version}_x64__publisher\TestApp.exe"
                ),
                "TestApp",
            )
            .expect("app")
            .id;
        let identity_key = store
            .upsert_software_identity_for_app(app_id)
            .expect("identity")
            .identity_key;
        (app_id, identity_key)
    }

    fn windows_notepad(store: &Store) -> (i64, String) {
        let app_id = store
            .upsert_app("notepad.exe", r"C:\Windows\System32\notepad.exe", "Notepad")
            .expect("app")
            .id;
        let identity_key = store
            .upsert_software_identity_for_app(app_id)
            .expect("identity")
            .identity_key;
        (app_id, identity_key)
    }

    type IntervalShape = (String, String, bool);

    fn running_shape(result: &TimelineSummary) -> Vec<(String, Vec<IntervalShape>)> {
        result
            .running
            .iter()
            .map(|entry| {
                (
                    entry.identity_key.clone(),
                    entry
                        .intervals
                        .iter()
                        .map(|i| (i.start.clone(), i.end.clone(), i.open))
                        .collect(),
                )
            })
            .collect()
    }

    fn window_shape(result: &TimelineSummary, identity_key: &str) -> (Vec<(String, String)>, i64) {
        let entry = result
            .running
            .iter()
            .find(|entry| entry.identity_key == identity_key)
            .expect("running entry");
        (
            entry
                .window_intervals
                .iter()
                .map(|i| (i.start.clone(), i.end.clone()))
                .collect(),
            entry.window_seconds,
        )
    }

    #[test]
    fn timeline_summary_running_intervals_cover_overlapping_sessions() {
        let (db, store) = migrated_store();
        let d = day(5);
        let (a_app, a) = software(&store, "a.exe");
        let (b_app, b) = software(&store, "b.exe");
        let (c1_app, c) = packaged(&store, "1.0.0.0");
        let (c2_app, c2) = packaged(&store, "2.0.0.0");
        assert_eq!(c, c2, "versions share one identity");
        let (e_app, _) = software(&store, "e.exe");
        let (f_app, _) = software(&store, "f.exe");
        let (g_app, _) = software(&store, "g.exe");
        let (k_app, k) = software(&store, "k.exe");
        let (m_app, m) = software(&store, "m.exe");
        let (notepad_app, _) = windows_notepad(&store);
        let (hidden_app, _) = software(&store, "h.exe");
        hide_app(&db, hidden_app);
        let day_end = local_date_bounds_in(d, &Local).1;

        // Yesterday 22:00 to today 02:00: clipped to the day's start.
        session(
            &store,
            a_app,
            at(day(4), 22 * 60),
            Some(at(d, 120)),
            at(d, 120),
        );
        // Started three days ago and still open: ends at its heartbeat.
        session(&store, b_app, at(day(2), 600), None, at(d, 600));
        // One identity, two versions. An open session that neither starts
        // last nor ends last makes its union open; a session inside another
        // does not shorten it; a disjoint pair stays apart, and sessions that
        // touch join.
        session(&store, c1_app, at(d, 480), None, at(d, 560));
        session(&store, c2_app, at(d, 490), Some(at(d, 500)), at(d, 500));
        session(&store, c2_app, at(d, 510), Some(at(d, 620)), at(d, 620));
        session(&store, c2_app, at(d, 700), Some(at(d, 720)), at(d, 720));
        session(&store, c1_app, at(d, 720), Some(at(d, 730)), at(d, 730));
        // Ends exactly at the day's start: nothing left after clipping.
        session(&store, e_app, at(day(4), 1380), Some(at(d, 0)), at(d, 0));
        // Fetched by the widened text filter but outside the day: one opened
        // the next morning, one last seen the evening before. Both still open.
        session(&store, f_app, at(day(6), 540), None, at(day(6), 600));
        session(&store, g_app, at(day(4), 600), None, at(day(4), 700));
        // Runs past the day's end: closed (its last heartbeat came earlier),
        // and open with a heartbeat after midnight. Both clip to the day's end.
        session(
            &store,
            k_app,
            at(d, 1380),
            Some(at(day(6), 60)),
            at(d, 1430),
        );
        session(&store, m_app, at(d, 1400), None, at(day(6), 30));
        // Filtered like the overview: a Windows program and a hidden app.
        session(&store, notepad_app, at(d, 60), Some(at(d, 90)), at(d, 90));
        session(&store, hidden_app, at(d, 60), Some(at(d, 90)), at(d, 90));

        let result = summary(&store, d, false);
        let mut expected = vec![
            (a.clone(), vec![(ms(at(d, 0)), ms(at(d, 120)), false)]),
            (b.clone(), vec![(ms(at(d, 0)), ms(at(d, 600)), true)]),
            (
                c.clone(),
                vec![
                    (ms(at(d, 480)), ms(at(d, 620)), true),
                    (ms(at(d, 700)), ms(at(d, 730)), false),
                ],
            ),
            (k.clone(), vec![(ms(at(d, 1380)), ms(day_end), false)]),
            (m.clone(), vec![(ms(at(d, 1400)), ms(day_end), true)]),
        ];
        expected.sort();
        assert_eq!(running_shape(&result), expected);
        assert!(result
            .running
            .iter()
            .all(|entry| entry.window_intervals.is_empty() && entry.window_seconds == 0));
        let software: Vec<_> = result
            .software
            .iter()
            .map(|s| s.identity_key.clone())
            .collect();
        let mut expected_software = vec![a, b, c, k, m];
        expected_software.sort();
        assert_eq!(software, expected_software);
    }

    #[test]
    fn timeline_summary_running_open_session_just_started_keeps_a_zero_length_interval() {
        let (_db, store) = migrated_store();
        let d = day(5);
        let (app, key) = software(&store, "a.exe");
        session(&store, app, at(d, 60), None, at(d, 60));
        let result = summary(&store, d, false);
        assert_eq!(
            running_shape(&result),
            vec![(key, vec![(ms(at(d, 60)), ms(at(d, 60)), true)])]
        );
    }

    #[test]
    fn timeline_summary_drops_hidden_running_entries_unless_included() {
        let (_db, store) = migrated_store();
        let d = day(5);
        let (a_app, a) = software(&store, "a.exe");
        let (b_app, b) = software(&store, "b.exe");
        session(&store, a_app, at(d, 60), Some(at(d, 120)), at(d, 120));
        session(&store, b_app, at(d, 60), Some(at(d, 120)), at(d, 120));
        for key in [&a, &b] {
            store
                .insert_timeline_window_span(d, key, at(d, 60), at(d, 90), 1800, "tracker_started")
                .expect("span");
        }
        store
            .add_hidden_software_identities(std::slice::from_ref(&a))
            .expect("hide");

        let masked = summary(&store, d, false);
        let keys: Vec<_> = masked
            .running
            .iter()
            .map(|e| e.identity_key.clone())
            .collect();
        assert_eq!(keys, std::slice::from_ref(&b));
        assert!(masked.software.iter().all(|s| s.identity_key != a));

        let full = summary(&store, d, true);
        let mut keys: Vec<_> = full
            .running
            .iter()
            .map(|e| e.identity_key.clone())
            .collect();
        keys.sort();
        let mut expected = vec![a.clone(), b];
        expected.sort();
        assert_eq!(keys, expected);
        assert_eq!(
            window_shape(&full, &a),
            (vec![(ms(at(d, 60)), ms(at(d, 90)))], 1800)
        );
        assert!(full
            .software
            .iter()
            .any(|s| s.identity_key == a && s.is_hidden));
    }

    struct OneSnapshot(Vec<crate::process_source::ProcessSnapshot>);

    impl crate::process_source::ProcessSource for OneSnapshot {
        fn snapshot(&mut self) -> Vec<crate::process_source::ProcessSnapshot> {
            self.0.clone()
        }
    }

    struct Awake;

    impl crate::activity::ActivitySource for Awake {
        fn idle_duration(&self) -> std::time::Duration {
            std::time::Duration::ZERO
        }
    }

    #[test]
    fn timeline_summary_window_intervals_union_and_match_foreground_seconds() {
        let (db, store) = migrated_store();
        let d = day(5);
        let code = crate::process_source::ProcessSnapshot {
            pid: 42,
            process_name: "Code.exe".to_string(),
            executable_path: r"D:\Apps\Code\Code.exe".to_string(),
            has_visible_window: true,
            ..Default::default()
        };
        let mut tracker = crate::tracker::Tracker::new(store, OneSnapshot(vec![code]));
        for k in 0..3 {
            crate::tracker::run_tracker_tick(
                &mut tracker,
                &Awake,
                (at(d, 720) + Duration::seconds(5 * k)).with_timezone(&Local),
                std::time::Duration::from_secs(5),
                std::time::Duration::from_secs(300),
            )
            .expect("tick");
        }
        let store = tracker.store();
        let raw = rusqlite::Connection::open(db.path()).expect("raw open");
        let (code_key, foreground): (String, i64) = raw
            .query_row(
                "SELECT identity_key, foreground_seconds FROM daily_software_runtime_usage
                 WHERE usage_date = ?1 AND foreground_seconds > 0",
                [d.to_string()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .expect("foreground row");
        assert_eq!(foreground, 15);

        let x = software(store, "x.exe").1;
        let ms_after = |minutes: i64, millis: i64| at(d, minutes) + Duration::milliseconds(millis);
        let (day_start, day_end) = local_date_bounds_in(d, &Local);
        let millis = Duration::milliseconds;
        for (date, start, end, seconds) in [
            // Two versions' rows overlap.
            (d, at(d, 780), at(d, 790), 600),
            (d, at(d, 785), at(d, 800), 900),
            // Half a second after the last one ends: still one interval.
            (d, ms_after(800, 500), at(d, 810), 569),
            // A second and a half later: a new interval...
            (d, ms_after(810, 1_500), at(d, 820), 598),
            // ...which a row exactly one second later joins.
            (d, ms_after(820, 1_000), at(d, 825), 299),
            // Union, then clip: these meet within a second across the day's
            // start, so the day's interval starts at the day's start.
            (d, at(d, -10), day_start - millis(500), 599),
            (d, day_start + millis(300), at(d, 5), 300),
            // Runs past the day's end (another time zone): clipped there.
            (
                d,
                day_end - Duration::minutes(5),
                day_end + Duration::minutes(5),
                600,
            ),
            // Dated the day before (another time zone) though it lies in this day.
            (day(4), at(d, 840), at(d, 850), 600),
        ] {
            store
                .insert_timeline_window_span(date, &x, start, end, seconds, "window_opened")
                .expect("span");
        }
        // Identities whose apps are all filtered show no window time either...
        let (y_app, y) = software(store, "y.exe");
        hide_app(&db, y_app);
        let (_, notepad) = windows_notepad(store);
        for key in [&y, &notepad] {
            store
                .insert_timeline_window_span(d, key, at(d, 900), at(d, 910), 600, "window_opened")
                .expect("span");
        }
        // ...but one tracked member app is enough to keep them.
        let (hidden_version, package) = packaged(store, "1.0.0.0");
        let (_, same_package) = packaged(store, "2.0.0.0");
        assert_eq!(package, same_package);
        hide_app(&db, hidden_version);
        store
            .insert_timeline_window_span(d, &package, at(d, 900), at(d, 910), 600, "window_opened")
            .expect("span");
        let result = summary(store, d, false);
        assert_eq!(result.day_status, "collection_started");
        let (code_windows, code_seconds) = window_shape(&result, &code_key);
        assert_eq!(code_seconds, foreground);
        assert_eq!(
            code_windows,
            vec![(
                ms(at(d, 720) - Duration::seconds(5)),
                ms(at(d, 720) + Duration::seconds(10))
            )]
        );
        assert_eq!(
            window_shape(&result, &x),
            (
                vec![
                    (ms(day_start), ms(at(d, 5))),
                    (ms(at(d, 780)), ms(at(d, 810))),
                    (ms(ms_after(810, 1_500)), ms(at(d, 825))),
                    (ms(day_end - Duration::minutes(5)), ms(day_end)),
                ],
                600 + 900 + 569 + 598 + 299 + 599 + 300 + 600
            )
        );
        assert_eq!(
            window_shape(&result, &package),
            (vec![(ms(at(d, 900)), ms(at(d, 910)))], 600)
        );
        assert!(result
            .running
            .iter()
            .all(|entry| entry.identity_key != y && entry.identity_key != notepad));
    }

    #[test]
    fn timeline_summary_before_collection_has_no_window_record() {
        let (_db, store) = migrated_store();
        let (app, key) = software(&store, "a.exe");
        // Collection starts on day 5; day 3 only has a session.
        store
            .insert_timeline_segment(
                day(5),
                at(day(5), 0),
                at(day(5), 5),
                300,
                None,
                true,
                "tracker_started",
            )
            .expect("segment");
        session(
            &store,
            app,
            at(day(3), 600),
            Some(at(day(3), 660)),
            at(day(3), 660),
        );
        let result = summary(&store, day(3), false);
        assert_eq!(result.day_status, "before_collection");
        assert_eq!(
            running_shape(&result),
            vec![(
                key.clone(),
                vec![(ms(at(day(3), 600)), ms(at(day(3), 660)), false)]
            )]
        );
        assert_eq!(window_shape(&result, &key), (vec![], 0));
    }

    /// Writes the timeline summary of chosen days of a database copy, with
    /// hidden software and without, as `<date>.hidden.json` and
    /// `<date>.visible.json` for an acceptance check against independent SQL.
    /// `GST_BENCH_DB` is the copy (never the live database, which this refuses),
    /// `GST_TIMELINE_OUT` the folder the files go to, and `GST_ACCEPT_DATES` a
    /// comma-separated list of dates. Prints nothing, so no recorded name or
    /// duration reaches the terminal.
    #[test]
    #[ignore = "requires GST_BENCH_DB, GST_TIMELINE_OUT and GST_ACCEPT_DATES"]
    fn real_database_timeline_export() {
        let live = std::env::var("APPDATA")
            .ok()
            .map(|appdata| std::path::Path::new(&appdata).join("com.globalsoftwaretimer.app"))
            .filter(|live| live.exists())
            .map(|live| live.canonicalize().expect("the live data folder resolves"));
        let outside_live = |path: &std::path::Path, name: &str| {
            if let Some(live) = &live {
                assert!(
                    !path.starts_with(live),
                    "{name} points into the live data folder"
                );
            }
        };
        let copy =
            std::path::PathBuf::from(std::env::var("GST_BENCH_DB").expect("set GST_BENCH_DB"))
                .canonicalize()
                .expect("GST_BENCH_DB exists");
        outside_live(&copy, "GST_BENCH_DB");
        let out = std::path::PathBuf::from(
            std::env::var("GST_TIMELINE_OUT").expect("set GST_TIMELINE_OUT"),
        );
        // The folder must already exist, so nothing is created before the check.
        let out = out.canonicalize().expect("GST_TIMELINE_OUT exists");
        outside_live(&out, "GST_TIMELINE_OUT");

        let store = Store::open_read_only(&copy).expect("open the copy read-only");
        let now = Utc::now();
        let dates = std::env::var("GST_ACCEPT_DATES").expect("set GST_ACCEPT_DATES");
        for date in dates
            .split(',')
            .map(str::trim)
            .filter(|date| !date.is_empty())
        {
            for (include_hidden, suffix) in [(true, "hidden"), (false, "visible")] {
                let transaction = store.savepoint().expect("savepoint");
                let summary = timeline_summary_from_store(&store, date, include_hidden, now)
                    .expect("summary");
                transaction.commit().expect("commit");
                let json = serde_json::to_vec(&summary).expect("json");
                std::fs::write(out.join(format!("{date}.{suffix}.json")), json).expect("write");
            }
        }
    }
}

#[cfg(test)]
mod day_view_tests {
    use super::{
        background_page_summary_from_store, calendar_summary_from_store,
        dashboard_summary_from_store, local_date_bounds_in, parse_view_date, SummaryDay,
        DAY_INVALID_DATE,
    };
    use crate::background::BackgroundProcessGroup;
    use crate::domain::AppRuntimeStatus;
    use crate::storage::Store;
    use chrono::{
        DateTime, Duration, FixedOffset, Local, MappedLocalTime, NaiveDate, NaiveDateTime,
        TimeZone, Utc,
    };
    use std::collections::HashMap;
    use tempfile::NamedTempFile;

    /// UTC-4, then at local midnight starting 2026-09-06 the clocks jump to
    /// 01:00 (UTC-3), so that day has no midnight and lasts 23 hours.
    #[derive(Debug, Clone, Copy)]
    struct MidnightGap;

    impl MidnightGap {
        fn before() -> FixedOffset {
            FixedOffset::west_opt(4 * 3600).unwrap()
        }

        fn after() -> FixedOffset {
            FixedOffset::west_opt(3 * 3600).unwrap()
        }

        fn switch_local() -> NaiveDateTime {
            date(2026, 9, 6).and_hms_opt(0, 0, 0).unwrap()
        }
    }

    impl TimeZone for MidnightGap {
        type Offset = FixedOffset;

        fn from_offset(_: &FixedOffset) -> Self {
            MidnightGap
        }

        fn offset_from_local_date(&self, local: &NaiveDate) -> MappedLocalTime<FixedOffset> {
            self.offset_from_local_datetime(&local.and_hms_opt(0, 0, 0).unwrap())
        }

        fn offset_from_local_datetime(
            &self,
            local: &NaiveDateTime,
        ) -> MappedLocalTime<FixedOffset> {
            let switch = Self::switch_local();
            if *local < switch {
                MappedLocalTime::Single(Self::before())
            } else if *local < switch + Duration::hours(1) {
                MappedLocalTime::None
            } else {
                MappedLocalTime::Single(Self::after())
            }
        }

        fn offset_from_utc_date(&self, utc: &NaiveDate) -> FixedOffset {
            self.offset_from_utc_datetime(&utc.and_hms_opt(0, 0, 0).unwrap())
        }

        fn offset_from_utc_datetime(&self, utc: &NaiveDateTime) -> FixedOffset {
            // Local midnight at UTC-4 is 04:00 UTC.
            if *utc < Self::switch_local() + Duration::hours(4) {
                Self::before()
            } else {
                Self::after()
            }
        }
    }

    fn date(year: i32, month: u32, day: u32) -> NaiveDate {
        NaiveDate::from_ymd_opt(year, month, day).unwrap()
    }

    fn utc(value: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(value)
            .unwrap()
            .with_timezone(&Utc)
    }

    fn migrated_store() -> (NamedTempFile, Store) {
        let file = NamedTempFile::new().expect("temp db");
        let store = Store::open(file.path()).expect("open store");
        store.migrate().expect("migrate");
        (file, store)
    }

    fn app(store: &Store, name: &str) -> i64 {
        store
            .upsert_app(
                &format!("{name}.exe"),
                &format!(r"X:\Fixtures\{name}\{name}.exe"),
                name,
            )
            .expect("app")
            .id
    }

    fn closed_session(store: &Store, app_id: i64, start: DateTime<Utc>, end: DateTime<Utc>) {
        let id = store.start_session(app_id, start).expect("start");
        store
            .close_session(id, end, "process_closed", false)
            .expect("close");
    }

    /// A local past day read through the machine's own time zone.
    fn past_day(day: NaiveDate) -> SummaryDay {
        let (start, end) = local_date_bounds_in(day, &Local);
        SummaryDay {
            date: day,
            start,
            until: end,
            is_today: false,
        }
    }

    fn group(key: &str, count: u32, memory: u64, cpu: f32) -> BackgroundProcessGroup {
        BackgroundProcessGroup {
            family_key: key.into(),
            display_name: key.into(),
            process_name: format!("{key}.exe"),
            executable_path: format!(r"X:\Fixtures\{key}.exe"),
            process_count: count,
            cpu_percent: cpu,
            memory_bytes: memory,
        }
    }

    #[test]
    fn parse_view_date_accepts_today_and_past_days_only() {
        let today = date(2026, 11, 24);
        assert_eq!(parse_view_date(None, today), Ok(today));
        assert_eq!(parse_view_date(Some("2026-11-24"), today), Ok(today));
        assert_eq!(
            parse_view_date(Some("2025-01-31"), today),
            Ok(date(2025, 1, 31))
        );
        for bad in [
            "2026-11-25",
            "2027-01-01",
            "",
            "2026-1-05",
            "2026-02-30",
            "20261124",
            "+2026-11-24",
            "yesterday",
        ] {
            assert_eq!(
                parse_view_date(Some(bad), today),
                Err(DAY_INVALID_DATE.to_string()),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn summary_day_reads_today_until_now_and_a_past_day_to_its_end() {
        let east = FixedOffset::east_opt(8 * 3600).unwrap();
        let now = utc("2026-11-24T05:30:00Z"); // 13:30 local

        let today = SummaryDay::resolve_in(None, now, &east).unwrap();
        assert_eq!(
            today,
            SummaryDay {
                date: date(2026, 11, 24),
                start: utc("2026-11-23T16:00:00Z"),
                until: now,
                is_today: true,
            }
        );
        assert_eq!(
            SummaryDay::resolve_in(Some("2026-11-24"), now, &east).unwrap(),
            today
        );

        let past = SummaryDay::resolve_in(Some("2026-11-20"), now, &east).unwrap();
        assert_eq!(
            past,
            SummaryDay {
                date: date(2026, 11, 20),
                start: utc("2026-11-19T16:00:00Z"),
                until: utc("2026-11-20T16:00:00Z"),
                is_today: false,
            }
        );

        // "Today" is the local date of `now`, not the UTC one.
        let late_evening = utc("2026-11-24T17:00:00Z"); // 01:00 on the 25th locally
        assert!(
            SummaryDay::resolve_in(Some("2026-11-25"), late_evening, &east)
                .unwrap()
                .is_today
        );
        assert_eq!(
            SummaryDay::resolve_in(Some("2026-11-25"), now, &east),
            Err(DAY_INVALID_DATE.to_string())
        );
    }

    #[test]
    fn summary_day_uses_dst_safe_bounds_for_a_day_without_midnight() {
        let gap_day = date(2026, 9, 6);
        assert_eq!(
            local_date_bounds_in(gap_day, &MidnightGap),
            (utc("2026-09-06T04:00:00Z"), utc("2026-09-07T03:00:00Z"))
        );
        assert_eq!(
            local_date_bounds_in(date(2026, 9, 5), &MidnightGap).1,
            utc("2026-09-06T04:00:00Z")
        );

        let later = utc("2026-09-10T12:00:00Z");
        let past = SummaryDay::resolve_in(Some("2026-09-06"), later, &MidnightGap).unwrap();
        assert_eq!(past.until - past.start, Duration::hours(23));
        assert!(!past.is_today);

        let on_the_day = utc("2026-09-06T12:00:00Z");
        let today = SummaryDay::resolve_in(None, on_the_day, &MidnightGap).unwrap();
        assert_eq!(today.date, gap_day);
        assert_eq!(today.start, utc("2026-09-06T04:00:00Z"));
        assert_eq!(today.until, on_the_day);
        assert!(today.is_today);
    }

    #[test]
    fn past_day_dashboard_clips_to_the_day_and_lists_only_that_days_software() {
        let (_file, store) = migrated_store();
        let day = date(2026, 11, 20);
        let view = past_day(day);
        let crossing = app(&store, "Crossing");
        let earlier = app(&store, "Earlier");
        let later = app(&store, "Later");
        let open = app(&store, "Open");
        let active_only = app(&store, "ActiveOnly");

        // 22:00 the evening before until 02:00: 2 h that day, 4 h in total.
        closed_session(
            &store,
            crossing,
            view.start - Duration::hours(2),
            view.start + Duration::hours(2),
        );
        // A later session of the same software is not part of that day's 累计.
        closed_session(
            &store,
            crossing,
            view.until + Duration::hours(30),
            view.until + Duration::hours(40),
        );
        closed_session(
            &store,
            earlier,
            view.start - Duration::hours(30),
            view.start - Duration::hours(20),
        );
        closed_session(
            &store,
            later,
            view.until + Duration::hours(1),
            view.until + Duration::hours(3),
        );
        // Still open: started at 21:00 and last seen two days later.
        let open_id = store
            .start_session(open, view.until - Duration::hours(3))
            .unwrap();
        store
            .heartbeat_session(open_id, view.until + Duration::hours(48))
            .unwrap();
        // Active that day although its only session ran on the day before.
        closed_session(
            &store,
            active_only,
            view.start - Duration::hours(10),
            view.start - Duration::hours(9),
        );
        store
            .increment_daily_app_usage(day, active_only, 0, 120)
            .unwrap();
        store
            .increment_daily_app_usage(day, crossing, 0, 900)
            .unwrap();
        store
            .increment_daily_system_usage(day - Duration::days(3), 60, 60, 60)
            .unwrap();
        store
            .increment_daily_system_usage(day, 7200, 1800, 9000)
            .unwrap();
        let live = HashMap::from([
            (crossing, AppRuntimeStatus::Foreground),
            (open, AppRuntimeStatus::Tray),
        ]);

        let summary = dashboard_summary_from_store(&store, view, &live, Some(true)).unwrap();

        assert_eq!(summary.usage_date, "2026-11-20");
        assert!(!summary.is_today);
        assert_eq!(summary.last_scan_succeeded, Some(true));
        assert_eq!(summary.recorded_today_seconds, 7200);
        assert_eq!(summary.active_today_seconds, 1800);
        let rows = summary
            .apps
            .iter()
            .map(|row| {
                (
                    row.display_name.as_str(),
                    row.today_seconds,
                    row.active_today_seconds,
                    row.total_seconds,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            rows,
            vec![
                ("Crossing", 2 * 3600, 900, 4 * 3600),
                ("Open", 3 * 3600, 0, 3 * 3600),
                ("ActiveOnly", 0, 120, 3600),
            ]
        );
        assert!(summary
            .apps
            .iter()
            .all(|row| row.status == AppRuntimeStatus::Closed && !row.is_running));
        assert_eq!(summary.most_used.unwrap().display_name, "Crossing");
    }

    #[test]
    fn past_day_dashboard_on_a_23_hour_day_clips_to_its_dst_bounds() {
        let (_file, store) = migrated_store();
        let gap_day = date(2026, 9, 6);
        let view = SummaryDay::resolve_in(
            Some("2026-09-06"),
            utc("2026-09-10T12:00:00Z"),
            &MidnightGap,
        )
        .unwrap();
        let all_day = app(&store, "AllDay");
        closed_session(
            &store,
            all_day,
            utc("2026-09-05T20:00:00Z"),
            utc("2026-09-07T10:00:00Z"),
        );
        store
            .increment_daily_system_usage(gap_day, 60, 30, 60)
            .unwrap();

        let summary = dashboard_summary_from_store(&store, view, &HashMap::new(), None).unwrap();

        assert_eq!(summary.usage_date, "2026-09-06");
        assert_eq!(summary.apps.len(), 1);
        assert_eq!(summary.apps[0].today_seconds, 23 * 3600);
        assert_eq!(summary.apps[0].total_seconds, 31 * 3600);
    }

    #[test]
    fn dashboard_before_the_data_start_is_empty() {
        let (_file, store) = migrated_store();
        let first = date(2026, 11, 20);
        let view = past_day(first - Duration::days(1));
        let legacy = app(&store, "Legacy");
        closed_session(
            &store,
            legacy,
            view.start + Duration::hours(1),
            view.start + Duration::hours(2),
        );

        let no_data = dashboard_summary_from_store(&store, view, &HashMap::new(), None).unwrap();
        assert!(no_data.apps.is_empty());

        store
            .increment_daily_system_usage(first, 60, 30, 60)
            .unwrap();
        let summary = dashboard_summary_from_store(&store, view, &HashMap::new(), None).unwrap();

        assert_eq!(summary.usage_date, "2026-11-19");
        assert!(!summary.is_today);
        assert!(summary.apps.is_empty());
        assert!(summary.most_used.is_none());
        assert_eq!(summary.recorded_today_seconds, 0);
        assert_eq!(summary.active_today_seconds, 0);
    }

    /// A day after the data start with no `daily_system_usage` row: sessions
    /// still say what ran, so their rows show with zero day totals.
    #[test]
    fn gap_day_dashboard_lists_session_rows_with_zero_day_totals() {
        let (_file, store) = migrated_store();
        let day = date(2026, 11, 20);
        let view = past_day(day);
        let spanning = app(&store, "Spanning");
        // 20:00 the evening before until 03:00 the morning after.
        closed_session(
            &store,
            spanning,
            view.start - Duration::hours(4),
            view.until + Duration::hours(3),
        );
        store
            .increment_daily_system_usage(day - Duration::days(1), 3600, 600, 3600)
            .unwrap();
        store
            .increment_daily_system_usage(day + Duration::days(1), 3600, 600, 3600)
            .unwrap();

        let summary = dashboard_summary_from_store(&store, view, &HashMap::new(), None).unwrap();

        assert_eq!(summary.usage_date, "2026-11-20");
        assert!(!summary.is_today);
        assert_eq!(summary.recorded_today_seconds, 0);
        assert_eq!(summary.active_today_seconds, 0);
        let day_seconds = (view.until - view.start).num_seconds();
        let rows = summary
            .apps
            .iter()
            .map(|row| {
                (
                    row.display_name.as_str(),
                    row.today_seconds,
                    row.active_today_seconds,
                    row.total_seconds,
                    row.is_running,
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            rows,
            vec![("Spanning", day_seconds, 0, day_seconds + 4 * 3600, false)]
        );
        assert_eq!(summary.most_used.unwrap().display_name, "Spanning");

        let background = background_page_summary_from_store(&store, view, Vec::new(), 4).unwrap();
        assert!(background.rows.is_empty());
    }

    #[test]
    fn today_dashboard_keeps_live_statuses_and_reports_is_today() {
        let (_file, store) = migrated_store();
        let day = date(2026, 11, 24);
        let (start, _) = local_date_bounds_in(day, &Local);
        let view = SummaryDay {
            date: day,
            start,
            until: start + Duration::hours(10),
            is_today: true,
        };
        let code = app(&store, "Code");
        let id = store
            .start_session(code, start + Duration::hours(8))
            .unwrap();
        store
            .heartbeat_session(id, start + Duration::hours(9))
            .unwrap();
        let live = HashMap::from([(code, AppRuntimeStatus::Foreground)]);

        let summary = dashboard_summary_from_store(&store, view, &live, Some(true)).unwrap();

        assert!(summary.is_today);
        assert_eq!(summary.usage_date, "2026-11-24");
        assert_eq!(summary.apps[0].status, AppRuntimeStatus::Foreground);
        assert!(summary.apps[0].is_running);
        assert_eq!(summary.apps[0].today_seconds, 3600);
    }

    #[test]
    fn past_day_background_shows_stored_peaks_without_the_live_sample() {
        let (_file, store) = migrated_store();
        let day = date(2026, 11, 20);
        let view = past_day(day);
        let at = view.start + Duration::hours(1);
        store.increment_daily_system_usage(day, 60, 30, 60).unwrap();
        store
            .increment_daily_background_usage(day, &group("indexer", 2, 300, 50.0), 60, at)
            .unwrap();
        store
            .increment_daily_background_usage(day, &group("indexer", 5, 100, 0.0), 60, at)
            .unwrap();
        store
            .increment_daily_background_usage(
                day + Duration::days(1),
                &group("other", 1, 10, 10.0),
                60,
                at,
            )
            .unwrap();
        let live = vec![group("indexer", 1, 50, 100.0), group("fresh", 1, 10, 5.0)];

        let summary = background_page_summary_from_store(&store, view, live, 4).unwrap();

        assert_eq!(summary.usage_date, "2026-11-20");
        assert!(!summary.is_today);
        assert_eq!(summary.running_count, 0);
        assert_eq!(summary.logical_cores, 4);
        assert_eq!(summary.rows.len(), 1);
        let row = &summary.rows[0];
        assert_eq!(row.family_key, "indexer");
        assert!(!row.is_running);
        assert_eq!(row.cpu_percent, None);
        assert_eq!(row.process_count, 5);
        assert_eq!(row.memory_bytes, 300);
        assert_eq!(row.today_running_seconds, 120);
        assert_eq!(row.today_cpu_seconds, 30.0);
    }

    #[test]
    fn today_background_overlays_the_live_sample() {
        let (_file, store) = migrated_store();
        let day = date(2026, 11, 24);
        let (start, _) = local_date_bounds_in(day, &Local);
        let view = SummaryDay {
            date: day,
            start,
            until: start + Duration::hours(10),
            is_today: true,
        };
        store
            .increment_daily_background_usage(day, &group("indexer", 2, 300, 50.0), 60, start)
            .unwrap();

        let summary = background_page_summary_from_store(
            &store,
            view,
            vec![group("indexer", 1, 50, 100.0)],
            4,
        )
        .unwrap();

        assert!(summary.is_today);
        assert_eq!(summary.usage_date, "2026-11-24");
        assert_eq!(summary.running_count, 1);
        assert_eq!(summary.rows[0].cpu_percent, Some(25.0));
        assert_eq!(summary.rows[0].memory_bytes, 50);
    }

    #[test]
    fn background_before_the_data_start_is_empty() {
        let (_file, store) = migrated_store();
        let day = date(2026, 11, 19);
        store
            .increment_daily_background_usage(
                day,
                &group("indexer", 2, 300, 50.0),
                60,
                utc("2026-11-19T04:00:00Z"),
            )
            .unwrap();
        store
            .increment_daily_system_usage(day + Duration::days(1), 60, 30, 60)
            .unwrap();

        let summary =
            background_page_summary_from_store(&store, past_day(day), Vec::new(), 4).unwrap();

        assert_eq!(summary.usage_date, "2026-11-19");
        assert!(summary.rows.is_empty());
        assert_eq!(summary.running_count, 0);
    }

    #[test]
    fn calendar_summary_gives_today_and_the_data_start() {
        let (_file, store) = migrated_store();
        let today = date(2026, 11, 24);

        let empty = calendar_summary_from_store(&store, today).unwrap();
        assert_eq!(empty.today, "2026-11-24");
        assert_eq!(empty.data_start_date, None);

        store
            .increment_daily_system_usage(date(2026, 9, 3), 3600, 1200, 4000)
            .unwrap();
        store
            .increment_daily_system_usage(today, 7200, 5400, 7300)
            .unwrap();

        let summary = calendar_summary_from_store(&store, today).unwrap();

        assert_eq!(summary.today, "2026-11-24");
        assert_eq!(summary.data_start_date.as_deref(), Some("2026-09-03"));
        let json = serde_json::to_value(&summary).unwrap();
        let mut keys = json
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        keys.sort();
        assert_eq!(keys, vec!["data_start_date", "today"]);
    }
}
