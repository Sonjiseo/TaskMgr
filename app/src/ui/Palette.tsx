import { useEffect, useMemo, useRef, useState } from 'react';
import { call, share } from '../lib/api';
import { clock, dayOf, dayText, diffDays, wall } from '../lib/dates';
import { placed } from '../lib/layout';
import { parseQuick, quickEvent, type Quick } from '../lib/quick';
import { repeatName } from '../lib/repeat';
import type { Results } from '../lib/types';
import { addTask, blank, categoryOf, change, compose, jump, reveal, say, slot, taskEvent, useApp } from '../state';
import { Icon, Modal } from './parts';
import { whenText } from './Popover';

const close = () => useApp.setState({ finding: false });
const EXAMPLES = ['내일 오후 3시 팀 회의 #회의', '매주 월요일 10시 주간회의', '금요일까지 보고서 제출', '1/14~1/15 출장'];

/** 잘못 읽었는지 바로 알 수 있게 날짜를 모두 적는다 */
const near = (d: string, today: string) => { const n = ['오늘', '내일', '모레'][diffDays(today, d)]; return `${n ? `${n}, ` : ''}${dayText(d, today)}`; };
const describe = (q: Quick, today: string) => [
  q.timed && (q.last > q.day ? `${dayText(q.day, today)}~${dayText(q.last, today)}` : near(q.day, today)) + (q.start === null ? (q.due ? '까지' : ' 종일') : ` ${clock(q.start)}~${clock(q.end % 1440)}`),
  q.rrule && (q.rrule.includes('BYDAY') && !q.rrule.includes('MO,TU,WE,TH,FR') ? '매주 여러 요일' : repeatName(q.rrule)), q.location,
].filter(Boolean).join(', ');

/** 한 칸에서 찾기와 만들기를 함께 한다. 날짜나 시각을 적으면 만들기가, 아니면 찾은 것이 먼저 나온다. */
function Body() {
  const categories = useApp((s) => s.categories), now = useApp((s) => s.now);
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ q: string; r: Results } | null>(null);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => {
    const q = text.trim();
    if (!q) return setFound(null);
    let on = true;
    const t = setTimeout(() => Promise.all([call<Results>({ cmd: 'search', q }), share<Results['events']>({ cmd: 'search', q }).catch(() => [])]).then(([r, theirs]) => ({ ...r, events: [...r.events, ...theirs] })).then((r) => on && setFound({ q, r }), (e) => say(String(e))), 120);
    return () => { on = false; clearTimeout(t); };
  }, [text]);
  const q = useMemo(() => parseQuick(text, now, categories), [text, now, categories]);
  const today = dayOf(now), cat = (id: string) => categoryOf(categories, id);

  const makeEvent = () => {
    const start = slot(), base = blank(today, start, start + 60);
    const event = quickEvent(q, base);
    close();
    // 시각이 없으면 저장하기 전에 확인할 수 있게 편집 창을 연다
    if (!q.timed) return compose(event);
    void change({ cmd: 'create_event', event }, `${dayText(q.day, today)}에 만들었습니다`).then(() => jump(q.day));
  };
  const makeTask = () => {
    close();
    void addTask({ title: q.title, ...(q.category_id && { category_id: q.category_id }), ...(q.timed && (q.start !== null && !q.due ? { start: wall(q.day, q.start), minutes: Math.min(1440, q.end - q.start) } : { due: q.day })) });
    useApp.setState({ side: true });
  };
  interface Item { key: string; icon: 'plus' | 'tick' | null; color?: string; name: string; note: string; more?: string; run: () => void; done?: boolean }
  const make: Item[] = q.title ? [
    { key: 'event', icon: 'plus', name: `일정 만들기: ${q.title}`, note: describe(q, today) || '날짜와 시간 고르기', color: q.category_id ? cat(q.category_id).color : undefined, run: makeEvent },
    { key: 'task', icon: 'tick', name: `할 일 추가: ${q.title}`, note: q.timed ? (q.start !== null && !q.due ? describe(q, today) : `${near(q.day, today)}까지`) : '날짜 없음', run: makeTask },
  ] : [];
  if (q.due) make.reverse();
  const hits: Item[] = found && text.trim() ? [
    ...found.r.events.map((e): Item => ({ key: `${e.id}|${e.date}`, icon: null, color: cat(e.category_id).color, name: e.title, note: `${e.owner_name ? `${e.owner_name}, ` : ''}${e.date.slice(0, 4) === today.slice(0, 4) ? '' : `${e.date.slice(0, 4)}년 `}${whenText(e)}`, more: e.snippet, run: () => { close(); reveal(e); } })),
    ...found.r.tasks.map((t): Item => ({ key: t.id, icon: 'tick', color: cat(t.category_id).color, name: t.title, done: !!t.done_at, note: t.done_at ? '끝낸 일' : placed(t) ? whenText(taskEvent(t)) : '날짜 없는 할 일', more: t.snippet, run: () => { close(); reveal(taskEvent(t)); } })),
  ] : [];
  const items = q.timed || !hits.length ? [...make, ...hits] : [...hits, ...make];
  useEffect(() => setAt(0), [text]);
  useEffect(() => list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }), [at]);
  const key = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (by && items.length) { e.preventDefault(); setAt((at + by + items.length) % items.length); }
    if (e.key === 'Enter') { e.preventDefault(); items[Math.min(at, items.length - 1)]?.run(); }
  };
  return (
    <>
      <div className="fi"><Icon name="find" /><input ref={input} role="combobox" aria-expanded={items.length > 0} aria-controls="found" aria-label="검색 또는 빠른 입력" placeholder="찾거나, 한 줄로 일정 만들기" value={text} autoComplete="off" onChange={(e) => setText(e.target.value)} onKeyDown={key} /></div>
      <div className="fo" id="found" role="listbox" aria-label="결과" ref={list}>
        {items.map((i, n) => (
          <button key={i.key} role="option" tabIndex={-1} aria-selected={n === Math.min(at, items.length - 1)} onPointerMove={() => n !== at && setAt(n)} onClick={i.run}>
            {i.icon ? <Icon name={i.icon} size={18} /> : <i className="dot" style={{ '--ec': i.color } as React.CSSProperties} />}
            <span><b className={i.done ? 'dn' : undefined}>{i.name}</b><small>{i.note}</small>{i.more && <small className="sn">{i.more}</small>}</span>
          </button>
        ))}
        {!text.trim() && <div className="ex"><p className="sm">이렇게 적어 보세요</p>{EXAMPLES.map((x) => <button key={x} onClick={() => { setText(x); input.current?.focus(); }}>{x}</button>)}</div>}
      </div>
    </>
  );
}

export function Palette() {
  const open = useApp((s) => s.finding);
  const [key, setKey] = useState(0);
  useEffect(() => { if (open) setKey((k) => k + 1); }, [open]);
  return <Modal open={open} label="검색과 빠른 입력" className="find" onClose={close}>{key > 0 && <Body key={key} />}</Modal>;
}
