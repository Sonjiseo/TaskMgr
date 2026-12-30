//! 일정, 카테고리, 휴지통을 읽고 바꾼다.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
};

use chrono::{Local, NaiveDate};
use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};

use crate::{
    db, repeat, Category, Error, Event, EventInput, Occurrence, Result, Scope, Settings, Task, Template, TrashItem,
    BASE_CATEGORY,
};

const TRASH_DAYS: i64 = 7;
/// 화면에서 할 일을 일정과 같은 목록에 넣을 때 ID 앞에 붙인다
pub(crate) const TASK: &str = "task:";
const DAY: i64 = 24 * 60 * 60;

pub struct Store {
    pub(crate) db: Connection,
    pub(crate) dir: PathBuf,
    /// 이름을 고치는 동안처럼 이어지는 변경을 한 번에 되돌리기 위한 표시
    last_edit: Option<String>,
}

/// 휴지통에 넣은 내용
#[derive(Serialize, Deserialize)]
struct Payload {
    event: Event,
    exdates: Vec<NaiveDate>,
    /// 반복 일정에서 하나만 바꿔 떼어낸 일정들. 원래 일정과 함께 지우고 되살린다.
    detached: Vec<Event>,
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn missing() -> Error {
    Error::invalid("일정을 찾을 수 없습니다. 이미 바뀌었거나 삭제되었습니다")
}

impl Store {
    pub fn open(dir: &Path) -> Result<Self> {
        std::fs::create_dir_all(dir)?;
        let db = Connection::open(dir.join("calendar.db"))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        let mut store = Self { db, dir: dir.to_owned(), last_edit: None };
        store.prepare()?;
        Ok(store)
    }

    /// 파일을 열었거나 백업으로 바꾼 뒤에 필요한 준비
    pub(crate) fn prepare(&mut self) -> Result<()> {
        db::migrate(&mut self.db)?;
        self.db.pragma_update(None, "foreign_keys", true)?;
        self.last_edit = None;
        db::track_undo(&self.db)
    }

    /// 변경 하나를 실행한다. 실패하면 아무것도 바뀌지 않고, 성공하면 한 번에 되돌릴 수 있다.
    pub(crate) fn change<T>(&mut self, edit: Option<String>, f: impl FnOnce(&Transaction) -> Result<T>) -> Result<T> {
        let same = edit.is_some() && edit == self.last_edit;
        let tx = self.db.transaction()?;
        db::begin_step(&tx, same)?;
        let out = f(&tx)?;
        db::end_step(&tx)?;
        tx.commit()?;
        self.last_edit = edit;
        Ok(out)
    }

    pub fn undo(&mut self) -> Result<bool> {
        self.step(false)
    }
    /// 되돌린 것을 다시 한다
    pub fn redo(&mut self) -> Result<bool> {
        self.step(true)
    }
    fn step(&mut self, redo: bool) -> Result<bool> {
        self.last_edit = None;
        let tx = self.db.transaction()?;
        tx.pragma_update(None, "defer_foreign_keys", true)?;
        let done = db::undo(&tx, redo)?;
        tx.commit()?;
        Ok(done)
    }

    // ---------- 읽기 ----------

    /// `from`부터 `to` 전날까지 보이는 일정
    pub fn occurrences(&self, from: NaiveDate, to: NaiveDate) -> Result<Vec<Occurrence>> {
        let (from, to) = (from.and_time(Default::default()), to.and_time(Default::default()));
        let found = db::events(
            &self.db,
            "start < ?2 AND (rrule IS NOT NULL OR end > ?1)",
            [crate::wall::text(&from), crate::wall::text(&to)],
        )?;
        let mut out = Vec::new();
        for e in found {
            let skip = if e.input.rrule.is_some() { db::exdates(&self.db, &e.id)? } else { vec![] };
            for s in repeat::starts(&e, from, to)? {
                if !skip.contains(&s.date()) {
                    out.push(occurrence(&e, s.date()));
                }
            }
        }
        out.sort_by(|a, b| {
            (a.input.start, b.input.end, &a.id).cmp(&(b.input.start, a.input.end, &b.id))
        });
        Ok(out)
    }

    pub fn categories(&self) -> Result<Vec<Category>> {
        db::categories(&self.db)
    }

    /// 지금 있는 일정에 적힌 장소. 많이 쓴 것, 최근 것부터 보인다.
    pub fn places(&self) -> Result<Vec<String>> {
        let found = self
            .db
            .prepare("SELECT location FROM events WHERE location <> '' GROUP BY 1 ORDER BY count(*) DESC, max(start) DESC, 1 LIMIT 500")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(found)
    }

    /// 카테고리별 일정 수. 반복 일정은 하나로 센다.
    pub fn counts(&self) -> Result<HashMap<String, i64>> {
        let found = self
            .db
            .prepare("SELECT category_id, count(*) FROM events GROUP BY 1")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        Ok(found)
    }

    // ---------- 일정 ----------

    pub fn create_event(&mut self, mut input: EventInput) -> Result<String> {
        input.check()?;
        repeat::normalize(&mut input)?;
        let e = Event {
            id: new_id(),
            tzid: iana_time_zone::get_timezone().unwrap_or_else(|_| "Asia/Seoul".into()),
            series_id: None,
            original_date: None,
            input,
        };
        self.change(None, |tx| db::put(tx, &e))?;
        Ok(e.id)
    }

    /// `date`에 시작하는 회차를 `input`으로 바꾼다. 반복 일정이 아니면 범위는 상관없다.
    pub fn update_event(&mut self, id: &str, date: NaiveDate, scope: Scope, mut input: EventInput) -> Result<()> {
        self.change(None, |tx| {
            let old = db::find(tx, id)?.ok_or_else(missing)?;
            let scope = effective(&old, date, scope);
            if scope == Scope::One {
                input.rrule = None;
                input.repeat_until = None;
            }
            input.check()?;
            match scope {
                Scope::One => {
                    db::add_exdate(tx, id, date)?;
                    db::put(tx, &Event {
                        id: new_id(),
                        tzid: old.tzid.clone(),
                        series_id: Some(old.id.clone()),
                        original_date: Some(date),
                        input,
                    })
                }
                Scope::Next => {
                    let shift = repeat::days(input.start.date() - date);
                    repeat::normalize(&mut input)?;
                    let new = Event { id: new_id(), series_id: None, original_date: None, input, ..old.clone() };
                    db::put(tx, &new)?;
                    // 이후에 건너뛴 날짜와 따로 바꾼 일정은 새 일정이 이어받는다
                    tx.execute(
                        "UPDATE exdates SET event_id = ?1, date = date(date, ?4 || ' days') WHERE event_id = ?2 AND date >= ?3",
                        params![new.id, id, date.to_string(), shift],
                    )?;
                    tx.execute(
                        "UPDATE events SET series_id = ?1, original_date = date(original_date, ?4 || ' days') WHERE series_id = ?2 AND original_date >= ?3",
                        params![new.id, id, date.to_string(), shift],
                    )?;
                    end_before(tx, old, date)
                }
                Scope::All => {
                    // 화면에서 바꾼 것은 한 회차이므로, 옮긴 만큼 첫 회차를 옮긴다
                    let moved = input.start - repeat::at(&old, date).start;
                    let length = input.end - input.start;
                    // 반복을 없앨 때는 지금 보고 있는 회차만 남긴다
                    if old.input.rrule.is_some() && input.rrule.is_some() {
                        input.start = old.input.start + moved;
                        input.end = input.start + length;
                    }
                    let shift = repeat::days(input.start.date() - old.input.start.date());
                    repeat::normalize(&mut input)?;
                    if shift != 0 {
                        // 날짜 순서대로 옮기면 중복 제약에 걸릴 수 있어 한 번 비웠다가 다시 넣는다
                        let skipped = db::exdates(tx, id)?;
                        tx.execute("DELETE FROM exdates WHERE event_id = ?1", [id])?;
                        for d in skipped {
                            db::add_exdate(tx, id, d + chrono::Duration::days(shift))?;
                        }
                        tx.execute(
                            "UPDATE events SET original_date = date(original_date, ?2 || ' days') WHERE series_id = ?1",
                            params![id, shift],
                        )?;
                    }
                    db::put(tx, &Event { input, ..old })
                }
            }
        })
    }

    /// 본문만 바꾼다. 쓰는 동안 계속 부르므로 이어지는 저장은 한 번에 되돌린다.
    /// 그날의 기록이라서 반복 일정이면 그 회차를 떼어내 적고, 앞으로 쓸 ID를 돌려준다.
    pub fn set_body(&mut self, id: &str, date: NaiveDate, body: &str) -> Result<String> {
        if let Some(task) = id.strip_prefix(TASK) {
            self.change(Some(format!("body:{id}")), |tx| {
                tx.execute("UPDATE tasks SET body = ?2 WHERE id = ?1", [task, body])?;
                Ok(())
            })?;
            return Ok(id.into());
        }
        let old = db::find(&self.db, id)?.ok_or_else(missing)?;
        if old.input.rrule.is_some() {
            let input = EventInput { body: body.into(), rrule: None, repeat_until: None, ..repeat::at(&old, date) };
            let new = Event { id: new_id(), tzid: old.tzid, series_id: Some(old.id), original_date: Some(date), input };
            self.change(Some(format!("body:{}", new.id)), |tx| {
                db::add_exdate(tx, id, date)?;
                db::put(tx, &new)
            })?;
            return Ok(new.id);
        }
        self.change(Some(format!("body:{id}")), |tx| {
            tx.execute("UPDATE events SET body = ?2 WHERE id = ?1", [id, body])?;
            Ok(())
        })?;
        Ok(id.into())
    }

    /// 일정을 휴지통으로 옮기고 휴지통 항목의 ID를 돌려준다.
    pub fn delete_event(&mut self, id: &str, date: NaiveDate, scope: Scope) -> Result<String> {
        let trash_id = new_id();
        self.change(None, |tx| {
            let event = db::find(tx, id)?.ok_or_else(missing)?;
            let scope = effective(&event, date, scope);
            let detached = match scope {
                Scope::One => vec![],
                Scope::Next => db::events(tx, "series_id = ?1 AND original_date >= ?2", [id, &date.to_string()])?,
                Scope::All => db::events(tx, "series_id = ?1", [id])?,
            };
            for d in &detached {
                tx.execute("DELETE FROM events WHERE id = ?1", [&d.id])?;
            }
            let payload = Payload { exdates: db::exdates(tx, id)?, detached, event: event.clone() };
            tx.execute(
                "INSERT INTO trash VALUES (?1, ?2, ?3, ?4, ?5)",
                params![
                    trash_id,
                    serde_json::to_string(&scope)?,
                    date.to_string(),
                    serde_json::to_string(&payload)?,
                    Local::now().timestamp()
                ],
            )?;
            match scope {
                Scope::One => db::add_exdate(tx, id, date),
                Scope::Next => end_before(tx, event, date),
                Scope::All => {
                    tx.execute("DELETE FROM events WHERE id = ?1", [id])?;
                    Ok(())
                }
            }
        })?;
        Ok(trash_id)
    }

    // ---------- 할 일 ----------

    /// 남은 할 일 모두와, 최근 2주 동안 끝냈거나 `from`부터 `to` 전날 사이에 있는 할 일
    pub fn tasks(&self, from: NaiveDate, to: NaiveDate) -> Result<Vec<Task>> {
        let recent = Local::now().date_naive() - chrono::Duration::days(14);
        db::tasks(
            &self.db,
            "deleted_at IS NULL AND (done_at IS NULL OR done_at >= ?1 OR (done_at >= ?2 AND done_at < ?3)
               OR (coalesce(start, due) >= ?2 AND coalesce(start, due) < ?3))",
            [recent, from, to].map(|d| d.to_string()),
        )
    }

    pub fn add_task(&mut self, t: &Task) -> Result<String> {
        t.check()?;
        let id = new_id();
        self.change(None, |tx| db::put_task(tx, &Task { id: id.clone(), ..t.clone() }))?;
        Ok(id)
    }

    pub fn set_task(&mut self, t: &Task) -> Result<()> {
        t.check()?;
        self.change(None, |tx| {
            if db::tasks(tx, "id = ?1 AND deleted_at IS NULL", [&t.id])?.is_empty() {
                return Err(Error::invalid("할 일을 찾을 수 없습니다. 이미 삭제되었습니다"));
            }
            db::put_task(tx, t)
        })
    }

    pub fn delete_task(&mut self, id: &str) -> Result<()> {
        self.change(None, |tx| {
            tx.execute("UPDATE tasks SET deleted_at = ?2 WHERE id = ?1", params![id, Local::now().timestamp()])?;
            Ok(())
        })
    }

    // ---------- 휴지통 ----------

    pub fn trash(&self) -> Result<Vec<TrashItem>> {
        let now = Local::now().timestamp();
        let rows: Vec<(String, String, Option<NaiveDate>, String, i64)> = self
            .db
            .prepare("SELECT id, scope, date, payload, deleted_at FROM trash ORDER BY deleted_at DESC, rowid DESC")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, db::date(r, 2)?, r.get(3)?, r.get(4)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let days_left = |at: i64| (at + TRASH_DAYS * DAY - now + DAY - 1) / DAY;
        let mut out: Vec<(i64, TrashItem)> = rows
            .into_iter()
            .filter(|r| r.4 + TRASH_DAYS * DAY > now)
            .map(|(id, scope, date, payload, at)| {
                let p: Payload = serde_json::from_str(&payload)?;
                Ok((at, TrashItem {
                    id,
                    scope: serde_json::from_str(&scope)?,
                    days_left: days_left(at),
                    event: occurrence(&p.event, date.expect("NOT NULL")),
                }))
            })
            .collect::<Result<_>>()?;
        for t in db::tasks(&self.db, "deleted_at > ?1", [now - TRASH_DAYS * DAY])? {
            let at: i64 = self.db.query_row("SELECT deleted_at FROM tasks WHERE id = ?1", [&t.id], |r| r.get(0))?;
            let id = format!("{TASK}{}", t.id);
            // 날짜가 없는 할 일은 지운 날을 대신 보여준다
            let day = chrono::DateTime::from_timestamp(at, 0).unwrap_or_default().with_timezone(&Local).date_naive();
            let input = t.place().unwrap_or_else(|| Task { due: Some(day), ..t }.place().expect("기한이 있다"));
            let event = Occurrence { id: id.clone(), date: input.start.date(), input };
            out.push((at, TrashItem { id, scope: Scope::All, days_left: days_left(at), event }));
        }
        out.sort_by_key(|(at, _)| std::cmp::Reverse(*at));
        Ok(out.into_iter().map(|(_, t)| t).collect())
    }

    pub fn restore_event(&mut self, trash_id: &str) -> Result<()> {
        if let Some(id) = trash_id.strip_prefix(TASK) {
            return self.change(None, |tx| {
                let n = tx.execute("UPDATE tasks SET deleted_at = NULL WHERE id = ?1 AND deleted_at IS NOT NULL", [id])?;
                if n == 0 { Err(Error::invalid("휴지통에 없는 할 일입니다")) } else { Ok(()) }
            });
        }
        self.change(None, |tx| {
            let (scope, date, payload): (String, Option<NaiveDate>, String) = tx
                .query_row("SELECT scope, date, payload FROM trash WHERE id = ?1", [trash_id], |r| {
                    Ok((r.get(0)?, db::date(r, 1)?, r.get(2)?))
                })
                .map_err(|_| Error::invalid("휴지통에 없는 일정입니다"))?;
            let (scope, date): (Scope, _) = (serde_json::from_str(&scope)?, date.expect("NOT NULL"));
            let Payload { mut event, exdates, detached } = serde_json::from_str(&payload)?;
            let known = db::categories(tx)?;
            let usable = |id: &str| known.iter().any(|c| c.id == id);
            let fix = |e: &mut Event| {
                if !usable(&e.input.category_id) {
                    e.input.category_id = BASE_CATEGORY.into();
                }
            };
            fix(&mut event);
            let now = db::find(tx, &event.id)?;
            // 되살릴 회차들이 속할 일정
            let owner = match (scope, now) {
                (Scope::One, Some(_)) => {
                    tx.execute(
                        "DELETE FROM exdates WHERE event_id = ?1 AND date = ?2",
                        params![event.id, date.to_string()],
                    )?;
                    event.id
                }
                (Scope::Next, Some(mut now)) if now.input.repeat_until == date.pred_opt() => {
                    now.input.repeat_until = event.input.repeat_until;
                    db::put(tx, &now)?;
                    event.id
                }
                (Scope::All, None) => {
                    if let Some(s) = &event.series_id {
                        if db::find(tx, s)?.is_none() {
                            event.series_id = None;
                        }
                    }
                    db::put(tx, &event)?;
                    for d in exdates {
                        db::add_exdate(tx, &event.id, d)?;
                    }
                    event.id
                }
                // 그사이 원래 일정이 없어졌거나 바뀌었으면 새 일정으로 되살린다
                (scope, _) => {
                    let mut input = repeat::at(&event, date);
                    if scope == Scope::One {
                        input.rrule = None;
                        input.repeat_until = None;
                    }
                    let id = new_id();
                    db::put(tx, &Event { id: id.clone(), series_id: None, original_date: None, input, tzid: event.tzid })?;
                    for d in exdates.into_iter().filter(|d| scope != Scope::One && *d >= date) {
                        db::add_exdate(tx, &id, d)?;
                    }
                    id
                }
            };
            for mut d in detached {
                fix(&mut d);
                d.series_id = Some(owner.clone());
                db::put(tx, &d)?;
            }
            tx.execute("DELETE FROM trash WHERE id = ?1", [trash_id])?;
            Ok(())
        })
    }

    /// 완전히 지운다. 되돌리기 기록에도 내용이 남지 않게 함께 비운다.
    pub fn purge(&mut self, ids: &[String]) -> Result<()> {
        let tx = self.db.transaction()?;
        for id in ids {
            match id.strip_prefix(TASK) {
                Some(id) => tx.execute("DELETE FROM tasks WHERE id = ?1 AND deleted_at IS NOT NULL", [id])?,
                None => tx.execute("DELETE FROM trash WHERE id = ?1", [id])?,
            };
        }
        db::forget_undo(&tx)?;
        tx.commit()?;
        self.last_edit = None;
        Ok(())
    }

    fn purge_expired(&mut self) -> Result<()> {
        let limit = Local::now().timestamp() - TRASH_DAYS * DAY;
        self.db.execute("DELETE FROM trash WHERE deleted_at <= ?1", [limit])?;
        self.db.execute("DELETE FROM tasks WHERE deleted_at <= ?1", [limit])?;
        Ok(())
    }

    // ---------- 카테고리 ----------

    pub fn add_category(&mut self, name: &str, color: &str) -> Result<String> {
        let c = Category { id: new_id(), name: name.trim().into(), color: color.into(), visible: true };
        c.check()?;
        self.change(None, |tx| {
            tx.execute(
                "INSERT INTO categories(id, name, color, sort) SELECT ?1, ?2, ?3, max(sort) + 1 FROM categories",
                [&c.id, &c.name, &c.color],
            )?;
            Ok(())
        })?;
        Ok(c.id)
    }

    pub fn set_category(&mut self, c: &Category) -> Result<()> {
        c.check()?;
        let sql = "UPDATE categories SET name = ?2, color = ?3, visible = ?4 WHERE id = ?1";
        let old = self.categories()?.into_iter().find(|o| o.id == c.id);
        let args = params![c.id, c.name.trim(), c.color, c.visible];
        // 보이기/숨기기는 내용 변경이 아니므로 되돌리기에 넣지 않는다
        if old.is_some_and(|o| Category { visible: c.visible, ..o } == *c) {
            self.db.execute(sql, args)?;
            return Ok(());
        }
        self.change(Some(format!("category:{}", c.id)), |tx| {
            tx.execute(sql, args)?;
            Ok(())
        })
    }

    /// 목록에서 `by`칸 옮긴다. 음수면 위로 간다.
    pub fn move_category(&mut self, id: &str, by: isize) -> Result<()> {
        self.change(None, |tx| {
            let mut ids: Vec<_> = db::categories(tx)?.into_iter().map(|c| c.id).collect();
            let from = ids.iter().position(|i| i == id).ok_or_else(|| Error::invalid("없는 카테고리입니다"))?;
            let to = from.saturating_add_signed(by).min(ids.len() - 1);
            let moved = ids.remove(from);
            ids.insert(to, moved);
            for (sort, id) in ids.iter().enumerate() {
                tx.execute("UPDATE categories SET sort = ?2 WHERE id = ?1 AND sort <> ?2", params![id, sort as i64])?;
            }
            Ok(())
        })
    }

    pub fn delete_category(&mut self, id: &str) -> Result<()> {
        if id == BASE_CATEGORY {
            return Err(Error::invalid("기본 카테고리는 지울 수 없습니다"));
        }
        self.change(None, |tx| {
            tx.execute("UPDATE events SET category_id = ?2 WHERE category_id = ?1", [id, BASE_CATEGORY])?;
            tx.execute("UPDATE tasks SET category_id = ?2 WHERE category_id = ?1", [id, BASE_CATEGORY])?;
            tx.execute("UPDATE templates SET category_id = ?2 WHERE category_id = ?1", [id, BASE_CATEGORY])?;
            tx.execute("DELETE FROM categories WHERE id = ?1", [id])?;
            Ok(())
        })
    }

    // ---------- 템플릿 ----------

    pub fn templates(&self) -> Result<Vec<Template>> {
        db::templates(&self.db)
    }

    pub fn add_template(&mut self, t: &Template) -> Result<String> {
        t.check()?;
        let id = new_id();
        self.change(None, |tx| {
            tx.execute(
                "INSERT INTO templates SELECT ?1, ?2, ?3, ?4, ?5, ?6, coalesce(max(sort), 0) + 1 FROM templates",
                params![id, t.name.trim(), t.title.trim(), t.category_id, t.minutes, t.body],
            )?;
            Ok(())
        })?;
        Ok(id)
    }

    pub fn set_template(&mut self, t: &Template) -> Result<()> {
        t.check()?;
        self.change(Some(format!("template:{}", t.id)), |tx| {
            tx.execute(
                "UPDATE templates SET name = ?2, title = ?3, category_id = ?4, minutes = ?5, body = ?6 WHERE id = ?1",
                params![t.id, t.name.trim(), t.title.trim(), t.category_id, t.minutes, t.body],
            )?;
            Ok(())
        })
    }

    pub fn delete_template(&mut self, id: &str) -> Result<()> {
        self.change(None, |tx| {
            tx.execute("DELETE FROM templates WHERE id = ?1", [id])?;
            Ok(())
        })
    }

    // ---------- 설정 ----------

    pub fn settings(&self) -> Result<Settings> {
        let saved = db::meta(&self.db, "settings")?;
        // 읽을 수 없는 설정 때문에 앱이 열리지 않는 일은 없어야 한다
        let Some(mut saved) = saved.and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok()) else {
            return Ok(Settings::default());
        };
        // 테마가 생기기 전의 기본 색과 모양은 고른 것이 아니므로 새 기본값을 따르게 한다
        if saved.get("design").is_none() {
            if let Some(o) = saved.as_object_mut() {
                for (key, old) in [("accent", "#d92d20"), ("shape", "soft")] {
                    if o.get(key).is_some_and(|v| v == old) {
                        o.remove(key);
                    }
                }
            }
        }
        Ok(serde_json::from_value(saved).unwrap_or_default())
    }

    pub fn set_settings(&mut self, s: &Settings) -> Result<()> {
        s.check()?;
        db::set_meta(&self.db, "settings", &serde_json::to_string(s)?)
    }

    /// 처음 한 번만 `true`
    pub fn once(&mut self, key: &str) -> Result<bool> {
        let key = format!("once:{key}");
        let first = db::meta(&self.db, &key)?.is_none();
        if first {
            db::set_meta(&self.db, &key, "1")?;
        }
        Ok(first)
    }

    /// 앱을 켤 때와 그 뒤로 이따금 실행한다.
    pub fn housekeeping(&mut self) -> Result<()> {
        self.purge_expired()?;
        self.backup_daily()?;
        self.sweep_images()
    }
}

pub(crate) fn occurrence(e: &Event, date: NaiveDate) -> Occurrence {
    Occurrence { id: e.id.clone(), date, input: repeat::at(e, date) }
}

/// 반복이 아니면 전체, 첫 회차부터 이후 모두면 전체와 같다.
fn effective(e: &Event, date: NaiveDate, scope: Scope) -> Scope {
    match scope {
        _ if e.input.rrule.is_none() => Scope::All,
        Scope::Next if date <= e.input.start.date() => Scope::All,
        s => s,
    }
}

fn end_before(tx: &Transaction, mut e: Event, date: NaiveDate) -> Result<()> {
    e.input.repeat_until = date.pred_opt();
    db::put(tx, &e)
}
