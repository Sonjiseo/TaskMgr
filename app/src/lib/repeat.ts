import { addDays, daysFrom, diffDays, parts, weekday, WEEKDAYS, weekStart, type Day } from './dates';

/** 바로 고를 수 있는 반복 */
export const REPEATS: [rule: string, name: string][] = [
  ['', '반복 안 함'],
  ['FREQ=DAILY', '매일'],
  ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '평일마다'],
  ['FREQ=WEEKLY', '매주'],
  ['FREQ=WEEKLY;INTERVAL=2', '2주마다'],
  ['FREQ=MONTHLY', '매월'],
  ['FREQ=YEARLY', '매년'],
];

export type Freq = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
export interface Rule {
  freq: Freq; every: number;
  /** 매주 반복하는 요일. 0이 일요일이고, 비어 있으면 시작일의 요일이다 */
  days: number[];
  /** 매월 `n`번째 요일. -1은 마지막이다 */
  nth: { n: number; day: number } | null;
  /** 매월 말일 */
  end: boolean;
}
export const CODES = 'SU,MO,TU,WE,TH,FR,SA'.split(',');
export const FREQS: [Freq, string][] = [['DAILY', '일'], ['WEEKLY', '주'], ['MONTHLY', '개월'], ['YEARLY', '년']];
export const NTH: Record<number, string> = { 1: '첫째', 2: '둘째', 3: '셋째', 4: '넷째', 5: '다섯째', [-1]: '마지막' };
/** 월요일부터 센 순서 */
const fromMonday = (d: number) => (d + 6) % 7;

/** 화면에서 다룰 수 없는 규칙이면 `null` */
export function readRule(rule: string): Rule | null {
  const at = Object.fromEntries(rule.split(';').map((p) => p.split('=')));
  const { FREQ, INTERVAL = '1', BYDAY, BYMONTHDAY, ...rest } = at;
  if (!FREQS.some(([f]) => f === FREQ) || Object.keys(rest).length) return null;
  const r: Rule = { freq: FREQ, every: +INTERVAL, days: [], nth: null, end: false };
  if (BYDAY && FREQ === 'WEEKLY') {
    r.days = (BYDAY as string).split(',').map((c) => CODES.indexOf(c));
    if (r.days.includes(-1)) return null;
  } else if (BYDAY) {
    const m = /^(-?\d)([A-Z]{2})$/.exec(BYDAY);
    if (FREQ !== 'MONTHLY' || !m || !NTH[+m[1]]) return null;
    r.nth = { n: +m[1], day: CODES.indexOf(m[2]) };
  }
  if (BYMONTHDAY && !(r.end = FREQ === 'MONTHLY' && BYMONTHDAY === '-1')) return null;
  return r;
}
export const writeRule = ({ freq, every, days, nth, end }: Rule) => [
  `FREQ=${freq}`, every > 1 && `INTERVAL=${every}`,
  freq === 'WEEKLY' && days.length > 0 && `BYDAY=${[...days].sort((a, b) => fromMonday(a) - fromMonday(b)).map((d) => CODES[d]).join()}`,
  freq === 'MONTHLY' && (nth ? `BYDAY=${nth.n}${CODES[nth.day]}` : end && 'BYMONTHDAY=-1'),
].filter(Boolean).join(';');

export function repeatName(rule: string | null): string {
  const known = REPEATS.find(([r]) => r === (rule ?? ''));
  if (known) return known[1];
  const r = readRule(rule!);
  if (!r) return '사용자 지정 반복';
  const base = r.every > 1 ? `${r.every}${FREQS.find(([f]) => f === r.freq)![1]}마다` : { DAILY: '매일', WEEKLY: '매주', MONTHLY: '매월', YEARLY: '매년' }[r.freq];
  const what = r.days.length ? `${[...r.days].sort((a, b) => fromMonday(a) - fromMonday(b)).map((d) => WEEKDAYS[d]).join('·')}요일` : r.nth ? `${NTH[r.nth.n]} ${WEEKDAYS[r.nth.day]}요일` : r.end ? '말일' : '';
  return [base, what].filter(Boolean).join(' ');
}

/** 날짜를 옮겨도 규칙 자체는 달라지지 않는 반복. 하루를 끌어 옮기면 그날만 바꾸는 뜻이다. */
export const everyDay = (rule: string | null) => !!rule && /FREQ=DAILY|BYDAY=|BYMONTHDAY=/.test(rule);

/** `day`부터 세어 규칙에 처음 맞는 날. 시작일이 규칙에 맞지 않으면 저장할 때 이 날로 옮겨진다. */
export function firstOn(rule: string, day: Day): Day {
  const r = readRule(rule);
  if (!r || (!r.days.length && !r.nth && !r.end)) return day;
  const months = (d: Day) => parts(d).y * 12 + parts(d).m;
  const hit = (d: Day) => {
    if (r.days.length) return r.days.includes(weekday(d)) && (diffDays(weekStart(day, 1), weekStart(d, 1)) / 7) % r.every === 0;
    if ((months(d) - months(day)) % r.every) return false;
    const last = parts(addDays(d, 1)).d === 1;
    if (r.end) return last;
    const { n, day: w } = r.nth!;
    return weekday(d) === w && (n > 0 ? Math.ceil(parts(d).d / 7) === n : parts(addDays(d, 7)).m !== parts(d).m);
  };
  return daysFrom(day, 31 * (r.every + 6)).find(hit) ?? day;
}
