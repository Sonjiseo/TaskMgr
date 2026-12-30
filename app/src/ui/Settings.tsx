import { useEffect, useRef, useState, type ReactNode } from 'react';
import { applySystem, applyScale, call, asApp, openBackupDir, pickBackupDir, testAlert } from '../lib/api';
import { on, toneVars } from '../lib/color';
import { clock, dayLabel, dayOf, minutesOf, today } from '../lib/dates';
import { FONTS } from '../lib/fonts';
import { PALETTE } from '../lib/color';
import { paletteOf, THEMES, type Theme } from '../lib/themes';
import { repeatName } from '../lib/repeat';
import { BASE_CATEGORY, type Backups, type Category, type Settings as S, type TrashItem } from '../lib/types';
import { animate, moving } from '../motion';
import { canSee, categoryOf, change, HOUR, purge, refresh, saveSettings, say, setCategory, useApp, usePalette, type Tab } from '../state';
import { Select } from './fields';
import { HolidayTab } from './Holidays';
import { RemindSelect } from './Remind';
import { OpenTo, ShareTab } from './Share';
import { Colors, Icon, Modal, Seg, Sure, useLast, useThumb } from './parts';
import { whenText } from './Popover';
import { Templates } from './Templates';

const css = (v: Record<string, string | number>) => v as React.CSSProperties;

function Card({ on, name, note, tip, onPick, children }: { on: boolean; name: string; note?: string; tip?: string; onPick: (e: React.MouseEvent) => void; children: ReactNode }) {
  return <button type="button" className="card" aria-pressed={on} title={tip} onClick={onPick}>{children}<span>{name}</span>{note && <small>{note}</small>}</button>;
}

function Env() {
  const s = useApp((a) => a.settings), cats = useApp((a) => a.categories), dark = useApp((a) => a.dark), palette = usePalette();
  const shape = (v: S['shape']) => (
    <span className={`shp${v === 'bar' ? ' bar' : ''}`} aria-hidden="true">
      {cats.slice(0, 3).map((c, i) => <span key={c.id} className="ev" style={toneVars(c.color, v, palette)}><b>{c.name}</b><small>{10 + i}:00</small></span>)}
    </span>
  );
  // 하루치 달력을 그 테마의 색과 모양으로 작게 그린다
  const mini = (t: Theme) => {
    const p = t[dark ? 'dark' : 'light'];
    return (
      <span className="thm" aria-hidden="true" style={css({ ...t.look, '--bg': p.bg, '--panel': p.panel, '--ink': p.ink, '--mute': p.mute, '--line': p.line, '--line2': p.line2, '--acc': p.acc, '--onacc': on(p.acc) })}>
        <span className="mt"><b>{+today().slice(8)}</b><i /><i /></span>
        <span className={`mc${t.shape === 'bar' ? ' bar' : ''}`}>
          {cats.slice(0, 3).map((c, i) => <span key={c.id} className="ev" style={{ ...toneVars(c.color, t.shape, p), gridArea: ['1/1/3', '2/2/4', '3/1/5'][i] }}><b>{c.name}</b></span>)}
        </span>
      </span>
    );
  };
  return (
    <>
    <span className="lab">테마</span>
    <div className="cards themes">
      {THEMES.map((t) => <Card key={t.id} on={s.design === t.id} name={t.name} tip={t.note} onPick={(e) => saveSettings({ design: t.id, shape: t.shape, accent: '' }, { x: e.clientX, y: e.clientY })}>{mini(t)}</Card>)}
    </div>
    <div className="two env">
      <div className="fl rw">
        <div><span>밝기</span><Seg label="밝기" value={s.theme} options={[['auto', '시스템'], ['light', '라이트'], ['dark', '다크']]} onPick={(theme, e) => saveSettings({ theme }, { x: e.clientX, y: e.clientY })} /></div>
        <div><span>강조색</span><Colors own={paletteOf(s, dark).acc} value={s.accent} onPick={(accent) => saveSettings({ accent })} /></div>
        <div><span>전체 크기</span><Seg label="전체 크기" value={s.scale} options={[['small', '작게'], ['normal', '보통']]} onPick={(scale) => void saveSettings({ scale }).then(() => applyScale(scale))} /></div>
        <div><span>본문 글꼴</span><Select label="본문 글꼴" value={s.font || FONTS[0].id} onPick={(f) => saveSettings({ font: f === FONTS[0].id ? '' : f })} options={FONTS.map((f) => ({ value: f.id, name: f.name, note: f.note }))} /></div>
        <div><span>움직임</span><Seg label="움직임" value={s.motion} options={[[true, '부드럽게'], [false, '최소']]} onPick={(motion) => saveSettings({ motion })} /></div>
      </div>
      <div>
        <span className="lab">일정 모양</span>
        <div className="cards">
          {([['soft', '옅은 채움'], ['solid', '채움'], ['bar', '막대']] as const).map(([v, name]) => (
            <Card key={v} on={s.shape === v} name={name} onPick={() => saveSettings({ shape: v })}>{shape(v)}</Card>
          ))}
        </div>
      </div>
    </div>
    </>
  );
}

/** 시간표를 보는 방식 */
function Grid() {
  const s = useApp((a) => a.settings), cats = useApp((a) => a.categories), palette = usePalette();
  // 실제 간격을 60%로 줄여 보여준다
  const density = (px: number) => {
    const h = px * 0.6, a = cats[0], b = cats[1] ?? cats[0];
    return (
      <span className="dns" style={css({ '--h': `${h}px` })} aria-hidden="true">
        {Array.from({ length: Math.ceil(134 / h) }, (_, i) => <i key={i} style={{ top: i * h + 4 }}>{9 + i}</i>)}
        <span className="ev" style={{ ...toneVars(a.color, s.shape, palette), top: 1, height: h - 2 }}><b>{a.name}</b></span>
        <span className="ev" style={{ ...toneVars(b.color, s.shape, palette), top: h + 1, height: h * 1.5 - 2 }}><b>{b.name}</b></span>
      </span>
    );
  };
  const hours = (px: number) => `한 화면에 약 ${Math.min(24, Math.round(((document.querySelector('#cal')?.clientHeight ?? 700) - 84) / px))}시간`;
  const hourPick = (label: string, value: number, from: number, to: number, save: (v: number) => void) => (
    <Select label={label} value={value} onPick={save} options={Array.from({ length: to - from + 1 }, (_, i) => ({ value: from + i, name: `${from + i}시` }))} />
  );
  return (
    <div className="two env">
      <div className="fl rw">
        <div><span>한 주의 시작</span><Seg label="한 주의 시작" value={s.first_day} options={[[1, '월요일'], [0, '일요일']]} onPick={(first_day) => saveSettings({ first_day })} /></div>
        <div><span>주말</span><Seg label="주말" value={s.weekend} options={[[true, '표시'], [false, '숨김']]} onPick={(weekend) => saveSettings({ weekend })} /></div>
        <div><span>근무 시간</span><div className="w">
          {hourPick('근무 시작', s.work_start, 0, 12, (work_start) => saveSettings({ work_start }))}~{hourPick('근무 종료', s.work_end, 13, 24, (work_end) => saveSettings({ work_end }))}
        </div></div>
        <div><span>미리보기 창</span><Seg label="미리보기 창" value={s.preview} options={[['small', '작게'], ['normal', '보통'], ['large', '크게']]} onPick={(preview) => saveSettings({ preview })} /></div>
        <div><span>장소</span><label className="chk"><input type="checkbox" className="ck" checked={s.places} onChange={(e) => saveSettings({ places: e.target.checked })} />전에 쓴 장소 자동완성</label></div>
      </div>
      <div>
        <span className="lab">간격</span>
        <div className="cards">
          {([['cozy', '여유'], ['normal', '보통'], ['tight', '촘촘']] as const).map(([v, name]) => (
            <Card key={v} on={s.density === v} name={name} note={hours(HOUR[v])} onPick={() => saveSettings({ density: v })}>{density(HOUR[v])}</Card>
          ))}
        </div>
      </div>
    </div>
  );
}

const HOTKEYS = ['Ctrl+Alt+N', 'Ctrl+Alt+K', 'Ctrl+Shift+Space', 'Alt+Shift+N'];
/** 알림과, 창을 닫았을 때의 동작 */
function Alerts() {
  const s = useApp((a) => a.settings);
  const system = (patch: Partial<S>) => void saveSettings(patch).then(applySystem).then((bad) => bad.forEach((t) => say(t)));
  return (
    <div className="fl rw al">
      <div><span>일정 알림</span><div className="w"><RemindSelect label="일정 알림" base={false} allDay={false} value={s.remind} onPick={(m) => saveSettings({ remind: m! })} />{asApp && <button className="btn" onClick={() => void testAlert()}>시험</button>}</div></div>
      <div><span>종일 일정과 기한 알림</span><RemindSelect label="종일 일정 알림" base={false} allDay value={s.remind_day} onPick={(m) => saveSettings({ remind_day: m! })} /></div>
      <div><span>빠른 입력 단축키<small className="sm">다른 프로그램에서도 열림</small></span><Select label="빠른 입력 단축키" value={s.hotkey} onPick={(hotkey) => system({ hotkey })} options={[...HOTKEYS.map((k) => ({ value: k, name: k.replaceAll('+', ' ') })), { value: '', name: '쓰지 않음' }]} /></div>
      <label className="chk"><input type="checkbox" className="ck" checked={s.tray} onChange={(e) => saveSettings({ tray: e.target.checked })} />창을 닫아도 트레이에서 계속 실행</label>
      <label className="chk"><input type="checkbox" className="ck" checked={s.autostart} onChange={(e) => system({ autostart: e.target.checked })} />로그인할 때 자동 시작</label>
    </div>
  );
}

/** 이 카테고리는 못 보지만 기본 카테고리는 보는 친구 수. 지우면 일정이 그 친구에게 보이게 된다 */
const useExposed = (id: string) => useApp((a) => a.sharing?.friends.filter((f) => canSee(a.sharing!, f, BASE_CATEGORY) && !canSee(a.sharing!, f, id)).length ?? 0);

function CategoryForm({ c, index, count }: { c: Category; index: number; count: number }) {
  const exposed = useExposed(c.id);
  const s = useApp((a) => a.settings), palette = usePalette();
  const [name, setName] = useState(c.name);
  const wait = useRef(0);
  const latest = useRef(c);
  latest.current = c;
  // 바깥에서 이름이 바뀌면(되돌리기) 입력칸도 맞춘다
  useEffect(() => setName((now) => (now.trim() === c.name ? now : c.name)), [c.name]);
  const save = (v: string) => { if (v.trim() && v.trim() !== latest.current.name) setCategory({ ...latest.current, name: v.trim() }); };
  const pending = useRef<string | null>(null);
  const flush = () => { clearTimeout(wait.current); if (pending.current !== null) save(pending.current); pending.current = null; };
  useEffect(() => flush, []);
  const shown = name.trim() || c.name;
  return (
    <div className="dt">
      <div>
        <label className="lab" htmlFor="cat-name">이름과 순서</label>
        <div className="en nw">
        <input id="cat-name" className="in" value={name} maxLength={20} autoComplete="off"
          onChange={(e) => { setName(e.target.value); pending.current = e.target.value; clearTimeout(wait.current); wait.current = window.setTimeout(flush, 300); }}
          onBlur={() => { flush(); if (!name.trim()) setName(c.name); }} />
          <button className="btn o" disabled={!index} aria-label="위로" onClick={() => change({ cmd: 'move_category', id: c.id, by: -1 })}><Icon name="up" size={18} /></button>
          <button className="btn o" disabled={index === count - 1} aria-label="아래로" onClick={() => change({ cmd: 'move_category', id: c.id, by: 1 })}><Icon name="down" size={18} /></button>
        </div>
      </div>
      <div><span className="lab">색</span><Colors value={c.color} onPick={(color) => setCategory({ ...latest.current, color })} /></div>
      <OpenTo c={c} />
      <div>
        <span className="lab">미리보기</span>
        <div className={`pv${s.shape === 'bar' ? ' bar' : ''}`}><div className="g2">
          <div className="ev" style={toneVars(c.color, s.shape, palette)}><b>{shown}</b><small>10:00~11:00</small></div>
          <div className="ev chip tl solo" style={{ ...toneVars(c.color, s.shape, palette), alignSelf: 'center' }}><i className="dot" /><small>10:00</small><b>{shown}</b></div>
        </div></div>
      </div>
      {c.id === BASE_CATEGORY
        ? <p className="sm">다른 카테고리를 지우면 그 일정이 여기로 옮겨집니다.</p>
        : <div>{exposed > 0 && <p className="sm" style={{ marginBottom: 8 }}>지우면 일정이 친구 {exposed}명이 보는 기본 카테고리로 옮겨집니다.</p>}<button className="btn o" onClick={() => { pending.current = null; useApp.setState({ picked: BASE_CATEGORY }); void change({ cmd: 'delete_category', id: c.id }, `‘${c.name}’ 카테고리를 지우고 일정은 기본으로 옮겼습니다`); }}><Icon name="bin" size={18} />카테고리 삭제</button></div>}
    </div>
  );
}

export async function addCategory() {
  const used = new Set(useApp.getState().categories.map((c) => c.color));
  const id = await change<string>({ cmd: 'add_category', name: '새 카테고리', color: PALETTE.find((c) => !used.has(c)) ?? PALETTE[0] });
  if (!id) return;
  useApp.setState({ tab: 'cat', picked: id });
  requestAnimationFrame(() => document.querySelector<HTMLInputElement>('#cat-name')?.select());
}

function Categories() {
  const cats = useApp((a) => a.categories), counts = useApp((a) => a.counts), picked = useApp((a) => a.picked), open = useApp((a) => a.sharing?.open);
  const c = categoryOf(cats, picked);
  return (
    <div className="md">
      <div className="ls">
        {cats.map((k) => (
          <button key={k.id} aria-current={k === c || undefined} onClick={() => useApp.setState({ picked: k.id })}>
            <i className="dot" style={css({ '--ec': k.color })} /><b>{k.name}</b>{open?.[k.id] && <span title="공유 중"><Icon name="people" size={16} /></span>}<small>{counts[k.id] ?? 0}</small>
          </button>
        ))}
        <button className="ad1" onClick={addCategory}><Icon name="plus" size={18} />카테고리 추가</button>
      </div>
      <CategoryForm key={c.id} c={c} index={cats.indexOf(c)} count={cats.length} />
    </div>
  );
}

function Trash() {
  const trash = useApp((a) => a.trash), cats = useApp((a) => a.categories);
  const [leaving, setLeaving] = useState<{ ids: string[]; dx: number }>({ ids: [], dx: 0 });
  // 줄이 빠져나간 뒤에 실제로 지우거나 되살린다
  const out = (ids: string[], dx: number, run: () => Promise<unknown>) => {
    setLeaving({ ids, dx });
    setTimeout(() => void run().finally(() => setLeaving({ ids: [], dx: 0 })), moving() ? 190 : 0);
  };
  const part = (t: TrashItem) => (t.scope === 'one' ? ', 반복 중 하루' : t.scope === 'next' ? ', 이 날짜부터 반복' : t.event.rrule ? `, ${repeatName(t.event.rrule)}` : '');
  return (
    <>
      <div className="hd">
        <p className="sm" style={{ fontSize: 14 }}>7일 뒤 완전히 지워집니다</p>
        {trash.length > 0 && <Sure className="btn o" confirm={`${trash.length}개 모두 완전히 삭제`} onSure={() => { const ids = trash.map((t) => t.id); out(ids, 30, () => purge(ids)); }}>휴지통 비우기</Sure>}
      </div>
      {trash.map((t) => (
        <div key={t.id} className={`tr${leaving.ids.includes(t.id) ? ' leave' : ''}`} style={css({ '--dx': `${leaving.dx}px` })}>
          <i className="dot" style={css({ '--ec': categoryOf(cats, t.event.category_id).color })} />
          <div><b>{t.event.title}</b><span className="sm">{whenText(t.event)}{part(t)}, <span style={t.days_left <= 2 ? { color: 'var(--acct)', fontWeight: 600 } : undefined}>{t.days_left}일 남음</span></span></div>
          <button className="btn o" aria-label={`${t.event.title} 복원`} onClick={() => out([t.id], -30, () => change({ cmd: 'restore_event', id: t.id }, `‘${t.event.title}’ 일정을 복원했습니다`))}>복원</button>
          <Sure label={`${t.event.title} 바로 삭제`} confirm="되돌릴 수 없음, 삭제" onSure={() => out([t.id], 30, () => purge([t.id]))}>바로 삭제</Sure>
        </div>
      ))}
      {!trash.length && <div className="none"><p>삭제된 일정이 없습니다.</p></div>}
    </>
  );
}

function Backup() {
  const [b, setB] = useState<Backups | null>(null);
  const [busy, setBusy] = useState(false);
  const read = () => call<Backups>({ cmd: 'backups' }).then(setB, (e) => say(String(e)));
  useEffect(() => void read(), []);
  const run = async (f: () => Promise<string | false>) => {
    setBusy(true);
    try {
      const text = await f();
      if (text) say(text);
    } catch (e) {
      say(String(e));
    }
    await read();
    setBusy(false);
  };
  const size = (n: number) => (n < 1048576 ? `${Math.max(1, Math.round(n / 1024))}KB` : `${(n / 1048576).toFixed(1)}MB`);
  if (!b) return null;
  return (
    <>
      <div className="hd">
        <p className="sm" style={{ fontSize: 14 }}>매일 자동 백업, 최근 14개 보관. PC 고장에 대비하려면 다른 드라이브를 고르세요.</p>
        <button className="btn k" disabled={busy} onClick={() => run(async () => { await call({ cmd: 'backup_now' }); return '백업했습니다'; })}>지금 백업</button>
      </div>
      <span className="lab">백업 폴더</span>
      <div className="bkd">
        <div className="path">{b.dir}</div>
        {asApp && <>
          <button className="btn o" disabled={busy} onClick={() => run(async () => (await pickBackupDir()) && '백업 폴더를 바꿨습니다')}>폴더 바꾸기</button>
          <button className="btn" onClick={() => void openBackupDir().catch((e) => say(String(e)))}>폴더 열기</button>
        </>}
      </div>
      <span className="lab" style={{ marginTop: 24 }}>백업 목록</span>
      {b.list.map((x) => (
        <div className="tr bk" key={x.name}>
          <div><b>{dayLabel(dayOf(x.at))} {clock(minutesOf(x.at))}</b><span className="sm">{x.daily ? '자동' : '직접 또는 복원 직전'}, {size(x.bytes)}</span></div>
          <Sure className="btn o" label={`${dayLabel(dayOf(x.at))} 백업으로 복원`} confirm="지금 일정을 이 백업으로 바꾸기" onSure={() => run(async () => { await call({ cmd: 'restore_backup', name: x.name }); await refresh(); return '복원했습니다. 직전 상태도 백업했습니다'; })}>복원</Sure>
        </div>
      ))}
      {!b.list.length && <div className="none"><p>아직 백업이 없습니다.</p></div>}
    </>
  );
}

const PANES = { env: Env, grid: Grid, alert: Alerts, share: ShareTab, hol: HolidayTab, cat: Categories, tpl: Templates, bin: Trash, backup: Backup };

export function Settings() {
  const tab = useApp((a) => a.tab);
  const last = useLast(tab) ?? 'env';
  const cats = useApp((a) => a.categories.length), tpl = useApp((a) => a.templates.length), bin = useApp((a) => a.trash.length);
  const asks = useApp((a) => a.sharing?.friends.filter((f) => f.state === 'check' && f.asked).length ?? 0);
  const nav = useThumb('[aria-current=page]');
  const pane = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!tab) return;
    pane.current!.scrollTop = 0;
    animate(pane.current, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 280 });
  }, [tab]);
  const close = () => useApp.setState({ tab: null });
  const Pane = PANES[last];
  const item = (t: Tab, name: string, n?: number) => (
    <button aria-current={last === t ? 'page' : undefined} onClick={() => useApp.setState({ tab: t })}>{name}{n != null && <small>{n}</small>}</button>
  );
  return (
    <Modal open={!!tab} label="설정" className="wide" onClose={close}>
      <div className="dh2"><h2>설정</h2><button className="ib" aria-label="닫기" onClick={close}><Icon name="x" /></button></div>
      <div className="db">
        <nav className="nav" aria-label="설정 메뉴" ref={nav}>
          <i className="th" />
          <h3>환경설정</h3>
          {item('env', '디자인')}
          {item('grid', '달력')}
          {item('hol', '공휴일')}
          {item('alert', '알림')}
          {item('share', '구독', asks || undefined)}
          <h3>사용자 설정</h3>
          {item('cat', '카테고리', cats)}
          {item('tpl', '템플릿', tpl)}
          {item('bin', '삭제된 일정', bin)}
          {item('backup', '백업')}
        </nav>
        <div className="pane" ref={pane}><Pane /></div>
      </div>
    </Modal>
  );
}
