import { expect, test } from 'vitest';
import { addDays, isWeekend, weekday, type Day } from './dates';
import { builtIn, holidayOf, holidaysIn, NONE } from './holidays';

const subs = (y: number) => [...builtIn(y)].filter(([, n]) => n.startsWith('대체')).map(([d]) => d.slice(5)).sort();

test('대체공휴일이 실제와 같다', () => {
  expect(subs(2022)).toEqual(['09-12', '10-10']);
  expect(subs(2023)).toEqual(['01-24', '05-29']);
  expect(subs(2024)).toEqual(['02-12', '05-06']);
  expect(subs(2025)).toEqual(['03-03', '05-06', '10-08']);
  expect(subs(2026)).toEqual(['03-02', '05-25', '08-17', '10-05']);
  expect(subs(2027)).toEqual(['02-09', '05-03', '07-19', '08-16', '10-04', '10-11', '12-27']);
  // 추석과 개천절이 같은 날
  expect(subs(2028)).toEqual(['10-05']);
});

test('2027년은 월력요항의 발표와 같이 공휴일 72일, 주 5일제 휴일 119일이다', () => {
  const days: Day[] = Array.from({ length: 365 }, (_, i) => addDays('2027-01-01', i));
  expect(days.filter((d) => weekday(d) === 0 || builtIn(2027).has(d))).toHaveLength(72);
  expect(days.filter((d) => isWeekend(d) || builtIn(2027).has(d))).toHaveLength(119);
});

test('사용자가 정한 것이 먼저고, 받아 온 것은 더하기만 한다', () => {
  const h = { fetched: { ...NONE.fetched, days: { '2027-01-04': '임시공휴일', '2027-03-01': '3·1절' } }, mine: { '2027-01-01': '', '2027-07-01': '창립기념일' } };
  expect(['2027-01-01', '2027-01-04', '2027-03-01', '2027-07-01', '2027-07-02'].map((d) => holidayOf(h, d))).toEqual([undefined, '임시공휴일', '삼일절', '창립기념일', undefined]);
  expect(holidaysIn(h, 2027).slice(0, 2)).toEqual([{ day: '2027-01-01', name: '신정', origin: 'off' }, { day: '2027-01-04', name: '임시공휴일', origin: 'web' }]);
  expect(holidayOf(NONE, '2060-01-01')).toBeUndefined();
});
