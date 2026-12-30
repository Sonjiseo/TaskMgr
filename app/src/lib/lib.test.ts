import { describe, expect, it } from 'vitest';
import { contrast, legible, on, PALETTE, tone } from './color';
import { addDays, addMonths, diffDays, isDay, minutesBetween, wall, weekStart, parseDay, parseTime, weekName } from './dates';
import { entryOf, linesOf, reportDoc, reportTitle } from './report';
import { dayBlocks, fit, lastDay, spans } from './layout';
import { THEMES } from './themes';
import type { Occurrence } from './types';

const o = (start: string, end: string, all_day = false): Occurrence => ({
  id: start + end, date: start.slice(0, 10), category_id: 'base', title: '', location: '', body: '', all_day,
  start: start.length > 10 ? start : `${start}T00:00`, end: end.length > 10 ? end : `${end}T00:00`, rrule: null, repeat_until: null, remind: null, private: false,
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
  const at = (...t: string[]) => dayBlocks(t.map((x) => { const [a, b] = x.split('~'); return o(`2027-01-05T${a}`, `2027-01-05T${b}`); }), '2027-01-05');
  const box = (list: ReturnType<typeof at>) => list.map((x) => [Math.round(x.left), Math.round(x.width), x.layer]);
  it('비슷한 때 시작하면 나누고, 나중에 시작하면 위에 얹는다', () => {
    expect(box(at('09:00~10:00', '09:15~10:15', '13:00~14:00'))).toEqual([[0, 50, 0], [50, 50, 0], [0, 100, 0]]);
    const b = at('10:00~12:00', '10:30~11:30', '11:00~12:00');
    expect(box(b)).toEqual([[0, 100, 0], [12, 88, 1], [24, 76, 2]]);
    expect(b.map((x) => x.clear)).toEqual([630, 660, 1440]);
  });
  it('먼저 끝난 일정의 자리가 비면 거기에 놓는다', () => {
    const b = at('10:00~11:00', '10:00~13:00', '11:00~12:00');
    expect(box(b)).toEqual([[0, 50, 0], [50, 50, 0], [50, 50, 1]]);
  });
  it('어떻게 겹쳐도 제목 줄은 가려지지 않고 너무 좁아지지 않는다', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    for (let k = 0; k < 400; k++) {
      const list = Array.from({ length: 2 + rnd(6) }, () => { const s = 480 + rnd(20) * 15; return { s, e: s + 15 + rnd(10) * 15 }; });
      const t = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      for (const b of at(...list.map((x) => `${t(x.s)}~${t(x.e)}`))) {
        expect(b.clear - b.start).toBeGreaterThanOrEqual(30);
        expect(b.left).toBeGreaterThanOrEqual(0);
        expect(b.left + b.width).toBeLessThanOrEqual(100.01);
        expect(b.width).toBeGreaterThan(5);
      }
    }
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

describe('직접 입력한 날짜와 시각', () => {
  it('여러 표기를 읽는다', () => {
    const day = (t: string) => parseDay(t, '2027-01-06');
    expect(['1/8', '1월 8일', '0108', '2027-01-08', '2027. 1. 8', '1월 8일 (금)', '20270108', '1.8'].map(day)).toEqual(Array(8).fill('2027-01-08'));
    // 연말연시에는 가까운 해로 본다
    expect(day('12/30')).toBe('2026-12-30');
    expect(['2/30', '13/1', '내일', '', '1'].map(day)).toEqual([null, null, null, null, null]);
    expect(['9', '930', '13:30', '오후 3시 반', '3pm', '오전 12시', '9시 5분', '오후 2시 반'].map(parseTime)).toEqual(['09:00', '09:30', '13:30', '15:30', '15:00', '00:00', '09:05', '14:30']);
    expect(['24:00', '오후 13시', '12:60', 'x', ''].map(parseTime)).toEqual([null, null, null, null, null]);
  });
  it('주차는 그해의 첫 목요일이 있는 주부터 센다', () => {
    expect(['2026-12-28', '2027-01-04', '2027-02-01', '2027-12-27', '2028-01-03', '2024-12-30'].map(weekName)).toEqual(['2026년 53주차', '2027년 1주차', '2027년 5주차', '2027년 52주차', '2028년 1주차', '2025년 1주차']);
    // 일요일에 시작해도 같은 목요일로 센다
    expect(['2026-12-27', '2027-01-03'].map(weekName)).toEqual(['2026년 53주차', '2027년 1주차']);
  });
});

describe('보고서', () => {
  const cat = { id: 'meet', name: '회의', color: '#7a4fd0', visible: true };
  const e = (title: string, start: string, end: string, more = {}) => entryOf({ ...o(start, end), title, ...more }, cat);
  const flat = (n: any): string => n.text ?? (n.content ?? []).map(flat).join(n.type === 'paragraph' ? '' : '|');
  const opts = { title: '보고', order: 'asc', detail: 'gist', group: 'day', place: true, total: true } as const;
  it('제목은 고른 방법을 따른다', () => {
    expect(reportTitle('2027-01-04', '2027-01-10', true)).toBe('2027년 1주차 주간 요약 (1/4~1/10)');
    expect(reportTitle('2027-01-04', '2027-01-24', true)).toBe('2027년 1~3주차 주간 요약 (1/4~1/24)');
    expect(reportTitle('2026-12-28', '2027-01-10', true)).toBe('2026년 53주차~2027년 1주차 주간 요약 (12/28~1/10)');
    expect(reportTitle('2027-01-04', '2027-01-10', false)).toBe('2027년 1/4~1/10 일정 요약');
    expect(reportTitle('2027-01-04', '2027-01-04', false)).toBe('2027년 1/4 일정 요약');
    expect(reportTitle('2026-12-28', '2027-01-03', false)).toBe('2026년 12/28~2027년 1/3 일정 요약');
  });
  it('시간 순서와 합계', () => {
    const list = [e('나', '2027-01-05T13:00', '2027-01-05T14:30'), e('가', '2027-01-04T10:00', '2027-01-04T11:00'), e('교육', '2027-01-07T00:00', '2027-01-09T00:00', { all_day: true })];
    expect(flat(reportDoc(list, opts))).toBe('보고|3건 2시간 30분|1월 4일 (월)|가 10:00~11:00|1월 5일 (화)|나 13:00~14:30|1월 7일 (목)|교육 1/7~1/8');
    expect(flat(reportDoc(list, { ...opts, order: 'desc', total: false }))).toBe('보고|1월 7일 (목)|교육 1/7~1/8|1월 5일 (화)|나 13:00~14:30|1월 4일 (월)|가 10:00~11:00');
  });
  it('요점은 앞의 세 줄과 체크 표시만 옮긴다', () => {
    const task = (checked: boolean, text: string) => ({ type: 'taskItem', attrs: { checked }, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
    const body = JSON.stringify({ type: 'doc', content: [{ type: 'image', attrs: {} }, { type: 'taskList', content: [task(true, '끝'), task(false, '남음')] }, { type: 'paragraph' }, { type: 'paragraph', content: [{ type: 'text', text: '셋' }] }, { type: 'paragraph', content: [{ type: 'text', text: '넷' }] }] });
    expect(linesOf(body)).toEqual(['✓ 끝', '□ 남음', '셋', '넷']);
    expect(flat(reportDoc([e('가', '2027-01-04T10:00', '2027-01-04T11:00', { body })], opts))).toMatch(/✓ 끝\|□ 남음\|셋\|외 1줄$/);
  });
});
