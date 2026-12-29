//! 알림. 언제 무엇을 알릴지만 정하고, 보여주는 일은 앱이 한다.

use chrono::{Duration, NaiveDate, NaiveDateTime, Timelike};
use serde::{Deserialize, Serialize};

use crate::{db, store::TASK, wall, EventInput, Result, Store, REMIND_OFF};

const LAST: &str = "alerted";
/// 오래 꺼 두었다가 켜도 이보다 전의 일은 살피지 않는다
const CATCH_UP: Duration = Duration::days(7);

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Alert {
    /// 할 일이면 앞에 `task:`가 붙는다
    pub id: String,
    pub date: NaiveDate,
    pub title: String,
    /// `10:00~11:00, 3층 회의실`
    pub text: String,
    #[serde(with = "wall")]
    pub end: NaiveDateTime,
}

#[derive(Default)]
pub struct Reminder {
    snoozed: Vec<(NaiveDateTime, Alert)>,
}

impl Reminder {
    pub fn snooze(&mut self, alert: Alert, until: NaiveDateTime) {
        self.snoozed.push((until, alert));
    }

    /// 지난번에 살핀 뒤로 알릴 때가 된 것. 절전에서 깨어났으면 그사이 놓친 것 중 아직 끝나지 않은 일정이 나온다.
    pub fn due(&mut self, store: &mut Store, now: NaiveDateTime) -> Result<Vec<Alert>> {
        let now = now.with_second(0).and_then(|t| t.with_nanosecond(0)).unwrap_or(now);
        let last = db::meta(&store.db, LAST)?.and_then(|t| wall::parse(&t).ok()).unwrap_or(now);
        let mut out = vec![];
        if last < now {
            out = store.alerts(last.max(now - CATCH_UP), now)?;
        }
        // 시계를 뒤로 돌렸으면 거기서부터 다시 센다
        if last != now || db::meta(&store.db, LAST)?.is_none() {
            db::set_meta(&store.db, LAST, &wall::text(&now))?;
        }
        let (ready, wait) = std::mem::take(&mut self.snoozed).into_iter().partition(|(at, _)| *at <= now);
        self.snoozed = wait;
        out.extend(Vec::into_iter(ready).map(|(_, a)| a));
        Ok(out)
    }
}

fn describe(i: &EventInput, now: NaiveDateTime) -> String {
    let day = |t: NaiveDateTime| match (t.date() - now.date()).num_days() {
        0 => "오늘".into(),
        1 => "내일".into(),
        _ => t.format("%-m월 %-d일").to_string(),
    };
    let when = if i.all_day {
        format!("{} 종일", day(i.start))
    } else {
        let prefix = if i.start.date() == now.date() { String::new() } else { format!("{} ", day(i.start)) };
        format!("{prefix}{}~{}", i.start.format("%H:%M"), i.end.format("%H:%M"))
    };
    if i.location.is_empty() { when } else { format!("{when}, {}", i.location) }
}

impl Store {
    /// `after`보다 뒤, `now`까지 사이에 알려야 하고 아직 끝나지 않은 일정과 할 일
    pub fn alerts(&self, after: NaiveDateTime, now: NaiveDateTime) -> Result<Vec<Alert>> {
        let set = self.settings()?;
        let lead = |i: &EventInput| i.remind.unwrap_or(if i.all_day { set.remind_day } else { set.remind });
        let ready = |i: &EventInput| {
            let lead = lead(i);
            let at = i.start - Duration::minutes(lead as i64);
            lead != REMIND_OFF && at > after && at <= now && i.end > now
        };
        let from = after.date() - Duration::days(1);
        let mut out: Vec<(NaiveDateTime, Alert)> = vec![];
        let mut push = |id: String, date, i: &EventInput| {
            if ready(i) {
                out.push((i.start, Alert { id, date, title: i.title.clone(), text: describe(i, now), end: i.end }));
            }
        };
        for o in self.occurrences(from, now.date() + Duration::days(9))? {
            push(o.id, o.date, &o.input);
        }
        for t in db::tasks(&self.db, "deleted_at IS NULL AND done_at IS NULL AND coalesce(start, due) >= ?1", [from.to_string()])? {
            if let Some(i) = t.place() {
                push(format!("{TASK}{}", t.id), i.start.date(), &i);
            }
        }
        out.sort_by_key(|(at, _)| *at);
        Ok(out.into_iter().map(|(_, a)| a).collect())
    }
}
