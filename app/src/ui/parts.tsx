import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { on, PALETTE } from '../lib/color';
import { animate, SPRING } from '../motion';

const PATHS = {
  left: 'M15 5l-7 7 7 7', right: 'M9 5l7 7-7 7', plus: 'M12 5v14M5 12h14', x: 'M6 6l12 12M18 6L6 18', menu: 'M4 7h16M4 12h16M4 17h16',
  set: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4', clock: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2',
  off: 'M4 4l16 16M9 5.500a6 6 0 0 1 8.500 4.500 4.300 4.300 0 0 1 3 6.300M6.500 9.500A4.700 4.700 0 0 0 7.500 19H16', pin: 'M12 21s6-6 6-11a6 6 0 0 0-12 0c0 5 6 11 6 11zM12 8a2 2 0 1 0 0 4 2 2 0 0 0 0-4z', repeat: 'M5 11a6 6 0 0 1 6-5h7l-3-3M19 13a6 6 0 0 1-6 5H6l3 3',
  al: 'M4 6h16M4 12h10M4 18h13', ac: 'M4 6h16M7 12h10M5.500 18h13', ar: 'M4 6h16M10 12h10M7 18h13',
  ul: 'M9 6h11M9 12h11M9 18h11M4.500 6h.01M4.500 12h.01M4.500 18h.01', ol: 'M10 6h10M10 12h10M10 18h10M4 4.500l1.500-.5v5M4 15h2.500L4 19h2.500', todo: 'M11 7h9M11 17h9M3.500 7l1.500 1.500L8 5.500M3.500 17l1.500 1.500 3-3',
  quote: 'M5 7h5v5c0 3-1.500 4.500-4 5M14 7h5v5c0 3-1.500 4.500-4 5', code: 'M8 7l-5 5 5 5M16 7l5 5-5 5', uml: 'M4 4h7v5H4zM13 15h7v5h-7zM7.500 9v8.500H13', table: 'M4 5h16v14H4zM4 10h16M4 14.500h16M10 5v14',
  link: 'M10 14a4 4 0 0 0 6 .5l3-3a4 4 0 0 0-5.700-5.700L12 7M14 10a4 4 0 0 0-6-.5l-3 3a4 4 0 0 0 5.700 5.700L12 17', erase: 'M9 19h11M6.500 14.500l8-9 5 4.500-7 8.500H9z',
  img: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M9 9h.01',
  find: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM16 16l4 4', tick: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM8.500 12l2.500 2.500 4.500-5', bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.500 2h-15zM10 21h4',
  people: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM3 20v-1a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v1M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500a5 5 0 0 1 3 4.500v1',
  note: 'M6 4h12v16H6zM9 9h6M9 13h6', sum: 'M5 20V10M12 20V4M19 20v-7', print: 'M7 9V4h10v5M7 17H4V9h16v8h-3M7 14h10v6H7z',
  side: 'M4 5h16v14H4zM9.500 5v14',
  dots: 'M6 12h.01M12 12h.01M18 12h.01', bin: 'M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13M10.500 11v5M13.500 11v5', up: 'M6 14l6-6 6 6', down: 'M6 10l6 6 6-6',
};
export type IconName = keyof typeof PATHS;
export const Icon = ({ name, size = 20 }: { name: IconName; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === 'dots' ? 3 : 1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={PATHS[name]} />
  </svg>
);

/** 선택 표시가 이전 위치에서 미끄러져 온다. `selector`에 맞는 자식이 선택된 항목이다. */
export function useThumb(selector: string) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef<Record<string, string>>(undefined);
  useLayoutEffect(() => {
    const target = box.current?.querySelector<HTMLElement>(selector);
    const thumb = box.current?.querySelector<HTMLElement>('.th');
    if (!target || !thumb) return;
    const place = (slide: boolean) => {
      const now = { left: `${target.offsetLeft}px`, top: `${target.offsetTop}px`, width: `${target.offsetWidth}px`, height: `${target.offsetHeight}px` };
      const old = was.current;
      Object.assign(thumb.style, now);
      if (slide && old && (old.left !== now.left || old.top !== now.top)) animate(thumb, [old, now], { duration: 340, easing: 'cubic-bezier(.3,1.2,.4,1)' });
      was.current = now;
    };
    place(true);
    // 글꼴을 읽거나 창 크기가 바뀌면 자리만 맞춘다
    const watch = new ResizeObserver(() => place(false));
    watch.observe(target);
    return () => watch.disconnect();
  });
  return box;
}

export function Seg<T extends string | number | boolean>({ label, value, options, onPick }: {
  label: string; value: T; options: [T, string][]; onPick: (v: T, e: React.MouseEvent) => void;
}) {
  const box = useThumb('[aria-pressed=true]');
  return (
    <div className="seg" role="group" aria-label={label} ref={box}>
      <i className="th" />
      {options.map(([v, name]) => (
        <button key={String(v)} type="button" aria-pressed={v === value} onClick={(e) => onPick(v, e)}>{name}</button>
      ))}
    </div>
  );
}

/** `own`: 고르지 않았을 때 쓰는 테마의 색 */
export function Colors({ value, onPick, own }: { value: string; onPick: (c: string) => void; own?: string }) {
  // 색 고르기 창에서 끄는 동안 계속 불리므로 멈춘 뒤에 한 번만 반영한다
  const wait = useRef(0);
  return (
    <div className="sw">
      {own && <button type="button" className="own" aria-label="테마 기본 색" title="테마 기본 색" aria-pressed={!value} style={{ '--c': own, '--on': on(own) } as React.CSSProperties} onClick={() => onPick('')}>기본</button>}
      {PALETTE.map((c) => (
        <button key={c} type="button" aria-label={`색 ${c}`} aria-pressed={c === value} style={{ '--c': c, '--on': on(c) } as React.CSSProperties} onClick={() => onPick(c)} />
      ))}
      <label title="직접 고르기">
        <input type="color" aria-label="색 직접 고르기" key={value} defaultValue={value || own} onChange={(e) => {
          const c = e.target.value;
          clearTimeout(wait.current);
          wait.current = window.setTimeout(() => onPick(c), 250);
        }} />
      </label>
    </div>
  );
}

/** 닫힌 뒤에도 사라지는 동안 마지막 내용을 보여준다. */
export function useLast<T>(value: T | null): T | null {
  const last = useRef(value);
  if (value !== null) last.current = value;
  return last.current;
}

export function Modal({ open, label, className, onClose, children }: {
  open: boolean; label: string; className?: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const press = useRef(false);
  useLayoutEffect(() => {
    const d = ref.current!;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  const outside = (e: React.PointerEvent | React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return e.target === ref.current && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  return (
    <dialog ref={ref} aria-label={label} className={className} onCancel={(e) => { if (e.target !== ref.current) return; e.preventDefault(); onClose(); }}
      // 크롬은 Esc를 두 번 누르면 cancel 없이 닫는다. 이벤트는 늦게 오므로 그사이 다시 열렸으면 닫지 않는다
      onClose={(e) => e.target === ref.current && open && !ref.current!.open && onClose()}
      onPointerDown={(e) => (press.current = outside(e))} onClick={(e) => press.current && outside(e) && onClose()}>
      {children}
    </dialog>
  );
}

/** 되돌릴 수 없는 일은 한 번 더 눌러야 실행된다. */
export function Sure({ children, confirm, onSure, className = 'btn', label }: {
  children: ReactNode; confirm: string; onSure: () => void; className?: string; label?: string;
}) {
  const [armed, arm] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!armed) return;
    animate(ref.current, [{ scale: 0.9 }, { scale: 1 }], { duration: 340, easing: SPRING });
    const t = setTimeout(() => arm(false), 3500);
    return () => clearTimeout(t);
  }, [armed]);
  return (
    <button ref={ref} type="button" className={armed ? 'btn k' : className} aria-label={armed ? undefined : label} onClick={() => (armed ? (arm(false), onSure()) : arm(true))}>
      {armed ? confirm : children}
    </button>
  );
}

/** 왼쪽 목록의 접을 수 있는 묶음. 접은 상태는 다음에 켤 때도 남는다. `keep`은 접어도 보인다 */
export function Fold({ id, name, count, action, keep, children }: { id: string; name: string; count: number; action: ReactNode; keep?: ReactNode; children: ReactNode }) {
  const key = `fold:${id}`;
  const [shut, setShut] = useState(() => localStorage.getItem(key) === 'true');
  const flip = () => { localStorage.setItem(key, String(!shut)); setShut(!shut); };
  return (
    <section className={`fold${shut ? ' shut' : ''}`} aria-label={name}>
      <div className="sec">
        <h2><button aria-expanded={!shut} aria-controls={`fold-${id}`} onClick={flip}><Icon name="down" size={16} />{name}{shut && count > 0 && <small>{count}</small>}</button></h2>
        {action}
      </div>
      {keep}
      <div className="fbody" id={`fold-${id}`} inert={shut}><div>{children}</div></div>
    </section>
  );
}
