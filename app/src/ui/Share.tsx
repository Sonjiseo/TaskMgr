import { useEffect, useState } from 'react';
import { on } from '../lib/color';
import type { Level, Sharing, Source, Viewer } from '../lib/types';
import { say, setSource, shareChange, useApp } from '../state';
import { Select } from './fields';
import { Colors, Icon, Sure } from './parts';

const css = (v: Record<string, string>) => v as React.CSSProperties;
const DEFAULT_PORT = 47810;

export function ago(at: number | null): string {
  if (!at) return '';
  const m = Math.floor((Date.now() / 1000 - at) / 60);
  return m < 2 ? '방금' : m < 60 ? `${m}분 전` : m < 1440 ? `${Math.floor(m / 60)}시간 전` : `${Math.floor(m / 1440)}일 전`;
}
const stateText = (s: Source) =>
  s.state === 'waiting' ? '승인을 기다리는 중' : s.state === 'ended' ? '공유가 끝났습니다' : s.error ? `연결 안 됨, ${ago(s.synced_at)} 내용` : ago(s.synced_at);

/** 왼쪽의 동료 목록 */
export function Peers() {
  const sharing = useApp((s) => s.sharing);
  const open = () => useApp.setState({ tab: 'share' });
  if (!sharing) return null;
  const asks = sharing.viewers.filter((v) => !v.active).length;
  return (
    <>
      <div className="sec"><h2>동료</h2><button className="ib" aria-label="동료 추가와 공유 설정" onClick={open}><Icon name="plus" size={18} /></button></div>
      {asks > 0 && <button className="row asks" onClick={open}><Icon name="people" size={18} />구독 요청 {asks}개</button>}
      {sharing.sources.map((s) => (
        <div className="row peer" key={s.id}>
          <label><input type="checkbox" className="ck" checked={s.visible} style={css({ '--c': s.color, '--on': on(s.color) })} onChange={(e) => void setSource(s, { visible: e.target.checked })} /><span>{s.name}<small>{stateText(s)}</small></span></label>
          <button className="ib" aria-label={`${s.name} 설정`} onClick={open}><Icon name="dots" size={18} /></button>
        </div>
      ))}
      {!sharing.sources.length && !asks && <p className="sm" style={{ padding: '0 6px' }}>동료의 일정을 함께 볼 수 있습니다</p>}
    </>
  );
}

const LEVELS: { value: Level | ''; name: string }[] = [{ value: '', name: '공유 안 함' }, { value: 'busy', name: '시간만' }, { value: 'title', name: '제목과 시간' }, { value: 'full', name: '전체' }];

/** 카테고리마다 어디까지 보여줄지 고른다. */
function Grants({ v, done }: { v: Viewer; done: () => void }) {
  const cats = useApp((s) => s.categories);
  const [g, setG] = useState(v.grants);
  const none = !cats.some((c) => g[c.id]);
  const save = async () => {
    const grants = Object.fromEntries(Object.entries(g).filter(([id, l]) => l && cats.some((c) => c.id === id)));
    if ((await shareChange({ cmd: 'allow', id: v.id, grants }, v.active ? '공개 범위를 바꿨습니다' : `${v.name} 님에게 공유를 시작했습니다`)) !== undefined) done();
  };
  return (
    <div className="gr">
      {cats.map((c) => (
        <div key={c.id}><i className="dot" style={css({ '--ec': c.color })} /><span>{c.name}</span>
          <Select label={`${c.name} 공개 범위`} value={g[c.id] ?? ''} options={LEVELS} onPick={(l) => setG(Object.fromEntries(Object.entries({ ...g, [c.id]: l }).filter(([, x]) => x)) as Record<string, Level>)} />
        </div>
      ))}
      <p className="sm">전체는 장소, 본문, 이미지까지 보냅니다. 할 일과, ‘공유하지 않음’으로 표시한 일정은 보내지 않습니다.</p>
      <div className="w">
        <button className="btn k" disabled={none} onClick={() => void save()}>{v.active ? '저장' : '승인'}</button>
        {v.active ? <button className="btn" onClick={done}>취소</button> : <button className="btn o" onClick={() => void shareChange({ cmd: 'remove_viewer', id: v.id }, '거절했습니다')}>거절</button>}
      </div>
    </div>
  );
}

function ViewerRow({ v, sharing }: { v: Viewer; sharing: Sharing }) {
  const [open, setOpen] = useState(false);
  const cats = useApp((s) => s.categories);
  const ip = v.addr.split(':')[0], back = !v.addr.endsWith(':0') && !sharing.sources.some((s) => s.addr === v.addr);
  const given = cats.filter((c) => v.grants[c.id]).map((c) => `${c.name} ${LEVELS.find((l) => l.value === v.grants[c.id])!.name}`);
  if (!v.active) {
    return (
      <section className="pc ask">
        <h4>{v.name} 님의 구독 요청</h4>
        <p className="sm">{ip}에서 {ago(v.asked_at)}. 이 번호가 상대 화면의 번호와 같은지 메신저나 전화로 확인하세요.</p>
        <p className="code" aria-label={`확인 번호 ${[...v.code].join(' ')}`}>{v.code}</p>
        <Grants v={v} done={() => {}} />
      </section>
    );
  }
  return (
    <section className="pc">
      <div className="ph"><h4>{v.name}</h4>
        {back && <button className="btn" onClick={() => void shareChange({ cmd: 'request', addr: v.addr }, '구독을 요청했습니다')}>나도 구독</button>}
        {!open && <button className="btn" onClick={() => setOpen(true)}>공개 범위</button>}
        <Sure label={`${v.name} 공유 끝내기`} confirm="공유 끝내기" onSure={() => void shareChange({ cmd: 'remove_viewer', id: v.id }, '공유를 끝냈습니다')}>끝내기</Sure>
      </div>
      {open ? <Grants v={v} done={() => setOpen(false)} /> : <p className="sm">{given.join(', ') || '공유하는 카테고리가 없습니다'}. {v.seen_at ? `마지막 접속 ${ago(v.seen_at)}` : '아직 받아 가지 않았습니다'}</p>}
    </section>
  );
}

function SourceRow({ s }: { s: Source }) {
  const [name, setName] = useState(s.name), [pick, setPick] = useState(false);
  useEffect(() => setName(s.name), [s.name]);
  return (
    <section className="pc">
      <div className="ph">
        <button className="cp" aria-label={`${s.name} 색 바꾸기`} aria-expanded={pick} style={css({ '--c': s.color })} onClick={() => setPick(!pick)} />
        <input className="in" aria-label="동료 이름" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => (name.trim() ? name !== s.name && void setSource(s, { name }) : setName(s.name))} />
        <Sure label={`${s.name} 삭제`} confirm="받은 일정까지 삭제" onSure={() => void shareChange({ cmd: 'remove_source', id: s.id }, '삭제했습니다')}>삭제</Sure>
      </div>
      {pick && <Colors value={s.color} onPick={(color) => void setSource(s, { color })} />}
      {s.state === 'waiting' ? <><p className="sm">상대가 승인하면 일정이 보입니다. 상대 화면에 나온 번호가 이 번호와 같아야 합니다.</p><p className="code" aria-label={`확인 번호 ${[...s.code].join(' ')}`}>{s.code}</p></>
        : <p className="sm">{s.state === 'ended' ? '상대가 요청을 거절했거나 공유를 끝냈습니다. 받은 일정은 지웠습니다' : `일정 ${s.count}개, ${ago(s.synced_at)}에 받음`}</p>}
      {s.error && <p className="err">{s.error}</p>}
    </section>
  );
}

export function ShareTab() {
  const sharing = useApp((s) => s.sharing);
  const [name, setName] = useState(sharing?.name ?? ''), [port, setPort] = useState(String(sharing?.port ?? DEFAULT_PORT));
  const [addr, setAddr] = useState(''), [busy, setBusy] = useState(false);
  if (!sharing) return <p className="sm">공유 기능을 시작하지 못했습니다. 앱을 다시 실행해 보세요.</p>;
  const setup = async (on = sharing.on) => {
    if (name.trim() === sharing.name && +port === sharing.port && on === sharing.on) return true;
    return (await shareChange({ cmd: 'setup', on, port: Math.min(65535, +port || DEFAULT_PORT), name })) !== undefined;
  };
  const request = async () => {
    setBusy(true);
    if (await setup() && (await shareChange({ cmd: 'request', addr }, '요청했습니다. 상대가 승인하면 일정이 보입니다')) !== undefined) setAddr('');
    setBusy(false);
  };
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => say('주소를 복사했습니다'), () => say('복사하지 못했습니다'));
  const mine = [sharing.host, ...sharing.addrs].filter(Boolean).map((a) => (sharing.port === DEFAULT_PORT ? a : `${a}:${sharing.port}`));
  return (
    <div className="shr">
      <div><span className="lab">동료에게 보일 내 이름</span><input className="in" aria-label="동료에게 보일 내 이름" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => void setup()} /></div>

      <h3>동료의 일정 보기</h3>
      <form className="w" onSubmit={(e) => { e.preventDefault(); void request(); }}>
        <input className="in" style={{ flex: 1 }} aria-label="동료의 PC 이름이나 IP" placeholder="PC 이름이나 IP" value={addr} autoComplete="off" onChange={(e) => setAddr(e.target.value)} />
        <button className="btn k" disabled={busy || !addr.trim() || !name.trim()}>{busy ? '연결하는 중' : '구독 요청'}</button>
      </form>
      {sharing.sources.map((s) => <SourceRow key={s.id} s={s} />)}

      <h3>내 일정 공유</h3>
      <label className="chk"><input type="checkbox" className="ck" checked={sharing.on} onChange={(e) => void setup(e.target.checked)} />동료의 구독 요청 받기</label>
      {sharing.trouble && <p className="err" role="alert">{sharing.trouble}</p>}
      {sharing.on && !sharing.trouble && (
        <>
          <p className="sm">동료에게 아래 주소 가운데 하나를 알려 주세요. Windows가 네트워크 접근을 물으면 허용해야 합니다.</p>
          <div className="w">{mine.map((a) => <button key={a} className="btn o" title="복사" onClick={() => copy(a)}>{a}</button>)}</div>
        </>
      )}
      {sharing.on && <div className="po"><span className="sm">포트</span><input className="in" aria-label="포트" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} onBlur={() => void setup()} /></div>}
      {sharing.viewers.map((v) => <ViewerRow key={v.id} v={v} sharing={sharing} />)}
      {sharing.on && !sharing.viewers.length && <p className="sm">아직 요청이 없습니다.</p>}
      <p className="sm">공유를 끝내면 상대 PC가 다음에 접속할 때 받은 일정이 지워집니다. 그 전에는 상대가 받은 내용을 계속 볼 수 있습니다.</p>
    </div>
  );
}
