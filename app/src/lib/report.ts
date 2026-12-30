import type { JSONContent } from '@tiptap/core';
import { addDays, clock, dayLabel, dayOf, hoursText, minutesBetween, minutesOf, shortRange, weekName, type Day, type Wall } from './dates';
import { isBar, lastDay } from './layout';
import { parseBody } from './rich';
import { isUml } from './uml';
import type { Category, Occurrence } from './types';

/** 고른 일정을 한 장으로 정리한다. 화면과 상관없는 계산만 있다. */

export type Order = 'asc' | 'desc';
/** 본문을 얼마나 옮길지 */
export type Detail = 'title' | 'gist' | 'full';
export type Group = 'day' | 'category';

export interface Entry {
  key: string;
  day: Day;
  title: string;
  /** `10:00~11:00`, `종일`, `1/7~1/8` */
  time: string;
  sort: Wall;
  minutes: number;
  place: string;
  body: string;
  category: Category;
}

export const entryOf = (o: Occurrence, category: Category): Entry => {
  const a = dayOf(o.start), b = lastDay(o), bar = isBar(o);
  return {
    key: `${o.id}|${o.date}`, day: a, title: o.title, sort: o.start, place: o.location, body: o.body, category,
    time: a !== b ? shortRange(a, b) : bar ? '종일' : `${clock(minutesOf(o.start))}~${clock(minutesOf(o.end) || 1440)}`,
    // 종일 일정은 걸린 시간을 알 수 없으므로 합계에 넣지 않는다
    minutes: bar ? 0 : minutesBetween(o.start, o.end),
  };
};

export const sorted = (list: Entry[], order: Order) =>
  [...list].sort((a, b) => (a.sort.localeCompare(b.sort) || a.title.localeCompare(b.title)) * (order === 'asc' ? 1 : -1));

const plain = (n: JSONContent): string => (n.type === 'hardBreak' ? ' ' : (n.text ?? n.content?.map(plain).join('') ?? ''));
/** 본문의 글을 한 줄씩. 체크한 항목에는 표시를 붙인다. 이미지, 표, 다이어그램은 뺀다. */
export function linesOf(body: string): string[] {
  const out: string[] = [];
  const walk = (n: JSONContent, mark = '') => {
    if (n.type === 'codeBlock' && isUml(n.attrs?.language, plain(n))) return;
    if (n.type === 'table' || n.type === 'image') return;
    if (n.type === 'taskItem') mark = n.attrs?.checked ? '✓ ' : '□ ';
    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'codeBlock') {
      const t = plain(n).trim();
      if (t) out.push(mark + t);
      return;
    }
    n.content?.forEach((c, i) => walk(c, i ? '' : mark));
  };
  if (body) walk(parseBody(body));
  return out;
}

const text = (t: string, bold = false): JSONContent => ({ type: 'text', text: t, ...(bold && { marks: [{ type: 'bold' }] }) });
const para = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const heading = (level: number, t: string): JSONContent => ({ type: 'heading', attrs: { level }, content: [text(t)] });
const GIST = 3;

function details(e: Entry, detail: Detail): JSONContent[] {
  if (detail === 'title' || !e.body) return [];
  if (detail === 'full') {
    // 본문의 큰 제목이 보고서의 제목보다 커 보이지 않게 굵은 글씨로 바꾼다
    return (parseBody(e.body).content ?? []).filter((n) => n.type !== 'paragraph' || n.content?.length)
      .map((n) => (n.type === 'heading' ? { type: 'paragraph', content: n.content?.map((c) => ({ ...c, marks: [{ type: 'bold' }] })) } : n));
  }
  const lines = linesOf(e.body);
  const shown = lines.slice(0, GIST).map((l) => (l.length > 90 ? `${l.slice(0, 90)}…` : l));
  if (!shown.length) return [];
  if (lines.length > GIST) shown.push(`외 ${lines.length - GIST}줄`);
  return [{ type: 'bulletList', content: shown.map((l) => ({ type: 'listItem', content: [para(text(l))] })) }];
}

/** 주차로 고르면 `2027년 1~3주차 주간 요약`, 날짜로 고르면 `2027년 1/4~1/12 일정 요약` */
export function reportTitle(from: Day, to: Day, weeks: boolean) {
  const [y, z] = [from, to].map((d) => +d.slice(0, 4));
  if (!weeks) {
    const [a, b] = shortRange(from, to).split('~');
    return `${y}년 ${a}${from === to ? '' : `~${y === z ? '' : `${z}년 `}${b}`} 일정 요약`;
  }
  const last = addDays(to, -6), [a, b] = [weekName(from), weekName(last)];
  const name = a === b ? a : a.split(' ')[0] === b.split(' ')[0] ? `${a.replace('주차', '')}~${b.split(' ')[1]}` : `${a}~${b}`;
  return `${name} 주간 요약 (${shortRange(from, to)})`;
}

export interface Options { title: string; order: Order; detail: Detail; group: Group; place: boolean; total: boolean }

export function reportDoc(entries: Entry[], o: Options): JSONContent {
  const list = sorted(entries, o.order);
  const content: JSONContent[] = [heading(1, o.title)];
  if (o.total && list.length) {
    const sum = new Map<string, number>();
    for (const e of list) sum.set(e.category.name, (sum.get(e.category.name) ?? 0) + e.minutes);
    const all = [...sum.values()].reduce((a, b) => a + b, 0);
    const each = [...sum].filter(([, m]) => m).sort((a, b) => b[1] - a[1]).map(([n, m]) => `${n} ${hoursText(m)}`);
    content.push(para(text([`${list.length}건`, all && hoursText(all), each.length > 1 && `(${each.join(', ')})`].filter(Boolean).join(' '))));
  }
  const groups = new Map<string, Entry[]>();
  for (const e of list) {
    const k = o.group === 'day' ? dayLabel(e.day) : e.category.name;
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  for (const [name, items] of groups) {
    content.push(heading(2, name), {
      type: 'bulletList',
      content: items.map((e) => ({
        type: 'listItem',
        content: [
          para(text(e.title, true), text(` ${o.group === 'day' ? '' : `${shortRange(e.day, e.day).split('~')[0]} `}${e.time}${o.place && e.place ? `, ${e.place}` : ''}`)),
          ...details(e, o.detail),
        ],
      })),
    });
  }
  return { type: 'doc', content };
}
