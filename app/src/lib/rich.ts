import { wrappingInputRule, type JSONContent } from '@tiptap/core';
import { Image, type ImageOptions } from '@tiptap/extension-image';
import { OrderedList, TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import StarterKit from '@tiptap/starter-kit';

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

export const extensions = (url: (hash: string) => string, editable: boolean, placeholder = '내용을 입력하거나 캡처한 이미지를 Ctrl V로 붙여넣으세요') => [
  StarterKit.configure({ orderedList: false, heading: { levels: [1, 2, 3] }, link: { openOnClick: false, defaultProtocol: 'https' } }),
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
  markdown().parse(text.replaceAll('\r\n', '\n').replace(/!\[([^\]\n]*)\]\(([^)\s]+)[^)\n]*\)/g, (_, alt, url) => `[${alt || '이미지'}](${url})`)).content ?? [];

export function toMarkdown(doc: JSONContent): string {
  const plain = (n: JSONContent): JSONContent =>
    n.type === 'image' ? { type: 'paragraph', content: [{ type: 'text', text: '(이미지)' }] } : { ...n, ...(n.content && { content: n.content.map(plain) }) };
  return markdown().serialize(plain(doc)).replace(/\n{3,}/g, '\n\n').trim();
}

/** 템플릿 제목의 `{날짜}`를 채운다. */
export const fillTitle = (title: string, day: string) => title.replaceAll('{날짜}', `${+day.slice(5, 7)}/${+day.slice(8, 10)}`);
