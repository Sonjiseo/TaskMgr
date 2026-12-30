//! 친구의 일정을 구독한다. 보기 전용이며, 숨길 내용은 보내는 쪽에서 뺀다.
//!
//! 두 사람이 번호를 비교하고 각자 확인하면 친구가 된다. 친구는 서로에게 공개된 카테고리를 보고, 골라서 구독한다.
//!
//! 공유에 필요한 것(누구에게 무엇을, 받은 사본)은 `share/`에 따로 둔다. 되돌리기와 백업의 대상이 아니다.
//! 저장소(`Store`)와 공유 DB의 잠금은 동시에 잡지 않는다.

use std::{
    collections::{HashMap, HashSet},
    fs, io,
    net::{IpAddr, Ipv4Addr, SocketAddr, TcpListener},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex, MutexGuard, PoisonError,
    },
    time::{Duration, Instant},
};

use axum::{
    body::Body,
    extract::{ConnectInfo, DefaultBodyLimit, Path as UrlPath, Query, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use chrono::{Local, NaiveDate};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    db, images,
    net::{self, sha, Ask, Fail, Identity},
    repeat, search,
    store::occurrence,
    Error, Event, EventInput, Occurrence, Result, Store,
};

/// 앱과 함께 쓰는 저장소. 열지 못했으면 이유가 들어 있다.
pub type SharedStore = Arc<Mutex<std::result::Result<Store, String>>>;

const VERSION: u32 = 2;
const SYNC: Duration = Duration::from_secs(60);
const SYNC_WAITING: Duration = Duration::from_secs(5);
const SYNC_MAX: Duration = Duration::from_secs(15 * 60);
/// 이보다 오래전에 끝난 일정은 보내지 않는다
const PAST_DAYS: i64 = 90;
const MAX_FEED: usize = 64 * 1024 * 1024;
const MAX_IMAGE: usize = 11 * 1024 * 1024;
const MAX_WAITING: i64 = 20;
const PAIR_TIME: Duration = Duration::from_secs(60);
const PAIR_MAX: usize = 32;
const TELL_EVERY: Duration = Duration::from_secs(20);
/// 승인하지 않은 요청을 치우는 데 걸리는 시간
const WAITING_DAYS: i64 = 3;
const NAME_MAX: usize = 40;
/// 상대가 보낼 수 있는 카테고리 수
const MAX_CALENDARS: usize = 100;

/// 구독하는 쪽과 공유하는 쪽이 따로였던 0.4의 표. 규약이 달라 이어 쓸 수 없으므로 친구를 다시 맺는다.
const OLD: &str = "DROP TABLE IF EXISTS grants; DROP TABLE IF EXISTS viewers; DROP TABLE IF EXISTS sources;";
const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS friends(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, addr TEXT NOT NULL, host TEXT NOT NULL, fingerprint TEXT NOT NULL,
  token TEXT NOT NULL, their_hash TEXT NOT NULL UNIQUE, code TEXT NOT NULL, asked INTEGER NOT NULL, asked_at INTEGER NOT NULL,
  ok INTEGER NOT NULL DEFAULT 0, linked INTEGER NOT NULL DEFAULT 0, ended INTEGER NOT NULL DEFAULT 0,
  seen_at INTEGER, synced_at INTEGER, error TEXT, tag TEXT, feed TEXT, known TEXT NOT NULL DEFAULT '[]',
  -- 새로 공개하는 카테고리까지 모두 구독
  every INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS open(category TEXT PRIMARY KEY, who TEXT NOT NULL, level TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS grants(
  friend TEXT NOT NULL REFERENCES friends(id) ON DELETE CASCADE, category TEXT NOT NULL, PRIMARY KEY(friend, category));
CREATE TABLE IF NOT EXISTS subs(
  friend TEXT NOT NULL REFERENCES friends(id) ON DELETE CASCADE, calendar TEXT NOT NULL, color TEXT NOT NULL, visible INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(friend, calendar));
";

/// 상대가 볼 수 있는 정도. 정하지 않은 카테고리는 보내지 않는다.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// 시간만
    Busy,
    /// 제목과 시간
    Title,
    /// 장소, 본문, 이미지까지
    Full,
}

/// 카테고리를 볼 수 있는 친구
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Who {
    None,
    /// 고른 친구만
    Some,
    /// 친구 모두
    All,
}

pub type Grants = HashMap<String, Level>;

/// 상대에게 보이는 카테고리
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Calendar {
    pub id: String,
    pub name: String,
    pub level: Level,
}

/// 상대에게 보내는 일정 하나
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Sent {
    #[serde(flatten)]
    pub event: Event,
    pub calendar: String,
    /// 반복 일정에서 빠진 날
    #[serde(default)]
    pub skip: Vec<NaiveDate>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Feed {
    pub v: u32,
    /// 볼 수 있는 카테고리 전부
    pub calendars: Vec<Calendar>,
    /// 구독한 카테고리의 일정
    pub events: Vec<Sent>,
}

/// 받은 일정이 화면에 보이는 모습
#[derive(Debug, Serialize)]
pub struct Seen {
    #[serde(flatten)]
    pub item: Occurrence,
    pub owner: String,
    pub owner_name: String,
    pub category: String,
}

/// 화면에서 부르는 명령
#[derive(Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum Command {
    State,
    Events { from: NaiveDate, to: NaiveDate },
    Search { q: String },
    Setup { on: bool, port: u16, name: String },
    /// 친구를 요청한다
    Request { addr: String },
    /// 두 화면의 번호가 같은 것을 확인했다
    Confirm { id: String },
    RenameFriend { id: String, name: String },
    RemoveFriend { id: String },
    /// 내 카테고리를 누구에게 어디까지 공개할지 정한다
    Open { category: String, who: Who, level: Level },
    /// 일부 공개한 카테고리를 이 친구에게 보여줄지 정한다
    Grant { friend: String, category: String, on: bool },
    Subscribe { friend: String, calendar: String, on: bool },
    /// 이 친구가 공개하는 것을 모두 구독한다. 켜 두면 나중에 공개하는 것도 저절로 구독한다
    SubscribeAll { friend: String, on: bool },
    SetSub { friend: String, calendar: String, color: String, visible: bool },
    /// 새로 공개된 카테고리를 보았다
    Seen,
    Sync,
    /// 받은 일정 하나를 내 일정으로 만든다
    Copy { owner: String, id: String, date: NaiveDate, category_id: String },
}

type Out<T> = std::result::Result<T, String>;
fn text(e: impl Into<Error>) -> String {
    e.into().to_string()
}
fn now() -> i64 {
    Local::now().timestamp()
}
fn secret() -> String {
    format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple())
}
/// 상대가 보낸 이름은 한 줄로, 짧게 줄인다
fn clean(name: &str) -> String {
    let name: String = name.chars().filter(|c| !c.is_control()).take(NAME_MAX).collect();
    if name.trim().is_empty() { "이름 없음".into() } else { name.trim().into() }
}

/// 두 화면에 나오는 6자리 번호. 가로챈 연결이면 양쪽이 달라진다.
/// 요청한 쪽이 난수를 먼저 약속(`commit`)한 뒤 공개하므로 번호를 맞추려고 고를 수 없다.
fn code(asker: &Pair, fingerprint: &str, nonce_a: &str, nonce_b: &str) -> String {
    let hash = sha([&asker.fingerprint, &asker.token_hash, &asker.back_hash, fingerprint, nonce_a, nonce_b].join("|").as_bytes());
    format!("{:06}", u64::from_str_radix(&hash[..15], 16).unwrap_or(0) % 1_000_000)
}

/// 상대에게 보낼 내용. 볼 수 없는 것은 여기서 모두 뺀다. `want`가 있으면 그 카테고리의 일정만 넣는다.
pub fn feed(store: &Store, grants: &Grants, want: Option<&HashSet<&str>>) -> Result<Feed> {
    let since = (Local::now().date_naive() - chrono::Duration::days(PAST_DAYS)).to_string();
    let calendars: Vec<_> = store.categories()?.into_iter().filter_map(|c| Some(Calendar { level: *grants.get(&c.id)?, id: c.id, name: c.name })).collect();
    let mut events = vec![];
    for mut event in db::events(&store.db, "private = 0 AND (rrule IS NULL AND end > ?1 OR rrule IS NOT NULL AND coalesce(repeat_until, '9') > ?1)", [since])? {
        let Some(level) = grants.get(&event.input.category_id) else { continue };
        if want.is_some_and(|w| !w.contains(event.input.category_id.as_str())) {
            continue;
        }
        let skip = if event.input.rrule.is_some() { db::exdates(&store.db, &event.id)? } else { vec![] };
        let i = event.input;
        let calendar = i.category_id;
        event = Event {
            // 어느 반복에서 나왔는지, 언제 알리는지는 상대가 알 필요가 없다
            series_id: None,
            original_date: None,
            tzid: event.tzid,
            id: event.id,
            input: EventInput {
                category_id: String::new(),
                title: if *level == Level::Busy { String::new() } else { i.title },
                location: if *level == Level::Full { i.location } else { String::new() },
                body: if *level == Level::Full { i.body } else { String::new() },
                remind: None,
                private: false,
                ..i
            },
        };
        events.push(Sent { event, calendar, skip });
    }
    // 내용이 같으면 항상 같은 글자가 되어야 바뀌었는지 알 수 있다
    events.sort_by(|a, b| a.event.id.cmp(&b.event.id));
    Ok(Feed { v: VERSION, calendars, events })
}

/// 받은 내용은 믿을 수 없으므로 화면에서 문제가 될 만한 것을 뺀다.
fn sane(mut feed: Feed) -> Feed {
    let years = NaiveDate::from_ymd_opt(1990, 1, 1).expect("날짜")..NaiveDate::from_ymd_opt(2200, 1, 1).expect("날짜");
    let id = |s: &str| (1..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
    let mut ids = HashSet::new();
    feed.calendars.retain(|c| id(&c.id) && ids.insert(c.id.clone()));
    feed.calendars.truncate(MAX_CALENDARS);
    for c in &mut feed.calendars {
        c.name = clean(&c.name);
    }
    feed.events.retain(|s| {
        let i = &s.event.input;
        let freq = |r: &String| ["FREQ=DAILY", "FREQ=WEEKLY", "FREQ=MONTHLY", "FREQ=YEARLY"].iter().any(|f| r.starts_with(f)) && r.len() < 200 && !r.contains("BYHOUR") && !r.contains("BYMINUTE") && !r.contains("BYSECOND");
        i.check().is_ok() && years.contains(&i.start.date()) && years.contains(&i.end.date()) && i.rrule.as_ref().is_none_or(freq)
    });
    feed.events.truncate(20_000);
    feed
}

/// 아직 번호를 확인하지 않은 친구
struct New<'a> {
    name: &'a str,
    addr: String,
    host: String,
    fingerprint: &'a str,
    /// 내가 상대에게 접속할 때 쓴다
    token: &'a str,
    /// 상대가 나에게 접속할 때 쓰는 토큰의 해시
    their_hash: &'a str,
    code: &'a str,
    /// 상대가 먼저 요청했는지
    asked: bool,
}

/// 공유 DB와 메모리에 올려 둔 사본
struct Book {
    db: Connection,
    feeds: HashMap<String, Arc<Feed>>,
}

impl Book {
    fn open(dir: &Path) -> Result<Self> {
        fs::create_dir_all(dir)?;
        let db = Connection::open(dir.join("share.db"))?;
        db.pragma_update(None, "journal_mode", "WAL")?;
        db.pragma_update(None, "foreign_keys", true)?;
        // 다른 사람의 일정이 지운 뒤에도 파일에 남지 않게 한다
        db.pragma_update(None, "secure_delete", true)?;
        if db.query_row("SELECT count(*) FROM sqlite_master WHERE name = 'viewers'", [], |r| r.get::<_, i64>(0))? > 0 {
            db.execute_batch(OLD)?;
        }
        db.execute_batch(SCHEMA)?;
        if db.query_row("SELECT count(*) FROM pragma_table_info('friends') WHERE name = 'every'", [], |r| r.get::<_, i64>(0))? == 0 {
            db.execute_batch("ALTER TABLE friends ADD COLUMN every INTEGER NOT NULL DEFAULT 0")?;
        }
        let feeds = db
            .prepare("SELECT id, feed FROM friends WHERE feed IS NOT NULL")?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .filter_map(|r| r.ok().and_then(|(id, f)| Some((id, Arc::new(serde_json::from_str(&f).ok()?)))))
            .collect();
        Ok(Self { db, feeds })
    }
    fn meta(&self, key: &str) -> Option<String> {
        self.db.query_row("SELECT value FROM meta WHERE key = ?1", [key], |r| r.get(0)).optional().ok().flatten()
    }
    fn set_meta(&self, key: &str, value: &str) -> Result<()> {
        self.db.execute("INSERT INTO meta VALUES (?1, ?2) ON CONFLICT DO UPDATE SET value = ?2", [key, value])?;
        Ok(())
    }
    fn on(&self) -> bool {
        self.meta("on").as_deref() == Some("1")
    }
    fn port(&self) -> u16 {
        self.meta("port").and_then(|p| p.parse().ok()).unwrap_or(net::DEFAULT_PORT)
    }
    fn name(&self) -> String {
        self.meta("name").unwrap_or_default()
    }
    /// 이 친구가 볼 수 있는 내 카테고리
    fn grants(&self, friend: &str) -> Result<Grants> {
        let mut st = self.db.prepare_cached("SELECT category, level FROM open o WHERE who = 'all' OR who = 'some' AND EXISTS (SELECT 1 FROM grants g WHERE g.friend = ?1 AND g.category = o.category)")?;
        let rows = st.query_map([friend], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows.into_iter().filter_map(|(c, l)| Some((c, serde_json::from_value(json!(l)).ok()?))).collect())
    }
    /// 토큰의 주인. (ID, 내가 번호를 확인했는지, 이미 이어졌는지)
    fn friend(&self, token: &str) -> Option<(String, bool, bool)> {
        self.db
            .query_row("SELECT id, ok, linked FROM friends WHERE their_hash = ?1 AND ended = 0", [sha(token.as_bytes())], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()
            .ok()
            .flatten()
    }
    /// 받은 내용을 남긴다. `tag`가 없으면 다음에 전체를 다시 받는다. 그사이 지운 친구면 `false`
    fn keep(&mut self, id: &str, feed: Feed, tag: Option<&str>) -> Result<bool> {
        let whole = serde_json::to_string(&feed)?;
        let there = self.db.execute("UPDATE friends SET feed = ?2, tag = ?3 WHERE id = ?1", params![id, whole, tag])? > 0;
        if there {
            self.feeds.insert(id.into(), Arc::new(feed));
        }
        Ok(there)
    }
    /// 지운 친구의 사본을 메모리에서도 지운다
    fn forget_gone(&mut self) -> Result<()> {
        let left = self.list("SELECT id FROM friends WHERE feed IS NOT NULL AND ?1 = ''", "")?;
        self.feeds.retain(|id, _| left.contains(id));
        Ok(())
    }
    fn add(&self, f: &New) -> Result<String> {
        let id = uuid::Uuid::new_v4().simple().to_string();
        self.db.execute(
            "INSERT INTO friends(id, name, addr, host, fingerprint, token, their_hash, code, asked, asked_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![id, clean(f.name), f.addr, f.host, f.fingerprint, f.token, f.their_hash, f.code, f.asked, now()],
        )?;
        Ok(id)
    }
    fn list(&self, sql: &str, id: &str) -> Result<Vec<String>> {
        Ok(self.db.prepare_cached(sql)?.query_map([id], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?)
    }
    fn friends(&self) -> Result<Vec<Value>> {
        let mut st = self.db.prepare_cached(
            "SELECT id, name, addr, code, asked, asked_at, ok, linked, ended, seen_at, synced_at, error, known, every FROM friends ORDER BY ok, ended, name, rowid",
        )?;
        let mut rows = st
            .query_map([], |r| {
                let state = if r.get(8)? { "ended" } else if !r.get::<_, bool>(6)? { "check" } else if r.get(7)? { "on" } else { "wait" };
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(12)?, json!({
                    "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "addr": r.get::<_, String>(2)?, "code": r.get::<_, String>(3)?,
                    "asked": r.get::<_, bool>(4)?, "asked_at": r.get::<_, i64>(5)?, "state": state, "seen_at": r.get::<_, Option<i64>>(9)?,
                    "synced_at": r.get::<_, Option<i64>>(10)?, "error": r.get::<_, Option<String>>(11)?, "every": r.get::<_, bool>(13)?,
                })))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (id, known, f) in &mut rows {
            let known: Vec<String> = serde_json::from_str(known).unwrap_or_default();
            let subs = self.subs(id)?;
            let calendars: Vec<_> = self.feeds.get(id).map_or(&[][..], |f| &f.calendars).iter().map(|c| {
                let sub = subs.get(&c.id).map(|(color, visible)| json!({ "color": color, "visible": visible }));
                json!({ "id": c.id, "name": c.name, "level": c.level, "fresh": sub.is_none() && !known.contains(&c.id), "sub": sub })
            }).collect();
            f["calendars"] = json!(calendars);
            f["grants"] = json!(self.list("SELECT category FROM grants WHERE friend = ?1", id)?);
        }
        Ok(rows.into_iter().map(|(_, _, f)| f).collect())
    }
    /// 내가 카테고리마다 정한 공개 범위
    fn open_to(&self) -> Result<HashMap<String, Value>> {
        let mut st = self.db.prepare_cached("SELECT category, who, level FROM open")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, json!({ "who": r.get::<_, String>(1)?, "level": r.get::<_, String>(2)? }))))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    /// 구독한 카테고리의 색과 표시 여부
    fn subs(&self, friend: &str) -> Result<HashMap<String, (String, bool)>> {
        let mut st = self.db.prepare_cached("SELECT calendar, color, visible FROM subs WHERE friend = ?1")?;
        let rows = st.query_map([friend], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?))))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    /// 이미 구독했으면 그대로 둔다
    fn subscribe(&self, friend: &str, calendar: &str) -> Result<bool> {
        let n = self.db.query_row("SELECT count(*) FROM subs", [], |r| r.get::<_, i64>(0))? as usize;
        Ok(self.db.execute("INSERT OR IGNORE INTO subs(friend, calendar, color) VALUES (?1, ?2, ?3)", [friend, calendar, COLORS[n % COLORS.len()]])? > 0)
    }
    /// 모두 구독하기로 한 친구면 아직 구독하지 않은 것을 구독한다. 새로 구독한 것이 있으면 `true`
    fn subscribe_every(&self, friend: &str) -> Result<bool> {
        let every = self.db.query_row("SELECT every FROM friends WHERE id = ?1", [friend], |r| r.get(0)).optional()?.unwrap_or(false);
        let mut added = false;
        for c in self.feeds.get(friend).filter(|_| every).map_or(&[][..], |f| &f.calendars) {
            added |= self.subscribe(friend, &c.id)?;
        }
        Ok(added)
    }
    /// 화면에 보일 구독 일정과, 그 주인의 ID와 이름, 카테고리 이름
    fn shown(&self) -> Result<Vec<(&Sent, String, String, String)>> {
        let names = self
            .db
            .prepare_cached("SELECT id, name FROM friends ORDER BY rowid")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<Vec<(String, String)>>>()?;
        let mut out = vec![];
        for (id, name) in names {
            let Some(feed) = self.feeds.get(&id) else { continue };
            let subs = self.subs(&id)?;
            let calendars: HashMap<_, _> = feed.calendars.iter().filter(|c| subs.get(&c.id).is_some_and(|s| s.1)).map(|c| (&c.id, &c.name)).collect();
            out.extend(feed.events.iter().filter_map(|s| Some((s, id.clone(), name.clone(), calendars.get(&s.calendar)?.to_string()))));
        }
        Ok(out)
    }
    fn events(&self, from: NaiveDate, to: NaiveDate) -> Result<Vec<Seen>> {
        let (from, to) = (from.and_time(Default::default()), to.and_time(Default::default()));
        let mut out = vec![];
        for (s, owner, owner_name, category) in self.shown()? {
            // 읽을 수 없는 반복 규칙 하나 때문에 나머지까지 보이지 않으면 안 된다
            for at in repeat::starts(&s.event, from, to).unwrap_or_default() {
                if !s.skip.contains(&at.date()) {
                    out.push(seen(s, occurrence(&s.event, at.date()), &owner, &owner_name, &category));
                }
            }
        }
        Ok(out)
    }
}

fn seen(s: &Sent, mut item: Occurrence, owner: &str, owner_name: &str, category: &str) -> Seen {
    if item.input.title.is_empty() {
        item.input.title = "일정 있음".into();
    }
    item.input.category_id = format!("src:{owner}/{}", s.calendar);
    // 주인이 다르면 ID가 같아도 다른 일정이다
    item.id = format!("{owner}/{}", s.event.id);
    Seen { item, owner: owner.into(), owner_name: owner_name.into(), category: category.into() }
}

/// 첫 요청과 공개 사이의 연결
struct Pairing {
    ip: IpAddr,
    asker: Pair,
    nonce_b: String,
    at: Instant,
}

struct Inner {
    store: SharedStore,
    book: Mutex<Book>,
    id: Identity,
    dir: PathBuf,
    pairing: Mutex<HashMap<String, Pairing>>,
    /// 서버를 열지 못한 이유
    trouble: Mutex<Option<String>>,
    /// 화면이 다시 읽어야 하는지 알 수 있게 바뀔 때마다 늘린다
    rev: AtomicU64,
    wake: tokio::sync::Notify,
    on_request: Box<dyn Fn(String) + Send + Sync>,
    /// 요청을 되풀이해 알림을 쏟아 내지 못하게 한다
    told: Mutex<Option<Instant>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

pub struct Share {
    inner: Arc<Inner>,
    rt: tokio::runtime::Runtime,
    server: Mutex<Option<axum_server::Handle<SocketAddr>>>,
}

pub fn image_dir(dir: &Path) -> PathBuf {
    dir.join("share").join("images")
}

impl Share {
    /// `on_request`: 누가 친구를 요청했을 때 이름과 함께 부른다
    pub fn start(dir: &Path, store: SharedStore, on_request: impl Fn(String) + Send + Sync + 'static) -> Result<Self> {
        let home = dir.join("share");
        let inner = Arc::new(Inner {
            store,
            book: Mutex::new(Book::open(&home)?),
            id: Identity::load_or_create(&home)?,
            dir: dir.into(),
            pairing: Default::default(),
            trouble: Default::default(),
            rev: AtomicU64::new(1),
            wake: Default::default(),
            on_request: Box::new(on_request),
            told: Default::default(),
        });
        let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().thread_name("share").build()?;
        rt.spawn(keep_syncing(inner.clone()));
        let share = Self { inner, rt, server: Mutex::new(None) };
        share.serve();
        Ok(share)
    }

    /// 설정에 맞게 포트를 열거나 닫는다.
    fn serve(&self) {
        if let Some(old) = lock(&self.server).take() {
            old.shutdown();
            // 같은 포트를 바로 다시 열 수 있게 닫힐 때까지 잠깐 기다린다
            std::thread::sleep(Duration::from_millis(150));
        }
        let (on, port) = { let b = lock(&self.inner.book); (b.on(), b.port()) };
        *lock(&self.inner.trouble) = None;
        if !on {
            return;
        }
        let handle = axum_server::Handle::new();
        let open = || -> io::Result<_> {
            let listener = TcpListener::bind((Ipv4Addr::UNSPECIFIED, port))?;
            listener.set_nonblocking(true)?;
            let tls = axum_server::tls_rustls::RustlsConfig::from_config(self.inner.id.server_config()?);
            let _in = self.rt.enter();
            Ok(axum_server::from_tcp_rustls(listener, tls)?.handle(handle.clone()))
        };
        match open() {
            Ok(server) => {
                let app = Router::new()
                    .route("/v2/pair", post(pair))
                    .route("/v2/reveal", post(reveal))
                    .route("/v2/feed", get(send_feed))
                    .route("/v2/assets/{hash}", get(send_image))
                    .layer(DefaultBodyLimit::max(8 * 1024))
                    .with_state(self.inner.clone());
                self.rt.spawn(server.serve(app.into_make_service_with_connect_info::<SocketAddr>()));
                *lock(&self.server) = Some(handle);
            }
            Err(e) => {
                *lock(&self.inner.trouble) = Some(match e.kind() {
                    io::ErrorKind::AddrInUse => format!("{port} 포트를 다른 프로그램이 쓰고 있습니다. 다른 포트로 바꾸세요"),
                    io::ErrorKind::PermissionDenied => format!("{port} 포트를 열 권한이 없습니다. 다른 포트로 바꾸세요"),
                    _ => format!("{port} 포트를 열지 못했습니다: {e}"),
                });
            }
        }
    }

    /// 화면의 명령을 실행한다. 네트워크를 기다릴 수 있으므로 비동기 작업 안에서 부르면 안 된다.
    pub fn run(&self, command: Command) -> Out<Value> {
        let i = &self.inner;
        Ok(match command {
            Command::State => {
                let b = lock(&i.book);
                json!({
                    "rev": i.rev.load(Ordering::Relaxed), "on": b.on(), "port": b.port(), "name": b.name(), "addr": crate::lan::address(),
                    "trouble": *lock(&i.trouble), "friends": b.friends().map_err(text)?, "open": b.open_to().map_err(text)?,
                })
            }
            Command::Events { from, to } => json!(lock(&i.book).events(from, to).map_err(text)?),
            Command::Search { q } => json!(i.search(&q).map_err(text)?),
            Command::Setup { on, port, name } => {
                if on && name.trim().is_empty() {
                    return Err("친구에게 보일 이름을 입력하세요".into());
                }
                if port < 1024 {
                    return Err("포트는 1024부터 65535 사이여야 합니다".into());
                }
                let restart = {
                    let b = lock(&i.book);
                    let restart = b.on() != on || b.port() != port;
                    let on = if on { "1" } else { "0" };
                    b.set_meta("on", on).and(b.set_meta("port", &port.to_string())).and(b.set_meta("name", &name.trim().chars().take(NAME_MAX).collect::<String>())).map_err(text)?;
                    restart
                };
                if restart || lock(&i.trouble).is_some() {
                    self.serve();
                }
                i.bump();
                Value::Null
            }
            Command::Request { addr } => {
                if lock(&i.book).name().is_empty() {
                    return Err("친구에게 보일 내 이름을 먼저 입력하세요".into());
                }
                let (send, wait) = std::sync::mpsc::channel();
                let inner = i.clone();
                self.rt.spawn(async move { send.send(inner.request(&addr).await) });
                let out = wait.recv().map_err(|_| "요청을 보내지 못했습니다".to_string())??;
                i.bump();
                i.wake.notify_one();
                out
            }
            Command::Confirm { id } => {
                let mut b = lock(&i.book);
                let done = (|| -> Result<()> {
                    let tx = b.db.transaction()?;
                    if tx.execute("UPDATE friends SET ok = 1 WHERE id = ?1 AND ended = 0", [&id])? == 0 {
                        return Err(Error::invalid("없어진 요청입니다"));
                    }
                    // 같은 PC와 다시 맺으면 예전 것을 대신한다
                    tx.execute("DELETE FROM friends WHERE id <> ?1 AND fingerprint = (SELECT fingerprint FROM friends WHERE id = ?1)", [&id])?;
                    Ok(tx.commit()?)
                })();
                done.map_err(text)?;
                b.forget_gone().map_err(text)?;
                drop(b);
                i.bump();
                i.wake.notify_one();
                Value::Null
            }
            Command::RenameFriend { id, name } => i.edit("UPDATE friends SET name = ?2 WHERE id = ?1", params![id, clean(&name)])?,
            Command::RemoveFriend { id } => {
                i.edit("DELETE FROM friends WHERE id = ?1", [&id])?;
                lock(&i.book).forget_gone().map_err(text)?;
                i.sweep_images();
                Value::Null
            }
            Command::Open { category, who: Who::None, .. } => {
                i.edit("DELETE FROM open WHERE category = ?1", [&category])?;
                i.edit("DELETE FROM grants WHERE category = ?1", [&category])?
            }
            Command::Open { category, who, level } => i.edit(
                "INSERT INTO open VALUES (?1, ?2, ?3) ON CONFLICT DO UPDATE SET who = ?2, level = ?3",
                params![category, json!(who).as_str(), json!(level).as_str()],
            )?,
            Command::Grant { friend, category, on: true } => i.edit("INSERT OR IGNORE INTO grants VALUES (?1, ?2)", [&friend, &category])?,
            Command::Grant { friend, category, on: false } => i.edit("DELETE FROM grants WHERE friend = ?1 AND category = ?2", [&friend, &category])?,
            Command::Subscribe { friend, calendar, on } => {
                let mut b = lock(&i.book);
                if on {
                    if !b.feeds.get(&friend).is_some_and(|f| f.calendars.iter().any(|c| c.id == calendar)) {
                        return Err("더 이상 공개되지 않는 캘린더입니다".into());
                    }
                    b.subscribe(&friend, &calendar).map_err(text)?;
                } else {
                    // 하나를 끊으면 모두 구독하는 것이 아니다. 끊은 것이 저절로 돌아오지 않게 한다
                    b.db.execute("UPDATE friends SET every = 0 WHERE id = ?1", [&friend]).map_err(text)?;
                    b.db.execute("DELETE FROM subs WHERE friend = ?1 AND calendar = ?2", [&friend, &calendar]).map_err(text)?;
                    // 상대가 꺼져 있어도 받은 사본은 바로 지운다
                    if let Some(f) = b.feeds.get(&friend) {
                        let mut left = (**f).clone();
                        left.events.retain(|s| s.calendar != calendar);
                        b.keep(&friend, left, None).map_err(text)?;
                    }
                }
                drop(b);
                i.sweep_images();
                i.bump();
                i.wake.notify_one();
                Value::Null
            }
            Command::SubscribeAll { friend, on } => {
                {
                    let b = lock(&i.book);
                    b.db.execute("UPDATE friends SET every = ?2 WHERE id = ?1", params![friend, on]).map_err(text)?;
                    b.subscribe_every(&friend).map_err(text)?;
                }
                i.bump();
                i.wake.notify_one();
                Value::Null
            }
            Command::SetSub { friend, calendar, color, visible } => {
                crate::Category { id: calendar.clone(), name: "구독".into(), color: color.clone(), visible }.check().map_err(text)?;
                i.edit("UPDATE subs SET color = ?3, visible = ?4 WHERE friend = ?1 AND calendar = ?2", params![friend, calendar, color, visible])?
            }
            Command::Seen => {
                let b = lock(&i.book);
                for (id, f) in &b.feeds {
                    let known: Vec<_> = f.calendars.iter().map(|c| &c.id).collect();
                    b.db.execute("UPDATE friends SET known = ?2 WHERE id = ?1", params![id, json!(known).to_string()]).map_err(text)?;
                }
                Value::Null
            }
            Command::Sync => {
                i.wake.notify_one();
                Value::Null
            }
            Command::Copy { owner, id, date, category_id } => {
                let input = {
                    let b = lock(&i.book);
                    let found = b.feeds.get(&owner).and_then(|f| f.events.iter().find(|s| format!("{owner}/{}", s.event.id) == id));
                    let found = found.ok_or("일정을 찾을 수 없습니다. 친구가 바꾸거나 지웠습니다")?;
                    let mut input = seen(found, occurrence(&found.event, date), &owner, "", "").item.input;
                    input.category_id = category_id;
                    input.rrule = None;
                    input.repeat_until = None;
                    input
                };
                let hashes = images::hashes(&input.body).collect();
                let mut store = lock(&i.store);
                let store = store.as_mut().map_err(|e| e.clone())?;
                images::copy_missing(&hashes, &image_dir(&i.dir), &store.image_dir()).map_err(text)?;
                json!(store.create_event(input).map_err(text)?)
            }
        })
    }
}

fn host() -> String {
    gethostname::gethostname().to_string_lossy().into_owned()
}
// ---------- 구독하는 쪽 ----------

#[derive(Serialize, Deserialize)]
struct Pair {
    name: String,
    host: String,
    port: u16,
    /// 요청한 PC의 인증서 지문. 상대가 이쪽으로 접속할 때 확인한다
    fingerprint: String,
    /// 요청한 쪽이 상대에게 접속할 때 쓸 토큰의 해시
    token_hash: String,
    /// 상대가 이쪽으로 접속할 때 쓸 토큰의 해시
    back_hash: String,
    commit: String,
}
#[derive(Serialize, Deserialize)]
struct Paired {
    id: String,
    nonce: String,
}
#[derive(Serialize, Deserialize)]
struct Reveal {
    id: String,
    nonce: String,
    back: String,
}
#[derive(Serialize, Deserialize)]
struct Hello {
    name: String,
    host: String,
}

const COLORS: [&str; 6] = ["#0e7490", "#b45309", "#7c3aed", "#be185d", "#4d7c0f", "#1d4ed8"];

/// 동기화할 친구
struct Target {
    id: String,
    addr: String,
    host: String,
    fingerprint: String,
    token: String,
    tag: String,
    /// 상대가 아직 번호를 확인하지 않았다
    waiting: bool,
    /// 구독한 카테고리
    want: String,
}

const OTHER: &str = "두 PC의 앱 버전이 다릅니다. 모두 새 버전으로 바꾸세요";
fn status(s: u16) -> Out<()> {
    match s {
        200 => Ok(()),
        404 => Err(OTHER.into()),
        429 => Err(Fail::Busy.text().into()),
        _ => Err(Fail::Protocol.text().into()),
    }
}

impl Inner {
    fn bump(&self) {
        self.rev.fetch_add(1, Ordering::Relaxed);
    }
    fn edit(&self, sql: &str, with: impl rusqlite::Params) -> Out<Value> {
        lock(&self.book).db.execute(sql, with).map_err(text)?;
        self.bump();
        Ok(Value::Null)
    }

    async fn request(&self, addr: &str) -> Out<Value> {
        let say = |f: Fail| f.text().to_string();
        let to = net::resolve(addr).await.map_err(say)?;
        let (token, back, nonce) = (secret(), secret(), secret());
        // 요청 받기를 꺼 두었어도 나중에 켜면 이어지도록 포트를 알려 둔다
        let (name, port) = { let b = lock(&self.book); (b.name(), b.port()) };
        let me = Pair {
            name, port, host: host(), fingerprint: self.id.fingerprint(),
            token_hash: sha(token.as_bytes()), back_hash: sha(back.as_bytes()), commit: sha(nonce.as_bytes()),
        };
        let ask = |path, json, pinned| Ask { path, json: Some(json), token: None, pinned, max: 8 * 1024 };
        let res = net::send(to, ask("/v2/pair", serde_json::to_vec(&me).map_err(text)?, None)).await.map_err(say)?;
        let fingerprint = res.fingerprint;
        if fingerprint == me.fingerprint {
            return Err("이 PC의 주소입니다. 친구의 IP나 PC 이름을 입력하세요".into());
        }
        status(res.status)?;
        let known = lock(&self.book)
            .db
            .query_row("SELECT ok FROM friends WHERE fingerprint = ?1 AND ended = 0 ORDER BY ok DESC", [&fingerprint], |r| r.get::<_, bool>(0))
            .optional()
            .map_err(text)?;
        if let Some(ok) = known {
            return Err(if ok { "이미 추가한 친구입니다" } else { "이미 요청이 있습니다. 아래에서 번호를 확인하세요" }.into());
        }
        let paired: Paired = serde_json::from_slice(&res.body).map_err(|_| say(Fail::Protocol))?;
        let code = code(&me, &fingerprint, &nonce, &paired.nonce);
        let second = serde_json::to_vec(&Reveal { id: paired.id, nonce, back }).map_err(text)?;
        let res = net::send(to, ask("/v2/reveal", second, Some(&fingerprint))).await.map_err(say)?;
        status(res.status)?;
        let hello: Hello = serde_json::from_slice(&res.body).map_err(|_| say(Fail::Protocol))?;
        let id = lock(&self.book)
            .add(&New { name: &hello.name, addr: to.to_string(), host: format!("{}:{}", hello.host.trim(), to.port()), fingerprint: &fingerprint, token: &token, their_hash: &me.back_hash, code: &code, asked: false })
            .map_err(text)?;
        Ok(json!({ "id": id, "code": code, "name": clean(&hello.name) }))
    }

    fn targets(&self) -> Vec<Target> {
        let b = lock(&self.book);
        let read = || -> rusqlite::Result<Vec<Target>> {
            b.db.prepare_cached(
                "SELECT id, addr, host, fingerprint, token, coalesce(tag, ''), linked = 0,
                   coalesce((SELECT group_concat(calendar, ',') FROM (SELECT calendar FROM subs WHERE friend = f.id ORDER BY calendar)), '')
                 FROM friends f WHERE ok = 1 AND ended = 0")?
                .query_map([], |r| Ok(Target { id: r.get(0)?, addr: r.get(1)?, host: r.get(2)?, fingerprint: r.get(3)?, token: r.get(4)?, tag: r.get(5)?, waiting: r.get(6)?, want: r.get(7)? }))?
                .collect()
        };
        read().unwrap_or_default()
    }

    /// 마지막으로 연결된 주소로 해 보고, 안 되면 PC 이름으로 다시 찾는다.
    async fn fetch(&self, t: &Target, path: &str, max: usize) -> std::result::Result<(net::Response, SocketAddr), Fail> {
        let ask = || Ask { path, json: None, token: Some(&t.token), pinned: Some(&t.fingerprint), max };
        let mut why = Fail::Name;
        let mut tried = HashSet::new();
        for place in [&t.addr, &t.host] {
            let Ok(to) = net::resolve(place).await else { continue };
            if !tried.insert(to) {
                continue;
            }
            match net::send(to, ask()).await {
                Ok(res) => return Ok((res, to)),
                Err(f) if tried.len() == 1 => why = f,
                Err(_) => {}
            }
        }
        Err(why)
    }

    async fn sync(&self, t: &Target) -> Out<()> {
        let (res, addr) = self.fetch(t, &format!("/v2/feed?tag={}&ids={}", t.tag, t.want), MAX_FEED).await.map_err(|f| f.text().to_string())?;
        let done = || -> Out<()> {
            let sql = "UPDATE friends SET addr = ?2, synced_at = ?3, error = NULL, linked = 1 WHERE id = ?1";
            lock(&self.book).db.execute(sql, params![t.id, addr.to_string(), now()]).map_err(text)?;
            Ok(())
        };
        match res.status {
            304 => done()?,
            202 => {
                // 아직 번호를 확인하지 않았다. 연결된 적이 있는 것으로 보이지 않게 시각은 남기지 않는다
                lock(&self.book).db.execute("UPDATE friends SET error = NULL WHERE id = ?1", [&t.id]).map_err(text)?;
            }
            // 친구를 끊었다. 받은 사본도 지운다
            403 => {
                {
                    let mut b = lock(&self.book);
                    b.db.execute("UPDATE friends SET ended = 1, feed = NULL, tag = NULL, error = NULL WHERE id = ?1", [&t.id]).map_err(text)?;
                    b.db.execute("DELETE FROM subs WHERE friend = ?1", [&t.id]).map_err(text)?;
                    b.feeds.remove(&t.id);
                }
                self.sweep_images();
                self.bump();
            }
            200 => {
                let tag = sha(&res.body);
                let feed: Feed = serde_json::from_slice(&res.body).map_err(|_| OTHER)?;
                if feed.v != VERSION {
                    return Err(OTHER.into());
                }
                let feed = sane(feed);
                self.fetch_images(t, &feed).await;
                {
                    let mut b = lock(&self.book);
                    // 더 이상 공개하지 않는 카테고리는 구독도 끝난다. 다시 공개하면 새로 고른다
                    for gone in b.subs(&t.id).map_err(text)?.keys().filter(|c| !feed.calendars.iter().any(|k| k.id == **c)) {
                        b.db.execute("DELETE FROM subs WHERE friend = ?1 AND calendar = ?2", [&t.id, gone]).map_err(text)?;
                    }
                    if !b.keep(&t.id, feed, Some(&tag)).map_err(text)? {
                        return Ok(());
                    }
                    // 새로 구독한 것의 일정은 아직 받지 않았으므로 바로 다시 받는다
                    if b.subscribe_every(&t.id).map_err(text)? {
                        self.wake.notify_one();
                    }
                }
                done()?;
                self.sweep_images();
                self.bump();
            }
            s => return status(s),
        }
        Ok(())
    }

    /// 아직 없는 이미지를 받는다. 받지 못한 것은 다음에 내용이 바뀔 때 다시 해 본다.
    async fn fetch_images(&self, t: &Target, feed: &Feed) {
        let dir = image_dir(&self.dir);
        let want: HashSet<String> = feed.events.iter().flat_map(|s| images::hashes(&s.event.input.body)).filter(|h| !dir.join(h).exists()).collect();
        for hash in want {
            let Ok((res, _)) = self.fetch(t, &format!("/v2/assets/{hash}"), MAX_IMAGE).await else { return };
            // 이름과 내용이 다르거나 이미지가 아니면 버린다
            if res.status == 200 && sha(&res.body) == hash && images::mime(&res.body).is_some() {
                let _ = images::write(&dir, &hash, &res.body);
            }
        }
    }

    /// 받은 일정 어디에서도 쓰지 않는 이미지를 지운다.
    fn sweep_images(&self) {
        let used: HashSet<String> = lock(&self.book).feeds.values().flat_map(|f| &f.events).flat_map(|s| images::hashes(&s.event.input.body)).collect();
        let dir = image_dir(&self.dir);
        for (hash, seen) in images::list(&dir) {
            // 방금 받은 것은 곧 쓰일 수 있다
            if !used.contains(&hash) && seen.elapsed().is_ok_and(|a| a > PAIR_TIME) {
                let _ = fs::remove_file(dir.join(hash));
            }
        }
    }

    fn search(&self, q: &str) -> Result<Vec<search::Found<Seen>>> {
        let words = search::words(q);
        let b = lock(&self.book);
        let (now, mut out) = (Local::now().naive_local(), vec![]);
        if words.is_empty() {
            return Ok(out);
        }
        for (s, owner, name, category) in b.shown()? {
            let i = &s.event.input;
            let head = format!("{} {} {category} {name}", i.title, i.location);
            let Some(snippet) = search::matches(&words, &head, &i.body) else { continue };
            if let Ok(Some(o)) = search::nearest(&s.event, &s.skip, now.date()) {
                out.push(search::Found { item: seen(s, o, &owner, &name, &category), snippet });
            }
        }
        out.sort_by_key(|f| (f.item.item.input.start - now).abs());
        out.truncate(40);
        Ok(out)
    }
}

async fn keep_syncing(inner: Arc<Inner>) {
    let mut plan: HashMap<String, (Instant, u32)> = HashMap::new();
    loop {
        let targets = inner.targets();
        plan.retain(|id, _| targets.iter().any(|t| t.id == *id));
        for t in targets {
            let (at, fails) = plan.get(&t.id).copied().unwrap_or((Instant::now(), 0));
            if at > Instant::now() {
                continue;
            }
            let next = match inner.sync(&t).await {
                Ok(()) => (Instant::now() + if t.waiting { SYNC_WAITING } else { SYNC }, 0),
                Err(why) => {
                    let changed = lock(&inner.book).db.execute("UPDATE friends SET error = ?2 WHERE id = ?1 AND error IS NOT ?2", [&t.id, &why]).unwrap_or(0);
                    if changed > 0 {
                        inner.bump();
                    }
                    (Instant::now() + (SYNC * 2u32.pow(fails.min(4))).min(SYNC_MAX), fails + 1)
                }
            };
            plan.insert(t.id, next);
        }
        // 부르면 모두 바로 다시 해 본다
        if tokio::time::timeout(Duration::from_secs(2), inner.wake.notified()).await.is_ok() {
            plan.clear();
        }
    }
}

// ---------- 공유하는 쪽 ----------

type Ctx = State<Arc<Inner>>;

async fn pair(ConnectInfo(from): ConnectInfo<SocketAddr>, State(i): Ctx, Json(p): Json<Pair>) -> std::result::Result<Json<Paired>, StatusCode> {
    let hash = |s: &str| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit());
    if ![&p.token_hash, &p.back_hash, &p.fingerprint, &p.commit].into_iter().all(|s| hash(s)) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut open = lock(&i.pairing);
    // 한 PC에서는 한 번에 하나만 받는다
    open.retain(|_, o| o.at.elapsed() < PAIR_TIME && o.ip != from.ip());
    if open.len() >= PAIR_MAX {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let (id, nonce) = (secret(), secret());
    open.insert(id.clone(), Pairing { ip: from.ip(), asker: p, nonce_b: nonce.clone(), at: Instant::now() });
    Ok(Json(Paired { id, nonce }))
}

async fn reveal(ConnectInfo(from): ConnectInfo<SocketAddr>, State(i): Ctx, Json(r): Json<Reveal>) -> std::result::Result<Json<Hello>, StatusCode> {
    let p = lock(&i.pairing)
        .remove(&r.id)
        .filter(|p| p.ip == from.ip() && sha(r.nonce.as_bytes()) == p.asker.commit && sha(r.back.as_bytes()) == p.asker.back_hash)
        .ok_or(StatusCode::BAD_REQUEST)?;
    let a = &p.asker;
    let code = code(a, &i.id.fingerprint(), &r.nonce, &p.nonce_b);
    let hello = {
        let b = lock(&i.book);
        let save = || -> Result<bool> {
            // 같은 PC에서 다시 요청하면 앞의 요청을 대신한다
            b.db.execute("DELETE FROM friends WHERE ok = 0 AND (asked_at < ?1 OR asked = 1 AND addr LIKE ?2 || ':%')", params![now() - WAITING_DAYS * 86400, p.ip.to_string()])?;
            if b.db.query_row("SELECT count(*) FROM friends WHERE ok = 0", [], |r| r.get::<_, i64>(0))? >= MAX_WAITING {
                return Ok(false);
            }
            let host: String = a.host.chars().filter(|c| c.is_alphanumeric() || "-_.".contains(*c)).take(253).collect();
            b.add(&New { name: &a.name, addr: SocketAddr::new(p.ip, a.port).to_string(), host: format!("{host}:{}", a.port), fingerprint: &a.fingerprint, token: &r.back, their_hash: &a.token_hash, code: &code, asked: true })?;
            Ok(true)
        };
        match save() {
            Ok(true) => Hello { name: b.name(), host: host() },
            Ok(false) => return Err(StatusCode::TOO_MANY_REQUESTS),
            Err(_) => return Err(StatusCode::INTERNAL_SERVER_ERROR),
        }
    };
    i.bump();
    let mut told = lock(&i.told);
    if told.is_none_or(|t| t.elapsed() > TELL_EVERY) {
        *told = Some(Instant::now());
        (i.on_request)(clean(&a.name));
    }
    Ok(Json(hello))
}

fn token(headers: &HeaderMap) -> Option<&str> {
    headers.get("authorization")?.to_str().ok()?.strip_prefix("Bearer ")
}

impl Inner {
    /// 토큰의 주인이 볼 수 있는 내용. 볼 수 없으면 응답할 상태를 돌려준다.
    fn visible(&self, headers: &HeaderMap, from: IpAddr, want: Option<&HashSet<&str>>) -> std::result::Result<Feed, StatusCode> {
        let broken = |_| StatusCode::INTERNAL_SERVER_ERROR;
        let (grants, met) = {
            let b = lock(&self.book);
            let (id, ok, linked) = token(headers).and_then(|t| b.friend(t)).ok_or(StatusCode::FORBIDDEN)?;
            if !ok {
                return Err(StatusCode::ACCEPTED);
            }
            // 상대는 번호를 확인한 뒤에만 접속하므로 서로 확인한 것이다. 포트는 그대로 두고 IP만 바꾼다
            b.db.execute("UPDATE friends SET seen_at = ?2, linked = 1, addr = ?3 || substr(addr, instr(addr, ':')) WHERE id = ?1", params![id, now(), from.to_string()]).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            (b.grants(&id).map_err(broken)?, !linked)
        };
        if met {
            self.bump();
        }
        let store = lock(&self.store);
        feed(store.as_ref().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?, &grants, want).map_err(broken)
    }
}

#[derive(Deserialize)]
struct Tag {
    #[serde(default)]
    tag: String,
    /// 구독한 카테고리의 ID를 쉼표로 이은 것
    #[serde(default)]
    ids: String,
}

async fn send_feed(ConnectInfo(from): ConnectInfo<SocketAddr>, State(i): Ctx, headers: HeaderMap, Query(q): Query<Tag>) -> Response {
    let want = q.ids.split(',').collect();
    let body = match i.visible(&headers, from.ip(), Some(&want)).map(|f| serde_json::to_vec(&f)) {
        Ok(Ok(body)) => body,
        Ok(Err(_)) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        Err(s) => return s.into_response(),
    };
    if sha(&body) == q.tag { StatusCode::NOT_MODIFIED.into_response() } else { Body::from(body).into_response() }
}

/// 전체 공개한 일정의 본문에 들어 있는 이미지만 준다.
async fn send_image(ConnectInfo(from): ConnectInfo<SocketAddr>, State(i): Ctx, headers: HeaderMap, UrlPath(hash): UrlPath<String>) -> Response {
    let feed = match i.visible(&headers, from.ip(), None) {
        Ok(f) => f,
        Err(s) => return s.into_response(),
    };
    if !feed.events.iter().any(|s| images::hashes(&s.event.input.body).any(|h| h == hash)) {
        return StatusCode::NOT_FOUND.into_response();
    }
    match images::load(&i.dir.join(images::DIR), &hash) {
        Some((bytes, _)) => Body::from(bytes).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}
