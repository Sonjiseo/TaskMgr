import { flushSync } from 'react-dom';
import { create } from 'zustand';
import { call, onChanged, onHolidays, share } from './lib/api';
import { addDays, addMonths, minutesBetween, dayOf, daysFrom, isWeekend, minutesOf, monthStart, nowWall, today, wall, weekStart, diffDays, type Day, type Wall } from './lib/dates';
import { holidayOf, NONE } from './lib/holidays';
import { paletteOf } from './lib/themes';
import { placed } from './lib/layout';
import { everyDay } from './lib/repeat';
import type { Category, Command, Data, EventInput, Occurrence, Scope, Friend, Settings, SharedCalendar, Sharing, Task, Template } from './lib/types';
import { morph, setMotion, transition } from './motion';

export type View = 'month' | 'week' | 'day' | 'list';
export type Tab = 'env' | 'grid' | 'alert' | 'share' | 'hol' | 'cat' | 'tpl' | 'bin' | 'backup';
export interface Rect { left: number; top: number; right: number; bottom: number }

/** 시간표 위에 떠 있는 미리보기. 끌고 있거나, 새 일정의 제목을 입력하는 동안 보인다. */
export interface Ghost { day: Day; start: number; end: number; title: string; color: string; hold?: boolean }
/** 시간표 밖(종일 칸, 월 보기)에서 끌 때 커서를 따라다니는 이름표 */
export interface Fly { x: number; y: number; title: string; color: string }

export type Pop =
  /** `input`이 있으면 그 내용으로 시작한다(여러 날, 복제, 이어 쓰기) */
  | { kind: 'new'; key: number; day: Day; start: number; end: number; allDay: boolean; rect: Rect; input?: EventInput; copy?: boolean }
  | { kind: 'show'; key: number; event: Occurrence; rect: Rect }
  | { kind: 'task'; key: number; task: Task; rect: Rect }
  /** 월 보기의 `n개 더` */
  | { kind: 'more'; key: number; day: Day; rect: Rect };
export interface Editing { key: number; id: string | null; date: Day; input: EventInput }
interface Act { name: string; run: () => void }
interface Snack { key: number; text: string; undo?: boolean; action?: Act; also?: Act }
interface Asking { key: number; verb: string; event: Occurrence; scopes: Scope[]; done: (s: Scope) => void }

interface State extends Data {
  ready: boolean;
  /** 데이터를 열지 못한 이유 */
  broken: string | null;
  dark: boolean;
  view: View;
  /** 보고 있는 기준 날짜 */
  cur: Day;
  now: Wall;
  pop: Pop | null;
  editing: Editing | null;
  asking: Asking | null;
  /** 기록을 쓰고 있는 일정 */
  noting: { key: number; event: Occurrence } | null;
  reporting: boolean;
  /** 검색과 빠른 입력 */
  finding: boolean;
  /** 단축키 안내 */
  help: boolean;
  /** 할 일 목록을 펼쳤는지 */
  side: boolean;
  /** 왼쪽 목록을 접었는지 */
  folded: boolean;
  tab: Tab | null;
  /** 설정에서 고른 카테고리 */
  picked: string;
  pickedTemplate: string | null;
  sharing: Sharing | null;
  snack: Snack | null;
  ghost: Ghost | null;
  fly: Fly | null;
  /** 끌고 있는 일정과, 놓으면 들어갈 날짜 칸 */
  lifted: string | null;
  dropDay: Day | null;
  /** 여러 날을 끌 때의 마지막 날 */
  dropTo: Day | null;
}

const media = matchMedia('(prefers-color-scheme:dark)');
export const useApp = create<State>(() => ({
  ready: false, broken: null, dark: media.matches, view: innerWidth < 640 ? 'day' : 'week', cur: today(), now: nowWall(),
  settings: { design: 'minimal', theme: 'auto', accent: '', shape: 'bar', motion: true, density: 'normal', scale: 'normal', preview: 'normal', first_day: 1, weekend: true, work_start: 9, work_end: 18, remind: 10, remind_day: -540, places: true, hotkey: '', holidays: true, holiday_auto: true, holiday_from: '', font: '', tray: true, autostart: true },
  categories: [], counts: {}, events: [], tasks: [], trash: [], templates: [], holidays: NONE,
  pop: null, editing: null, asking: null, noting: null, reporting: false, finding: false, help: false, folded: localStorage.getItem('folded') === 'true', side: JSON.parse(localStorage.getItem('tasks') ?? 'null') ?? innerWidth >= 1500, tab: null, picked: 'base', pickedTemplate: null, sharing: null, snack: null, ghost: null, fly: null, lifted: null, dropDay: null, dropTo: null,
}));
const get = useApp.getState;
const set = useApp.setState;
let serial = 0;
export const nextKey = () => ++serial;

export const usePalette = () => useApp((s) => paletteOf(s.settings, s.dark));

/** 그날의 공휴일 이름을 알려 주는 함수. 표시를 껐으면 아무것도 돌려주지 않는다. */
export function useHoliday() {
  const h = useApp((s) => s.holidays), shown = useApp((s) => s.settings.holidays);
  return (d: Day) => (shown ? holidayOf(h, d) : undefined);
}

// ---------- 보이는 날짜 ----------

export const HOUR = { cozy: 72, normal: 56, tight: 42 };
export function visibleDays(view: View, cur: Day, s: Settings): Day[] {
  if (view === 'day') return [cur];
  if (view === 'list') return daysFrom(cur, 14);
  if (view === 'week') return daysFrom(weekStart(cur, s.first_day), 7).filter((d) => s.weekend || !isWeekend(d));
  const from = weekStart(monthStart(cur), s.first_day);
  const weeks = Math.ceil(diffDays(from, addMonths(cur, 1)) / 7);
  return daysFrom(from, weeks * 7).filter((d) => s.weekend || !isWeekend(d));
}
const SRC = 'src:';
/** 구독하고 있는 캘린더 */
export const subsOf = (s: Sharing | null) => (s?.friends ?? []).flatMap((friend) => friend.calendars.flatMap((calendar) => (calendar.sub ? [{ friend, calendar, sub: calendar.sub }] : [])));
/** 이 친구가 내 카테고리를 볼 수 있는지 */
export const canSee = (s: Sharing, f: Friend, category: string) => { const who = s.open[category]?.who; return who === 'all' || (who === 'some' && f.grants.includes(category)); };
const subscribed = (id: string): Category | undefined => {
  const found = subsOf(get().sharing).find((s) => `${SRC}${s.friend.id}/${s.calendar.id}` === id);
  return found && { id, name: found.calendar.name, ...found.sub };
};
/** 구독한 일정은 구독마다 정한 색을 쓴다 */
export const categoryOf = (list: Category[], id: string): Category =>
  (id.startsWith(SRC) ? subscribed(id) : undefined) ?? list.find((c) => c.id === id) ?? list[0] ?? { id, name: '', color: '#5b6470', visible: true };
export const colorOf = (o: Occurrence) => categoryOf(get().categories, o.category_id).color;
export const catChoices = (list: Category[]) => list.map((c) => ({ value: c.id, name: c.name, color: c.color }));

// ---------- 불러오기 ----------

/** 전환이 끝나기 전에 또 누르면 여기서부터 이어서 센다 */
let target: { view: View; cur: Day } = { view: get().view, cur: get().cur };
let latest = 0;

/** 데이터를 새로 읽고 `apply`로 화면에 반영한다. 그사이 더 새로운 요청이 있으면 버린다. */
async function load(apply: (update: () => void) => void) {
  const n = ++latest;
  const { view, cur } = target;
  // 설정에 따라 보이는 범위가 달라지므로 어느 설정에서든 충분한 범위를 읽는다
  const [from, to] =
    view === 'month' ? [addDays(monthStart(cur), -7), addDays(addMonths(cur, 1), 14)] : [addDays(cur, -7), addDays(cur, 15)];
  // 공유에 문제가 있어도 내 일정은 보여준다
  const [data, theirs] = await Promise.all([call<Data>({ cmd: 'load', from, to }), share<Occurrence[]>({ cmd: 'events', from, to }).catch(() => [])]);
  if (n !== latest) return;
  data.events.push(...theirs);
  data.events.push(...data.tasks.flatMap((t) => placed(t) ?? []));
  apply(() => set((s) => ({ ...data, view, cur, ready: true, broken: null, now: nowWall(), dark: isDark(data.settings), pop: s.pop })));
  setMotion(data.settings.motion);
}
const isDark = (s: Settings) => (s.theme === 'auto' ? media.matches : s.theme === 'dark');
export const refresh = (dropped?: { day: Day; start: Wall }) => load((u) => morph(u, dropped));

const fail = (e: unknown) => say(typeof e === 'string' ? e : `문제가 생겼습니다: ${e instanceof Error ? e.message : String(e)}`);

export async function start() {
  try {
    // 구독의 색을 알아야 하므로 먼저 읽는다
    await readSharing().catch(() => {});
    await load((u) => u());
  } catch (e) {
    set({ broken: typeof e === 'string' ? e : String(e) });
  }
}

/** 작은 입력창에 필요한 것만 읽는다. 달력은 읽지 않으므로 `ready`는 그대로 둔다. */
export async function startQuick() {
  const now = nowWall(), day = dayOf(now);
  const { settings, categories, holidays } = await call<Data>({ cmd: 'load', from: day, to: addDays(day, 1) });
  set({ settings, categories, holidays, now, dark: isDark(settings) });
  setMotion(settings.motion);
}

// ---------- 이동 ----------

function move(view: View, cur: Day, type: string) {
  if (view === target.view && cur === target.cur) return;
  target = { view, cur };
  set({ pop: null, ghost: null });
  load((u) => transition(type, u)).catch(fail);
}
export const go = (n: number) => {
  const { view, cur } = target;
  move(view, view === 'month' ? addMonths(cur, n) : addDays(cur, n * { day: 1, week: 7, list: 14 }[view]), n > 0 ? 'next' : 'prev');
};
export const setView = (view: View, cur = target.cur) => move(view, cur, 'zoom');
export const jump = (day: Day) => {
  const { view, cur } = target;
  const same = view === 'month' ? day.slice(0, 7) === cur.slice(0, 7)
    : view === 'week' && weekStart(day, get().settings.first_day) === weekStart(cur, get().settings.first_day);
  if (same) {
    target = { view, cur: day };
    set({ cur: day });
  } else move(view, day, day > cur ? 'next' : 'prev');
};

// ---------- 알림줄 ----------

let snackTimer = 0;
export function say(text: string, more: Pick<Snack, 'undo' | 'action' | 'also'> = {}, ms = 6000) {
  clearTimeout(snackTimer);
  set({ snack: { key: nextKey(), text, ...more } });
  snackTimer = window.setTimeout(() => set({ snack: null }), ms);
}
export const hush = () => set({ snack: null });

// ---------- 바꾸기 ----------

/** 순서대로 실행해, 빠르게 이어 눌러도 뒤섞이지 않게 한다. */
let queue: Promise<unknown> = Promise.resolve();
export function change<T = null>(command: Command, message?: string, dropped?: { day: Day; start: Wall }, more?: (out: T) => Snack['action']): Promise<T | undefined> {
  const run = queue.then(async () => {
    try {
      const out = await call<T>(command);
      if (message) say(message, { undo: true, action: more?.(out) });
      await refresh(dropped);
      return out;
    } catch (e) {
      fail(e);
      await refresh().catch(() => {});
    }
  });
  queue = run;
  return run;
}

/** 되돌리기와 다시 하기 */
const step = (cmd: 'undo' | 'redo', yes: string, no: string) => () => {
  queue = queue.then(async () => {
    try {
      const done = await call<boolean>({ cmd });
      say(done ? yes : no);
      if (done) await refresh();
    } catch (e) {
      fail(e);
    }
  });
};

export const undo = step('undo', '되돌렸습니다', '되돌릴 작업이 없습니다');
export const redo = step('redo', '다시 했습니다', '다시 할 작업이 없습니다');

/** 화면에 먼저 반영하고 저장한다. */
export function saveSettings(patch: Partial<Settings>, at?: { x: number; y: number }) {
  const settings = { ...get().settings, ...patch };
  const update = () => set({ settings, dark: isDark(settings) });
  if (patch.theme || patch.design) transition('theme', update, at?.x, at?.y);
  else if (patch.accent !== undefined || patch.shape) transition('fade', update);
  else update();
  setMotion(settings.motion);
  return (queue = queue.then(() => call({ cmd: 'set_settings', settings })).catch(fail));
}

export const setCategory = (c: Category) => {
  morph(() => set((s) => ({ categories: s.categories.map((o) => (o.id === c.id ? c : o)) })));
  queue = queue.then(() => call({ cmd: 'set_category', category: c })).catch((e) => {
    fail(e);
    return refresh();
  });
};

export const setTemplate = (t: Template) => {
  set((s) => ({ templates: s.templates.map((o) => (o.id === t.id ? t : o)) }));
  queue = queue.then(() => call({ cmd: 'set_template', template: t })).catch((e) => {
    fail(e);
    return refresh();
  });
};

// ---------- 일정 ----------

export const blank = (day: Day, startMin: number, endMin: number, allDay = false): EventInput => ({
  category_id: (get().categories.find((c) => c.visible) ?? get().categories[0]).id,
  title: '', location: '', body: '', all_day: allDay,
  start: wall(day, allDay ? 0 : startMin), end: wall(day, allDay ? 1440 : endMin), rrule: null, repeat_until: null, remind: null, private: false,
});
export const inputOf = ({ id: _id, date: _date, task: _task, owner: _owner, owner_name: _name, category: _category, ...input }: Occurrence): EventInput => input;

export const createEvent = (input: EventInput) =>
  change({ cmd: 'create_event', event: { ...input, title: input.title.trim() || '제목 없음' } }, '일정을 만들었습니다', { day: dayOf(input.start), start: input.start });

/** 반복 일정이면 어디까지 적용할지 묻는다. */
function ask(event: Occurrence, verb: string, scopes: Scope[], done: (s: Scope) => void) {
  if (!event.rrule) return done('all');
  if (scopes.length === 1) return done(scopes[0]);
  // 작은 창에서는 알림줄이 고를 것을 가린다. 되돌리기는 Ctrl+Z로도 할 수 있다
  hush();
  set({ asking: { key: nextKey(), event, verb, scopes, done } });
}

// ---------- 할 일 ----------

export const saveTask = (task: Task, message?: string) => {
  const at = placed(task);
  return change({ cmd: 'set_task', task }, message, at ? { day: at.date, start: at.start } : undefined);
};
export const finishTask = (t: Task) => saveTask({ ...t, done_at: t.done_at ? null : nowWall() }, t.done_at ? '다시 할 일로 바꿨습니다' : `‘${t.title}’ 끝냈습니다`);
export const addTask = (task: Partial<Task> & { title: string }) =>
  change<string>({ cmd: 'add_task', task: blankTask(task) }, '할 일을 추가했습니다');
export const blankTask = (task: Partial<Task> & { title: string }): Task => ({ id: '', category_id: todoCategory(), body: '', due: null, start: null, minutes: 30, done_at: null, remind: null, ...task });
/** 따로 고르지 않은 할 일은 `할 일` 카테고리에 넣는다. 지웠으면 첫 카테고리다. */
export const todoCategory = () => categoryOf(get().categories, 'todo').id;
export const openTask = (task: Task, rect: Rect) => { draft = null; set({ ghost: null, pop: { kind: 'task', key: nextKey(), task, rect } }); };
export const removeTask = (t: Task) => change({ cmd: 'delete_task', id: t.id }, '휴지통으로 옮겼습니다', undefined, () => ({ name: '완전히 삭제', run: () => void purge([`task:${t.id}`]) }));
export const toggleSide = () => {
  const side = !get().side;
  localStorage.setItem('tasks', String(side));
  set({ side });
};

export const toggleFold = () => {
  const folded = !get().folded;
  localStorage.setItem('folded', String(folded));
  set({ folded });
};

export function updateEvent(event: Occurrence, input: EventInput, message: string) {
  if (event.task) {
    const day = dayOf(input.start);
    return void saveTask({ ...event.task, ...(input.all_day ? { due: day, start: null } : { start: input.start, minutes: minutesBetween(input.start, input.end) }) }, message);
  }
  const rule = input.rrule !== event.rrule || input.repeat_until !== event.repeat_until;
  const moved = dayOf(input.start) !== event.date;
  // 반복 규칙을 바꾸면 하루만 바꿀 수 없고, 매일 하는 일정을 다른 날로 옮기면 그날만 바꾼다
  const scopes: Scope[] = rule ? ['next', 'all'] : moved && everyDay(event.rrule) ? ['one'] : ['one', 'next', 'all'];
  // 회차를 옮기면 반복이 끝나는 날도 같이 옮겨 마지막 회차가 사라지지 않게 한다
  if (moved && !rule && input.repeat_until) input = { ...input, repeat_until: addDays(input.repeat_until, diffDays(event.date, dayOf(input.start))) };
  ask(event, '변경', scopes, (scope) => {
    const dropped = scope === 'one' || !event.rrule ? { day: dayOf(input.start), start: input.start } : undefined;
    void change({ cmd: 'update_event', id: event.id, date: event.date, scope, event: { ...input, title: input.title.trim() || '제목 없음' } }, message, dropped);
  });
}

export function deleteEvent(event: Occurrence) {
  ask(event, '삭제', ['one', 'next', 'all'], (scope) => {
    void change<string>({ cmd: 'delete_event', id: event.id, date: event.date, scope }, '휴지통으로 옮겼습니다', undefined, (id) => ({
      name: '완전히 삭제',
      run: () => void purge([id]),
    }));
  });
}
export const purge = async (ids: string[]) => {
  await change({ cmd: 'purge', ids });
  say('완전히 삭제했습니다');
};

export const edit = (e: Occurrence) => e.task ? openTask({ ...e.task, body: e.body }, center()) : set({ pop: null, ghost: null, editing: { key: nextKey(), id: e.id, date: e.date, input: inputOf(e) } });
/** 날짜가 없는 할 일도 일정처럼 다룰 수 있게 오늘에 놓는다 */
export const taskEvent = (t: Task): Occurrence => placed(t) ?? { ...placed({ ...t, due: dayOf(get().now) })!, task: t };
/** 그 날짜로 옮겨 가서 보여준다 */
export async function reveal(e: Occurrence) {
  jump(e.date);
  await new Promise((r) => setTimeout(r, 450));
  const el = document.querySelector(`[data-k="${CSS.escape(`${e.id}|${e.date}`)}"]`);
  el?.scrollIntoView({ block: 'center' });
  const rect = el?.getBoundingClientRect() ?? center();
  if (e.task) openTask(e.task, rect);
  else set({ pop: { kind: 'show', key: nextKey(), event: e, rect } });
}
export const note = (event: Occurrence) => event.owner ? undefined : set({ pop: null, ghost: null, noting: { key: nextKey(), event } });
/** 쓰는 동안 저장한다. 달력은 창을 닫을 때 다시 읽는다. */
export function saveBody(id: string, date: Day, body: string): Promise<string> {
  const run = queue.then(() => call<string>({ cmd: 'set_body', id, date, body }));
  queue = run.catch(() => {});
  return run;
}
export const compose = (input: EventInput) => set({ pop: null, ghost: null, editing: { key: nextKey(), id: null, date: dayOf(input.start), input } });

export const center = (): Rect => ({ left: innerWidth / 2 - 170, right: innerWidth / 2 - 180, top: innerHeight * 0.2, bottom: innerHeight * 0.2 });

/** 미리보기의 위치. 화면 밖에 있으면 보이는 곳까지 시간표를 움직인다. */
function ghostRect() {
  const ghost = document.querySelector('.ghost'), cal = document.querySelector('#cal');
  if (!ghost || !cal) return undefined;
  const g = ghost.getBoundingClientRect(), c = cal.getBoundingClientRect();
  const top = document.querySelector('.wh')?.getBoundingClientRect().bottom ?? c.top;
  if (g.top < top) cal.scrollTop -= top - g.top + 24;
  else if (g.bottom > c.bottom) cal.scrollTop += g.bottom - c.bottom + 24;
  return ghost.getBoundingClientRect();
}

/** 새 일정 팝오버를 연다. 시간표에서는 그 자리에 미리보기를 남겨 둔다. */
export function openNew(day: Day, start: number, end: number, allDay: boolean, rect?: Rect, more: { input?: EventInput; copy?: boolean } = {}) {
  const { view, categories } = get();
  const grid = !allDay && (view === 'week' || view === 'day') && visibleDays(view, get().cur, get().settings).includes(day);
  const color = more.input ? categoryOf(categories, more.input.category_id).color : (categories.find((c) => c.visible) ?? categories[0]).color;
  // 미리보기의 위치를 바로 재야 하므로 먼저 그린다
  flushSync(() => set({ pop: null, ghost: grid ? { day, start, end, title: more.input?.title || '새 일정', color, hold: true } : null }));
  draft = null;
  const at = rect ?? ghostRect() ?? document.querySelector(`[data-cell="${day}"]`)?.getBoundingClientRect() ?? center();
  set({ pop: { kind: 'new', key: nextKey(), day, start, end, allDay, rect: at, ...more } });
}
/** 지금부터 가장 가까운 30분 단위 시각 */
export const slot = () => Math.min(22 * 60, Math.ceil(minutesOf(get().now) / 30) * 30);
export function newEvent() {
  const { view, cur, settings, now } = get();
  const t = dayOf(now);
  const day = view === 'month' || visibleDays(view, cur, settings).includes(t) ? t : cur;
  const start = slot();
  openNew(day, start, start + 60, false);
}
/** 여러 날에 걸친 종일 일정 */
export const openSpan = (from: Day, to: Day, rect: Rect) => openNew(from, 540, 600, true, rect, { input: { ...blank(from, 0, 0, true), end: wall(addDays(to, 1)) } });
/** 채워 둔 내용으로 작은 창을 연다. 자정을 넘는 일정은 편집 창에서 고친다. */
export function openWith(input: EventInput, rect?: Rect, copy = false) {
  const day = dayOf(input.start), from = minutesOf(input.start);
  if (!input.all_day && input.end > wall(addDays(day, 1))) return compose(input);
  openNew(day, from, input.all_day ? from + 60 : from + minutesBetween(input.start, input.end), input.all_day, rect, { input, copy });
}
/** 같은 자리에 겹쳐 두지 않고 날짜와 시간을 먼저 고르게 한다. */
export const duplicate = (o: Occurrence, rect?: Rect) => openWith({ ...inputOf(o), rrule: null, repeat_until: null }, rect, true);

/** 저장하지 않은 내용을 다시 여는 함수. 창이 바뀔 때마다 새로 적는다. */
let draft: (() => void) | null = null;
export const setDraft = (again: (() => void) | null) => { if (get().pop) draft = again; };
export const closePop = () => { draft = null; set({ pop: null, ghost: null }); };
/** 저장이나 취소를 누르지 않고 닫을 때. 쓰던 내용이 있으면 이어 쓸 수 있게 한다. */
export function dismissPop() {
  const again = draft;
  closePop();
  if (again) say('저장하지 않고 닫았습니다', { action: { name: '이어 쓰기', run: again } }, 10000);
}

// ---------- 공유 ----------

/** 공유 상태를 읽고, 바뀌었으면 달력도 다시 읽는다. */
export async function readSharing() {
  const sharing = await share<Sharing>({ cmd: 'state' });
  const old = get().sharing;
  // 끌고 있는 동안에는 달력을 바꾸지 않고 다음에 다시 본다
  if (old && old.rev !== sharing.rev && get().lifted) return;
  if (!old || JSON.stringify(old) !== JSON.stringify(sharing)) set({ sharing });
  // 내가 한 일이 아니므로 움직임 없이 바꾼다
  if (old && old.rev !== sharing.rev && get().ready) await load((u) => u());
}
/** 공유 명령을 실행한다. 되지 않으면 이유를 알리고 `undefined`를 돌려준다. */
export async function shareChange<T = null>(command: Parameters<typeof share>[0], message?: string): Promise<T | undefined> {
  try {
    const out = await share<T>(command);
    if (message) say(message);
    await readSharing();
    return out;
  } catch (e) {
    fail(e);
  }
}
export const setSub = (f: Friend, c: SharedCalendar, patch: Partial<NonNullable<SharedCalendar['sub']>>) => {
  const sub = { ...c.sub!, ...patch };
  const calendars = f.calendars.map((o) => (o.id === c.id ? { ...o, sub } : o));
  morph(() => set((s) => ({ sharing: s.sharing && { ...s.sharing, friends: s.sharing.friends.map((o) => (o.id === f.id ? { ...o, calendars } : o)) } })));
  return shareChange({ cmd: 'set_sub', friend: f.id, calendar: c.id, ...sub });
};
/** 구독한 일정을 내 일정으로 만든다. 이미지도 함께 옮긴다. */
export async function copyShared(o: Occurrence) {
  try {
    await share({ cmd: 'copy', owner: o.owner!, id: o.id, date: o.date, category_id: blank(o.date, 0, 60).category_id });
    say('내 일정으로 복사했습니다', { undo: true });
    await refresh();
  } catch (e) {
    fail(e);
  }
}
setInterval(() => { if (!document.hidden && get().ready) readSharing().catch(() => {}); }, 3000);

// ---------- 바깥 변화 ----------

const reload = () => { if (get().ready && !get().lifted) load((u) => u()).catch(() => {}); };
onHolidays(reload);
onChanged(reload);

media.addEventListener('change', () => set((s) => ({ dark: isDark(s.settings) })));
setInterval(() => {
  const now = nowWall();
  if (now === get().now) return;
  const newDay = dayOf(now) !== dayOf(get().now);
  set({ now });
  if (newDay && get().ready) refresh().catch(fail);
}, 5000);
