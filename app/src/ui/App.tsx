import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { legible, on, toneVars } from '../lib/color';
import { dayOf, parts, thursday, WEEKDAYS, weekday, weekNo, weekStart } from '../lib/dates';
import { onAsk, snooze, type Ask } from '../lib/api';
import { fontCss } from '../lib/fonts';
import { keyOf } from '../lib/layout';
import { repeatName } from '../lib/repeat';
import { accentOf, paletteOf, themeOf } from '../lib/themes';
import type { Alert, Occurrence, Scope } from '../lib/types';
import { moving } from '../motion';
import { closePop, compose, deleteEvent, dismissPop, go, HOUR, hush, jump, newEvent, redo, removeTask, reveal, say, setCategory, taskEvent, toggleFold, toggleSide, setView, start, undo, useApp, visibleDays, type View, usePalette } from '../state';
import { Calendar } from './Calendar';
import { cancelDrag, listen } from './drag';
import { Editor } from './Editor';
import { Menu } from './Menu';
import { MonthGrid } from './fields';
import { Fold, Icon, Modal, Seg, useLast } from './parts';
import { Note } from './Note';
import { Palette } from './Palette';
import { Popover } from './Popover';
import { Subs } from './Share';
import { Report } from './Report';
import { addCategory, Settings } from './Settings';
import { Tasks } from './Tasks';
import { useTop, WindowButtons } from './Win';

const VIEWS: [View, string][] = [['month', '월'], ['week', '주'], ['day', '일'], ['list', '목록']];

function Title() {
  const view = useApp((s) => s.view), cur = useApp((s) => s.cur), settings = useApp((s) => s.settings);
  const first = weekStart(cur, settings.first_day), t = parts(thursday(first));
  if (view === 'week') return <h1 id="title">{t.y}년 {t.m}월 <small>{weekNo(first)}주차</small></h1>;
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
  const cur = useApp((s) => s.cur), view = useApp((s) => s.view), settings = useApp((s) => s.settings);
  const shown = new Set(view === 'month' ? [] : visibleDays(view, cur, settings));
  return <MonthGrid at={cur} onPick={jump} mark={(d) => (shown.has(d) ? 'in-range' : '')} onWeek={(d) => setView('week', d)} />;
}

const find = () => { dismissPop(); if (!useApp.getState().snack?.also) hush(); useApp.setState({ finding: true }); };
const openReport = () => { closePop(); useApp.setState({ reporting: true }); };

/** 아무것도 적지 않은 사람에게만 보이는 첫 안내 */
function Welcome() {
  const empty = useApp((s) => !s.tasks.length && !s.trash.length && !Object.values(s.counts).some(Boolean) && !s.sharing?.friends.length);
  const [off, setOff] = useState(() => localStorage.getItem('welcomed') === 'true');
  if (!empty || off) return null;
  return (
    <section className="wel" aria-label="시작하기">
      <div><h2>시작하기</h2><button className="ib" aria-label="시작하기 닫기" onClick={() => { localStorage.setItem('welcomed', 'true'); setOff(true); }}><Icon name="x" size={16} /></button></div>
      <button className="row lnk" onClick={newEvent}><Icon name="plus" size={18} />첫 일정 만들기</button>
      <button className="row lnk" onClick={find}><Icon name="find" size={18} />한 줄로 입력하기</button>
      <button className="row lnk" onClick={() => useApp.setState({ tab: 'share' })}><Icon name="people" size={18} />친구 일정 구독하기</button>
    </section>
  );
}

/** 지금 가리키고 있는 일정. 미리보기를 열어 두었으면 그 일정이다. */
function pointed(): Occurrence | undefined {
  const { pop, events, tasks } = useApp.getState();
  if (pop) return pop.kind === 'show' ? pop.event : undefined;
  const row = document.activeElement?.closest<HTMLElement>('[data-task]')?.dataset.task, task = tasks.find((t) => t.id === row);
  if (task) return taskEvent(task);
  const k = document.activeElement?.closest<HTMLElement>('#cal [data-k]')?.dataset.k;
  return events.find((o) => keyOf(o) === k);
}
function erase() {
  const o = pointed();
  if (!o) return false;
  if (o.owner) say('친구의 일정은 지울 수 없습니다');
  else { closePop(); if (o.task) void removeTask(o.task); else deleteEvent(o); }
  return true;
}
/** 화면에 보이는 일정을 시간 순서로 옮겨 다닌다. 처음에는 지금 이후의 첫 일정이다. */
function walk(by: number) {
  const { events, now } = useApp.getState();
  const spots = new Map<string, HTMLElement>();
  for (const el of document.querySelectorAll<HTMLElement>('#cal [data-k]')) if (!spots.has(el.dataset.k!)) spots.set(el.dataset.k!, el);
  const list = events.filter((o) => spots.has(keyOf(o))).sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
  const at = pointed(), i = at ? list.findIndex((o) => keyOf(o) === keyOf(at)) : -1;
  const next = i < 0 ? Math.max(0, list.findIndex((o) => o.end > now)) : Math.max(0, Math.min(list.length - 1, i + by));
  if (!list.length) return;
  closePop();
  spots.get(keyOf(list[next]))!.focus();
}

function Side() {
  const cats = useApp((s) => s.categories), trash = useApp((s) => s.trash.length);
  return (
    <aside id="side" aria-label="캘린더 목록">
      <button className="btn k" onClick={newEvent}><Icon name="plus" />새 일정</button>
      <Mini />
      <Fold id="mine" name="내 캘린더" count={cats.length} action={<button className="ib" aria-label="카테고리 추가" onClick={addCategory}><Icon name="plus" size={18} /></button>}>{cats.map((c) => (
        <div className="row" key={c.id}>
          <label><input type="checkbox" className="ck" checked={c.visible} style={{ '--c': c.color, '--on': on(c.color) } as React.CSSProperties} onChange={(e) => setCategory({ ...c, visible: e.target.checked })} /><span title={c.name}>{c.name}</span></label>
          <button className="ib" aria-label={`${c.name} 이름과 색 바꾸기`} onClick={() => useApp.setState({ tab: 'cat', picked: c.id })}><Icon name="dots" size={18} /></button>
        </div>
      ))}</Fold>
      <Subs />
      <Welcome />
      <button className="row lnk" style={{ marginTop: 12 }} onClick={openReport}><Icon name="sum" size={18} />일정요약</button>
      <button className="row lnk" onClick={() => useApp.setState({ tab: 'bin' })}>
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

const KEYS: [string, [string, string][]][] = [
  ['달력', [['N', '새 일정'], ['T', '오늘'], ['← →', '이전, 다음'], ['M W D L', '월, 주, 일, 목록'], ['B', '사이드바 접기'], ['K', '할 일'], ['R', '일정요약'], ['Ctrl K', '검색, 빠른 입력'], ['Ctrl Z', '되돌리기'], ['Ctrl Y', '다시 하기'], ['↑ ↓', '일정 사이 이동'], ['Enter', '일정 열기'], ['Delete', '일정 삭제']]],
  ['본문', [['Ctrl B I U', '굵게, 기울임, 밑줄'], ['Alt T', '지금 시각'], ['Ctrl V', '캡처 붙여넣기'], ['Ctrl 클릭', '링크 열기'], ['# 빈칸', '제목'], ['- 빈칸', '목록'], ['[ ] 빈칸', '체크리스트'], ['```plantuml', '다이어그램']]],
];
function Help() {
  const open = useApp((s) => s.help), close = () => useApp.setState({ help: false });
  return (
    <Modal open={open} label="단축키" className="help" onClose={close}>
      <div className="dh2"><h2>단축키</h2><button className="ib" aria-label="닫기" onClick={close}><Icon name="x" /></button></div>
      <div className="db">{KEYS.map(([name, list]) => <section key={name}><h3>{name}</h3><dl>{list.map(([k, what]) => <div key={k}><dt><kbd>{k}</kbd></dt><dd>{what}</dd></div>)}</dl></section>)}</div>
    </Modal>
  );
}

function SnackBar() {
  const snack = useApp((s) => s.snack), host = useTop();
  const last = useLast(snack);
  return createPortal(
    <div id="snack" role="status" hidden={!snack}>
      {last && (
        <>
          <span>{last.text}</span>
          <span style={{ display: 'flex' }}>
            {last.undo && <button onClick={undo}>되돌리기</button>}
            {[last.action, last.also].map((a) => a && <button key={a.name} onClick={() => { hush(); a.run(); }}>{a.name}</button>)}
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

const openAlert = (a: Alert) => {
  const { events, tasks } = useApp.getState();
  if (!a.id) return;
  if (a.id === 'share') return useApp.setState({ tab: 'share' });
  const task = tasks.find((t) => `task:${t.id}` === a.id), event = task ? taskEvent(task) : events.find((e) => e.id === a.id && e.date === a.date);
  if (event) return void reveal(event);
  jump(a.date);
};
/** 트레이, 전역 단축키, 알림에서 온 부탁. 쓰던 창이 열려 있으면 닫지 않는다. */
function answer(a: Ask) {
  if (a.kind === 'compose') { if (!document.querySelector('dialog[open]')) compose(a.event); else say('다른 창을 닫고 다시 추가하세요', { action: { name: '이어 쓰기', run: () => compose(a.event) } }, 15000); }
  else if (a.kind === 'open') { if (!document.querySelector('dialog[open]')) openAlert(a.alert); }
  else if (a.kind === 'notice') say(a.text, {}, 15000);
  else say(`${a.alert.title}, ${a.alert.text}`, { action: { name: '열기', run: () => openAlert(a.alert) }, also: { name: '5분 뒤 다시', run: () => void snooze(a.alert) } }, 60000);
}

/** 넓은 창에서는 왼쪽 목록을 접고, 좁은 창에서는 달력 위로 연다. */
function toggleList() {
  if (matchMedia('(min-width:901px)').matches) toggleFold();
  else document.querySelector<HTMLElement>('#list')?.click();
}

function keys(e: KeyboardEvent) {
  if (e.key === 'Escape') {
    const { pop } = useApp.getState();
    if (!cancelDrag()) dismissPop();
    if (pop?.kind === 'show') document.querySelector<HTMLElement>(`[data-k="${CSS.escape(keyOf(pop.event))}"]`)?.focus({ preventScroll: true });
    document.querySelector('#app')?.classList.remove('os');
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') {
    e.preventDefault();
    if (!document.querySelector('dialog[open]')) find();
    return;
  }
  if (document.querySelector('dialog[open]') || (e.target as Element).closest('input,textarea,select')) return;
  if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.shiftKey) {
    e.preventDefault();
    return undo();
  }
  if ((e.ctrlKey || e.metaKey) && (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))) {
    e.preventDefault();
    return redo();
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === 'Delete' && !(e.target as Element).closest('#side')) return void (erase() && e.preventDefault());
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (useApp.getState().pop && !pointed()) return;
    e.preventDefault();
    return walk(e.key === 'ArrowDown' ? 1 : -1);
  }
  if (e.shiftKey && e.code === 'Slash') return useApp.setState({ help: true });
  // 한글 입력 상태에서도 되도록 글자가 아니라 자판 위치로 본다
  const run: Record<string, () => void> = {
    KeyN: newEvent, KeyT: toToday, KeyM: () => setView('month'), KeyW: () => setView('week'), KeyD: () => setView('day'), KeyL: () => setView('list'), KeyR: openReport, KeyK: toggleSide, KeyB: toggleList,
    ArrowLeft: () => go(-1), ArrowRight: () => go(1),
  };
  if (run[e.code]) {
    e.preventDefault();
    run[e.code]();
  }
}

/** 설정을 CSS 변수로 옮긴다. */
export function useTokens() {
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
      '--acc': acc, '--acct': legible(acc, p.bg, p.ink), '--hol': [p.bg, p.panel, p.raise].reduce((c, b) => legible(c, b, p.ink), p.dark ? '#ff7a70' : '#d92d20'), '--onacc': on(acc),
      '--bf': fontCss(s.font) ?? 'inherit',
      '--hh': `${HOUR[s.density]}px`, '--ws': `${s.work_start}`, '--we': `${s.work_end}`,
    };
    for (const [k, v] of Object.entries(vars)) root.setProperty(k, v);
    document.documentElement.classList.toggle('small', s.scale === 'small');
  }, [s, dark]);
}

export function App() {
  const ready = useApp((s) => s.ready), broken = useApp((s) => s.broken), view = useApp((s) => s.view);
  const tasks = useApp((s) => s.side), folded = useApp((s) => s.folded);
  // 오늘까지 해야 하는 남은 일
  const late = useApp((s) => s.tasks.filter((t) => !t.done_at && t.due && t.due <= dayOf(s.now)).length);
  const [side, setSide] = useState(false);
  useTokens();
  useEffect(() => {
    const asks = start().then(() => onAsk(answer));
    const off = listen();
    document.addEventListener('keydown', keys);
    // 본문이 아닌 곳에 파일을 떨어뜨리면 창이 그 파일로 바뀌는 것을 막는다
    const stop = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); };
    window.addEventListener('dragover', stop);
    window.addEventListener('drop', stop);
    return () => { void asks.then((f) => f()); window.removeEventListener('dragover', stop); window.removeEventListener('drop', stop); off(); document.removeEventListener('keydown', keys); };
  }, []);
  if (broken) {
    return (
      <div className="broken" role="alert">
        <h1>일정을 열지 못했습니다</h1><pre>{broken}</pre>
        <p className="sm">데이터는 그대로 있습니다. 계속되면 위 내용을 담당자에게 알려 주세요.</p>
        <button className="btn k" onClick={() => void start()}>다시 시도</button>
        <WindowButtons />
      </div>
    );
  }
  if (!ready) return <WindowButtons />;
  return (
    <>
      <div className={`app${side ? ' os' : ''}${tasks ? ' wt' : ''}${folded ? ' fd1' : ''}`} id="app" onClick={(e) => side && (e.target as Element).closest('#cal,[data-go]') && setSide(false)}>
        <header className="top" data-tauri-drag-region="deep">
          <button className="ib wideonly" aria-label={folded ? '사이드바 펼치기' : '사이드바 접기'} title={`${folded ? '사이드바 펼치기' : '사이드바 접기'} (B)`} aria-expanded={!folded} aria-controls="side" onClick={toggleFold}><Icon name="side" /></button>
          <button className="ib only" id="list" aria-label="캘린더 목록 열기" onClick={() => setSide(!side)}><Icon name="menu" /></button>
          <Title />
          <button className="ib" aria-label="이전" onClick={() => go(-1)}><Icon name="left" /></button>
          <button className="btn o" onClick={toToday}>오늘</button>
          <button className="ib" aria-label="다음" onClick={() => go(1)}><Icon name="right" /></button>
          {folded && <button className="btn k wideonly" onClick={newEvent}><Icon name="plus" size={18} />새 일정</button>}
          <span className="sp" />
          <button className="srch" aria-label="검색과 빠른 입력 (Ctrl K)" onClick={find}><Icon name="find" size={18} /><span>검색, 빠른 입력</span><kbd>Ctrl K</kbd></button>
          <Seg label="보기" value={view} options={VIEWS} onPick={(v) => setView(v)} />
          <button className="ib" aria-label="할 일" aria-pressed={tasks} onClick={toggleSide}><Icon name="tick" />{late > 0 && <em>{late}</em>}</button>
          <button className="ib" aria-label="설정" onClick={() => { closePop(); useApp.setState({ tab: 'env' }); }}><Icon name="set" /></button>
        </header>
        <Side />
        <Calendar />
        {tasks && <Tasks />}
        <footer className="foot"><button onClick={() => useApp.setState({ help: true })}>단축키 <kbd>?</kbd></button></footer>
      </div>
      <Popover />
      <Editor />
      <Note />
      <Report />
      <Palette />
      <Settings />
      <AskScope />
      <Help />
      <Menu />
      <SnackBar />
      <Fly />
      <WindowButtons />
    </>
  );
}
