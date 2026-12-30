import { useEffect, useRef, useState } from 'react';
import { updateHolidays } from '../lib/api';
import { dayLabel, dayOf, isDay, today, type Day } from '../lib/dates';
import { FIRST_YEAR, holidaysIn, LAST_YEAR, type Origin } from '../lib/holidays';
import { change, refresh, saveSettings, say, useApp } from '../state';
import { DateField } from './fields';
import { Icon } from './parts';

const TAG: Record<Origin, string> = { law: '', web: '받아 옴', mine: '직접 추가', off: '숨김' };

/** 엑셀에서 저장한 파일은 UTF-8이 아닐 때가 많다 */
async function textOf(file: File) {
  const bytes = await file.arrayBuffer();
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('euc-kr').decode(bytes);
  }
}

export function HolidayTab() {
  const s = useApp((a) => a.settings), h = useApp((a) => a.holidays);
  const [year, setYear] = useState(() => +today().slice(0, 4));
  const [from, setFrom] = useState(s.holiday_from), [busy, setBusy] = useState(false);
  const [day, setDay] = useState<Day>(''), [name, setName] = useState('');
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => setFrom(s.holiday_from), [s.holiday_from]);
  const { at, failed, from: got } = h.fetched;
  const seen = at && dayLabel(dayOf(new Date(at * 1000 + 9 * 36e5).toISOString()));
  const state = !s.holiday_auto ? '앱에 든 공휴일만 씁니다' : failed ? `연결되지 않아 ${at ? `${seen}에 받은 내용` : '앱에 든 공휴일'}을 씁니다` : at ? `${seen} ${got}에서 확인` : '아직 확인하지 않음';

  const check = async () => {
    setBusy(true);
    try {
      say((await updateHolidays()) ? '공휴일을 확인했습니다' : '연결되지 않아 가진 공휴일을 씁니다');
      await refresh();
    } catch (e) {
      say(String(e));
    }
    setBusy(false);
  };
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isDay(day) || !name.trim()) return;
    await change({ cmd: 'set_holiday', day, name }, `${dayLabel(day)}을 공휴일로 추가했습니다`);
    setYear(+day.slice(0, 4));
    setDay('');
    setName('');
  };
  const load = async (f?: File) => {
    if (f) await change<number>({ cmd: 'import_holidays', text: await textOf(f) }, '파일의 공휴일을 추가했습니다');
  };
  return (
    <div className="hol">
      <div className="fl">
        <label className="chk"><input type="checkbox" className="ck" checked={s.holidays} onChange={(e) => saveSettings({ holidays: e.target.checked })} />달력에 공휴일 표시</label>
        <label className="chk"><input type="checkbox" className="ck" checked={s.holiday_auto} onChange={(e) => saveSettings({ holiday_auto: e.target.checked })} />임시공휴일 자동으로 받기
          {s.holiday_auto && <button className="btn" disabled={busy} title="지금 확인" onClick={(e) => { e.preventDefault(); void check(); }}>{busy ? '확인하는 중' : '지금 확인'}</button>}</label>
        <span className="sm" role="status">{state}</span>
        {s.holiday_auto && (
          <div><label className="lab" htmlFor="hol-from">먼저 확인할 사내 주소나 파일 (선택)</label>
            <input id="hol-from" className="in" value={from} placeholder="https://… 또는 \\서버\공휴일.csv" autoComplete="off" spellCheck={false} onChange={(e) => setFrom(e.target.value)} onBlur={() => from.trim() !== s.holiday_from && saveSettings({ holiday_from: from.trim() })} /></div>
        )}
      </div>
      <div>
        <div className="yr">
          <button className="ib" aria-label="이전 해" disabled={year <= FIRST_YEAR} onClick={() => setYear(year - 1)}><Icon name="left" size={18} /></button>
          <b>{year}년</b>
          <button className="ib" aria-label="다음 해" disabled={year >= LAST_YEAR} onClick={() => setYear(year + 1)}><Icon name="right" size={18} /></button>
          <span className="sp" />
          <button className="btn" onClick={() => file.current!.click()} title="ICS, JSON, CSV">파일 가져오기</button>
          <input ref={file} type="file" accept=".ics,.json,.csv,.txt" hidden aria-label="공휴일 파일" onChange={(e) => { void load(e.target.files?.[0]); e.target.value = ''; }} />
        </div>
        <form className="w ha" onSubmit={(e) => void add(e)}>
          <DateField label="공휴일 날짜" empty="날짜" value={day} onChange={setDay} />
          <input className="in" aria-label="공휴일 이름" placeholder="이름 (예: 창립기념일)" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn o" disabled={!isDay(day) || !name.trim()}>추가</button>
        </form>
        <div className="hl">
          {holidaysIn(h, year).map((x) => (
            <div key={x.day} className={x.origin === 'off' ? 'off' : undefined}>
              <span>{dayLabel(x.day)}</span><b>{x.name}</b>{TAG[x.origin] && <small>{TAG[x.origin]}</small>}
              {x.origin === 'law' || x.origin === 'web'
                ? <button className="btn" aria-label={`${x.name} 숨기기`} onClick={() => void change({ cmd: 'set_holiday', day: x.day, name: '' })}>숨기기</button>
                : <button className="btn" aria-label={`${x.name} ${x.origin === 'off' ? '되살리기' : '삭제'}`} onClick={() => void change({ cmd: 'set_holiday', day: x.day, name: null })}>{x.origin === 'off' ? '되살리기' : '삭제'}</button>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
