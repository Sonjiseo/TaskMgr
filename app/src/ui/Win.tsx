import { getCurrentWindow } from '@tauri-apps/api/window';
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { inApp } from '../lib/api';
import { useApp } from '../state';

/** 제목 표시줄을 따로 두지 않고 앱의 맨 윗줄을 함께 쓴다. 브라우저에서 시험할 때는 `localStorage.unibody`로 켠다 */
export const unibody = inApp || (import.meta.env.DEV && localStorage.getItem('unibody') === 'true');
if (unibody) document.documentElement.classList.add('uni');

/** 대화상자가 열려 있으면 바깥은 누를 수 없으므로 맨 위 대화상자를 돌려준다. */
export function useTop(): Element {
  useApp((s) => [s.tab, s.editing, s.asking, s.noting, s.reporting, s.finding, s.help].map(Boolean).join());
  const [host, setHost] = useState<Element>(document.body);
  useLayoutEffect(() => {
    const top = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
    if (top !== host) setHost(top);
  });
  return host;
}

const SHAPES = { min: 'M1 5.500h9', max: 'M1.500 1.500h8v8h-8z', restore: 'M1.500 3.500h6v6h-6zM3.500 3.500v-2h6v6h-2', close: 'M1.500 1.500l8 8M9.500 1.500l-8 8' };
const Shape = ({ name }: { name: keyof typeof SHAPES }) => <svg width="11" height="11" viewBox="0 0 11 11" fill="none" stroke="currentColor" aria-hidden="true"><path d={SHAPES[name]} /></svg>;

/** 최소화, 최대화, 닫기. 대화상자 위에서도 창을 옮기고 닫을 수 있게 맨 위 층에 띄운다. */
export function WindowButtons() {
  const host = useTop();
  const ref = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useLayoutEffect(() => { ref.current?.showPopover(); }, [host]);
  useLayoutEffect(() => {
    if (!inApp) return;
    const look = () => void getCurrentWindow().isMaximized().then(setFull);
    look();
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, []);
  if (!unibody) return null;
  const run = (what: 'minimize' | 'toggleMaximize' | 'close') => () => { if (inApp) void getCurrentWindow()[what](); };
  return createPortal(
    <div ref={ref} popover="manual" className={`win${host === document.body ? '' : ' over'}`} data-tauri-drag-region="deep">
      <button type="button" tabIndex={-1} aria-label="최소화" onClick={run('minimize')}><Shape name="min" /></button>
      <button type="button" tabIndex={-1} aria-label={full ? '이전 크기로' : '최대화'} onClick={run('toggleMaximize')}><Shape name={full ? 'restore' : 'max'} /></button>
      <button type="button" tabIndex={-1} aria-label="창 닫기" className="cl" onClick={run('close')}><Shape name="close" /></button>
    </div>, host);
}
