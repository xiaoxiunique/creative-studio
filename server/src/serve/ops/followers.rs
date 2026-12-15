//! Account snapshots belong to the Mac app. Today's first check isn't history:
//! only seed earlier days, never overwrite the app's own measurements.
use chrono::NaiveDate;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use std::path::Path;

pub(super) fn load(id: &str) -> Option<(i64, Option<i64>)> {
    if cfg!(test) {
        return None; // HTTP tests must never access the user's account databases.
    }
    let support = dirs::home_dir()?.join("Library/Application Support");
    let path = support.join("shizhen-mac/shizhen.sqlite");
    let today = chrono::Local::now().date_naive();
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_URI,
    )
    .ok()?;
    db.busy_timeout(std::time::Duration::from_millis(500))
        .ok()?;
    let source = support.join("shushu-desktop/shushu.sqlite");
    // A missing/locked old database mustn't hide the current number.
    let _ = seed(&db, &source, id, today);
    counts(&db, id, today).ok().flatten()
}

fn seed(db: &Connection, source: &Path, id: &str, today: NaiveDate) -> rusqlite::Result<()> {
    let day = today.to_string();
    let needs_history: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM account WHERE id=?1)
         AND NOT EXISTS(SELECT 1 FROM account_metric WHERE accountId=?1 AND day<?2)",
        (id, &day),
        |r| r.get(0),
    )?;
    if !needs_history || !source.is_file() {
        return Ok(());
    }
    let mut uri = reqwest::Url::from_file_path(source).expect("absolute application support path");
    uri.set_query(Some("mode=ro"));
    db.execute("ATTACH DATABASE ? AS legacy", [uri.as_str()])?;
    db.execute(
        "INSERT OR IGNORE INTO main.account_metric(accountId,day,metric,value)
         SELECT accountId,day,metric,value FROM legacy.account_metric
         WHERE accountId=?1 AND day<?2
         AND NOT EXISTS(SELECT 1 FROM main.account_metric WHERE accountId=?1 AND day<?2)",
        (id, day),
    )?;
    Ok(())
}

fn counts(
    db: &Connection,
    id: &str,
    today: NaiveDate,
) -> rusqlite::Result<Option<(i64, Option<i64>)>> {
    let at = |day: NaiveDate, earliest: NaiveDate| {
        db.query_row(
            "SELECT CAST(value AS INTEGER) FROM account_metric
             WHERE accountId=? AND metric='followers' AND day BETWEEN ? AND ?
             ORDER BY day DESC LIMIT 1",
            (id, earliest.to_string(), day.to_string()),
            |r| r.get::<_, i64>(0),
        )
        .optional()
    };
    let Some(now) = at(today, today - chrono::Duration::days(1))? else {
        return Ok(None);
    };
    let baseline = today - chrono::Duration::days(30);
    Ok(Some((now, at(baseline, baseline)?.map(|old| now - old))))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_only_missing_history_and_keep_today_and_other_accounts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("old.sqlite");
        let schema = "CREATE TABLE account(id TEXT PRIMARY KEY);
            INSERT INTO account VALUES ('a'),('b');
            CREATE TABLE account_metric(accountId TEXT, day TEXT, metric TEXT, value REAL,
                PRIMARY KEY(accountId,day,metric));";
        let old = Connection::open(&path).unwrap();
        old.execute_batch(schema).unwrap();
        old.execute_batch(
            "INSERT INTO account_metric VALUES
            ('a','2026-11-15','followers',10), ('a','2026-12-15','followers',100),
            ('b','2026-11-15','followers',22)",
        )
        .unwrap();
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(schema).unwrap();
        db.execute_batch("INSERT INTO account_metric VALUES ('a','2026-12-15','followers',9)")
            .unwrap();
        let today = NaiveDate::from_ymd_opt(2026, 12, 15).unwrap();
        assert_eq!(counts(&db, "a", today).unwrap(), Some((9, None)));
        seed(&db, &path, "a", today).unwrap();
        assert_eq!(counts(&db, "a", today).unwrap(), Some((9, Some(-1))));
        assert!(db.execute("DELETE FROM legacy.account_metric", []).is_err());
        old.execute_batch("INSERT INTO account_metric VALUES ('a','2026-11-16','followers',12)")
            .unwrap();
        seed(&db, &path, "a", today).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM account_metric", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            2
        );
    }
}
