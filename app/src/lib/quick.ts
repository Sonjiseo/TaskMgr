import { addDays, clock, dayOf, dayText, diffDays, isDay, minutesOf, parts, wall, weekday, WEEKDAYS, type Day, type Wall } from './dates';
import { firstOn, repeatName, writeRule, type Rule } from './repeat';
import type { Category, EventInput, Task } from './types';

/** `다음 주 화요일 오후 3시 팀 회의 #회의` 같은 한 줄을 일정으로 읽는다. 읽지 못한 글자는 제목으로 남긴다. */
export interface Quick {
  title: string;
  /** 날짜나 시각이 하나라도 있었는지 */
  timed: boolean;
  day: Day;
  /** 여러 날이면 마지막 날 */
  last: Day;
  /** 하루 중 분. 없으면 종일 */
  start: number | null;
  end: number;
  rrule: string | null;
  category_id: string | null;
  location: string;
  /** `금요일까지`처럼 기한을 적음 */
  due: boolean;
}

const CLOCK = '(?:(오전|오후|아침|점심|저녁|밤|새벽)\\s?)?(\\d{1,2})(?::(\\d{2})|시(?:\\s?(\\d{1,2})분|\\s?(반))?)';
const NUMBER = '(?:(오전|오후|아침|점심|저녁|밤|새벽)\\s?)?(\\d{1,2})(?::(\\d{2}))?(?:시(?:\\s?(\\d{1,2})분|\\s?(반))?)?';

/** 오전/오후가 없는 1~7시는 업무 시간인 오후로 본다. `03:30`처럼 쓰면 24시간 표기다. */
function minute(half: string | undefined, hour: string, a?: string, b?: string, half30?: string, after?: number): number | null {
  let h = +hour;
  const m = half30 ? 30 : +(a ?? b ?? 0);
  if (h > 24 || m > 59 || (h === 24 && m)) return null;
  if (half && h <= 12) {
    const pm = /오후|저녁|점심/.test(half) || (half === '밤' && h >= 6 && h < 12);
    h = pm ? (h % 12) + 12 : h % 12;
  } else if (after !== undefined) {
    if (h * 60 + m <= after && h <= 12) h += 12;
  } else if (h >= 1 && h <= 7 && !hour.startsWith('0')) h += 12;
  return h * 60 + m;
}

export function parseQuick(input: string, now: Wall, categories: Category[] = []): Quick {
  const today = dayOf(now);
  let text = ` ${input.replace(/\s+/g, ' ').trim()} `;
  /** 낱말의 처음부터 맞는 부분을 떼어 낸다 */
  const take = (source: string, tail = '(?:에|부터|,)?(?=\\s)') => {
    const m = new RegExp(`\\s${source}${tail}`).exec(text);
    if (m) text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`;
    return m;
  };
  const q: Quick = { title: '', timed: false, day: today, last: today, start: null, end: 0, rrule: null, category_id: null, location: '', due: false };

  // 카테고리 이름에는 띄어쓰기가 있을 수 있으므로 긴 이름부터 맞춰 본다
  for (const c of [...categories].sort((a, b) => b.name.length - a.name.length)) {
    const name = c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s?');
    if (take(`#${name}`, '(?=\\s)')) { q.category_id = c.id; break; }
  }
  const place = take('@(\\S+)', '(?=\\s)');
  if (place) q.location = place[1];

  // ---------- 반복 ----------
  let day: Day | null = null;
  const next = (w: number, from = today) => addDays(from, (w - weekday(from) + 7) % 7);
  const every = (rule: Partial<Rule> & Pick<Rule, 'freq'>) => {
    const full = { every: 1, days: [], nth: null, end: false, ...rule };
    // 하루뿐이면 시작일의 요일로 반복한다
    q.rrule = writeRule(full.days.length > 1 ? full : { ...full, days: [] });
    day = full.days.length ? full.days.map((d) => next(d)).sort()[0] : firstOn(q.rrule, today);
  };
  const W = `[${WEEKDAYS}]`;
  // `화 목`, `화,목`, `화요일 목요일`, `화목`
  const before = text;
  let m = take(`(매주|격주|(\\d{1,2})주\\s?(?:마다|간격))\\s?(${W}요일(?:[,·\\s]\\s?${W}요일)*|${W}+(?:[,·\\s]\\s?${W}+(?=[,·\\s]))*(?:요일)?)(?:마다)?`);
  if (m) {
    const days = [...m[3].replace(/요일/g, '')].filter((c) => WEEKDAYS.includes(c)).map((c) => WEEKDAYS.indexOf(c));
    if (new Set(days).size === days.length) every({ freq: 'WEEKLY', every: m[1] === '매주' ? 1 : +(m[2] ?? 2), days });
    else text = before;
  }
  if (!q.rrule && (m = take(`(?:매월|매달)\\s?(첫|둘|셋|넷|마지막|[1-4])(?:째|번째)?\\s?(?:주\\s?)?(${W})요일(?:마다)?`))) every({ freq: 'MONTHLY', nth: { n: { 첫: 1, 둘: 2, 셋: 3, 넷: 4, 마지막: -1 }[m[1]] ?? +m[1], day: WEEKDAYS.indexOf(m[2]) } });
  if (!q.rrule && take('(?:매월|매달)\\s?(?:말일|마지막\\s?날)')) every({ freq: 'MONTHLY', end: true });
  if (!q.rrule && (m = take('(\\d{1,2})일\\s?마다')) && +m[1] > 1) every({ freq: 'DAILY', every: +m[1] });
  if (!q.rrule && take('(매일)')) { q.rrule = 'FREQ=DAILY'; day = today; }
  if (!q.rrule && take('(평일마다|평일)')) { q.rrule = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'; day = [0, 1, 2].map((n) => addDays(today, n)).find((d) => weekday(d) % 6)!; }
  if (!q.rrule && (m = take('(?:매월|매달)\\s?(\\d{1,2})일'))) { q.rrule = 'FREQ=MONTHLY'; day = dayOfMonth(+m[1], today); }

  // ---------- 날짜 ----------
  // `까지`는 하나만 있으면 기한이고, `부터`와 함께 있으면 기간이다
  const date = (source: string, read: (m: RegExpExecArray) => Day | null) => {
    if (day) return;
    const m = take(source, '(까지|에|부터|,)?(?=\\s)');
    if (!m) return;
    const d = read(m);
    if (!d || !isDay(d)) { text = `${text.trimEnd()} ${m[0].trim()} `; return; }
    day = d;
    if (m.at(-1) === '까지') q.due = true;
  };
  const md = (a: string, b: string): Day | null => {
    const d = `${parts(today).y}-${a.padStart(2, '0')}-${b.padStart(2, '0')}`;
    if (!isDay(d)) return null;
    // 지난 지 오래된 날짜는 내년으로 본다
    return diffDays(d, today) > 60 ? `${parts(today).y + 1}${d.slice(4)}` : d;
  };
  if (!day && (m = take('(\\d{1,2})(?:/|월\\s?)(\\d{1,2})일?\\s?[~-]\\s?(?:(\\d{1,2})(?:/|월\\s?))?(\\d{1,2})일?', '(?:까지)?(?=\\s)'))) {
    const a = md(m[1], m[2]), b = md(m[3] ?? m[1], m[4]);
    if (a && b && b > a) { day = a; q.last = b; } else text = `${text.trimEnd()} ${m[0].trim()} `;
  }
  date('(\\d{4})[-./](\\d{1,2})[-./](\\d{1,2})', (m) => `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`);
  date('(\\d{1,2})월\\s?(\\d{1,2})일', (m) => md(m[1], m[2]));
  date('(\\d{1,2})/(\\d{1,2})', (m) => md(m[1], m[2]));
  date('(오늘|내일|모레|글피|어제)', (m) => addDays(today, { 오늘: 0, 내일: 1, 모레: 2, 글피: 3, 어제: -1 }[m[1]]!));
  // 월요일부터 한 주로 센다. `다음 주 화요일`은 일요일에 말해도 바로 다음 화요일이다
  date(`(지난|이번|다음|다다음)\\s?주\\s?([${WEEKDAYS}])(?:요일)?`, (m) => {
    const monday = addDays(today, -((weekday(today) + 6) % 7));
    return addDays(monday, { 지난: -7, 이번: 0, 다음: 7, 다다음: 14 }[m[1]]! + ((WEEKDAYS.indexOf(m[2]) + 6) % 7));
  });
  date(`([${WEEKDAYS}])요일`, (m) => next(WEEKDAYS.indexOf(m[1])));
  date('(\\d{1,3})(일|주)\\s?(?:뒤|후)', (m) => addDays(today, +m[1] * (m[2] === '주' ? 7 : 1)));
  date('(\\d{1,2})일', (m) => dayOfMonth(+m[1], today));

  // ---------- 시각 ----------
  const read = (g: (string | undefined)[], after?: number) => minute(g[0], g[1]!, g[2], g[3], g[4], after);
  if ((m = take(`${NUMBER}\\s?(?:[~-]|부터)\\s?${CLOCK}`, '(?:까지|에)?(?=\\s)'))) {
    // `오후 3시~4시`는 뒤도 오후이고, `10~2시`의 2시는 10시 뒤의 2시다
    const g = m.slice(1), end = g.slice(5);
    const after = read([end[0] && !g[0] && +g[1] >= +end[1] ? undefined : g[0] ?? (end[0] && +g[1] < 12 ? end[0] : undefined), ...g.slice(1, 5)]);
    const b = after === null ? null : read(end, end[0] ? undefined : after);
    if (after !== null && b !== null) { q.start = after; q.end = b <= after ? b + 1440 : b; }
    else text = `${text.trimEnd()} ${m[0].trim()} `;
  } else if ((m = take(CLOCK, '(까지|에|부터|,)?(?=\\s)'))) {
    q.start = read(m.slice(1, 6));
    if (q.start === null) text = `${text.trimEnd()} ${m[0].trim()} `;
    else if (m[6] === '까지') q.due = true;
  } else if ((m = take('(정오|자정)'))) q.start = m[1] === '정오' ? 720 : 0;
  if (q.start !== null && !q.end) {
    q.end = q.start + 60;
    if ((m = take('(\\d{1,2})시간(?:\\s?(반)|\\s?(\\d{1,2})분)?', '(?:\\s?동안)?(?=\\s)'))) q.end = q.start + +m[1] * 60 + (m[2] ? 30 : +(m[3] ?? 0));
    else if ((m = take('(\\d{1,3})분', '(?:\\s?동안)?(?=\\s)'))) q.end = q.start + Math.max(5, +m[1]);
  }
  // 날짜가 없으면 오늘, 이미 지난 시각이면 내일
  q.timed = !!day || q.start !== null;
  q.day = day ?? (q.start !== null && q.start <= minutesOf(now) ? addDays(today, 1) : today);
  if (q.last < q.day) q.last = q.day;
  if (!q.rrule && take('(매주)')) q.rrule = 'FREQ=WEEKLY';
  q.title = text.replace(/\s+/g, ' ').trim();
  return q;
}

const dayOfMonth = (n: number, today: Day): Day | null => {
  if (n < 1 || n > 31) return null;
  for (let d = today, i = 0; i < 62; i++, d = addDays(d, 1)) if (parts(d).d === n) return d;
  return null;
};

/** 읽은 내용을 일정으로 바꾼다. */
export const quickEvent = (q: Quick, base: EventInput): EventInput => ({
  ...base, title: q.title, location: q.location, category_id: q.category_id ?? base.category_id, rrule: q.rrule,
  ...(!q.timed ? {} : q.start === null
    ? { all_day: true, start: wall(q.day), end: wall(addDays(q.last, 1)) }
    : { all_day: false, start: wall(q.day, q.start), end: wall(q.day, q.end) }),
});

/** 읽은 내용을 할 일로 바꾼다. 시각이 있으면 그 시간에 놓고, 날짜만 있으면 기한으로 본다. */
export const quickTask = (q: Quick): Partial<Task> & { title: string } => ({
  title: q.title, ...(q.category_id && { category_id: q.category_id }),
  ...(q.timed && (q.start !== null && !q.due ? { start: wall(q.day, q.start), minutes: Math.min(1440, q.end - q.start) } : { due: q.day })),
});

/** 잘못 읽었는지 바로 알 수 있게 날짜를 모두 적는다 */
export const near = (d: Day, today: Day) => { const n = ['오늘', '내일', '모레'][diffDays(today, d)]; return `${n ? `${n}, ` : ''}${dayText(d, today)}`; };
export const describe = (q: Quick, today: Day) => [
  q.timed && (q.last > q.day ? `${dayText(q.day, today)}~${dayText(q.last, today)}` : near(q.day, today)) + (q.start === null ? (q.due ? '까지' : ' 종일') : ` ${clock(q.start)}~${clock(q.end % 1440)}`),
  q.rrule && repeatName(q.rrule), q.location,
].filter(Boolean).join(', ');
export const describeTask = (q: Quick, today: Day) => (!q.timed ? '날짜 없음' : q.start !== null && !q.due ? describe(q, today) : `${near(q.day, today)}까지`);
