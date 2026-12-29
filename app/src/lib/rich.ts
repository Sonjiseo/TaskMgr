import { Extension, Mark, wrappingInputRule, type AnyExtension, type JSONContent } from '@tiptap/core';
import { CodeBlock } from '@tiptap/extension-code-block';
import { Image, type ImageOptions } from '@tiptap/extension-image';
import { OrderedList, TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';
import { fontCss, INKS, MARKS } from './fonts';

/** 본문의 형식. 원본은 Tiptap JSON이고 이미지는 `asset://<해시>`로만 가리킨다. */

const PREFIX = 'asset://';
export const hashOf = (src: unknown) => (typeof src === 'string' && /^asset:\/\/[0-9a-f]{64}$/.test(src) ? src.slice(PREFIX.length) : null);

/** 우리가 저장한 이미지만 보여준다. 다른 주소는 사내망에서 깨지므로 받지 않는다. */
const Picture = Image.extend<ImageOptions & { url: (hash: string) => string }>({
  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        parseHTML: (el) => PREFIX + el.dataset.asset,
        renderHTML: ({ src }) => {
          const hash = hashOf(src);
          return hash ? { src: this.options.url(hash), 'data-asset': hash } : {};
        },
      },
    };
  },
  parseHTML: () => [{ tag: 'img[data-asset]', getAttrs: (el) => (hashOf(PREFIX + el.dataset.asset) ? null : false) }],
  addInputRules: () => [],
  // 마크다운 원문에서는 `![|너비](asset://해시)`로 적어 크기를 잃지 않는다
  parseMarkdown: (token, h) => (hashOf(token.href) ? h.createNode('image', { src: token.href, width: +(/^\|(\d{2,4})$/.exec(token.text ?? '')?.[1] ?? 0) || null }) : []),
  renderMarkdown: (n) => `![${n.attrs?.width ? `|${Math.round(n.attrs.width)}` : ''}](${n.attrs?.src})`,
});

const has = (o: object, k: unknown): k is string => typeof k === 'string' && Object.hasOwn(o, k);
/** 글꼴, 크기, 글자색, 형광펜. 동료에게서 온 본문일 수 있으므로 정해진 값만 화면에 쓴다. */
const LOOK = {
  f: (v: unknown) => { const css = typeof v === 'string' && fontCss(v); return css && `font-family:${css}`; },
  s: (v: unknown) => Number(v) >= 8 && Number(v) <= 72 && `font-size:${Number(v)}px`,
  c: (v: unknown) => has(INKS, v) && `color:${INKS[v][1]}`,
  b: (v: unknown) => has(MARKS, v) && `background-color:${MARKS[v][1]}`,
};
export type Look = Partial<Record<keyof typeof LOOK, string | null>>;
const KEYS = Object.keys(LOOK) as (keyof typeof LOOK)[];
const lookOf = (get: (k: string) => string | null | undefined): Look => Object.fromEntries(KEYS.map((k) => [k, get(k) && LOOK[k](get(k)) ? get(k)! : null]));
const attrText = (a: Look) => KEYS.filter((k) => a[k]).map((k) => ` data-${k}="${a[k]}"`).join('');
const LOOK_OPEN = /^<span((?: data-[fscb]="\w+")+)>/;

const LookMark = Mark.create({
  name: 'look',
  addAttributes: () => Object.fromEntries(KEYS.map((k) => [k, { default: null }])),
  parseHTML: () => [{ tag: 'span', getAttrs: (el) => { const a = lookOf((k) => el.getAttribute(`data-${k}`)); return KEYS.some((k) => a[k]) && a; } }],
  renderHTML: ({ mark }) => {
    const a = lookOf((k) => mark.attrs[k] && String(mark.attrs[k])), on = KEYS.filter((k) => a[k]);
    return ['span', { ...Object.fromEntries(on.map((k) => [`data-${k}`, a[k]])), style: on.map((k) => LOOK[k](a[k])).join(';') }, 0];
  },
  markdownTokenName: 'look',
  renderMarkdown: (n, h) => (attrText(n.attrs ?? {}) ? `<span${attrText(n.attrs ?? {})}>${h.renderChildren(n)}</span>` : h.renderChildren(n)),
  parseMarkdown: (t, h) => h.applyMark('look', h.parseInline(t.tokens ?? []), lookOf((k) => new RegExp(`data-${k}="(\\w+)"`).exec(t.attrs)?.[1])),
  markdownTokenizer: {
    name: 'look', level: 'inline',
    start: (src) => src.indexOf('<span data-'),
    tokenize: (src, _, lexer) => {
      const open = LOOK_OPEN.exec(src), end = src.indexOf('</span>');
      return open && end > 0 ? { type: 'look', raw: src.slice(0, end + 7), attrs: open[1], tokens: lexer.inlineTokens(src.slice(open[0].length, end)) } : undefined;
    },
  },
});

const Align = Extension.create({
  name: 'align',
  addGlobalAttributes: () => [{
    types: ['paragraph', 'heading'],
    attributes: {
      align: {
        default: null,
        parseHTML: (el) => (['center', 'right'].includes(el.style.textAlign) ? el.style.textAlign : null),
        renderHTML: ({ align }) => (['center', 'right'].includes(align) ? { style: `text-align:${align}` } : {}),
      },
    },
  }],
});

/** `2027. 1. 5` 같은 날짜가 2027번부터 시작하는 목록이 되지 않게 두 자리까지만 번호로 본다. */
const Numbered = OrderedList.extend({
  // 붙여넣기는 `looksLikeMarkdown`에서 함께 처리한다
  addProseMirrorPlugins: () => [],
  addInputRules() {
    return [wrappingInputRule({
      find: /^(\d{1,2})\.\s$/, type: this.type, getAttributes: (m) => ({ start: +m[1] }),
      joinPredicate: (m, node) => node.childCount + node.attrs.start === +m[1],
    })];
  },
});

export const extensions = (url: (hash: string) => string, editable: boolean, placeholder = '내용을 입력하세요', code: AnyExtension = CodeBlock) => [
  StarterKit.configure({ orderedList: false, codeBlock: false, heading: { levels: [1, 2, 3] }, link: { openOnClick: false, defaultProtocol: 'https' } }),
  code,
  LookMark,
  Align,
  Numbered,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  Picture.configure({
    url,
    resize: editable && { enabled: true, directions: ['bottom-right', 'bottom-left'], minWidth: 60, minHeight: 40, alwaysPreserveAspectRatio: true },
  }),
  Placeholder.configure({ placeholder }),
  Markdown.configure({ markedOptions: { gfm: true, breaks: true } }),
];

/** 1단계에서 쓴 메모는 일반 글자라서 줄마다 문단으로 바꾼다. */
export function parseBody(body: string): JSONContent {
  if (body.startsWith('{"type":"doc"')) {
    try {
      return JSON.parse(body);
    } catch { /* 우연히 비슷하게 시작하는 메모 */ }
  }
  return { type: 'doc', content: body.split('\n').map((text) => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] })) };
}

let manager: MarkdownManager | undefined;
const markdown = () => (manager ??= new MarkdownManager({ extensions: extensions(() => '', false), markedOptions: { gfm: true, breaks: true } }));

export const looksLikeMarkdown = (t: string) =>
  /^ {0,3}(#{1,3} |[-*+] |\d{1,2}[.)] |> |```|\|.*\|\s*$)/m.test(t) || /\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\//.test(t);

export const fromMarkdown = (text: string): JSONContent[] =>
  // 이미지 주소는 링크로 남긴다
  markdown().parse(text.replaceAll('\r\n', '\n').replace(/!\[([^\]\n]*)\]\((?!asset:)([^)\s]+)[^)\n]*\)/g, (_, alt, url) => `[${alt || '이미지'}](${url})`)).content ?? [];

export function toMarkdown(doc: JSONContent): string {
  const plain = (n: JSONContent): JSONContent =>
    n.type === 'image' ? { type: 'paragraph', content: [{ type: 'text', text: '(이미지)' }] }
      : { ...n, ...(n.marks && { marks: n.marks.filter((m) => m.type !== 'look') }), ...(n.content && { content: n.content.map(plain) }) };
  return toSource(plain(doc));
}
/** 앱 안에서 고치는 마크다운 원문. 이미지와 글꼴, 색까지 적는다. */
export const toSource = (doc: JSONContent) => markdown().serialize(doc).replace(/\n{3,}/g, '\n\n').trim();
/** 원문에 적을 수 없는 서식(정렬, 합친 칸)이 있는지 */
export const beyondMarkdown = (n: JSONContent): boolean => !!n.attrs?.align || (n.attrs?.colspan ?? 1) > 1 || (n.attrs?.rowspan ?? 1) > 1 || !!n.content?.some(beyondMarkdown);

/** 템플릿 제목의 `{날짜}`를 채운다. */
export const fillTitle = (title: string, day: string) => title.replaceAll('{날짜}', `${+day.slice(5, 7)}/${+day.slice(8, 10)}`);
