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

/// 비어 있을 수 있는 현지 시각
pub mod wall_opt {
    use chrono::NaiveDateTime;
    use serde::{de::Error, Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<S: Serializer>(t: &Option<NaiveDateTime>, s: S) -> Result<S::Ok, S::Error> {
        t.as_ref().map(super::wall::text).serialize(s)
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<NaiveDateTime>, D::Error> {
        Option::<String>::deserialize(d)?.map(|t| super::wall::parse(&t).map_err(D::Error::custom)).transpose()
    }
}

/// `remind`에 넣으면 알리지 않는다. 다른 값은 시작하기 몇 분 전인지를 뜻하고,
/// 종일 일정은 0시부터 세므로 당일 오전 9시가 -540이 된다.
pub const REMIND_OFF: i32 = -1;
const REMIND_MAX: i32 = 7 * 24 * 60;
fn check_remind(minutes: i32) -> Result<()> {
    (-1440..=REMIND_MAX).contains(&minutes).then_some(()).ok_or_else(|| Error::invalid("알림 시각이 올바르지 않습니다"))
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
    /// 비어 있으면 설정의 기본값을 따른다
    #[serde(default)]
    pub remind: Option<i32>,
    /// 카테고리를 공유해도 이 일정은 보내지 않는다
    #[serde(default)]
    pub private: bool,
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
        if let Some(m) = self.remind {
            check_remind(m)?;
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

/// 할 일. 시간을 정하면(`start`) 시간표에, 기한만 있으면(`due`) 그날의 종일 칸에 보인다.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Task {
    #[serde(default)]
    pub id: String,
    pub category_id: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub due: Option<NaiveDate>,
    #[serde(default, with = "wall_opt")]
    pub start: Option<NaiveDateTime>,
    pub minutes: u32,
    #[serde(default, with = "wall_opt")]
    pub done_at: Option<NaiveDateTime>,
    #[serde(default)]
    pub remind: Option<i32>,
}

impl Task {
    pub(crate) fn check(&self) -> Result<()> {
        if self.title.trim().is_empty() {
            return Err(Error::invalid("할 일을 입력하세요"));
        }
        if !(5..=1440).contains(&self.minutes) {
            return Err(Error::invalid("할 일의 길이는 5분부터 하루까지입니다"));
        }
        self.remind.map_or(Ok(()), check_remind)
    }
    /// 달력에 놓이는 자리. 기한도 시간도 없으면 달력에 없다.
    pub fn place(&self) -> Option<EventInput> {
        let start = self.start.or_else(|| self.due.map(|d| d.and_time(Default::default())))?;
        Some(EventInput {
            category_id: self.category_id.clone(),
            title: self.title.clone(),
            location: String::new(),
            body: self.body.clone(),
            all_day: self.start.is_none(),
            start,
            end: start + chrono::Duration::minutes(if self.start.is_some() { self.minutes as i64 } else { 1440 }),
            rrule: None,
            repeat_until: None,
            remind: self.remind,
            private: false,
        })
    }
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
    /// 화면 전체의 크기
    pub scale: Scale,
    /// 일정을 눌렀을 때 나오는 미리보기의 크기
    pub preview: Preview,
    /// 0 일요일, 1 월요일
    pub first_day: u8,
    pub weekend: bool,
    pub work_start: u8,
    pub work_end: u8,
    /// 따로 정하지 않은 일정의 알림. 시간이 있는 일정과 종일 일정을 나눈다
    pub remind: i32,
    pub remind_day: i32,
    /// 장소를 적을 때 전에 쓴 장소를 보여 준다
    pub places: bool,
    /// 공휴일을 달력에 보인다
    pub holidays: bool,
    /// 임시공휴일을 인터넷이나 아래에 정한 곳에서 받아 온다
    pub holiday_auto: bool,
    /// 회사에서 정한 주소나 공유 폴더의 파일. 비어 있으면 인터넷에서만 받는다
    pub holiday_from: String,
    /// 본문의 기본 글꼴. 비어 있으면 Pretendard
    pub font: String,
    /// 다른 프로그램을 쓰다가 빠른 입력을 여는 단축키. 비어 있으면 쓰지 않는다
    pub hotkey: String,
    /// 창을 닫아도 트레이에 남는다
    pub tray: bool,
    /// Windows에 로그인할 때 시작한다
    pub autostart: bool,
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
choice!(Scale: Normal, Small);
choice!(Preview: Normal, Small, Large);

impl Default for Settings {
    fn default() -> Self {
        Self {
            design: Design::Minimal,
            theme: Theme::Auto,
            accent: String::new(),
            shape: Shape::Bar,
            motion: true,
            density: Density::Normal,
            scale: Scale::Normal,
            preview: Preview::Normal,
            first_day: 1,
            weekend: true,
            work_start: 9,
            work_end: 18,
            remind: 10,
            remind_day: -540,
            places: true,
            holidays: true,
            holiday_auto: true,
            holiday_from: String::new(),
            font: String::new(),
            hotkey: "Ctrl+Alt+N".into(),
            tray: true,
            autostart: true,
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
        check_remind(self.remind)?;
        check_remind(self.remind_day)?;
        if self.font.len() > 20 || !self.font.bytes().all(|b| b.is_ascii_alphanumeric()) || self.holiday_from.len() > 500 {
            return Err(Error::invalid("설정값이 올바르지 않습니다"));
        }
        Ok(())
    }
}
