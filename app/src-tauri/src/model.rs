use chrono::{NaiveDate, NaiveDateTime};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

/// 항상 있는 카테고리. 다른 카테고리를 지우면 일정이 여기로 옮겨진다.
pub const BASE_CATEGORY: &str = "base";

/// 화면과 DB에서 함께 쓰는 현지 시각 형식. 예: `2027-01-05T09:30`
pub mod wall {
    use chrono::NaiveDateTime;
    use serde::{de::Error, Deserialize, Deserializer, Serializer};

    pub const FORMAT: &str = "%Y-%m-%dT%H:%M";

    pub fn text(t: &NaiveDateTime) -> String {
        t.format(FORMAT).to_string()
    }
    pub fn parse(s: &str) -> Result<NaiveDateTime, chrono::ParseError> {
        NaiveDateTime::parse_from_str(s, FORMAT)
    }
    pub fn serialize<S: Serializer>(t: &NaiveDateTime, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&text(t))
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<NaiveDateTime, D::Error> {
        parse(&String::deserialize(d)?).map_err(D::Error::custom)
    }
}

/// 사용자가 입력하는 일정 내용.
/// 종일 일정은 시작일 0시부터 마지막 날 다음 날 0시까지로 나타낸다.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EventInput {
    pub category_id: String,
    pub title: String,
    #[serde(default)]
    pub location: String,
    /// Tiptap 문서(JSON). 첫 버전에서 쓴 메모는 일반 글자 그대로 남아 있고 화면에서 문단으로 읽는다.
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub all_day: bool,
    #[serde(with = "wall")]
    pub start: NaiveDateTime,
    #[serde(with = "wall")]
    pub end: NaiveDateTime,
    /// iCalendar RRULE. 끝나는 날은 `repeat_until`에 따로 둔다.
    #[serde(default)]
    pub rrule: Option<String>,
    /// 이날까지 반복한다 (이날 포함)
    #[serde(default)]
    pub repeat_until: Option<NaiveDate>,
}

impl EventInput {
    pub(crate) fn check(&self) -> Result<()> {
        if self.end <= self.start {
            return Err(Error::invalid("종료는 시작보다 늦어야 합니다"));
        }
        let midnight = |t: &NaiveDateTime| t.time() == chrono::NaiveTime::MIN;
        if self.all_day && !(midnight(&self.start) && midnight(&self.end)) {
            return Err(Error::invalid("종일 일정은 날짜 단위여야 합니다"));
        }
        if self.repeat_until.is_some_and(|u| u < self.start.date()) {
            return Err(Error::invalid("반복 종료일은 시작일보다 빠를 수 없습니다"));
        }
        Ok(())
    }
}

/// 저장된 일정
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Event {
    pub id: String,
    /// 일정을 만든 PC의 시간대. 지금은 변환하지 않고 기록만 한다.
    pub tzid: String,
    /// 반복 일정에서 하나만 바꿔 떼어낸 경우 원래 일정
    pub series_id: Option<String>,
    /// 떼어내기 전의 날짜
    pub original_date: Option<NaiveDate>,
    #[serde(flatten)]
    pub input: EventInput,
}

/// 화면에 보이는 일정 하나. 반복 일정은 날짜마다 하나씩 나온다.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Occurrence {
    pub id: String,
    /// 이 회차가 시작하는 날. `id`와 함께 회차를 가리킨다.
    pub date: NaiveDate,
    #[serde(flatten)]
    pub input: EventInput,
}

/// 반복 일정을 바꾸거나 지울 범위
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    One,
    Next,
    All,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Category {
    pub id: String,
    pub name: String,
    pub color: String,
    pub visible: bool,
}

impl Category {
    pub(crate) fn check(&self) -> Result<()> {
        if self.name.trim().is_empty() {
            return Err(Error::invalid("카테고리 이름을 입력하세요"));
        }
        check_color(&self.color)
    }
}

fn check_color(c: &str) -> Result<()> {
    let ok = c.len() == 7 && c.starts_with('#') && c[1..].bytes().all(|b| b.is_ascii_hexdigit());
    ok.then_some(()).ok_or_else(|| Error::invalid("색은 #rrggbb 형식이어야 합니다"))
}

/// 일정을 만들 때 불러오는 틀
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Template {
    #[serde(default)]
    pub id: String,
    pub name: String,
    /// `{날짜}`는 화면에서 일정 날짜로 바꾼다
    pub title: String,
    pub category_id: String,
    pub minutes: u32,
    pub body: String,
}

impl Template {
    pub(crate) fn check(&self) -> Result<()> {
        if self.name.trim().is_empty() {
            return Err(Error::invalid("템플릿 이름을 입력하세요"));
        }
        if !(5..=1440).contains(&self.minutes) {
            return Err(Error::invalid("템플릿 길이는 5분부터 하루까지입니다"));
        }
        Ok(())
    }
}

/// 휴지통에 보이는 항목
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TrashItem {
    pub id: String,
    pub scope: Scope,
    pub days_left: i64,
    pub event: Occurrence,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub design: Design,
    /// 밝기
    pub theme: Theme,
    /// 비어 있으면 테마의 색을 쓴다
    pub accent: String,
    pub shape: Shape,
    pub motion: bool,
    pub density: Density,
    /// 0 일요일, 1 월요일
    pub first_day: u8,
    pub weekend: bool,
    pub work_start: u8,
    pub work_end: u8,
}

macro_rules! choice {
    ($name:ident: $first:ident $(, $rest:ident)*) => {
        #[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
        #[serde(rename_all = "lowercase")]
        pub enum $name { #[default] $first $(, $rest)* }
    };
}
choice!(Design: Minimal, Vivid, Soft, Nord, Rose, Latte, Solar, Contrast);
choice!(Theme: Auto, Light, Dark);
choice!(Shape: Soft, Solid, Bar);
choice!(Density: Normal, Cozy, Tight);

impl Default for Settings {
    fn default() -> Self {
        Self {
            design: Design::Minimal,
            theme: Theme::Auto,
            accent: String::new(),
            shape: Shape::Bar,
            motion: true,
            density: Density::Normal,
            first_day: 1,
            weekend: true,
            work_start: 9,
            work_end: 18,
        }
    }
}

impl Settings {
    pub(crate) fn check(&self) -> Result<()> {
        if !self.accent.is_empty() {
            check_color(&self.accent)?;
        }
        if self.first_day > 1 || self.work_start >= self.work_end || self.work_end > 24 {
            return Err(Error::invalid("설정값이 올바르지 않습니다"));
        }
        Ok(())
    }
}
