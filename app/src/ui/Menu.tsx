import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { keyOf } from '../lib/layout';
import { categoryOf, closePop, copyShared, deleteEvent, dismissPop, duplicate, edit, finishTask, inputOf, note, openTask, removeTask, saveTask, setView, taskEvent, updateEvent, useApp, type Rect } from '../state';
import type { Occurrence } from '../lib/types';
import { slotAt, startPress } from './drag';

interface Open { x: number; y: number; event?: Occurrence; at?: Element }
const point = ({ x, y }: Open): Rect => ({ left: x, right: x, top: y, bottom: y });

/** 오른쪽 버튼이나 Shift+F10으로 여는 메뉴. 글을 쓰는 곳에서는 붙여넣기가 있는 기본 메뉴를 그대로 둔다. */
export function Menu() {
  const [open, setOpen] = useState<Open | null>(null);
  const categories = useApp((s) => s.categories);
  const ref = useRef<HTMLDivElement>(null), back = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const menu = (e: MouseEvent) => {
      const at = e.target as Element;
      if (at.closest('input,textarea,[contenteditable=true]') || !getSelection()?.isCollapsed) return;
      e.preventDefault();
      if (at.closest('dialog,.pop,.mnu')) return;
      const { events, tasks } = useApp.getState();
      const ev = at.closest<HTMLElement>('#cal [data-k]'), row = at.closest<HTMLElement>('[data-task]');
      const task = row && tasks.find((t) => t.id === row.dataset.task);
      const event = ev ? events.find((o) => keyOf(o) === ev.dataset.k) : task ? taskEvent(task) : undefined;
      const blank = !event && !at.closest('button') && slotAt(at, e.clientY);
      dismissPop();
      if (!event && !blank) return setOpen(null);
      // 자판으로 열면 좌표가 없을 수 있다
      const r = (ev ?? row ?? at).getBoundingClientRect(), mouse = e.clientX || e.clientY;
      back.current = document.activeElement as HTMLElement;
      setOpen({ x: mouse ? e.clientX : r.left + 12, y: mouse ? e.clientY : r.top + 12, event, at });
    };
    document.addEventListener('contextmenu', menu);
    return () => document.removeEventListener('contextmenu', menu);
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!open || !el) return;
    el.showPopover();
    el.style.left = `${Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, open.x))}px`;
    el.style.top = `${Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, open.y))}px`;
    el.querySelector<HTMLElement>('[role=menuitem]')!.focus();
    const away = (e: Event) => { if (!(e.target instanceof Node && el.contains(e.target))) setOpen(null); };
    const all = ['pointerdown', 'scroll', 'blur', 'resize'] as const;
    all.forEach((t) => window.addEventListener(t, away, true));
    return () => all.forEach((t) => window.removeEventListener(t, away, true));
  }, [open]);
  if (!open) return null;
  const { event: o } = open, t = o?.task;
  const run = (f: () => void) => () => { setOpen(null); f(); };
  const item = (name: string, f: () => void, key?: string) => <button type="button" role="menuitem" tabIndex={-1} onClick={run(f)}>{name}{key && <kbd>{key}</kbd>}</button>;
  const paint = (id: string) => (t ? void saveTask({ ...t, category_id: id }, '카테고리를 바꿨습니다') : updateEvent(o!, { ...inputOf(o!), category_id: id }, '카테고리를 바꿨습니다'));
  const key = (e: React.KeyboardEvent) => {
    const list = [...ref.current!.querySelectorAll<HTMLElement>('[role^=menuitem]')], i = list.indexOf(document.activeElement as HTMLElement);
    const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    e.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();
    if (by) { e.preventDefault(); list[(i + by + list.length) % list.length].focus(); }
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); setOpen(null); back.current?.focus({ preventScroll: true }); }
  };
  return (
    <div ref={ref} popover="manual" className="mnu" role="menu" aria-label={o ? o.title : '달력'} onKeyDown={key}>
      {!o ? <>
        {item('새 일정', () => startPress.make(open.at!, open.y))}
        {item('하루 보기', () => setView('day', slotAt(open.at!, open.y)!.day))}
      </> : o.owner ? item('내 일정으로 복사', () => void copyShared(o)) : <>
        {t && item(t.done_at ? '다시 할 일로' : '끝냄', () => void finishTask(t))}
        {item('기록', () => note(o))}
        {item('편집', () => (t ? openTask(t, point(open)) : edit(o)))}
        {!t && item('복제', () => duplicate(o, point(open)))}
        <div className="mc2" role="group" aria-label="카테고리">
          {categories.map((c) => {
            const now = c.id === categoryOf(categories, o.category_id).id;
            return <button key={c.id} type="button" role="menuitemradio" aria-checked={now} tabIndex={-1} title={c.name} aria-label={c.name} style={{ '--c': c.color } as React.CSSProperties} onClick={run(() => { if (!now) paint(c.id); })}></button>;
          })}
        </div>
        {item('삭제', () => { closePop(); if (t) void removeTask(t); else deleteEvent(o); }, 'Delete')}
      </>}
    </div>
  );
}
