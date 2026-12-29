import { addDays, clock, dayOf, diffDays, minutesBetween, minutesOf, wall, type Day } from './dates';
import type { Occurrence, Task } from './types';

/** 할 일이 달력에 놓이는 모습. 시간을 정했으면 그 자리에, 기한만 있으면 그날의 종일 칸에 놓인다. */
export const placed = (t: Task): Occurrence | null => {
  const day = t.start ? dayOf(t.start) : t.due;
  if (!day) return null;
  return {
    id: `task:${t.id}`, date: day, task: t, category_id: t.category_id, title: t.title, body: t.body, location: '', all_day: !t.start,
    start: t.start ?? wall(day), end: t.start ? wall(day, minutesOf(t.start) + t.minutes) : wall(addDays(day, 1)),
    rrule: null, repeat_until: null, remind: t.remind, private: false,
  };
};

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
  /** 하루 칸에서의 가로 위치와 너비(%), 겹친 순서 */
  left: number;
  width: number;
  layer: number;
  /** 이 시각부터는 위에 얹힌 일정에 가려진다 */
  clear: number;
}

/** 시작이 이만큼 떨어져 있으면 먼저 시작한 일정의 제목이 보이므로 그 위에 얹는다. */
const TITLE = 30;
/** 얹을 때 아래 일정이 보이도록 남기는 너비(%) */
const STEP = 12;

/**
 * 하루 시간표. 비슷한 때 시작하는 일정은 옆으로 나누고, 나중에 시작하는 일정은 조금 들여서 위에 얹는다.
 * `least`: 짧은 일정도 이 시간만큼의 높이로 그린다.
 */
export function dayBlocks(events: Occurrence[], day: Day, least = 20): Block[] {
  const all: Block[] = events
    .filter((o) => !isBar(o) && dayOf(o.start) <= day && lastDay(o) >= day)
    .map((o) => ({
      o,
      start: dayOf(o.start) < day ? 0 : minutesOf(o.start),
      end: dayOf(o.end) > day ? 1440 : minutesOf(o.end),
      left: 0, width: 100, layer: 0, clear: 1440,
    }))
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const bottom = (b: Block) => Math.max(b.end, b.start + least);
  const meet = (a: Block, b: Block) => a.start < bottom(b) && b.start < bottom(a);

  const groups: Block[][] = [];
  for (const b of all) {
    const last = groups.at(-1);
    if (last?.some((g) => meet(g, b) && b.start - g.start < TITLE)) last.push(b);
    else groups.push([b]);
  }
  const placed: Block[] = [];
  for (const group of groups) {
    const under = placed.filter((p) => group.some((g) => meet(p, g)));
    let from = 0, to = 100, layer = 0;
    if (under.length) {
      const gap = widestGap(under);
      if (gap.to - gap.from >= 45) ({ from, to } = gap);
      else {
        const base = under.reduce((a, b) => (b.start > a.start || (b.start === a.start && b.width > a.width) ? b : a));
        to = Math.min(100, ...under.filter((u) => u.left > base.left + 0.1).map((u) => u.left));
        from = Math.max(base.left + 4, Math.min(base.left + STEP, to - 34));
      }
      layer = Math.max(...under.map((u) => u.layer)) + 1;
    }
    const cols: number[] = [];
    for (const [i, b] of group.entries()) {
      const used = group.slice(0, i).flatMap((g, j) => (meet(g, b) ? [cols[j]] : []));
      let c = 0;
      while (used.includes(c)) c++;
      cols.push(c);
    }
    const n = Math.max(...cols) + 1, w = (to - from) / n;
    group.forEach((b, i) => {
      // 오른쪽이 비어 있으면 거기까지 넓힌다
      let end = cols[i] + 1;
      while (end < n && !group.some((g, j) => cols[j] === end && meet(g, b))) end++;
      Object.assign(b, { left: from + cols[i] * w, width: (end - cols[i]) * w, layer });
    });
    for (const u of under) for (const b of group) {
      if (meet(u, b) && b.left < u.left + u.width - 0.1 && b.left + b.width > u.left + 0.1) u.clear = Math.min(u.clear, b.start);
    }
    placed.push(...group);
  }
  return all;
}

function widestGap(blocks: Block[]) {
  let best = { from: 0, to: 0 }, at = 0;
  for (const b of [...blocks].sort((x, y) => x.left - y.left)) {
    if (b.left - at > best.to - best.from) best = { from: at, to: b.left };
    at = Math.max(at, b.left + b.width);
  }
  return 100 - at > best.to - best.from ? { from: at, to: 100 } : best;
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

/** 그날의 일정. 종일 일정이 먼저 온다. */
export const onDay = (events: Occurrence[], d: Day) =>
  spans(events, [d]).map((s) => s.o).sort((a, b) => +isBar(b) - +isBar(a) || a.start.localeCompare(b.start));
export function timeOn(o: Occurrence, d: Day) {
  if (isBar(o)) return '종일';
  return `${clock(dayOf(o.start) < d ? 0 : minutesOf(o.start))}~${clock(dayOf(o.end) > d ? 1440 : minutesOf(o.end))}`;
}
