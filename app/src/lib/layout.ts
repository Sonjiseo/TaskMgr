import { addDays, dayOf, diffDays, minutesBetween, minutesOf, type Day } from './dates';
import type { Occurrence } from './types';

export const keyOf = (o: Occurrence) => `${o.id}|${o.date}`;
/** 마지막으로 보이는 날. 0시에 끝나면 전날까지다. */
export const lastDay = (o: Occurrence): Day => {
  const d = dayOf(o.end);
  return minutesOf(o.end) === 0 && d > dayOf(o.start) ? addDays(d, -1) : d;
};
/** 시간표 위쪽 종일 칸에 띠로 그릴 일정 */
export const isBar = (o: Occurrence) => o.all_day || minutesBetween(o.start, o.end) >= 1440;

export interface Block {
  o: Occurrence;
  start: number;
  end: number;
  col: number;
  cols: number;
}

/** 하루 시간표. 겹치는 일정은 옆으로 나눠 놓는다. */
export function dayBlocks(events: Occurrence[], day: Day): Block[] {
  const out: Block[] = [];
  let group: Block[] = [];
  let until = -1;
  const close = () => {
    const cols = Math.max(0, ...group.map((b) => b.col)) + 1;
    group.forEach((b) => (b.cols = cols));
    group = [];
    until = -1;
  };
  const list = events
    .filter((o) => !isBar(o) && dayOf(o.start) <= day && lastDay(o) >= day)
    .map((o) => ({
      o,
      start: dayOf(o.start) < day ? 0 : minutesOf(o.start),
      end: dayOf(o.end) > day ? 1440 : minutesOf(o.end),
      col: 0,
      cols: 1,
    }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  // 아주 짧은 일정도 20분 높이로 그리므로 그만큼 자리를 차지한다
  const bottom = (b: Block) => Math.max(b.end, b.start + 20);
  for (const b of list) {
    if (b.start >= until) close();
    const used = new Set(group.filter((g) => bottom(g) > b.start).map((g) => g.col));
    while (used.has(b.col)) b.col++;
    group.push(b);
    out.push(b);
    until = Math.max(until, bottom(b));
  }
  close();
  return out;
}

export interface Span {
  o: Occurrence;
  /** 보이는 날짜 목록에서의 위치 (끝 포함) */
  from: number;
  to: number;
  lane: number;
  /** 앞뒤로 화면 밖에 이어지는지 */
  before: boolean;
  after: boolean;
}

/** 날짜 칸을 가로지르는 띠를 줄마다 배치한다. */
export function spans(events: Occurrence[], days: Day[]): Span[] {
  const lanes: number[] = [];
  const out: Span[] = [];
  const list = events
    .map((o) => ({ o, a: dayOf(o.start), b: lastDay(o) }))
    .sort((x, y) => x.a.localeCompare(y.a) || diffDays(y.a, y.b) - diffDays(x.a, x.b) || +y.o.all_day - +x.o.all_day || x.o.start.localeCompare(y.o.start));
  for (const { o, a, b } of list) {
    const from = days.findIndex((d) => d >= a && d <= b);
    if (from < 0) continue;
    const to = days.findLastIndex((d) => d <= b);
    let lane = 0;
    while (lanes[lane] >= from) lane++;
    lanes[lane] = to;
    out.push({ o, from, to, lane, before: a < days[from], after: b > days[to] });
  }
  return out;
}

/** 월 보기 한 주에서 `room`줄까지만 보이게 하고, 넘치는 날에는 몇 개가 숨었는지 센다. */
export function fit(all: Span[], columns: number, room: number) {
  const hidden = Array<number>(columns).fill(0);
  const covers = (s: Span, i: number) => s.from <= i && s.to >= i;
  const full = Array.from({ length: columns }, (_, i) => all.some((s) => covers(s, i) && s.lane >= room));
  const shown = all.filter((s) => {
    // 넘치는 날은 마지막 줄을 `n개 더`에 내준다
    const limit = full.slice(s.from, s.to + 1).some(Boolean) ? room - 1 : room;
    if (s.lane < limit) return true;
    for (let i = s.from; i <= s.to; i++) hidden[i]++;
    return false;
  });
  return { shown, hidden };
}
