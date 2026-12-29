import { describe, expect, it } from 'vitest';
import { contrast, legible, on, PALETTE, tone } from './color';
import { addDays, addMonths, diffDays, isDay, minutesBetween, wall, weekStart } from './dates';
import { dayBlocks, fit, lastDay, spans } from './layout';
import { THEMES } from './themes';
import type { Occurrence } from './types';

const o = (start: string, end: string, all_day = false): Occurrence => ({
  id: start + end, date: start.slice(0, 10), category_id: 'base', title: '', location: '', body: '', all_day,
  start: start.length > 10 ? start : `${start}T00:00`, end: end.length > 10 ? end : `${end}T00:00`, rrule: null, repeat_until: null,
});

describe('날짜', () => {
  it('달과 해, 윤년을 넘긴다', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-01');
    expect(addMonths('2027-01-31', -1)).toBe('2026-12-01');
    expect(diffDays('2026-12-30', '2027-01-02')).toBe(3);
  });
  it('시작 요일', () => {
    expect(weekStart('2027-01-03', 1)).toBe('2026-12-28');
    expect(weekStart('2027-01-03', 0)).toBe('2027-01-03');
  });
  it('자정을 넘는 시각', () => {
    expect(wall('2027-01-05', 1440)).toBe('2027-01-06T00:00');
    expect(wall('2027-01-05', -30)).toBe('2027-01-04T23:30');
    expect(minutesBetween('2027-01-05T23:00', '2027-01-06T01:00')).toBe(120);
  });
  it('없는 날짜를 거른다', () => {
    expect(['2027-02-30', '', '0007-01-01', '2027-02-28'].map(isDay)).toEqual([false, false, false, true]);
  });
});

describe('배치', () => {
  it('겹치는 일정을 나누고, 겹치지 않으면 넓게 쓴다', () => {
    const b = dayBlocks([
      o('2027-01-05T09:00', '2027-01-05T10:00'), o('2027-01-05T09:30', '2027-01-05T10:30'),
      o('2027-01-05T10:00', '2027-01-05T11:00'), o('2027-01-05T13:00', '2027-01-05T14:00'),
    ], '2027-01-05');
    expect(b.map((x) => [x.col, x.cols])).toEqual([[0, 2], [1, 2], [0, 2], [0, 1]]);
  });
  it('자정을 넘는 일정은 날마다 잘린다', () => {
    const e = [o('2027-01-05T23:00', '2027-01-06T01:00')];
    expect(dayBlocks(e, '2027-01-05').map((x) => [x.start, x.end])).toEqual([[1380, 1440]]);
    expect(dayBlocks(e, '2027-01-06').map((x) => [x.start, x.end])).toEqual([[0, 60]]);
    expect(lastDay(o('2027-01-05T22:00', '2027-01-06'))).toBe('2027-01-05');
  });
  const week = ['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08'];
  it('띠가 화면 밖과 숨긴 주말을 지난다', () => {
    const s = spans([o('2027-01-01', '2027-01-06', true), o('2027-01-08', '2027-01-12', true), o('2027-01-09', '2027-01-10', true)], week);
    expect(s.map((x) => [x.from, x.to, x.lane, x.before, x.after])).toEqual([[0, 1, 0, true, false], [4, 4, 0, false, true]]);
  });
  it('넘치는 일정 수를 날마다 센다', () => {
    const e = [o('2027-01-04', '2027-01-07', true), ...['09', '10', '11'].map((h) => o(`2027-01-05T${h}:00`, `2027-01-05T${h}:30`))];
    const { shown, hidden } = fit(spans(e, week), 5, 3);
    expect(shown.length).toBe(2);
    expect(hidden).toEqual([0, 2, 0, 0, 0]);
  });
});

describe('테마', () => {
  const palettes = THEMES.flatMap((t) => [t.light, t.dark].map((p) => ({ p, name: `${t.name} ${p.dark ? '다크' : '라이트'}` })));
  it('어느 테마에서 어떤 색을 골라도 일정 글자가 읽힌다', () => {
    const colors = [...PALETTE, '#ffffff', '#000000', '#ffff00', '#00ff00', '#0000ff', '#808080', '#777777', '#ff00ff'];
    for (const { p, name } of palettes) for (const s of ['soft', 'solid', 'bar'] as const) for (const c of colors) {
      const t = tone(c, s, p);
      expect(contrast(t.back, t.text), `${name} ${c} ${s}`).toBeGreaterThanOrEqual(4.5);
    }
  });
  it.each(palettes)('$name: 글자와 선이 보인다', ({ p }) => {
    for (const bg of [p.bg, p.panel, p.raise, p.hover]) {
      expect.soft(contrast(p.ink, bg), `본문 ${bg}`).toBeGreaterThanOrEqual(6);
      expect.soft(contrast(p.mute, bg), `보조 ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    expect.soft(contrast(p.field, p.raise), '입력칸 테두리').toBeGreaterThanOrEqual(3);
    expect.soft(contrast(p.line, p.bg), '구분선').toBeGreaterThanOrEqual(1.2);
    expect.soft(contrast(p.line2, p.bg), '격자선').toBeGreaterThanOrEqual(1.12);
    expect.soft(contrast(legible(p.acc, p.bg, p.ink), p.bg), '강조 글자').toBeGreaterThanOrEqual(4.5);
    expect.soft(contrast(on(p.acc), p.acc), '강조 위 글자').toBeGreaterThanOrEqual(4);
  });
});
