import { useEffect, useRef, useState } from 'react';
import { addDays, dayOf, diffDays, isDay, minutesBetween, minutesOf, wall } from '../lib/dates';
import { REPEATS } from '../lib/repeat';
import type { EventInput } from '../lib/types';
import { createEvent, updateEvent, useApp, type Editing } from '../state';
import { Icon, Modal, useLast } from './parts';

const close = () => useApp.setState({ editing: null });

function Form({ editing, onDirty, asking, keep }: { editing: Editing; onDirty: () => void; asking: boolean; keep: () => void }) {
  const categories = useApp((s) => s.categories);
  const { input: from } = editing;
  const [title, setTitle] = useState(from.title);
  const [allDay, setAllDay] = useState(from.all_day);
  const [startDay, setStartDay] = useState(dayOf(from.start));
  const [endDay, setEndDay] = useState(from.all_day ? addDays(dayOf(from.end), -1) : dayOf(from.end));
  const [startTime, setStartTime] = useState(from.all_day ? '09:00' : from.start.slice(11));
  const [endTime, setEndTime] = useState(from.all_day ? '10:00' : from.end.slice(11));
  const [rule, setRule] = useState(from.rrule ?? '');
  const [until, setUntil] = useState(from.repeat_until ?? '');
  const [cat, setCat] = useState(from.category_id);
  const [place, setPlace] = useState(from.location);
  const [body, setBody] = useState(from.body);
  const [error, setError] = useState('');
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (!editing.id) first.current?.focus(); }, [editing]);

  // 시작을 옮기면 길이를 유지한 채 종료도 따라간다
  const moveStart = (day: string, time: string) => {
    if (isDay(day) && isDay(startDay) && isDay(endDay) && time && startTime && endTime) {
      const length = minutesBetween(`${startDay}T${startTime}`, `${endDay}T${endTime}`);
      if (allDay) setEndDay(addDays(day, Math.max(0, diffDays(startDay, endDay))));
      else if (length > 0) {
        const end = wall(day, minutesOf(`${day}T${time}`) + length);
        setEndDay(dayOf(end));
        setEndTime(end.slice(11));
      }
    }
    setStartDay(day);
    setStartTime(time);
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isDay(startDay) || !isDay(endDay) || (!allDay && (!startTime || !endTime))) return setError('날짜와 시간을 모두 입력하세요');
    const start = allDay ? wall(startDay) : `${startDay}T${startTime}`;
    const end = allDay ? wall(addDays(endDay, 1)) : `${endDay}T${endTime}`;
    if (end <= start) return setError('종료는 시작보다 늦어야 합니다');
    if (rule && until && (!isDay(until) || until < startDay)) return setError('반복 종료일은 시작일보다 빠를 수 없습니다');
    const input: EventInput = { category_id: cat, title, location: place, body, all_day: allDay, start, end, rrule: rule || null, repeat_until: (rule && until) || null };
    close();
    if (!editing.id) return void createEvent(input);
    updateEvent({ ...from, id: editing.id, date: editing.date }, input, '일정을 저장했습니다');
  };
  const time = (label: string, value: string, set: (v: string) => void) => (
    <input type="time" className="in" aria-label={label} value={value} onChange={(e) => set(e.target.value)} />
  );
  const ruleKnown = REPEATS.some(([r]) => r === rule);
  return (
    <form onSubmit={submit} onChange={() => { onDirty(); setError(''); }}>
      <div className="dh2">
        <h2 style={{ fontSize: 17 }}>{editing.id ? '일정 편집' : '새 일정'}</h2>
        <button type="button" className="ib" aria-label="닫기" data-close><Icon name="x" /></button>
      </div>
      <div className="scr">
        <input ref={first} className="big" value={title} placeholder="일정 제목" aria-label="일정 제목" autoComplete="off" onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.nativeEvent.isComposing && e.preventDefault()} />
        <div className="f">
          <label htmlFor="ed-start">시작</label>
          <div className="w">
            <input id="ed-start" type="date" className="in" value={startDay} onChange={(e) => moveStart(e.target.value, startTime)} />
            {!allDay && time('시작 시각', startTime, (v) => moveStart(startDay, v))}
            <label className="chk"><input type="checkbox" className="ck" checked={allDay} onChange={(e) => { setAllDay(e.target.checked); if (e.target.checked && endDay < startDay) setEndDay(startDay); }} />종일</label>
          </div>
          <label htmlFor="ed-end">종료</label>
          <div className="w">
            <input id="ed-end" type="date" className="in" value={endDay} onChange={(e) => setEndDay(e.target.value)} />
            {!allDay && time('종료 시각', endTime, setEndTime)}
          </div>
          {error && <span className="err" role="alert">{error}</span>}
          <label htmlFor="ed-rule">반복</label>
          <div className="w">
            <select id="ed-rule" className="in" value={rule} onChange={(e) => setRule(e.target.value)}>
              {REPEATS.map(([r, name]) => <option key={r} value={r}>{name}</option>)}
              {!ruleKnown && <option value={rule}>사용자 지정 반복</option>}
            </select>
            {rule && <label className="chk"><input type="date" className="in" aria-label="반복 종료일 (비우면 계속)" value={until} onChange={(e) => setUntil(e.target.value)} />{until ? '까지' : '종료일 없음'}</label>}
          </div>
          <label htmlFor="ed-cat">카테고리</label>
          <div className="w">
            <select id="ed-cat" className="in" value={cat} onChange={(e) => setCat(e.target.value)}>
              {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <label htmlFor="ed-place">장소</label>
          <input id="ed-place" className="in" value={place} placeholder="장소 또는 링크" autoComplete="off" onChange={(e) => setPlace(e.target.value)} />
        </div>
        <label className="lab" htmlFor="ed-body">메모</label>
        <textarea id="ed-body" className="in" value={body} placeholder="내용을 입력하세요" onChange={(e) => setBody(e.target.value)} />
      </div>
      <div className="ft">
        {asking ? (
          <>
            <b>저장하지 않은 내용이 있습니다.</b><span className="sp" />
            <button type="button" className="btn o" onClick={close}>버리고 닫기</button>
            <button type="button" className="btn k" autoFocus onClick={keep}>계속 편집</button>
          </>
        ) : (
          <><button className="btn k">저장</button><button type="button" className="btn" data-close>취소</button></>
        )}
      </div>
    </form>
  );
}

export function Editor() {
  const editing = useApp((s) => s.editing);
  const last = useLast(editing);
  const [asking, ask] = useState(false);
  const dirty = useRef(false);
  useEffect(() => { dirty.current = false; ask(false); }, [editing]);
  const leave = () => (dirty.current ? ask(true) : close());
  return (
    <Modal open={!!editing} label="일정 자세히" className="sheet" onClose={leave}>
      <div style={{ display: 'contents' }} onClick={(e) => (e.target as Element).closest('[data-close]') && leave()}>
        {last && <Form key={last.key} editing={last} asking={asking} keep={() => ask(false)} onDirty={() => (dirty.current = true)} />}
      </div>
    </Modal>
  );
}
