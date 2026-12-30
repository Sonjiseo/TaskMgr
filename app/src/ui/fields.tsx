import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { call } from '../lib/api';
import { addDays, addMonths, clock, dayLabel, daysFrom, dayOf, dayText, hoursText, minutesOf, monthStart, parseDay, parseTime, parts, wall, WEEKDAYS, weekName, weekNo, weekStart, type Day } from '../lib/dates';
import { animate } from '../motion';
import { useApp, useHoliday } from '../state';
import { Icon, type IconName } from './parts';

/**
 * 입력칸 아래에 뜨는 판. 브라우저의 popover로 띄워 대화상자 위에도 보이고 잘리지 않는다.
 * 판을 눌러도 입력칸의 커서가 유지되므로, 입력칸을 떠나면 닫으면 된다.
 */
export function Drop({ anchor, children, ...rest }: { anchor: React.RefObject<HTMLElement | null>; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showPopover();
    const place = () => {
      const a = anchor.current!.getBoundingClientRect();
      el.style.minWidth = `${a.width}px`;
      const w = el.offsetWidth, h = el.offsetHeight;
      const up = a.bottom + h + 14 > innerHeight && a.top > innerHeight - a.bottom;
      el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, a.left))}px`;
      el.style.top = `${up ? Math.max(8, a.top - h - 6) : a.bottom + 6}px`;
      el.style.transformOrigin = up ? 'bottom' : 'top';
    };
    place();
    animate(el, [{ opacity: 0, scale: 0.96 }, { opacity: 1, scale: 1 }], { duration: 160 });
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => { window.removeEventListener('scroll', place, true); window.removeEventListener('resize', place); };
  }, []);
  return <div ref={ref} popover="manual" className="pk" onMouseDown={(e) => e.preventDefault()} onPointerDown={(e) => e.preventDefault()} {...rest}>{children}</div>;
}

/** 한 달 달력 */
export function MonthGrid({ at, onPick, mark, onWeek }: { at: Day; onPick: (d: Day) => void; mark: (d: Day) => string; /** 주면 줄마다 주차를 보인다 */ onWeek?: (first: Day) => void }) {
  const first = useApp((s) => s.settings.first_day), now = useApp((s) => dayOf(s.now));
  const [month, setMonth] = useState(monthStart(at)), holiday = useHoliday();
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => setMonth(monthStart(at)), [at]);
  const p = parts(month);
  const turn = (n: number) => {
    setMonth(addMonths(month, n));
    animate(grid.current, [{ opacity: 0, transform: `translateX(${n * 18}px)` }, { opacity: 1, transform: 'none' }]);
  };
  return (
    <>
      <div className="mh">
        <span>{p.y}년 {p.m}월</span>
        <span style={{ display: 'flex' }}>
          <button type="button" className="ib" aria-label="이전 달" onClick={() => turn(-1)}><Icon name="left" size={17} /></button>
          <button type="button" className="ib" aria-label="다음 달" onClick={() => turn(1)}><Icon name="right" size={17} /></button>
        </span>
      </div>
      <div className={`mini${onWeek ? ' wks' : ''}`} ref={grid}>
        {onWeek && <i>주</i>}
        {Array.from({ length: 7 }, (_, i) => <i key={i}>{WEEKDAYS[(first + i) % 7]}</i>)}
        {daysFrom(weekStart(month, first), 42).flatMap((d, i) => [
          onWeek && i % 7 === 0 && <button key={`w${d}`} type="button" className="wn" aria-label={`${weekName(d)} 보기`} title={weekName(d)} onClick={() => onWeek(d)}>{weekNo(d)}</button>,
          <button key={d} type="button" aria-label={[dayLabel(d), holiday(d)].filter(Boolean).join(' ')} title={holiday(d)} onClick={() => onPick(d)}
            className={`${d.slice(0, 7) !== month.slice(0, 7) ? 'out ' : ''}${mark(d)}${d === now ? ' today' : ''}${holiday(d) ? ' hd1' : ''}`}>{parts(d).d}</button>,
        ])}
      </div>
    </>
  );
}

/** 글자로 입력할 수도 있고 골라도 되는 칸의 공통 부분. 잘못 입력한 채 떠나면 마지막 값으로 돌아간다. */
function useTyped(value: string, show: (v: string) => string, parse: (t: string) => string | null, onChange: (v: string) => void) {
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const good = useRef(value);
  if (value) good.current = value;
  const pick = (v: string) => { good.current = v; setText(null); setOpen(false); onChange(v); };
  return {
    open, pick, setOpen,
    input: {
      value: text ?? show(value), autoComplete: 'off', spellCheck: false, role: 'combobox', 'aria-expanded': open,
      onFocus: (e: React.FocusEvent<HTMLInputElement>) => e.target.select(),
      onClick: () => setOpen(true),
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => { setText(e.target.value); onChange(parse(e.target.value) ?? ''); },
      onBlur: () => { setOpen(false); if (text !== null) { setText(null); if (!value && (text.trim() || good.current)) onChange(good.current); } },
    },
  };
}
/** 열린 판만 닫고, 바깥의 대화상자는 그대로 둔다. */
const shut = (e: React.KeyboardEvent, open: boolean, close: () => void) => {
  if (!open || (e.key !== 'Escape' && e.key !== 'Enter')) return false;
  e.preventDefault();
  e.stopPropagation();
  e.nativeEvent.stopImmediatePropagation();
  close();
  return true;
};

export function DateField({ value, onChange, label, id, empty, className = 'in' }: {
  value: Day; onChange: (d: Day) => void; label: string; id?: string;
  /** 비워 둘 수 있으면, 비었을 때 보이는 글자 */
  empty?: string; className?: string;
}) {
  const now = useApp((s) => dayOf(s.now));
  const ref = useRef<HTMLInputElement>(null);
  const f = useTyped(value, (v) => (v ? dayText(v, now) : ''), (t) => parseDay(t, value || now), onChange);
  return (
    <span className="fd day">
      <input ref={ref} id={id} className={className} aria-label={label} placeholder={empty} {...f.input}
        onBlur={(e) => (empty && !e.target.value ? f.setOpen(false) : f.input.onBlur())}
        onKeyDown={(e) => {
          if (shut(e, f.open, () => f.setOpen(false))) return;
          const by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
          if (by && value) { e.preventDefault(); f.pick(addDays(value, by)); f.setOpen(true); }
        }} />
      {f.open && (
        <Drop anchor={ref} role="dialog" aria-label="날짜 고르기">
          <MonthGrid at={value || now} onPick={f.pick} mark={(d) => (d === value ? 'on' : '')} />
          {empty && value && <button type="button" className="btn" onClick={() => { f.pick(''); }}>{empty}</button>}
        </Drop>
      )}
    </span>
  );
}

/** 장소. 전에 쓴 장소에서 골라 넣을 수 있다. */
export function PlaceField({ value, onChange, id, className }: { value: string; onChange: (v: string) => void; id?: string; className?: string }) {
  const on = useApp((s) => s.settings.places);
  const ref = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null), key = useId();
  const [known, setKnown] = useState<string[]>([]);
  const [open, setOpen] = useState(false), [at, setAt] = useState(-1);
  const word = value.trim().toLowerCase();
  const found = !open || !on ? [] : known.filter((p) => p.toLowerCase().includes(word) && p !== value.trim())
    .sort((a, b) => +b.toLowerCase().startsWith(word) - +a.toLowerCase().startsWith(word)).slice(0, 8);
  const show = () => { setAt(-1); setOpen(true); };
  const pick = (p: string) => { onChange(p); setOpen(false); };
  useLayoutEffect(() => { list.current?.querySelector('[data-at]')?.scrollIntoView({ block: 'nearest' }); }, [at]);
  return (
    <>
      <input ref={ref} id={id} className={className} aria-label="장소" placeholder="장소 또는 링크" autoComplete="off" value={value}
        role="combobox" aria-expanded={found.length > 0} aria-autocomplete="list" aria-controls={found.length ? key : undefined} aria-activedescendant={found[at] ? `${key}${at}` : undefined}
        onFocus={() => { if (on) call<string[]>({ cmd: 'places' }).then(setKnown, () => {}); show(); }} onClick={show} onBlur={() => setOpen(false)}
        onChange={(e) => { onChange(e.target.value); show(); }}
        onKeyDown={(e) => {
          // 한글을 조합하는 중의 Enter는 글자를 마치는 것이다
          if (e.nativeEvent.isComposing || !found.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(-1, Math.min(found.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))); }
          else if (e.key === 'Escape' || (e.key === 'Enter' && found[at])) shut(e, true, () => (e.key === 'Enter' ? pick(found[at]) : setOpen(false)));
        }} />
      {found.length > 0 && (
        <Drop anchor={ref} role="listbox" aria-label="전에 쓴 장소" id={key}>
          <div className="opts plc" ref={list}>
            {found.map((p, i) => <button key={p} id={`${key}${i}`} type="button" role="option" tabIndex={-1} aria-selected={i === at} data-at={i === at || undefined} title={p} onPointerMove={() => i !== at && setAt(i)} onClick={() => pick(p)}><span>{p}</span></button>)}
          </div>
        </Drop>
      )}
    </>
  );
}

/** `from`을 주면 그 뒤의 시각만 보여주고 길이를 함께 적는다. */
export function TimeField({ value, onChange, label, from, className = 'in' }: { value: string; onChange: (t: string) => void; label: string; from?: string; className?: string }) {
  const ref = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const f = useTyped(value, (v) => v, parseTime, onChange);
  const start = from ? minutesOf(`T${from}`.padStart(16, '0')) : -1;
  const now = value ? minutesOf(`T${value}`.padStart(16, '0')) : 540;
  const times = from
    ? [15, ...Array.from({ length: 48 }, (_, i) => (i + 1) * 30)].map((m) => start + m).filter((m) => m <= 1440)
    : Array.from({ length: 48 }, (_, i) => i * 30);
  useLayoutEffect(() => {
    if (!f.open) return;
    const box = list.current!, at = box.querySelector<HTMLElement>('[data-near]');
    if (at) box.scrollTop = at.offsetTop - box.clientHeight / 2 + at.offsetHeight / 2;
  }, [f.open]);
  const near = times.reduce((a, b) => (Math.abs(b - now) < Math.abs(a - now) ? b : a), times[0]);
  const text = (m: number) => wall('2000-01-01', m).slice(11);
  return (
    <span className="fd time">
      <input ref={ref} className={className} aria-label={label} inputMode="numeric" {...f.input}
        onKeyDown={(e) => {
          if (shut(e, f.open, () => f.setOpen(false))) return;
          const by = { ArrowUp: -15, ArrowDown: 15 }[e.key];
          if (by && value) { e.preventDefault(); f.pick(text(Math.max(0, Math.min(1425, now + by)))); }
        }} />
      {f.open && times.length > 0 && (
        <Drop anchor={ref} role="listbox" aria-label={label}>
          <div className="opts" ref={list}>
            {times.map((m) => (
              <button key={m} type="button" role="option" tabIndex={-1} aria-selected={text(m) === value} data-near={m === near || undefined} onClick={() => f.pick(text(m))}>
                {clock(m).padStart(5, '0')}{from && <small>{hoursText(m - start)}</small>}
              </button>
            ))}
          </div>
        </Drop>
      )}
    </span>
  );
}

export interface Choice<T> { value: T; name: string; color?: string; note?: string }
export function Select<T extends string | number>({ value, options, onPick, label, id, holder, icon, className = 'in' }: {
  /** 이름표 없이 놓을 때 무엇을 고르는 칸인지 알려 준다 */
  icon?: IconName; value: T | null; options: Choice<T>[]; onPick: (v: T) => void; label?: string; id?: string;
  /** 고른 것이 없을 때 보이는 글자 */
  holder?: string; className?: string;
}) {
  const ref = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<number | null>(null);
  const now = options.find((o) => o.value === value);
  const open = at !== null;
  const pick = (i: number) => { setAt(null); if (options[i]) onPick(options[i].value); };
  useLayoutEffect(() => { if (open) list.current?.querySelector('[data-at]')?.scrollIntoView({ block: 'nearest' }); }, [at]);
  const typed = useRef({ text: '', time: 0 });
  const key = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' ? shut(e, open, () => setAt(null)) : false) return;
    const start = Math.max(0, options.findIndex((o) => o.value === value));
    if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
      e.preventDefault();
      if (!open) return setAt(start);
      if (e.key === 'Enter' || e.key === ' ') return pick(at);
      return setAt(Math.max(0, Math.min(options.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))));
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const t = typed.current;
      typed.current = { text: Date.now() - t.time < 800 ? t.text + e.key : e.key, time: Date.now() };
      const i = options.findIndex((o) => o.name.startsWith(typed.current.text));
      if (i >= 0) setAt(i);
    }
  };
  const dot = (o?: Choice<T>) => o?.color && <i className="dot" style={{ '--ec': o.color } as React.CSSProperties} />;
  return (
    <span className="fd sel">
      <button ref={ref} id={id} type="button" className={className} role="combobox" aria-expanded={open} aria-label={label && `${label}: ${now?.name ?? holder ?? ''}`}
        onClick={() => setAt(open ? null : Math.max(0, options.findIndex((o) => o.value === value)))} onKeyDown={key} onBlur={() => setAt(null)}>
        {icon && <Icon name={icon} size={16} />}{dot(now)}<span className={now ? undefined : 'ph'}>{now?.name ?? holder}</span><Icon name="down" size={16} />
      </button>
      {open && (
        <Drop anchor={ref} role="listbox" aria-label={label}>
          <div className="opts" ref={list}>
            {options.map((o, i) => (
              <button key={o.value} type="button" role="option" tabIndex={-1} aria-selected={o.value === value} data-at={i === at || undefined} onPointerMove={() => i !== at && setAt(i)} onClick={() => pick(i)}>
                {dot(o)}{o.name}{o.note && <small>{o.note}</small>}
              </button>
            ))}
          </div>
        </Drop>
      )}
    </span>
  );
}
