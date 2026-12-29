import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { legible, on, toneVars } from '../lib/color';
import { addMonths, dayLabel, dayOf, daysFrom, monthStart, parts, WEEKDAYS, weekday, weekStart } from '../lib/dates';
import { keyOf } from '../lib/layout';
import { repeatName } from '../lib/repeat';
import { accentOf, paletteOf, themeOf } from '../lib/themes';
import type { Scope } from '../lib/types';
import { animate, moving } from '../motion';
import { closePop, go, HOUR, hush, jump, newEvent, setCategory, setView, start, undo, useApp, visibleDays, type View, usePalette } from '../state';
import { Calendar } from './Calendar';
import { cancelDrag, listen } from './drag';
import { Editor } from './Editor';
import { Icon, Modal, Seg, useLast } from './parts';
import { Popover } from './Popover';
import { addCategory, Settings } from './Settings';

const VIEWS: [View, string][] = [['month', '월'], ['week', '주'], ['day', '일'], ['list', '목록']];

function Title() {
  const view = useApp((s) => s.view), cur = useApp((s) => s.cur), settings = useApp((s) => s.settings);
  const c = parts(cur), a = parts(visibleDays(view, cur, settings)[0]);
  return <h1 id="title">{view === 'day' ? `${c.m}월 ${c.d}일 ${WEEKDAYS[weekday(cur)]}요일` : view === 'month' ? `${c.y}년 ${c.m}월` : `${a.y}년 ${a.m}월`}</h1>;
}

function toToday() {
  const { now, cur } = useApp.getState();
  const same = cur === dayOf(now);
  jump(dayOf(now));
  const line = document.querySelector<HTMLElement>('.now'), cal = document.querySelector('#cal')!;
  if (same || line) line && cal.scrollTo({ top: line.offsetTop - cal.clientHeight / 3, behavior: moving() ? 'smooth' : 'auto' });
}

function Mini() {
  const { cur, view, settings, now } = useApp();
  const [month, setMonth] = useState(monthStart(cur));
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => setMonth(monthStart(cur)), [cur]);
  const p = parts(month), from = weekStart(month, settings.first_day);
  const shown = new Set(view === 'month' ? [] : visibleDays(view, cur, settings));
  const turn = (n: number) => {
    setMonth(addMonths(month, n));
    animate(grid.current, [{ opacity: 0, transform: `translateX(${n * 18}px)` }, { opacity: 1, transform: 'none' }]);
  };
  return (
    <>
      <div className="mh">
        <span>{p.y}년 {p.m}월</span>
        <span style={{ display: 'flex' }}>
          <button className="ib" aria-label="이전 달" onClick={() => turn(-1)}><Icon name="left" size={17} /></button>
          <button className="ib" aria-label="다음 달" onClick={() => turn(1)}><Icon name="right" size={17} /></button>
        </span>
      </div>
      <div className="mini" ref={grid}>
        {Array.from({ length: 7 }, (_, i) => <i key={i}>{WEEKDAYS[(settings.first_day + i) % 7]}</i>)}
        {daysFrom(from, 42).map((d) => (
          <button key={d} aria-label={dayLabel(d)} onClick={() => jump(d)}
            className={`${d.slice(0, 7) !== month.slice(0, 7) ? 'out ' : ''}${shown.has(d) ? 'in-range ' : ''}${d === dayOf(now) ? 'today' : ''}`}>{parts(d).d}</button>
        ))}
      </div>
    </>
  );
}

function Side() {
  const cats = useApp((s) => s.categories), trash = useApp((s) => s.trash.length);
  return (
    <aside id="side" aria-label="캘린더 목록">
      <button className="btn k" onClick={newEvent}><Icon name="plus" />새 일정</button>
      <Mini />
      <div className="sec"><h2>내 캘린더</h2><button className="ib" aria-label="카테고리 추가" onClick={addCategory}><Icon name="plus" size={18} /></button></div>
      {cats.map((c) => (
        <div className="row" key={c.id}>
          <label><input type="checkbox" className="ck" checked={c.visible} style={{ '--c': c.color, '--on': on(c.color) } as React.CSSProperties} onChange={(e) => setCategory({ ...c, visible: e.target.checked })} />{c.name}</label>
          <button className="ib" aria-label={`${c.name} 이름과 색 바꾸기`} onClick={() => useApp.setState({ tab: 'cat', picked: c.id })}><Icon name="dots" size={18} /></button>
        </div>
      ))}
      <button className="row" style={{ width: '100%', minHeight: 40, marginTop: 18, gap: 10, fontWeight: 600, color: 'var(--mute)' }} onClick={() => useApp.setState({ tab: 'bin' })}>
        <Icon name="bin" size={18} />삭제된 일정{trash > 0 && ` ${trash}개`}
      </button>
    </aside>
  );
}

const SCOPES: Record<Scope, string> = { one: '이 일정만', next: '이 일정과 이후 모두', all: '전체 반복 일정' };
function AskScope() {
  const asking = useApp((s) => s.asking);
  const a = useLast(asking);
  const close = () => useApp.setState({ asking: null });
  return (
    <Modal open={!!asking} label="반복 일정" onClose={close}>
      {a && (
        <>
          <div className="dh2"><h2>반복 일정 {a.verb}</h2><button className="ib" aria-label="닫기" onClick={close}><Icon name="x" /></button></div>
          <div className="db">
            <p>‘{a.event.title}’ 일정은 {repeatName(a.event.rrule)} 반복됩니다. 어디까지 {a.verb}할까요?</p>
            <div style={{ display: 'grid', gap: 8, marginTop: 16 }}>
              {a.scopes.map((s) => (
                <button key={s} className="btn o" style={{ justifyContent: 'flex-start', height: 46 }} onClick={() => { close(); a.done(s); }}>{SCOPES[s]}</button>
              ))}
            </div>
          </div>
        </>
      )}
    </Modal>
  );
}

/** 대화상자가 열려 있으면 바깥은 누를 수 없으므로 그 안에 그린다. */
function SnackBar() {
  const snack = useApp((s) => s.snack);
  const last = useLast(snack);
  useApp((s) => [s.tab, s.editing, s.asking].map(Boolean).join());
  const [host, setHost] = useState<Element>(document.body);
  useLayoutEffect(() => {
    const top = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
    if (top !== host) setHost(top);
  });
  return createPortal(
    <div id="snack" role="status" hidden={!snack}>
      {last && (
        <>
          <span>{last.text}</span>
          <span style={{ display: 'flex' }}>
            {last.undo && <button onClick={undo}>되돌리기</button>}
            {last.action && <button onClick={() => { hush(); last.action!.run(); }}>{last.action.name}</button>}
          </span>
        </>
      )}
    </div>, host);
}

function Fly() {
  const fly = useApp((s) => s.fly), settings = useApp((s) => s.settings), palette = usePalette();
  if (!fly) return null;
  return <div className="fly" style={{ ...toneVars(fly.color, settings.shape, palette), transform: `translate(${fly.x + 10}px,${fly.y + 8}px)` }}>{fly.title}</div>;
}

function keys(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    const { pop } = useApp.getState();
    if (!cancelDrag()) closePop();
    if (pop?.kind === 'show') document.querySelector<HTMLElement>(`[data-k="${CSS.escape(keyOf(pop.event))}"]`)?.focus({ preventScroll: true });
    document.querySelector('#app')?.classList.remove('os');
    return;
  }
  if (document.querySelector('dialog[open]') || (e.target as Element).closest('input,textarea,select')) return;
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.shiftKey) {
    e.preventDefault();
    return undo();
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  // 한글 입력 상태에서도 되도록 글자가 아니라 자판 위치로 본다
  const run: Record<string, () => void> = {
    KeyN: newEvent, KeyT: toToday, KeyM: () => setView('month'), KeyW: () => setView('week'), KeyD: () => setView('day'), KeyL: () => setView('list'),
    ArrowLeft: () => go(-1), ArrowRight: () => go(1),
  };
  if (run[e.code]) {
    e.preventDefault();
    run[e.code]();
  }
}

/** 설정을 CSS 변수로 옮긴다. */
function useTokens() {
  const s = useApp((a) => a.settings), dark = useApp((a) => a.dark);
  const applied = useRef<string[]>([]);
  useLayoutEffect(() => {
    const root = document.documentElement.style;
    const theme = themeOf(s.design), p = paletteOf(s, dark), acc = accentOf(s, dark);
    root.colorScheme = dark ? 'dark' : 'light';
    for (const k of applied.current) root.removeProperty(k);
    applied.current = Object.keys(theme.look ?? {});
    const vars = {
      ...theme.look,
      '--bg': p.bg, '--panel': p.panel, '--raise': p.raise, '--ink': p.ink, '--mute': p.mute, '--line': p.line, '--line2': p.line2, '--field': p.field, '--hover': p.hover,
      '--acc': acc, '--acct': legible(acc, p.bg, p.ink), '--onacc': on(acc),
      '--hh': `${HOUR[s.density]}px`, '--ws': `${s.work_start}`, '--we': `${s.work_end}`,
    };
    for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
  }, [s, dark]);
}

export function App() {
  const ready = useApp((s) => s.ready), broken = useApp((s) => s.broken), view = useApp((s) => s.view);
  const [side, setSide] = useState(false);
  useTokens();
  useEffect(() => {
    void start();
    const off = listen();
    document.addEventListener('keydown', keys);
    // 본문이 아닌 곳에 파일을 떨어뜨리면 창이 그 파일로 바뀌는 것을 막는다
    const stop = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => { window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop); off(); document.removeEventListener('keydown', keys); };
  }, []);
  if (broken) {
    return (
      <div className="broken" role="alert">
        <h1>일정을 열지 못했습니다</h1><pre>{broken}</pre>
        <p className="sm">데이터는 지워지지 않았습니다. 앱을 다시 실행해도 계속되면 위 내용을 담당자에게 알려 주세요.</p>
        <button className="btn k" onClick={() => void start()}>다시 시도</button>
      </div>
    );
  }
  if (!ready) return null;
  return (
    <>
      <div className={`app${side ? ' os' : ''}`} id="app" onClick={(e) => side && (e.target as Element).closest('#cal,[data-go]') && setSide(false)}>
        <header className="top">
          <button className="ib only" aria-label="캘린더 목록 열기" onClick={() => setSide(!side)}><Icon name="menu" /></button>
          <Title />
          <button className="ib" aria-label="이전" onClick={() => go(-1)}><Icon name="left" /></button>
          <button className="btn o" onClick={toToday}>오늘</button>
          <button className="ib" aria-label="다음" onClick={() => go(1)}><Icon name="right" /></button>
          <span className="sp" />
          <Seg label="보기" value={view} options={VIEWS} onPick={(v) => setView(v)} />
          <button className="ib" aria-label="설정" onClick={() => { closePop(); useApp.setState({ tab: 'env' }); }}><Icon name="set" /></button>
        </header>
        <Side />
        <Calendar />
        <footer className="foot">N 새 일정 · T 오늘 · M 월 · W 주 · D 일 · L 목록 · ← → 이동 · Ctrl Z 되돌리기</footer>
      </div>
      <Popover />
      <Editor />
      <Settings />
      <AskScope />
      <SnackBar />
      <Fly />
    </>
  );
}
