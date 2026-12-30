/** 날짜는 `2027-01-05`, 시각은 `2027-01-05T09:30` 문자열로 다룬다. 시간대 변환이 끼어들 자리가 없다. */
export type Day = string;
export type Wall = string;

export const WEEKDAYS = '일월화수목금토';
const pad = (n: number) => String(n).padStart(2, '0');
const utc = (d: Day) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));

export const addDays = (d: Day, n: number): Day => new Date(utc(d) + n * 864e5).toISOString().slice(0, 10);
export const diffDays = (from: Day, to: Day) => Math.round((utc(to) - utc(from)) / 864e5);
export const weekday = (d: Day) => new Date(utc(d)).getUTCDay();
export const isWeekend = (d: Day) => weekday(d) % 6 === 0;
export const parts = (d: Day) => ({ y: +d.slice(0, 4), m: +d.slice(5, 7), d: +d.slice(8, 10) });

export const dayOf = (w: Wall): Day => w.slice(0, 10);
export const minutesOf = (w: Wall) => +w.slice(11, 13) * 60 + +w.slice(14, 16);
/** `min`은 24시간을 넘거나 음수여도 된다 */
export const wall = (d: Day, min = 0): Wall => {
  const days = Math.floor(min / 1440);
  const m = min - days * 1440;
  return `${days ? addDays(d, days) : d}T${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
};
export const minutesBetween = (a: Wall, b: Wall) =>
  diffDays(dayOf(a), dayOf(b)) * 1440 + minutesOf(b) - minutesOf(a);

export const nowWall = (t = new Date()): Wall =>
  `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}T${pad(t.getHours())}:${pad(t.getMinutes())}`;
export const today = (): Day => dayOf(nowWall());

export const monthStart = (d: Day): Day => `${d.slice(0, 7)}-01`;
export const addMonths = (d: Day, n: number): Day => {
  const { y, m } = parts(d);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
};
export const weekStart = (d: Day, first: number): Day => addDays(d, -((weekday(d) - first + 7) % 7));
export const daysFrom = (d: Day, n: number): Day[] => Array.from({ length: n }, (_, i) => addDays(d, i));

/** 분을 `9:05`로. 하루의 끝은 `24:00`으로 쓴다. */
export const clock = (min: number) => `${Math.floor(min / 60)}:${pad(min % 60)}`;
export const dayLabel = (d: Day) => {
  const p = parts(d);
  return `${p.m}월 ${p.d}일 (${WEEKDAYS[weekday(d)]})`;
};
/** 2027-01-05처럼 존재하는 날짜인지 */
export const isDay = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && +s.slice(0, 4) >= 1900 && addDays(s, 0) === s;

/** `1월 6일 (수)`. 올해가 아니면 연도를 붙인다. */
export const dayText = (d: Day, now = today()) => (d.slice(0, 4) === now.slice(0, 4) ? '' : `${parts(d).y}년 `) + dayLabel(d);

/** 날짜 칸에 직접 입력한 글자: `1/8`, `1월 8일`, `0108`, `2027-01-08`. 연도가 없으면 `base`에 가까운 해로 본다. */
export function parseDay(text: string, base: Day): Day | null {
  const t = text.replace(/\(.\)|\s/g, '');
  const m = /^(?:(\d{4})[-./년]?)?(\d{1,2})(?:[-./월](\d{1,2})|(\d{2}))[.일]?$/.exec(t);
  if (!m) return null;
  const [, y, month, a, b] = m;
  const make = (year: number) => `${year}-${pad(+month)}-${pad(+(a ?? b))}`;
  if (y) return isDay(make(+y)) ? make(+y) : null;
  const near = [-1, 0, 1].map((n) => make(parts(base).y + n)).filter(isDay);
  return near.sort((p, q) => Math.abs(diffDays(base, p)) - Math.abs(diffDays(base, q)))[0] ?? null;
}

/** 시각 칸에 직접 입력한 글자: `9`, `930`, `13:30`, `오후 3시 반`, `3pm` */
export function parseTime(text: string): string | null {
  const t = text.replace(/\s/g, '').toLowerCase();
  const m = /^(오전|오후|am|pm)?(\d{1,2})(?::?(\d{2})|시(?:(\d{1,2})분|(반))?)?(am|pm)?$/.exec(t);
  if (!m) return null;
  const half = m[1] ?? m[6];
  let h = +m[2];
  const min = m[5] ? 30 : +(m[3] ?? m[4] ?? 0);
  if (half && (h < 1 || h > 12)) return null;
  if (half) h = (h % 12) + (/오후|pm/.test(half) ? 12 : 0);
  return h < 24 && min < 60 ? `${pad(h)}:${pad(min)}` : null;
}

/** 그 주의 목요일. 주가 어느 달과 해에 속하는지는 이 날로 정한다(국제 표준). `first`는 그 주의 첫날이다. */
export const thursday = (first: Day) => daysFrom(first, 7).find((d) => weekday(d) === 4)!;
/** 그해의 몇 번째 주인지. 첫 목요일이 들어 있는 주가 1주차다. */
export const weekNo = (first: Day) => Math.floor(diffDays(`${thursday(first).slice(0, 4)}-01-01`, thursday(first)) / 7) + 1;
/** `2027년 2주차` */
export const weekName = (first: Day) => `${+thursday(first).slice(0, 4)}년 ${weekNo(first)}주차`;
/** `1/4~1/10` */
export const shortRange = (a: Day, b: Day) => [a, b].map((d) => `${parts(d).m}/${parts(d).d}`).join('~');
export const hoursText = (min: number) => [min >= 60 && `${Math.floor(min / 60)}시간`, (min % 60 || min < 60) && `${min % 60}분`].filter(Boolean).join(' ');
