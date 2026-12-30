use std::{fs, path::PathBuf};

use chrono::{Datelike, NaiveDate, Weekday};
use team_calendar::{
    api::{self, Command},
    remind::Reminder,
    wall, Category, EventInput, Scope, Settings, Store, Task, Template, BASE_CATEGORY, REMIND_OFF,
};

struct Dir(PathBuf);
impl Dir {
    fn new(name: &str) -> Self {
        let p = std::env::temp_dir().join(format!("team-calendar-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&p);
        Self(p)
    }
    fn open(&self) -> Store {
        Store::open(&self.0).unwrap()
    }
}
impl Drop for Dir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn d(s: &str) -> NaiveDate {
    s.parse().unwrap()
}
fn ev(title: &str, start: &str, end: &str) -> EventInput {
    EventInput {
        category_id: "meet".into(),
        title: title.into(),
        location: String::new(),
        body: String::new(),
        all_day: false,
        start: wall::parse(start).unwrap(),
        end: wall::parse(end).unwrap(),
        rrule: None,
        repeat_until: None,
        remind: None,
        private: false,
    }
}
fn every(rule: &str, start: &str, end: &str) -> EventInput {
    EventInput { rrule: Some(rule.into()), ..ev("반복", start, end) }
}
/// 기간 안의 `날짜 시각 제목`
fn show(s: &Store, from: &str, to: &str) -> Vec<String> {
    s.occurrences(d(from), d(to))
        .unwrap()
        .iter()
        .map(|o| format!("{} {}", o.input.start.format("%m-%d %H:%M"), o.input.title))
        .collect()
}

const WEEKLY: &str = "FREQ=WEEKLY";
const WEEKDAYS: &str = "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR";

#[test]
fn starts_with_default_categories() {
    let dir = Dir::new("defaults");
    let names: Vec<_> = dir.open().categories().unwrap().into_iter().map(|c| c.name).collect();
    assert_eq!(names, ["기본", "할 일", "마감", "회의"]);
}

#[test]
fn events_survive_reopening() {
    let dir = Dir::new("reopen");
    let mut input = ev("회의 'O''Brien' 🙂", "2027-01-05T09:30", "2027-01-05T10:00");
    input.body = "첫 줄\n둘째 줄".into();
    dir.open().create_event(input.clone()).unwrap();
    assert_eq!(dir.open().occurrences(d("2027-01-05"), d("2027-01-06")).unwrap()[0].input, input);
}

#[test]
fn range_edges_are_half_open() {
    let dir = Dir::new("edges");
    let mut s = dir.open();
    s.create_event(ev("자정 전", "2027-01-04T23:00", "2027-01-05T00:00")).unwrap();
    s.create_event(ev("자정 넘김", "2027-01-04T23:00", "2027-01-05T01:00")).unwrap();
    s.create_event(ev("다음 날", "2027-01-06T00:00", "2027-01-06T01:00")).unwrap();
    assert_eq!(show(&s, "2027-01-05", "2027-01-06"), ["01-04 23:00 자정 넘김"]);
}

#[test]
fn all_day_events_stay_on_their_days() {
    let dir = Dir::new("allday");
    let mut s = dir.open();
    let e = EventInput { all_day: true, ..ev("교육", "2027-01-05T00:00", "2027-01-07T00:00") };
    s.create_event(e.clone()).unwrap();
    for (day, n) in [("2027-01-04", 0), ("2027-01-05", 1), ("2027-01-06", 1), ("2027-01-07", 0)] {
        let next = d(day).succ_opt().unwrap();
        assert_eq!(s.occurrences(d(day), next).unwrap().len(), n, "{day}");
    }
    assert!(s.create_event(EventInput { end: wall::parse("2027-01-06T10:00").unwrap(), ..e }).is_err());
}

#[test]
fn bad_input_is_rejected() {
    let dir = Dir::new("bad");
    let mut s = dir.open();
    let t = "2027-01-05T09:00";
    assert!(s.create_event(ev("같은 시각", t, t)).is_err());
    assert!(s.create_event(every("FREQ=NOPE", t, "2027-01-05T10:00")).is_err());
    assert!(s.create_event(every("FREQ=DAILY\nEXDATE:20270105", t, "2027-01-05T10:00")).is_err());
    assert!(s.create_event(every("FREQ=DAILY;COUNT=3", t, "2027-01-05T10:00")).is_err());
    let e = EventInput { category_id: "없음".into(), ..ev("카테고리", t, "2027-01-05T10:00") };
    assert!(s.create_event(e).is_err());
    assert!(show(&s, "2027-01-01", "2027-02-01").is_empty());
    assert!(!s.undo().unwrap(), "실패한 변경은 되돌리기에 남지 않는다");
}

#[test]
fn repeats() {
    let dir = Dir::new("repeats");
    let mut s = dir.open();
    // 토요일에 만든 평일 반복은 월요일부터 시작한다
    let id = s.create_event(every(WEEKDAYS, "2027-01-02T09:00", "2027-01-02T09:15")).unwrap();
    let all = s.occurrences(d("2027-01-01"), d("2027-01-16")).unwrap();
    assert_eq!(all.len(), 10);
    assert_eq!(all[0].date, d("2027-01-04"));
    assert!(all.iter().all(|o| !matches!(o.date.weekday(), Weekday::Sat | Weekday::Sun)));
    s.delete_event(&id, d("2027-01-04"), Scope::All).unwrap();

    // 31일 반복은 31일이 없는 달을 건너뛴다
    s.create_event(every("FREQ=MONTHLY", "2027-01-31T09:00", "2027-01-31T10:00")).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-06-01"), ["01-31 09:00 반복", "03-31 09:00 반복", "05-31 09:00 반복"]);
}

#[test]
fn repeat_until_includes_the_last_day_and_far_future_works() {
    let dir = Dir::new("until");
    let mut s = dir.open();
    let e = every("FREQ=DAILY", "2027-01-05T23:00", "2027-01-06T01:00");
    s.create_event(EventInput { repeat_until: Some(d("2027-01-07")), ..e.clone() }).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-02-01").len(), 3);
    // 마지막 회차가 자정을 넘긴 부분
    assert_eq!(show(&s, "2027-01-08", "2027-01-09"), ["01-07 23:00 반복"]);
    s.create_event(e).unwrap();
    assert_eq!(show(&s, "2047-01-05", "2047-01-06").len(), 2);
}

#[test]
fn change_one() {
    let dir = Dir::new("one");
    let mut s = dir.open();
    let id = s.create_event(every(WEEKLY, "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
    s.update_event(&id, d("2027-01-11"), Scope::One, ev("옮김", "2027-01-12T15:00", "2027-01-12T16:00")).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-01-20"), ["01-04 10:00 반복", "01-12 15:00 옮김", "01-18 10:00 반복"]);
    assert!(s.undo().unwrap());
    assert_eq!(show(&s, "2027-01-01", "2027-01-20"), ["01-04 10:00 반복", "01-11 10:00 반복", "01-18 10:00 반복"]);
}

#[test]
fn one_can_move_past_the_end_of_the_series() {
    let dir = Dir::new("past");
    let mut s = dir.open();
    let rule = EventInput { repeat_until: Some(d("2027-01-05")), ..every("FREQ=DAILY", "2027-01-04T10:00", "2027-01-04T11:00") };
    let id = s.create_event(rule.clone()).unwrap();
    let moved = EventInput { start: wall::parse("2027-01-09T10:00").unwrap(), end: wall::parse("2027-01-09T11:00").unwrap(), ..rule };
    s.update_event(&id, d("2027-01-05"), Scope::One, moved).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-02-01"), ["01-04 10:00 반복", "01-09 10:00 반복"]);
}

#[test]
fn change_next_carries_later_exceptions() {
    let dir = Dir::new("next");
    let mut s = dir.open();
    let id = s.create_event(every(WEEKLY, "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
    s.delete_event(&id, d("2027-01-25"), Scope::One).unwrap();
    s.update_event(&id, d("2027-02-01"), Scope::One, ev("따로", "2027-02-01T20:00", "2027-02-01T21:00")).unwrap();
    // 11일부터 화요일 오후로
    s.update_event(&id, d("2027-01-11"), Scope::Next, every(WEEKLY, "2027-01-12T14:00", "2027-01-12T15:00")).unwrap();
    assert_eq!(
        show(&s, "2027-01-01", "2027-02-12"),
        ["01-04 10:00 반복", "01-12 14:00 반복", "01-19 14:00 반복", "02-01 20:00 따로", "02-09 14:00 반복"]
    );
}

#[test]
fn change_all_moves_every_occurrence() {
    let dir = Dir::new("all");
    let mut s = dir.open();
    let id = s.create_event(every(WEEKLY, "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
    s.delete_event(&id, d("2027-01-18"), Scope::One).unwrap();
    // 둘째 회차를 하루 뒤로 끌어 전체에 적용
    s.update_event(&id, d("2027-01-11"), Scope::All, every(WEEKLY, "2027-01-12T09:00", "2027-01-12T10:30")).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-02-01"), ["01-05 09:00 반복", "01-12 09:00 반복", "01-26 09:00 반복"]);
    // 반복을 없애면 보고 있던 회차만 남는다
    s.update_event(&id, d("2027-01-12"), Scope::All, ev("한 번", "2027-01-12T09:00", "2027-01-12T10:00")).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-03-01"), ["01-12 09:00 한 번"]);
}

#[test]
fn trash_restores_each_scope() {
    let dir = Dir::new("trash");
    let mut s = dir.open();
    let id = s.create_event(every(WEEKLY, "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
    s.update_event(&id, d("2027-01-25"), Scope::One, ev("따로", "2027-01-25T20:00", "2027-01-25T21:00")).unwrap();
    let before = show(&s, "2027-01-01", "2027-02-10");
    for (scope, left) in [(Scope::One, before.len() - 1), (Scope::Next, 1), (Scope::All, 0)] {
        let t = s.delete_event(&id, d("2027-01-11"), scope).unwrap();
        assert_eq!(show(&s, "2027-01-01", "2027-02-10").len(), left, "{scope:?}");
        let item = &s.trash().unwrap()[0];
        assert_eq!((item.scope, item.days_left, item.event.date), (scope, 7, d("2027-01-11")));
        s.restore_event(&t).unwrap();
        assert_eq!(show(&s, "2027-01-01", "2027-02-10"), before, "{scope:?}");
        assert!(s.trash().unwrap().is_empty());
    }
}

#[test]
fn restoring_after_the_series_is_gone_makes_a_single_event() {
    let dir = Dir::new("orphan");
    let mut s = dir.open();
    let id = s.create_event(every(WEEKLY, "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
    let one = s.delete_event(&id, d("2027-01-11"), Scope::One).unwrap();
    let all = s.delete_event(&id, d("2027-01-04"), Scope::All).unwrap();
    s.restore_event(&one).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-03-01"), ["01-11 10:00 반복"]);
    // 전체를 되살려도 11일이 두 번 나오지 않는다
    s.restore_event(&all).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-01-20"), ["01-04 10:00 반복", "01-11 10:00 반복", "01-18 10:00 반복"]);
}

#[test]
fn trash_expires_and_purge_cannot_be_undone() {
    let dir = Dir::new("purge");
    let mut s = dir.open();
    let mut remove = |t: &str| {
        let id = s.create_event(ev(t, "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
        s.delete_event(&id, d("2027-01-04"), Scope::All).unwrap()
    };
    let (old, now) = (remove("오래됨"), remove("방금"));
    rusqlite::Connection::open(dir.0.join("calendar.db"))
        .unwrap()
        .execute("UPDATE trash SET deleted_at = deleted_at - 7*86400 WHERE id = ?1", [&old])
        .unwrap();
    assert_eq!(s.trash().unwrap().len(), 1);
    s.housekeeping().unwrap();
    assert!(s.restore_event(&old).is_err());
    s.purge(&[now]).unwrap();
    assert!(s.trash().unwrap().is_empty());
    assert!(!s.undo().unwrap());
}

#[test]
fn undo_walks_back_every_change() {
    let dir = Dir::new("undo");
    let mut s = dir.open();
    let id = s.create_event(every(WEEKLY, "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
    s.update_event(&id, d("2027-01-11"), Scope::One, ev("따로", "2027-01-11T20:00", "2027-01-11T21:00")).unwrap();
    let cat = s.add_category("외근", "#123456").unwrap();
    let state = |s: &Store| (show(s, "2027-01-01", "2027-02-01"), s.categories().unwrap(), s.trash().unwrap().len());
    let mut states = vec![state(&s)];
    s.update_event(&id, d("2027-01-04"), Scope::All, EventInput { category_id: cat.clone(), ..every(WEEKLY, "2027-01-05T10:00", "2027-01-05T11:00") }).unwrap();
    states.push(state(&s));
    s.move_category(&cat, -4).unwrap();
    states.push(state(&s));
    s.delete_category(&cat).unwrap();
    states.push(state(&s));
    s.delete_event(&id, d("2027-01-05"), Scope::All).unwrap();
    for want in states.iter().rev() {
        assert!(s.undo().unwrap());
        assert_eq!(&state(&s), want);
    }
    while s.undo().unwrap() {}
    assert_eq!(state(&s), (vec![], Dir::new("undo-empty").open().categories().unwrap(), 0));
}

#[test]
fn categories() {
    let dir = Dir::new("cats");
    let mut s = dir.open();
    s.create_event(ev("회의", "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
    assert!(s.delete_category(BASE_CATEGORY).is_err());
    let mut c = s.categories().unwrap().remove(3);
    // 이어서 고친 이름은 한 번에 되돌린다
    for name in ["미", "미팅"] {
        c = Category { name: name.into(), ..c };
        s.set_category(&c).unwrap();
    }
    // 숨기기는 되돌리기에 들어가지 않는다
    s.set_category(&Category { visible: false, ..c.clone() }).unwrap();
    assert!(s.undo().unwrap());
    assert_eq!(s.categories().unwrap()[3].name, "회의");
    assert!(s.set_category(&Category { color: "red;}".into(), ..c.clone() }).is_err());
    assert!(s.set_category(&Category { name: "  ".into(), ..c }).is_err());
    s.delete_category("meet").unwrap();
    assert_eq!(s.counts().unwrap()[BASE_CATEGORY], 1);
}

#[test]
fn backup_and_restore() {
    let dir = Dir::new("backup");
    let mut s = dir.open();
    s.create_event(ev("백업됨", "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
    s.housekeeping().unwrap();
    s.housekeeping().unwrap();
    let list = s.backups().unwrap().list;
    assert_eq!((list.len(), list[0].daily), (1, true), "하루에 하나만 만든다");
    s.create_event(ev("나중", "2027-01-04T12:00", "2027-01-04T13:00")).unwrap();
    s.restore_backup(&list[0].name).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-02-01"), ["01-04 10:00 백업됨"]);
    assert!(!s.undo().unwrap());
    // 복원 직전 상태도 백업되어 다시 돌아갈 수 있다
    let safety = s.backups().unwrap().list.into_iter().find(|b| !b.daily).unwrap();
    s.restore_backup(&safety.name).unwrap();
    assert_eq!(show(&s, "2027-01-01", "2027-02-01").len(), 2);
    // 복원한 뒤에도 변경과 되돌리기가 된다
    s.create_event(ev("새로", "2027-01-05T12:00", "2027-01-05T13:00")).unwrap();
    assert!(s.undo().unwrap());
}

#[test]
fn restore_refuses_foreign_files() {
    let dir = Dir::new("foreign");
    let mut s = dir.open();
    s.create_event(ev("그대로", "2027-01-04T10:00", "2027-01-04T11:00")).unwrap();
    s.backup_now().unwrap();
    let folder = s.backups().unwrap().dir;
    fs::write(folder.join("calendar-2020-01-01.db"), b"not a database, only text here").unwrap();
    rusqlite::Connection::open(folder.join("calendar-2020-01-02.db")).unwrap().execute_batch("CREATE TABLE x(y)").unwrap();
    for name in ["calendar-2020-01-01.db", "calendar-2020-01-02.db", "calendar-2019-01-01.db", "../calendar.db", "calendar-/../1.db"] {
        assert!(s.restore_backup(name).is_err(), "{name}");
    }
    assert_eq!(show(&s, "2027-01-01", "2027-02-01").len(), 1);
}

#[test]
fn old_backups_are_pruned_but_other_files_are_kept() {
    let dir = Dir::new("prune");
    let mut s = dir.open();
    let folder = dir.0.join("다른 폴더");
    s.set_backup_dir(&folder).unwrap();
    fs::write(folder.join("내 파일.db"), "x").unwrap();
    for i in 0..20 {
        fs::write(folder.join(format!("calendar-2026-01-{:02}.db", i + 1)), "x").unwrap();
    }
    s.housekeeping().unwrap();
    let list = s.backups().unwrap().list;
    assert_eq!(list.iter().filter(|b| b.daily).count(), 14);
    assert_eq!(list.iter().filter(|b| !b.daily).count(), 1);
    assert!(folder.join("내 파일.db").exists());
    assert!(s.set_backup_dir("relative".as_ref()).is_err());
}

#[test]
fn settings_are_checked_and_saved() {
    let dir = Dir::new("settings");
    let mut s = dir.open();
    let want = Settings { first_day: 0, work_start: 8, ..Default::default() };
    s.set_settings(&want).unwrap();
    assert!(s.set_settings(&Settings { work_start: 20, ..want.clone() }).is_err());
    assert_eq!(dir.open().settings().unwrap(), want);
}

#[test]
fn old_default_look_becomes_the_new_default() {
    let dir = Dir::new("old-settings");
    let read = |json: &str| {
        drop(dir.open());
        let db = rusqlite::Connection::open(dir.0.join("calendar.db")).unwrap();
        db.execute("INSERT OR REPLACE INTO meta VALUES ('settings', ?1)", [json]).unwrap();
        serde_json::to_value(dir.open().settings().unwrap()).unwrap()
    };
    let old = read(r##"{"theme":"dark","accent":"#d92d20","shape":"soft","motion":true,"density":"tight","first_day":0,"weekend":true,"work_start":9,"work_end":18}"##);
    assert_eq!([&old["design"], &old["accent"], &old["shape"], &old["theme"], &old["density"]], ["minimal", "", "bar", "dark", "tight"]);
    let chosen = read(r##"{"accent":"#0c7d79","shape":"solid"}"##);
    assert_eq!([&chosen["accent"], &chosen["shape"]], ["#0c7d79", "solid"]);
    let new = read(r##"{"design":"vivid","accent":"#d92d20","shape":"soft"}"##);
    assert_eq!([&new["design"], &new["accent"], &new["shape"]], ["vivid", "#d92d20", "soft"]);
}

#[test]
fn data_from_a_newer_version_is_not_touched() {
    let dir = Dir::new("newer");
    drop(dir.open());
    rusqlite::Connection::open(dir.0.join("calendar.db")).unwrap().pragma_update(None, "user_version", 999).unwrap();
    assert!(Store::open(&dir.0).err().unwrap().to_string().contains("업데이트"));
}

#[test]
fn commands_round_trip_as_json() {
    let dir = Dir::new("json");
    let mut s = dir.open();
    let mut run = |v: serde_json::Value| api::run(&mut s, serde_json::from_value::<Command>(v).unwrap()).unwrap();
    let id = run(serde_json::json!({"cmd": "create_event", "event": {
        "category_id": "meet", "title": "주간 회의", "start": "2027-01-04T10:00", "end": "2027-01-04T11:00", "rrule": WEEKLY
    }}));
    let all = run(serde_json::json!({"cmd": "load", "from": "2027-01-04", "to": "2027-01-18"}));
    assert_eq!(all["events"].as_array().unwrap().len(), 2);
    assert_eq!(all["events"][1]["id"], id);
    assert_eq!(all["events"][1]["date"], "2027-01-11");
    assert_eq!(all["events"][1]["start"], "2027-01-11T10:00");
    assert_eq!(all["settings"]["density"], "normal");
    run(serde_json::json!({"cmd": "delete_event", "id": id, "date": "2027-01-11", "scope": "next"}));
    assert_eq!(run(serde_json::json!({"cmd": "undo"})), true);
}

fn png(n: u8) -> Vec<u8> {
    [b"\x89PNG\r\n\x1a\n".as_slice(), &[n; 40]].concat()
}
fn with_image(title: &str, hash: &str) -> EventInput {
    let body = format!(r#"{{"type":"doc","content":[{{"type":"image","attrs":{{"src":"asset://{hash}"}}}}]}}"#);
    EventInput { body, ..ev(title, "2027-01-04T10:00", "2027-01-04T11:00") }
}
/// 오래전에 마지막으로 쓴 이미지처럼 만든다
fn age(path: PathBuf) {
    let old = std::time::SystemTime::now() - std::time::Duration::from_secs(40 * 86400);
    fs::File::options().write(true).open(path).unwrap().set_modified(old).unwrap();
}

#[test]
fn images_are_checked_and_deduplicated() {
    let dir = Dir::new("images");
    let s = dir.open();
    let hash = s.save_image(&png(1)).unwrap();
    assert_eq!(s.save_image(&png(1)).unwrap(), hash);
    let load = |h: &str| team_calendar::images::load(&s.image_dir(), h);
    assert_eq!(load(&hash).unwrap(), (png(1), "image/png"));
    assert!(s.save_image(b"<svg onload=alert(1)>").is_err());
    assert!(s.save_image(&[png(1), vec![0; 10 << 20]].concat()).is_err());
    for bad in ["../calendar.db", "..\\calendar.db", "", &hash[1..]] {
        assert!(load(bad).is_none(), "{bad}");
    }
}

#[test]
fn unused_images_are_swept_after_30_days() {
    let dir = Dir::new("sweep");
    let mut s = dir.open();
    let [used, trashed, template, unused, fresh] = [1, 2, 3, 4, 5].map(|n| s.save_image(&png(n)).unwrap());
    s.create_event(with_image("사용 중", &used)).unwrap();
    let id = s.create_event(with_image("휴지통", &trashed)).unwrap();
    s.delete_event(&id, d("2027-01-04"), Scope::All).unwrap();
    let t = Template { body: with_image("", &template).body, ..s.templates().unwrap()[0].clone() };
    s.set_template(&t).unwrap();
    for h in [&used, &trashed, &template, &unused] {
        age(s.image_dir().join(h));
    }
    s.housekeeping().unwrap();
    let left = |h: &String| s.image_dir().join(h).exists();
    assert_eq!([&used, &trashed, &template, &unused, &fresh].map(left), [true, true, true, false, true]);
}

#[test]
fn backups_carry_their_images() {
    let dir = Dir::new("backup-images");
    let mut s = dir.open();
    let hash = s.save_image(&png(1)).unwrap();
    let id = s.create_event(with_image("그림", &hash)).unwrap();
    let first = s.backup_now().unwrap();
    let t = s.delete_event(&id, d("2027-01-04"), Scope::All).unwrap();
    s.purge(&[t]).unwrap();
    fs::remove_dir_all(s.image_dir()).unwrap();
    s.restore_backup(&first).unwrap();
    assert!(s.image_dir().join(&hash).exists());

    // 그 이미지를 쓰는 백업이 모두 밀려나면 백업 폴더에서도 지운다
    let folder = s.backups().unwrap().dir;
    let t = s.delete_event(&id, d("2027-01-04"), Scope::All).unwrap();
    s.purge(&[t]).unwrap();
    fs::remove_file(folder.join(&first)).unwrap();
    s.backup_now().unwrap();
    assert!(!folder.join("images").join(&hash).exists());
}

#[test]
fn unreadable_backup_stops_image_cleanup() {
    let dir = Dir::new("backup-broken");
    let s = dir.open();
    s.backup_now().unwrap();
    let folder = s.backups().unwrap().dir;
    fs::create_dir_all(folder.join("images")).unwrap();
    let kept = folder.join("images").join("a".repeat(64));
    fs::write(&kept, png(1)).unwrap();
    fs::write(folder.join("calendar-2020-01-01.db"), "broken file, not a database").unwrap();
    s.backup_now().unwrap();
    assert!(kept.exists());
}

#[test]
fn templates() {
    let dir = Dir::new("templates");
    let mut s = dir.open();
    let names = |s: &Store| s.templates().unwrap().into_iter().map(|t| t.name).collect::<Vec<_>>();
    assert_eq!(names(&s), ["회의록", "주간보고", "업무 요청"]);
    for t in s.templates().unwrap() {
        serde_json::from_str::<serde_json::Value>(&t.body).unwrap();
    }
    let mut t = Template { name: "점검".into(), ..s.templates().unwrap()[0].clone() };
    t.id = s.add_template(&t).unwrap();
    assert_eq!(names(&s).last().unwrap(), "점검");
    for name in ["점검표", "점검 결과"] {
        s.set_template(&Template { name: name.into(), ..t.clone() }).unwrap();
    }
    assert!(s.undo().unwrap(), "이어서 고친 것은 한 번에 되돌린다");
    assert_eq!(names(&s).last().unwrap(), "점검");
    assert!(s.set_template(&Template { name: " ".into(), ..t.clone() }).is_err());
    assert!(s.set_template(&Template { minutes: 0, ..t.clone() }).is_err());
    s.delete_category("meet").unwrap();
    assert_eq!(s.templates().unwrap()[0].category_id, BASE_CATEGORY);
    s.delete_template(&t.id).unwrap();
    assert_eq!(names(&s).len(), 3);
    s.undo().unwrap();
    s.undo().unwrap();
    assert_eq!((names(&s).len(), s.templates().unwrap()[0].category_id.as_str()), (4, "meet"));
}

#[test]
fn places_come_from_events_most_used_first() {
    let dir = Dir::new("places");
    let mut s = dir.open();
    let mut add = |place: &str, day: &str| {
        s.create_event(EventInput { location: place.into(), ..ev("회의", &format!("{day}T10:00"), &format!("{day}T11:00")) }).unwrap()
    };
    add("본관", "2027-01-04");
    add(" 3층 ", "2027-01-05");
    add("3층", "2027-01-06");
    let last = add("별관", "2027-01-07");
    add("", "2027-01-08");
    assert_eq!(s.places().unwrap(), ["3층", "별관", "본관"]);
    s.delete_event(&last, d("2027-01-07"), Scope::All).unwrap();
    assert_eq!(s.places().unwrap(), ["3층", "본관"], "지운 일정의 장소는 나오지 않는다");
}

/// 1단계에서 만든 데이터와 백업을 그대로 쓸 수 있는지
#[test]
fn first_version_data_is_upgraded() {
    let dir = Dir::new("upgrade");
    let mut s = dir.open();
    s.create_event(EventInput { body: "첫 줄\n둘째 줄".into(), ..ev("예전 일정", "2027-01-04T10:00", "2027-01-04T11:00") }).unwrap();
    s.delete_category("due").unwrap();
    drop(s);
    let old = |path: PathBuf| {
        rusqlite::Connection::open(path).unwrap().execute_batch("DROP TABLE templates; DROP TABLE tasks; DROP TABLE holidays; ALTER TABLE events DROP COLUMN remind; ALTER TABLE events DROP COLUMN private; PRAGMA user_version = 1;").unwrap();
    };
    old(dir.0.join("calendar.db"));
    let mut s = dir.open();
    assert_eq!(s.occurrences(d("2027-01-04"), d("2027-01-05")).unwrap()[0].input.body, "첫 줄\n둘째 줄");
    assert_eq!(s.templates().unwrap()[1].category_id, BASE_CATEGORY);
    let name = s.backup_now().unwrap();
    old(s.backups().unwrap().dir.join(&name));
    s.restore_backup(&name).unwrap();
    assert_eq!(s.templates().unwrap().len(), 3);
}

#[test]
fn 본문만_저장하면_이어진_저장은_한_번에_되돌린다() {
    let dir = Dir::new("body");
    let mut s = dir.open();
    let id = s.create_event(ev("회의", "2027-01-05T10:00", "2027-01-05T11:00")).unwrap();
    let body = |s: &Store| s.occurrences(d("2027-01-01"), d("2027-02-01")).unwrap().iter().map(|o| o.input.body.clone()).collect::<Vec<_>>();
    for text in ["가", "가나", "가나다"] {
        assert_eq!(s.set_body(&id, d("2027-01-05"), text).unwrap(), id);
    }
    assert_eq!(body(&s), ["가나다"]);
    s.undo().unwrap();
    assert_eq!(body(&s), [""]);
    // 반복 일정은 그날만 떼어내 적고, 돌려받은 ID로 이어 쓴다
    let id = s.create_event(every("FREQ=DAILY", "2027-02-01T10:00", "2027-02-01T11:00")).unwrap();
    let day = d("2027-02-02");
    let one = s.set_body(&id, day, "기록").unwrap();
    assert_ne!(one, id);
    assert_eq!(s.set_body(&one, day, "기록 더").unwrap(), one);
    let list = s.occurrences(d("2027-02-01"), d("2027-02-04")).unwrap();
    assert_eq!(list.iter().map(|o| o.input.body.as_str()).collect::<Vec<_>>(), ["", "기록 더", ""]);
    assert!(s.set_body("없음", day, "x").is_err());
}

fn at(s: &str) -> chrono::NaiveDateTime {
    wall::parse(s).unwrap()
}
fn task(title: &str) -> Task {
    Task { id: String::new(), category_id: "todo".into(), title: title.into(), body: String::new(), due: None, start: None, minutes: 30, done_at: None, remind: None }
}

#[test]
fn 할_일을_만들고_끝내고_지우고_되살린다() {
    let dir = Dir::new("task");
    let mut s = dir.open();
    let (from, to) = (d("2020-01-01"), d("2020-02-01"));
    let id = s.add_task(&task("보고서")).unwrap();
    let mut t = s.tasks(from, to).unwrap().remove(0);
    assert_eq!((t.id.as_str(), t.place()), (id.as_str(), None));
    t.due = Some(d("2027-01-08"));
    assert!(t.place().unwrap().all_day);
    t.start = Some(at("2027-01-07T14:00"));
    assert_eq!(t.place().unwrap().end, at("2027-01-07T14:30"));
    s.set_task(&t).unwrap();
    // 오래전에 끝낸 일은 그 기간을 볼 때만 나온다
    t.done_at = Some(at("2020-01-05T10:00"));
    s.set_task(&t).unwrap();
    assert_eq!(s.tasks(from, to).unwrap().len(), 1);
    assert_eq!(s.tasks(d("2021-01-01"), d("2021-02-01")).unwrap().len(), 0);
    s.set_body(&format!("task:{id}"), d("2027-01-07"), "메모").unwrap();
    s.delete_category("todo").unwrap();
    s.delete_task(&id).unwrap();
    assert!(s.set_task(&t).is_err());
    let bin = s.trash().unwrap();
    assert_eq!((bin.len(), bin[0].id.clone(), bin[0].days_left), (1, format!("task:{id}"), 7));
    s.restore_event(&bin[0].id).unwrap();
    let back = s.tasks(from, to).unwrap().remove(0);
    assert_eq!((back.body.as_str(), back.category_id.as_str()), ("메모", BASE_CATEGORY));
    s.delete_task(&id).unwrap();
    s.undo().unwrap();
    assert_eq!(s.tasks(from, to).unwrap().len(), 1);
    s.delete_task(&id).unwrap();
    s.purge(&[format!("task:{id}")]).unwrap();
    assert!(s.trash().unwrap().is_empty() && s.tasks(from, to).unwrap().is_empty());
}

#[test]
fn 전체_검색() {
    let dir = Dir::new("search");
    let mut s = dir.open();
    let body = r#"{"type":"doc","content":[{"type":"heading","content":[{"type":"text","text":"Decision"}]},{"type":"paragraph","content":[{"type":"text","text":"예산"},{"type":"text","marks":[{"type":"bold"}],"text":"안 확정"}]}]}"#;
    s.create_event(EventInput { body: body.into(), location: "3층".into(), ..ev("팀 회의", "2027-01-05T10:00", "2027-01-05T11:00") }).unwrap();
    s.create_event(EventInput { repeat_until: Some(d("2026-01-20")), ..every("FREQ=WEEKLY", "2026-01-05T10:00", "2026-01-05T11:00") }).unwrap();
    s.add_task(&Task { due: Some(d("2027-01-06")), ..task("예산 보고") }).unwrap();
    let find = |q: &str| {
        let r = s.search(q).unwrap();
        (r.events.iter().map(|e| e.item.input.title.clone()).collect::<Vec<_>>(), r.tasks.len())
    };
    // 굵은 글씨로 나뉜 낱말도 한 낱말로 찾고, 두 글자와 대소문자도 된다
    assert_eq!(find("예산안"), (vec!["팀 회의".to_string()], 0));
    assert_eq!(find("예산"), (vec!["팀 회의".to_string()], 1));
    assert_eq!(find("decision 3층").0.len(), 1);
    // 문서 형식에 쓰는 이름은 찾지 않는다
    assert_eq!((find("paragraph").0.len(), find("  ").0.len(), find("없는말").0.len()), (0, 0, 0));
    assert!(s.search("확정").unwrap().events[0].snippet.contains("예산안 확정"));
    // 끝난 반복 일정은 마지막 회차를 보여준다
    assert_eq!(s.search("반복").unwrap().events[0].item.date, d("2026-01-19"));
}

#[test]
fn 알림은_때가_되면_한_번만_나오고_놓친_것은_끝나기_전까지_알린다() {
    let dir = Dir::new("remind");
    let mut s = dir.open();
    let mut r = Reminder::default();
    let mut due = |s: &mut Store, t: &str| r.due(s, at(t)).unwrap().into_iter().map(|a| a.title).collect::<Vec<_>>();
    assert!(due(&mut s, "2027-01-05T08:00").is_empty());
    s.create_event(ev("기본", "2027-01-05T10:00", "2027-01-05T11:00")).unwrap();
    s.create_event(EventInput { remind: Some(60), ..ev("한 시간 전", "2027-01-05T10:00", "2027-01-05T11:00") }).unwrap();
    s.create_event(EventInput { remind: Some(REMIND_OFF), ..ev("끔", "2027-01-05T10:00", "2027-01-05T11:00") }).unwrap();
    s.create_event(EventInput { remind: Some(1440), ..every("FREQ=DAILY", "2027-01-06T10:00", "2027-01-06T10:30") }).unwrap();
    s.create_event(EventInput { all_day: true, ..ev("종일", "2027-01-06T00:00", "2027-01-07T00:00") }).unwrap();
    s.add_task(&Task { start: Some(at("2027-01-05T14:00")), ..task("할 일") }).unwrap();
    s.add_task(&Task { start: Some(at("2027-01-05T14:00")), done_at: Some(at("2027-01-05T13:00")), ..task("끝낸 일") }).unwrap();
    assert!(due(&mut s, "2027-01-05T08:59").is_empty());
    assert_eq!(due(&mut s, "2027-01-05T09:00"), ["한 시간 전"]);
    assert!(due(&mut s, "2027-01-05T09:00").is_empty());
    assert_eq!(due(&mut s, "2027-01-05T09:50"), ["기본"]);
    // 절전에서 깨어남: 시작했지만 끝나지 않은 것만, 앱을 다시 켜도 이어진다
    drop(s);
    let mut s = dir.open();
    let mut r = Reminder::default();
    let got: Vec<_> = r.due(&mut s, at("2027-01-05T14:10")).unwrap();
    assert_eq!(got.iter().map(|a| a.title.as_str()).collect::<Vec<_>>(), ["할 일", "반복"]);
    assert_eq!((got[0].text.as_str(), got[1].text.as_str()), ("14:00~14:30", "내일 10:00~10:30"));
    // 5분 뒤 다시
    r.snooze(got[0].clone(), at("2027-01-05T14:15"));
    assert!(r.due(&mut s, at("2027-01-05T14:14")).unwrap().is_empty());
    assert_eq!(r.due(&mut s, at("2027-01-05T14:15")).unwrap().len(), 1);
    // 종일 일정은 당일 오전 9시
    assert_eq!(r.due(&mut s, at("2027-01-06T08:59")).unwrap().len(), 0);
    assert_eq!(r.due(&mut s, at("2027-01-06T09:00")).unwrap()[0].text, "오늘 종일");
}

#[test]
fn holidays_can_be_edited_imported_and_undone() {
    let dir = Dir::new("holidays");
    let mut s = dir.open();
    let mine = |s: &Store| s.holidays().unwrap().mine.iter().map(|(d, n)| format!("{d} {n}")).collect::<Vec<_>>();
    s.set_holiday(d("2027-01-04"), Some(" 창립기념일 ")).unwrap();
    s.set_holiday(d("2027-01-01"), Some("")).unwrap();
    assert_eq!(mine(&s), ["2027-01-01 ", "2027-01-04 창립기념일"]);
    assert_eq!(s.import_holidays("2027-01-04,회사 휴무\n2027-01-05,회사 휴무").unwrap(), 2);
    assert_eq!(mine(&s), ["2027-01-01 ", "2027-01-04 회사 휴무", "2027-01-05 회사 휴무"]);
    assert!(s.undo().unwrap());
    assert_eq!(mine(&s), ["2027-01-01 ", "2027-01-04 창립기념일"]);
    s.set_holiday(d("2027-01-04"), None).unwrap();
    assert_eq!(mine(&s), ["2027-01-01 "]);
    assert!(s.import_holidays("엉뚱한 파일").is_err());
}

#[test]
fn holidays_are_fetched_weekly_and_kept_when_offline() {
    let dir = Dir::new("holiday-fetch");
    let mut s = dir.open();
    let (day, now) = (86400, 1_800_000_000);
    let due = |s: &Store, at| s.holiday_sources(at, false).unwrap().len();
    assert_eq!(due(&s, now), 1);
    s.keep_holidays(now, Some(("구글 캘린더".into(), [(d("2027-01-04"), "임시공휴일".to_owned())].into()))).unwrap();
    assert_eq!([due(&s, now + 6 * day), due(&s, now + 7 * day)], [0, 1]);
    // 받지 못해도 전에 받은 것은 남고, 하루 뒤에 다시 해 본다
    s.keep_holidays(now + 7 * day, None).unwrap();
    let f = s.holidays().unwrap().fetched;
    assert_eq!((f.days.len(), f.failed, f.at), (1, true, Some(now)));
    assert_eq!([due(&s, now + 7 * day + 3600), due(&s, now + 8 * day)], [0, 1]);
    // 회사에서 정한 곳을 먼저 쓰고, 끄면 아무 데도 접속하지 않는다
    s.set_settings(&Settings { holiday_from: r"\\서버\공휴일.csv".into(), ..Default::default() }).unwrap();
    assert_eq!(s.holiday_sources(now + 9 * day, false).unwrap()[0], r"\\서버\공휴일.csv");
    s.set_settings(&Settings { holiday_auto: false, ..Default::default() }).unwrap();
    assert_eq!(due(&s, now + 99 * day), 0);
}

#[test]
fn 되돌린_것을_다시_하고_새로_바꾸면_다시_할_수_없다() {
    let dir = Dir::new("redo");
    let mut s = dir.open();
    let titles = |s: &Store| {
        let mut t: Vec<_> = s.occurrences(d("2027-01-01"), d("2027-02-01")).unwrap().into_iter().map(|o| format!("{} {}", o.input.start.format("%d"), o.input.title)).collect();
        t.sort();
        t.join(", ")
    };
    let a = s.create_event(ev("가", "2027-01-05T10:00", "2027-01-05T11:00")).unwrap();
    let mut daily = ev("매일", "2027-01-10T10:00", "2027-01-10T11:00");
    daily.rrule = Some("FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH".into());
    let r = s.create_event(daily).unwrap();
    s.update_event(&a, d("2027-01-05"), Scope::All, ev("나", "2027-01-06T10:00", "2027-01-06T11:00")).unwrap();
    s.delete_event(&r, d("2027-01-19"), Scope::One).unwrap();
    assert!(!s.redo().unwrap());
    let mut seen = vec![titles(&s)];
    while s.undo().unwrap() {
        seen.push(titles(&s));
    }
    assert_eq!((seen.len(), seen.last().unwrap().as_str()), (5, ""));
    for _ in 0..2 {
        for want in seen.iter().rev().skip(1) {
            assert!(s.redo().unwrap());
            assert_eq!(&titles(&s), want);
        }
        assert!(!s.redo().unwrap());
        for want in &seen[1..] {
            assert!(s.undo().unwrap());
            assert_eq!(&titles(&s), want);
        }
    }
    assert!(s.redo().unwrap());
    s.create_event(ev("새것", "2027-01-07T10:00", "2027-01-07T11:00")).unwrap();
    assert!(!s.redo().unwrap());
    assert!(s.undo().unwrap() && s.redo().unwrap());
    assert_eq!(titles(&s), "05 가, 07 새것");
}

#[test]
fn 직접_정한_반복_규칙() {
    let dir = Dir::new("rules");
    let mut s = dir.open();
    let mut days = |rule: &str, start: &str| {
        let mut e = ev("반복", &format!("{start}T10:00"), &format!("{start}T11:00"));
        e.rrule = Some(rule.into());
        let id = s.create_event(e).unwrap();
        let out: Vec<_> = s.occurrences(d("2027-01-01"), d("2027-04-01")).unwrap().iter().take(4).map(|o| o.input.start.format("%m-%d").to_string()).collect();
        s.delete_event(&id, d("2027-01-01"), Scope::All).unwrap();
        out.join(" ")
    };
    assert_eq!(days("FREQ=WEEKLY;BYDAY=TU,TH", "2027-01-06"), "01-07 01-12 01-14 01-19");
    assert_eq!(days("FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,WE", "2027-01-06"), "01-06 01-25 01-27 02-15");
    assert_eq!(days("FREQ=MONTHLY;BYDAY=-1FR", "2027-01-06"), "01-29 02-26 03-26");
    assert_eq!(days("FREQ=MONTHLY;BYDAY=2TU", "2027-01-13"), "02-09 03-09");
    assert_eq!(days("FREQ=MONTHLY;BYMONTHDAY=-1", "2027-01-06"), "01-31 02-28 03-31");
    assert_eq!(days("FREQ=MONTHLY;INTERVAL=2;BYDAY=2TU", "2027-01-06"), "01-12 03-09");
    assert_eq!(days("FREQ=DAILY;INTERVAL=3", "2027-01-06"), "01-06 01-09 01-12 01-15");
}
