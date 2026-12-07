use crate::classifier::{classify_process, Classification};
use crate::domain::{
    AppIdentity, AppRuntimeStatus, AppUsageSummary, DailySystemUsage, RunEventKind,
    SoftwareIdentity, SoftwarePageRow, SoftwarePageRows, UsageSession,
};
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, SecondsFormat, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::cell::{Ref, RefCell};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum StoreError {
    #[error("database schema version {found} is newer than supported version {supported}")]
    UnsupportedSchemaVersion { found: i64, supported: i64 },
    #[error("sqlite error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("datetime parse error: {0}")]
    ChronoParse(#[from] chrono::ParseError),
    #[error("{operation} updated {count} rows")]
    UnexpectedUpdateCount {
        operation: &'static str,
        count: usize,
    },
    #[error("software identity {identity_key} already exists in {conflicting_list}")]
    SoftwareIdentityListConflict {
        identity_key: String,
        conflicting_list: &'static str,
    },
}

pub type StoreResult<T> = Result<T, StoreError>;

/// A day with its earliest and latest record time.
pub type DayRecordedBounds = (NaiveDate, DateTime<Utc>, DateTime<Utc>);

#[derive(Debug, Clone, Copy, Default)]
struct SoftwareRuntimeSeconds {
    foreground_seconds: i64,
    background_seconds: i64,
}

#[derive(Debug, Clone, Copy, Default)]
struct SoftwareLegacyRuntimeSeconds {
    total_seconds: i64,
    today_seconds: i64,
}

/// 2 adds `daily_background_usage`; 3 adds `timeline_segments` and `timeline_window_spans`.
pub const SCHEMA_VERSION: i64 = 3;
/// WAL readers and the writer can briefly contend during checkpoints.
const BUSY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
static NEXT_SAVEPOINT_ID: AtomicU64 = AtomicU64::new(0);

/// The `CompanyName` of the executable at a path, or `None` when the file is
/// missing or carries none. Only used to keep two programs with the same file
/// name apart (v0.5.2); the company is never stored.
pub type CompanyReader = Box<dyn Fn(&str) -> Option<String> + Send>;

/// Saves a full copy of the database before a fold moves recorded history.
type MergeBackup<'a> = &'a dyn Fn() -> Result<PathBuf, String>;

/// Executable stems too common to say two installs are one software.
const GENERIC_EXECUTABLE_STEMS: &[&str] = &[
    "launcher",
    "game",
    "start",
    "client",
    "main",
    "app",
    "run",
    "play",
    "setup",
    "install",
    "installer",
    "update",
    "updater",
    "uninstall",
    "unins000",
    "bootstrap",
    "helper",
    "host",
    "server",
    "service",
    "electron",
];

pub struct Store {
    conn: Connection,
    companies: CompanyReader,
    sessions: RefCell<SessionCache>,
}

/// One `usage_sessions` row, its times parsed.
#[derive(Debug, Clone)]
struct CachedSession {
    id: i64,
    app_id: i64,
    started_at: DateTime<Utc>,
    ended_at: Option<DateTime<Utc>>,
    last_heartbeat_at: DateTime<Utc>,
}

/// Every session read so far, in `(app_id, id)` order, so the overview and the 软件 page do not read and parse
/// the whole history on every refresh. A closed session is never written again (only an open one gets heartbeats
/// and its end), so a refresh reads only the rows past the newest one seen and the rows that were open. When the
/// table does not hold exactly the rows kept here (a savepoint on this connection rolled some back) it is read
/// again in full.
#[derive(Debug, Default)]
struct SessionCache {
    sessions: Vec<CachedSession>,
    newest_id: i64,
    loaded: bool,
}

/// An `app:` identity considered for folding with others of its file name.
struct FoldCandidate {
    key: String,
    path: String,
    /// `None` for an identity not written yet, which is the newest.
    created_at: Option<String>,
    /// Once kept apart by a company conflict: folds again only with an
    /// identity whose company is read and equal to its own.
    kept_apart: bool,
}

/// What the same-software rule made of one file name's identities.
struct SoftwareGroups {
    /// Groups of one software, oldest first; groups of one left out.
    groups: Vec<Vec<FoldCandidate>>,
    /// Identities on a side of a company conflict, to be remembered.
    kept_apart: Vec<String>,
}

/// A nested-safe transaction boundary that rolls back unless explicitly committed.
#[must_use]
pub struct StoreSavepoint<'a> {
    conn: &'a Connection,
    name: String,
    committed: bool,
}

impl StoreSavepoint<'_> {
    pub fn commit(mut self) -> StoreResult<()> {
        self.conn
            .execute_batch(&format!("RELEASE SAVEPOINT {}", self.name))?;
        self.committed = true;
        Ok(())
    }
}

impl Drop for StoreSavepoint<'_> {
    fn drop(&mut self) {
        if !self.committed {
            let _ = self.conn.execute_batch(&format!(
                "ROLLBACK TO SAVEPOINT {0}; RELEASE SAVEPOINT {0}",
                self.name
            ));
        }
    }
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> StoreResult<Self> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(BUSY_TIMEOUT)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        Ok(Self::with_connection(conn))
    }

    pub fn open_read_only(path: impl AsRef<Path>) -> StoreResult<Self> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        conn.busy_timeout(BUSY_TIMEOUT)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        Ok(Self::with_connection(conn))
    }

    /// Wraps a connection the caller configured, e.g. a restore copy opened
    /// with `trusted_schema=OFF` and defensive mode.
    pub fn from_connection(conn: Connection) -> StoreResult<Self> {
        conn.busy_timeout(BUSY_TIMEOUT)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        Ok(Self::with_connection(conn))
    }

    pub fn into_connection(self) -> Connection {
        self.conn
    }

    fn with_connection(conn: Connection) -> Self {
        Self {
            conn,
            companies: Box::new(crate::version_info::company_name),
            sessions: RefCell::default(),
        }
    }

    /// Replaces the version-resource reader; tests hand in fake companies.
    pub fn set_company_reader(&mut self, reader: CompanyReader) {
        self.companies = reader;
    }

    pub fn savepoint(&self) -> StoreResult<StoreSavepoint<'_>> {
        let name = format!(
            "gst_{}",
            NEXT_SAVEPOINT_ID.fetch_add(1, AtomicOrdering::Relaxed)
        );
        self.conn.execute_batch(&format!("SAVEPOINT {name}"))?;
        Ok(StoreSavepoint {
            conn: &self.conn,
            name,
            committed: false,
        })
    }

    /// Brings the schema up to date and refreshes identities. Decides no new
    /// fold of existing identities (see [`Store::migrate_at_startup`]).
    pub fn migrate(&self) -> StoreResult<()> {
        self.migrate_with(None)
    }

    /// [`Store::migrate`] as the app runs it on every start: it also folds
    /// existing identities of one software installed in several folders.
    /// When a fold moves recorded history, a full copy of the database goes
    /// to `backups_dir\GST-合并前-<now>.db` first; without that copy nothing
    /// is folded this time.
    pub fn migrate_at_startup(&self, backups_dir: &Path, now: NaiveDateTime) -> StoreResult<()> {
        let backup = || -> Result<PathBuf, String> {
            let db_path = self
                .conn
                .path()
                .filter(|path| !path.is_empty())
                .ok_or_else(|| "the database has no file".to_string())?;
            crate::maintenance::backup_before_merge(Path::new(db_path), backups_dir, now)
        };
        self.migrate_with(Some(&backup))
    }

    fn migrate_with(&self, merge_backup: Option<MergeBackup<'_>>) -> StoreResult<()> {
        let version: i64 = self
            .conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))?;
        if version > SCHEMA_VERSION {
            return Err(StoreError::UnsupportedSchemaVersion {
                found: version,
                supported: SCHEMA_VERSION,
            });
        }
        // WAL must be selected outside a transaction; schema and data changes below are atomic.
        self.conn.pragma_update(None, "journal_mode", "WAL")?;
        let transaction = self.savepoint()?;
        if version == 0 {
            self.create_baseline_schema()?;
        }
        if version < 2 {
            self.create_background_usage_table()?;
        }
        if version < 3 {
            self.create_timeline_tables()?;
        }
        if version < SCHEMA_VERSION {
            self.conn
                .pragma_update(None, "user_version", SCHEMA_VERSION)?;
        }
        // Columns added in place without a schema bump (v0.4.9 tray_seconds) must reach every
        // existing database, not only one built from version 0.
        self.ensure_daily_software_runtime_usage_columns()?;
        // v0.5.2, also without a schema bump: on every start, never only in the baseline.
        self.create_identity_alias_table()?;
        self.maintain_software_identities(merge_backup)?;
        transaction.commit()
    }

    fn create_identity_alias_table(&self) -> StoreResult<()> {
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS software_identity_aliases (
                alias_key TEXT PRIMARY KEY,
                canonical_key TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            "#,
        )?;
        Ok(())
    }

    fn create_baseline_schema(&self) -> StoreResult<()> {
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS apps (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                process_name TEXT NOT NULL,
                executable_path TEXT NOT NULL,
                display_name TEXT NOT NULL,
                normalized_key TEXT NOT NULL UNIQUE,
                is_hidden INTEGER NOT NULL DEFAULT 0,
                is_user_renamed INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS run_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                app_id INTEGER,
                event_kind TEXT NOT NULL,
                payload_json TEXT,
                occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(app_id) REFERENCES apps(id)
            );

            CREATE TABLE IF NOT EXISTS usage_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                app_id INTEGER NOT NULL,
                started_at TEXT NOT NULL,
                ended_at TEXT,
                last_heartbeat_at TEXT NOT NULL,
                duration_seconds INTEGER NOT NULL DEFAULT 0,
                close_reason TEXT,
                recovered INTEGER NOT NULL DEFAULT 0,
                FOREIGN KEY(app_id) REFERENCES apps(id)
            );

            CREATE TABLE IF NOT EXISTS daily_app_usage (
                usage_date TEXT NOT NULL,
                app_id INTEGER NOT NULL,
                runtime_seconds INTEGER NOT NULL DEFAULT 0,
                active_seconds INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (usage_date, app_id),
                FOREIGN KEY(app_id) REFERENCES apps(id)
            );

            CREATE TABLE IF NOT EXISTS daily_system_usage (
                usage_date TEXT PRIMARY KEY,
                recorded_seconds INTEGER NOT NULL DEFAULT 0,
                active_seconds INTEGER NOT NULL DEFAULT 0,
                tracker_uptime_seconds INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS software_identities (
                identity_key TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                process_name TEXT NOT NULL,
                representative_executable_path TEXT NOT NULL,
                last_opened_at TEXT,
                last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS software_identity_members (
                identity_key TEXT NOT NULL,
                app_id INTEGER NOT NULL,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                PRIMARY KEY (identity_key, app_id),
                FOREIGN KEY(identity_key) REFERENCES software_identities(identity_key),
                FOREIGN KEY(app_id) REFERENCES apps(id)
            );

            CREATE TABLE IF NOT EXISTS focused_software_identities (
                identity_key TEXT PRIMARY KEY,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(identity_key) REFERENCES software_identities(identity_key)
            );

            CREATE TABLE IF NOT EXISTS hidden_software_identities (
                identity_key TEXT PRIMARY KEY,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY(identity_key) REFERENCES software_identities(identity_key)
            );

            CREATE TABLE IF NOT EXISTS daily_software_focus_usage (
                usage_date TEXT NOT NULL,
                identity_key TEXT NOT NULL,
                focused_seconds INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (usage_date, identity_key),
                FOREIGN KEY(identity_key) REFERENCES software_identities(identity_key)
            );

            CREATE TABLE IF NOT EXISTS daily_software_runtime_usage (
                usage_date TEXT NOT NULL,
                identity_key TEXT NOT NULL,
                foreground_seconds INTEGER NOT NULL DEFAULT 0,
                background_seconds INTEGER NOT NULL DEFAULT 0,
                first_recorded_at TEXT NOT NULL,
                last_recorded_at TEXT NOT NULL,
                tray_seconds INTEGER,
                PRIMARY KEY (usage_date, identity_key),
                FOREIGN KEY(identity_key) REFERENCES software_identities(identity_key)
            );

            CREATE TABLE IF NOT EXISTS app_settings (
                setting_key TEXT PRIMARY KEY,
                setting_value TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            "#,
        )?;
        self.ensure_daily_software_runtime_usage_columns()?;
        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS usage_sessions_app_id_idx ON usage_sessions(app_id, id);
             CREATE INDEX IF NOT EXISTS usage_sessions_open_idx ON usage_sessions(id) WHERE ended_at IS NULL;
             CREATE INDEX IF NOT EXISTS software_identity_members_app_id_idx ON software_identity_members(app_id);"
        )?;
        Ok(())
    }

    fn create_background_usage_table(&self) -> StoreResult<()> {
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS daily_background_usage (
                usage_date TEXT NOT NULL,
                family_key TEXT NOT NULL,
                display_name TEXT NOT NULL,
                process_name TEXT NOT NULL,
                executable_path TEXT NOT NULL,
                running_seconds INTEGER NOT NULL DEFAULT 0,
                cpu_core_seconds REAL NOT NULL DEFAULT 0,
                peak_memory_bytes INTEGER NOT NULL DEFAULT 0,
                peak_process_count INTEGER NOT NULL DEFAULT 0,
                last_seen_at TEXT NOT NULL,
                PRIMARY KEY (usage_date, family_key)
            );
            "#,
        )?;
        Ok(())
    }

    fn create_timeline_tables(&self) -> StoreResult<()> {
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS timeline_segments (
                id INTEGER PRIMARY KEY,
                usage_date TEXT NOT NULL,
                start_utc TEXT NOT NULL,
                end_utc TEXT NOT NULL,
                credited_seconds INTEGER NOT NULL,
                focus_identity_key TEXT REFERENCES software_identities(identity_key),
                is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
                start_reason TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS timeline_segments_date_idx ON timeline_segments(usage_date, start_utc);

            CREATE TABLE IF NOT EXISTS timeline_window_spans (
                id INTEGER PRIMARY KEY,
                usage_date TEXT NOT NULL,
                identity_key TEXT NOT NULL REFERENCES software_identities(identity_key),
                start_utc TEXT NOT NULL,
                end_utc TEXT NOT NULL,
                credited_seconds INTEGER NOT NULL,
                start_reason TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS timeline_window_spans_date_idx ON timeline_window_spans(usage_date, start_utc);
            "#,
        )?;
        Ok(())
    }

    /// Opens a timeline segment and returns its row id.
    #[allow(clippy::too_many_arguments)]
    pub fn insert_timeline_segment(
        &self,
        usage_date: NaiveDate,
        start: DateTime<Utc>,
        end: DateTime<Utc>,
        credited_seconds: i64,
        focus_identity_key: Option<&str>,
        is_active: bool,
        start_reason: &str,
    ) -> StoreResult<i64> {
        self.conn.execute(
            "INSERT INTO timeline_segments
                 (usage_date, start_utc, end_utc, credited_seconds, focus_identity_key, is_active, start_reason)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                usage_date.to_string(),
                timeline_timestamp(start),
                timeline_timestamp(end),
                credited_seconds,
                focus_identity_key,
                is_active,
                start_reason
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Moves a segment's end to `end` and adds `seconds` to its credit.
    pub fn extend_timeline_segment(
        &self,
        id: i64,
        end: DateTime<Utc>,
        seconds: i64,
    ) -> StoreResult<()> {
        let count = self.conn.execute(
            "UPDATE timeline_segments
             SET end_utc = ?2, credited_seconds = credited_seconds + ?3
             WHERE id = ?1",
            params![id, timeline_timestamp(end), seconds],
        )?;
        if count != 1 {
            return Err(StoreError::UnexpectedUpdateCount {
                operation: "extend_timeline_segment",
                count,
            });
        }
        Ok(())
    }

    /// Re-credits the last `seconds` of an active segment as inactive from
    /// `cutoff` on (v0.5.2, a departure): when they are all of its seconds the
    /// whole segment turns inactive; otherwise it ends at `cutoff` and a new
    /// inactive segment (same date and focus, `activity_changed`) holds the
    /// rest. Returns the id of the inactive part.
    pub fn take_back_timeline_segment(
        &self,
        id: i64,
        cutoff: DateTime<Utc>,
        seconds: i64,
    ) -> StoreResult<i64> {
        let (usage_date, end_utc, credited, focus): (String, String, i64, Option<String>) =
            self.conn.query_row(
                "SELECT usage_date, end_utc, credited_seconds, focus_identity_key
                 FROM timeline_segments WHERE id = ?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )?;
        if seconds >= credited {
            self.conn.execute(
                "UPDATE timeline_segments SET is_active = 0 WHERE id = ?1",
                [id],
            )?;
            return Ok(id);
        }
        let cutoff = timeline_timestamp(cutoff);
        self.conn.execute(
            "UPDATE timeline_segments SET end_utc = ?2, credited_seconds = ?3 WHERE id = ?1",
            params![id, cutoff, credited - seconds],
        )?;
        self.conn.execute(
            "INSERT INTO timeline_segments
                 (usage_date, start_utc, end_utc, credited_seconds, focus_identity_key, is_active, start_reason)
             VALUES (?1, ?2, ?3, ?4, ?5, 0, 'activity_changed')",
            params![usage_date, cutoff, end_utc, seconds, focus],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Opens a window span for one software identity and returns its row id.
    pub fn insert_timeline_window_span(
        &self,
        usage_date: NaiveDate,
        identity_key: &str,
        start: DateTime<Utc>,
        end: DateTime<Utc>,
        credited_seconds: i64,
        start_reason: &str,
    ) -> StoreResult<i64> {
        self.conn.execute(
            "INSERT INTO timeline_window_spans
                 (usage_date, identity_key, start_utc, end_utc, credited_seconds, start_reason)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                usage_date.to_string(),
                identity_key,
                timeline_timestamp(start),
                timeline_timestamp(end),
                credited_seconds,
                start_reason
            ],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    /// Moves a window span's end to `end` and adds `seconds` to its credit.
    pub fn extend_timeline_window_span(
        &self,
        id: i64,
        end: DateTime<Utc>,
        seconds: i64,
    ) -> StoreResult<()> {
        let count = self.conn.execute(
            "UPDATE timeline_window_spans
             SET end_utc = ?2, credited_seconds = credited_seconds + ?3
             WHERE id = ?1",
            params![id, timeline_timestamp(end), seconds],
        )?;
        if count != 1 {
            return Err(StoreError::UnexpectedUpdateCount {
                operation: "extend_timeline_window_span",
                count,
            });
        }
        Ok(())
    }

    /// Adds one credited slice for a background process group. CPU is stored
    /// as core-seconds: one fully busy core for one second is 1.0.
    pub fn increment_daily_background_usage(
        &self,
        date: NaiveDate,
        group: &crate::background::BackgroundProcessGroup,
        seconds: i64,
        recorded_at: DateTime<Utc>,
    ) -> StoreResult<()> {
        let seconds = seconds.max(0);
        let cpu_core_seconds = f64::from(group.cpu_percent.max(0.0)) / 100.0 * seconds as f64;
        self.conn.execute(
            r#"
            INSERT INTO daily_background_usage (
                usage_date, family_key, display_name, process_name, executable_path,
                running_seconds, cpu_core_seconds, peak_memory_bytes, peak_process_count,
                last_seen_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT(usage_date, family_key) DO UPDATE SET
                display_name = excluded.display_name,
                process_name = excluded.process_name,
                executable_path = excluded.executable_path,
                running_seconds = running_seconds + excluded.running_seconds,
                cpu_core_seconds = cpu_core_seconds + excluded.cpu_core_seconds,
                peak_memory_bytes = MAX(peak_memory_bytes, excluded.peak_memory_bytes),
                peak_process_count = MAX(peak_process_count, excluded.peak_process_count),
                last_seen_at = excluded.last_seen_at
            "#,
            params![
                date.to_string(),
                group.family_key,
                group.display_name,
                group.process_name,
                group.executable_path,
                seconds,
                cpu_core_seconds,
                i64::try_from(group.memory_bytes).unwrap_or(i64::MAX),
                i64::from(group.process_count),
                recorded_at.to_rfc3339(),
            ],
        )?;
        Ok(())
    }

    pub fn background_usage_for_date(&self, date: NaiveDate) -> StoreResult<Vec<BackgroundUsage>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT family_key, display_name, process_name, executable_path,
                   running_seconds, cpu_core_seconds, peak_memory_bytes,
                   peak_process_count, last_seen_at
            FROM daily_background_usage
            WHERE usage_date = ?1
            ORDER BY cpu_core_seconds DESC, running_seconds DESC, family_key
            "#,
        )?;
        let rows = stmt.query_map(params![date.to_string()], |row| {
            Ok(BackgroundUsage {
                family_key: row.get(0)?,
                display_name: row.get(1)?,
                process_name: row.get(2)?,
                executable_path: row.get(3)?,
                running_seconds: row.get(4)?,
                cpu_core_seconds: row.get(5)?,
                peak_memory_bytes: row.get(6)?,
                peak_process_count: row.get(7)?,
                last_seen_at: row.get(8)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    /// Refresh derived identity metadata at startup, outside summary read paths.
    /// With `merge_backup`, first decide which existing identities are one
    /// software in several folders (v0.5.2), so the refresh and the
    /// consolidation below already fold them.
    fn maintain_software_identities(
        &self,
        merge_backup: Option<MergeBackup<'_>>,
    ) -> StoreResult<()> {
        let transaction = self.savepoint()?;
        if let Some(backup) = merge_backup {
            self.decide_identity_aliases(backup)?;
        }
        let app_ids = {
            let mut stmt = self
                .conn
                .prepare("SELECT id FROM apps WHERE is_hidden = 0 ORDER BY id")?;
            let rows = stmt.query_map([], |row| row.get::<_, i64>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        for app_id in app_ids {
            let app = self
                .find_app_by_id(app_id)?
                .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
            if matches!(
                classify_process(&app.process_name, &app.executable_path),
                Classification::Tracked { .. }
            ) {
                self.upsert_software_identity_for_app(app_id)?;
            }
        }
        self.consolidate_software_identities()?;
        transaction.commit()
    }

    /// Folds identities whose grouping rule changed (for example per-version
    /// install paths) into the identity their member apps now resolve to,
    /// aliases of folded install folders (v0.5.2) included, so it never undoes
    /// a fold. Idempotent; runs inside the startup maintenance savepoint.
    fn consolidate_software_identities(&self) -> StoreResult<()> {
        let aliases = self.identity_aliases()?;
        let memberships = {
            let mut stmt = self.conn.prepare(
                "SELECT identity_key, app_id FROM software_identity_members ORDER BY identity_key, app_id",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let mut targets_by_key: HashMap<String, HashSet<Option<String>>> = HashMap::new();
        for (identity_key, app_id) in memberships {
            let expected = self.find_app_by_id(app_id)?.map(|app| {
                resolve_identity_alias(&aliases, software_identity_parts_for_app(&app).identity_key)
            });
            if expected.as_deref() == Some(identity_key.as_str()) {
                targets_by_key.entry(identity_key).or_default().insert(None);
                continue;
            }
            self.conn.execute(
                "DELETE FROM software_identity_members WHERE identity_key = ?1 AND app_id = ?2",
                params![identity_key, app_id],
            )?;
            targets_by_key
                .entry(identity_key)
                .or_default()
                .insert(expected);
        }

        for (old_key, targets) in targets_by_key {
            // Merge only when every member moved to the same, existing identity.
            let targets = targets.into_iter().collect::<Vec<_>>();
            let [Some(new_key)] = targets.as_slice() else {
                continue;
            };
            let Some(new_identity) = self.find_software_identity(new_key)? else {
                continue;
            };
            self.merge_software_identity(&old_key, &new_identity)?;
        }

        // An alias identity with no member left to move it (an app now
        // hidden, say) still folds into its canonical identity.
        let mut alias_keys = aliases.keys().collect::<Vec<_>>();
        alias_keys.sort();
        for alias_key in alias_keys {
            if self.find_software_identity(alias_key)?.is_none() {
                continue;
            }
            let Some(canonical) = self.find_software_identity(&aliases[alias_key])? else {
                continue;
            };
            self.merge_software_identity(alias_key, &canonical)?;
        }
        Ok(())
    }

    /// `alias_key -> canonical_key` of every folded install folder. A row
    /// pointing at itself only marks an identity kept apart by a company
    /// conflict and is no alias.
    fn identity_aliases(&self) -> StoreResult<HashMap<String, String>> {
        let mut stmt = match self.conn.prepare(
            "SELECT alias_key, canonical_key FROM software_identity_aliases
             WHERE alias_key <> canonical_key",
        ) {
            Ok(stmt) => stmt,
            Err(error) if is_missing_alias_table(&error) => return Ok(HashMap::new()),
            Err(error) => return Err(error.into()),
        };
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
        rows.collect::<Result<HashMap<_, _>, _>>()
            .map_err(StoreError::from)
    }

    /// `(alias_key, canonical_key)` of every folded install folder, by alias.
    pub fn software_identity_aliases(&self) -> StoreResult<Vec<(String, String)>> {
        let mut aliases = self.identity_aliases()?.into_iter().collect::<Vec<_>>();
        aliases.sort();
        Ok(aliases)
    }

    /// The identity an app's computed key stands for.
    fn resolved_identity_key(&self, computed: String) -> StoreResult<String> {
        let canonical = match self
            .conn
            .query_row(
                "SELECT canonical_key FROM software_identity_aliases WHERE alias_key = ?1",
                params![computed],
                |row| row.get::<_, String>(0),
            )
            .optional()
        {
            Ok(canonical) => canonical,
            Err(error) if is_missing_alias_table(&error) => None,
            Err(error) => return Err(error.into()),
        };
        Ok(canonical.unwrap_or(computed))
    }

    /// Startup half of v0.5.2's fold: groups the existing `app:` identities
    /// by the same-software rule and writes an alias for every identity but
    /// the oldest of each group. Aliases are never re-decided, and identities
    /// that are already aliases are not considered again. When an alias would
    /// move recorded history, `backup` runs first; if it fails, nothing is
    /// decided this time.
    fn decide_identity_aliases(&self, backup: MergeBackup<'_>) -> StoreResult<()> {
        let mut by_file_name: HashMap<String, Vec<FoldCandidate>> = HashMap::new();
        for candidate in self.fold_candidates()? {
            if let Some(file_name) = foldable_file_name(&candidate) {
                by_file_name.entry(file_name).or_default().push(candidate);
            }
        }
        let mut file_names = by_file_name.keys().cloned().collect::<Vec<_>>();
        file_names.sort();
        let mut decided = Vec::new();
        let mut kept_apart = Vec::new();
        for file_name in file_names {
            let bucket = by_file_name.remove(&file_name).unwrap_or_default();
            if bucket.len() < 2 {
                continue;
            }
            let bucket = self.current_identities(bucket)?;
            if bucket.len() < 2 {
                continue;
            }
            let decision = same_software_groups(bucket, &self.companies);
            kept_apart.extend(decision.kept_apart);
            for group in decision.groups {
                let canonical = &group[0].key;
                decided.extend(
                    group[1..]
                        .iter()
                        .map(|member| (member.key.clone(), canonical.clone())),
                );
            }
        }
        // Remembered whether or not the folds below happen this time.
        for key in kept_apart {
            self.mark_kept_apart(&key)?;
        }
        if decided.is_empty() {
            return Ok(());
        }
        let mut moves_history = false;
        for (alias_key, _) in &decided {
            if self.identity_has_history(alias_key)? {
                moves_history = true;
                break;
            }
        }
        if moves_history {
            match backup() {
                Ok(path) => eprintln!(
                    "folding {} install folders; copy kept at {}",
                    decided.len(),
                    path.display()
                ),
                Err(error) => {
                    eprintln!("install folders not folded, no copy could be made: {error}");
                    return Ok(());
                }
            }
        }
        for (alias_key, canonical_key) in decided {
            self.write_identity_alias(&alias_key, &canonical_key)?;
        }
        Ok(())
    }

    /// Tracking half of v0.5.2's fold: an `app:` identity about to be
    /// written for the first time joins an existing identity of the same
    /// software, so a new install folder never starts a row of its own.
    /// Returns the canonical key it joined.
    fn join_existing_install(&self, parts: &SoftwareIdentityParts) -> StoreResult<Option<String>> {
        let new = FoldCandidate {
            key: parts.identity_key.clone(),
            path: parts.representative_executable_path.clone(),
            created_at: None,
            kept_apart: false,
        };
        let Some(file_name) = foldable_file_name(&new) else {
            return Ok(None);
        };
        let bucket = self
            .fold_candidates()?
            .into_iter()
            .filter(|candidate| {
                foldable_file_name(candidate).as_deref() == Some(file_name.as_str())
            })
            .collect::<Vec<_>>();
        let mut bucket = self.current_identities(bucket)?;
        if bucket.is_empty() {
            return Ok(None);
        }
        bucket.push(new);
        let decision = same_software_groups(bucket, &self.companies);
        for key in &decision.kept_apart {
            self.mark_kept_apart(key)?;
        }
        let Some(group) = decision
            .groups
            .into_iter()
            .find(|group| group.iter().any(|member| member.created_at.is_none()))
        else {
            return Ok(None);
        };
        // The new identity sorts last, so the group's first member exists.
        let canonical = group[0].key.clone();
        self.write_identity_alias(&parts.identity_key, &canonical)?;
        Ok(Some(canonical))
    }

    /// Every `app:` identity that is not an alias, by key.
    fn fold_candidates(&self) -> StoreResult<Vec<FoldCandidate>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_key, representative_executable_path, created_at,
                    EXISTS (SELECT 1 FROM software_identity_aliases
                            WHERE alias_key = identity_key AND canonical_key = identity_key)
             FROM software_identities
             WHERE identity_key LIKE 'app:%'
               AND identity_key NOT IN (
                   SELECT alias_key FROM software_identity_aliases WHERE alias_key <> canonical_key
               )
             ORDER BY identity_key",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(FoldCandidate {
                key: row.get(0)?,
                path: row.get(1)?,
                created_at: Some(row.get(2)?),
                kept_apart: row.get(3)?,
            })
        })?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    /// Keeps the candidates some member app still resolves to. Identities
    /// left over from an older grouping rule (per-version paths) are folded
    /// by `consolidate_software_identities` instead and are no canonical.
    fn current_identities(
        &self,
        candidates: Vec<FoldCandidate>,
    ) -> StoreResult<Vec<FoldCandidate>> {
        let aliases = self.identity_aliases()?;
        let mut current = Vec::new();
        for candidate in candidates {
            for app_id in self.software_identity_member_ids(&candidate.key)? {
                let Some(app) = self.find_app_by_id(app_id)? else {
                    continue;
                };
                let key = resolve_identity_alias(
                    &aliases,
                    software_identity_parts_for_app(&app).identity_key,
                );
                if key == candidate.key {
                    current.push(candidate);
                    break;
                }
            }
        }
        Ok(current)
    }

    /// Points `alias_key` at `canonical_key`, and every alias that pointed at
    /// `alias_key` too, so no chain forms.
    /// A kept-apart mark of `alias_key` gives way to the alias.
    fn write_identity_alias(&self, alias_key: &str, canonical_key: &str) -> StoreResult<()> {
        self.conn.execute(
            "INSERT INTO software_identity_aliases (alias_key, canonical_key) VALUES (?1, ?2)
             ON CONFLICT(alias_key) DO UPDATE SET canonical_key = excluded.canonical_key",
            params![alias_key, canonical_key],
        )?;
        self.conn.execute(
            "UPDATE software_identity_aliases SET canonical_key = ?2 WHERE canonical_key = ?1",
            params![alias_key, canonical_key],
        )?;
        Ok(())
    }

    /// Remembers that `identity_key` was kept apart by a company conflict: a
    /// row pointing at itself, which resolution treats as no alias.
    fn mark_kept_apart(&self, identity_key: &str) -> StoreResult<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO software_identity_aliases (alias_key, canonical_key) VALUES (?1, ?1)",
            params![identity_key],
        )?;
        Ok(())
    }

    /// Whether another member app of `identity_key` carries a user rename.
    fn identity_has_other_renamed_member(
        &self,
        identity_key: &str,
        app_id: i64,
    ) -> StoreResult<bool> {
        self.conn
            .query_row(
                "SELECT EXISTS (
                     SELECT 1 FROM software_identity_members m JOIN apps a ON a.id = m.app_id
                     WHERE m.identity_key = ?1 AND m.app_id <> ?2 AND a.is_user_renamed = 1
                 )",
                params![identity_key, app_id],
                |row| row.get(0),
            )
            .map_err(StoreError::from)
    }

    /// Whether folding `identity_key` would move recorded rows.
    fn identity_has_history(&self, identity_key: &str) -> StoreResult<bool> {
        self.conn
            .query_row(
                "SELECT EXISTS (SELECT 1 FROM daily_software_runtime_usage WHERE identity_key = ?1)
                     OR EXISTS (SELECT 1 FROM daily_software_focus_usage WHERE identity_key = ?1)
                     OR EXISTS (SELECT 1 FROM timeline_segments WHERE focus_identity_key = ?1)
                     OR EXISTS (SELECT 1 FROM timeline_window_spans WHERE identity_key = ?1)
                     OR EXISTS (SELECT 1 FROM focused_software_identities WHERE identity_key = ?1)
                     OR EXISTS (SELECT 1 FROM hidden_software_identities WHERE identity_key = ?1)",
                params![identity_key],
                |row| row.get(0),
            )
            .map_err(StoreError::from)
    }

    fn merge_software_identity(
        &self,
        old_key: &str,
        new_identity: &SoftwareIdentity,
    ) -> StoreResult<()> {
        let new_key = &new_identity.identity_key;
        // The days whose figures the merge changes, worked out before re-keying.
        let touched_dates = {
            let mut stmt = self.conn.prepare(
                "SELECT usage_date FROM daily_software_runtime_usage WHERE identity_key = ?1
                 UNION
                 SELECT usage_date FROM timeline_window_spans WHERE identity_key = ?1
                 ORDER BY 1",
            )?;
            let rows = stmt.query_map(params![old_key], |row| row.get::<_, String>(0))?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        // Old per-version identities may overlap when two versions ran at once;
        // per-day totals are capped at one day so a merge never exceeds 24 hours.
        self.conn.execute(
            r#"
            INSERT INTO daily_software_runtime_usage (
                usage_date, identity_key, foreground_seconds, background_seconds, tray_seconds,
                first_recorded_at, last_recorded_at
            )
            SELECT usage_date, ?2, foreground_seconds, background_seconds, tray_seconds,
                   first_recorded_at, last_recorded_at
            FROM daily_software_runtime_usage
            WHERE identity_key = ?1
            ON CONFLICT(usage_date, identity_key) DO UPDATE SET
                foreground_seconds = MIN(86400, foreground_seconds + excluded.foreground_seconds),
                background_seconds = MIN(
                    MAX(0, 86400 - MIN(86400, foreground_seconds + excluded.foreground_seconds)),
                    background_seconds + excluded.background_seconds
                ),
                -- Tray time is part of background time, so it takes the same cap; unknown stays unknown.
                tray_seconds = CASE
                    WHEN tray_seconds IS NULL OR excluded.tray_seconds IS NULL THEN NULL
                    ELSE MIN(
                        MIN(
                            MAX(0, 86400 - MIN(86400, foreground_seconds + excluded.foreground_seconds)),
                            background_seconds + excluded.background_seconds
                        ),
                        tray_seconds + excluded.tray_seconds
                    )
                END,
                first_recorded_at = MIN(first_recorded_at, excluded.first_recorded_at),
                last_recorded_at = MAX(last_recorded_at, excluded.last_recorded_at)
            "#,
            params![old_key, new_key],
        )?;
        self.conn.execute(
            r#"
            INSERT INTO daily_software_focus_usage (usage_date, identity_key, focused_seconds)
            SELECT usage_date, ?2, focused_seconds
            FROM daily_software_focus_usage
            WHERE identity_key = ?1
            ON CONFLICT(usage_date, identity_key) DO UPDATE SET
                focused_seconds = MIN(86400, focused_seconds + excluded.focused_seconds)
            "#,
            params![old_key, new_key],
        )?;
        for table in ["focused_software_identities", "hidden_software_identities"] {
            self.conn.execute(
                &format!(
                    "INSERT OR IGNORE INTO {table} (identity_key, created_at)
                     SELECT ?2, created_at FROM {table} WHERE identity_key = ?1"
                ),
                params![old_key, new_key],
            )?;
        }
        // Hidden wins when merged versions carried conflicting marks.
        self.conn.execute(
            "DELETE FROM focused_software_identities
             WHERE identity_key = ?1
               AND EXISTS (SELECT 1 FROM hidden_software_identities WHERE identity_key = ?1)",
            params![new_key],
        )?;
        self.conn.execute(
            r#"
            UPDATE software_identities
            SET last_opened_at = (
                SELECT MAX(last_opened_at) FROM software_identities WHERE identity_key IN (?1, ?2)
            )
            WHERE identity_key = ?2
            "#,
            params![old_key, new_key],
        )?;
        // Re-key timeline rows before the old identity is deleted below, or
        // their foreign keys abort the merge. Focus segments never overlap (one
        // software has the focus at a time) and keep their own seconds.
        self.conn.execute(
            "UPDATE timeline_segments SET focus_identity_key = ?2 WHERE focus_identity_key = ?1",
            params![old_key, new_key],
        )?;
        self.conn.execute(
            "UPDATE timeline_window_spans SET identity_key = ?2 WHERE identity_key = ?1",
            params![old_key, new_key],
        )?;
        // Two versions or install folders with windows at the same time were
        // each credited 窗口: one software counts such a stretch once, and no
        // day holds more 窗口 or 后台 than the tracker recorded that day.
        for date in &touched_dates {
            let counted_twice = self.union_overlapping_window_spans(date, new_key)?;
            if counted_twice > 0 {
                self.conn.execute(
                    "UPDATE daily_software_runtime_usage
                     SET foreground_seconds = MAX(0, foreground_seconds - ?3)
                     WHERE usage_date = ?1 AND identity_key = ?2",
                    params![date, new_key, counted_twice],
                )?;
            }
            self.conn.execute(
                r#"
                UPDATE daily_software_runtime_usage AS r
                SET foreground_seconds = MIN(r.foreground_seconds, d.recorded_seconds),
                    background_seconds = MIN(
                        r.background_seconds,
                        MAX(0, d.recorded_seconds - MIN(r.foreground_seconds, d.recorded_seconds))
                    ),
                    tray_seconds = CASE
                        WHEN r.tray_seconds IS NULL THEN NULL
                        ELSE MIN(
                            r.tray_seconds,
                            r.background_seconds,
                            MAX(0, d.recorded_seconds - MIN(r.foreground_seconds, d.recorded_seconds))
                        )
                    END
                FROM daily_system_usage AS d
                WHERE d.usage_date = r.usage_date AND r.usage_date = ?1 AND r.identity_key = ?2
                "#,
                params![date, new_key],
            )?;
        }
        for table in [
            "daily_software_runtime_usage",
            "daily_software_focus_usage",
            "focused_software_identities",
            "hidden_software_identities",
            "software_identity_members",
            "software_identities",
        ] {
            self.conn.execute(
                &format!("DELETE FROM {table} WHERE identity_key = ?1"),
                params![old_key],
            )?;
        }
        Ok(())
    }

    /// Joins each run of overlapping window spans of one identity on one day
    /// into one row: earliest start and its reason, latest end, and credit no
    /// more than the run's wall-clock length in whole seconds. Returns the
    /// seconds the run had credited twice.
    fn union_overlapping_window_spans(&self, date: &str, identity_key: &str) -> StoreResult<i64> {
        let spans = {
            let mut stmt = self.conn.prepare(
                "SELECT id, start_utc, end_utc, credited_seconds FROM timeline_window_spans
                 WHERE usage_date = ?1 AND identity_key = ?2
                 ORDER BY start_utc, id",
            )?;
            let rows = stmt.query_map(params![date, identity_key], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                ))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };
        let mut counted_twice = 0;
        let mut first = 0;
        while first < spans.len() {
            // Fixed-width UTC timestamps: text order is time order.
            let mut end = spans[first].2.clone();
            let mut next = first + 1;
            while next < spans.len() && spans[next].1 < end {
                if spans[next].2 > end {
                    end = spans[next].2.clone();
                }
                next += 1;
            }
            if next - first > 1 {
                let run = &spans[first..next];
                let credited: i64 = run.iter().map(|span| span.3).sum();
                let wall = non_negative_seconds(parse_utc(&run[0].1)?, parse_utc(&end)?);
                let kept = credited.min(wall);
                counted_twice += credited - kept;
                self.conn.execute(
                    "UPDATE timeline_window_spans SET end_utc = ?2, credited_seconds = ?3 WHERE id = ?1",
                    params![run[0].0, end, kept],
                )?;
                for span in &run[1..] {
                    self.conn
                        .execute("DELETE FROM timeline_window_spans WHERE id = ?1", [span.0])?;
                }
            }
            first = next;
        }
        Ok(counted_twice)
    }

    fn ensure_daily_software_runtime_usage_columns(&self) -> StoreResult<()> {
        if !self
            .table_columns("daily_software_runtime_usage")?
            .contains(&"first_recorded_at".to_string())
        {
            self.conn.execute(
                "ALTER TABLE daily_software_runtime_usage ADD COLUMN first_recorded_at TEXT",
                [],
            )?;
            self.conn.execute(
                "UPDATE daily_software_runtime_usage SET first_recorded_at = usage_date || 'T23:59:59+00:00' WHERE first_recorded_at IS NULL",
                [],
            )?;
        }

        if !self
            .table_columns("daily_software_runtime_usage")?
            .contains(&"last_recorded_at".to_string())
        {
            self.conn.execute(
                "ALTER TABLE daily_software_runtime_usage ADD COLUMN last_recorded_at TEXT",
                [],
            )?;
            self.conn.execute(
                "UPDATE daily_software_runtime_usage SET last_recorded_at = first_recorded_at WHERE last_recorded_at IS NULL",
                [],
            )?;
        }

        // v0.4.9: the tray part of background_seconds. Rows from before stay NULL (not recorded apart).
        if !self
            .table_columns("daily_software_runtime_usage")?
            .contains(&"tray_seconds".to_string())
        {
            self.conn.execute(
                "ALTER TABLE daily_software_runtime_usage ADD COLUMN tray_seconds INTEGER",
                [],
            )?;
        }

        Ok(())
    }

    fn table_columns(&self, table_name: &str) -> StoreResult<Vec<String>> {
        let mut stmt = self
            .conn
            .prepare(&format!("PRAGMA table_info({table_name})"))?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;

        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn table_names(&self) -> StoreResult<Vec<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn journal_mode(&self) -> StoreResult<String> {
        self.conn
            .query_row("PRAGMA journal_mode", [], |row| row.get::<_, String>(0))
            .map(|mode| mode.to_lowercase())
            .map_err(StoreError::from)
    }

    pub fn foreign_keys_enabled(&self) -> StoreResult<bool> {
        self.conn
            .query_row("PRAGMA foreign_keys", [], |row| row.get::<_, i64>(0))
            .map(|enabled| enabled != 0)
            .map_err(StoreError::from)
    }

    pub fn upsert_app(
        &self,
        process_name: &str,
        executable_path: &str,
        display_name: &str,
    ) -> StoreResult<AppIdentity> {
        let transaction = self.savepoint()?;
        let normalized_key = normalize_identity_key(executable_path, process_name);
        let existing = self.find_app_by_key(&normalized_key)?;

        if existing.is_none() {
            self.conn.execute(
                "INSERT INTO apps (process_name, executable_path, display_name, normalized_key)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    process_name.to_lowercase(),
                    executable_path,
                    display_name,
                    normalized_key
                ],
            )?;
        }

        let app = self
            .find_app_by_key(&normalized_key)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
        if !app.is_hidden
            && matches!(
                classify_process(&app.process_name, &app.executable_path),
                Classification::Tracked { .. }
            )
        {
            self.upsert_software_identity_for_app(app.id)?;
        }
        transaction.commit()?;
        Ok(app)
    }

    pub fn find_app_by_key(&self, normalized_key: &str) -> StoreResult<Option<AppIdentity>> {
        self.conn
            .query_row(
                "SELECT id, process_name, executable_path, display_name, normalized_key, is_hidden, is_user_renamed
                 FROM apps WHERE normalized_key = ?1",
                params![normalized_key],
                |row| {
                    Ok(AppIdentity {
                        id: row.get(0)?,
                        process_name: row.get(1)?,
                        executable_path: row.get(2)?,
                        display_name: row.get(3)?,
                        normalized_key: row.get(4)?,
                        is_hidden: row.get::<_, i64>(5)? != 0,
                        is_user_renamed: row.get::<_, i64>(6)? != 0,
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
    }

    /// Every session, brought up to date (see `SessionCache`).
    fn cached_sessions(&self) -> StoreResult<Ref<'_, [CachedSession]>> {
        {
            let mut cache = self.sessions.borrow_mut();
            let mut result = self.refresh_sessions(&mut cache);
            if matches!(result, Ok(false)) {
                *cache = SessionCache::default();
                result = self.refresh_sessions(&mut cache);
            }
            if let Err(error) = result {
                *cache = SessionCache::default();
                return Err(error);
            }
        }
        Ok(Ref::map(self.sessions.borrow(), |cache| {
            cache.sessions.as_slice()
        }))
    }

    /// Reads the open and new rows into `cache`; `Ok(false)` when it no longer matches the table.
    fn refresh_sessions(&self, cache: &mut SessionCache) -> StoreResult<bool> {
        fn parse(value: &str) -> StoreResult<DateTime<Utc>> {
            Ok(DateTime::parse_from_rfc3339(value)?.with_timezone(&Utc))
        }

        if cache.loaded {
            let mut stmt = self.conn.prepare_cached(
                "SELECT ended_at, last_heartbeat_at FROM usage_sessions WHERE id = ?1",
            )?;
            for session in cache.sessions.iter_mut().filter(|s| s.ended_at.is_none()) {
                let Some((ended_at, last_heartbeat_at)) = stmt
                    .query_row([session.id], |row| {
                        Ok((row.get::<_, Option<String>>(0)?, row.get::<_, String>(1)?))
                    })
                    .optional()?
                else {
                    return Ok(false);
                };
                session.ended_at = ended_at.as_deref().map(parse).transpose()?;
                session.last_heartbeat_at = parse(&last_heartbeat_at)?;
            }
        }

        let mut stmt = self.conn.prepare_cached(
            "SELECT id, app_id, started_at, ended_at, last_heartbeat_at
             FROM usage_sessions WHERE id > ?1 ORDER BY id",
        )?;
        let mut rows = stmt.query([cache.newest_id])?;
        let read_before = cache.sessions.len();
        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            cache.sessions.push(CachedSession {
                id,
                app_id: row.get(1)?,
                started_at: parse(&row.get::<_, String>(2)?)?,
                ended_at: row
                    .get::<_, Option<String>>(3)?
                    .as_deref()
                    .map(parse)
                    .transpose()?,
                last_heartbeat_at: parse(&row.get::<_, String>(4)?)?,
            });
            cache.newest_id = cache.newest_id.max(id);
        }
        if cache.sessions.len() > read_before {
            cache
                .sessions
                .sort_by_key(|session| (session.app_id, session.id));
        }
        cache.loaded = true;

        let (count, newest_id): (i64, Option<i64>) =
            self.conn
                .query_row("SELECT COUNT(*), MAX(id) FROM usage_sessions", [], |row| {
                    Ok((row.get(0)?, row.get(1)?))
                })?;
        Ok(count == cache.sessions.len() as i64 && newest_id.unwrap_or(0) == cache.newest_id)
    }

    /// Every app row, keyed by id, in one query (the per-id lookup costs a
    /// statement per app, which the 5 s page polls cannot afford).
    fn app_identities_by_id(&self) -> StoreResult<HashMap<i64, AppIdentity>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, process_name, executable_path, display_name, normalized_key, is_hidden, is_user_renamed
             FROM apps",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(AppIdentity {
                id: row.get(0)?,
                process_name: row.get(1)?,
                executable_path: row.get(2)?,
                display_name: row.get(3)?,
                normalized_key: row.get(4)?,
                is_hidden: row.get::<_, i64>(5)? != 0,
                is_user_renamed: row.get::<_, i64>(6)? != 0,
            })
        })?;
        let mut apps = HashMap::new();
        for app in rows {
            let app = app?;
            apps.insert(app.id, app);
        }
        Ok(apps)
    }

    fn find_app_by_id(&self, app_id: i64) -> StoreResult<Option<AppIdentity>> {
        self.conn
            .query_row(
                "SELECT id, process_name, executable_path, display_name, normalized_key, is_hidden, is_user_renamed
                 FROM apps WHERE id = ?1",
                params![app_id],
                |row| {
                    Ok(AppIdentity {
                        id: row.get(0)?,
                        process_name: row.get(1)?,
                        executable_path: row.get(2)?,
                        display_name: row.get(3)?,
                        normalized_key: row.get(4)?,
                        is_hidden: row.get::<_, i64>(5)? != 0,
                        is_user_renamed: row.get::<_, i64>(6)? != 0,
                    })
                },
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn software_identity_key_for_app(&self, app_id: i64) -> StoreResult<Option<String>> {
        let Some(app) = self.find_app_by_id(app_id)? else {
            return Ok(None);
        };

        Ok(Some(self.resolved_identity_key(
            software_identity_parts_for_app(&app).identity_key,
        )?))
    }

    pub fn upsert_software_identity_for_app(&self, app_id: i64) -> StoreResult<SoftwareIdentity> {
        self.upsert_software_identity_for_app_with_started_at(app_id, None)
    }

    pub fn upsert_software_identity_for_app_started_at(
        &self,
        app_id: i64,
        started_at: DateTime<Utc>,
    ) -> StoreResult<SoftwareIdentity> {
        self.upsert_software_identity_for_app_with_started_at(app_id, Some(started_at))
    }

    fn upsert_software_identity_for_app_with_started_at(
        &self,
        app_id: i64,
        started_at: Option<DateTime<Utc>>,
    ) -> StoreResult<SoftwareIdentity> {
        let transaction = self.savepoint()?;
        let app = self
            .find_app_by_id(app_id)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
        let mut parts = software_identity_parts_for_app(&app);
        parts.identity_key = self.resolved_identity_key(parts.identity_key)?;

        let mut existing = self.find_software_identity(&parts.identity_key)?;
        if existing.is_none() && parts.identity_key.starts_with("app:") {
            if let Some(canonical) = self.join_existing_install(&parts)? {
                existing = self.find_software_identity(&canonical)?;
                parts.identity_key = canonical;
            }
        }
        if let Some(existing) = existing {
            let prefer_candidate = prefer_identity_member(&existing, &parts);
            // A user rename on any member gives the identity its name (v0.5.2
            // folds); the process and path still come from the preferred member.
            // Only a name that differs can be decided by a rename, so the
            // member lookup is skipped on the usual tick.
            let name_from_candidate = if parts.display_name == existing.display_name {
                true
            } else {
                let other_renamed =
                    self.identity_has_other_renamed_member(&parts.identity_key, app.id)?;
                match (app.is_user_renamed, other_renamed) {
                    (true, false) => true,
                    (false, true) => false,
                    _ => prefer_candidate,
                }
            };
            if !name_from_candidate {
                parts.display_name = existing.display_name;
            }
            if !prefer_candidate {
                parts.process_name = existing.process_name;
                parts.representative_executable_path = existing.representative_executable_path;
            }
        }

        let last_opened_at = started_at.map(|value| value.to_rfc3339());
        self.conn.execute(
            r#"
            INSERT INTO software_identities (
                identity_key,
                display_name,
                process_name,
                representative_executable_path,
                last_opened_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5)
            ON CONFLICT(identity_key) DO UPDATE SET
                display_name = excluded.display_name,
                process_name = excluded.process_name,
                representative_executable_path = excluded.representative_executable_path,
                last_opened_at = CASE
                    WHEN excluded.last_opened_at IS NULL THEN software_identities.last_opened_at
                    WHEN software_identities.last_opened_at IS NULL THEN excluded.last_opened_at
                    WHEN software_identities.last_opened_at < excluded.last_opened_at THEN excluded.last_opened_at
                    ELSE software_identities.last_opened_at
                END,
                last_seen_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
            "#,
            params![
                parts.identity_key,
                parts.display_name,
                parts.process_name,
                parts.representative_executable_path,
                last_opened_at
            ],
        )?;
        self.conn.execute(
            r#"
            INSERT INTO software_identity_members (identity_key, app_id, updated_at)
            VALUES (?1, ?2, CURRENT_TIMESTAMP)
            ON CONFLICT(identity_key, app_id) DO UPDATE SET
                updated_at = CURRENT_TIMESTAMP
            "#,
            params![parts.identity_key, app_id],
        )?;

        let identity = self
            .find_software_identity(&parts.identity_key)?
            .ok_or(rusqlite::Error::QueryReturnedNoRows)?;
        transaction.commit()?;
        Ok(identity)
    }

    fn find_software_identity(&self, identity_key: &str) -> StoreResult<Option<SoftwareIdentity>> {
        let row = self
            .conn
            .query_row(
                r#"
                SELECT identity_key,
                       display_name,
                       process_name,
                       representative_executable_path,
                       last_opened_at
                FROM software_identities
                WHERE identity_key = ?1
                "#,
                params![identity_key],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, String>(3)?,
                        row.get::<_, Option<String>>(4)?,
                    ))
                },
            )
            .optional()?;

        row.map(
            |(
                identity_key,
                display_name,
                process_name,
                representative_executable_path,
                last_opened_at,
            )| {
                Ok(SoftwareIdentity {
                    identity_key,
                    display_name,
                    process_name,
                    representative_executable_path,
                    last_opened_at: parse_optional_utc(last_opened_at)?,
                })
            },
        )
        .transpose()
    }

    pub fn software_identity_member_ids(&self, identity_key: &str) -> StoreResult<Vec<i64>> {
        let mut stmt = self.conn.prepare(
            "SELECT app_id FROM software_identity_members WHERE identity_key = ?1 ORDER BY app_id",
        )?;
        let rows = stmt.query_map(params![identity_key], |row| row.get::<_, i64>(0))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn focused_software_identity_keys(&self) -> StoreResult<Vec<String>> {
        self.software_identity_keys_from_list("focused_software_identities")
    }

    pub fn hidden_software_identity_keys(&self) -> StoreResult<Vec<String>> {
        self.software_identity_keys_from_list("hidden_software_identities")
    }

    fn software_identity_keys_from_list(
        &self,
        table_name: &'static str,
    ) -> StoreResult<Vec<String>> {
        let sql =
            format!("SELECT identity_key FROM {table_name} ORDER BY created_at DESC, rowid DESC");
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    pub fn software_identity_mark(&self, identity_key: &str) -> StoreResult<&'static str> {
        if self.identity_exists_in_list("hidden_software_identities", identity_key)? {
            return Ok("hidden");
        }
        if self.identity_exists_in_list("focused_software_identities", identity_key)? {
            return Ok("focused");
        }
        Ok("none")
    }

    pub fn add_focused_software_identities(&self, identity_keys: &[String]) -> StoreResult<()> {
        self.add_software_identities_to_list(
            identity_keys,
            "focused_software_identities",
            "hidden_software_identities",
            "hidden",
        )
    }

    pub fn remove_focused_software_identity(&self, identity_key: &str) -> StoreResult<()> {
        self.conn.execute(
            "DELETE FROM focused_software_identities WHERE identity_key = ?1",
            params![identity_key],
        )?;
        Ok(())
    }

    pub fn add_hidden_software_identities(&self, identity_keys: &[String]) -> StoreResult<()> {
        self.add_software_identities_to_list(
            identity_keys,
            "hidden_software_identities",
            "focused_software_identities",
            "focused",
        )
    }

    pub fn remove_hidden_software_identity(&self, identity_key: &str) -> StoreResult<()> {
        self.conn.execute(
            "DELETE FROM hidden_software_identities WHERE identity_key = ?1",
            params![identity_key],
        )?;
        Ok(())
    }

    fn add_software_identities_to_list(
        &self,
        identity_keys: &[String],
        target_table: &'static str,
        conflict_table: &'static str,
        conflicting_list: &'static str,
    ) -> StoreResult<()> {
        let transaction = self.savepoint()?;
        let result: StoreResult<_> = (|| {
            for identity_key in identity_keys {
                if self.identity_exists_in_list(conflict_table, identity_key)? {
                    return Err(StoreError::SoftwareIdentityListConflict {
                        identity_key: identity_key.clone(),
                        conflicting_list,
                    });
                }
            }

            let sql = format!("INSERT OR IGNORE INTO {target_table} (identity_key) VALUES (?1)");
            for identity_key in identity_keys {
                self.conn.execute(&sql, params![identity_key])?;
            }
            Ok(())
        })();

        result?;
        transaction.commit()?;
        Ok(())
    }

    fn identity_exists_in_list(
        &self,
        table_name: &'static str,
        identity_key: &str,
    ) -> StoreResult<bool> {
        let sql = format!("SELECT 1 FROM {table_name} WHERE identity_key = ?1 LIMIT 1");
        self.conn
            .query_row(&sql, params![identity_key], |_| Ok(()))
            .optional()
            .map(|row| row.is_some())
            .map_err(StoreError::from)
    }

    pub fn insert_run_event(
        &self,
        app_id: Option<i64>,
        event_kind: RunEventKind,
        payload_json: Option<&str>,
    ) -> StoreResult<()> {
        self.conn.execute(
            "INSERT INTO run_events (app_id, event_kind, payload_json) VALUES (?1, ?2, ?3)",
            params![app_id, event_kind.as_str(), payload_json],
        )?;
        Ok(())
    }

    pub fn start_session(&self, app_id: i64, now: DateTime<Utc>) -> StoreResult<i64> {
        let transaction = self.savepoint()?;
        let result: StoreResult<_> = (|| {
            let session_id = self.insert_session_row(app_id, now)?;
            self.upsert_software_identity_for_app_started_at(app_id, now)?;
            Ok(session_id)
        })();

        let value = result?;
        transaction.commit()?;
        Ok(value)
    }

    fn insert_session_row(&self, app_id: i64, now: DateTime<Utc>) -> StoreResult<i64> {
        self.conn.execute(
            "INSERT INTO usage_sessions (app_id, started_at, last_heartbeat_at)
             VALUES (?1, ?2, ?2)",
            params![app_id, now.to_rfc3339()],
        )?;
        Ok(self.conn.last_insert_rowid())
    }

    pub fn start_session_with_event(
        &self,
        app_id: i64,
        now: DateTime<Utc>,
        payload_json: Option<&str>,
    ) -> StoreResult<i64> {
        let transaction = self.savepoint()?;
        let result: StoreResult<_> = (|| {
            let session_id = self.insert_session_row(app_id, now)?;
            self.upsert_software_identity_for_app_started_at(app_id, now)?;
            self.insert_run_event(Some(app_id), RunEventKind::AppSeenStarted, payload_json)?;
            Ok(session_id)
        })();

        let value = result?;
        transaction.commit()?;
        Ok(value)
    }

    pub fn heartbeat_session(&self, session_id: i64, now: DateTime<Utc>) -> StoreResult<()> {
        let count = self.conn.execute(
            "UPDATE usage_sessions SET last_heartbeat_at = ?1 WHERE id = ?2 AND ended_at IS NULL",
            params![now.to_rfc3339(), session_id],
        )?;
        if count != 1 {
            return Err(StoreError::UnexpectedUpdateCount {
                operation: "heartbeat_session",
                count,
            });
        }
        Ok(())
    }

    pub fn close_session(
        &self,
        session_id: i64,
        ended_at: DateTime<Utc>,
        close_reason: &str,
        recovered: bool,
    ) -> StoreResult<()> {
        let started_at = self
            .conn
            .query_row(
                "SELECT started_at FROM usage_sessions WHERE id = ?1 AND ended_at IS NULL",
                params![session_id],
                |row| row.get::<_, String>(0),
            )
            .optional()?;
        let Some(started_at) = started_at else {
            return Err(StoreError::UnexpectedUpdateCount {
                operation: "close_session",
                count: 0,
            });
        };
        let started_at = DateTime::parse_from_rfc3339(&started_at)?.with_timezone(&Utc);
        let duration_seconds = non_negative_seconds(started_at, ended_at);

        let count = self.conn.execute(
            r#"
            UPDATE usage_sessions
            SET ended_at = ?1,
                duration_seconds = ?2,
                close_reason = ?3,
                recovered = ?4
            WHERE id = ?5 AND ended_at IS NULL
            "#,
            params![
                ended_at.to_rfc3339(),
                duration_seconds,
                close_reason,
                recovered as i64,
                session_id
            ],
        )?;
        if count != 1 {
            return Err(StoreError::UnexpectedUpdateCount {
                operation: "close_session",
                count,
            });
        }
        Ok(())
    }

    pub fn close_session_with_event(
        &self,
        session_id: i64,
        app_id: i64,
        ended_at: DateTime<Utc>,
        close_reason: &str,
        recovered: bool,
    ) -> StoreResult<()> {
        let transaction = self.savepoint()?;
        let result: StoreResult<_> = (|| {
            self.close_session(session_id, ended_at, close_reason, recovered)?;
            self.insert_run_event(Some(app_id), RunEventKind::AppSeenStopped, None)?;
            Ok(())
        })();

        result?;
        transaction.commit()?;
        Ok(())
    }

    pub fn all_sessions(&self) -> StoreResult<Vec<UsageSession>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, app_id, started_at, ended_at, last_heartbeat_at, duration_seconds, close_reason, recovered
             FROM usage_sessions ORDER BY id",
        )?;
        let mut rows = stmt.query([])?;
        let mut sessions = Vec::new();

        while let Some(row) = rows.next()? {
            let started_at: String = row.get(2)?;
            let ended_at: Option<String> = row.get(3)?;
            let last_heartbeat_at: String = row.get(4)?;

            sessions.push(UsageSession {
                id: row.get(0)?,
                app_id: row.get(1)?,
                started_at: DateTime::parse_from_rfc3339(&started_at)?.with_timezone(&Utc),
                ended_at: ended_at
                    .map(|value| {
                        DateTime::parse_from_rfc3339(&value).map(|dt| dt.with_timezone(&Utc))
                    })
                    .transpose()?,
                last_heartbeat_at: DateTime::parse_from_rfc3339(&last_heartbeat_at)?
                    .with_timezone(&Utc),
                duration_seconds: row.get(5)?,
                close_reason: row.get(6)?,
                recovered: row.get::<_, i64>(7)? != 0,
            });
        }

        Ok(sessions)
    }

    pub fn app_usage_summary(
        &self,
        day_start_utc: DateTime<Utc>,
        now_utc: DateTime<Utc>,
    ) -> StoreResult<Vec<AppUsageSummary>> {
        self.app_usage_summary_for_date(day_start_utc, now_utc, day_start_utc.date_naive())
    }

    pub fn app_usage_summary_for_date(
        &self,
        day_start_utc: DateTime<Utc>,
        now_utc: DateTime<Utc>,
        usage_date: NaiveDate,
    ) -> StoreResult<Vec<AppUsageSummary>> {
        self.app_usage_summary_until(day_start_utc, now_utc, usage_date, None)
    }

    /// A finished local day `day_start_utc..day_end_utc`: totals stop at the
    /// day's end, nothing counts as running, and only software that ran or
    /// was active that day is listed.
    pub fn app_usage_summary_for_past_day(
        &self,
        day_start_utc: DateTime<Utc>,
        day_end_utc: DateTime<Utc>,
        usage_date: NaiveDate,
    ) -> StoreResult<Vec<AppUsageSummary>> {
        let summaries = self.app_usage_summary_until(
            day_start_utc,
            day_end_utc,
            usage_date,
            Some(day_end_utc),
        )?;
        Ok(summaries
            .into_iter()
            .filter(|summary| summary.today_seconds > 0 || summary.active_today_seconds > 0)
            .map(|summary| AppUsageSummary {
                is_running: false,
                ..summary
            })
            .collect())
    }

    /// `totals_until` clips the all-time totals; `None` keeps every session whole.
    fn app_usage_summary_until(
        &self,
        day_start_utc: DateTime<Utc>,
        now_utc: DateTime<Utc>,
        usage_date: NaiveDate,
        totals_until: Option<DateTime<Utc>>,
    ) -> StoreResult<Vec<AppUsageSummary>> {
        #[derive(Debug)]
        struct AppTotals {
            app_id: i64,
            display_name: String,
            process_name: String,
            executable_path: String,
            total_intervals: Vec<(DateTime<Utc>, DateTime<Utc>)>,
            today_intervals: Vec<(DateTime<Utc>, DateTime<Utc>)>,
            active_today_seconds: i64,
            app_ids: HashSet<i64>,
            active_app_ids: HashSet<i64>,
            is_running: bool,
        }

        let active_seconds_by_app_id = self.daily_app_active_seconds(usage_date)?;
        let hidden_identity_keys = self
            .hidden_software_identity_keys()?
            .into_iter()
            .collect::<HashSet<_>>();
        let apps = self.app_identities_by_id()?;
        let aliases = self.identity_aliases()?;
        let sessions = self.cached_sessions()?;

        let mut totals: HashMap<String, AppTotals> = HashMap::new();
        // An app's name and identity depend only on its own row, so each is
        // worked out once per app, not once per session: `(summary key,
        // display name)`, or `None` for an app that is not listed.
        let mut names_by_app_id: HashMap<i64, Option<(String, String)>> = HashMap::new();

        for session in sessions.iter() {
            // A session whose app row is missing is left out, as the join on `apps` once did.
            let Some(app) = apps.get(&session.app_id) else {
                continue;
            };
            let names = names_by_app_id.entry(session.app_id).or_insert_with(|| {
                if app.is_hidden {
                    return None;
                }
                tracked_app_names(app, &aliases)
                    .filter(|(_, identity_key)| !hidden_identity_keys.contains(identity_key))
                    .map(|(display_name, _)| (display_name.to_lowercase(), display_name))
            });
            let Some((summary_key, display_name)) = names.as_ref() else {
                continue;
            };

            let started_at = session.started_at;
            let ended_at = session.ended_at;
            let display_end = ended_at.unwrap_or(session.last_heartbeat_at);

            let entry = totals.entry(summary_key.clone()).or_insert(AppTotals {
                app_id: session.app_id,
                display_name: display_name.clone(),
                process_name: app.process_name.clone(),
                executable_path: app.executable_path.clone(),
                total_intervals: Vec::new(),
                today_intervals: Vec::new(),
                active_today_seconds: 0,
                app_ids: HashSet::new(),
                active_app_ids: HashSet::new(),
                is_running: false,
            });
            let first_row_of_app = entry.app_ids.insert(session.app_id);
            if entry.active_app_ids.insert(session.app_id) {
                entry.active_today_seconds += active_seconds_by_app_id
                    .get(&session.app_id)
                    .copied()
                    .unwrap_or(0);
            }
            // The path choice depends only on the app, and scoring a path checks
            // the disk, so each app is weighed once rather than once per session.
            if first_row_of_app
                && should_prefer_executable_path(
                    &entry.executable_path,
                    &app.executable_path,
                    &entry.display_name,
                    &app.process_name,
                )
            {
                entry.app_id = session.app_id;
                entry.process_name = app.process_name.clone();
                entry.executable_path = app.executable_path.clone();
            }
            match totals_until {
                None => entry.total_intervals.push((started_at, display_end)),
                Some(until) if display_end.min(until) > started_at => {
                    entry
                        .total_intervals
                        .push((started_at, display_end.min(until)));
                }
                Some(_) => {}
            }
            let today_start = started_at.max(day_start_utc);
            let today_end = display_end.min(now_utc);
            if today_end > today_start {
                entry.today_intervals.push((today_start, today_end));
            }
            entry.is_running |= ended_at.is_none();
        }

        let mut summaries = totals
            .into_values()
            .map(|mut totals| {
                let total_seconds = merged_interval_seconds(&mut totals.total_intervals);
                let today_seconds = merged_interval_seconds(&mut totals.today_intervals);
                let mut app_ids = totals.app_ids.into_iter().collect::<Vec<_>>();
                app_ids.sort_unstable();
                let executable_path =
                    representative_executable_path(&totals.display_name, &totals.executable_path);

                AppUsageSummary {
                    app_id: totals.app_id,
                    app_ids,
                    display_name: totals.display_name,
                    process_name: totals.process_name,
                    executable_path,
                    total_seconds,
                    today_seconds,
                    active_today_seconds: totals.active_today_seconds,
                    is_running: totals.is_running,
                }
            })
            .collect::<Vec<_>>();

        summaries.sort_by(|left, right| {
            right
                .total_seconds
                .cmp(&left.total_seconds)
                .then_with(|| left.display_name.cmp(&right.display_name))
        });
        Ok(summaries)
    }

    pub fn software_page_rows(
        &self,
        day_start_utc: DateTime<Utc>,
        now_utc: DateTime<Utc>,
        usage_date: NaiveDate,
        _runtime_status_by_app_id: &HashMap<i64, AppRuntimeStatus>,
    ) -> StoreResult<SoftwarePageRows> {
        #[derive(Debug)]
        struct SoftwarePageTotals {
            identity_key: String,
            display_name: String,
            process_name: String,
            executable_path: String,
            app_ids: Vec<i64>,
            legacy_total_intervals: Vec<(DateTime<Utc>, DateTime<Utc>)>,
            legacy_today_intervals: Vec<(DateTime<Utc>, DateTime<Utc>)>,
            total_foreground_seconds: i64,
            today_foreground_seconds: i64,
            total_background_seconds: i64,
            today_background_seconds: i64,
            total_focused_seconds: i64,
            today_focused_seconds: i64,
            last_opened_at: Option<DateTime<Utc>>,
            mark: String,
        }

        let app_rows = {
            let mut stmt = self.conn.prepare(
                r#"
                SELECT id,
                       process_name,
                       executable_path,
                       display_name,
                       normalized_key,
                       is_hidden,
                       is_user_renamed
                FROM apps
                WHERE is_hidden = 0
                ORDER BY id
                "#,
            )?;
            let rows = stmt.query_map([], |row| {
                Ok(AppIdentity {
                    id: row.get(0)?,
                    process_name: row.get(1)?,
                    executable_path: row.get(2)?,
                    display_name: row.get(3)?,
                    normalized_key: row.get(4)?,
                    is_hidden: row.get::<_, i64>(5)? != 0,
                    is_user_renamed: row.get::<_, i64>(6)? != 0,
                })
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };

        let aliases = self.identity_aliases()?;
        let mut identity_key_by_app_id = HashMap::new();
        for app in app_rows {
            if matches!(
                classify_process(&app.process_name, &app.executable_path),
                Classification::Hidden
            ) {
                continue;
            }

            let identity_key = resolve_identity_alias(
                &aliases,
                software_identity_parts_for_app(&app).identity_key,
            );
            identity_key_by_app_id.insert(app.id, identity_key);
        }

        let mut app_ids_by_identity: HashMap<String, Vec<i64>> = HashMap::new();
        for (app_id, identity_key) in &identity_key_by_app_id {
            app_ids_by_identity
                .entry(identity_key.clone())
                .or_default()
                .push(*app_id);
        }
        for app_ids in app_ids_by_identity.values_mut() {
            app_ids.sort_unstable();
            app_ids.dedup();
        }

        let focused_orders = self.software_identity_list_orders("focused_software_identities")?;
        let hidden_orders = self.software_identity_list_orders("hidden_software_identities")?;
        let today_focus_by_identity = self.software_focus_seconds_for_date(usage_date)?;
        let total_focus_by_identity = self.total_software_focus_seconds_by_identity()?;
        let today_runtime_by_identity = self.software_runtime_seconds_for_date(usage_date)?;
        let total_runtime_by_identity = self.total_software_runtime_seconds_by_identity()?;
        let split_started_at_by_identity_date =
            self.software_runtime_first_recorded_at_by_identity_date()?;
        let identity_rows = {
            let mut stmt = self.conn.prepare(
                r#"
                SELECT identity_key,
                       display_name,
                       process_name,
                       representative_executable_path,
                       last_opened_at
                FROM software_identities
                ORDER BY identity_key
                "#,
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            })?;
            rows.collect::<Result<Vec<_>, _>>()?
        };

        let mut totals_by_identity = HashMap::new();
        for (
            identity_key,
            display_name,
            process_name,
            representative_executable_path,
            last_opened_at,
        ) in identity_rows
        {
            let Some(app_ids) = app_ids_by_identity.get(&identity_key) else {
                continue;
            };
            let mark = if hidden_orders.contains_key(&identity_key) {
                "hidden"
            } else if focused_orders.contains_key(&identity_key) {
                "focused"
            } else {
                "none"
            };
            let today_runtime = today_runtime_by_identity
                .get(&identity_key)
                .copied()
                .unwrap_or_default();
            let total_runtime = total_runtime_by_identity
                .get(&identity_key)
                .copied()
                .unwrap_or_default();

            totals_by_identity.insert(
                identity_key.clone(),
                SoftwarePageTotals {
                    identity_key: identity_key.clone(),
                    display_name,
                    process_name,
                    executable_path: representative_executable_path,
                    app_ids: app_ids.clone(),
                    legacy_total_intervals: Vec::new(),
                    legacy_today_intervals: Vec::new(),
                    total_foreground_seconds: total_runtime.foreground_seconds,
                    today_foreground_seconds: today_runtime.foreground_seconds,
                    total_background_seconds: total_runtime.background_seconds,
                    today_background_seconds: today_runtime.background_seconds,
                    total_focused_seconds: total_focus_by_identity
                        .get(&identity_key)
                        .copied()
                        .unwrap_or(0),
                    today_focused_seconds: today_focus_by_identity
                        .get(&identity_key)
                        .copied()
                        .unwrap_or(0),
                    last_opened_at: parse_optional_utc(last_opened_at)?,
                    mark: mark.to_string(),
                },
            );
        }

        let sessions = self.cached_sessions()?;
        for session in sessions.iter() {
            let Some(identity_key) = identity_key_by_app_id.get(&session.app_id) else {
                continue;
            };
            let Some(totals) = totals_by_identity.get_mut(identity_key) else {
                continue;
            };

            let started_at = session.started_at;
            let display_end = session.ended_at.unwrap_or(session.last_heartbeat_at);
            let session_date = started_at.with_timezone(&Local).date_naive();

            totals.last_opened_at = latest_optional_datetime(totals.last_opened_at, started_at);
            let split_started_at = split_started_at_by_identity_date
                .get(identity_key)
                .and_then(|dates| dates.get(&session_date));
            let is_split_runtime_session =
                split_started_at.is_some_and(|first_recorded_at| started_at >= *first_recorded_at);
            if !is_split_runtime_session {
                totals
                    .legacy_total_intervals
                    .push((started_at, display_end));
                let today_start = started_at.max(day_start_utc);
                let today_end = display_end.min(now_utc);
                if today_end > today_start {
                    totals.legacy_today_intervals.push((today_start, today_end));
                }
            }
        }

        let mut discovered = totals_by_identity
            .into_values()
            .map(|mut totals| {
                let legacy_runtime = SoftwareLegacyRuntimeSeconds {
                    total_seconds: merged_interval_seconds(&mut totals.legacy_total_intervals),
                    today_seconds: merged_interval_seconds(&mut totals.legacy_today_intervals),
                };
                let total_foreground_seconds =
                    totals.total_foreground_seconds + legacy_runtime.total_seconds;
                let today_foreground_seconds =
                    totals.today_foreground_seconds + legacy_runtime.today_seconds;
                let total_background_seconds = totals.total_background_seconds;
                let today_background_seconds = totals.today_background_seconds;

                SoftwarePageRow {
                    identity_key: totals.identity_key,
                    display_name: totals.display_name,
                    process_name: totals.process_name,
                    executable_path: totals.executable_path,
                    app_ids: totals.app_ids,
                    total_runtime_seconds: total_foreground_seconds + total_background_seconds,
                    today_runtime_seconds: today_foreground_seconds + today_background_seconds,
                    total_foreground_seconds,
                    today_foreground_seconds,
                    total_background_seconds,
                    today_background_seconds,
                    total_focused_seconds: totals.total_focused_seconds,
                    today_focused_seconds: totals.today_focused_seconds,
                    last_opened_at: totals.last_opened_at,
                    mark: totals.mark,
                }
            })
            .collect::<Vec<_>>();

        discovered.sort_by(compare_last_opened_desc);

        let mut focused = discovered
            .iter()
            .filter(|row| row.mark == "focused")
            .cloned()
            .collect::<Vec<_>>();
        focused.sort_by(|left, right| {
            compare_list_order_desc(&focused_orders, left, right)
                .then_with(|| compare_last_opened_desc(left, right))
        });

        let mut hidden = discovered
            .iter()
            .filter(|row| row.mark == "hidden")
            .cloned()
            .collect::<Vec<_>>();
        hidden.sort_by(|left, right| {
            compare_list_order_desc(&hidden_orders, left, right)
                .then_with(|| compare_last_opened_desc(left, right))
        });

        Ok(SoftwarePageRows {
            focused,
            hidden,
            discovered,
        })
    }

    fn daily_app_active_seconds(&self, date: NaiveDate) -> StoreResult<HashMap<i64, i64>> {
        let mut stmt = self
            .conn
            .prepare("SELECT app_id, active_seconds FROM daily_app_usage WHERE usage_date = ?1")?;
        let mut rows = stmt.query(params![date.to_string()])?;
        let mut active_seconds_by_app_id = HashMap::new();

        while let Some(row) = rows.next()? {
            active_seconds_by_app_id.insert(row.get::<_, i64>(0)?, row.get::<_, i64>(1)?);
        }

        Ok(active_seconds_by_app_id)
    }

    pub fn increment_daily_app_usage(
        &self,
        date: NaiveDate,
        app_id: i64,
        runtime_seconds: i64,
        active_seconds: i64,
    ) -> StoreResult<()> {
        self.conn.execute(
            r#"
            INSERT INTO daily_app_usage (
                usage_date,
                app_id,
                runtime_seconds,
                active_seconds
            )
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(usage_date, app_id) DO UPDATE SET
                runtime_seconds = runtime_seconds + excluded.runtime_seconds,
                active_seconds = active_seconds + excluded.active_seconds
            "#,
            params![
                date.to_string(),
                app_id,
                runtime_seconds.max(0),
                active_seconds.max(0)
            ],
        )?;
        Ok(())
    }

    pub fn increment_daily_software_focus_usage(
        &self,
        date: NaiveDate,
        identity_key: &str,
        focused_seconds: i64,
    ) -> StoreResult<()> {
        self.conn.execute(
            r#"
            INSERT INTO daily_software_focus_usage (
                usage_date,
                identity_key,
                focused_seconds
            )
            VALUES (?1, ?2, ?3)
            ON CONFLICT(usage_date, identity_key) DO UPDATE SET
                focused_seconds = focused_seconds + excluded.focused_seconds
            "#,
            params![date.to_string(), identity_key, focused_seconds.max(0)],
        )?;
        Ok(())
    }

    /// Adds window and background seconds, none of the background in the tray.
    pub fn increment_daily_software_runtime_usage(
        &self,
        date: NaiveDate,
        identity_key: &str,
        foreground_seconds: i64,
        background_seconds: i64,
        recorded_at: DateTime<Utc>,
    ) -> StoreResult<()> {
        self.increment_daily_software_runtime_split(
            date,
            identity_key,
            foreground_seconds,
            background_seconds,
            0,
            recorded_at,
        )
    }

    /// Adds window and background seconds, `tray_seconds` of the background with only a tray icon.
    /// A row from before tray time was kept apart keeps `tray_seconds` NULL.
    pub fn increment_daily_software_runtime_split(
        &self,
        date: NaiveDate,
        identity_key: &str,
        foreground_seconds: i64,
        background_seconds: i64,
        tray_seconds: i64,
        recorded_at: DateTime<Utc>,
    ) -> StoreResult<()> {
        let recorded_at = recorded_at.to_rfc3339();
        self.conn.execute(
            r#"
            INSERT INTO daily_software_runtime_usage (
                usage_date,
                identity_key,
                foreground_seconds,
                background_seconds,
                tray_seconds,
                first_recorded_at,
                last_recorded_at
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
            ON CONFLICT(usage_date, identity_key) DO UPDATE SET
                foreground_seconds = foreground_seconds + excluded.foreground_seconds,
                background_seconds = background_seconds + excluded.background_seconds,
                tray_seconds = tray_seconds + excluded.tray_seconds,
                first_recorded_at = CASE
                    WHEN daily_software_runtime_usage.first_recorded_at < excluded.first_recorded_at
                    THEN daily_software_runtime_usage.first_recorded_at
                    ELSE excluded.first_recorded_at
                END,
                last_recorded_at = CASE
                    WHEN daily_software_runtime_usage.last_recorded_at > excluded.last_recorded_at
                    THEN daily_software_runtime_usage.last_recorded_at
                    ELSE excluded.last_recorded_at
                END
            "#,
            params![
                date.to_string(),
                identity_key,
                foreground_seconds.max(0),
                background_seconds.max(0),
                tray_seconds.clamp(0, background_seconds.max(0)),
                recorded_at,
            ],
        )?;
        Ok(())
    }

    pub fn software_focus_seconds_for_date(
        &self,
        date: NaiveDate,
    ) -> StoreResult<HashMap<String, i64>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_key, focused_seconds FROM daily_software_focus_usage WHERE usage_date = ?1",
        )?;
        let mut rows = stmt.query(params![date.to_string()])?;
        let mut seconds = HashMap::new();

        while let Some(row) = rows.next()? {
            seconds.insert(row.get::<_, String>(0)?, row.get::<_, i64>(1)?);
        }

        Ok(seconds)
    }

    fn software_runtime_seconds_for_date(
        &self,
        date: NaiveDate,
    ) -> StoreResult<HashMap<String, SoftwareRuntimeSeconds>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT identity_key, foreground_seconds, background_seconds
            FROM daily_software_runtime_usage
            WHERE usage_date = ?1
            "#,
        )?;
        let mut rows = stmt.query(params![date.to_string()])?;
        let mut seconds = HashMap::new();

        while let Some(row) = rows.next()? {
            seconds.insert(
                row.get::<_, String>(0)?,
                SoftwareRuntimeSeconds {
                    foreground_seconds: row.get(1)?,
                    background_seconds: row.get(2)?,
                },
            );
        }

        Ok(seconds)
    }

    fn total_software_focus_seconds_by_identity(&self) -> StoreResult<HashMap<String, i64>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_key, SUM(focused_seconds) FROM daily_software_focus_usage GROUP BY identity_key",
        )?;
        let mut rows = stmt.query([])?;
        let mut seconds = HashMap::new();

        while let Some(row) = rows.next()? {
            seconds.insert(row.get::<_, String>(0)?, row.get::<_, i64>(1)?);
        }

        Ok(seconds)
    }

    fn total_software_runtime_seconds_by_identity(
        &self,
    ) -> StoreResult<HashMap<String, SoftwareRuntimeSeconds>> {
        let mut stmt = self.conn.prepare(
            r#"
            SELECT identity_key, SUM(foreground_seconds), SUM(background_seconds)
            FROM daily_software_runtime_usage
            GROUP BY identity_key
            "#,
        )?;
        let mut rows = stmt.query([])?;
        let mut seconds = HashMap::new();

        while let Some(row) = rows.next()? {
            seconds.insert(
                row.get::<_, String>(0)?,
                SoftwareRuntimeSeconds {
                    foreground_seconds: row.get(1)?,
                    background_seconds: row.get(2)?,
                },
            );
        }

        Ok(seconds)
    }

    fn software_runtime_first_recorded_at_by_identity_date(
        &self,
    ) -> StoreResult<HashMap<String, HashMap<NaiveDate, DateTime<Utc>>>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_key, usage_date, first_recorded_at FROM daily_software_runtime_usage",
        )?;
        let mut rows = stmt.query([])?;
        let mut first_recorded_at_by_identity_date = HashMap::new();

        while let Some(row) = rows.next()? {
            let identity_key = row.get::<_, String>(0)?;
            let usage_date = NaiveDate::parse_from_str(&row.get::<_, String>(1)?, "%Y-%m-%d")?;
            let first_recorded_at =
                DateTime::parse_from_rfc3339(&row.get::<_, String>(2)?)?.with_timezone(&Utc);
            first_recorded_at_by_identity_date
                .entry(identity_key)
                .or_insert_with(HashMap::new)
                .insert(usage_date, first_recorded_at);
        }

        Ok(first_recorded_at_by_identity_date)
    }

    fn software_identity_list_orders(
        &self,
        table_name: &'static str,
    ) -> StoreResult<HashMap<String, SoftwareIdentityListOrder>> {
        let sql = format!("SELECT identity_key, created_at, rowid FROM {table_name}");
        let mut stmt = self.conn.prepare(&sql)?;
        let mut rows = stmt.query([])?;
        let mut orders = HashMap::new();

        while let Some(row) = rows.next()? {
            orders.insert(
                row.get::<_, String>(0)?,
                SoftwareIdentityListOrder {
                    created_at: row.get(1)?,
                    rowid: row.get(2)?,
                },
            );
        }

        Ok(orders)
    }

    /// Takes `seconds` of 活跃 back from a day (v0.5.2, a departure), never below zero.
    pub fn take_back_daily_system_active(&self, date: NaiveDate, seconds: i64) -> StoreResult<()> {
        self.conn.execute(
            "UPDATE daily_system_usage SET active_seconds = MAX(active_seconds - ?2, 0)
             WHERE usage_date = ?1",
            params![date.to_string(), seconds.max(0)],
        )?;
        Ok(())
    }

    /// Takes `seconds` of 活跃 back from an app's day (v0.5.2, a departure), never below zero.
    pub fn take_back_daily_app_active(
        &self,
        date: NaiveDate,
        app_id: i64,
        seconds: i64,
    ) -> StoreResult<()> {
        self.conn.execute(
            "UPDATE daily_app_usage SET active_seconds = MAX(active_seconds - ?3, 0)
             WHERE usage_date = ?1 AND app_id = ?2",
            params![date.to_string(), app_id, seconds.max(0)],
        )?;
        Ok(())
    }

    pub fn increment_daily_system_usage(
        &self,
        date: NaiveDate,
        recorded_seconds: i64,
        active_seconds: i64,
        tracker_uptime_seconds: i64,
    ) -> StoreResult<()> {
        self.conn.execute(
            r#"
            INSERT INTO daily_system_usage (
                usage_date,
                recorded_seconds,
                active_seconds,
                tracker_uptime_seconds
            )
            VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(usage_date) DO UPDATE SET
                recorded_seconds = recorded_seconds + excluded.recorded_seconds,
                active_seconds = active_seconds + excluded.active_seconds,
                tracker_uptime_seconds = tracker_uptime_seconds + excluded.tracker_uptime_seconds
            "#,
            params![
                date.to_string(),
                recorded_seconds.max(0),
                active_seconds.max(0),
                tracker_uptime_seconds.max(0)
            ],
        )?;
        Ok(())
    }

    pub fn daily_system_usage(&self, date: NaiveDate) -> StoreResult<Option<DailySystemUsage>> {
        self.conn
            .query_row(
                "SELECT usage_date, recorded_seconds, active_seconds, tracker_uptime_seconds
                 FROM daily_system_usage WHERE usage_date = ?1",
                params![date.to_string()],
                daily_system_usage_from_row,
            )
            .optional()
            .map_err(StoreError::from)
    }

    /// Earliest day with machine-level totals; custom ranges cannot start before it.
    pub fn data_start_date(&self) -> StoreResult<Option<NaiveDate>> {
        self.min_usage_date("SELECT MIN(usage_date) FROM daily_system_usage")
    }

    /// Earliest day with per-software totals; earlier days have no software detail.
    pub fn software_detail_start_date(&self) -> StoreResult<Option<NaiveDate>> {
        self.min_usage_date("SELECT MIN(usage_date) FROM daily_software_runtime_usage")
    }

    /// The segments dated `date`, ordered by `start_utc, id`.
    pub fn timeline_segments_for_date(&self, date: NaiveDate) -> StoreResult<Vec<TimelineSegment>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, usage_date, start_utc, end_utc, credited_seconds, focus_identity_key,
                    is_active, start_reason
             FROM timeline_segments
             WHERE usage_date = ?1
             ORDER BY start_utc, id",
        )?;
        let rows = stmt.query_map(params![date.to_string()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, bool>(6)?,
                row.get::<_, String>(7)?,
            ))
        })?;
        rows.map(|row| {
            let (
                id,
                usage_date,
                start,
                end,
                credited_seconds,
                focus_identity_key,
                is_active,
                start_reason,
            ) = row?;
            Ok(TimelineSegment {
                id,
                usage_date: parse_usage_date(&usage_date)?,
                start: parse_utc(&start)?,
                end: parse_utc(&end)?,
                credited_seconds,
                focus_identity_key,
                is_active,
                start_reason,
            })
        })
        .collect()
    }

    /// The date and start of the first segment ever written, if any.
    pub fn first_timeline_segment(&self) -> StoreResult<Option<(NaiveDate, DateTime<Utc>)>> {
        let first = self
            .conn
            .query_row(
                "SELECT usage_date, start_utc FROM timeline_segments
                 ORDER BY usage_date, start_utc LIMIT 1",
                [],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()?;
        first
            .map(|(date, start)| Ok((parse_usage_date(&date)?, parse_utc(&start)?)))
            .transpose()
    }

    /// The window spans dated `date`, ordered by `start_utc, id`.
    pub fn timeline_window_spans_for_date(
        &self,
        date: NaiveDate,
    ) -> StoreResult<Vec<TimelineWindowSpan>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, identity_key, start_utc, end_utc, credited_seconds
             FROM timeline_window_spans
             WHERE usage_date = ?1
             ORDER BY start_utc, id",
        )?;
        let rows = stmt.query_map(params![date.to_string()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?;
        rows.map(|row| {
            let (id, identity_key, start, end, credited_seconds) = row?;
            Ok(TimelineWindowSpan {
                id,
                identity_key,
                start: parse_utc(&start)?,
                end: parse_utc(&end)?,
                credited_seconds,
            })
        })
        .collect()
    }

    /// Sessions overlapping `[start_utc, end_utc)`: started before `end_utc`
    /// and ended (or last seen, if open) at or after `start_utc`. Skips apps
    /// marked hidden and apps the current classifier does not track, like the
    /// overview's software list.
    pub fn session_intervals_overlapping(
        &self,
        start_utc: DateTime<Utc>,
        end_utc: DateTime<Utc>,
    ) -> StoreResult<Vec<SessionInterval>> {
        // Session timestamps have variable-length fractional seconds, so text
        // comparison is only a coarse filter widened by a day on each side; the
        // exact overlap is checked on parsed timestamps below. Tray apps keep one
        // session for days, so filtering on the start alone would miss them.
        let coarse_start = (start_utc.date_naive() - chrono::Duration::days(1)).to_string();
        let coarse_end = (end_utc.date_naive() + chrono::Duration::days(2)).to_string();
        let mut stmt = self.conn.prepare(
            "SELECT m.identity_key, a.process_name, a.executable_path,
                    s.started_at, s.ended_at, s.last_heartbeat_at
             FROM usage_sessions s
             JOIN apps a ON a.id = s.app_id
             JOIN software_identity_members m ON m.app_id = s.app_id
             WHERE a.is_hidden = 0
               AND s.started_at < ?2
               AND COALESCE(s.ended_at, s.last_heartbeat_at) >= ?1
             ORDER BY s.id",
        )?;
        let mut rows = stmt.query(params![coarse_start, coarse_end])?;
        let mut intervals = Vec::new();
        while let Some(row) = rows.next()? {
            let process_name: String = row.get(1)?;
            let executable_path: String = row.get(2)?;
            if !matches!(
                classify_process(&process_name, &executable_path),
                Classification::Tracked { .. }
            ) {
                continue;
            }
            let start = parse_utc(&row.get::<_, String>(3)?)?;
            let ended_at: Option<String> = row.get(4)?;
            let open = ended_at.is_none();
            let end = parse_utc(&ended_at.unwrap_or(row.get::<_, String>(5)?))?;
            if start < end_utc && end >= start_utc {
                intervals.push(SessionInterval {
                    identity_key: row.get(0)?,
                    start,
                    end,
                    open,
                });
            }
        }
        Ok(intervals)
    }

    /// Identities with at least one member app that is not marked hidden and
    /// that the current classifier tracks.
    pub fn identity_keys_with_tracked_member(&self) -> StoreResult<HashSet<String>> {
        let mut stmt = self.conn.prepare(
            "SELECT m.identity_key, a.process_name, a.executable_path
             FROM software_identity_members m
             JOIN apps a ON a.id = m.app_id
             WHERE a.is_hidden = 0",
        )?;
        let mut rows = stmt.query([])?;
        let mut keys = HashSet::new();
        while let Some(row) = rows.next()? {
            let process_name: String = row.get(1)?;
            let executable_path: String = row.get(2)?;
            if matches!(
                classify_process(&process_name, &executable_path),
                Classification::Tracked { .. }
            ) {
                keys.insert(row.get(0)?);
            }
        }
        Ok(keys)
    }

    fn min_usage_date(&self, sql: &str) -> StoreResult<Option<NaiveDate>> {
        let value = self
            .conn
            .query_row(sql, [], |row| row.get::<_, Option<String>>(0))?;
        Ok(value.map(|value| parse_usage_date(&value)).transpose()?)
    }

    /// Machine-level daily totals for `start..=end`, in date order. Days without rows are absent.
    pub fn daily_system_usage_range(
        &self,
        start: NaiveDate,
        end: NaiveDate,
    ) -> StoreResult<Vec<DailySystemUsage>> {
        let mut stmt = self.conn.prepare(
            "SELECT usage_date, recorded_seconds, active_seconds, tracker_uptime_seconds
             FROM daily_system_usage
             WHERE usage_date BETWEEN ?1 AND ?2
             ORDER BY usage_date",
        )?;
        let rows = stmt.query_map(
            params![start.to_string(), end.to_string()],
            daily_system_usage_from_row,
        )?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    /// Window (taskbar foreground) seconds per identity for `start..=end`.
    pub fn software_window_seconds_range(
        &self,
        start: NaiveDate,
        end: NaiveDate,
    ) -> StoreResult<HashMap<String, i64>> {
        self.seconds_by_identity_range(
            "SELECT identity_key, SUM(foreground_seconds)
             FROM daily_software_runtime_usage
             WHERE usage_date BETWEEN ?1 AND ?2
             GROUP BY identity_key",
            start,
            end,
        )
    }

    /// Focused seconds per identity for `start..=end`.
    pub fn software_focus_seconds_range(
        &self,
        start: NaiveDate,
        end: NaiveDate,
    ) -> StoreResult<HashMap<String, i64>> {
        self.seconds_by_identity_range(
            "SELECT identity_key, SUM(focused_seconds)
             FROM daily_software_focus_usage
             WHERE usage_date BETWEEN ?1 AND ?2
             GROUP BY identity_key",
            start,
            end,
        )
    }

    /// Focus, window (taskbar foreground) and background seconds per identity
    /// and day for `start..=end`, from the same daily tables as the range sums
    /// above. Identity-days with neither a focus nor a runtime row are absent;
    /// rows may be all zero. In date, then identity-key order.
    pub fn software_daily_usage_range(
        &self,
        start: NaiveDate,
        end: NaiveDate,
    ) -> StoreResult<Vec<SoftwareDayUsage>> {
        let mut stmt = self.conn.prepare(
            "SELECT usage_date, identity_key, SUM(focused), SUM(window), SUM(background)
             FROM (
                 SELECT usage_date, identity_key, focused_seconds AS focused,
                        0 AS window, 0 AS background
                 FROM daily_software_focus_usage
                 WHERE usage_date BETWEEN ?1 AND ?2
                 UNION ALL
                 SELECT usage_date, identity_key, 0, foreground_seconds, background_seconds
                 FROM daily_software_runtime_usage
                 WHERE usage_date BETWEEN ?1 AND ?2
             )
             GROUP BY usage_date, identity_key
             ORDER BY usage_date, identity_key",
        )?;
        let mut rows = stmt.query(params![start.to_string(), end.to_string()])?;
        let mut usage = Vec::new();

        while let Some(row) = rows.next()? {
            usage.push(SoftwareDayUsage {
                date: parse_usage_date(&row.get::<_, String>(0)?)?,
                identity_key: row.get(1)?,
                focused_seconds: row.get(2)?,
                window_seconds: row.get(3)?,
                background_seconds: row.get(4)?,
            });
        }

        Ok(usage)
    }

    fn seconds_by_identity_range(
        &self,
        sql: &str,
        start: NaiveDate,
        end: NaiveDate,
    ) -> StoreResult<HashMap<String, i64>> {
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt.query_map(params![start.to_string(), end.to_string()], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?;
        rows.collect::<Result<HashMap<_, _>, _>>()
            .map_err(StoreError::from)
    }

    /// Earliest and latest record time per day for `start..=end`, counting only
    /// identities that had window time that day, in date order.
    pub fn daily_recorded_bounds_range(
        &self,
        start: NaiveDate,
        end: NaiveDate,
    ) -> StoreResult<Vec<DayRecordedBounds>> {
        let mut stmt = self.conn.prepare(
            "SELECT usage_date, MIN(first_recorded_at), MAX(last_recorded_at)
             FROM daily_software_runtime_usage
             WHERE usage_date BETWEEN ?1 AND ?2 AND foreground_seconds > 0
             GROUP BY usage_date
             ORDER BY usage_date",
        )?;
        let mut rows = stmt.query(params![start.to_string(), end.to_string()])?;
        let mut bounds = Vec::new();

        while let Some(row) = rows.next()? {
            bounds.push((
                parse_usage_date(&row.get::<_, String>(0)?)?,
                parse_utc(&row.get::<_, String>(1)?)?,
                parse_utc(&row.get::<_, String>(2)?)?,
            ));
        }

        Ok(bounds)
    }

    /// `(identity_key, seconds)` for every session started in `[start_utc, end_utc)`.
    /// Closed sessions use their stored duration; open ones run to their last heartbeat.
    pub fn sessions_started_between(
        &self,
        start_utc: DateTime<Utc>,
        end_utc: DateTime<Utc>,
    ) -> StoreResult<Vec<(String, i64)>> {
        // `started_at` has variable-length fractional seconds, so text comparison is
        // only a coarse filter widened by a day on each side; the exact bounds are
        // checked on parsed timestamps below.
        let coarse_start = (start_utc.date_naive() - chrono::Duration::days(1)).to_string();
        let coarse_end = (end_utc.date_naive() + chrono::Duration::days(2)).to_string();
        let mut stmt = self.conn.prepare(
            "SELECT m.identity_key, s.started_at, s.ended_at, s.last_heartbeat_at, s.duration_seconds
             FROM usage_sessions s
             JOIN software_identity_members m USING (app_id)
             WHERE s.started_at >= ?1 AND s.started_at < ?2
             ORDER BY s.id",
        )?;
        let mut rows = stmt.query(params![coarse_start, coarse_end])?;
        let mut sessions = Vec::new();

        while let Some(row) = rows.next()? {
            let started_at = parse_utc(&row.get::<_, String>(1)?)?;
            if started_at < start_utc || started_at >= end_utc {
                continue;
            }
            let ended_at: Option<String> = row.get(2)?;
            let seconds = if ended_at.is_some() {
                row.get::<_, i64>(4)?
            } else {
                non_negative_seconds(started_at, parse_utc(&row.get::<_, String>(3)?)?)
            };
            sessions.push((row.get::<_, String>(0)?, seconds));
        }

        Ok(sessions)
    }

    /// All-time `(identity_key, date, focused_seconds)` with positive focus, in date order.
    pub fn software_focus_daily(&self) -> StoreResult<Vec<(String, NaiveDate, i64)>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_key, usage_date, focused_seconds
             FROM daily_software_focus_usage
             WHERE focused_seconds > 0
             ORDER BY usage_date, identity_key",
        )?;
        let mut rows = stmt.query([])?;
        let mut daily = Vec::new();

        while let Some(row) = rows.next()? {
            daily.push((
                row.get::<_, String>(0)?,
                parse_usage_date(&row.get::<_, String>(1)?)?,
                row.get::<_, i64>(2)?,
            ));
        }

        Ok(daily)
    }

    /// First and last day each identity had window time, and its all-time
    /// window seconds.
    pub fn software_window_date_bounds(
        &self,
    ) -> StoreResult<HashMap<String, (NaiveDate, NaiveDate, i64)>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_key, MIN(usage_date), MAX(usage_date), SUM(foreground_seconds)
             FROM daily_software_runtime_usage
             WHERE foreground_seconds > 0
             GROUP BY identity_key",
        )?;
        let mut rows = stmt.query([])?;
        let mut bounds = HashMap::new();

        while let Some(row) = rows.next()? {
            bounds.insert(
                row.get::<_, String>(0)?,
                (
                    parse_usage_date(&row.get::<_, String>(1)?)?,
                    parse_usage_date(&row.get::<_, String>(2)?)?,
                    row.get::<_, i64>(3)?,
                ),
            );
        }

        Ok(bounds)
    }

    /// `identity_key -> (display_name, representative_executable_path)`.
    pub fn software_identity_labels(&self) -> StoreResult<HashMap<String, (String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_key, display_name, representative_executable_path
             FROM software_identities",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, String>(1)?, row.get::<_, String>(2)?),
            ))
        })?;
        rows.collect::<Result<HashMap<_, _>, _>>()
            .map_err(StoreError::from)
    }

    pub fn recover_open_sessions(&self) -> StoreResult<usize> {
        let mut stmt = self.conn.prepare(
            "SELECT id, app_id, started_at, last_heartbeat_at
             FROM usage_sessions WHERE ended_at IS NULL ORDER BY id",
        )?;
        let mut rows = stmt.query([])?;
        let mut open_sessions = Vec::new();

        while let Some(row) = rows.next()? {
            let started_at: String = row.get(2)?;
            let last_heartbeat_at: String = row.get(3)?;
            open_sessions.push((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                DateTime::parse_from_rfc3339(&started_at)?.with_timezone(&Utc),
                DateTime::parse_from_rfc3339(&last_heartbeat_at)?.with_timezone(&Utc),
            ));
        }

        if open_sessions.is_empty() {
            return Ok(0);
        }

        let transaction = self.savepoint()?;
        let result: StoreResult<_> = (|| {
            for (session_id, app_id, started_at, last_heartbeat_at) in &open_sessions {
                self.conn.execute(
                    r#"
                    UPDATE usage_sessions
                    SET ended_at = ?1,
                        duration_seconds = ?2,
                        close_reason = 'tracker_restarted',
                        recovered = 1
                    WHERE id = ?3 AND ended_at IS NULL
                    "#,
                    params![
                        last_heartbeat_at.to_rfc3339(),
                        non_negative_seconds(*started_at, *last_heartbeat_at),
                        session_id
                    ],
                )?;
                self.insert_run_event(Some(*app_id), RunEventKind::SessionRecovered, None)?;
            }
            Ok(open_sessions.len())
        })();

        let value = result?;
        transaction.commit()?;
        Ok(value)
    }

    pub fn count_run_events(&self, event_kind: &str) -> StoreResult<i64> {
        self.conn
            .query_row(
                "SELECT COUNT(*) FROM run_events WHERE event_kind = ?1",
                params![event_kind],
                |row| row.get(0),
            )
            .map_err(StoreError::from)
    }

    pub fn setting_value(&self, key: &str) -> StoreResult<Option<String>> {
        self.conn
            .query_row(
                "SELECT setting_value FROM app_settings WHERE setting_key = ?1",
                params![key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(StoreError::from)
    }

    pub fn set_setting_value(&self, key: &str, value: &str) -> StoreResult<()> {
        self.conn.execute(
            r#"
            INSERT INTO app_settings (setting_key, setting_value, updated_at)
            VALUES (?1, ?2, CURRENT_TIMESTAMP)
            ON CONFLICT(setting_key) DO UPDATE SET
                setting_value = excluded.setting_value,
                updated_at = CURRENT_TIMESTAMP
            "#,
            params![key, value],
        )?;
        Ok(())
    }

    pub fn remove_setting(&self, key: &str) -> StoreResult<()> {
        self.conn.execute(
            "DELETE FROM app_settings WHERE setting_key = ?1",
            params![key],
        )?;
        Ok(())
    }

    /// `(identity_key, display_name, process_name)` of every known identity,
    /// most recently seen first. No executable paths.
    pub fn software_identity_names(&self) -> StoreResult<Vec<(String, String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT identity_key, display_name, process_name
             FROM software_identities
             ORDER BY last_seen_at DESC, identity_key",
        )?;
        let rows = stmt.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(StoreError::from)
    }

    /// Writes a consistent copy of the whole database to `target`, which must
    /// not exist yet. Works on a read-only connection and outside transactions.
    pub fn vacuum_into(&self, target: &Path) -> StoreResult<()> {
        let target = target
            .to_str()
            .ok_or(rusqlite::Error::InvalidPath(target.to_path_buf()))?;
        self.conn.execute("VACUUM INTO ?1", params![target])?;
        Ok(())
    }
}

/// One identity's software totals on one day.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoftwareDayUsage {
    pub date: NaiveDate,
    pub identity_key: String,
    pub focused_seconds: i64,
    pub window_seconds: i64,
    pub background_seconds: i64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct BackgroundUsage {
    pub family_key: String,
    pub display_name: String,
    pub process_name: String,
    pub executable_path: String,
    pub running_seconds: i64,
    pub cpu_core_seconds: f64,
    pub peak_memory_bytes: i64,
    pub peak_process_count: i64,
    pub last_seen_at: String,
}

/// One `timeline_segments` row.
#[derive(Debug, Clone, PartialEq)]
pub struct TimelineSegment {
    pub id: i64,
    pub usage_date: NaiveDate,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub credited_seconds: i64,
    pub focus_identity_key: Option<String>,
    pub is_active: bool,
    pub start_reason: String,
}

/// One `timeline_window_spans` row.
#[derive(Debug, Clone, PartialEq)]
pub struct TimelineWindowSpan {
    pub id: i64,
    pub identity_key: String,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub credited_seconds: i64,
}

/// A usage session as a time range of its software identity. An open session
/// ends at its last heartbeat.
#[derive(Debug, Clone, PartialEq)]
pub struct SessionInterval {
    pub identity_key: String,
    pub start: DateTime<Utc>,
    pub end: DateTime<Utc>,
    pub open: bool,
}

#[derive(Debug, Clone)]
struct SoftwareIdentityListOrder {
    created_at: String,
    rowid: i64,
}

struct SoftwareIdentityParts {
    identity_key: String,
    display_name: String,
    process_name: String,
    representative_executable_path: String,
}

fn compare_last_opened_desc(left: &SoftwarePageRow, right: &SoftwarePageRow) -> Ordering {
    let order = match (&left.last_opened_at, &right.last_opened_at) {
        (Some(left_opened_at), Some(right_opened_at)) => right_opened_at.cmp(left_opened_at),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    };

    order
        .then_with(|| left.display_name.cmp(&right.display_name))
        .then_with(|| left.identity_key.cmp(&right.identity_key))
}

fn compare_list_order_desc(
    orders: &HashMap<String, SoftwareIdentityListOrder>,
    left: &SoftwarePageRow,
    right: &SoftwarePageRow,
) -> Ordering {
    let order = match (
        orders.get(&left.identity_key),
        orders.get(&right.identity_key),
    ) {
        (Some(left_order), Some(right_order)) => right_order
            .created_at
            .cmp(&left_order.created_at)
            .then_with(|| right_order.rowid.cmp(&left_order.rowid)),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    };

    order
        .then_with(|| left.display_name.cmp(&right.display_name))
        .then_with(|| left.identity_key.cmp(&right.identity_key))
}

fn software_identity_parts_for_app(app: &AppIdentity) -> SoftwareIdentityParts {
    let display_name = display_name_for_app(app);
    let identity_key = if is_wps_suite_component(&app.process_name) {
        "known:wps-office".to_string()
    } else {
        format!("app:{}", software_family_key(&app.normalized_key))
    };
    let representative_executable_path =
        representative_executable_path(&display_name, &app.executable_path);

    SoftwareIdentityParts {
        identity_key,
        display_name,
        process_name: app.process_name.clone(),
        representative_executable_path,
    }
}

/// `apps.process_name` is stored lowercase, so names derived from it lose the
/// executable's casing (`chatgpt`); the stored first-seen name keeps it (`ChatGPT`).
fn keep_original_case(classified: String, stored: String) -> String {
    if classified != stored && classified.eq_ignore_ascii_case(&stored) {
        stored
    } else {
        classified
    }
}

/// The summary name and identity key of a tracked app, or `None` when the
/// classifier hides it.
fn tracked_app_names(
    app: &AppIdentity,
    aliases: &HashMap<String, String>,
) -> Option<(String, String)> {
    if matches!(
        classify_process(&app.process_name, &app.executable_path),
        Classification::Hidden
    ) {
        return None;
    }
    Some((
        display_name_for_app(app),
        resolve_identity_alias(aliases, software_identity_parts_for_app(app).identity_key),
    ))
}

/// A store opened read-only on a copy from before v0.5.2 has no alias table
/// (only `migrate` adds it); such a copy has no folds.
fn is_missing_alias_table(error: &rusqlite::Error) -> bool {
    matches!(
        error,
        rusqlite::Error::SqliteFailure(_, Some(message))
            if message.contains("no such table: software_identity_aliases")
    )
}

/// The identity a computed key stands for: its canonical key when another
/// install folder of the same software came first (v0.5.2), else itself.
fn resolve_identity_alias(aliases: &HashMap<String, String>, computed: String) -> String {
    match aliases.get(&computed) {
        Some(canonical) => canonical.clone(),
        None => computed,
    }
}

/// The lowercase executable file name an identity is folded by, or `None`
/// when the name is too generic to fold (`launcher.exe`). It is the last
/// segment of the identity key: the file name (never rewritten by
/// `software_family_key`), or for a packaged app its package family, which
/// carries the publisher, so two publishers' packages never fold.
fn foldable_file_name(candidate: &FoldCandidate) -> Option<String> {
    let key = candidate.key.strip_prefix("app:").unwrap_or(&candidate.key);
    let file_name = key.rsplit('\\').next().unwrap_or_default().to_lowercase();
    let stem = file_name.strip_suffix(".exe").unwrap_or(&file_name);
    if stem.is_empty() || GENERIC_EXECUTABLE_STEMS.contains(&stem) {
        return None;
    }
    Some(file_name)
}

/// Splits identities sharing one executable file name into groups of one
/// software, each ordered oldest first (`created_at`, then key; one not
/// written yet is newest). Two known companies that differ (trimmed,
/// ignoring case) keep identities apart; a missing file or empty company
/// conflicts with nothing. With two or more distinct known companies the
/// identities group by company, those of unknown company stay alone, and the
/// known ones are reported as kept apart. An identity kept apart before folds
/// only with identities of its own known company: alone when its company
/// cannot be read, and no identity of unknown company joins its group (those
/// may still form a group of their own). Groups of one are left out.
fn same_software_groups(
    candidates: Vec<FoldCandidate>,
    company_of: &CompanyReader,
) -> SoftwareGroups {
    let mut known: Vec<(String, Vec<FoldCandidate>)> = Vec::new();
    let mut unknown = Vec::new();
    for candidate in candidates {
        let company = company_of(&candidate.path)
            .map(|company| company.trim().to_lowercase())
            .filter(|company| !company.is_empty());
        match company {
            Some(company) => match known.iter_mut().find(|(name, _)| *name == company) {
                Some((_, members)) => members.push(candidate),
                None => known.push((company, vec![candidate])),
            },
            // A kept-apart identity whose company cannot be read stays alone.
            None if candidate.kept_apart => {}
            None => unknown.push(candidate),
        }
    }
    let mut kept_apart = Vec::new();
    let mut groups = if known.len() <= 1 {
        let group = known.pop().map(|(_, members)| members).unwrap_or_default();
        if group.iter().any(|member| member.kept_apart) {
            vec![group, unknown]
        } else {
            let mut group = group;
            group.extend(unknown);
            vec![group]
        }
    } else {
        let groups = known
            .into_iter()
            .map(|(_, members)| members)
            .collect::<Vec<_>>();
        kept_apart.extend(groups.iter().flatten().map(|member| member.key.clone()));
        groups
    };
    groups.retain(|group| group.len() >= 2);
    for group in &mut groups {
        group.sort_by(|left, right| {
            (left.created_at.is_none(), &left.created_at, &left.key).cmp(&(
                right.created_at.is_none(),
                &right.created_at,
                &right.key,
            ))
        });
    }
    SoftwareGroups { groups, kept_apart }
}

fn display_name_for_app(app: &AppIdentity) -> String {
    match classify_process(&app.process_name, &app.executable_path) {
        Classification::Hidden => app.display_name.clone(),
        Classification::Tracked { display_name: _ } if app.is_user_renamed => {
            app.display_name.clone()
        }
        Classification::Tracked { display_name } => {
            keep_original_case(display_name, app.display_name.clone())
        }
    }
}

fn is_wps_suite_component(process_name: &str) -> bool {
    matches!(
        process_name.trim().to_lowercase().as_str(),
        "wps.exe" | "et.exe" | "wpp.exe" | "wpspdf.exe"
    )
}

fn daily_system_usage_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DailySystemUsage> {
    let usage_date: String = row.get(0)?;
    Ok(DailySystemUsage {
        date: NaiveDate::parse_from_str(&usage_date, "%Y-%m-%d").map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                0,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })?,
        recorded_seconds: row.get(1)?,
        active_seconds: row.get(2)?,
        tracker_uptime_seconds: row.get(3)?,
    })
}

fn parse_usage_date(value: &str) -> Result<NaiveDate, chrono::ParseError> {
    NaiveDate::parse_from_str(value, "%Y-%m-%d")
}

fn parse_utc(value: &str) -> Result<DateTime<Utc>, chrono::ParseError> {
    DateTime::parse_from_rfc3339(value).map(|dt| dt.with_timezone(&Utc))
}

fn parse_optional_utc(value: Option<String>) -> Result<Option<DateTime<Utc>>, chrono::ParseError> {
    value
        .map(|value| DateTime::parse_from_rfc3339(&value).map(|dt| dt.with_timezone(&Utc)))
        .transpose()
}

fn latest_optional_datetime(
    current: Option<DateTime<Utc>>,
    candidate: DateTime<Utc>,
) -> Option<DateTime<Utc>> {
    Some(current.map_or(candidate, |value| value.max(candidate)))
}

pub fn normalize_identity_key(executable_path: &str, process_name: &str) -> String {
    let path = executable_path.trim().replace('/', "\\").to_lowercase();
    if path.is_empty() {
        process_name.trim().to_lowercase()
    } else {
        path
    }
}

/// Version-insensitive form of a normalized executable key, so one software
/// keeps one identity across updates.
///
/// - Packaged apps (`windowsapps\Name_1.2.3.0_x64__publisher\...`) collapse to
///   the package family: every executable in one package is one software.
/// - Directory segments that are versions (`12.1.0.26375`, `v1.0.0.23`,
///   `app-2.9.0`) or content hashes (`958d608b5e0546a5`) become `*`.
///
/// Unversioned keys are returned unchanged, so their identity keys stay stable.
pub fn software_family_key(normalized_key: &str) -> String {
    version_insensitive_key(normalized_key, true)
}

/// Like [`software_family_key`] but keeps the executable inside a package, so
/// `sample.exe` and a helper shipped in the same package stay distinct.
pub fn executable_version_key(normalized_key: &str) -> String {
    version_insensitive_key(normalized_key, false)
}

fn version_insensitive_key(normalized_key: &str, collapse_packages: bool) -> String {
    let mut segments = normalized_key
        .split('\\')
        .map(str::to_string)
        .collect::<Vec<_>>();
    if let Some(index) = segments.iter().position(|segment| segment == "windowsapps") {
        if let Some(family) = segments
            .get(index + 1)
            .and_then(|package| package_family_name(package))
        {
            if collapse_packages {
                return format!("{}\\{family}", segments[..=index].join("\\"));
            }
            segments[index + 1] = family;
        }
    }
    let segments = segments.iter().map(String::as_str).collect::<Vec<_>>();

    let last = segments.len().saturating_sub(1);
    segments
        .iter()
        .enumerate()
        .map(|(index, segment)| {
            if index < last && is_volatile_directory_segment(segment) {
                "*"
            } else {
                segment
            }
        })
        .collect::<Vec<_>>()
        .join("\\")
}

/// `Name_Version_Arch_ResourceId_PublisherId` -> `Name_PublisherId`.
fn package_family_name(package_full_name: &str) -> Option<String> {
    let parts = package_full_name.split('_').collect::<Vec<_>>();
    match parts.as_slice() {
        [name, version, _arch, _resource, publisher]
            if !name.is_empty() && !publisher.is_empty() && is_dotted_version(version) =>
        {
            Some(format!("{name}_{publisher}"))
        }
        _ => None,
    }
}

fn is_volatile_directory_segment(segment: &str) -> bool {
    let version = segment
        .strip_prefix("app-")
        .or_else(|| segment.strip_prefix('v'))
        .unwrap_or(segment);
    is_dotted_version(version)
        || (segment.len() >= 12
            && segment
                .chars()
                .all(|character| character.is_ascii_hexdigit()))
}

fn is_dotted_version(value: &str) -> bool {
    value.contains('.')
        && value.split('.').all(|part| {
            !part.is_empty() && part.chars().all(|character| character.is_ascii_digit())
        })
}

/// Select all presentation fields from the same member, independent of scan order.
fn prefer_identity_member(current: &SoftwareIdentity, candidate: &SoftwareIdentityParts) -> bool {
    let old = &current.representative_executable_path;
    let new = &candidate.representative_executable_path;
    if old == new && current.process_name == candidate.process_name {
        return true; // Refresh the representative's own name, including a user rename.
    }
    fn rank(path: &str, process: &str) -> (i32, std::cmp::Reverse<String>, Vec<u64>, String) {
        let normalized = normalize_identity_key(path, process);
        let version = normalized
            .split('\\')
            .find_map(|part| {
                let version = if package_family_name(part).is_some() {
                    part.split('_').nth(1)?
                } else {
                    part.strip_prefix("app-")
                        .or_else(|| part.strip_prefix('v'))
                        .unwrap_or(part)
                };
                is_dotted_version(version)
                    .then(|| version.split('.').filter_map(|n| n.parse().ok()).collect())
            })
            .unwrap_or_default();
        (
            executable_path_score(path, "", process),
            std::cmp::Reverse(process.to_lowercase()),
            version,
            normalized,
        )
    }
    rank(new, &candidate.process_name) > rank(old, &current.process_name)
}

fn should_prefer_executable_path(
    current_path: &str,
    candidate_path: &str,
    display_name: &str,
    process_name: &str,
) -> bool {
    if candidate_path.trim().is_empty() {
        return false;
    }
    if current_path.trim().is_empty() {
        return true;
    }
    // Summaries call this per session row; scoring touches the filesystem.
    if current_path == candidate_path {
        return false;
    }

    executable_path_score(candidate_path, display_name, process_name)
        > executable_path_score(current_path, display_name, process_name)
}

fn executable_path_score(path: &str, display_name: &str, process_name: &str) -> i32 {
    let normalized = path.trim().replace('/', "\\").to_lowercase();
    if normalized.is_empty() {
        return i32::MIN;
    }

    let file_name = normalized.rsplit('\\').next().unwrap_or_default();
    let file_stem = file_name.strip_suffix(".exe").unwrap_or(file_name);
    let process_name = process_name.trim().to_lowercase();
    let process_stem = process_name.strip_suffix(".exe").unwrap_or(&process_name);
    let display_stem = display_name
        .chars()
        .filter(|character| character.is_ascii_alphanumeric())
        .collect::<String>()
        .to_lowercase();

    let mut score = 0;
    if crate::local_path::is_local_drive_path(path) && Path::new(path.trim()).exists() {
        score += 500;
    }
    if normalized.contains("\\windowsapps\\")
        || normalized.contains("\\program files\\")
        || normalized.contains("\\program files (x86)\\")
    {
        score += 100;
    }
    if normalized.contains("\\appdata\\local\\programs\\") {
        score += 90;
    } else if normalized.contains("\\appdata\\local\\")
        || normalized.contains("\\appdata\\roaming\\")
    {
        score -= 20;
    }
    if normalized.contains("\\app\\") {
        score += 15;
    }
    if normalized.contains("\\bin\\") {
        score -= 40;
    }
    if normalized.contains("\\resources\\") {
        score -= 30;
    }
    if !display_stem.is_empty() && file_stem == display_stem {
        score += 25;
    }
    if !process_stem.is_empty() && file_stem == process_stem {
        score += 10;
    }

    score
}

fn representative_executable_path(display_name: &str, executable_path: &str) -> String {
    let path = executable_path.trim().replace('/', "\\");
    if !display_name.eq_ignore_ascii_case("WPS Office") {
        return path;
    }

    let lower_path = path.to_lowercase();
    for component in [r"\et.exe", r"\wpp.exe", r"\wpspdf.exe"] {
        if lower_path.ends_with(component) {
            let directory = &path[..path.len() - component.len()];
            return format!(r"{directory}\wps.exe");
        }
    }

    path
}

fn non_negative_seconds(start: DateTime<Utc>, end: DateTime<Utc>) -> i64 {
    end.signed_duration_since(start).num_seconds().max(0)
}

fn merged_interval_seconds(intervals: &mut [(DateTime<Utc>, DateTime<Utc>)]) -> i64 {
    if intervals.is_empty() {
        return 0;
    }

    intervals.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));
    let mut total = 0;
    let mut current_start = intervals[0].0;
    let mut current_end = intervals[0].1;

    for (start, end) in intervals.iter().skip(1).copied() {
        if end <= start {
            continue;
        }

        if start <= current_end {
            current_end = current_end.max(end);
        } else {
            total += non_negative_seconds(current_start, current_end);
            current_start = start;
            current_end = end;
        }
    }

    total + non_negative_seconds(current_start, current_end)
}

/// Millisecond RFC 3339 ending in `+00:00`: fixed width, so text order is time order.
fn timeline_timestamp(value: DateTime<Utc>) -> String {
    value.to_rfc3339_opts(SecondsFormat::Millis, false)
}
