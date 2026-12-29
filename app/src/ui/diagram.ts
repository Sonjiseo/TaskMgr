import { CodeBlock } from '@tiptap/extension-code-block';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type NodeView } from '@tiptap/pm/view';
import type { Node } from '@tiptap/pm/model';
import { draw, isUml } from '../lib/uml';
import { say, useApp } from '../state';

const focus = new PluginKey<boolean>('focus');

/** 그림을 다른 프로그램에 붙여넣을 수 있게 PNG로 복사한다 */
async function copyPicture(img: HTMLImageElement) {
  const c = document.createElement('canvas'), scale = 2;
  c.width = img.naturalWidth * scale;
  c.height = img.naturalHeight * scale;
  const g = c.getContext('2d')!;
  g.fillStyle = getComputedStyle(img.closest('.uml')!).backgroundColor;
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  const png = new Promise<Blob>((ok, bad) => c.toBlob((b) => (b ? ok(b) : bad())));
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(() => say('그림을 복사했습니다'), () => say('복사하지 못했습니다'));
}

/** 커서가 밖에 있으면 그림만, 안에 있으면 글과 그림을 함께 보여준다. */
class Uml implements NodeView {
  dom = document.createElement('div');
  contentDOM = document.createElement('code');
  private img = new Image();
  private note = document.createElement('p');
  private pic = document.createElement('figure');
  private url = '';
  private text = '';
  private timer = 0;
  private turn = 0;
  private off: () => void;

  constructor(private node: Node, edit: (() => void) | null) {
    this.dom.className = 'uml raw';
    const pre = document.createElement('pre');
    pre.append(this.contentDOM);
    this.pic.contentEditable = 'false';
    this.note.className = 'sm';
    const copy = document.createElement('button');
    Object.assign(copy, { type: 'button', className: 'btn o', textContent: '그림 복사' });
    copy.onclick = (e) => { e.stopPropagation(); void copyPicture(this.img); };
    this.img.alt = '다이어그램';
    this.pic.append(this.img, this.note, copy);
    if (edit) this.pic.onclick = edit;
    this.dom.append(pre, this.pic);
    // 처음에는 문서에 붙은 뒤에 그려야 인쇄용인지 알 수 있다
    queueMicrotask(() => void this.draw());
    this.off = useApp.subscribe((s, old) => { if (s.dark !== old.dark) void this.draw(); });
  }

  private async draw() {
    const turn = ++this.turn, text = (this.text = this.node.textContent);
    const show = (svg: string, note: string) => {
      if (turn !== this.turn) return;
      URL.revokeObjectURL(this.url);
      // 그림 안의 링크나 스크립트가 동작하지 않도록 이미지로만 보여준다
      this.url = svg && URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      if (svg) this.img.src = this.url;
      this.note.textContent = note;
      this.dom.classList.toggle('raw', !svg);
    };
    if (!text.trim()) return show('', '');
    if (!this.url) this.note.textContent = '그리는 중';
    try {
      show(await draw(text, useApp.getState().dark && !this.dom.closest('#print')), '');
    } catch (e) {
      show('', `그리지 못했습니다. ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  update(node: Node) {
    if (node.type !== this.node.type || !isUml(node.attrs.language, node.textContent)) return false;
    this.node = node;
    if (node.textContent !== this.text) {
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.draw(), 350);
    }
    return true;
  }
  ignoreMutation(m: { type: string; target: globalThis.Node }) {
    return m.type !== 'selection' && !this.contentDOM.contains(m.target);
  }
  stopEvent(e: Event) {
    return this.pic.contains(e.target as globalThis.Node);
  }
  destroy() {
    this.turn++;
    clearTimeout(this.timer);
    this.off();
    URL.revokeObjectURL(this.url);
  }
}

export const Diagram = CodeBlock.extend({
  addNodeView() {
    return ({ node, editor, getPos }) => {
      if (isUml(node.attrs.language, node.textContent)) {
        return new Uml(node, editor.isEditable ? () => { const at = getPos(); if (at !== undefined) editor.chain().focus().setTextSelection(at + 1).run(); } : null);
      }
      const dom = document.createElement('pre'), contentDOM = document.createElement('code');
      dom.append(contentDOM);
      return { dom, contentDOM, update: (n) => n.type === node.type && !isUml(n.attrs.language, n.textContent) };
    };
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), new Plugin<boolean>({
      key: focus,
      state: { init: () => false, apply: (tr, was) => tr.getMeta(focus) ?? was },
      props: {
        handleDOMEvents: {
          focus: (v) => { v.dispatch(v.state.tr.setMeta(focus, true)); return false; },
          blur: (v) => { v.dispatch(v.state.tr.setMeta(focus, false)); return false; },
        },
        decorations(state) {
          const { $from, from, to } = state.selection;
          if (!focus.getState(state) || $from.parent.type.name !== 'codeBlock' || to > $from.end() || from < $from.start()) return null;
          return DecorationSet.create(state.doc, [Decoration.node($from.before(), $from.after(), { class: 'cur' })]);
        },
      },
    })];
  },
});
