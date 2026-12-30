import { type ReactNode, useEffect, useRef, useState } from 'react';
import { addDays, dayLabel, dayOf, diffDays, isDay, minutesBetween, minutesOf, parts, wall, WEEKDAYS, weekday, type Day } from '../lib/dates';
import { firstOn, FREQS, NTH, readRule, repeatName, REPEATS, writeRule, type Rule } from '../lib/repeat';
import type { EventInput } from '../lib/types';
import { fillTitle, parseBody, toMarkdown } from '../lib/rich';
import { animate } from '../motion';
import { catChoices, change, createEvent, say, updateEvent, useApp, type Editing } from '../state';
import { Icon, Modal, useLast } from './parts';
import { DateField, Select, TimeField } from './fields';
import { RemindSelect } from './Remind';
import { RichEditor, useRich } from './Rich';

/** 간격과 요일을 직접 정하는 줄 */
function RepeatRow({ rule, day, onPick, children }: { rule: string; day: Day; onPick: (r: string) => void; children: ReactNode }) {
  const r = readRule(rule)!, w = weekday(day);
  // 요일을 적지 않은 매주 반복은 시작일의 요일이다. 하나뿐이면 적지 않아야 날짜를 옮길 때 따라간다
  const days = r.days.length ? r.days : [w];
  const [text, setText] = useState(String(r.every));
  const set = (v: Partial<Rule>) => onPick(writeRule({ ...r, ...v }));
  const n = Math.ceil(parts(day).d / 7), last = parts(addDays(day, 7)).m !== parts(day).m;
  const monthly = r.nth ? (r.nth.n < 0 ? 'last' : 'nth') : r.end ? 'end' : 'date';
  const first = firstOn(rule, day);
  return (
    <div className="rpt">
      <div className="w">
        <input className="in" aria-label="반복 간격" inputMode="numeric" value={text} onChange={(e) => { const v = e.target.value.replace(/\D/g, '').slice(0, 2); setText(v); if (+v) set({ every: +v }); }} onBlur={() => setText(String(r.every))} />
        <Select label="반복 단위" value={r.freq} options={FREQS.map(([value, name]) => ({ value, name }))} onPick={(freq) => set({ freq, days: [], nth: null, end: false })} />마다
      </div>
      {r.freq === 'WEEKLY' && (
        <div className="chips" role="group" aria-label="반복 요일">
          {[1, 2, 3, 4, 5, 6, 0].map((d) => {
            const on = days.includes(d), next = on ? days.filter((x) => x !== d) : [...days, d];
            return <button key={d} type="button" aria-label={`${WEEKDAYS[d]}요일`} aria-pressed={on} onClick={() => next.length && set({ days: next.length === 1 && next[0] === w ? [] : next })}>{WEEKDAYS[d]}</button>;
          })}
        </div>
      )}
      {r.freq === 'MONTHLY' && (
        <Select label="반복할 날" value={monthly} onPick={(v) => set({ nth: v === 'nth' ? { n: r.nth && r.nth.n > 0 ? r.nth.n : n, day: r.nth?.day ?? w } : v === 'last' ? { n: -1, day: r.nth?.day ?? w } : null, end: v === 'end' })}
          options={[
            { value: 'date', name: `${parts(day).d}일` },
            { value: 'nth', name: `${NTH[r.nth && r.nth.n > 0 ? r.nth.n : n]} ${WEEKDAYS[r.nth?.day ?? w]}요일` },
            ...(last || monthly === 'last' ? [{ value: 'last', name: `마지막 ${WEEKDAYS[r.nth?.day ?? w]}요일` }] : []),
            { value: 'end', name: '말일' },
          ]} />
      )}
      {children}
      {first !== day && <p className="sm">첫 일정은 {dayLabel(first)}입니다</p>}
    </div>
  );
}

const close = () => useApp.setState({ editing: null });

function Form({ editing, onDirty, asking, keep }: { editing: Editing; onDirty: () => void; asking: boolean; keep: () => void }) {
  const categories = useApp((s) => s.categories), templates = useApp((s) => s.templates);
  const { input: from } = editing;
  const [title, setTitle] = useState(from.title);
  const [allDay, setAllDay] = useState(from.all_day);
  const [startDay, setStartDay] = useState(dayOf(from.start));
  const [endDay, setEndDay] = useState(from.all_day ? addDays(dayOf(from.end), -1) : dayOf(from.end));
  const [startTime, setStartTime] = useState(from.all_day ? '09:00' : from.start.slice(11));
  const [endTime, setEndTime] = useState(from.all_day ? '10:00' : from.end.slice(11));
  // 끝나는 날짜는 필요할 때만 보인다
  const [long, setLong] = useState(startDay !== endDay);
  const days = long || endDay !== startDay;
  const [rule, setRule] = useState(from.rrule ?? '');
  const [until, setUntil] = useState(from.repeat_until ?? '');
  const [cat, setCat] = useState(from.category_id);
  const [place, setPlace] = useState(from.location);
  const [remind, setRemind] = useState(from.remind);
  const [hidden, setHidden] = useState(from.private);
  // 고치지 않은 본문은 예전 메모 그대로 둔다
  const body = useRef(from.body);
  const rich = useRich(from.body, (b) => { body.current = b; onDirty(); });
  const [error, setError] = useState('');
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), [editing]);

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
  const apply = (id: string) => {
    const t = templates.find((x) => x.id === id), { editor } = rich;
    if (!t) return;
    if (!title.trim() && isDay(startDay)) setTitle(fillTitle(t.title, startDay));
    if (!editing.id) {
      setCat(t.category_id);
      if (!allDay && isDay(startDay) && startTime) {
        const end = wall(startDay, minutesOf(`${startDay}T${startTime}`) + t.minutes);
        setEndDay(dayOf(end));
        setEndTime(end.slice(11));
      }
    }
    const { content } = parseBody(t.body);
    if (t.body && editor.isEmpty) editor.commands.setContent({ type: 'doc', content }, { emitUpdate: true });
    else if (t.body) editor.commands.insertContentAt(editor.state.doc.content.size, content!);
    animate(editor.view.dom, [{ opacity: 0.2, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320 });
  };
  const keepAsTemplate = async () => {
    await rich.settled();
    const length = allDay ? 60 : minutesBetween(`${startDay}T${startTime}`, `${endDay}T${endTime}`);
    const name = title.trim().slice(0, 30) || '새 템플릿';
    const template = { id: '', name, title: title.trim(), category_id: cat, minutes: Math.max(5, Math.min(1440, length || 60)), body: body.current };
    if (await change<string>({ cmd: 'add_template', template })) say(`‘${name}’ 템플릿을 저장했습니다`);
  };
  const copyMarkdown = () => navigator.clipboard.writeText(toMarkdown(rich.editor.getJSON())).then(() => say('마크다운으로 복사했습니다'), () => say('복사하지 못했습니다'));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isDay(startDay) || !isDay(endDay) || (!allDay && (!startTime || !endTime))) return setError('날짜와 시간을 모두 입력하세요');
    const start = allDay ? wall(startDay) : `${startDay}T${startTime}`;
    // 같은 날 0시에 끝난다고 고르면 그날의 끝을 뜻한다
    const end = allDay ? wall(addDays(endDay, 1)) : endTime === '00:00' && endDay === startDay ? wall(addDays(endDay, 1)) : `${endDay}T${endTime}`;
    if (end <= start) return setError('종료는 시작보다 늦어야 합니다');
    if (rule && until && (!isDay(until) || until < startDay)) return setError('반복 종료일은 시작일보다 빠를 수 없습니다');
    await rich.settled();
    // 기다리는 사이에 닫았거나 이미 저장했으면 그만둔다
    if (useApp.getState().editing !== editing) return;
    const input: EventInput = { category_id: cat, title, location: place, body: body.current, all_day: allDay, start, end, rrule: rule || null, repeat_until: (rule && until) || null, remind, private: hidden };
    close();
    if (!editing.id) return void createEvent(input);
    updateEvent({ ...from, id: editing.id, date: editing.date }, input, '일정을 저장했습니다');
  };
  /** 직접 만든 입력칸은 form의 change 이벤트가 나지 않으므로 고쳤다고 따로 알린다. */
  const touch = <T,>(f: (v: T) => void) => (v: T) => { onDirty(); setError(''); f(v); };
  const end = rule && <span className="w"><DateField label="반복 종료일 (비우면 계속)" empty="종료일 없음" value={until} onChange={touch(setUntil)} />{until && '까지'}</span>;
  const known = REPEATS.some(([r]) => r === rule), editable = !!rule && !!readRule(rule);
  const [own, setOwn] = useState(editable && !known);
  const pickRule = (v: string) => {
    if (v !== 'own') { setOwn(false); return setRule(v); }
    if (!editable) setRule('FREQ=WEEKLY');
    setOwn(true);
  };
  return (
    <form onSubmit={submit} onChange={() => { onDirty(); setError(''); }}>
      <div className="dh2">
        <h2 style={{ fontSize: 17 }}>{editing.id ? '일정 편집' : '새 일정'}</h2>
        <span className="sp" />
        <Select label="템플릿 불러오기" holder="템플릿" value={null} options={templates.map((t) => ({ value: t.id, name: t.name }))} onPick={apply} />
        <button type="button" className="ib" aria-label="닫기" data-close><Icon name="x" /></button>
      </div>
      <div className="scr">
        <input ref={first} className="big" value={title} placeholder="일정 제목" aria-label="일정 제목" autoComplete="off" onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && e.nativeEvent.isComposing && e.preventDefault()} />
        <div className="f">
          <div className="w">
            <DateField id="ed-start" label="시작 날짜" value={startDay} onChange={touch((d) => moveStart(d, startTime))} />
            {!allDay && <TimeField label="시작 시각" value={startTime} onChange={touch((v) => moveStart(startDay, v))} />}
            {(days || !allDay) && '~'}
            {days && <DateField id="ed-end" label="종료 날짜" value={endDay} onChange={touch((d) => { setLong(true); setEndDay(d); })} />}
            {!allDay && <TimeField label="종료 시각" value={endTime} from={days ? undefined : startTime} onChange={touch(setEndTime)} />}
            <label className="chk"><input type="checkbox" className="ck" checked={allDay} onChange={(e) => { setRemind(null); setAllDay(e.target.checked); if (e.target.checked && endDay < startDay) setEndDay(startDay); }} />종일</label>
            <label className="chk"><input type="checkbox" className="ck" checked={days} onChange={(e) => { setLong(e.target.checked); if (!e.target.checked) setEndDay(startDay); }} />여러 날</label>
            <Select id="ed-rule" icon="repeat" label="반복" value={own ? 'own' : rule} onPick={touch(pickRule)}
              options={[...REPEATS.map(([value, name]) => ({ value, name })), ...(known || own ? [] : [{ value: rule, name: repeatName(rule) }]), { value: 'own', name: '직접 정하기' }]} />
            {own && isDay(startDay) ? <RepeatRow rule={rule} day={startDay} onPick={touch(setRule)}>{end}</RepeatRow> : end}
          </div>
          {error && <span className="err" role="alert">{error}</span>}
          <div className="w">
            <Select id="ed-cat" label="카테고리" value={cat} options={catChoices(categories)} onPick={touch(setCat)} />
            <RemindSelect icon="bell" value={remind} allDay={allDay} onPick={touch(setRemind)} />
            <span className="pl"><Icon name="pin" size={17} /><input id="ed-place" className="in" aria-label="장소" value={place} placeholder="장소 또는 링크" autoComplete="off" onChange={(e) => setPlace(e.target.value)} /></span>
            <label className="chk"><input type="checkbox" className="ck" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />공유하지 않음</label>
          </div>
        </div>
        <RichEditor rich={rich} />
      </div>
      <div className="ft">
        {asking ? (
          <>
            <b>저장하지 않았습니다</b><span className="sp" />
            <button type="button" className="btn o" onClick={close}>버리고 닫기</button>
            <button type="button" className="btn k" autoFocus onClick={keep}>계속 편집</button>
          </>
        ) : (
          <><button className="btn k">저장</button><button type="button" className="btn" data-close>취소</button><span className="sp" /><button type="button" className="btn" onClick={keepAsTemplate}>템플릿으로 저장</button><button type="button" className="btn" onClick={copyMarkdown}>마크다운 복사</button></>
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
  useEffect(() => { dirty.current = !!editing && !editing.id && !!editing.input.title.trim(); ask(false); }, [editing]);
  const leave = () => (dirty.current ? ask(true) : close());
  return (
    <Modal open={!!editing} label="일정 자세히" className="sheet" onClose={leave}>
      <div style={{ display: 'contents' }} onClick={(e) => (e.target as Element).closest('[data-close]') && leave()}>
        {last && <Form key={last.key} editing={last} asking={asking} keep={() => ask(false)} onDirty={() => (dirty.current = true)} />}
      </div>
    </Modal>
  );
}
