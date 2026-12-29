//! 전체 검색. 개인 일정 규모에서는 모두 읽어 비교해도 충분히 빠르다.

use chrono::{Duration, Local, NaiveDate, NaiveDateTime};
use serde::Serialize;
use serde_json::Value;

use crate::{db, repeat, store::occurrence, Event, Occurrence, Result, Store, Task};

const MAX: usize = 60;

#[derive(Debug, Serialize)]
pub struct Found<T> {
    #[serde(flatten)]
    pub item: T,
    /// 본문에서 찾은 곳의 앞뒤
    pub snippet: String,
}

#[derive(Debug, Serialize)]
pub struct Results {
    pub events: Vec<Found<Occurrence>>,
    pub tasks: Vec<Found<Task>>,
}

/// 본문에서 글자만 꺼낸다. 문단이 바뀌면 띄어 쓴다.
pub(crate) fn plain(body: &str) -> String {
    fn walk(v: &Value, out: &mut String) {
        if let Some(t) = v["text"].as_str() {
            out.push_str(t);
        }
        for c in v["content"].as_array().into_iter().flatten() {
            walk(c, out);
        }
        if v["type"] != "text" && !out.ends_with(' ') && !out.is_empty() {
            out.push(' ');
        }
    }
    match serde_json::from_str::<Value>(body) {
        Ok(v) if v["type"] == "doc" => {
            let mut out = String::new();
            walk(&v, &mut out);
            out.trim_end().into()
        }
        // 첫 버전에서 쓴 일반 글자 메모
        _ => body.replace('\n', " "),
    }
}

/// 낱말이 모두 있으면 찾은 것이다. 본문에서 찾았으면 그 앞뒤를 함께 돌려준다.
pub(crate) fn matches(words: &[String], head: &str, body: &str) -> Option<String> {
    let (head, text) = (head.to_lowercase(), plain(body));
    let low = text.to_lowercase();
    if !words.iter().all(|w| head.contains(w) || low.contains(w)) {
        return None;
    }
    let Some(at) = words.iter().find_map(|w| (!head.contains(w)).then(|| low.find(w)).flatten()) else {
        return Some(text.chars().take(80).collect());
    };
    // 소문자로 바꾸며 바이트 길이가 달라지는 글자가 있을 수 있어 글자 수로 센다
    let n = low[..at].chars().count().saturating_sub(24);
    let cut: String = text.chars().skip(n).take(80).collect();
    Some(if n > 0 { format!("…{cut}") } else { cut })
}

pub(crate) fn words(q: &str) -> Vec<String> {
    q.to_lowercase().split_whitespace().map(Into::into).collect()
}

/// 반복 일정은 다음 회차를, 이미 끝났으면 마지막 회차를 보여준다.
pub(crate) fn nearest(e: &Event, skip: &[NaiveDate], now: NaiveDate) -> Result<Option<Occurrence>> {
    let at = now.and_time(Default::default());
    let year = Duration::days(400);
    let seen = |s: &NaiveDateTime| !skip.contains(&s.date());
    let next = repeat::starts(e, at, at + year)?.into_iter().find(seen);
    let found = match next {
        Some(s) => Some(s),
        None => {
            let until = e.input.repeat_until.map_or(at, |u| u.succ_opt().unwrap_or(u).and_time(Default::default()));
            repeat::starts(e, (until - year).min(e.input.start), until)?.into_iter().rfind(seen)
        }
    };
    Ok(found.map(|s| occurrence(e, s.date())))
}

impl Store {
    pub fn search(&self, q: &str) -> Result<Results> {
        let words = words(q);
        let mut out = Results { events: vec![], tasks: vec![] };
        if words.is_empty() {
            return Ok(out);
        }
        let now = Local::now().naive_local();
        let names: std::collections::HashMap<_, _> = self.categories()?.into_iter().map(|c| (c.id, c.name)).collect();
        let name = |id: &str| names.get(id).map_or("", |n| n.as_str());
        for e in db::events(&self.db, "1", [])? {
            let i = &e.input;
            let Some(snippet) = matches(&words, &format!("{} {} {}", i.title, i.location, name(&i.category_id)), &i.body) else { continue };
            let skip = if i.rrule.is_some() { db::exdates(&self.db, &e.id)? } else { vec![] };
            if let Some(item) = nearest(&e, &skip, now.date())? {
                out.events.push(Found { item, snippet });
            }
        }
        for item in db::tasks(&self.db, "deleted_at IS NULL", [])? {
            if let Some(snippet) = matches(&words, &format!("{} {}", item.title, name(&item.category_id)), &item.body) {
                out.tasks.push(Found { item, snippet });
            }
        }
        // 지금과 가까운 것부터
        out.events.sort_by_key(|f| (f.item.input.start - now).abs());
        out.events.truncate(MAX);
        out.tasks.sort_by_key(|f| f.item.done_at.is_some());
        out.tasks.truncate(MAX);
        Ok(out)
    }
}
