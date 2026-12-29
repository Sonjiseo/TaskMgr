import { legible } from './color';
import type { Settings } from './types';

/** 화면의 바탕이 되는 색. 카테고리 색은 여기에 섞어서 쓴다. */
export interface Palette {
  dark: boolean;
  bg: string; panel: string; raise: string;
  ink: string; mute: string;
  /** 구분선, 격자선, 입력칸 테두리 */
  line: string; line2: string; field: string;
  hover: string;
  /** 강조색을 고르지 않았을 때 쓰는 색 */
  acc: string;
}
export interface Theme {
  id: Settings['design'];
  name: string;
  note: string;
  /** 어울리는 일정 모양. 테마를 고를 때 함께 바뀐다. */
  shape: Settings['shape'];
  /** 글자 굵기와 모서리 같은, 색이 아닌 차이. `style.css`의 기본값을 바꾼다. */
  look?: Record<string, string>;
  light: Palette;
  dark: Palette;
}

const palette = (dark: boolean, [bg, panel, raise, ink, mute, line, line2, field, hover, acc]: string[]): Palette =>
  // 공개 팔레트의 보조 글자색은 연한 것이 많아, 어느 바탕에서나 읽힐 때까지 본문 색 쪽으로 옮긴다
  ({ dark, bg, panel, raise, ink, mute: [bg, panel, raise, hover].reduce((c, b) => legible(c, b, ink), mute), line, line2, field, hover, acc });
const light = (...c: string[]) => palette(false, c), dark = (...c: string[]) => palette(true, c);

const BOLD = { '--tt': '28px', '--tw': '800', '--dn': '30px', '--dw': '800', '--cw': '750', '--r': '9px', '--re': '6px', '--rd': '6px' };
const ROUND = { '--tt': '25px', '--tw': '700', '--dn': '26px', '--dw': '700', '--cw': '650', '--r': '12px', '--re': '9px', '--rd': '99px' };

export const THEMES: Theme[] = [
  {
    id: 'minimal', name: '미니멀', note: '흑백, 가는 선', shape: 'bar',
    light: light('#ffffff', '#f7f7f7', '#ffffff', '#171717', '#666666', '#e8e8e8', '#f0f0f0', '#8c8c8c', '#f0f0f0', '#171717'),
    dark: dark('#0f0f0f', '#181818', '#1c1c1c', '#ededed', '#9b9b9b', '#2a2a2a', '#212121', '#717171', '#262626', '#ededed'),
  },
  {
    id: 'vivid', name: '선명', note: '굵은 숫자, 또렷한 색', shape: 'soft', look: BOLD,
    light: light('#ffffff', '#f6f6f5', '#ffffff', '#141414', '#62625f', '#e4e4e1', '#f0f0ee', '#8b8b87', '#ecece9', '#d92d20'),
    dark: dark('#111112', '#19191b', '#222225', '#f1f1ef', '#a3a3a0', '#2c2c2f', '#212124', '#6d6d70', '#2a2a2e', '#d92d20'),
  },
  {
    id: 'soft', name: '소프트', note: '둥근 모서리, 파랑', shape: 'soft', look: ROUND,
    light: light('#ffffff', '#f3f6fc', '#ffffff', '#1f2430', '#5c6473', '#dfe4ee', '#eceff6', '#858d9d', '#e8edf7', '#2563d8'),
    dark: dark('#14171d', '#1b1f27', '#222731', '#e8ebf2', '#9ea6b6', '#2d333f', '#232833', '#717a8b', '#2a303c', '#6d9cf5'),
  },
  {
    id: 'nord', name: '노르드', note: '차분한 북유럽 블루', shape: 'soft',
    light: light('#eceff4', '#e5e9f0', '#f8f9fb', '#2e3440', '#4c566a', '#d0d6e1', '#dde2ea', '#7b869b', '#d8dee9', '#5e81ac'),
    dark: dark('#2e3440', '#333a47', '#3b4252', '#eceff4', '#b4bdcc', '#4c566a', '#3f4758', '#8690a4', '#434c5e', '#88c0d0'),
  },
  {
    id: 'rose', name: '로제 파인', note: '따뜻한 보라와 장미', shape: 'soft', look: ROUND,
    light: light('#faf4ed', '#f4ede8', '#fffaf3', '#464261', '#797593', '#dfdad9', '#ede5df', '#8f899d', '#f2e9e1', '#b4637a'),
    dark: dark('#191724', '#1f1d2e', '#26233a', '#e0def4', '#908caa', '#403d52', '#2a273c', '#7a7693', '#312e47', '#ebbcba'),
  },
  {
    id: 'latte', name: '카푸친', note: '부드러운 파스텔', shape: 'soft', look: ROUND,
    light: light('#eff1f5', '#e6e9ef', '#f9fafc', '#4c4f69', '#5c5f77', '#ccd0da', '#dce0e8', '#8c8fa1', '#dce0e8', '#8839ef'),
    dark: dark('#1e1e2e', '#181825', '#313244', '#cdd6f4', '#a6adc8', '#45475a', '#313244', '#7f849c', '#3a3b4f', '#cba6f7'),
  },
  {
    id: 'solar', name: '솔라라이즈드', note: '눈이 편한 종이색', shape: 'bar',
    light: light('#fdf6e3', '#eee8d5', '#fffbef', '#073642', '#586e75', '#ddd6c1', '#ece5d0', '#839496', '#e6dfca', '#268bd2'),
    dark: dark('#002b36', '#073642', '#0b3f4c', '#eee8d5', '#93a1a1', '#1d4d59', '#0d3e4a', '#7b9098', '#124652', '#2aa198'),
  },
  {
    id: 'contrast', name: '고대비', note: '가장 잘 보이는 흑백', shape: 'solid', look: { ...BOLD, '--r': '4px', '--re': '3px', '--rd': '3px' },
    light: light('#ffffff', '#f2f2f2', '#ffffff', '#000000', '#3a3a3a', '#8a8a8a', '#c4c4c4', '#4a4a4a', '#e0e0e0', '#0046c0'),
    dark: dark('#000000', '#121212', '#0a0a0a', '#ffffff', '#d0d0d0', '#808080', '#4a4a4a', '#b8b8b8', '#2c2c2c', '#ffd400'),
  },
];

export const themeOf = (id: string) => THEMES.find((t) => t.id === id) ?? THEMES[0];
export const paletteOf = (s: Pick<Settings, 'design'>, dark: boolean) => themeOf(s.design)[dark ? 'dark' : 'light'];
export const accentOf = (s: Pick<Settings, 'design' | 'accent'>, dark: boolean) => s.accent || paletteOf(s, dark).acc;
