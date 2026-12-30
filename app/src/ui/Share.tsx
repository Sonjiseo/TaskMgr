import { useEffect, useRef, useState } from 'react';
import { on } from '../lib/color';
import type { Category, Friend, Level, SharedCalendar, Who } from '../lib/types';
import { canSee, say, setSub, shareChange, subsOf, useApp } from '../state';
import { Select } from './fields';
import { Colors, Fold, Icon, Modal, Seg, Sure } from './parts';

const css = (v: Record<string, string>) => v as React.CSSProperties;
const DEFAULT_PORT = 47810;
const LEVEL: Record<Level, string> = { busy: '시간만', title: '제목과 시간', full: '장소, 본문까지' };

export function ago(at: number | null): string {
  if (!at) return '';
  const m = Math.floor((Date.now() / 1000 - at) / 60);
  return m < 2 ? '방금' : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.floor(m / 60)}시간 전` : `${Math.floor(m / 1440)}일 전`;
}

const offline = (f: Friend) => `연결 안 됨. ${f.synced_at ? `${ago(f.synced_at)} 받은 내용입니다` : '아직 받은 내용이 없습니다'}`;

/** 왼쪽의 구독 목록 */
export function Subs() {
  const sharing = useApp((s) => s.sharing);
  const open = () => useApp.setState({ tab: 'share' });
  if (!sharing) return null;
  const asks = sharing.friends.filter((f) => f.state === 'check' && f.asked).length;
  const subs = subsOf(sharing);
  const fresh = sharing.friends.flatMap((f) => f.calendars).filter((c) => c.fresh).length;
  return (
    <Fold id="subs" name="구독" count={subs.length} action={<button className="ib" aria-label="구독 추가와 친구 관리" onClick={open}><Icon name="plus" size={18} /></button>} keep={<>
      {asks > 0 && <button className="row asks" onClick={open}><Icon name="people" size={18} />친구 요청 {asks}개</button>}
      {fresh > 0 && <button className="row asks" onClick={open}><Icon name="plus" size={18} />새로 공개된 캘린더 {fresh}개</button>}
    </>}>
      {subs.map(({ friend: f, calendar: c, sub }) => (
        <div className="row peer" key={`${f.id}/${c.id}`}>
          <label><input type="checkbox" className="ck" checked={sub.visible} style={css({ '--c': sub.color, '--on': on(sub.color) })} onChange={(e) => void setSub(f, c, { visible: e.target.checked })} />
            <span title={`${c.name}, ${f.name}`}>{c.name} <small>{f.name}</small></span></label>
          {f.error && <span className="noc" role="img" aria-label={offline(f)} title={offline(f)}><Icon name="off" size={16} /></span>}
          <button className="ib" aria-label={`${f.name}의 ${c.name} 설정`} onClick={open}><Icon name="dots" size={18} /></button>
        </div>
      ))}
    </Fold>
  );
}

/** 카테고리를 누구에게 공개할지. 카테고리 설정에 들어간다 */
export function OpenTo({ c }: { c: Category }) {
  const sharing = useApp((s) => s.sharing);
  if (!sharing) return null;
  const { who, level } = sharing.open[c.id] ?? { who: 'none', level: 'title' };
  const save = (patch: { who?: Who; level?: Level }) => void shareChange({ cmd: 'open', category: c.id, who, level, ...patch });
  const friends = sharing.friends.filter((f) => f.state === 'on' || f.state === 'wait');
  const toTab = <button className="lk" onClick={() => useApp.setState({ tab: 'share' })}>구독 설정 열기</button>;
  return (
    <div>
      <span className="lab">공유</span>
      <div className="en">
        <Seg label="공유" value={who} options={[['none', '공유 안 함'], ['some', '일부 공개'], ['all', '모두에게 공개']]} onPick={(w) => save({ who: w })} />
        {who !== 'none' && <Select label="공개 내용" value={level} options={(Object.keys(LEVEL) as Level[]).map((value) => ({ value, name: LEVEL[value] }))} onPick={(l) => save({ level: l })} />}
      </div>
      {who === 'some' && friends.length > 0 && (
        <div className="chips" role="group" aria-label="볼 수 있는 친구">
          {friends.map((f) => {
            const can = f.grants.includes(c.id);
            return <button key={f.id} type="button" aria-pressed={can} onClick={() => void shareChange({ cmd: 'grant', friend: f.id, category: c.id, on: !can })}>{can && <Icon name="tick" size={16} />}{f.name}</button>;
          })}
        </div>
      )}
      {who !== 'none' && (
        <p className="sm" style={{ marginTop: 8 }}>
          {!friends.length ? <>아직 친구가 없습니다. {toTab}</>
            : !sharing.on ? <>친구가 내 PC에 접속할 수 없는 상태입니다. {toTab}</>
              : who === 'all' ? '친구 모두가 구독할 수 있습니다. 카테고리 이름도 보입니다.' : '고른 친구만 구독할 수 있습니다. 카테고리 이름도 보입니다.'}
        </p>
      )}
    </div>
  );
}

function CalendarRow({ f, c }: { f: Friend; c: SharedCalendar }) {
  const [pick, setPick] = useState(false);
  return (
    <>
      <div className="cr">
        <label><input type="checkbox" className="ck" checked={!!c.sub} onChange={(e) => void shareChange({ cmd: 'subscribe', friend: f.id, calendar: c.id, on: e.target.checked }, e.target.checked ? `‘${c.name}’ 구독을 시작했습니다` : `‘${c.name}’ 구독을 끊었습니다`)} />
          <b>{c.name}</b><small>{LEVEL[c.level]}</small>{c.fresh && <em>새로 공개</em>}</label>
        {c.sub && <button className="cp" aria-label={`${c.name} 색 바꾸기`} aria-expanded={pick} style={css({ '--c': c.sub.color })} onClick={() => setPick(!pick)} />}
      </div>
      {pick && c.sub && <Colors value={c.sub.color} onPick={(color) => void setSub(f, c, { color })} />}
    </>
  );
}

function FriendCard({ f }: { f: Friend }) {
  const sharing = useApp((s) => s.sharing)!, cats = useApp((s) => s.categories);
  const [name, setName] = useState(f.name);
  useEffect(() => setName(f.name), [f.name]);
  const remove = (message: string) => void shareChange({ cmd: 'remove_friend', id: f.id }, message);
  const code = <p className="code" aria-label={`확인 번호 ${[...f.code].join(' ')}`}>{f.code}</p>;
  if (f.state === 'check') {
    return (
      <section className="pc ask">
        <h4>{f.asked ? `${f.name} 님의 친구 요청` : `${f.name} 님에게 보낸 요청`}</h4>
        <p className="sm">{f.asked && `${f.addr.split(':')[0]}에서 ${ago(f.asked_at)}. `}{f.name} 님의 화면에도 같은 번호가 있나요?</p>
        {code}
        <div className="w">
          <button className="btn k" onClick={() => void shareChange({ cmd: 'confirm', id: f.id }, f.asked ? undefined : `${f.name} 님도 확인하면 이어집니다`)}>번호가 같습니다</button>
          <button className="btn o" onClick={() => remove(f.asked ? '거절했습니다' : '요청을 취소했습니다')}>{f.asked ? '거절' : '취소'}</button>
        </div>
      </section>
    );
  }
  const seen = cats.filter((c) => canSee(sharing, f, c.id)), some = cats.filter((c) => sharing.open[c.id]?.who === 'some');
  return (
    <section className="pc">
      <div className="ph">
        <input className="in" aria-label="친구 이름" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => (name.trim() ? name !== f.name && void shareChange({ cmd: 'rename_friend', id: f.id, name }) : setName(f.name))} />
        {f.state === 'ended' ? <button className="btn" onClick={() => remove('지웠습니다')}>목록에서 지우기</button>
          : <Sure label={`${f.name} 친구 끊기`} confirm="친구와 구독 끊기" onSure={() => remove('친구를 끊었습니다')}>친구 끊기</Sure>}
      </div>
      {f.state === 'ended' ? <p className="sm">상대가 친구를 끊어 받은 일정을 지웠습니다</p> : f.state === 'wait' ? <><p className="sm">{f.name} 님이 번호를 확인하면 이어집니다</p>{code}</> : (
        <>
          <h5>구독할 캘린더 {f.synced_at && <small>{ago(f.synced_at)} 확인</small>}</h5>
          <div className="cr all"><label><input type="checkbox" className="ck" checked={f.every} onChange={(e) => void shareChange({ cmd: 'subscribe_all', friend: f.id, on: e.target.checked }, e.target.checked ? `${f.name} 님의 캘린더를 모두 구독합니다` : '이제 새로 공개하는 캘린더는 직접 고릅니다')} />
            <b>모두 구독</b><small>새로 공개하는 것도 자동으로</small></label></div>
          {f.calendars.length ? <div>{f.calendars.map((c) => <CalendarRow key={c.id} f={f} c={c} />)}</div> : <p className="sm">{f.synced_at ? '공개된 캘린더가 없습니다' : '아직 받지 못했습니다. 친구의 앱에서 접속 허용이 켜져 있어야 합니다'}</p>}
          <h5>내가 공개한 캘린더</h5>
          {some.length > 0 && (
            <div className="chips">
              {some.map((c) => {
                const can = f.grants.includes(c.id);
                return <button key={c.id} type="button" aria-pressed={can} onClick={() => void shareChange({ cmd: 'grant', friend: f.id, category: c.id, on: !can })}><i className="dot" style={css({ '--ec': c.color })} />{c.name}</button>;
              })}
            </div>
          )}
          <p className="sm">{seen.length ? `${seen.map((c) => c.name).join(', ')} 공개 중. ${f.seen_at ? `${ago(f.seen_at)} 받아 감` : '아직 받아 가지 않음'}` : '없습니다. 카테고리 설정에서 공개할 수 있습니다'}</p>
        </>
      )}
      {f.error && <p className="err">{f.error}</p>}
    </section>
  );
}

function AskName({ run, onClose, onName }: { run: ((as: string) => void) | null; onClose: () => void; onName: (name: string) => void }) {
  const [text, setText] = useState(''), box = useRef<HTMLInputElement>(null);
  // 창이 열린 뒤에 옮겨야 닫기 단추로 가지 않는다
  useEffect(() => { if (run) box.current?.focus(); }, [run]);
  return (
    <Modal open={!!run} label="내 이름 정하기" onClose={onClose}>
      <div className="dh2"><h2>내 이름을 먼저 정해 주세요</h2><button className="ib" aria-label="닫기" onClick={onClose}><Icon name="x" /></button></div>
      <form className="nm" onSubmit={(e) => { e.preventDefault(); const as = text.trim(); if (!as) return; onName(as); onClose(); run?.(as); }}>
        <p>이름이 있어야 친구를 추가할 수 있습니다. 친구의 화면에 이 이름이 보입니다.</p>
        <input ref={box} className="in" aria-label="내 이름" placeholder="예: 홍길동" value={text} maxLength={40} onChange={(e) => setText(e.target.value)} />
        <div className="w"><button className="btn k" disabled={!text.trim()}>저장하고 계속</button><button type="button" className="btn" onClick={onClose}>취소</button></div>
      </form>
    </Modal>
  );
}

export function ShareTab() {
  const sharing = useApp((s) => s.sharing), here = useApp((s) => s.tab === 'share');
  const [name, setName] = useState(sharing?.name ?? ''), [port, setPort] = useState(String(sharing?.port ?? DEFAULT_PORT));
  const [addr, setAddr] = useState(''), [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<((as: string) => void) | null>(null);
  // 이 화면을 보고 나가면 새로 공개된 것이라는 표시를 지운다
  useEffect(() => (here ? () => void shareChange({ cmd: 'seen' }) : undefined), [here]);
  if (!sharing) return <p className="sm">공유 기능을 시작하지 못했습니다. 앱을 다시 실행해 보세요.</p>;
  const setup = async (on = sharing.on, as = name) => {
    if (as.trim() === sharing.name && +port === sharing.port && on === sharing.on) return true;
    return (await shareChange({ cmd: 'setup', on, port: Math.min(65535, +port || DEFAULT_PORT), name: as })) !== undefined;
  };
  /** 친구에게 보일 이름이 있어야 할 수 있는 일. 없으면 먼저 묻고 이어서 한다 */
  const named = (run: (as: string) => void) => (name.trim() ? run(name) : setAsk(() => run));
  const request = async (as: string) => {
    setBusy(true);
    if (await setup(sharing.on, as) && (await shareChange({ cmd: 'request', addr })) !== undefined) setAddr('');
    setBusy(false);
  };
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => say('주소를 복사했습니다'), () => say('복사하지 못했습니다'));
  const mine = sharing.addr && `${sharing.addr}:${sharing.port}`;
  return (
    <div className="shr">
      <div><span className="lab">친구에게 보일 내 이름</span><div className="me"><input className="in" aria-label="친구에게 보일 내 이름" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => void setup()} />
      <label className="chk"><input type="checkbox" className="ck" checked={sharing.on} onChange={(e) => { const on = e.target.checked; if (on) named((as) => void setup(true, as)); else void setup(false); }} />친구가 내 PC에 접속하도록 허용</label></div></div>
      {sharing.trouble && <p className="err" role="alert">{sharing.trouble}</p>}
      {sharing.on && !sharing.trouble && (
        <>
          <p className="sm">{mine ? '이 주소를 친구에게 알려 주세요. Windows가 물으면 접근을 허용하세요.' : '네트워크에 연결되어 있지 않습니다'}</p>
        </>
      )}
      {sharing.on && <div className="w my">{mine && !sharing.trouble && <><b>{mine}</b><button className="btn o" onClick={() => copy(mine)}>주소 복사</button><span className="sp" /></>}<span className="sm">포트</span><input className="in" aria-label="포트" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} onBlur={() => void setup()} /></div>}

      <h3>친구</h3>
      <form className="w" onSubmit={(e) => { e.preventDefault(); named((as) => void request(as)); }}>
        <input className="in" style={{ flex: 1 }} aria-label="친구의 주소" placeholder="친구의 주소. 예: 192.168.0.10:47810" value={addr} autoComplete="off" onChange={(e) => setAddr(e.target.value)} />
        <button className="btn k" disabled={busy || !addr.trim()}>{busy ? '연결하는 중' : '친구 요청'}</button>
      </form>
      {sharing.friends.map((f) => <FriendCard key={f.id} f={f} />)}
      <AskName run={ask} onClose={() => setAsk(null)} onName={setName} />
    </div>
  );
}
