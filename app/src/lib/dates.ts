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
