import type { CSSProperties } from 'react';
import type { Palette } from './themes';
import type { Settings } from './types';

export const PALETTE = ['#1f6fe0', '#d92d20', '#e07a00', '#c79a00', '#2a8040', '#0c7d79', '#7a4fd0', '#c73a8c', '#8a6a4a', '#5b6470'];

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (a: number[]) => '#' + a.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
export const mix = (a: string, b: string, t: number) => {
  const y = rgb(b);
  return hex(rgb(a).map((v, i) => v * (1 - t) + y[i] * t));
};
const luminance = (h: string) => {
  const [r, g, b] = rgb(h).map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** `bg` 위에서 4.5:1 이상으로 읽힐 때까지 `ink` 쪽으로 옮긴 색 */
export const legible = (c: string, bg: string, ink: string) => {
  let out = c;
  for (let t = 0.05; contrast(out, bg) < 4.6 && t <= 1.001; t += 0.05) out = mix(c, ink, Math.min(t, 1));
  return out;
};
/** 색 위에 얹을 글자색 */
export const on = (c: string) => {
  const w = contrast('#ffffff', c);
  return w >= 4.5 || w >= contrast('#141414', c) ? '#ffffff' : '#141414';
};
export const tone = (c: string, shape: Settings['shape'], p: Palette) => {
  if (shape === 'solid') {
    const text = on(c);
    // 흰색도 검정도 부족한 중간 밝기의 색은 배경을 조금 움직인다
    const back = legible(c, text, text === '#ffffff' ? '#000000' : '#ffffff');
    return { back, text, edge: back };
  }
  if (shape === 'bar') {
    // 근무 외 시간의 배경(panel) 위에서도 칸이 보이도록 색을 옅게 섞는다
    const back = mix(p.panel, c, p.dark ? 0.16 : 0.08);
    return { back, text: legible(p.ink, back, p.dark ? '#ffffff' : '#000000'), edge: back };
  }
  const back = mix(p.bg, c, p.dark ? 0.3 : 0.17);
  return { back, text: legible(c, back, p.dark ? '#ffffff' : '#101010'), edge: back };
};
export const toneVars = (c: string, shape: Settings['shape'], p: Palette) => {
  const t = tone(c, shape, p);
  return { '--ec': c, '--eb': t.back, '--et': t.text, '--ed': t.edge } as CSSProperties;
};
