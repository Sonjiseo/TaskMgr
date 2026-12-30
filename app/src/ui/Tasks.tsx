import { useEffect, useRef, useState } from 'react';
import { dayLabel, dayOf, hoursText, minutesOf, nowWall, clock, wall, type Day } from '../lib/dates';
import { parseQuick } from '../lib/quick';
import type { Task } from '../lib/types';
import { addTask, catChoices, categoryOf, closePop, finishTask, center, note, openTask, removeTask, saveTask, setDraft, taskEvent, toggleSide, useApp } from '../state';
import { startPress } from './drag';
import { DateField, Select, TimeField } from './fields';
import { Icon } from './parts';
import { RemindSelect } from './Remind';
import { DURATIONS } from './Templates';

const css = (v: Record<string, string>) => v as React.CSSProperties;

/** 할 일을 눌렀을 때 뜨는 창. 보기와 고치기를 겸한다. */
export function TaskForm({ task }: { task: Task }) {
  const categories = useApp((s) => s.categories), today = useApp((s) => dayOf(s.now));
  const [t, setT] = useState(task);
  const [day, setDay] = useState<Day>(task.start ? dayOf(task.start) : '');
  const [time, setTime] = useState(task.start ? task.start.slice(11) : '14:00');
  const [error, setError] = useState('');
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    const now = { ...t, start: day ? (time ? `${day}T${time}` : t.start) : null };
    const same = JSON.stringify(now) === JSON.stringify(task);
    setDraft(same ? null : () => openTask(now, document.querySelector(`[data-task="${CSS.escape(t.id)}"]`)?.getBoundingClientRect() ?? center()));
  }, [t, day, time]);
  const set = (v: Partial<Task>) => { setError(''); setT({ ...t, ...v }); };
  const save = () => {
    if (!t.title.trim()) return setError('할 일을 입력하세요');
    if (day && !time) return setError('시각을 입력하세요');
    closePop();
    void saveTask({ ...t, start: day ? `${day}T${time}` : null }, '할 일을 저장했습니다');
  };
  const minutes = [...DURATIONS, ...(DURATIONS.some(([m]) => m === t.minutes) ? [] : [[t.minutes, hoursText(t.minutes)] as [number, string]])];
  return (
    <form onSubmit={(e) => { e.preventDefault(); save(); }}>
      <div className="tt1">
        <input type="checkbox" className="ck" aria-label="끝냄" checked={!!task.done_at} style={css({ '--c': categoryOf(categories, t.category_id).color })} onChange={() => { closePop(); void finishTask(task); }} />
        <input ref={title} className="big" aria-label="할 일" value={t.title} autoComplete="off" onChange={(e) => set({ title: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && e.nativeEvent.isComposing && e.preventDefault()} />
      </div>
      {task.done_at && <p className="sm" style={{ marginTop: 4 }}>{dayLabel(dayOf(task.done_at))} {clock(minutesOf(task.done_at))}에 끝냈습니다</p>}
      <div className="tf">
        <span>기한</span><div><DateField label="기한" empty="기한 없음" value={t.due ?? ''} onChange={(d) => set({ due: d || null })} /></div>
        <span>시간 배정</span>
        <div>
          <DateField label="배정할 날짜" empty="배정 안 함" value={day} onChange={(d) => { setError(''); setDay(d); }} />
          {day && <><TimeField label="배정할 시각" value={time} onChange={(v) => { setError(''); setTime(v); }} />
            <Select label="걸리는 시간" value={t.minutes} options={minutes.map(([value, name]) => ({ value, name }))} onPick={(m) => set({ minutes: m })} /></>}
          {!day && <button type="button" className="btn" onClick={() => setDay(today)}>오늘</button>}
        </div>
        <span>카테고리</span><div><Select label="카테고리" value={categoryOf(categories, t.category_id).id} options={catChoices(categories)} onPick={(category_id) => set({ category_id })} /></div>
        <span>알림</span><div><RemindSelect value={t.remind} allDay={!day} onPick={(remind) => set({ remind })} /></div>
      </div>
      {error && <p className="err" role="alert">{error}</p>}
      <div className="acts">
        <button className="btn k">저장</button>
        <button type="button" className="btn o" onClick={() => note(taskEvent(task))}>{task.body ? '기록 열기' : '기록'}</button>
        <span className="sp" />
        <button type="button" className="btn" onClick={() => { closePop(); void removeTask(task); }}>삭제</button>
      </div>
    </form>
  );
}

const dueOf = (t: Task) => (t.start ? dayOf(t.start) : t.due);

function Row({ t, today }: { t: Task; today: Day }) {
  const categories = useApp((s) => s.categories);
  const day = dueOf(t), late = !t.done_at && !!t.due && t.due < today;
  const when = t.done_at ? '' : [t.start && `${dayOf(t.start) === today ? '오늘' : dayLabel(dayOf(t.start))} ${clock(minutesOf(t.start))}`, t.due && `${t.due === today ? '오늘' : dayLabel(t.due)}까지`].filter(Boolean).join(', ');
  return (
    <div className={`tk${t.done_at ? ' done' : ''}`} data-task={t.id}>
      <input type="checkbox" className="ck" aria-label={`${t.title} 끝냄`} checked={!!t.done_at} style={css({ '--c': categoryOf(categories, t.category_id).color })} onChange={() => void finishTask(t)} />
      <button onClick={(e) => startPress.task(t, e.currentTarget.getBoundingClientRect())}>
        <b className={t.body ? 'nt' : undefined}>{t.title}</b>
        {when && day && <small className={late ? 'late' : undefined}>{when}</small>}
      </button>
    </div>
  );
}

export function Tasks() {
  const tasks = useApp((s) => s.tasks), categories = useApp((s) => s.categories), today = useApp((s) => dayOf(s.now));
  const [text, setText] = useState('');
  const [all, setAll] = useState(false);
  const off = new Set(categories.filter((c) => !c.visible).map((c) => c.id));
  const open = tasks.filter((t) => !t.done_at && !off.has(t.category_id));
  const done = tasks.filter((t) => t.done_at && !off.has(t.category_id)).sort((a, b) => b.done_at!.localeCompare(a.done_at!));
  const groups: [string, Task[]][] = [
    ['지난 일', open.filter((t) => { const d = dueOf(t); return d && d < today; })],
    ['오늘', open.filter((t) => dueOf(t) === today)],
    ['다가오는 일', open.filter((t) => { const d = dueOf(t); return d && d > today; })],
    ['날짜 없음', open.filter((t) => !dueOf(t))],
  ];
  const add = async () => {
    const q = parseQuick(text, nowWall(), categories);
    if (!q.title) return;
    setText('');
    const at = q.start !== null && !q.due;
    await addTask({
      title: q.title, ...(q.category_id && { category_id: q.category_id }),
      ...(q.timed && (at ? { start: wall(q.day, q.start!), minutes: Math.min(1440, q.end - q.start!) } : { due: q.day })),
    });
  };
  return (
    <aside id="tasks" aria-label="할 일">
      <div className="sec"><h2>할 일</h2><button className="ib" aria-label="할 일 접기" onClick={toggleSide}><Icon name="x" size={18} /></button></div>
      <form onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input className="in" aria-label="할 일 추가" placeholder="금요일까지 보고서" value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.nativeEvent.isComposing && e.preventDefault()} />
      </form>
      {groups.map(([name, list]) => list.length > 0 && <section key={name}><h3>{name}</h3>{list.map((t) => <Row key={t.id} t={t} today={today} />)}</section>)}
      {!open.length && <p className="sm" style={{ padding: '14px 6px' }}>남은 할 일이 없습니다</p>}
      {done.length > 0 && <section><button className="more2" aria-expanded={all} onClick={() => setAll(!all)}><Icon name={all ? 'up' : 'down'} size={16} />끝낸 일 {done.length}개</button>{all && done.map((t) => <Row key={t.id} t={t} today={today} />)}</section>}
    </aside>
  );
}
