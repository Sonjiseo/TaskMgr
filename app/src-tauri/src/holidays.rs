//! 공휴일. 법으로 정해진 날은 화면이 스스로 계산하고(`src/lib/holidays.ts`), 여기서는 계산할 수 없는
//! 임시공휴일을 받아 오거나 사용자가 고친 내용을 저장한다. 받지 못해도 달력은 그대로 쓸 수 있다.

use std::{collections::BTreeMap, time::Duration};

use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{db, Error, Result, Settings, Store};

/// 구글이 공개하는 대한민국 공휴일 달력
const GOOGLE: &str = "https://calendar.google.com/calendar/ical/ko.south_korea%23holiday%40group.v.calendar.google.com/public/basic.ics";
const TIMEOUT: Duration = Duration::from_secs(10);
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_NAME: usize = 40;
/// 다시 받는 간격. 실패했을 때는 하루 뒤에 다시 해 본다.
const EVERY: i64 = 7 * 24 * 60 * 60;
const RETRY: i64 = 24 * 60 * 60;

pub type Days = BTreeMap<NaiveDate, String>;

/// 밖에서 받아 온 공휴일
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Fetched {
    pub days: Days,
    /// 마지막으로 받은 시각과 곳
    pub at: Option<i64>,
    pub from: String,
    pub tried: i64,
    /// 마지막에 받지 못했는지
    pub failed: bool,
}

#[derive(Debug, Serialize)]
pub struct Holidays {
    pub fetched: Fetched,
    /// 사용자가 정한 날. 이름이 비어 있으면 쉬지 않는 날이다.
    pub mine: Days,
}

impl Store {
    pub fn holidays(&self) -> Result<Holidays> {
        Ok(Holidays { fetched: self.fetched()?, mine: db::holidays(&self.db)? })
    }

    fn fetched(&self) -> Result<Fetched> {
        Ok(db::meta(&self.db, "holidays")?.and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default())
    }

    /// 이름을 주지 않으면 사용자가 정한 내용을 지워 원래대로 돌린다.
    pub fn set_holiday(&mut self, day: NaiveDate, name: Option<&str>) -> Result<()> {
        self.change(None, |tx| db::set_holiday(tx, day, name.map(clean).as_deref()))
    }

    /// 파일에서 읽은 공휴일을 더하고, 몇 개인지 돌려준다.
    pub fn import_holidays(&mut self, text: &str) -> Result<usize> {
        let days = parse(text);
        if days.is_empty() {
            return Err(Error::invalid("파일에서 공휴일을 찾지 못했습니다. ICS, JSON, CSV 파일을 고르세요"));
        }
        self.change(None, |tx| days.iter().try_for_each(|(d, n)| db::set_holiday(tx, *d, Some(n))))?;
        Ok(days.len())
    }

    /// 지금 받아 올 때가 됐으면 받을 곳을 차례대로 돌려준다.
    pub fn holiday_sources(&self, now: i64, force: bool) -> Result<Vec<String>> {
        let (set, last) = (self.settings()?, self.fetched()?);
        let wait = if last.failed { RETRY } else { EVERY };
        let due = force || (set.holidays && set.holiday_auto && (now - last.tried >= wait || now < last.tried));
        Ok(if due { sources(&set) } else { Vec::new() })
    }

    /// 받은 결과를 남긴다. 실패하면 전에 받은 것을 계속 쓴다.
    pub fn keep_holidays(&mut self, now: i64, got: Option<(String, Days)>) -> Result<()> {
        let mut f = self.fetched()?;
        f.tried = now;
        f.failed = got.is_none();
        if let Some((from, days)) = got {
            (f.at, f.from, f.days) = (Some(now), from, days);
        }
        db::set_meta(&self.db, "holidays", &serde_json::to_string(&f)?)
    }
}

/// 회사에서 정한 곳이 있으면 먼저 쓰고, 안 되면 구글에서 받는다.
fn sources(set: &Settings) -> Vec<String> {
    [set.holiday_from.trim(), GOOGLE].into_iter().filter(|s| !s.is_empty()).map(Into::into).collect()
}

/// 되는 곳이 나올 때까지 차례대로 받아 본다.
pub async fn fetch(sources: &[String]) -> Option<(String, Days)> {
    for from in sources {
        match read(from).await {
            Ok(bytes) => {
                let days = parse(&decode(&bytes));
                if !days.is_empty() {
                    return Some((if from == GOOGLE { "구글 캘린더".into() } else { from.clone() }, days));
                }
                eprintln!("공휴일이 없는 응답: {from}");
            }
            Err(e) => eprintln!("공휴일을 받지 못했습니다({from}): {e}"),
        }
    }
    None
}

async fn read(from: &str) -> std::result::Result<Vec<u8>, String> {
    if !(from.starts_with("http://") || from.starts_with("https://")) {
        // 공유 폴더의 파일. 끊긴 네트워크 드라이브는 오래 멈추므로 기다리는 시간을 정한다
        let path = from.to_owned();
        let read = tokio::task::spawn_blocking(move || {
            use std::io::Read;
            let mut out = Vec::new();
            std::fs::File::open(path)?.take(MAX_BYTES as u64).read_to_end(&mut out)?;
            Ok::<_, std::io::Error>(out)
        });
        return tokio::time::timeout(TIMEOUT, read).await.map_err(|_| "응답 없음")?.map_err(|e| e.to_string())?.map_err(|e| e.to_string());
    }
    let run = async {
        let client = reqwest::Client::builder().timeout(TIMEOUT).build()?;
        let mut res = client.get(from).send().await?.error_for_status()?;
        let mut out = Vec::new();
        while let Some(part) = res.chunk().await? {
            out.extend_from_slice(&part);
            if out.len() > MAX_BYTES {
                break;
            }
        }
        Ok::<_, reqwest::Error>(out)
    };
    run.await.map_err(|e| e.to_string())
}

/// 엑셀에서 저장한 CSV는 UTF-8이 아닐 때가 많다.
fn decode(bytes: &[u8]) -> String {
    let text = std::str::from_utf8(bytes).map(Into::into).unwrap_or_else(|_| encoding_rs::EUC_KR.decode(bytes).0.into_owned());
    text.trim_start_matches('\u{feff}').to_owned()
}

fn clean(name: &str) -> String {
    name.trim().chars().filter(|c| !c.is_control()).take(MAX_NAME).collect()
}

/// `2027-01-01`, `20270101`, `2027.1.1`, `2027/01/01`
fn date(s: &str) -> Option<NaiveDate> {
    let s = s.trim();
    if s.len() >= 8 && s.is_char_boundary(8) && s[..8].bytes().all(|b| b.is_ascii_digit()) {
        return NaiveDate::parse_from_str(&s[..8], "%Y%m%d").ok();
    }
    let mut n = s.split(['-', '.', '/']).map(|p| p.trim().split('T').next().unwrap_or_default().parse::<u32>().ok());
    let (y, m, d) = (n.next()??, n.next()??, n.next()??);
    (1900..2200).contains(&y).then(|| NaiveDate::from_ymd_opt(y as i32, m, d))?
}

/// 내용을 보고 ICS, JSON, CSV를 구별한다.
pub fn parse(text: &str) -> Days {
    let mut out = Days::new();
    if text.contains("BEGIN:VCALENDAR") {
        ics(text, &mut out);
    } else if let Ok(v) = serde_json::from_str::<Value>(text) {
        json(&v, &mut out);
    } else if !text.trim_start().starts_with('<') {
        // 차단 안내 페이지(HTML)를 CSV로 읽지 않는다
        for line in text.lines() {
            let mut cells = line.split([',', '\t', ';']).map(|c| c.trim().trim_matches('"'));
            if let (Some(d), Some(name)) = (cells.next().and_then(date), cells.next()) {
                put(&mut out, d, name);
            }
        }
    }
    out
}

fn put(out: &mut Days, day: NaiveDate, name: &str) {
    let name = clean(name);
    if !name.is_empty() {
        out.entry(day).or_insert(name);
    }
}

fn ics(text: &str, out: &mut Days) {
    // 긴 줄은 다음 줄 앞에 빈칸을 두어 이어 쓴다
    let text = text.replace("\r\n", "\n").replace("\n ", "").replace("\n\t", "");
    for event in text.split("BEGIN:VEVENT").skip(1) {
        let event = event.split("END:VEVENT").next().unwrap_or_default();
        let get = |key: &str| {
            event.lines().find_map(|l| {
                let (head, value) = l.split_once(':')?;
                (head.split(';').next() == Some(key)).then_some(value)
            })
        };
        // 구글은 쉬지 않는 기념일도 함께 준다
        if get("DESCRIPTION").is_some_and(|d| d.contains("기념일") || d.starts_with("Observance")) {
            continue;
        }
        let (Some(from), Some(name)) = (get("DTSTART").and_then(date), get("SUMMARY")) else { continue };
        let name = name.replace("\\,", ",").replace("\\;", ";").replace("\\\\", "\\");
        let days = get("DTEND").and_then(date).map_or(1, |to| (to - from).num_days()).clamp(1, 14);
        for day in from.iter_days().take(days as usize) {
            put(out, day, &name);
        }
    }
}

/// `{"date": "2027-01-01", "name": "신정"}` 목록이나 공공데이터포털의 특일 정보 응답.
/// 겉모양이 달라도 날짜와 이름이 함께 있는 항목을 찾는다.
fn json(v: &Value, out: &mut Days) {
    match v {
        Value::Array(list) => list.iter().for_each(|v| json(v, out)),
        Value::Object(o) => {
            let get = |keys: [&str; 3]| {
                keys.iter().find_map(|k| o.get(*k)).and_then(|v| v.as_str().map(Into::into).or_else(|| v.as_u64().map(|n| n.to_string())))
            };
            let (day, name) = (get(["date", "locdate", "day"]), get(["name", "dateName", "title"]));
            if let (Some(day), Some(name)) = (day.as_deref().and_then(date), name) {
                if o.get("isHoliday").and_then(Value::as_str) != Some("N") {
                    put(out, day, &name);
                }
                return;
            }
            for (k, v) in o {
                // `{"2027-01-01": "신정"}`
                match (date(k), v.as_str()) {
                    (Some(d), Some(name)) => put(out, d, name),
                    _ => json(v, out),
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list(text: &str) -> Vec<String> {
        parse(text).iter().map(|(d, n)| format!("{d} {n}")).collect()
    }

    #[test]
    fn reads_calendars_from_several_places() {
        let ics = "BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270206\r\nDTEND;VALUE=DATE:20270209\r\nDESCRIPTION:공휴일\r\nSUMMARY:설날 \r\n 연휴\r\nEND:VEVENT\r\n\
                   BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:20270508\r\nDESCRIPTION:기념일\\n숨기려면\r\nSUMMARY:어버이날\r\nEND:VEVENT\r\nEND:VCALENDAR";
        assert_eq!(list(ics), ["2027-02-06 설날 연휴", "2027-02-07 설날 연휴", "2027-02-08 설날 연휴"]);
        let api = r#"{"response":{"body":{"items":{"item":[{"dateName":"임시공휴일","isHoliday":"Y","locdate":20270104},{"dateName":"식목일","isHoliday":"N","locdate":20270405}]}}}}"#;
        assert_eq!(list(api), ["2027-01-04 임시공휴일"]);
        assert_eq!(list(r#"[{"date":"2027-01-04","name":"창립기념일"}]"#), ["2027-01-04 창립기념일"]);
        assert_eq!(list(r#"{"2027-01-04":"창립기념일"}"#), ["2027-01-04 창립기념일"]);
        assert_eq!(list("날짜,이름\n2027.1.4,창립기념일\n\"2027-10-01\",\"휴무\"\n2027-13-01,없는 날"), ["2027-01-04 창립기념일", "2027-10-01 휴무"]);
        assert!(list("<html>\n2027-01-04,차단된 사이트</html>").is_empty());
        let (euc, ..) = encoding_rs::EUC_KR.encode("2027-01-04,창립기념일");
        assert_eq!(list(&decode(&euc)), ["2027-01-04 창립기념일"]);
    }

    #[test]
    fn falls_back_to_the_next_source() {
        let dir = std::env::temp_dir().join(format!("team-calendar-holidays-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("휴일.csv");
        std::fs::write(&file, "2027-01-04,임시공휴일").unwrap();
        let of = |s: &[&str]| s.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let run = |s: Vec<String>| tokio::runtime::Runtime::new().unwrap().block_on(fetch(&s));
        let file = file.to_str().unwrap();
        // 막힌 주소, 없는 파일을 지나 되는 곳에서 받는다
        let got = run(of(&["http://127.0.0.1:9/x", "/없는/파일", file])).unwrap();
        assert_eq!((got.0.as_str(), got.1.len()), (file, 1));
        assert!(run(of(&["http://127.0.0.1:9/x"])).is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }
}
