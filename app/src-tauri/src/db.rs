//! 스키마, 행 변환, 되돌리기 기록

use rusqlite::{named_params, params, Connection, OptionalExtension, Row};

use crate::{wall, Category, Error, Event, EventInput, Result, Task, Template};

/// 다른 프로그램의 SQLite 파일을 백업으로 잘못 복원하지 않도록 구별하는 값
pub const APP_ID: i32 = 0x5443_414c;

/// 버전 순서대로 실행한다. 이미 배포한 항목은 고치지 말고 뒤에 추가한다.
const MIGRATIONS: &[&str] = &["
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE categories(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL,
  visible INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL);
CREATE TABLE events(
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES categories(id),
  series_id TEXT REFERENCES events(id) ON DELETE SET NULL,
  original_date TEXT,
  title TEXT NOT NULL, location TEXT NOT NULL, body TEXT NOT NULL,
  all_day INTEGER NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, tzid TEXT NOT NULL,
  rrule TEXT, repeat_until TEXT);
CREATE INDEX events_start ON events(start);
CREATE INDEX events_series ON events(series_id);
CREATE TABLE exdates(
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  date TEXT NOT NULL, UNIQUE(event_id, date));
CREATE TABLE trash(
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, date TEXT NOT NULL,
  payload TEXT NOT NULL, deleted_at INTEGER NOT NULL);
INSERT INTO categories(id, name, color, sort) VALUES
  ('base', '기본', '#1f6fe0', 0), ('todo', '할 일', '#2a8040', 1),
  ('due', '마감', '#d92d20', 2), ('meet', '회의', '#7a4fd0', 3);
", r#"
CREATE TABLE templates(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, title TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES categories(id),
  minutes INTEGER NOT NULL, body TEXT NOT NULL, sort INTEGER NOT NULL);
INSERT INTO templates
SELECT 'minutes', '회의록', '회의 {날짜}', coalesce((SELECT id FROM categories WHERE id = 'meet'), 'base'), 60, '{"type":"doc","content":[{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"참석자"}]},{"type":"paragraph"},{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"안건"}]},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"안건을 적어 주세요"}]}]}]},{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"결정 사항"}]},{"type":"taskList","content":[{"type":"taskItem","attrs":{"checked":false},"content":[{"type":"paragraph","content":[{"type":"text","text":"담당자와 기한을 함께 적기"}]}]}]}]}', 0
UNION ALL SELECT 'weekly', '주간보고', '주간보고 {날짜}', coalesce((SELECT id FROM categories WHERE id = 'due'), 'base'), 30, '{"type":"doc","content":[{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"이번 주 한 일"}]},{"type":"bulletList","content":[{"type":"listItem","content":[{"type":"paragraph"}]}]},{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"다음 주 할 일"}]},{"type":"taskList","content":[{"type":"taskItem","attrs":{"checked":false},"content":[{"type":"paragraph"}]}]},{"type":"heading","attrs":{"level":2},"content":[{"type":"text","text":"공유할 이슈"}]},{"type":"paragraph","content":[{"type":"text","text":"없음"}]}]}', 1
UNION ALL SELECT 'request', '업무 요청', '', coalesce((SELECT id FROM categories WHERE id = 'todo'), 'base'), 30, '{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"요청자","marks":[{"type":"bold"}]}]},{"type":"paragraph","content":[{"type":"text","text":"요청 내용","marks":[{"type":"bold"}]}]},{"type":"paragraph","content":[{"type":"text","text":"완료 기준","marks":[{"type":"bold"}]}]}]}', 2;
"#, "
ALTER TABLE events ADD COLUMN remind INTEGER;
ALTER TABLE events ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
CREATE TABLE tasks(
  id TEXT PRIMARY KEY, category_id TEXT NOT NULL REFERENCES categories(id),
  title TEXT NOT NULL, body TEXT NOT NULL, due TEXT, start TEXT, minutes INTEGER NOT NULL,
  done_at TEXT, remind INTEGER, deleted_at INTEGER);
", "
CREATE TABLE holidays(day TEXT PRIMARY KEY, name TEXT NOT NULL);
"];

pub fn version(db: &Connection) -> Result<usize> {
    Ok(db.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))? as usize)
}

pub fn latest() -> usize {
    MIGRATIONS.len()
}

pub fn migrate(db: &mut Connection) -> Result<()> {
    let now = version(db)?;
    if now > latest() {
        return Err(Error::invalid(
            "더 새로운 버전의 앱에서 만든 데이터입니다. 앱을 업데이트하세요",
        ));
    }
    for (i, sql) in MIGRATIONS.iter().enumerate().skip(now) {
        let tx = db.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", i as u32 + 1)?;
        tx.pragma_update(None, "application_id", APP_ID)?;
        tx.commit()?;
    }
    Ok(())
}

// ---------- 되돌리기 ----------

const TRACKED: [&str; 7] = ["categories", "events", "exdates", "trash", "templates", "tasks", "holidays"];
const KEEP_STEPS: i64 = 50;

/// 변경을 되돌리는 SQL을 트리거가 임시 테이블에 적는다. 앱을 종료하면 사라진다.
/// 참고: https://www.sqlite.org/undoredo.html
pub fn track_undo(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TEMP TABLE IF NOT EXISTS undo_state(step INTEGER NOT NULL, active INTEGER NOT NULL);
         CREATE TEMP TABLE IF NOT EXISTS undo_log(seq INTEGER PRIMARY KEY, step INTEGER NOT NULL, sql TEXT NOT NULL);
         DELETE FROM undo_state; DELETE FROM undo_log; INSERT INTO undo_state VALUES (0, 0);",
    )?;
    drop_triggers(db)?;
    for table in TRACKED {
        let columns: Vec<String> = db
            .prepare(&format!("SELECT name FROM pragma_table_info('{table}')"))?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        let names = columns.join(",");
        let set: Vec<_> = columns.iter().map(|c| format!("{c}='||quote(old.{c})||'")).collect();
        let values: Vec<_> = columns.iter().map(|c| format!("'||quote(old.{c})||'")).collect();
        let log = |event: &str, name: &str, sql: String| {
            format!(
                "CREATE TEMP TRIGGER undo_{table}_{name} {event} ON main.{table}
                 WHEN (SELECT active FROM undo_state) BEGIN
                 INSERT INTO undo_log(step, sql) SELECT step, '{sql}' FROM undo_state; END;"
            )
        };
        db.execute_batch(&[
            log("AFTER INSERT", "i", format!("DELETE FROM {table} WHERE rowid='||new.rowid||'")),
            log("AFTER UPDATE", "u", format!("UPDATE {table} SET {} WHERE rowid='||old.rowid||'", set.join(","))),
            log("BEFORE DELETE", "d", format!("INSERT INTO {table}(rowid,{names}) VALUES('||old.rowid||',{})", values.join(","))),
        ].concat())?;
    }
    Ok(())
}

pub fn drop_triggers(db: &Connection) -> Result<()> {
    for table in TRACKED {
        for name in ["i", "u", "d"] {
            db.execute_batch(&format!("DROP TRIGGER IF EXISTS temp.undo_{table}_{name}"))?;
        }
    }
    Ok(())
}

pub fn begin_step(db: &Connection, same_as_last: bool) -> Result<()> {
    db.execute("UPDATE undo_state SET step = step + ?1, active = 1", [!same_as_last])?;
    db.execute(
        // 새로 바꾸면 되돌렸던 것은 다시 할 수 없다
        "DELETE FROM undo_log WHERE step < 0 OR step <= (SELECT step FROM undo_state) - ?1",
        [KEEP_STEPS],
    )?;
    Ok(())
}

pub fn end_step(db: &Connection) -> Result<()> {
    db.execute("UPDATE undo_state SET active = 0", [])?;
    Ok(())
}

pub fn forget_undo(db: &Connection) -> Result<()> {
    db.execute("DELETE FROM undo_log", [])?;
    Ok(())
}

/// 마지막 변경을 되돌리거나(`redo`면 되돌린 것을 다시 하고), 그것을 다시 뒤집을 SQL을 남긴다.
/// 되돌린 것은 음수 단계에 쌓는다. 가장 작은 번호가 가장 최근에 되돌린 것이다.
pub fn undo(db: &Connection, redo: bool) -> Result<bool> {
    let now: i64 = db.query_row("SELECT step FROM undo_state", [], |r| r.get(0))?;
    let least: i64 = db.query_row("SELECT min(0, coalesce(min(step), 0)) FROM undo_log", [], |r| r.get(0))?;
    let last: i64 = db.query_row("SELECT max(0, coalesce(max(step), 0)) FROM undo_log", [], |r| r.get(0))?;
    let (step, record) = if redo { (least, now + 1) } else { (last, least - 1) };
    if step == 0 {
        return Ok(false);
    }
    let sql: Vec<String> = db
        .prepare("SELECT sql FROM undo_log WHERE step = ?1 ORDER BY seq DESC")?
        .query_map([step], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    db.execute("UPDATE undo_state SET step = ?1, active = 1", [record])?;
    for s in sql {
        db.execute(&s, [])?;
    }
    db.execute("UPDATE undo_state SET step = ?1, active = 0", [if redo { record } else { now }])?;
    db.execute("DELETE FROM undo_log WHERE step = ?1", [step])?;
    Ok(true)
}

// ---------- 행 변환 ----------

fn text_error(i: usize, e: impl std::error::Error + Send + Sync + 'static) -> rusqlite::Error {
    rusqlite::Error::FromSqlConversionFailure(i, rusqlite::types::Type::Text, Box::new(e))
}

pub fn date(r: &Row, i: usize) -> rusqlite::Result<Option<chrono::NaiveDate>> {
    r.get::<_, Option<String>>(i)?
        .map(|s| s.parse().map_err(|e| text_error(i, e)))
        .transpose()
}

const COLUMNS: &str = "id, category_id, series_id, original_date, title, location, body, all_day, start, end, tzid, rrule, repeat_until, remind, private";

fn event(r: &Row) -> rusqlite::Result<Event> {
    let time = |i| wall::parse(&r.get::<_, String>(i)?).map_err(|e| text_error(i, e));
    Ok(Event {
        id: r.get(0)?,
        series_id: r.get(2)?,
        original_date: date(r, 3)?,
        tzid: r.get(10)?,
        input: EventInput {
            category_id: r.get(1)?,
            title: r.get(4)?,
            location: r.get(5)?,
            body: r.get(6)?,
            all_day: r.get(7)?,
            start: time(8)?,
            end: time(9)?,
            rrule: r.get(11)?,
            repeat_until: date(r, 12)?,
            remind: r.get(13)?,
            private: r.get(14)?,
        },
    })
}

pub fn events(db: &Connection, filter: &str, args: impl rusqlite::Params) -> Result<Vec<Event>> {
    let found = db
        .prepare_cached(&format!("SELECT {COLUMNS} FROM events WHERE {filter}"))?
        .query_map(args, event)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

pub fn find(db: &Connection, id: &str) -> Result<Option<Event>> {
    Ok(events(db, "id = ?1", [id])?.pop())
}

/// 새로 넣거나, 이미 있으면 내용을 바꾼다.
pub fn put(db: &Connection, e: &Event) -> Result<()> {
    let i = &e.input;
    db.prepare_cached(&format!(
        "INSERT INTO events({COLUMNS}) VALUES
           (:id, :cat, :series, :orig, :title, :loc, :body, :all_day, :start, :end, :tz, :rrule, :until, :remind, :private)
         ON CONFLICT(id) DO UPDATE SET category_id=:cat, series_id=:series, original_date=:orig,
           title=:title, location=:loc, body=:body, all_day=:all_day, start=:start, end=:end,
           tzid=:tz, rrule=:rrule, repeat_until=:until,
           remind=:remind, private=:private"
    ))?
    .execute(named_params! {
        ":id": e.id, ":cat": i.category_id, ":series": e.series_id,
        ":orig": e.original_date.map(|d| d.to_string()),
        ":title": i.title.trim(), ":loc": i.location.trim(), ":body": i.body, ":all_day": i.all_day,
        ":start": wall::text(&i.start), ":end": wall::text(&i.end), ":tz": e.tzid,
        ":rrule": i.rrule, ":until": i.repeat_until.map(|d| d.to_string()),
        ":remind": i.remind, ":private": i.private,
    })?;
    Ok(())
}

const TASK: &str = "id, category_id, title, body, due, start, minutes, done_at, remind";

pub fn tasks(db: &Connection, filter: &str, args: impl rusqlite::Params) -> Result<Vec<Task>> {
    let time = |r: &Row, i| -> rusqlite::Result<_> {
        r.get::<_, Option<String>>(i)?.map(|t| wall::parse(&t).map_err(|e| text_error(i, e))).transpose()
    };
    let found = db
        .prepare_cached(&format!("SELECT {TASK} FROM tasks WHERE {filter} ORDER BY coalesce(start, due, '9'), rowid"))?
        .query_map(args, |r| {
            Ok(Task {
                id: r.get(0)?,
                category_id: r.get(1)?,
                title: r.get(2)?,
                body: r.get(3)?,
                due: date(r, 4)?,
                start: time(r, 5)?,
                minutes: r.get(6)?,
                done_at: time(r, 7)?,
                remind: r.get(8)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

pub fn put_task(db: &Connection, t: &Task) -> Result<()> {
    db.execute(
        &format!(
            "INSERT INTO tasks({TASK}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET category_id=?2, title=?3, body=?4, due=?5, start=?6, minutes=?7, done_at=?8, remind=?9"
        ),
        params![
            t.id, t.category_id, t.title.trim(), t.body, t.due.map(|d| d.to_string()),
            t.start.as_ref().map(wall::text), t.minutes, t.done_at.as_ref().map(wall::text), t.remind
        ],
    )?;
    Ok(())
}

pub fn exdates(db: &Connection, id: &str) -> Result<Vec<chrono::NaiveDate>> {
    let found = db
        .prepare_cached("SELECT date FROM exdates WHERE event_id = ?1")?
        .query_map([id], |r| Ok(date(r, 0)?.expect("NOT NULL")))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

pub fn add_exdate(db: &Connection, id: &str, d: chrono::NaiveDate) -> Result<()> {
    db.execute("INSERT OR IGNORE INTO exdates VALUES (?1, ?2)", params![id, d.to_string()])?;
    Ok(())
}

pub fn categories(db: &Connection) -> Result<Vec<Category>> {
    let found = db
        .prepare_cached("SELECT id, name, color, visible FROM categories ORDER BY sort")?
        .query_map([], |r| {
            Ok(Category { id: r.get(0)?, name: r.get(1)?, color: r.get(2)?, visible: r.get(3)? })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

pub fn templates(db: &Connection) -> Result<Vec<Template>> {
    let found = db
        .prepare_cached("SELECT id, name, title, category_id, minutes, body FROM templates ORDER BY sort, rowid")?
        .query_map([], |r| {
            Ok(Template {
                id: r.get(0)?,
                name: r.get(1)?,
                title: r.get(2)?,
                category_id: r.get(3)?,
                minutes: r.get(4)?,
                body: r.get(5)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

/// 본문이 들어 있는 모든 글. 어떤 이미지를 쓰고 있는지 찾는 데 쓴다.
pub fn bodies(db: &Connection) -> Result<Vec<String>> {
    // 예전 버전의 백업에는 없는 표가 있다
    let version = version(db)?;
    let mut sql = String::from("SELECT body FROM events UNION ALL SELECT payload FROM trash");
    for (table, _) in [("templates", 2), ("tasks", 3)].iter().filter(|t| version >= t.1) {
        sql += &format!(" UNION ALL SELECT body FROM {table}");
    }
    let found = db
        .prepare(&sql)?
        .query_map([], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(found)
}

pub fn meta(db: &Connection, key: &str) -> Result<Option<String>> {
    Ok(db.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0)).optional()?)
}

pub fn set_meta(db: &Connection, key: &str, value: &str) -> Result<()> {
    db.execute("INSERT OR REPLACE INTO meta VALUES (?1, ?2)", [key, value])?;
    Ok(())
}

// ---------- 공휴일 ----------

pub fn holidays(db: &Connection) -> Result<crate::holidays::Days> {
    let mut q = db.prepare("SELECT day, name FROM holidays")?;
    let rows = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().filter_map(|(day, name)| Some((day.parse().ok()?, name))).collect())
}

pub fn set_holiday(db: &Connection, day: chrono::NaiveDate, name: Option<&str>) -> Result<()> {
    // REPLACE는 되돌리기 기록에 남지 않으므로 지우고 넣는다
    let day = day.to_string();
    db.execute("DELETE FROM holidays WHERE day = ?1", [&day])?;
    if let Some(name) = name {
        db.execute("INSERT INTO holidays VALUES (?1, ?2)", params![day, name])?;
    }
    Ok(())
}
