import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { call, isQuick, onQuick, quickHide, quickMore, quickShow, type QuickKind } from '../lib/api';
import { dayOf } from '../lib/dates';
import { describe, describeTask, parseQuick, quickEvent, quickTask, type Quick } from '../lib/quick';
import { blank, blankTask, slot, startQuick, todoCategory, useApp } from '../state';
import { useTokens } from './App';
import { Icon, Seg } from './parts';

if (isQuick) document.documentElement.classList.add('quickwin');

const HINT = { event: '내일 오후 3시 팀 회의', task: '금요일까지 보고서 제출' };

/** 트레이와 전역 단축키로 여는 작은 창. 달력을 열지 않고 한 줄로 추가한다. */
export function QuickAdd() {
  const categories = useApp((s) => s.categories), now = useApp((s) => s.now), dark = useApp((s) => s.dark);
  const [kind, setKind] = useState<QuickKind>('event');
  const [text, setText] = useState(''), [picked, setPicked] = useState<string | null>(null);
  /** 직접 고른 종일 여부. 고르지 않았으면 적은 내용을 따른다 */
  const [whole, setWhole] = useState<boolean | null>(null);
  const [done, setDone] = useState(''), [error, setError] = useState('');
  /** 부탁받은 횟수. 바뀔 때마다 창을 띄운다 */
  const [opened, setOpened] = useState(0);
  const box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const shown = useRef(0), height = useRef(0), busy = useRef(false), timer = useRef(0);
  useTokens();

  const reset = () => { clearTimeout(timer.current); setText(''); setPicked(null); setWhole(null); setDone(''); setError(''); busy.current = false; };
  const hide = () => { quickHide(); reset(); };
  useEffect(() => onQuick((k) => {
    // 추가한 뒤에 다시 연 것이면 비우고, 쓰다가 닫은 것이면 이어 쓰게 한다
    if (busy.current) reset();
    setKind(k);
    startQuick().then(() => setError(''), (e) => setError(String(e))).then(() => setOpened((n) => n + 1));
  }), []);

  const q = useMemo((): Quick => {
    const read = parseQuick(text, now, categories);
    // 시각을 적지 않은 일정은 가장 가까운 30분 단위에 놓는다. 미리 보이므로 고쳐 쓸 수 있다
    if (kind === 'task') return read;
    if (whole ?? (read.timed && read.start === null)) return { ...read, timed: true, start: null, end: 0 };
    return read.start === null ? { ...read, timed: true, last: read.day, start: slot(), end: slot() + 60 } : read;
  }, [text, now, categories, kind, whole]);
  const today = dayOf(now);
  const usual = !categories.length ? '' : kind === 'task' ? todoCategory() : blank(today, 0, 60).category_id;
  const category_id = picked ?? q.category_id ?? usual;
  const ok = !!q.title && categories.length > 0;
  const what = kind === 'task' ? describeTask(q, today) : describe(q, today);

  useLayoutEffect(() => {
    if (!opened) return;
    const open = shown.current !== opened, tall = box.current!.offsetHeight;
    shown.current = opened;
    if (open || tall !== height.current) quickShow(tall, open, dark);
    height.current = tall;
    if (!done) input.current?.focus();
    if (open) input.current?.select();
  }, [opened, categories, done, error, dark, what, kind]);

  const event = () => quickEvent({ ...q, category_id }, blank(today, slot(), slot() + 60));
  const save = async () => {
    if (!ok || busy.current) return;
    busy.current = true;
    try {
      await call(kind === 'task' ? { cmd: 'add_task', task: blankTask({ ...quickTask(q), category_id }) } : { cmd: 'create_event', event: event() });
      setDone(`${kind === 'task' ? '할 일을' : '일정을'} 추가했습니다`);
      timer.current = window.setTimeout(hide, 1100);
    } catch (e) {
      busy.current = false;
      setError(String(e));
    }
  };
  const more = () => { quickMore({ ...event(), title: q.title }); reset(); };
  const swap = () => setKind((k) => (k === 'event' ? 'task' : 'event'));
  useEffect(() => {
    const keys = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.isComposing) hide(); };
    document.addEventListener('keydown', keys);
    return () => document.removeEventListener('keydown', keys);
  }, []);
  if (!opened) return null;

  return (
    <div className="qa" ref={box} data-tauri-drag-region="deep">
      {done ? (
        <div className="qd" role="status"><Icon name="tick" /><div><b>{q.title}</b><small>{what}</small></div><span>{done}</span></div>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <div className="qi">
            <input ref={input} aria-label={kind === 'task' ? '할 일 추가' : '일정 추가'} placeholder={HINT[kind]} value={text} autoComplete="off" spellCheck={false}
              onChange={(e) => {
                // `#회의`처럼 새로 적은 카테고리가 앞서 누른 것보다 우선한다
                const was = parseQuick(text, now, categories), is = parseQuick(e.target.value, now, categories);
                if (is.category_id !== was.category_id) setPicked(null);
                if ((is.start === null) !== (was.start === null)) setWhole(null);
                setText(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return void (e.key === 'Enter' && e.preventDefault());
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); swap(); }
              }} />
            <Seg label="추가할 것" value={kind} options={[['event', '일정'], ['task', '할 일']]} onPick={(k) => { setKind(k); input.current?.focus(); }} />
          </div>
          <div className="chips" role="group" aria-label="카테고리">
            {categories.map((c) => <button key={c.id} type="button" aria-pressed={c.id === category_id} onClick={() => { setPicked(c.id); input.current?.focus(); }}><i className="dot" style={{ '--ec': c.color } as React.CSSProperties} />{c.name}</button>)}
          </div>
          <div className="qf">
            {error ? <span role="alert" className="bad">{error}</span> : <span role="status">{what}</span>}
            {kind === 'event' && <label className="chk"><input type="checkbox" className="ck" checked={q.start === null} onChange={(e) => { setWhole(e.target.checked); input.current?.focus(); }} />종일</label>}
            {kind === 'event' && <button type="button" className="btn" disabled={!categories.length} onClick={more}>자세히</button>}
            <button className="btn k" disabled={!ok}>추가</button>
          </div>
        </form>
      )}
    </div>
  );
}
