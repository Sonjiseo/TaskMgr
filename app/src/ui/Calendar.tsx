import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toneVars } from '../lib/color';
import { clock, dayLabel, dayOf, minutesOf, parts, WEEKDAYS, weekday, type Day } from '../lib/dates';
import { dayBlocks, fit, isBar, keyOf, spans, type Block, type Span } from '../lib/layout';
import type { Palette } from '../lib/themes';
import type { Category, Occurrence, Settings } from '../lib/types';
import { categoryOf, HOUR, setView, useApp, usePalette, visibleDays } from '../state';
import { startPress } from './drag';

const LANE = 26;
const describe = (o: Occurrence) =>
  `${dayLabel(dayOf(o.start))} ${o.all_day ? '종일' : `${clock(minutesOf(o.start))}부터 ${clock(minutesOf(o.end))}`} ${o.title}`;

interface Look { categories: Category[]; settings: Settings; palette: Palette; lifted: string | null }
const useLook = (): Look => ({
  categories: useApp((s) => s.categories), settings: useApp((s) => s.settings), palette: usePalette(), lifted: useApp((s) => s.lifted),
});
const paint = (o: Occurrence, l: Look) => toneVars(categoryOf(l.categories, o.category_id).color, l.settings.shape, l.palette);

const open = (o: Occurrence) => (e: React.MouseEvent) => startPress.click(o, e.currentTarget.getBoundingClientRect());

function Chip({ s, n, look, solid, day }: { s: Span; n: number; look: Look; solid: boolean; day: Day }) {
  const key = keyOf(s.o);
  return (
    <button className={`ev chip at${solid ? '' : ' tl solo'}${s.before ? ' before' : ''}${s.after ? ' after' : ''}${look.lifted === key ? ' lift' : ''}`}
      data-k={key} data-d={day} aria-label={describe(s.o)} onClick={open(s.o)}
      style={{ ...paint(s.o, look), left: `calc(${(s.from / n) * 100}% + ${s.before ? 0 : 3}px)`, right: `calc(${((n - s.to - 1) / n) * 100}% + ${s.after ? 0 : 3}px)`, top: s.lane * LANE + 1 }}>
      {!solid && <><i className="dot" /><small>{clock(minutesOf(s.o.start))}</small></>}
      <b>{s.o.title}</b>
    </button>
  );
}

function TimeBlock({ b, day, look }: { b: Block; day: Day; look: Look }) {
  const { o, start, end, col, cols } = b;
  const w = 100 / cols, long = end - start > 30, key = keyOf(o);
  const first = dayOf(o.start) === day, last = dayOf(o.end) === day || end < 1440 || minutesOf(o.end) === 0;
  return (
    <button className={`ev${long ? '' : ' s'}${first ? '' : ' cut-t'}${last ? '' : ' cut-b'}${look.lifted === key ? ' lift' : ''}`}
      data-k={key} data-d={day} data-s={o.start} aria-label={describe(o)} onClick={open(o)}
      style={{ ...paint(o, look), top: `calc(var(--hh)*${start / 60})`, height: `calc(var(--hh)*${Math.max(end - start, 20) / 60} - 1px)`, left: `calc(${col * w}% + 2px)`, width: `calc(${w}% - 5px)` }}>
      <b>{o.title}</b>
      <small>{clock(minutesOf(o.start))}{long && cols === 1 && `~${clock(minutesOf(o.end) || 1440)}`}</small>
      {last && <span className="rs" />}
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
  const drop = useApp((s) => s.dropDay);
  const bars = useMemo(() => spans(events.filter(isBar), days), [events, days]);
  const n = days.length, t = dayOf(now);
  const lanes = Math.max(0, ...bars.map((b) => b.lane + 1));
  return (
    <div className={`wk${n === 1 ? ' one' : ''}`} style={{ '--n': n } as React.CSSProperties}>
      <div className="wh">
        <div className="g">
          <span />
          {days.map((d) => (
            <button key={d} className={`dh${d === t ? ' t' : ''}`} aria-label={`${dayLabel(d)} 하루 보기`} onClick={() => setView('day', d)}>
              <b>{parts(d).d}</b>{WEEKDAYS[weekday(d)]}
            </button>
          ))}
        </div>
        <div className="g ads" style={{ '--adh': `${Math.max(1, lanes) * LANE + 8}px` } as React.CSSProperties}>
          <span className="gl">종일</span>
          {days.map((d) => <div key={d} className={`ad${drop === d ? ' drop' : ''}`} data-ad={d} />)}
          <div className="lay">{bars.map((s) => <Chip key={keyOf(s.o)} s={s} n={n} look={look} solid day={days[s.from]} />)}</div>
        </div>
      </div>
      <div className="g tm">
        <div className="gl">{Array.from({ length: 23 }, (_, i) => <span key={i} style={{ top: `calc(var(--hh)*${i + 1})` }}>{i + 1}시</span>)}</div>
        {days.map((d) => (
          <div key={d} className="col" data-col={d}>
            {dayBlocks(events, d).map((b) => <TimeBlock key={keyOf(b.o)} b={b} day={d} look={look} />)}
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
  const drop = useApp((s) => s.dropDay);
  const n = look.settings.weekend ? 7 : 5;
  const weeks = Array.from({ length: days.length / n }, (_, i) => days.slice(i * n, i * n + n));
  const room = Math.max(2, Math.floor(((Math.max(height, 560) - 34) / weeks.length - 38) / LANE));
  return (
    <div className="mo" style={{ '--n': n } as React.CSSProperties}>
      <div className="r h">{weeks[0].map((d) => <span key={d}>{WEEKDAYS[weekday(d)]}</span>)}</div>
      {weeks.map((week) => {
        const { shown, hidden } = fit(spans(events, week), n, room);
        return (
          <div className="r" key={week[0]}>
            {week.map((d) => (
              <div key={d} data-cell={d} className={`cell${d.slice(0, 7) !== cur.slice(0, 7) ? ' out' : ''}${d === t ? ' t' : ''}${drop === d ? ' drop' : ''}`}>
                <button className="d" aria-label={`${dayLabel(d)} 하루 보기`} onClick={(e) => { e.stopPropagation(); setView('day', d); }}>{parts(d).d}</button>
              </div>
            ))}
            <div className="lay">
              {shown.map((s) => <Chip key={keyOf(s.o)} s={s} n={n} look={look} solid={isBar(s.o)} day={week[s.from]} />)}
              {hidden.map((count, i) => count > 0 && (
                <button key={i} className="more" style={{ left: `${(i / n) * 100}%`, top: (room - 1) * LANE + 1 }} aria-label={`${dayLabel(week[i])} 일정 ${count}개 더 보기`} onClick={() => setView('day', week[i])}>{count}개 더</button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function List({ days, events, look }: { days: Day[]; events: Occurrence[]; look: Look }) {
  const t = useApp((s) => dayOf(s.now));
  const rows = days.map((d) => ({
    d,
    list: spans(events, [d]).map((s) => s.o).sort((a, b) => +isBar(b) - +isBar(a) || a.start.localeCompare(b.start)),
  })).filter((r) => r.list.length);
  if (!rows.length) return <div className="li"><p className="empty">2주 동안 일정이 없습니다. N을 눌러 새 일정을 만드세요.</p></div>;
  const time = (o: Occurrence, d: Day) => {
    if (isBar(o)) return '종일';
    const from = dayOf(o.start) < d ? 0 : minutesOf(o.start), to = dayOf(o.end) > d ? 1440 : minutesOf(o.end);
    return `${clock(from)}~${clock(to)}`;
  };
  return (
    <div className="li">
      {rows.map(({ d, list }) => (
        <section key={d} className={d === t ? 't' : ''}>
          <div className="n"><b>{parts(d).d}</b>{WEEKDAYS[weekday(d)]}</div>
          <div>
            {list.map((o) => (
              <button key={keyOf(o)} className="lr" data-k={keyOf(o)} data-d={d} style={paint(o, look)} aria-label={describe(o)} onClick={open(o)}>
                <i className="dot" /><span>{time(o, d)}</span><b style={{ fontWeight: 600 }}>{o.title}</b>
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
