import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { addDays, clock, dayLabel, dayOf, isDay, diffDays, minutesBetween, minutesOf, wall } from '../lib/dates';
import { keyOf, lastDay, onDay, timeOn } from '../lib/layout';
import { repeatName } from '../lib/repeat';
import type { Occurrence } from '../lib/types';
import { openLink } from '../lib/api';
import { fillTitle } from '../lib/rich';
import { blank, categoryOf, closePop, compose, copyShared, createEvent, deleteEvent, duplicate, edit, openNew, setDraft, nextKey, note, openTask, say, setView, useApp, type Pop, type Rect } from '../state';
import { DateField, Select, TimeField } from './fields';
import { Icon, useLast } from './parts';
import { remindName } from './Remind';
import { unibody } from './Win';
import { RichView } from './Rich';
import { TaskForm } from './Tasks';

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
        {(o.remind !== null || o.private) && <div><Icon name="bell" size={17} /><span>{[o.remind !== null && remindName(o.remind, o.all_day), o.private && '공유하지 않음'].filter(Boolean).join(', ')}</span></div>}
        {o.owner && <div><Icon name="people" size={17} /><span>{o.owner_name}{o.category && `, ${o.category}`}</span></div>}
        {o.location && <div><Icon name="pin" size={17} />{/^https?:\/\//i.test(o.location) ? <button className="lk" onClick={() => void openLink(o.location).catch((e) => say(String(e)))}>{o.location}</button> : <span>{o.location}</span>}</div>}
      </div>
      {o.body ? <RichView body={o.body} /> : !o.owner && <button className="addn" onClick={() => note(o)}>기록 추가</button>}
      {o.owner ? <div className="acts"><button ref={main} className="btn o" onClick={() => { closePop(); void copyShared(o); }}>내 일정으로 복사</button></div> : <div className="acts">
        <button ref={main} className="btn k" onClick={() => note(o)}>기록</button>
        <button className="btn o" onClick={() => edit(o)}>편집</button>
        <button className="btn o" onClick={(e) => duplicate(o, e.currentTarget.closest('.pop')!.getBoundingClientRect())}>복제</button>
        <span className="sp" />
        <button className="btn" onClick={() => { closePop(); deleteEvent(o); }}>삭제</button>
      </div>}
    </>
  );
}

/** 월 보기를 벗어나지 않고 그날의 일정을 모두 보여준다. */
function More({ day, rect }: { day: string; rect: Rect }) {
  const events = useApp((s) => s.events), categories = useApp((s) => s.categories);
  const off = new Set(categories.filter((c) => !c.visible).map((c) => c.id));
  const list = onDay(events.filter((o) => !off.has(o.category_id)), day);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.querySelector('button')?.focus({ preventScroll: true }), []);
  return (
    <>
      <div className="mt2">
        <h3>{dayLabel(day)}</h3>
        <button className="btn" onClick={() => { closePop(); setView('day', day); }}>하루 보기</button>
        <button className="ib" aria-label="닫기" onClick={closePop}><Icon name="x" size={18} /></button>
      </div>
      <div className="mol" ref={box}>
        {list.map((o) => (
          <button key={keyOf(o)} className="lr" onClick={() => (o.task ? openTask(o.task, rect) : useApp.setState({ pop: { kind: 'show', key: nextKey(), event: o, rect } }))}>
            <i className="dot" style={{ '--ec': categoryOf(categories, o.category_id).color } as React.CSSProperties} /><span>{timeOn(o, day)}</span><b>{o.title}</b>
          </button>
        ))}
      </div>
    </>
  );
}

function Quick({ day, start, end, allDay, input: given, copy }: Extract<Pop, { kind: 'new' }>) {
  const categories = useApp((s) => s.categories), templates = useApp((s) => s.templates);
  const [input, setInput] = useState(() => given ?? blank(day, start, end, allDay));
  const title = useRef<HTMLInputElement>(null);
  // 템플릿이 채운 제목. 직접 고치지 않았으면 템플릿을 바꿀 때 같이 바뀐다.
  const filled = useRef('');
  const form = useRef<HTMLFormElement>(null);
  // 복제는 날짜부터 고른다
  useEffect(() => (copy ? form.current!.querySelector<HTMLElement>('[aria-label$="날짜"]') : title.current)?.focus({ preventScroll: true }), []);
  const fresh = useRef(input);
  useEffect(() => {
    // 이어 쓰는 중이면 고치지 않았어도 아직 저장하지 않은 내용이다
    const own = (given?.title && !copy) || input.title !== filled.current && input.title !== fresh.current.title && input.title.trim();
    setDraft(own || input.location !== fresh.current.location || (copy && input !== fresh.current)
      ? () => openNew(dayOf(input.start), minutesOf(input.start), minutesOf(input.start) + minutesBetween(input.start, input.end), allDay, undefined, { input, copy: false }) : null);
  }, [input]);
  useEffect(() => {
    const { ghost } = useApp.getState();
    if (ghost?.hold) useApp.setState({ ghost: { ...ghost, title: input.title.trim() || '새 일정', color: categoryOf(categories, input.category_id).color } });
  }, [input, categories]);
  // 시각은 입력 중에 비어 있을 수 있어 따로 둔다
  const [when, setWhen] = useState({ day, last: allDay ? addDays(dayOf(input.end), -1) : day, from: input.start.slice(11), to: input.end.slice(11) });
  const [error, setError] = useState('');
  const show = (d: string, from: number, to: number) => {
    const { ghost } = useApp.getState();
    if (ghost?.hold) useApp.setState({ ghost: { ...ghost, day: d, start: from, end: Math.min(1440, to) } });
  };
  const move = (next: Partial<typeof when>) => {
    const w = { ...when, ...next };
    const at = (t: string) => minutesOf(`${w.day}T${t}`);
    setError('');
    if (allDay) {
      // 첫날을 옮기면 며칠인지는 유지한다
      if (next.day && isDay(w.day) && isDay(when.day) && isDay(when.last)) w.last = addDays(w.day, Math.max(0, diffDays(when.day, when.last)));
      if (isDay(w.day) && isDay(w.last) && w.last >= w.day) setInput({ ...input, start: wall(w.day), end: wall(addDays(w.last, 1)) });
    }
    else if (isDay(w.day) && w.from && w.to) {
      // 시작이나 날짜를 옮기면 길이를 유지한다
      const length = minutesBetween(input.start, input.end);
      const from = at(w.from), to = next.to ? at(w.to) || 1440 : from + length;
      if (to > from) {
        const end = wall(w.day, to);
        w.to = end.slice(11);
        setInput({ ...input, start: wall(w.day, from), end });
        show(w.day, from, to);
      }
    }
    setWhen(w);
  };
  const [used, setUsed] = useState('');
  const apply = (id: string) => {
    setUsed(id);
    const t = templates.find((x) => x.id === id);
    const own = input.title === filled.current ? '' : input.title;
    filled.current = t ? fillTitle(t.title, dayOf(input.start)) : '';
    const from = minutesOf(input.start), length = t?.minutes ?? end - start;
    const next = allDay ? input.end : wall(dayOf(input.start), from + length);
    setInput({ ...input, title: own || filled.current, body: t?.body ?? '', category_id: t?.category_id ?? blank(day, start, end, allDay).category_id, end: next });
    if (!allDay) {
      setWhen({ ...when, day: dayOf(input.start), from: input.start.slice(11), to: next.slice(11) });
      show(dayOf(input.start), from, from + length);
    }
    title.current?.focus();
  };
  const save = () => {
    if (allDay && isDay(when.day) && isDay(when.last) && when.last < when.day) return setError('마지막 날은 첫날보다 빠를 수 없습니다');
    if (!isDay(when.day) || (allDay && !isDay(when.last)) || (!allDay && (!when.from || !when.to))) return setError('날짜와 시간을 모두 입력하세요');
    if (!allDay && (when.day !== dayOf(input.start) || when.from !== input.start.slice(11) || when.to !== input.end.slice(11))) return setError('종료는 시작보다 늦어야 합니다');
    closePop();
    void createEvent(input);
  };
  return (
    <form ref={form} onSubmit={(e) => { e.preventDefault(); save(); }}>
      {copy && <p className="sm">복제할 날짜와 시간을 고르세요</p>}
      <input ref={title} className="big" placeholder="일정 제목" aria-label="일정 제목" autoComplete="off" value={input.title}
        onChange={(e) => setInput({ ...input, title: e.target.value })}
        // 한글을 조합하는 중에 누른 Enter는 글자를 확정할 뿐이다
        onKeyDown={(e) => e.key === 'Enter' && e.nativeEvent.isComposing && e.preventDefault()} />
      <div className="qk">
        <Icon name="clock" size={17} />
        <div>
          <DateField className="" label={allDay ? '첫 날짜' : '날짜'} value={when.day} onChange={(day) => move({ day })} />
          {allDay ? <>~<DateField className="" label="마지막 날짜" value={when.last} onChange={(last) => move({ last })} /></> : <>
            <TimeField className="" label="시작 시각" value={when.from} onChange={(from) => move({ from })} />~
            <TimeField className="" label="종료 시각" value={when.to} from={when.from} onChange={(to) => move({ to })} />
          </>}
        </div>
        <Icon name="pin" size={17} />
        <input aria-label="장소" placeholder="장소 또는 링크" autoComplete="off" value={input.location} onChange={(e) => setInput({ ...input, location: e.target.value })} />
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      <div className="chips">
        {categories.map((c) => (
          <button key={c.id} type="button" aria-pressed={c.id === input.category_id} onClick={() => setInput({ ...input, category_id: c.id })}>
            <i className="dot" style={{ '--ec': c.color } as React.CSSProperties} />{c.name}
          </button>
        ))}
      </div>
      {templates.length > 0 && (
        <Select label="템플릿" value={used} onPick={apply} options={[{ value: '', name: '템플릿 사용 안 함' }, ...templates.map((t) => ({ value: t.id, name: t.name }))]} />
      )}
      <div className="acts">
        <button className="btn k">저장</button>
        <button type="button" className="btn o" onClick={() => compose(input)}>자세히</button>
        <span className="sp" />
        <button type="button" className="btn" onClick={closePop}>취소</button>
      </div>
    </form>
  );
}

export function Popover() {
  const pop = useApp((s) => s.pop), size = useApp((s) => s.settings.preview);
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
      const y = Math.max(unibody ? 48 : 12, Math.min(innerHeight - h - 12, r.top));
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
    <div className={`pop${last?.kind === 'show' ? ` ${size}` : ''}`} role="dialog" aria-label="일정" ref={ref} hidden={!pop} inert={!pop}>
      {last && (last.kind === 'show' ? <Show key={last.key} event={last.event} /> : last.kind === 'task' ? <TaskForm key={last.key} task={last.task} /> : last.kind === 'more' ? <More key={last.key} day={last.day} rect={last.rect} /> : <Quick {...last} key={last.key} />)}
    </div>
  );
}
