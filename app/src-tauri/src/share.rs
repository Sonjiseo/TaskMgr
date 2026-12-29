//! 동료와 일정을 공유한다. 보기 전용이며, 숨길 내용은 보내는 쪽에서 뺀다.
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

const VERSION: u32 = 1;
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

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS viewers(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, active INTEGER NOT NULL,
  code TEXT NOT NULL, addr TEXT NOT NULL, asked_at INTEGER NOT NULL, seen_at INTEGER);
CREATE TABLE IF NOT EXISTS grants(
  viewer TEXT NOT NULL REFERENCES viewers(id) ON DELETE CASCADE, category TEXT NOT NULL, level TEXT NOT NULL,
  PRIMARY KEY(viewer, category));
CREATE TABLE IF NOT EXISTS sources(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, color TEXT NOT NULL, visible INTEGER NOT NULL,
  addr TEXT NOT NULL, host TEXT NOT NULL, fingerprint TEXT NOT NULL, token TEXT NOT NULL,
  state TEXT NOT NULL, code TEXT NOT NULL, tag TEXT, synced_at INTEGER, error TEXT, feed TEXT);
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

pub type Grants = HashMap<String, Level>;

/// 상대에게 보내는 일정 하나
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Sent {
    #[serde(flatten)]
    pub event: Event,
    /// 시간만 보낼 때는 비어 있다
    #[serde(default)]
    pub category: String,
    /// 반복 일정에서 빠진 날
    #[serde(default)]
    pub skip: Vec<NaiveDate>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Feed {
    pub v: u32,
    pub name: String,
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
    /// 동료에게 구독을 요청한다
    Request { addr: String },
    /// 요청을 승인하거나 공개 수준을 바꾼다
    Allow { id: String, grants: Grants },
    RemoveViewer { id: String },
    SetSource { id: String, name: String, color: String, visible: bool },
    RemoveSource { id: String },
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
fn code(fingerprint: &str, token_hash: &str, nonce_a: &str, nonce_b: &str) -> String {
    let hash = sha([fingerprint, token_hash, nonce_a, nonce_b].join("|").as_bytes());
    format!("{:06}", u64::from_str_radix(&hash[..15], 16).unwrap_or(0) % 1_000_000)
}

/// 상대에게 보낼 내용. 볼 수 없는 것은 여기서 모두 뺀다.
pub fn feed(store: &Store, name: &str, grants: &Grants) -> Result<Feed> {
    let since = (Local::now().date_naive() - chrono::Duration::days(PAST_DAYS)).to_string();
    let names: HashMap<_, _> = store.categories()?.into_iter().map(|c| (c.id, c.name)).collect();
    let mut events = vec![];
    for mut event in db::events(&store.db, "private = 0 AND (rrule IS NULL AND end > ?1 OR rrule IS NOT NULL AND coalesce(repeat_until, '9') > ?1)", [since])? {
        let Some(level) = grants.get(&event.input.category_id) else { continue };
        let category = if *level == Level::Busy { String::new() } else { names.get(&event.input.category_id).cloned().unwrap_or_default() };
        let skip = if event.input.rrule.is_some() { db::exdates(&store.db, &event.id)? } else { vec![] };
        let i = event.input;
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
        events.push(Sent { event, category, skip });
    }
    // 내용이 같으면 항상 같은 글자가 되어야 바뀌었는지 알 수 있다
    events.sort_by(|a, b| a.event.id.cmp(&b.event.id));
    Ok(Feed { v: VERSION, name: name.into(), events })
}

/// 받은 내용은 믿을 수 없으므로 화면에서 문제가 될 만한 것을 뺀다.
fn sane(mut feed: Feed) -> Feed {
    let years = NaiveDate::from_ymd_opt(1990, 1, 1).expect("날짜")..NaiveDate::from_ymd_opt(2200, 1, 1).expect("날짜");
    feed.events.retain(|s| {
        let i = &s.event.input;
        let freq = |r: &String| ["FREQ=DAILY", "FREQ=WEEKLY", "FREQ=MONTHLY", "FREQ=YEARLY"].iter().any(|f| r.starts_with(f)) && r.len() < 200 && !r.contains("BYHOUR") && !r.contains("BYMINUTE") && !r.contains("BYSECOND");
        i.check().is_ok() && years.contains(&i.start.date()) && years.contains(&i.end.date()) && i.rrule.as_ref().is_none_or(freq)
    });
    feed.events.truncate(20_000);
    feed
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
        db.execute_batch(SCHEMA)?;
        let feeds = db
            .prepare("SELECT id, feed FROM sources WHERE feed IS NOT NULL")?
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
    fn grants(&self, viewer: &str) -> Result<Grants> {
        let mut st = self.db.prepare_cached("SELECT category, level FROM grants WHERE viewer = ?1")?;
        let rows = st.query_map([viewer], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows.into_iter().filter_map(|(c, l)| Some((c, serde_json::from_value(json!(l)).ok()?))).collect())
    }
    /// 토큰의 주인. (ID, 승인했는지)
    fn viewer(&self, token: &str) -> Option<(String, bool)> {
        self.db
            .query_row("SELECT id, active FROM viewers WHERE token_hash = ?1", [sha(token.as_bytes())], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .ok()
            .flatten()
    }
    fn viewers(&self) -> Result<Vec<Value>> {
        let mut st = self.db.prepare_cached("SELECT id, name, active, code, addr, asked_at, seen_at FROM viewers ORDER BY active, name, rowid")?;
        let mut rows = st
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, json!({
                    "id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "active": r.get::<_, bool>(2)?, "code": r.get::<_, String>(3)?,
                    "addr": r.get::<_, String>(4)?, "asked_at": r.get::<_, i64>(5)?, "seen_at": r.get::<_, Option<i64>>(6)?,
                })))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for (id, v) in &mut rows {
            v["grants"] = json!(self.grants(id)?);
        }
        Ok(rows.into_iter().map(|(_, v)| v).collect())
    }
    fn sources(&self) -> Result<Vec<Value>> {
        let mut st = self.db.prepare_cached("SELECT id, name, color, visible, addr, state, code, synced_at, error FROM sources ORDER BY name, rowid")?;
        let rows = st.query_map([], |r| {
            let id: String = r.get(0)?;
            let count = self.feeds.get(&id).map_or(0, |f| f.events.len());
            Ok(json!({
                "id": id, "name": r.get::<_, String>(1)?, "color": r.get::<_, String>(2)?, "visible": r.get::<_, bool>(3)?, "addr": r.get::<_, String>(4)?,
                "state": r.get::<_, String>(5)?, "code": r.get::<_, String>(6)?, "synced_at": r.get::<_, Option<i64>>(7)?, "error": r.get::<_, Option<String>>(8)?, "count": count,
            }))
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }
    fn names(&self) -> Result<Vec<(String, String)>> {
        let mut st = self.db.prepare_cached("SELECT id, name FROM sources WHERE visible = 1 ORDER BY rowid")?;
        let rows = st.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        Ok(rows)
    }
    fn events(&self, from: NaiveDate, to: NaiveDate) -> Result<Vec<Seen>> {
        let (from, to) = (from.and_time(Default::default()), to.and_time(Default::default()));
        let mut out = vec![];
        for (owner, owner_name) in self.names()? {
            for s in self.feeds.get(&owner).into_iter().flat_map(|f| &f.events) {
                // 읽을 수 없는 반복 규칙 하나 때문에 나머지까지 보이지 않으면 안 된다
                for at in repeat::starts(&s.event, from, to).unwrap_or_default() {
                    if !s.skip.contains(&at.date()) {
                        out.push(seen(s, occurrence(&s.event, at.date()), &owner, &owner_name));
                    }
                }
            }
        }
        Ok(out)
    }
}

fn seen(s: &Sent, mut item: Occurrence, owner: &str, owner_name: &str) -> Seen {
    if item.input.title.is_empty() {
        item.input.title = "일정 있음".into();
    }
    item.input.category_id = format!("src:{owner}");
    // 주인이 다르면 ID가 같아도 다른 일정이다
    item.id = format!("{owner}/{}", s.event.id);
    Seen { item, owner: owner.into(), owner_name: owner_name.into(), category: s.category.clone() }
}

/// 첫 요청과 공개 사이의 연결
struct Pairing {
    ip: IpAddr,
    port: u16,
    name: String,
    token_hash: String,
    commit: String,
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
    /// `on_request`: 동료가 구독을 요청했을 때 이름과 함께 부른다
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
                    .route("/v1/pair", post(pair))
                    .route("/v1/reveal", post(reveal))
                    .route("/v1/feed", get(send_feed))
                    .route("/v1/assets/{hash}", get(send_image))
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
                    "rev": i.rev.load(Ordering::Relaxed), "on": b.on(), "port": b.port(), "name": b.name(), "host": host(),
                    "addrs": addrs(), "trouble": *lock(&i.trouble), "viewers": b.viewers().map_err(text)?, "sources": b.sources().map_err(text)?,
                })
            }
            Command::Events { from, to } => json!(lock(&i.book).events(from, to).map_err(text)?),
            Command::Search { q } => json!(i.search(&q).map_err(text)?),
            Command::Setup { on, port, name } => {
                if on && name.trim().is_empty() {
                    return Err("동료에게 보일 이름을 입력하세요".into());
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
                    return Err("동료에게 보일 내 이름을 먼저 입력하세요".into());
                }
                let (send, wait) = std::sync::mpsc::channel();
                let inner = i.clone();
                self.rt.spawn(async move { send.send(inner.request(&addr).await) });
                let out = wait.recv().map_err(|_| "요청을 보내지 못했습니다".to_string())??;
                i.bump();
                i.wake.notify_one();
                out
            }
            Command::Allow { id, grants } => {
                let mut b = lock(&i.book);
                let done = (|| -> Result<()> {
                    let tx = b.db.transaction()?;
                    if tx.execute("UPDATE viewers SET active = 1 WHERE id = ?1", [&id])? == 0 {
                        return Err(Error::invalid("없어진 요청입니다"));
                    }
                    tx.execute("DELETE FROM grants WHERE viewer = ?1", [&id])?;
                    for (category, level) in &grants {
                        tx.execute("INSERT INTO grants VALUES (?1, ?2, ?3)", params![id, category, json!(level).as_str()])?;
                    }
                    Ok(tx.commit()?)
                })();
                done.map_err(text)?;
                i.bump();
                Value::Null
            }
            Command::RemoveViewer { id } => {
                lock(&i.book).db.execute("DELETE FROM viewers WHERE id = ?1", [&id]).map_err(text)?;
                i.bump();
                Value::Null
            }
            Command::SetSource { id, name, color, visible } => {
                crate::Category { id: id.clone(), name: name.clone(), color: color.clone(), visible }.check().map_err(text)?;
                lock(&i.book).db.execute("UPDATE sources SET name = ?2, color = ?3, visible = ?4 WHERE id = ?1", params![id, clean(&name), color, visible]).map_err(text)?;
                i.bump();
                Value::Null
            }
            Command::RemoveSource { id } => {
                {
                    let mut b = lock(&i.book);
                    b.db.execute("DELETE FROM sources WHERE id = ?1", [&id]).map_err(text)?;
                    b.feeds.remove(&id);
                }
                i.sweep_images();
                i.bump();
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
                    let found = found.ok_or("일정을 찾을 수 없습니다. 동료가 바꾸거나 지웠습니다")?;
                    let mut input = seen(found, occurrence(&found.event, date), &owner, "").item.input;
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
/// 동료에게 알려 줄 이 PC의 주소
fn addrs() -> Vec<String> {
    let mut all: Vec<_> = local_ip_address::list_afinet_netifas()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|(_, ip)| match ip {
            IpAddr::V4(v) if !v.is_loopback() && !v.is_link_local() => Some(v.to_string()),
            _ => None,
        })
        .collect();
    // 실제로 밖에 나갈 때 쓰는 주소를 맨 앞에 둔다
    let main = local_ip_address::local_ip().map(|ip| ip.to_string()).unwrap_or_default();
    all.sort_by_key(|a| *a != main);
    all.dedup();
    all
}

// ---------- 구독하는 쪽 ----------

#[derive(Serialize, Deserialize)]
struct Pair {
    name: String,
    port: u16,
    token_hash: String,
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
}
#[derive(Serialize, Deserialize)]
struct Hello {
    name: String,
    host: String,
}

const COLORS: [&str; 6] = ["#0e7490", "#b45309", "#7c3aed", "#be185d", "#4d7c0f", "#1d4ed8"];

/// 동기화할 상대
struct Target {
    id: String,
    addr: String,
    host: String,
    fingerprint: String,
    token: String,
    tag: String,
    waiting: bool,
}

fn status(s: u16) -> Out<()> {
    match s {
        200 => Ok(()),
        429 => Err(Fail::Busy.text().into()),
        _ => Err(Fail::Protocol.text().into()),
    }
}

impl Inner {
    fn bump(&self) {
        self.rev.fetch_add(1, Ordering::Relaxed);
    }

    async fn request(&self, addr: &str) -> Out<Value> {
        let say = |f: Fail| f.text().to_string();
        let to = net::resolve(addr).await.map_err(say)?;
        let (token, nonce) = (secret(), secret());
        let (name, port) = { let b = lock(&self.book); (b.name(), if b.on() { b.port() } else { 0 }) };
        let token_hash = sha(token.as_bytes());
        let ask = |path, json, pinned| Ask { path, json: Some(json), token: None, pinned, max: 8 * 1024 };
        let first = serde_json::to_vec(&Pair { name, port, token_hash: token_hash.clone(), commit: sha(nonce.as_bytes()) }).map_err(text)?;
        let res = net::send(to, ask("/v1/pair", first, None)).await.map_err(say)?;
        status(res.status)?;
        let fingerprint = res.fingerprint;
        if fingerprint == self.id.fingerprint() {
            return Err("이 PC의 주소입니다. 동료의 IP나 PC 이름을 입력하세요".into());
        }
        if lock(&self.book).db.query_row("SELECT count(*) FROM sources WHERE fingerprint = ?1 AND state <> 'ended'", [&fingerprint], |r| r.get::<_, i64>(0)).map_err(text)? > 0 {
            return Err("이미 추가한 동료입니다".into());
        }
        let paired: Paired = serde_json::from_slice(&res.body).map_err(|_| say(Fail::Protocol))?;
        let code = code(&fingerprint, &token_hash, &nonce, &paired.nonce);
        let second = serde_json::to_vec(&Reveal { id: paired.id, nonce }).map_err(text)?;
        let res = net::send(to, ask("/v1/reveal", second, Some(&fingerprint))).await.map_err(say)?;
        status(res.status)?;
        let hello: Hello = serde_json::from_slice(&res.body).map_err(|_| say(Fail::Protocol))?;

        let id = uuid::Uuid::new_v4().simple().to_string();
        let b = lock(&self.book);
        // 공유가 끝난 동료를 다시 추가하면 예전 줄을 대신한다
        b.db.execute("DELETE FROM sources WHERE fingerprint = ?1", [&fingerprint]).map_err(text)?;
        let n = b.db.query_row("SELECT count(*) FROM sources", [], |r| r.get::<_, i64>(0)).map_err(text)?;
        b.db.execute(
            "INSERT INTO sources(id, name, color, visible, addr, host, fingerprint, token, state, code) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7, 'waiting', ?8)",
            params![id, clean(&hello.name), COLORS[n as usize % COLORS.len()], to.to_string(), format!("{}:{}", hello.host.trim(), to.port()), fingerprint, token, code],
        )
        .map_err(text)?;
        Ok(json!({ "id": id, "code": code, "name": clean(&hello.name) }))
    }

    fn targets(&self) -> Vec<Target> {
        let b = lock(&self.book);
        let read = || -> rusqlite::Result<Vec<Target>> {
            b.db.prepare_cached("SELECT id, addr, host, fingerprint, token, coalesce(tag, ''), state = 'waiting' FROM sources WHERE state <> 'ended'")?
                .query_map([], |r| Ok(Target { id: r.get(0)?, addr: r.get(1)?, host: r.get(2)?, fingerprint: r.get(3)?, token: r.get(4)?, tag: r.get(5)?, waiting: r.get(6)? }))?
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
        let (res, addr) = self.fetch(t, &format!("/v1/feed?tag={}", t.tag), MAX_FEED).await.map_err(|f| f.text().to_string())?;
        let done = |set: &str| -> Out<()> {
            let sql = format!("UPDATE sources SET addr = ?2, synced_at = ?3, error = NULL{set} WHERE id = ?1");
            lock(&self.book).db.execute(&sql, params![t.id, addr.to_string(), now()]).map_err(text)?;
            Ok(())
        };
        match res.status {
            304 => done("")?,
            202 => {
                // 아직 승인하지 않았다. 연결된 적이 있는 것으로 보이지 않게 시각은 남기지 않는다
                lock(&self.book).db.execute("UPDATE sources SET error = NULL WHERE id = ?1", [&t.id]).map_err(text)?;
            }
            // 구독을 끊었다. 받은 사본도 지운다
            403 => {
                {
                    let mut b = lock(&self.book);
                    b.db.execute("UPDATE sources SET state = 'ended', feed = NULL, tag = NULL, error = NULL WHERE id = ?1", [&t.id]).map_err(text)?;
                    b.feeds.remove(&t.id);
                }
                self.sweep_images();
                self.bump();
            }
            200 => {
                let tag = sha(&res.body);
                let feed: Feed = serde_json::from_slice(&res.body).map_err(|_| "상대의 앱이 더 새 버전입니다. 이 앱을 새 버전으로 바꾸세요")?;
                if feed.v > VERSION {
                    return Err("상대의 앱이 더 새 버전입니다. 이 앱을 새 버전으로 바꾸세요".into());
                }
                let feed = Arc::new(sane(feed));
                let whole = serde_json::to_string(&*feed).map_err(text)?;
                self.fetch_images(t, &feed).await;
                {
                    let mut b = lock(&self.book);
                    let n = b.db.execute("UPDATE sources SET feed = ?2, tag = ?3, state = 'active' WHERE id = ?1", params![t.id, whole, tag]).map_err(text)?;
                    // 받는 동안 사용자가 지운 동료면 되살리지 않는다
                    if n == 0 {
                        return Ok(());
                    }
                    b.feeds.insert(t.id.clone(), feed);
                }
                done("")?;
                self.sweep_images();
                self.bump();
            }
            _ => return Err(Fail::Protocol.text().into()),
        }
        Ok(())
    }

    /// 아직 없는 이미지를 받는다. 받지 못한 것은 다음에 내용이 바뀔 때 다시 해 본다.
    async fn fetch_images(&self, t: &Target, feed: &Feed) {
        let dir = image_dir(&self.dir);
        let want: HashSet<String> = feed.events.iter().flat_map(|s| images::hashes(&s.event.input.body)).filter(|h| !dir.join(h).exists()).collect();
        for hash in want {
            let Ok((res, _)) = self.fetch(t, &format!("/v1/assets/{hash}"), MAX_IMAGE).await else { return };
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
        for (owner, name) in b.names()? {
            for s in b.feeds.get(&owner).into_iter().flat_map(|f| &f.events) {
                let i = &s.event.input;
                let head = format!("{} {} {} {name}", i.title, i.location, s.category);
                let Some(snippet) = search::matches(&words, &head, &i.body) else { continue };
                if let Ok(Some(o)) = search::nearest(&s.event, &s.skip, now.date()) {
                    out.push(search::Found { item: seen(s, o, &owner, &name), snippet });
                }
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
                    let changed = lock(&inner.book).db.execute("UPDATE sources SET error = ?2 WHERE id = ?1 AND error IS NOT ?2", [&t.id, &why]).unwrap_or(0);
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
    if !hash(&p.token_hash) || !hash(&p.commit) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut open = lock(&i.pairing);
    // 한 PC에서는 한 번에 하나만 받는다
    open.retain(|_, o| o.at.elapsed() < PAIR_TIME && o.ip != from.ip());
    if open.len() >= PAIR_MAX {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let (id, nonce) = (secret(), secret());
    open.insert(id.clone(), Pairing { ip: from.ip(), port: p.port, name: clean(&p.name), token_hash: p.token_hash, commit: p.commit, nonce_b: nonce.clone(), at: Instant::now() });
    Ok(Json(Paired { id, nonce }))
}

async fn reveal(ConnectInfo(from): ConnectInfo<SocketAddr>, State(i): Ctx, Json(r): Json<Reveal>) -> std::result::Result<Json<Hello>, StatusCode> {
    let p = lock(&i.pairing).remove(&r.id).filter(|p| p.ip == from.ip() && sha(r.nonce.as_bytes()) == p.commit).ok_or(StatusCode::BAD_REQUEST)?;
    let code = code(&i.id.fingerprint(), &p.token_hash, &r.nonce, &p.nonce_b);
    let addr = SocketAddr::new(p.ip, p.port).to_string();
    let hello = {
        let b = lock(&i.book);
        let save = || -> Result<bool> {
            // 같은 PC에서 다시 요청하면 앞의 요청을 대신한다
            b.db.execute("DELETE FROM viewers WHERE active = 0 AND (asked_at < ?1 OR addr LIKE ?2 || ':%')", params![now() - WAITING_DAYS * 86400, p.ip.to_string()])?;
            if b.db.query_row("SELECT count(*) FROM viewers WHERE active = 0", [], |r| r.get::<_, i64>(0))? >= MAX_WAITING {
                return Ok(false);
            }
            b.db.execute(
                "INSERT INTO viewers(id, name, token_hash, active, code, addr, asked_at) VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6)",
                params![uuid::Uuid::new_v4().simple().to_string(), p.name, p.token_hash, code, addr, now()],
            )?;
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
        (i.on_request)(p.name);
    }
    Ok(Json(hello))
}

fn token(headers: &HeaderMap) -> Option<&str> {
    headers.get("authorization")?.to_str().ok()?.strip_prefix("Bearer ")
}

impl Inner {
    /// 토큰의 주인이 볼 수 있는 내용. 볼 수 없으면 응답할 상태를 돌려준다.
    fn visible(&self, headers: &HeaderMap, from: IpAddr) -> std::result::Result<Feed, StatusCode> {
        let broken = |_| StatusCode::INTERNAL_SERVER_ERROR;
        let (name, grants) = {
            let b = lock(&self.book);
            let (id, active) = token(headers).and_then(|t| b.viewer(t)).ok_or(StatusCode::FORBIDDEN)?;
            // 포트는 그대로 두고 IP만 바꾼다
            b.db.execute("UPDATE viewers SET seen_at = ?2, addr = ?3 || substr(addr, instr(addr, ':')) WHERE id = ?1", params![id, now(), from.to_string()]).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
            if !active {
                return Err(StatusCode::ACCEPTED);
            }
            (b.name(), b.grants(&id).map_err(broken)?)
        };
        let store = lock(&self.store);
        feed(store.as_ref().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?, &name, &grants).map_err(broken)
    }
}

#[derive(Deserialize)]
struct Tag {
    #[serde(default)]
    tag: String,
}

async fn send_feed(ConnectInfo(from): ConnectInfo<SocketAddr>, State(i): Ctx, headers: HeaderMap, Query(q): Query<Tag>) -> Response {
    let body = match i.visible(&headers, from.ip()).map(|f| serde_json::to_vec(&f)) {
        Ok(Ok(body)) => body,
        Ok(Err(_)) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        Err(s) => return s.into_response(),
    };
    if sha(&body) == q.tag { StatusCode::NOT_MODIFIED.into_response() } else { Body::from(body).into_response() }
}

/// 전체 공개한 일정의 본문에 들어 있는 이미지만 준다.
async fn send_image(ConnectInfo(from): ConnectInfo<SocketAddr>, State(i): Ctx, headers: HeaderMap, UrlPath(hash): UrlPath<String>) -> Response {
    let feed = match i.visible(&headers, from.ip()) {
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
