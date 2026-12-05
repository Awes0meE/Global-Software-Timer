//! v0.5.2: one software installed in several folders is one identity
//! (spec 2026-12-05 §C). Companies come from a fake reader: a path the reader
//! does not list is a missing file.

use chrono::{NaiveDate, NaiveDateTime, TimeZone, Utc};
use global_software_timer_lib::app_state::AppState;
use global_software_timer_lib::storage::{
    normalize_identity_key, software_family_key, CompanyReader, Store,
};
use rusqlite::{params, Connection};
use std::collections::HashMap;
use std::path::Path;
use tempfile::{NamedTempFile, TempDir};

const SW_E: &str = r"E:\software\SolidWorks\MAIN\SOLIDWORKS\SLDWORKS.exe";
const SW_D: &str = r"D:\Program Files\SOLIDWORKS Corp\SOLIDWORKS\SLDWORKS.exe";
const SW_COMPANY: &str = "Dassault Systemes SolidWorks Corp";
const WALLPAPER_ENGINE: &str = r"D:\Steam\steamapps\common\wallpaper_engine\launcher.exe";
const ROCKSTAR: &str = r"C:\Program Files\Rockstar Games\Launcher\Launcher.exe";
const TTB_A: &str = r"C:\Program Files\TranslucentTB\TranslucentTB.exe";
const TTB_B: &str = r"D:\Tools\TranslucentTB\TranslucentTB.exe";
const PCL: [&str; 3] = [
    r"D:\Games\Minecraft\Plain Craft Launcher 2.exe",
    r"E:\MC\PCL2\Plain Craft Launcher 2.exe",
    r"F:\Minecraft\Plain Craft Launcher 2.exe",
];
const DAY: &str = "2026-12-01";

fn companies(pairs: &[(&str, &str)]) -> CompanyReader {
    let map: HashMap<String, String> = pairs
        .iter()
        .map(|(path, company)| (path.to_lowercase(), company.to_string()))
        .collect();
    Box::new(move |path: &str| map.get(&path.to_lowercase()).cloned())
}

/// Every path a company of its own, so tracking keeps them apart as GST did
/// before v0.5.2.
fn all_apart(paths: &[&str]) -> CompanyReader {
    let pairs = paths
        .iter()
        .enumerate()
        .map(|(index, path)| (*path, format!("old vendor {index}")))
        .collect::<Vec<_>>();
    let pairs = pairs
        .iter()
        .map(|(path, company)| (*path, company.as_str()))
        .collect::<Vec<_>>();
    companies(&pairs)
}

fn process_name(path: &str) -> String {
    path.rsplit('\\').next().unwrap().to_string()
}

fn computed_key(path: &str) -> String {
    format!(
        "app:{}",
        software_family_key(&normalize_identity_key(path, &process_name(path)))
    )
}

fn now() -> NaiveDateTime {
    NaiveDate::from_ymd_opt(2026, 12, 5)
        .unwrap()
        .and_hms_opt(9, 30, 0)
        .unwrap()
}

struct Fixture {
    db: NamedTempFile,
    backups: TempDir,
    app_ids: Vec<i64>,
}

impl Fixture {
    /// One identity per path, each with history on `DAY`, created a day
    /// apart in path order (the first path is the oldest).
    fn installs(paths: &[&str]) -> Self {
        let db = NamedTempFile::new().expect("temp db");
        let mut store = Store::open(db.path()).expect("open");
        store.set_company_reader(all_apart(paths));
        store.migrate().expect("migrate");
        let date = NaiveDate::parse_from_str(DAY, "%Y-%m-%d").unwrap();
        let at = Utc.with_ymd_and_hms(2026, 12, 1, 9, 0, 0).unwrap();
        let mut app_ids = Vec::new();
        for (index, path) in paths.iter().enumerate() {
            let app = store
                .upsert_app(&process_name(path), path, &process_name(path))
                .expect("app");
            let key = store
                .software_identity_key_for_app(app.id)
                .unwrap()
                .unwrap();
            assert_eq!(key, computed_key(path), "{path} must start apart");
            store
                .increment_daily_software_runtime_split(date, &key, 600, 60, 0, at)
                .unwrap();
            store
                .increment_daily_software_focus_usage(date, &key, 300)
                .unwrap();
            Connection::open(db.path())
                .unwrap()
                .execute(
                    "UPDATE software_identities SET created_at = ?1 WHERE identity_key = ?2",
                    params![format!("2026-01-{:02} 08:00:00", index + 1), key],
                )
                .unwrap();
            app_ids.push(app.id);
        }
        let fixture = Self {
            db,
            backups: TempDir::new().expect("backups dir"),
            app_ids,
        };
        fixture.forget_kept_apart();
        fixture
    }

    /// Drops the kept-apart marks tracking wrote: GST before v0.5.2 had none.
    fn forget_kept_apart(&self) {
        self.conn()
            .execute(
                "DELETE FROM software_identity_aliases WHERE alias_key = canonical_key",
                [],
            )
            .unwrap();
    }

    /// Keys of the identities marked as kept apart by a company conflict.
    fn kept_apart(&self) -> Vec<String> {
        self.conn()
            .prepare(
                "SELECT alias_key FROM software_identity_aliases
                 WHERE alias_key = canonical_key ORDER BY alias_key",
            )
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    fn open(&self, reader: CompanyReader) -> Store {
        let mut store = Store::open(self.db.path()).expect("reopen");
        store.set_company_reader(reader);
        store
    }

    /// What the app does at startup, with `reader` for the companies.
    fn start(&self, reader: CompanyReader) -> Store {
        let store = self.open(reader);
        store
            .migrate_at_startup(self.backups.path(), now())
            .expect("startup");
        store
    }

    fn conn(&self) -> Connection {
        Connection::open(self.db.path()).expect("raw open")
    }

    fn identity_keys(&self) -> Vec<String> {
        self.conn()
            .prepare("SELECT identity_key FROM software_identities ORDER BY identity_key")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    }

    fn backups(&self) -> Vec<String> {
        backup_names(self.backups.path())
    }

    /// (foreground, background, focused) of `key` on `DAY`.
    fn totals(&self, key: &str) -> (i64, i64, i64) {
        let conn = self.conn();
        let (foreground, background) = conn
            .query_row(
                "SELECT foreground_seconds, background_seconds FROM daily_software_runtime_usage
                 WHERE usage_date = ?1 AND identity_key = ?2",
                params![DAY, key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        let focused = conn
            .query_row(
                "SELECT focused_seconds FROM daily_software_focus_usage
                 WHERE usage_date = ?1 AND identity_key = ?2",
                params![DAY, key],
                |r| r.get(0),
            )
            .unwrap();
        (foreground, background, focused)
    }

    /// Every row of the identity tables, for comparing two states.
    fn snapshot(&self) -> Vec<String> {
        let conn = self.conn();
        let mut rows = Vec::new();
        for sql in [
            "SELECT identity_key, display_name, created_at FROM software_identities ORDER BY 1",
            "SELECT identity_key, app_id, '' FROM software_identity_members ORDER BY 1, 2",
            "SELECT alias_key, canonical_key, created_at FROM software_identity_aliases ORDER BY 1",
            "SELECT usage_date, identity_key, foreground_seconds FROM daily_software_runtime_usage ORDER BY 1, 2",
            "SELECT usage_date, identity_key, focused_seconds FROM daily_software_focus_usage ORDER BY 1, 2",
        ] {
            let mut stmt = conn.prepare(sql).unwrap();
            let table = stmt
                .query_map([], |r| {
                    Ok(format!(
                        "{:?}|{:?}|{:?}",
                        r.get::<_, rusqlite::types::Value>(0)?,
                        r.get::<_, rusqlite::types::Value>(1)?,
                        r.get::<_, rusqlite::types::Value>(2)?
                    ))
                })
                .unwrap()
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            rows.extend(table);
        }
        rows
    }
}

fn backup_names(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names = entries
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    names.sort();
    names
}

fn key_of(store: &Store, app_id: i64) -> String {
    store
        .software_identity_key_for_app(app_id)
        .expect("identity")
        .expect("key")
}

#[test]
fn solidworks_in_two_folders_folds_into_the_oldest_identity_at_startup() {
    // The E: install is the older identity although D: sorts first.
    let fixture = Fixture::installs(&[SW_E, SW_D]);
    let store = fixture.start(companies(&[
        (SW_E, SW_COMPANY),
        (SW_D, " dassault systemes solidworks corp "),
    ]));

    let canonical = computed_key(SW_E);
    assert_eq!(fixture.identity_keys(), vec![canonical.clone()]);
    for app_id in &fixture.app_ids {
        assert_eq!(key_of(&store, *app_id), canonical);
    }
    assert_eq!(
        store.software_identity_member_ids(&canonical).unwrap(),
        fixture.app_ids
    );
    assert_eq!(fixture.totals(&canonical), (1_200, 120, 600));
    assert_eq!(
        store.software_identity_aliases().unwrap(),
        vec![(computed_key(SW_D), canonical.clone())]
    );
    let backups = fixture.backups();
    assert_eq!(backups.len(), 1, "{backups:?}");
    assert!(
        backups[0].starts_with("GST-合并前-2026-12-05-093000") && backups[0].ends_with(".db"),
        "{backups:?}"
    );
    // The copy holds the two identities as they were before the fold.
    let copy = Connection::open(fixture.backups.path().join(&backups[0])).unwrap();
    let before: i64 = copy
        .query_row("SELECT COUNT(*) FROM software_identities", [], |r| r.get(0))
        .unwrap();
    assert_eq!(before, 2);
}

#[test]
fn generic_launcher_names_stay_apart() {
    let fixture = Fixture::installs(&[WALLPAPER_ENGINE, ROCKSTAR]);
    // Both files missing: no company conflict, yet the name is generic.
    fixture.start(companies(&[]));
    assert_eq!(fixture.identity_keys().len(), 2);
    assert!(fixture.backups().is_empty());

    // Nor does a third launcher.exe join one of them while tracking.
    let store = fixture.open(companies(&[]));
    let third = store
        .upsert_app(
            "launcher.exe",
            r"E:\Games\Other\launcher.exe",
            "launcher.exe",
        )
        .unwrap();
    assert_eq!(
        key_of(&store, third.id),
        computed_key(r"E:\Games\Other\launcher.exe")
    );
    assert!(store.software_identity_aliases().unwrap().is_empty());
}

#[test]
fn translucenttb_from_two_publishers_stays_apart() {
    let fixture = Fixture::installs(&[TTB_A, TTB_B]);
    let reader = || {
        companies(&[
            (TTB_A, "TranslucentTB Open Source Developers"),
            (TTB_B, "tpxxn"),
        ])
    };
    fixture.start(reader());
    assert_eq!(fixture.identity_keys().len(), 2);
    assert!(fixture.backups().is_empty());

    // A new install folder with one of the two companies joins that one only.
    let store = fixture.open(companies(&[
        (TTB_A, "TranslucentTB Open Source Developers"),
        (TTB_B, "tpxxn"),
        (r"E:\Portable\TranslucentTB\TranslucentTB.exe", "TPXXN"),
    ]));
    let third = store
        .upsert_app(
            "TranslucentTB.exe",
            r"E:\Portable\TranslucentTB\TranslucentTB.exe",
            "TranslucentTB",
        )
        .unwrap();
    assert_eq!(key_of(&store, third.id), computed_key(TTB_B));
}

#[test]
fn plain_craft_launcher_with_two_missing_files_folds_all_three() {
    let fixture = Fixture::installs(&PCL);
    let store = fixture.start(companies(&[(PCL[1], "Plain Craft Studio")]));
    let canonical = computed_key(PCL[0]);
    assert_eq!(fixture.identity_keys(), vec![canonical.clone()]);
    assert_eq!(fixture.totals(&canonical), (1_800, 180, 900));
    for app_id in &fixture.app_ids {
        assert_eq!(key_of(&store, *app_id), canonical);
    }
}

#[test]
fn three_or_more_members_partition_by_company() {
    let paths = [
        r"C:\A1\tool.exe",
        r"C:\A2\tool.exe",
        r"C:\B\tool.exe",
        r"C:\Unknown\tool.exe",
    ];
    let fixture = Fixture::installs(&paths);
    // Two companies: A's installs fold, B stays, the unknown one stays apart.
    let store = fixture.start(companies(&[
        (paths[0], "Vendor A"),
        (paths[1], "vendor a"),
        (paths[2], "Vendor B"),
        (paths[3], "  "),
    ]));
    assert_eq!(
        fixture.identity_keys(),
        vec![
            computed_key(paths[0]),
            computed_key(paths[2]),
            computed_key(paths[3]),
        ]
    );
    assert_eq!(key_of(&store, fixture.app_ids[1]), computed_key(paths[0]));

    // One known company: the unknown members join it.
    let paths = [r"C:\One\kit.exe", r"C:\Two\kit.exe", r"C:\Three\kit.exe"];
    let fixture = Fixture::installs(&paths);
    fixture.start(companies(&[(paths[1], "Vendor K")]));
    assert_eq!(fixture.identity_keys(), vec![computed_key(paths[0])]);
}

#[test]
fn known_identities_never_fold() {
    let fixture = Fixture::installs(&[]);
    let store = fixture.open(companies(&[]));
    store.migrate().unwrap();
    let wps = store
        .upsert_app("wps.exe", r"C:\WPS Office\office6\wps.exe", "WPS")
        .unwrap();
    assert_eq!(key_of(&store, wps.id), "known:wps-office");
    // An app identity whose executable is also wps.exe (it runs under another
    // process name) joins nothing while tracking, nor at startup.
    let other = store
        .upsert_app("wpsportable.exe", r"D:\Portable\wps.exe", "wps")
        .unwrap();
    let other_key = format!(
        "app:{}",
        normalize_identity_key(r"D:\Portable\wps.exe", "wpsportable.exe")
    );
    assert_eq!(key_of(&store, other.id), other_key);
    drop(store);
    fixture.start(companies(&[]));
    assert_eq!(
        fixture.identity_keys(),
        vec![other_key, "known:wps-office".to_string()]
    );
    assert!(fixture
        .open(companies(&[]))
        .software_identity_aliases()
        .unwrap()
        .is_empty());
}

#[test]
fn folding_twice_changes_nothing_and_consolidation_keeps_the_alias() {
    let fixture = Fixture::installs(&[SW_E, SW_D]);
    let same = || companies(&[(SW_E, SW_COMPANY), (SW_D, SW_COMPANY)]);
    fixture.start(same());
    let after_first = fixture.snapshot();
    fixture.start(same());
    assert_eq!(fixture.snapshot(), after_first);
    assert_eq!(fixture.backups().len(), 1);

    // Decided once: a later conflicting read or a plain migrate never splits it.
    let store = fixture.start(companies(&[(SW_E, SW_COMPANY), (SW_D, "Someone Else")]));
    store.migrate().unwrap();
    assert_eq!(fixture.snapshot(), after_first);
    assert_eq!(key_of(&store, fixture.app_ids[1]), computed_key(SW_E));
    assert_eq!(
        store
            .software_identity_member_ids(&computed_key(SW_E))
            .unwrap(),
        fixture.app_ids
    );
}

#[test]
fn no_backup_when_nothing_with_history_folds() {
    // Nothing shares a file name.
    let fixture = Fixture::installs(&[SW_E, TTB_A]);
    fixture.start(companies(&[]));
    assert!(fixture.backups().is_empty());
    assert_eq!(fixture.identity_keys().len(), 2);

    // Two identities without any history fold without a copy.
    let fixture = Fixture::installs(&[]);
    let store = fixture.open(all_apart(&[SW_E, SW_D]));
    store.migrate().unwrap();
    for path in [SW_E, SW_D] {
        store
            .upsert_app("SLDWORKS.exe", path, "SolidWorks")
            .unwrap();
    }
    assert_eq!(fixture.identity_keys().len(), 2);
    drop(store);
    fixture.forget_kept_apart();
    fixture.start(companies(&[]));
    assert_eq!(fixture.identity_keys().len(), 1);
    assert!(fixture.backups().is_empty());
}

#[test]
fn a_new_install_folder_joins_the_existing_identity_before_its_first_credit() {
    let fixture = Fixture::installs(&[SW_E]);
    let store = fixture.open(companies(&[(SW_E, SW_COMPANY), (SW_D, SW_COMPANY)]));
    let app = store
        .upsert_app("SLDWORKS.exe", SW_D, "SolidWorks")
        .unwrap();
    assert_eq!(key_of(&store, app.id), computed_key(SW_E));
    assert_eq!(fixture.identity_keys(), vec![computed_key(SW_E)]);
    assert_eq!(
        store.software_identity_aliases().unwrap(),
        vec![(computed_key(SW_D), computed_key(SW_E))]
    );
    let identity = store.upsert_software_identity_for_app(app.id).unwrap();
    assert_eq!(identity.identity_key, computed_key(SW_E));
}

#[test]
fn aliases_never_chain() {
    // E: and D: were folded at a start; C: is older still and joins them later.
    let older = r"C:\SW\SLDWORKS.exe";
    let fixture = Fixture::installs(&[SW_E, SW_D]);
    fixture.start(companies(&[(SW_E, SW_COMPANY), (SW_D, SW_COMPANY)]));
    assert_eq!(fixture.identity_keys().len(), 1);
    // C: arrives as an identity of its own from before v0.5.2, the oldest one.
    let store = fixture.open(all_apart(&[older, SW_E, SW_D]));
    let app = store
        .upsert_app("SLDWORKS.exe", older, "SolidWorks")
        .unwrap();
    assert_eq!(key_of(&store, app.id), computed_key(older));
    drop(store);
    fixture.forget_kept_apart();
    fixture
        .conn()
        .execute(
            "UPDATE software_identities SET created_at = '2025-12-31 08:00:00' WHERE identity_key = ?1",
            [computed_key(older)],
        )
        .unwrap();
    assert_eq!(fixture.identity_keys().len(), 2);
    // C:'s file is missing, so nothing conflicts.
    fixture.start(companies(&[(SW_E, SW_COMPANY), (SW_D, SW_COMPANY)]));
    let store = fixture.open(companies(&[]));
    let canonical = computed_key(older);
    assert_eq!(fixture.identity_keys(), vec![canonical.clone()]);
    let mut aliases = store.software_identity_aliases().unwrap();
    aliases.sort();
    let mut expected = vec![
        (computed_key(SW_D), canonical.clone()),
        (computed_key(SW_E), canonical.clone()),
    ];
    expected.sort();
    assert_eq!(aliases, expected);
    assert_eq!(fixture.totals(&canonical), (1_200, 120, 600));
    // Both folds moved history; each copy before them is kept.
    let backups = fixture.backups();
    assert_eq!(backups.len(), 2, "{backups:?}");
    assert!(backups.iter().all(|name| name.starts_with("GST-合并前-")));
}

#[test]
fn a_user_rename_on_any_member_names_the_folded_identity() {
    let fixture = Fixture::installs(&[SW_E, SW_D]);
    // The renamed member is not the one the path ranking prefers (Program Files).
    fixture
        .conn()
        .execute(
            "UPDATE apps SET display_name = '我的 SW', is_user_renamed = 1 WHERE id = ?1",
            [fixture.app_ids[0]],
        )
        .unwrap();
    for _ in 0..2 {
        fixture.start(companies(&[]));
        let (name, path): (String, String) = fixture
            .conn()
            .query_row(
                "SELECT display_name, representative_executable_path FROM software_identities
                 WHERE identity_key = ?1",
                [computed_key(SW_E)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        // The rename gives the name only; the path still follows the ranking.
        assert_eq!(name, "我的 SW");
        assert_eq!(path, SW_D);
    }
}

#[test]
fn a_schema_3_database_without_the_alias_table_gets_it() {
    let fixture = Fixture::installs(&[SW_E]);
    fixture
        .conn()
        .execute_batch("DROP TABLE software_identity_aliases;")
        .unwrap();
    assert_eq!(
        fixture
            .conn()
            .query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        3
    );
    // What the app runs on every start.
    drop(AppState::new(fixture.db.path().to_path_buf()).expect("startup"));
    let has_table: bool = fixture
        .conn()
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'software_identity_aliases')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(has_table);
}

const TTB_COMPANY_A: &str = "TranslucentTB Open Source Developers";

#[test]
fn software_kept_apart_by_company_stays_apart_when_one_file_goes_missing() {
    let fixture = Fixture::installs(&[TTB_A, TTB_B]);
    fixture.start(companies(&[(TTB_A, TTB_COMPANY_A), (TTB_B, "tpxxn")]));
    assert_eq!(fixture.identity_keys().len(), 2);
    let mut both = vec![computed_key(TTB_A), computed_key(TTB_B)];
    both.sort();
    assert_eq!(fixture.kept_apart(), both);
    let marked = fixture.snapshot();

    // The second copy is uninstalled: its company can no longer be read.
    for _ in 0..2 {
        fixture.start(companies(&[(TTB_A, TTB_COMPANY_A)]));
        assert_eq!(fixture.snapshot(), marked);
    }
    fixture.start(companies(&[]));
    assert_eq!(fixture.snapshot(), marked);
    assert!(fixture.backups().is_empty());

    // The marks are no folds: each app keeps its own identity, nothing exports an alias.
    let store = fixture.open(companies(&[(TTB_A, TTB_COMPANY_A)]));
    assert_eq!(key_of(&store, fixture.app_ids[0]), computed_key(TTB_A));
    assert_eq!(key_of(&store, fixture.app_ids[1]), computed_key(TTB_B));
    assert!(store.software_identity_aliases().unwrap().is_empty());

    // A third folder whose company equals one side still joins that side.
    let third = r"E:\Portable\TranslucentTB\TranslucentTB.exe";
    let store = fixture.open(companies(&[
        (TTB_A, TTB_COMPANY_A),
        (third, " translucenttb open source developers"),
    ]));
    let app = store
        .upsert_app("TranslucentTB.exe", third, "TranslucentTB")
        .unwrap();
    assert_eq!(key_of(&store, app.id), computed_key(TTB_A));
    // One whose company cannot be read joins neither marked side.
    let fourth = r"F:\Other\TranslucentTB\TranslucentTB.exe";
    let app = store
        .upsert_app("TranslucentTB.exe", fourth, "TranslucentTB")
        .unwrap();
    assert_eq!(key_of(&store, app.id), computed_key(fourth));
}

#[test]
fn a_conflict_seen_while_tracking_is_remembered_too() {
    let fixture = Fixture::installs(&[]);
    let store = fixture.open(companies(&[(TTB_A, TTB_COMPANY_A), (TTB_B, "tpxxn")]));
    store.migrate().unwrap();
    for path in [TTB_A, TTB_B] {
        store
            .upsert_app("TranslucentTB.exe", path, "TranslucentTB")
            .unwrap();
    }
    drop(store);
    let mut both = vec![computed_key(TTB_A), computed_key(TTB_B)];
    both.sort();
    assert_eq!(fixture.kept_apart(), both);

    fixture.start(companies(&[(TTB_B, "tpxxn")]));
    assert_eq!(fixture.identity_keys(), both);

    // Both companies read and equal again: a marked identity may fold.
    fixture.start(companies(&[(TTB_A, "tpxxn"), (TTB_B, "TPXXN")]));
    assert_eq!(fixture.identity_keys().len(), 1);
}

#[test]
fn a_read_only_store_without_the_alias_table_reads_as_no_aliases() {
    let fixture = Fixture::installs(&[SW_E, SW_D]);
    fixture
        .conn()
        .execute_batch("DROP TABLE software_identity_aliases;")
        .unwrap();
    // A copy from before v0.5.2 opened only for reading: nothing migrates it.
    let store = Store::open_read_only(fixture.db.path()).expect("read-only");
    assert_eq!(key_of(&store, fixture.app_ids[1]), computed_key(SW_D));
    assert!(store.software_identity_aliases().unwrap().is_empty());
    let day = NaiveDate::parse_from_str(DAY, "%Y-%m-%d").unwrap();
    let start = Utc.with_ymd_and_hms(2026, 12, 1, 0, 0, 0).unwrap();
    let end = Utc.with_ymd_and_hms(2026, 12, 1, 12, 0, 0).unwrap();
    let rows = store
        .software_page_rows(start, end, day, &HashMap::new())
        .expect("software rows");
    assert_eq!(rows.discovered.len(), 2);
    store
        .app_usage_summary_for_date(start, end, day)
        .expect("overview");
}
