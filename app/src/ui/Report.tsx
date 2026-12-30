import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { call } from '../lib/api';
import { addDays, dayLabel, dayOf, daysFrom, diffDays, isDay, shortRange, wall, weekName, weekStart, type Day } from '../lib/dates';
import { lastDay } from '../lib/layout';
import { entryOf, reportDoc, reportTitle, sorted, type Detail, type Entry, type Group, type Order } from '../lib/report';
import { toMarkdown } from '../lib/rich';
import type { Data } from '../lib/types';
import { categoryOf, change, note, say, useApp } from '../state';
import { DateField, Select } from './fields';
import { Icon, Modal, Seg } from './parts';
import { RichView } from './Rich';
import { drawn } from '../lib/uml';

const close = () => useApp.setState({ reporting: false });
/** A4 세로에서 여백을 뺀 크기(CSS 픽셀) */
const PAGE = { width: 680, height: 1010 };

function Body() {
  const first = useApp((s) => s.settings.first_day), today = useApp((s) => dayOf(s.now)), cur = useApp((s) => s.cur);
  const [range, setRange] = useState(() => { const from = weekStart(cur, first); return { from, to: addDays(from, 6) }; });
  const [weekly, setWeekly] = useState(true);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [order, setOrder] = useState<Order>('asc');
  const [detail, setDetail] = useState<Detail>('gist');
  const [group, setGroup] = useState<Group>('day');
  const { from, to } = range, printing = useApp((s) => s.reporting);
  const valid = isDay(from) && isDay(to) && from <= to && diffDays(from, to) <= 366;
  useEffect(() => {
    if (!valid) return setEntries([]);
    let on = true;
    call<Data>({ cmd: 'load', from, to: addDays(to, 1) }).then((d) => {
      if (!on) return;
      const hidden = new Set(d.categories.filter((c) => !c.visible).map((c) => c.id));
      const tasks = d.tasks.flatMap((t): Entry[] => {
        const day = t.done_at ? dayOf(t.done_at) : t.start ? dayOf(t.start) : t.due;
        if (!day || day < from || day > to || hidden.has(t.category_id)) return [];
        return [{ key: t.id, day, title: `${t.done_at ? '✓' : '□'} ${t.title}`, time: t.done_at ? '끝냄' : t.start ? t.start.slice(11) : '기한', sort: t.done_at ?? t.start ?? wall(day), minutes: 0, place: '', body: t.body, category: categoryOf(d.categories, t.category_id) }];
      });
      setEntries([...tasks, ...d.events.filter((o) => dayOf(o.start) <= to && lastDay(o) >= from && !hidden.has(o.category_id)).map((o) => entryOf(o, categoryOf(d.categories, o.category_id)))]);
    }, (e) => say(String(e)));
    return () => { on = false; };
  }, [from, to]);

  const title = valid ? reportTitle(from, to, weekly) : '일정 요약';
  const list = useMemo(() => sorted(entries, order), [entries, order]);
  const picked = list.filter((e) => !off.has(e.key));
  const doc = useMemo(() => reportDoc(picked, { title, order, detail, group, place: true, total: true }), [entries, off, title, order, detail, group]);
  const body = JSON.stringify(doc);
  const toggle = (keys: string[], on: boolean) => setOff((o) => { const n = new Set(o); for (const k of keys) on ? n.delete(k) : n.add(k); return n; });

  const weeks = daysFrom(weekStart(today, first), 1).flatMap((w) => Array.from({ length: 18 }, (_, i) => addDays(w, (3 - i) * 7)));
  // 주차로 고를 때 `to`는 마지막 주의 끝 날이다
  const last = weekly ? addDays(to, -6) : to;
  const choices = (w: Day) => [...(weeks.includes(w) ? weeks : [...weeks, w].sort().reverse())].map((v) => ({ value: v, name: weekName(v), note: v === weekStart(today, first) ? '이번 주' : shortRange(v, addDays(v, 6)) }));
  const span = (a: Day, b: Day) => setRange({ from: a, to: addDays(b, 6) });
  const turn = (by: number) => span(addDays(from, by), addDays(last, by));
  const byWeek = (on: boolean) => {
    if (on) { const a = isDay(from) ? weekStart(from, first) : weekStart(today, first); span(a, isDay(to) && to >= a ? weekStart(to, first) : a); }
    setWeekly(on);
  };

  const paper = useRef<HTMLDivElement>(null);
  const copy = async () => {
    const md = toMarkdown(doc), html = paper.current!.querySelector('.rt')!.cloneNode(true) as HTMLElement;
    // 이미지는 이 앱 안에서만 열리는 주소라서 붙여넣은 곳에서 깨진다
    html.querySelectorAll('.uml').forEach((u) => u.replaceWith('(다이어그램)'));
    html.querySelectorAll('img').forEach((i) => i.replaceWith('(이미지)'));
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html.innerHTML], { type: 'text/html' }), 'text/plain': new Blob([md], { type: 'text/plain' }) })]);
      say('서식까지 복사했습니다');
    } catch {
      say('복사하지 못했습니다');
    }
  };
  const copyMarkdown = () => navigator.clipboard.writeText(toMarkdown(doc)).then(() => say('마크다운으로 복사했습니다'), () => say('복사하지 못했습니다'));
  // 인쇄할 때는 화면을 모두 감추고 이 한 장만 보인다. 한 장을 넘으면 글자를 줄여 맞춘다
  const [sheet, setSheet] = useState<Element | null>(null);
  const [zoom, setZoom] = useState(1);
  useEffect(() => {
    const el = document.createElement('div');
    el.id = 'print';
    document.body.append(el);
    setSheet(el);
    return () => el.remove();
  }, []);
  useEffect(() => {
    if (!sheet) return;
    // 글자를 줄이면 줄바꿈도 달라지므로 실제로 들어갈 때까지 줄여 본다
    const fit = () => {
      const inner = sheet.firstElementChild as HTMLElement | null;
      if (!inner) return; // 그림을 기다리는 사이 창을 닫았다
      let z = 1;
      for (; z > 0.55; z -= 0.05) {
        inner.style.width = `${PAGE.width / z}px`;
        if (inner.offsetHeight * z <= PAGE.height) break;
      }
      setZoom(z);
    };
    const t = setTimeout(() => { fit(); void drawn().then(() => setTimeout(fit, 60)); }, 60);
    return () => clearTimeout(t);
  }, [sheet, body]);
  const print = async () => {
    // 다이어그램이 다 그려지고 한 장에 맞춘 뒤에 인쇄한다
    await drawn();
    await new Promise((r) => setTimeout(r, 120));
    window.print();
  };
  const keep = async () => {
    const day = to < today ? to : today;
    const input = { category_id: categoryOf(useApp.getState().categories, 'due').id, title, location: '', body, all_day: true, start: wall(day), end: wall(addDays(day, 1)), rrule: null, repeat_until: null, remind: -1,
      // 여러 일정의 내용이 섞여 있으므로 카테고리를 공유해도 보내지 않는다
      private: true };
    const id = await change<string>({ cmd: 'create_event', event: input }, '요약을 일정으로 저장했습니다');
    if (!id) return;
    close();
    note({ ...input, id, date: day });
  };

  const days = [...new Set(list.map((e) => e.day))];
  return (
    <>
      <div className="dh2"><h2>일정요약</h2><button className="ib" aria-label="닫기" onClick={close}><Icon name="x" /></button></div>
      <div className="rp">
        <div className="pickr">
          <div className="wkp">
            <Seg label="기간을 고르는 방법" value={weekly} options={[[true, '주차'], [false, '날짜']]} onPick={byWeek} />
            {weekly && <><span className="sp" />
              <button className="ib" aria-label="이전 주" onClick={() => turn(-7)}><Icon name="left" size={18} /></button>
              <button className="ib" aria-label="다음 주" onClick={() => turn(7)}><Icon name="right" size={18} /></button></>}
          </div>
          {/* 한 주만 고른 상태에서 시작을 바꾸면 끝도 함께 옮긴다 */}
          {weekly ? <div className="wkp wksel">
            <Select label="시작 주차" value={from} options={choices(from)} onPick={(w) => span(w, from === last || w > last ? w : last)} />~
            <Select label="마지막 주차" value={last} options={choices(last)} onPick={(w) => span(w < from ? w : from, w)} />
          </div> : <div className="wkp">
            <DateField label="시작 날짜" value={from} onChange={(d) => setRange((r) => ({ from: d, to: isDay(d) && r.to < d ? d : r.to }))} />~
            <DateField label="종료 날짜" value={to} onChange={(d) => setRange((r) => ({ ...r, to: d }))} />
          </div>}
          {!valid && <p className="err" role="alert">{isDay(from) && isDay(to) && from <= to ? '1년까지 고를 수 있습니다' : '종료 날짜는 시작 날짜보다 빠를 수 없습니다'}</p>}
          <div className="cnt">
            <label className="chk"><input type="checkbox" className="ck" checked={list.length > 0 && picked.length === list.length} onChange={(e) => toggle(list.map((x) => x.key), e.target.checked)} />
              <span>{list.length}개 중 <b>{picked.length}개</b> 선택</span></label>
            <button className="btn" onClick={() => setOrder(order === 'asc' ? 'desc' : 'asc')} aria-label={`시간 순서: ${order === 'asc' ? '오래된 순' : '최신순'}`}><Icon name={order === 'asc' ? 'down' : 'up'} size={16} />{order === 'asc' ? '오래된 순' : '최신순'}</button>
          </div>
          <div className="itm">
            {days.map((d) => {
              const of = list.filter((e) => e.day === d), all = of.every((e) => !off.has(e.key));
              return (
                <section key={d}>
                  <button className="dy" aria-label={`${dayLabel(d)} 모두 ${all ? '빼기' : '넣기'}`} onClick={() => toggle(of.map((e) => e.key), !all)}>{dayLabel(d)}</button>
                  {of.map((e) => (
                    <label key={e.key} className="it">
                      <input type="checkbox" className="ck" style={{ '--c': e.category.color, '--on': '#fff' } as React.CSSProperties} checked={!off.has(e.key)} onChange={(x) => toggle([e.key], x.target.checked)} />
                      <span><b className={e.body ? 'nt' : undefined}>{e.title}</b><small>{e.time}</small></span>
                    </label>
                  ))}
                </section>
              );
            })}
            {!list.length && <p className="sm" style={{ padding: '24px 8px' }}>일정이 없습니다</p>}
          </div>
        </div>
        <div className="prv">
          <div className="opt">
            <Seg label="본문" value={detail} options={[['title', '제목만'], ['gist', '요점'], ['full', '기록 전체']]} onPick={setDetail} />
            <Seg label="묶기" value={group} options={[['day', '날짜별'], ['category', '카테고리별']]} onPick={setGroup} />
          </div>
          <div className="pap" ref={paper} tabIndex={0} role="region" aria-label="요약 미리보기">
            {picked.length ? <RichView body={body} /> : <p className="sm">넣을 일정을 고르세요</p>}
          </div>
          <div className="ft">
            <button className="btn k" disabled={!picked.length} onClick={copy}>복사</button>
            <button className="btn" disabled={!picked.length} onClick={copyMarkdown}>마크다운 복사</button>
            <button className="btn" disabled={!picked.length} onClick={() => void print()}><Icon name="print" size={18} />인쇄, PDF</button>
            <span className="sp" />
            <button className="btn" disabled={!picked.length} onClick={() => void keep()}>일정으로 저장</button>
          </div>
        </div>
      </div>
      {sheet && printing && createPortal(<div className="pg" style={{ zoom, width: PAGE.width / zoom }}><RichView body={body} /></div>, sheet)}
    </>
  );
}

export function Report() {
  const open = useApp((s) => s.reporting);
  // 다시 열 때마다 새 일정으로 만든다. 닫히는 동안에는 내용을 남긴다
  const [key, setKey] = useState(0);
  useEffect(() => { if (open) setKey((k) => k + 1); }, [open]);
  return <Modal open={open} label="일정요약" className="wide report" onClose={close}>{key > 0 && <Body key={key} />}</Modal>;
}
