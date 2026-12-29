import { useEffect, useRef, useState } from 'react';
import { today } from '../lib/dates';
import { fillTitle } from '../lib/rich';
import type { Template } from '../lib/types';
import { blank, categoryOf, change, compose, setTemplate, slot, useApp } from '../state';
import { Icon } from './parts';
import { RichEditor, useRich } from './Rich';

export const DURATIONS: [number, string][] = [[15, '15분'], [30, '30분'], [45, '45분'], [60, '1시간'], [90, '1시간 30분'], [120, '2시간'], [180, '3시간'], [240, '4시간'], [480, '8시간']];

const pick = (id: string) => useApp.setState({ pickedTemplate: id });
async function add(template: Template) {
  const id = await change<string>({ cmd: 'add_template', template });
  if (!id) return;
  pick(id);
  requestAnimationFrame(() => document.querySelector<HTMLInputElement>('#tpl-name')?.select());
}

function Form({ t }: { t: Template }) {
  const cats = useApp((s) => s.categories);
  const [v, setV] = useState(t);
  const wait = useRef(0);
  const pending = useRef<Template | null>(null);
  const flush = () => {
    clearTimeout(wait.current);
    // 이름을 지운 채로는 저장하지 않고 이전 이름을 지킨다
    if (pending.current) setTemplate({ ...pending.current, name: pending.current.name.trim() || t.name });
    pending.current = null;
  };
  const now = useRef(v);
  const set = (patch: Partial<Template>) => {
    now.current = { ...now.current, ...patch };
    setV(now.current);
    pending.current = now.current;
    clearTimeout(wait.current);
    wait.current = window.setTimeout(flush, 400);
  };
  const rich = useRich(t.body, (body) => set({ body }));
  const leave = useRef(flush);
  leave.current = flush;
  useEffect(() => () => leave.current(), []);
  const use = async () => {
    await rich.settled();
    flush();
    const day = today(), start = slot(), c = now.current;
    useApp.setState({ tab: null });
    compose({ ...blank(day, start, start + c.minutes), title: fillTitle(c.title, day), category_id: c.category_id, body: c.body });
  };
  return (
    <div className="dt">
      <div className="g2">
        <div><label className="lab" htmlFor="tpl-name">템플릿 이름</label>
          <input id="tpl-name" className="in" value={v.name} maxLength={30} autoComplete="off" onChange={(e) => set({ name: e.target.value })} onBlur={() => { flush(); if (!v.name.trim()) set({ name: t.name }); }} /></div>
        <div><label className="lab" htmlFor="tpl-title">일정 제목</label>
          <input id="tpl-title" className="in" value={v.title} placeholder="비워 두면 직접 입력" autoComplete="off" onChange={(e) => set({ title: e.target.value })} /></div>
      </div>
      <div className="g2">
        <div><label className="lab" htmlFor="tpl-cat">카테고리</label>
          <select id="tpl-cat" className="in" value={categoryOf(cats, v.category_id).id} onChange={(e) => set({ category_id: e.target.value })}>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div><label className="lab" htmlFor="tpl-min">길이</label>
          <select id="tpl-min" className="in" value={v.minutes} onChange={(e) => set({ minutes: +e.target.value })}>
            {DURATIONS.map(([m, name]) => <option key={m} value={m}>{name}</option>)}
            {!DURATIONS.some(([m]) => m === v.minutes) && <option value={v.minutes}>{v.minutes}분</option>}
          </select></div>
      </div>
      <div><span className="lab">본문</span><RichEditor rich={rich} /></div>
      <p className="sm">제목에 {'{날짜}'}를 넣으면 일정 날짜로 바뀝니다. 고친 내용은 바로 저장되고, 이미 만든 일정은 바뀌지 않습니다.</p>
      <div className="en act">
        <button className="btn k" onClick={use}>이 템플릿으로 일정 만들기</button>
        <button className="btn o" onClick={async () => { await rich.settled(); flush(); void add({ ...now.current, name: `${now.current.name} 사본`.slice(0, 30) }); }}>복제</button>
        <button className="btn" onClick={() => { flush(); void change({ cmd: 'delete_template', id: t.id }, `‘${t.name}’ 템플릿을 지웠습니다`); }}>삭제</button>
      </div>
    </div>
  );
}

export function Templates() {
  const list = useApp((s) => s.templates), cats = useApp((s) => s.categories), picked = useApp((s) => s.pickedTemplate);
  const t = list.find((x) => x.id === picked) ?? list[0];
  return (
    <div className="md">
      <div className="ls">
        {list.map((k) => (
          <button key={k.id} aria-current={k === t || undefined} onClick={() => pick(k.id)}>
            <i className="dot" style={{ '--ec': categoryOf(cats, k.category_id).color } as React.CSSProperties} /><b>{k.name}</b>
          </button>
        ))}
        <button className="ad1" onClick={() => add({ id: '', name: '새 템플릿', title: '', category_id: cats[0].id, minutes: 60, body: '' })}><Icon name="plus" size={18} />템플릿 추가</button>
      </div>
      {t ? <Form key={t.id} t={t} /> : <div className="none"><p>템플릿이 없습니다.<br />회의록처럼 자주 쓰는 형식을 만들어 두면 일정을 만들 때 불러올 수 있습니다.</p></div>}
    </div>
  );
}
