import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clock, dayLabel, dayOf, minutesOf, wall } from '../lib/dates';
import { lastDay } from '../lib/layout';
import { repeatName } from '../lib/repeat';
import type { Occurrence } from '../lib/types';
import { openLink } from '../lib/api';
import { fillTitle } from '../lib/rich';
import { blank, categoryOf, closePop, compose, createEvent, deleteEvent, edit, say, useApp, type Pop } from '../state';
import { Icon, useLast } from './parts';
import { RichView } from './Rich';

export function whenText(o: Occurrence) {
  const a = dayOf(o.start), b = lastDay(o);
  if (o.all_day) return a === b ? `${dayLabel(a)} 종일` : `${dayLabel(a)}~${dayLabel(b)}`;
  const end = clock(minutesOf(o.end) || 1440);
  return a === b ? `${dayLabel(a)} ${clock(minutesOf(o.start))}~${end}` : `${dayLabel(a)} ${clock(minutesOf(o.start))}~${dayLabel(b)} ${end}`;
}

function Show({ event: o }: { event: Occurrence }) {
  const cat = categoryOf(useApp((s) => s.categories), o.category_id);
  const main = useRef<HTMLButtonElement>(null);
  useEffect(() => main.current?.focus({ preventScroll: true }), []);
  return (
    <>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
        <i className="dot" style={{ '--ec': cat.color, marginTop: 8, width: 12, height: 12 } as React.CSSProperties} />
        <h3 style={{ flex: 1 }}>{o.title}</h3>
        <button className="ib" aria-label="닫기" style={{ margin: '-6px -8px 0 0' }} onClick={closePop}><Icon name="x" size={18} /></button>
      </div>
      <div className="meta">
        <div><Icon name="clock" size={17} /><span>{whenText(o)}</span></div>
        {o.rrule && <div><Icon name="repeat" size={17} /><span>{repeatName(o.rrule)}{o.repeat_until && `, ${dayLabel(o.repeat_until)}까지`}</span></div>}
        {o.location && <div><Icon name="pin" size={17} />{/^https?:\/\//i.test(o.location) ? <button className="lk" onClick={() => void openLink(o.location).catch((e) => say(String(e)))}>{o.location}</button> : <span>{o.location}</span>}</div>}
      </div>
      {o.body && <RichView body={o.body} />}
      <div className="acts">
        <button ref={main} className="btn k" onClick={() => edit(o)}>편집</button>
        <button className="btn o" onClick={() => { closePop(); const { id: _id, date: _date, ...input } = o; void createEvent({ ...input, rrule: null, repeat_until: null }); }}>복제</button>
        <span className="sp" />
        <button className="btn" onClick={() => { closePop(); deleteEvent(o); }}>삭제</button>
      </div>
    </>
  );
}

function Quick({ day, start, end, allDay }: Extract<Pop, { kind: 'new' }>) {
  const categories = useApp((s) => s.categories), templates = useApp((s) => s.templates);
  const [input, setInput] = useState(() => blank(day, start, end, allDay));
  const title = useRef<HTMLInputElement>(null);
  // 템플릿이 채운 제목. 직접 고치지 않았으면 템플릿을 바꿀 때 같이 바뀐다.
  const filled = useRef('');
  useEffect(() => title.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const { ghost } = useApp.getState();
    if (ghost?.hold) useApp.setState({ ghost: { ...ghost, title: input.title.trim() || '새 일정', color: categoryOf(categories, input.category_id).color } });
  }, [input, categories]);
  const apply = (id: string) => {
    const t = templates.find((x) => x.id === id), base = blank(day, start, end, allDay);
    const own = input.title === filled.current ? '' : input.title;
    filled.current = t ? fillTitle(t.title, day) : '';
    setInput({
      ...input, title: own || filled.current, body: t?.body ?? '', category_id: t?.category_id ?? base.category_id,
      end: t && !allDay ? wall(day, start + t.minutes) : base.end,
    });
    const { ghost } = useApp.getState();
    if (ghost?.hold) useApp.setState({ ghost: { ...ghost, end: t ? Math.min(1440, start + t.minutes) : end } });
    title.current?.focus();
  };
  const save = () => { closePop(); void createEvent(input); };
  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <input ref={title} className="big" placeholder="일정 제목" aria-label="일정 제목" autoComplete="off" value={input.title}
        onChange={(e) => setInput({ ...input, title: e.target.value })}
        // 한글을 조합하는 중에 누른 Enter는 글자를 확정할 뿐이다
        onKeyDown={(e) => e.key === 'Enter' && e.nativeEvent.isComposing && e.preventDefault()} />
      <div className="meta"><div><Icon name="clock" size={17} /><span>{dayLabel(day)} {allDay ? '종일' : `${clock(start)}~${clock(minutesOf(input.end) || 1440)}`}</span></div></div>
      <div className="chips">
        {categories.map((c) => (
          <button key={c.id} type="button" aria-pressed={c.id === input.category_id} onClick={() => setInput({ ...input, category_id: c.id })}>
            <i className="dot" style={{ '--ec': c.color } as React.CSSProperties} />{c.name}
          </button>
        ))}
      </div>
      {templates.length > 0 && (
        <select className="in" aria-label="템플릿" defaultValue="" onChange={(e) => apply(e.target.value)}>
          <option value="">템플릿 사용 안 함</option>
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      )}
      <div className="acts">
        <button className="btn k">저장</button>
        <button type="button" className="btn o" onClick={() => compose({ ...input, start: allDay ? input.start : wall(day, start) })}>자세히</button>
        <span className="sp" />
        <button type="button" className="btn" onClick={closePop}>취소</button>
      </div>
    </form>
  );
}

export function Popover() {
  const pop = useApp((s) => s.pop);
  const last = useLast(pop);
  const ref = useRef<HTMLDivElement>(null);
  // 누른 것 옆에 놓고, 그쪽에서 열리는 것처럼 보이게 한다
  useLayoutEffect(() => {
    const el = ref.current;
    if (!pop || !el) return;
    const place = () => {
      const r = pop.rect, w = el.offsetWidth, h = el.offsetHeight;
      let x = r.right + 10;
      if (x + w > innerWidth - 12) x = r.left - w - 10;
      if (x < 12) x = Math.max(12, Math.min(innerWidth - w - 12, r.left));
      const y = Math.max(12, Math.min(innerHeight - h - 12, r.top));
      const mid = (a: number, b: number, size: number) => `${Math.max(0, Math.min(size, a - b))}px`;
      Object.assign(el.style, { left: `${x}px`, top: `${y}px`, transformOrigin: `${mid((r.left + r.right) / 2, x, w)} ${mid((r.top + r.bottom) / 2, y, h)}` });
    };
    place();
    // 본문의 이미지를 읽으면 높이가 늘어난다
    const watch = new ResizeObserver(place);
    watch.observe(el);
    return () => watch.disconnect();
  }, [pop]);
  return (
    <div className="pop" role="dialog" aria-label="일정" ref={ref} hidden={!pop} inert={!pop}>
      {last && (last.kind === 'show' ? <Show key={last.key} event={last.event} /> : <Quick {...last} key={last.key} />)}
    </div>
  );
}
