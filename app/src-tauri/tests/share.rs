//! 두 PC를 흉내 내어 실제 TLS 통신으로 공유를 시험한다.

use std::{
    net::TcpListener,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde_json::{json, Value};
use team_calendar::{
    api, images,
    share::{self, Share, SharedStore},
    Store,
};

struct Pc {
    dir: PathBuf,
    store: SharedStore,
    share: Option<Share>,
    port: u16,
    asked: Arc<Mutex<Vec<String>>>,
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}

impl Pc {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("team-calendar-share-{name}-{}-{}", std::process::id(), free_port()));
        let store = Arc::new(Mutex::new(Store::open(&dir).map_err(|e| e.to_string())));
        let mut pc = Self { dir, store, share: None, port: free_port(), asked: Default::default() };
        pc.boot();
        pc.cmd(json!({"cmd": "setup", "on": true, "port": pc.port, "name": name})).unwrap();
        pc
    }
    fn boot(&mut self) {
        let asked = self.asked.clone();
        self.share = Some(Share::start(&self.dir, self.store.clone(), move |n| asked.lock().unwrap().push(n)).unwrap());
    }
    fn cmd(&self, c: Value) -> Result<Value, String> {
        self.share.as_ref().unwrap().run(serde_json::from_value(c).unwrap())
    }
    fn api(&self, c: Value) -> Value {
        api::run(self.store.lock().unwrap().as_mut().unwrap(), serde_json::from_value(c).unwrap()).unwrap()
    }
    fn add(&self, title: &str, category: &str, more: Value) -> String {
        let day = (chrono::Local::now().date_naive() + chrono::Duration::days(1)).to_string();
        let mut e = json!({"category_id": category, "title": title, "start": format!("{day}T10:00"), "end": format!("{day}T11:00")});
        e.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        self.api(json!({"cmd": "create_event", "event": e})).as_str().unwrap().into()
    }
    fn state(&self) -> Value {
        self.cmd(json!({"cmd": "state"})).unwrap()
    }
    fn seen(&self) -> Vec<Value> {
        let today = chrono::Local::now().date_naive();
        let (from, to) = (today - chrono::Duration::days(200), today + chrono::Duration::days(9));
        self.cmd(json!({"cmd": "events", "from": from, "to": to})).unwrap().as_array().unwrap().clone()
    }
    fn titles(&self) -> Vec<String> {
        let mut t: Vec<_> = self.seen().iter().map(|e| e["title"].as_str().unwrap().to_owned()).collect();
        t.sort();
        t
    }
    fn addr(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }
    /// 하나뿐인 친구
    fn friend(&self) -> Value {
        self.state()["friends"][0].clone()
    }
    fn open(&self, category: &str, who: &str, level: &str) {
        self.cmd(json!({"cmd": "open", "category": category, "who": who, "level": level})).unwrap();
    }
    fn subscribe(&self, calendar: &str, on: bool) -> Result<Value, String> {
        self.cmd(json!({"cmd": "subscribe", "friend": self.friend()["id"], "calendar": calendar, "on": on}))
    }
    /// 구독할 수 있는 카테고리
    fn offered(&self) -> Vec<String> {
        self.friend()["calendars"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap().to_owned()).collect()
    }
    /// 친구를 요청하고, 양쪽 번호가 같은지 보고, 둘 다 확인한다
    fn befriend(&self, other: &Pc) {
        let asked = self.cmd(json!({"cmd": "request", "addr": other.addr()})).unwrap();
        let theirs = other.friend();
        assert_eq!((&theirs["code"], &theirs["asked"], &theirs["state"]), (&asked["code"], &json!(true), &json!("check")));
        assert_eq!(asked["code"].as_str().unwrap().len(), 6);
        other.cmd(json!({"cmd": "confirm", "id": theirs["id"]})).unwrap();
        self.cmd(json!({"cmd": "confirm", "id": asked["id"]})).unwrap();
        until("친구", self, || self.friend()["state"] == "on" && other.friend()["state"] == "on");
    }
}

impl Drop for Pc {
    fn drop(&mut self) {
        self.share = None;
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn until(what: &str, pc: &Pc, check: impl Fn() -> bool) {
    let start = Instant::now();
    while !check() {
        assert!(start.elapsed() < Duration::from_secs(12), "{what}: {}", pc.state());
        pc.cmd(json!({"cmd": "sync"})).unwrap();
        std::thread::sleep(Duration::from_millis(60));
    }
}

const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3];

#[test]
fn 연결하고_공개한_만큼만_보인다() {
    let (me, you) = (Pc::new("가"), Pc::new("나"));
    let image = you.store.lock().unwrap().as_ref().unwrap().save_image(PNG).unwrap();
    let hidden = you.store.lock().unwrap().as_ref().unwrap().save_image(&[PNG, b"secret"].concat()).unwrap();
    you.add("전체 회의", "meet", json!({"location": "3층", "body": format!("결정 asset://{image}"), "remind": 60}));
    you.add("비밀 면담", "meet", json!({"private": true, "body": format!("비밀본문 asset://{hidden}")}));
    you.add("마감 제목", "due", json!({"location": "비밀장소", "body": "비밀본문"}));
    you.add("비밀제목", "base", json!({"location": "비밀장소", "body": format!("비밀본문 asset://{hidden}")}));
    you.add("비밀 할 일", "todo", json!({}));
    you.api(json!({"cmd": "add_task", "task": {"category_id": "meet", "title": "비밀 과제", "minutes": 30, "due": "2027-01-05"}}));
    assert!(me.cmd(json!({"cmd": "request", "addr": me.addr()})).unwrap_err().contains("이 PC"));
    you.open("meet", "all", "full");
    you.open("due", "some", "title");
    you.open("base", "all", "busy");

    // 한쪽만 확인해서는 어느 쪽에도 아무것도 가지 않는다
    let asked = me.cmd(json!({"cmd": "request", "addr": you.addr()})).unwrap();
    assert_eq!((asked["name"].as_str(), you.asked.lock().unwrap().clone()), (Some("나"), vec!["가".to_string()]));
    assert!(me.cmd(json!({"cmd": "request", "addr": you.addr()})).unwrap_err().contains("이미"));
    me.cmd(json!({"cmd": "confirm", "id": asked["id"]})).unwrap();
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!((me.offered().len(), me.friend()["state"].as_str(), you.friend()["state"].as_str()), (0, Some("wait"), Some("check")));
    let id = you.friend()["id"].clone();
    you.cmd(json!({"cmd": "confirm", "id": id})).unwrap();

    // 모두에게 공개한 것만 목록에 나타나고, 고르기 전에는 일정이 오지 않는다
    until("목록", &me, || me.offered() == ["base", "meet"]);
    assert!(me.seen().is_empty());
    assert_eq!(me.friend()["calendars"][0]["fresh"], true);
    me.cmd(json!({"cmd": "seen"})).unwrap();
    assert_eq!(me.friend()["calendars"][0]["fresh"], false);
    me.subscribe("meet", true).unwrap();
    until("구독", &me, || me.titles() == ["전체 회의"]);
    assert!(me.subscribe("due", true).unwrap_err().contains("공개되지 않는"));
    // 일부 공개는 권한을 준 뒤에 나타난다
    you.cmd(json!({"cmd": "grant", "friend": id, "category": "due", "on": true})).unwrap();
    until("권한", &me, || me.offered().contains(&"due".into()));
    me.subscribe("due", true).unwrap();
    me.subscribe("base", true).unwrap();
    until("모두 받기", &me, || me.seen().len() == 3);
    assert_eq!(me.titles(), ["마감 제목", "일정 있음", "전체 회의"]);
    // 받은 PC의 파일 어디에도 숨긴 내용이 없다
    let db = std::fs::read(me.dir.join("share/share.db")).unwrap();
    let wal = std::fs::read(me.dir.join("share/share.db-wal")).unwrap_or_default();
    let all = String::from_utf8_lossy(&[db, wal].concat()).into_owned() + &json!(me.seen()).to_string();
    assert!(!all.contains("비밀"), "숨긴 내용이 전달됨");
    assert!(all.contains("결정"));
    // 이미지는 전체 공개한 일정의 것만 온다
    let dir = share::image_dir(&me.dir);
    assert_eq!(images::load(&dir, &image).unwrap().0, PNG);
    assert!(images::load(&dir, &hidden).is_none());
    // 검색도 된다
    assert_eq!(me.cmd(json!({"cmd": "search", "q": "결정"})).unwrap().as_array().unwrap().len(), 1);
    // 내 일정으로 복사하면 이미지도 함께 온다
    let e = me.seen().into_iter().find(|e| e["title"] == "전체 회의").unwrap();
    assert_eq!((e["category"].as_str(), e["remind"].is_null()), (Some("회의"), true));
    me.cmd(json!({"cmd": "copy", "owner": e["owner"], "id": e["id"], "date": e["date"], "category_id": "base"})).unwrap();
    assert!(images::load(&me.store.lock().unwrap().as_ref().unwrap().image_dir(), &image).is_some());

    // 추가하면 따라오고, 권한을 거두면 구독도 끝난다
    you.add("새 회의", "meet", json!({}));
    until("추가", &me, || me.titles().contains(&"새 회의".into()));
    you.cmd(json!({"cmd": "grant", "friend": id, "category": "due", "on": false})).unwrap();
    you.open("base", "none", "busy");
    until("권한 회수", &me, || me.titles() == ["새 회의", "전체 회의"] && me.offered() == ["meet"]);
    // 구독을 끊으면 받은 것이 바로 사라지고, 친구는 남는다
    me.subscribe("meet", false).unwrap();
    assert!(me.seen().is_empty() && me.offered() == ["meet"]);
    me.subscribe("meet", true).unwrap();
    until("다시 구독", &me, || me.seen().len() == 2);
    // 친구를 끊으면 상대의 사본이 사라진다
    you.cmd(json!({"cmd": "remove_friend", "id": id})).unwrap();
    until("끊기", &me, || me.friend()["state"] == "ended");
    assert!(me.seen().is_empty());
    // 다시 맺으면 예전 줄을 대신한다
    me.befriend(&you);
    assert_eq!((me.state()["friends"].as_array().unwrap().len(), you.state()["friends"].as_array().unwrap().len()), (1, 1));
}

#[test]
fn 한_번_맺으면_서로_구독할_수_있고_보낸_것만_보인다() {
    let (a, b) = (Pc::new("자"), Pc::new("차"));
    a.open("meet", "all", "title");
    b.open("base", "all", "full");
    a.add("가의 회의", "meet", json!({"location": "비밀장소"}));
    b.add("나의 일", "base", json!({}));
    a.befriend(&b);
    until("서로의 목록", &a, || a.offered() == ["base"]);
    until("서로의 목록", &b, || b.offered() == ["meet"]);
    a.subscribe("base", true).unwrap();
    b.subscribe("meet", true).unwrap();
    until("받기", &a, || a.titles() == ["나의 일"]);
    until("받기", &b, || b.titles() == ["가의 회의"]);
    assert_eq!(b.seen()[0]["location"], "");
    // 구독마다 색과 표시를 따로 정한다
    a.cmd(json!({"cmd": "set_sub", "friend": a.friend()["id"], "calendar": "base", "color": "#123456", "visible": false})).unwrap();
    assert!(a.seen().is_empty());
    assert_eq!(a.friend()["calendars"][0]["sub"], json!({"color": "#123456", "visible": false}));
    // 토큰이 없으면 볼 수 없다
    a.cmd(json!({"cmd": "remove_friend", "id": a.friend()["id"]})).unwrap();
    assert!(a.state()["friends"].as_array().unwrap().is_empty());
    until("상대에게도 끊김", &b, || b.friend()["state"] == "ended");
}

#[test]
fn 모두_구독하면_나중에_공개한_것도_저절로_받는다() {
    let (me, mut you) = (Pc::new("하"), Pc::new("거"));
    for (title, c) in [("회의", "meet"), ("마감", "due"), ("개인", "base")] {
        you.add(title, c, json!({}));
    }
    me.befriend(&you);
    let every = |on: bool| me.cmd(json!({"cmd": "subscribe_all", "friend": me.friend()["id"], "on": on})).unwrap();
    // 아직 공개한 것이 없어도 미리 켜 둘 수 있다
    every(true);
    assert_eq!(me.friend()["every"], true);
    you.open("meet", "all", "title");
    until("처음 공개", &me, || me.titles() == ["회의"]);
    assert_eq!(me.friend()["calendars"][0]["fresh"], false);
    you.open("due", "all", "title");
    until("나중에 공개", &me, || me.titles() == ["마감", "회의"]);
    // 다시 켜도 이어지고, 공개를 거두었다가 다시 공개해도 받는다
    you.share = None;
    you.boot();
    you.open("due", "none", "title");
    until("거두기", &me, || me.titles() == ["회의"]);
    you.open("due", "all", "title");
    until("다시 공개", &me, || me.titles() == ["마감", "회의"]);
    // 하나를 끊으면 꺼지고, 끊은 것은 돌아오지 않는다
    me.subscribe("due", false).unwrap();
    assert_eq!(me.friend()["every"], false);
    you.open("base", "all", "title");
    until("목록만", &me, || me.offered().len() == 3);
    assert_eq!(me.titles(), ["회의"]);
    // 다시 켜면 모두 받고, 끄면 받던 것은 남는다
    every(true);
    until("모두", &me, || me.titles() == ["개인", "마감", "회의"]);
    every(false);
    assert_eq!((me.titles().len(), me.friend()["every"].as_bool()), (3, Some(false)));
}

#[test]
fn 모두_구독이_없던_버전의_친구를_이어_쓴다() {
    let (mut me, you) = (Pc::new("너"), Pc::new("더"));
    you.open("meet", "all", "title");
    me.befriend(&you);
    me.share = None;
    rusqlite::Connection::open(me.dir.join("share/share.db")).unwrap().execute_batch("ALTER TABLE friends DROP COLUMN every").unwrap();
    me.boot();
    assert_eq!((me.friend()["state"].as_str(), me.friend()["every"].as_bool()), (Some("on"), Some(false)));
}

#[test]
fn 예전_버전의_공유_설정은_비우고_이름과_포트는_남긴다() {
    let mut pc = Pc::new("카");
    pc.share = None;
    let db = rusqlite::Connection::open(pc.dir.join("share/share.db")).unwrap();
    db.execute_batch(
        "DROP TABLE grants; DROP TABLE subs; DROP TABLE open; DROP TABLE friends;
         CREATE TABLE viewers(id TEXT PRIMARY KEY); CREATE TABLE sources(id TEXT PRIMARY KEY);
         CREATE TABLE grants(viewer TEXT REFERENCES viewers(id) ON DELETE CASCADE, category TEXT, level TEXT);
         INSERT INTO viewers VALUES ('v'); INSERT INTO grants VALUES ('v', 'meet', 'full');",
    )
    .unwrap();
    drop(db);
    pc.boot();
    let s = pc.state();
    assert_eq!((s["name"].as_str(), s["on"].as_bool(), &s["friends"], &s["open"]), (Some("카"), Some(true), &json!([]), &json!({})));
}

#[test]
fn 상대가_꺼져도_보이고_다시_켜면_이어진다() {
    let (me, mut you) = (Pc::new("다"), Pc::new("라"));
    you.add("매일 점검", "meet", json!({"rrule": "FREQ=DAILY"}));
    you.open("meet", "all", "full");
    me.befriend(&you);
    until("목록", &me, || me.offered() == ["meet"]);
    me.subscribe("meet", true).unwrap();
    until("처음 받기", &me, || me.seen().len() == 8);
    you.share = None;
    until("끊김 표시", &me, || !me.state()["friends"][0]["error"].is_null());
    assert_eq!(me.seen().len(), 8);
    // 내 앱을 껐다 켜도 사본이 남아 있다
    let mut me = me;
    me.share = None;
    me.boot();
    assert_eq!(me.seen().len(), 8);
    // 상대가 포트를 그대로 다시 열면 토큰과 지문으로 이어진다
    you.boot();
    you.add("추가됨", "meet", json!({}));
    until("다시 연결", &me, || me.titles().contains(&"추가됨".into()) && me.state()["friends"][0]["error"].is_null());
}

#[test]
fn 다른_pc가_같은_주소를_쓰면_연결하지_않는다() {
    let (me, mut you) = (Pc::new("마"), Pc::new("바"));
    you.add("회의", "meet", json!({}));
    you.open("meet", "all", "full");
    me.befriend(&you);
    until("목록", &me, || me.offered() == ["meet"]);
    me.subscribe("meet", true).unwrap();
    until("처음 받기", &me, || me.seen().len() == 1);
    // 같은 주소에서 다른 인증서로 응답한다
    you.share = None;
    std::fs::remove_file(you.dir.join("share/identity")).unwrap();
    you.boot();
    until("다른 PC", &me, || me.state()["friends"][0]["error"].as_str().is_some_and(|e| e.contains("전에 연결한 PC가 아닙니다")));
    assert_eq!(me.seen().len(), 1);
}

#[test]
fn 켜지_않으면_포트를_열지_않고_포트가_겹치면_이유를_알린다() {
    let pc = Pc::new("사");
    pc.cmd(json!({"cmd": "setup", "on": false, "port": pc.port, "name": "사"})).unwrap();
    assert!(std::net::TcpStream::connect(pc.addr()).is_err());
    let busy = TcpListener::bind("0.0.0.0:0").unwrap();
    let port = busy.local_addr().unwrap().port();
    pc.cmd(json!({"cmd": "setup", "on": true, "port": port, "name": "사"})).unwrap();
    assert!(pc.state()["trouble"].as_str().unwrap().contains("다른 프로그램"));
    assert!(pc.cmd(json!({"cmd": "setup", "on": true, "port": port, "name": " "})).is_err());
    let other = Pc::new("아");
    assert!(other.cmd(json!({"cmd": "request", "addr": format!("127.0.0.1:{}", free_port())})).unwrap_err().contains("꺼져"));
    // TLS가 아닌 접속이 와도 계속 동작한다
    let mut raw = std::net::TcpStream::connect(other.addr()).unwrap();
    std::io::Write::write_all(&mut raw, b"GET / HTTP/1.1\r\n\r\n").unwrap();
    assert_eq!(pc.cmd(json!({"cmd": "request", "addr": other.addr()})).unwrap()["name"], "아");
}
