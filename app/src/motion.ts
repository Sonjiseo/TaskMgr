import { flushSync } from 'react-dom';

/** 화면 전환과 움직임. `움직임: 최소`나 Windows의 애니메이션 끄기에서는 모두 바로 바뀐다. */
const root = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion:reduce)');
let wanted = true;
const sync = () => (root.dataset.mo = wanted && !reduced.matches ? '1' : '0');
reduced.addEventListener('change', sync);
export const setMotion = (on: boolean) => {
  wanted = on;
  sync();
};
export const moving = () => root.dataset.mo === '1';

export const OUT = 'cubic-bezier(.2,.8,.2,1)';
export const SPRING = 'cubic-bezier(.3,1.4,.5,1)';
export const animate = (el: Element | null | undefined, frames: Keyframe[], o: KeyframeAnimationOptions = {}) =>
  el && moving() ? el.animate(frames, { easing: OUT, duration: 260, ...o }) : undefined;

let turn = 0;
/** 화면 전체를 바꾸는 전환. 연속으로 부르면 앞의 전환은 건너뛴다. */
export function transition(type: string, update: () => void, x = innerWidth / 2, y = innerHeight / 2) {
  if (!moving() || !document.startViewTransition || document.hidden) return flushSync(update);
  const n = ++turn;
  root.dataset.vt = type;
  root.style.setProperty('--x', `${x}px`);
  root.style.setProperty('--y', `${y}px`);
  const t = document.startViewTransition(() => flushSync(update));
  t.ready.catch(() => {});
  t.finished.catch(() => {}).finally(() => {
    if (n === turn) delete root.dataset.vt;
  });
}

const shots = () =>
  [...document.querySelectorAll<HTMLElement>('#cal [data-k]')].map((n) => ({
    n, key: n.dataset.k!, day: n.dataset.d!, r: n.getBoundingClientRect(),
  }));

/**
 * 바뀌기 전후의 위치를 비교해 옮겨진 일정은 미끄러지고, 생긴 것은 커지고, 없어진 것은 작아지게 한다.
 * `dropped`는 방금 손으로 놓은 자리라서 미끄러지지 않고 살짝 내려앉는다.
 */
export function morph(update: () => void, dropped?: { day: string; start: string }) {
  if (!moving()) return flushSync(update);
  const before = shots();
  flushSync(update);
  const box = document.querySelector('#cal')?.getBoundingClientRect();
  if (!box) return;
  const seen = (r: DOMRect) => r.width && r.bottom > box.top && r.top < box.bottom && r.right > box.left && r.left < box.right;
  const take = (key: string, day?: string) => {
    const i = before.findIndex((o) => o.key === key && (day == null || o.day === day));
    return i < 0 ? undefined : before.splice(i, 1)[0];
  };
  const after = shots();
  const pairs = after.map((m) => ({ m, o: take(m.key, m.day) }));
  for (const p of pairs) p.o ??= take(p.m.key);
  for (const { m: { n, r, day }, o } of pairs) {
    if (dropped && day === dropped.day && n.dataset.s === dropped.start && (!o || o.day !== day || Math.abs(o.r.top - r.top) > 2)) {
      animate(n, [{ scale: 1.05, boxShadow: '0 14px 34px #0000003d' }, { scale: 1 }], { duration: 320, easing: SPRING });
    } else if (!o) {
      if (seen(r)) animate(n, [{ opacity: 0, scale: 0.82 }, { opacity: 1, scale: 1 }], { duration: 300, easing: SPRING });
    } else if (seen(r) || seen(o.r)) {
      const x = o.r.left - r.left, y = o.r.top - r.top;
      const sized = Math.abs(o.r.width - r.width) > 1 || Math.abs(o.r.height - r.height) > 1;
      if (Math.abs(x) + Math.abs(y) > 1 || sized) {
        const size = sized ? { width: `${o.r.width}px`, height: `${o.r.height}px` } : {};
        animate(n, [{ transform: `translate(${x}px,${y}px)`, zIndex: 5, ...size }, { transform: 'none', zIndex: 5 }], { duration: 380 });
      }
    }
  }
  for (const { n, r } of before) {
    if (!seen(r)) continue;
    const c = n.cloneNode(true) as HTMLElement;
    c.setAttribute('aria-hidden', 'true');
    c.inert = true;
    delete c.dataset.k;
    c.style.cssText += `;position:fixed;margin:0;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;pointer-events:none;z-index:5`;
    document.body.append(c);
    const a = animate(c, [{ opacity: 1, scale: 1 }, { opacity: 0, scale: 0.86 }], { duration: 200, easing: 'ease-in', fill: 'forwards' });
    if (a) a.onfinish = a.oncancel = () => c.remove();
    else c.remove();
  }
}
