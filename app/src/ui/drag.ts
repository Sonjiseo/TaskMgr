import { addDays, clock, dayLabel, dayOf, diffDays, minutesBetween, minutesOf, wall, type Day } from '../lib/dates';
import { isBar, keyOf, lastDay } from '../lib/layout';
import { REMIND_OFF, type Occurrence, type Task } from '../lib/types';
import { categoryOf, dismissPop, HOUR, inputOf, nextKey, openNew, openSpan, openTask, taskEvent, updateEvent, useApp, type Rect } from '../state';

/** 끌기: 만들기, 옮기기, 길이 조절. 터치는 화면 넘기기와 겹치므로 누르기만 받는다. */
type Drag = { x: number; y: number; on: boolean; lx: number; ly: number; /** 종일 칸에 마지막으로 있던 때 */ above?: number; /** 떠 있던 창을 닫은 누르기 */ shut?: boolean } & (
  | { kind: 'new'; col: HTMLElement; day: Day; from: number; start: number; end: number }
  /** 종일 칸이나 월 보기에서 여러 날을 끈다 */
  | { kind: 'days'; from: Day; to: Day; el: HTMLElement }
  | { kind: 'move'; o: Occurrence; bar: boolean; grabDay: Day; grab: number; first: boolean; loose?: boolean; to?: { day: Day; start?: number } }
  | { kind: 'size'; o: Occurrence; col: HTMLElement; end?: number }
);
let drag: Drag | null = null;
/** 방금 끌기로 처리한 누르기인지. 뒤따라오는 click을 무시한다. */
let ate = false;

const { getState: get, setState: set } = useApp;
const cal = () => document.querySelector<HTMLElement>('#cal')!;
const hour = () => HOUR[get().settings.density];
const minuteAt = (col: Element, y: number) => ((y - col.getBoundingClientRect().top) / hour()) * 60;
const snap = (m: number) => Math.round(m / 15) * 15;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const colorOf = (o: Occurrence) => categoryOf(get().categories, o.category_id).color;

function cellAt(x: number, y: number) {
  const b = cal().getBoundingClientRect();
  if (x < b.left || x > b.right || y < b.top || y > b.bottom) return null;
  return [...document.querySelectorAll<HTMLElement>('[data-col],[data-cell]')].find((c) => {
    const r = c.getBoundingClientRect();
    return x >= r.left && x < r.right && (c.dataset.col || (y >= r.top && y < r.bottom));
  }) ?? null;
}

/** 종일 칸과 시간표를 오갈 수 있는지. 여러 날에 걸친 것은 길이를 잃으므로 날짜만 옮긴다. */
const swaps = (o: Occurrence, bar: boolean) => !!o.task || !bar || (o.all_day && lastDay(o) === dayOf(o.start));

function track(x: number, y: number) {
  const d = drag!;
  if (d.kind === 'new') {
    const m = clamp(snap(minuteAt(d.col, y)), 0, 1440);
    d.start = Math.min(d.from, m);
    d.end = Math.max(d.from + 15, m);
    const { categories } = get();
    const color = (categories.find((c) => c.visible) ?? categories[0]).color;
    return set({ ghost: { day: d.day, start: d.start, end: d.end, title: '새 일정', color } });
  }
  if (d.kind === 'days') {
    const cell = cellAt(x, y);
    d.to = cell?.dataset.col ?? cell?.dataset.cell ?? d.to;
    return set({ dropDay: d.from < d.to ? d.from : d.to, dropTo: d.from < d.to ? d.to : d.from });
  }
  const { o } = d;
  if (d.kind === 'size') {
    const day = d.col.dataset.col!, first = dayOf(o.start) === day;
    const from = first ? minutesOf(o.start) : 0;
    d.end = clamp(snap(minuteAt(d.col, y)), from + 15, 1440);
    return set({ lifted: keyOf(o), ghost: { day, start: from, end: d.end, title: o.title, color: colorOf(o) } });
  }
  const cell = cellAt(x, y);
  // 할 일과 하루짜리 일정은 종일 칸과 시간표를 오갈 수 있다
  const head = document.querySelector('.wh')?.getBoundingClientRect().bottom ?? 0;
  const timed = swaps(o, d.bar) ? y > head : !d.bar;
  if (cell?.dataset.col && timed) {
    const raw = snap(minuteAt(cell, y) - (d.bar ? 0 : d.grab));
    const start = d.first ? clamp(raw, 0, 1425) : raw;
    const length = d.bar ? o.task?.minutes ?? 60 : minutesBetween(o.start, o.end);
    d.to = { day: cell.dataset.col, start };
    return set({ lifted: keyOf(o), fly: null, dropDay: null, ghost: { day: cell.dataset.col, start: Math.max(0, start), end: start + length, title: o.title, color: colorOf(o) } });
  }
  const day = cell?.dataset.col ?? cell?.dataset.cell;
  d.to = day ? { day } : undefined;
  set({ lifted: keyOf(o), ghost: null, dropDay: day ?? null, fly: { x, y, title: o.title, color: colorOf(o) } });
}

/** 가장자리로 끌면 시간표가 따라 움직인다. */
function edge() {
  if (!drag?.on) return;
  const c = cal(), b = c.getBoundingClientRect();
  const top = b.top + (document.querySelector<HTMLElement>('.wh')?.offsetHeight ?? 0);
  const { lx, ly } = drag;
  // 종일 칸 위에 있을 때는 놓을 곳을 고르는 중이다
  const over = drag.kind === 'days' || (drag.kind === 'move' && ly < top - 4 && swaps(drag.o, drag.bar));
  if (over) drag.above = performance.now();
  else if (ly >= top + 36) drag.above = 0;
  // 종일 칸에서 내려오며 지나갈 때는 움직이지 않고, 머물면 움직인다
  const passing = !!drag.above && performance.now() - drag.above < 600;
  const v = over || passing || lx < b.left || lx > b.right || !document.querySelector('.tm') ? 0 : ly < top + 36 ? ly - top - 36 : ly > b.bottom - 36 ? ly - b.bottom + 36 : 0;
  if (v) {
    const old = c.scrollTop;
    c.scrollTop += clamp(v * 0.35, -14, 14);
    if (c.scrollTop !== old) track(lx, ly);
  }
  requestAnimationFrame(edge);
}

const clear = () => {
  document.body.classList.remove('dragging');
  set({ ghost: null, fly: null, lifted: null, dropDay: null, dropTo: null });
};

function down(e: PointerEvent) {
  ate = false;
  const at = e.target as Element;
  if (e.button || at.closest('.pop,dialog,#snack')) return;
  const shut = !!get().pop;
  if (shut) dismissPop();
  // 창을 닫으려고 빈 곳을 누른 것이면 새 일정을 만들지 않는다
  ate = shut && !at.closest('button');
  if (e.pointerType === 'touch') return;
  const base = { x: e.clientX, y: e.clientY, lx: e.clientX, ly: e.clientY, on: false, shut };
  const row = at.closest<HTMLElement>('[data-task]');
  if (row && !at.closest('input')) {
    const task = get().tasks.find((t) => t.id === row.dataset.task);
    if (!task || task.done_at) return;
    const day = dayOf(get().now);
    drag = { ...base, kind: 'move', o: taskEvent(task), bar: !task.start, grabDay: day, grab: 0, first: true, loose: true };
    return;
  }
  const ev = at.closest<HTMLElement>('#cal .ev[data-k]');
  const col = at.closest<HTMLElement>('[data-col]');
  if (ev) {
    const o = get().events.find((o) => keyOf(o) === ev.dataset.k);
    if (!o || o.owner) return;
    if (at.closest('.rs') && col) return void (drag = { ...base, kind: 'size', o, col });
    const cell = cellAt(e.clientX, e.clientY);
    const day = cell?.dataset.col ?? cell?.dataset.cell ?? ev.dataset.d!;
    const first = dayOf(o.start) === day;
    const grab = col ? diffDays(dayOf(o.start), day) * 1440 + minuteAt(col, e.clientY) - minutesOf(o.start) : 0;
    drag = { ...base, kind: 'move', o, bar: isBar(o), grabDay: day, grab, first };
  } else if (col) {
    const from = clamp(Math.floor(minuteAt(col, e.clientY) / 30) * 30, 0, 1410);
    drag = { ...base, kind: 'new', col, day: col.dataset.col!, from, start: from, end: Math.min(1440, from + 60) };
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
  } else {
    const el = at.closest<HTMLElement>('[data-ad],[data-cell]');
    if (!el || at.closest('button')) return;
    const day = el.dataset.ad ?? el.dataset.cell!;
    drag = { ...base, kind: 'days', from: day, to: day, el };
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur();
  }
}

function pointerMove(e: PointerEvent) {
  if (!drag || (!drag.on && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 5)) return;
  drag.lx = e.clientX;
  drag.ly = e.clientY;
  if (!drag.on) {
    drag.on = true;
    if (drag.kind === 'move' && drag.bar) drag.above = performance.now();
    document.body.classList.add('dragging');
    requestAnimationFrame(edge);
  }
  track(e.clientX, e.clientY);
}

function up() {
  const d = drag;
  drag = null;
  if (!d) return;
  if (d.kind === 'new') {
    ate = true;
    clear();
    if (d.shut && !d.on) return;
    return openNew(d.day, d.start, d.end, false);
  }
  if (!d.on) return;
  if (d.kind === 'days') {
    clear();
    // 같은 칸에서 흔들린 것은 누른 것과 같다
    if (d.from === d.to) return;
    ate = true;
    const [a, b] = [d.from, d.to].sort(), at = document.querySelector(d.el.dataset.ad ? `[data-ad="${b}"]` : `[data-cell="${b}"]`) ?? d.el;
    return openSpan(a, b, at.getBoundingClientRect());
  }
  ate = true;
  clear();
  const { o } = d;
  if (d.kind === 'size') {
    const end = d.end == null ? o.end : wall(d.col.dataset.col!, d.end);
    if (end !== o.end) updateEvent(o, { ...inputOf(o), end }, '길이를 바꿨습니다');
    return;
  }
  if (!d.to) return;
  if (o.task) {
    const { day, start: min } = d.to;
    const start = min != null ? wall(day, min) : null;
    const input = start ? { start, all_day: false, end: wall(day, min! + o.task.minutes) } : !d.bar && !document.querySelector('.tm') ? null : { start: wall(day), all_day: true, end: wall(addDays(day, 1)) };
    const time = minutesOf(o.start);
    // 월 보기에서 옮기면 시간은 그대로 둔다
    const to = input ?? { start: wall(day, time), all_day: false, end: wall(day, time + o.task.minutes) };
    if (!d.loose && to.start === o.start && to.all_day === o.all_day) return;
    return updateEvent(o, { ...inputOf(o), ...to }, start ? `${dayLabel(day)} ${clock(min!)}에 배정했습니다` : to.all_day ? `기한을 ${dayLabel(day)}로 정했습니다` : `${dayLabel(day)}로 옮겼습니다`);
  }
  if (document.querySelector('.tm') && swaps(o, d.bar) && (d.to.start == null) !== o.all_day) {
    const { day, start: min } = d.to;
    const to = min == null ? { all_day: true, start: wall(day), end: wall(addDays(day, 1)) } : { all_day: false, start: wall(day, min), end: wall(day, min + 60) };
    // 알림은 종일과 시간 일정의 기준이 다르므로 기본값으로 돌린다
    return updateEvent(o, { ...inputOf(o), ...to, remind: o.remind === REMIND_OFF ? o.remind : null }, min == null ? `${dayLabel(day)} 종일로 바꿨습니다` : `${dayLabel(day)} ${clock(min)}로 옮겼습니다`);
  }
  const length = minutesBetween(o.start, o.end);
  const start = d.to.start != null ? wall(d.to.day, d.to.start) : wall(addDays(dayOf(o.start), diffDays(d.grabDay, d.to.day)), minutesOf(o.start));
  if (start === o.start) return;
  const end = wall(dayOf(start), minutesOf(start) + length);
  updateEvent(o, { ...inputOf(o), start, end }, `${dayLabel(dayOf(start))}로 옮겼습니다`);
}

/** 끄는 중이면 취소하고 `true` */
export function cancelDrag() {
  if (!drag) return false;
  drag = null;
  ate = true;
  clear();
  return true;
}

export function listen() {
  const off = new AbortController();
  const o = { signal: off.signal };
  document.addEventListener('pointerdown', down, o);
  document.addEventListener('pointermove', pointerMove, o);
  document.addEventListener('pointerup', up, o);
  document.addEventListener('pointercancel', () => void cancelDrag(), o);
  window.addEventListener('blur', () => void cancelDrag(), o);
  return () => off.abort();
}

export const startPress = {
  /** 일정을 누름 */
  click(event: Occurrence, rect: Rect) {
    if (ate) return;
    if (event.task) openTask(event.task, rect);
    else set({ ghost: null, pop: { kind: 'show', key: nextKey(), event, rect } });
  },
  /** 할 일 목록의 줄을 누름 */
  task(task: Task, rect: Rect) {
    if (!ate) openTask(task, rect);
  },
  /** 빈 곳을 누름 */
  blank(e: React.MouseEvent) {
    const at = e.target as HTMLElement;
    if (!ate && !at.closest('button')) this.make(at, e.clientY);
  },
  make(at: Element, y: number) {
    const s = slotAt(at, y);
    if (s) openNew(s.day, s.from, s.from + 60, s.allDay, s.grid ? undefined : s.el.getBoundingClientRect());
  },
};

/** 달력의 빈 자리가 뜻하는 날짜와 시각 */
export function slotAt(at: Element, y: number) {
  const el = at.closest<HTMLElement>('[data-cell],[data-ad],[data-col]');
  if (!el) return null;
  const { cell, ad, col } = el.dataset;
  return { el, day: (cell ?? ad ?? col)!, from: col ? clamp(Math.floor(minuteAt(el, y) / 30) * 30, 0, 1380) : 540, allDay: !!ad, grid: !!col };
}
