import { addDays, isWeekend, weekday, type Day } from './dates';

/**
 * 대한민국의 공휴일과 대체공휴일. 인터넷 없이 계산한다.
 * 근거: 공휴일에 관한 법률, 관공서의 공휴일에 관한 규정(2026-05 시행분까지)
 */

export const FIRST_YEAR = 2022, LAST_YEAR = 2050;
/** 해마다 설날, 부처님 오신 날, 추석의 양력 날짜 */
const LUNAR = `0201 0508 0910|0122 0527 0929|0210 0515 0917|0129 0505 1006|0217 0524 0925|0207 0513 0915|0127 0502 1003|0213 0520 0922|0203 0509 0912|0123 0528 1001
|0211 0516 0919|0131 0506 0908|0219 0525 0927|0208 0515 0916|0128 0503 1004|0215 0522 0924|0204 0511 0913|0124 0430 1002|0212 0518 0921|0201 0507 0910
|0122 0526 0928|0210 0516 0917|0130 0505 1005|0217 0524 0925|0206 0513 0915|0126 0502 1004|0214 0520 0922|0202 0509 0911|0123 0528 0930`.replace(/\n/g, '').split('|').map((r) => r.split(' '));

/** 정부가 따로 정한 날과 선거일. 앱을 낸 뒤에 정해지는 날은 `holidays.rs`가 받아 온다. */
const EXTRA: Record<Day, string> = {
  '2022-03-09': '대통령 선거일', '2022-06-01': '지방선거일', '2023-10-02': '임시공휴일', '2024-04-10': '국회의원 선거일', '2024-10-01': '임시공휴일',
  '2025-01-27': '임시공휴일', '2025-06-03': '대통령 선거일', '2026-06-03': '지방선거일', '2028-04-12': '국회의원 선거일',
};

/** 대체공휴일이 붙는 조건. `sun`은 일요일과 겹칠 때만, `week`는 토요일에도 붙는다. */
type Shift = 'none' | 'sun' | 'week';

function compute(y: number): Map<Day, string> {
  const at = (md: string): Day => `${y}-${md.slice(0, 2)}-${md.slice(2)}`;
  const [seol, buddha, chuseok] = LUNAR[y - FIRST_YEAR].map(at);
  const list: [Day, string, Shift][] = [
    [at('0101'), '신정', 'none'],
    [addDays(seol, -1), '설날 연휴', 'sun'], [seol, '설날', 'sun'], [addDays(seol, 1), '설날 연휴', 'sun'],
    [at('0301'), '삼일절', 'week'], [at('0505'), '어린이날', 'week'],
    [buddha, '부처님 오신 날', y >= 2023 ? 'week' : 'none'], [at('0606'), '현충일', 'none'],
    [at('0815'), '광복절', 'week'],
    [addDays(chuseok, -1), '추석 연휴', 'sun'], [chuseok, '추석', 'sun'], [addDays(chuseok, 1), '추석 연휴', 'sun'],
    [at('1003'), '개천절', 'week'], [at('1009'), '한글날', 'week'], [at('1225'), '성탄절', y >= 2023 ? 'week' : 'none'],
    // 2026년부터 공휴일이 됐다
    ...(y >= 2026 ? [[at('0501'), '노동절', 'week'], [at('0717'), '제헌절', 'week']] as [Day, string, Shift][] : []),
  ];
  const out = new Map<Day, string>();
  for (const [d, name] of list) out.set(d, out.has(d) ? `${out.get(d)}, ${name}` : name);
  for (const [d, name] of Object.entries(EXTRA)) if (+d.slice(0, 4) === y && !out.has(d)) out.set(d, name);
  // 주말이나 다른 공휴일과 겹치면 그다음 평일에 쉰다
  const same = (d: Day) => list.filter(([x]) => x === d);
  const lost = [...new Set(list.map(([d]) => d))].filter((d) => same(d).some(([, , s]) => s !== 'none' && (weekday(d) === 0 || (s === 'week' && weekday(d) === 6) || same(d).length > 1)));
  for (const d of lost.sort()) {
    const name = same(d).find(([, , s]) => s !== 'none')![1].replace(' 연휴', '');
    let next = addDays(d, 1);
    while (isWeekend(next) || out.has(next)) next = addDays(next, 1);
    out.set(next, `대체공휴일(${name})`);
  }
  return out;
}

const years = new Map<number, Map<Day, string>>();
export function builtIn(y: number): Map<Day, string> {
  if (y < FIRST_YEAR || y > LAST_YEAR) return new Map();
  let found = years.get(y);
  if (!found) years.set(y, (found = compute(y)));
  return found;
}

export interface Holidays {
  fetched: { days: Record<Day, string>; at: number | null; from: string; tried: number; failed: boolean };
  /** 사용자가 정한 날. 이름이 비어 있으면 쉬지 않는 날 */
  mine: Record<Day, string>;
}
export const NONE: Holidays = { fetched: { days: {}, at: null, from: '', tried: 0, failed: false }, mine: {} };

/** 그날의 공휴일 이름. 사용자가 정한 것, 법으로 정해진 날, 받아 온 날의 순서로 본다. */
export const holidayOf = (h: Holidays, d: Day): string | undefined => (d in h.mine ? h.mine[d] : builtIn(+d.slice(0, 4)).get(d) ?? h.fetched.days[d]) || undefined;

export type Origin = 'law' | 'web' | 'mine' | 'off';
/** 한 해의 공휴일을 날짜순으로. 숨긴 날도 되살릴 수 있게 함께 준다. */
export function holidaysIn(h: Holidays, y: number): { day: Day; name: string; origin: Origin }[] {
  const law = builtIn(y), of = (r: Record<Day, string>) => Object.keys(r).filter((d) => +d.slice(0, 4) === y);
  return [...new Set([...law.keys(), ...of(h.fetched.days), ...of(h.mine)])].sort().map((day) => {
    const known = law.get(day) ?? h.fetched.days[day] ?? '';
    return day in h.mine
      ? { day, name: h.mine[day] || known || '공휴일 아님', origin: h.mine[day] ? 'mine' : 'off' }
      : { day, name: known, origin: law.has(day) ? 'law' : 'web' };
  });
}
