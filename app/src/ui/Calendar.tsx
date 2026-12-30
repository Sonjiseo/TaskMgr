import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toneVars } from '../lib/color';
import { clock, dayLabel, dayOf, minutesOf, parts, WEEKDAYS, weekday, type Day } from '../lib/dates';
import { dayBlocks, fit, isBar, keyOf, onDay, spans, timeOn, type Block, type Span } from '../lib/layout';
import type { Palette } from '../lib/themes';
import type { Category, Occurrence, Settings } from '../lib/types';
import { categoryOf, finishTask, HOUR, newEvent, nextKey, note, setView, useApp, useHoliday, usePalette, visibleDays } from '../state';
import { startPress } from './drag';

/** 띠 한 줄의 높이. 월 보기의 칸이 낮으면 촘촘하게 놓는다. */
const LANE = 26, DENSE = 22;
/** 일정 글자 한 줄의 높이 */
const LINE = 17;
const describe = (o: Occurrence) =>
  `${dayLabel(dayOf(o.start))} ${o.all_day ? '종일' : `${clock(minutesOf(o.start))}부터 ${clock(minutesOf(o.end))}`} ${o.task ? `할 일 ${o.task.done_at ? '끝냄 ' : ''}` : ''}${o.owner_name ? `${o.owner_name}의 ` : ''}${o.title}${o.body ? ', 기록 있음' : ''}`;

interface Look { categories: Category[]; settings: Settings; palette: Palette; lifted: string | null }
const useLook = (): Look => ({
  categories: useApp((s) => s.categories), settings: useApp((s) => s.settings), palette: usePalette(), lifted: useApp((s) => s.lifted),
});
const paint = (o: Occurrence, l: Look) => toneVars(categoryOf(l.categories, o.category_id).color, l.settings.shape, l.palette);

/** 끌어서 놓을 날짜인지 */
const useDrop = () => {
  const from = useApp((s) => s.dropDay), to = useApp((s) => s.dropTo);
  return (d: Day) => (from && d >= from && d <= (to ?? from) ? (to && to > from ? ' drop range' : ' drop') : '');
};

const open = (o: Occurrence) => (e: React.MouseEvent) => startPress.click(o, e.currentTarget.getBoundingClientRect());

/** 달력에 놓인 할 일의 동그라미. 누르면 끝낸 것으로 바꾼다. 자판으로는 눌러서 연 창에서 바꾼다. */
const Tick = ({ o }: { o: Occurrence }) => o.task ? <i className="tick" title={o.task.done_at ? '다시 할 일로' : '끝냄'} onClick={(e) => { e.stopPropagation(); void finishTask(o.task!); }} /> : null;
const done = (o: Occurrence) => (o.task?.done_at ? ' dn' : '');

function Chip({ s, n, look, solid, day, lane = LANE }: { s: Span; n: number; look: Look; solid: boolean; day: Day; lane?: number }) {
  const key = keyOf(s.o);
  return (
    <button className={`ev chip at${solid ? '' : ' tl solo'}${done(s.o)}${s.o.owner ? ' own' : ''}${s.before ? ' before' : ''}${s.after ? ' after' : ''}${look.lifted === key ? ' lift' : ''}`}
      data-k={key} data-d={day} aria-label={describe(s.o)} onClick={open(s.o)} onDoubleClick={() => note(s.o)}
      style={{ ...paint(s.o, look), left: `calc(${(s.from / n) * 100}% + ${s.before ? 0 : 3}px)`, right: `calc(${((n - s.to - 1) / n) * 100}% + ${s.after ? 0 : 3}px)`, top: s.lane * lane + 1, height: lane - 2 }}>
      {!solid && <>{!s.o.task && <i className="dot" />}<small>{clock(minutesOf(s.o.start))}</small></>}
      <Tick o={s.o} /><b className={s.o.body ? 'nt' : undefined}>{s.o.title}</b>
    </button>
  );
}

const shortest = (hh: number) => Math.min(24, hh / 2);

function TimeBlock({ b, day, look }: { b: Block; day: Day; look: Look }) {
  const { o } = b;
  const hh = HOUR[look.settings.density], key = keyOf(o);
  const { o: _, ...at } = b;
  const px = Math.max((hh * (at.end - at.start)) / 60, shortest(hh)) - 1;
  // 위에 얹힌 일정에 글자가 잘리지 않도록 보이는 줄 수만 쓴다
  const lines = Math.max(1, Math.floor((Math.min(px, (hh * (at.clear - at.start)) / 60) - 4) / LINE));
  const first = dayOf(o.start) === day, last = dayOf(o.end) === day || at.end < 1440 || minutesOf(o.end) === 0;
  return (
    <button className={`ev tb${done(o)}${o.owner ? ' own' : ''}${lines > 1 ? '' : ' s'}${px < 28 ? ' low' : ''}${first ? '' : ' cut-t'}${last ? '' : ' cut-b'}${look.lifted === key ? ' lift' : ''}`}
      data-k={key} data-d={day} data-s={o.start} aria-label={describe(o)} onClick={open(o)} onDoubleClick={() => note(o)}
      style={{ ...paint(o, look), '--ln': lines, zIndex: Math.min(3, at.layer), top: `calc(var(--hh)*${at.start / 60})`, height: px, left: `calc(${at.left}% + 2px)`, width: `calc(${at.width}% - 5px)` } as React.CSSProperties}>
      <span className="tx">
        <b className={o.body ? 'nt' : undefined}><Tick o={o} />{o.title}</b>
        <small>{clock(minutesOf(o.start))}<i>~{clock(minutesOf(o.end) || 1440)}</i></small>
      </span>
      {last && !o.owner && <span className="rs" />}
    </button>
  );
}

function Ghosts({ days, look }: { days: Day[]; look: Look }) {
  const g = useApp((s) => s.ghost);
  const i = g ? days.indexOf(g.day) : -1;
  if (!g || i < 0) return null;
  const w = 100 / days.length;
  return (
    <div className="ghosts">
      <div className={`ghost${g.hold ? ' hold' : ''}`} style={{ ...toneVars(g.color, look.settings.shape, look.palette), left: `calc(${i * w}% + 2px)`, right: 'auto', width: `calc(${w}% - 5px)`, top: `calc(var(--hh)*${g.start / 60})`, height: `calc(var(--hh)*${(Math.min(g.end, 1440) - g.start) / 60})` }}>
        {g.title} {clock(g.start)}~{clock(g.end > 1440 ? g.end - 1440 : g.end)}
      </div>
    </div>
  );
}

function Week({ days, events, look }: { days: Day[]; events: Occurrence[]; look: Look }) {
  const now = useApp((s) => s.now);
  const drop = useDrop(), holiday = useHoliday();
  const bars = useMemo(() => spans(events.filter(isBar), days), [events, days]);
  const n = days.length, t = dayOf(now);
  const lanes = Math.max(0, ...bars.map((b) => b.lane + 1));
  return (
    <div className={`wk${n === 1 ? ' one' : ''}`} style={{ '--n': n } as React.CSSProperties}>
      <div className="wh">
        <div className="g">
          <span />
          {days.map((d) => (
            <button key={d} className={`dh${d === t ? ' t' : ''}${holiday(d) ? ' hd1' : ''}`} aria-label={`${dayLabel(d)} ${holiday(d) ?? ''} 하루 보기`} onClick={() => setView('day', d)}>
              <b>{parts(d).d}</b>{WEEKDAYS[weekday(d)]}{holiday(d) && <em title={holiday(d)}>{holiday(d)}</em>}
            </button>
          ))}
        </div>
        <div className="g ads" style={{ '--adh': `${Math.max(1, lanes) * LANE + 8}px` } as React.CSSProperties}>
          <span className="gl">종일</span>
          {days.map((d) => <div key={d} className={`ad${drop(d)}`} data-ad={d} />)}
          <div className="lay">{bars.map((s) => <Chip key={keyOf(s.o)} s={s} n={n} look={look} solid day={days[s.from]} />)}</div>
        </div>
      </div>
      <div className="g tm">
        <div className="gl">{Array.from({ length: 23 }, (_, i) => <span key={i} style={{ top: `calc(var(--hh)*${i + 1})` }}>{i + 1}시</span>)}</div>
        {days.map((d) => (
          <div key={d} className="col" data-col={d}>
            {dayBlocks(events, d, (shortest(HOUR[look.settings.density]) / HOUR[look.settings.density]) * 60).map((b) => <TimeBlock key={keyOf(b.o)} b={b} day={d} look={look} />)}
            {d === t && <div className="now" style={{ top: `calc(var(--hh)*${minutesOf(now) / 60})` }} />}
          </div>
        ))}
        <Ghosts days={days} look={look} />
      </div>
    </div>
  );
}

function Month({ days, events, look, height, cur }: { days: Day[]; events: Occurrence[]; look: Look; height: number; cur: Day }) {
  const t = useApp((s) => dayOf(s.now));
  const drop = useDrop(), holiday = useHoliday();
  const n = look.settings.weekend ? 7 : 5;
  const weeks = Array.from({ length: days.length / n }, (_, i) => days.slice(i * n, i * n + n));
  const inner = (Math.max(height, 480) - 37) / weeks.length - 35;
  const lane = inner < LANE * 4 ? DENSE : LANE;
  const room = Math.max(2, Math.floor(inner / lane));
  return (
    <div className="mo" style={{ '--n': n } as React.CSSProperties}>
      <div className="r h">{weeks[0].map((d) => <span key={d}>{WEEKDAYS[weekday(d)]}</span>)}</div>
      {weeks.map((week) => {
        const { shown, hidden } = fit(spans(events, week), n, room);
        return (
          <div className="r" key={week[0]}>
            {week.map((d) => (
              <div key={d} data-cell={d} className={`cell${d.slice(0, 7) !== cur.slice(0, 7) ? ' out' : ''}${d === t ? ' t' : ''}${drop(d)}`}>
                <span className={holiday(d) ? 'hd1' : undefined}><button className="d" aria-label={`${dayLabel(d)} ${holiday(d) ?? ''} 하루 보기`} onClick={(e) => { e.stopPropagation(); setView('day', d); }}>{parts(d).d}</button>{holiday(d) && <em title={holiday(d)}>{holiday(d)}</em>}</span>
              </div>
            ))}
            <div className="lay">
              {shown.map((s) => <Chip key={keyOf(s.o)} s={s} n={n} look={look} solid={isBar(s.o)} day={week[s.from]} lane={lane} />)}
              {hidden.map((count, i) => count > 0 && (
                <button key={i} className="more" style={{ left: `calc(${(i / n) * 100}% + 4px)`, top: (room - 1) * lane + 1, height: lane - 2 }} aria-label={`${dayLabel(week[i])} 일정 ${count}개 더 보기`} onClick={(e) => useApp.setState({ ghost: null, pop: { kind: 'more', key: nextKey(), day: week[i], rect: e.currentTarget.getBoundingClientRect() } })}>{count}개 더</button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function List({ days, events, look }: { days: Day[]; events: Occurrence[]; look: Look }) {
  const t = useApp((s) => dayOf(s.now)), holiday = useHoliday();
  const rows = days.map((d) => ({
    d,
    list: onDay(events, d),
  })).filter((r) => r.list.length || holiday(r.d));
  if (!rows.length) return (
    <div className="li empty">
      <p>2주 동안 일정이 없습니다</p>
      <div className="w"><button className="btn k" onClick={newEvent}>새 일정</button><button className="btn o" onClick={() => useApp.setState({ finding: true })}>한 줄로 입력</button></div>
    </div>
  );
  return (
    <div className="li">
      {rows.map(({ d, list }) => (
        <section key={d} className={d === t ? 't' : ''}>
          <div className={`n${holiday(d) ? ' hd1' : ''}`}><b>{parts(d).d}</b>{WEEKDAYS[weekday(d)]}</div>
          <div>
            {holiday(d) && <p className="hn">{holiday(d)}</p>}
            {list.map((o) => (
              <button key={keyOf(o)} className="lr" data-k={keyOf(o)} data-d={d} style={paint(o, look)} aria-label={describe(o)} onClick={open(o)}>
                {o.task ? <Tick o={o} /> : <i className="dot" />}<span>{timeOn(o, d)}</span><b className={`${o.body ? 'nt' : ''}${done(o)}`} style={{ fontWeight: 600 }}>{o.title}</b>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function Calendar() {
  const look = useLook();
  const view = useApp((s) => s.view);
  const cur = useApp((s) => s.cur);
  const events = useApp((s) => s.events);
  const box = useRef<HTMLElement>(null);
  const [height, setHeight] = useState(700);
  const [boot, setBoot] = useState(true);
  const { settings, categories } = look;
  const days = useMemo(() => visibleDays(view, cur, settings), [view, cur, settings]);
  const visible = useMemo(() => {
    const off = new Set(categories.filter((c) => !c.visible).map((c) => c.id));
    return events.filter((o) => !off.has(o.category_id));
  }, [events, categories]);

  const grid = view === 'week' || view === 'day';
  // 보기를 바꾸면 근무 시작 시각이 위쪽에 오도록 맞추고, 날짜만 옮기면 그대로 둔다
  useLayoutEffect(() => {
    if (!box.current) return;
    box.current.scrollTop = grid ? HOUR[settings.density] * Math.max(0, settings.work_start - 0.4) : 0;
  }, [grid, view === 'list', settings.density]);
  useLayoutEffect(() => {
    const watch = new ResizeObserver(([e]) => setHeight(e.contentRect.height));
    watch.observe(box.current!);
    const t = setTimeout(() => setBoot(false), 800);
    return () => { watch.disconnect(); clearTimeout(t); };
  }, []);

  return (
    <main id="cal" ref={box} aria-label="캘린더" className={`${settings.shape === 'bar' ? 'bar' : ''}${boot ? ' boot' : ''}`}
      onClick={(e) => startPress.blank(e)}>
      {view === 'month' ? <Month days={days} events={visible} look={look} height={height} cur={cur} />
        : view === 'list' ? <List days={days} events={visible} look={look} />
        : <Week days={days} events={visible} look={look} />}
    </main>
  );
}
