//! 반복 일정의 날짜 계산. 현지 시각을 그대로 써서 서머타임이나 시간대의 영향을 받지 않는다.

use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime};
use rrule::{RRuleSet, Tz};

use crate::{Error, Event, EventInput, Result};

fn tz(t: NaiveDateTime) -> DateTime<Tz> {
    t.and_utc().with_timezone(&Tz::UTC)
}

fn set(start: NaiveDateTime, rule: &str) -> Result<RRuleSet> {
    let bad = || Error::invalid("지원하지 않는 반복 규칙입니다");
    // 끝나는 날은 따로 저장하므로 규칙 안에 있으면 안 된다
    if rule.contains(['\n', '\r']) || rule.contains("UNTIL") || rule.contains("COUNT") {
        return Err(bad());
    }
    format!("DTSTART:{}Z\nRRULE:{rule}", start.format("%Y%m%dT%H%M%S"))
        .parse()
        .map_err(|_| bad())
}

/// `from`부터 `to` 전까지의 기간과 겹치는 회차의 시작 시각
pub fn starts(e: &Event, from: NaiveDateTime, to: NaiveDateTime) -> Result<Vec<NaiveDateTime>> {
    let i = &e.input;
    let length = i.end - i.start;
    let hit = |s: &NaiveDateTime| {
        *s < to && *s + length > from && i.repeat_until.is_none_or(|u| s.date() <= u)
    };
    let Some(rule) = &i.rrule else {
        return Ok([i.start].into_iter().filter(|s| *s < to && *s + length > from).collect());
    };
    let found = set(i.start, rule)?.after(tz(from - length)).before(tz(to)).all(2000);
    Ok(found.dates.iter().map(|d| d.naive_utc()).filter(hit).collect())
}

/// 시작일이 규칙에 맞지 않으면(예: 토요일에 시작하는 평일 반복) 첫 회차로 옮긴다.
pub fn normalize(input: &mut EventInput) -> Result<()> {
    let Some(rule) = &input.rrule else {
        input.repeat_until = None;
        return Ok(());
    };
    let none = || Error::invalid("이 규칙으로 반복되는 날짜가 없습니다");
    let first = set(input.start, rule)?.all(1).dates.first().ok_or_else(none)?.naive_utc();
    if input.repeat_until.is_some_and(|u| first.date() > u) {
        return Err(none());
    }
    let moved = first - input.start;
    input.start += moved;
    input.end += moved;
    Ok(())
}

/// 회차 하나의 내용
pub fn at(e: &Event, date: NaiveDate) -> EventInput {
    let mut i = e.input.clone();
    let length = i.end - i.start;
    i.start = date.and_time(i.start.time());
    i.end = i.start + length;
    i
}

pub fn days(d: Duration) -> i64 {
    d.num_days()
}
