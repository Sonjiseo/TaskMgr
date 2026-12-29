import type { Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useRef, useState } from 'react';
import { imageUrl, openLink, saveImage } from '../lib/api';
import { clock, minutesOf, nowWall } from '../lib/dates';
import { beyondMarkdown, extensions, fromMarkdown, hashOf, looksLikeMarkdown, parseBody, toSource } from '../lib/rich';
import { say } from '../state';
import { Diagram } from './diagram';
import { insertUml, Toolbar } from './Toolbar';

// 글꼴 목록이 크므로 본문을 처음 보일 때 읽는다
void import('../fonts.css');

const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const pictures = (list?: FileList) => [...(list ?? [])].filter((f) => f.type.startsWith('image/'));
/** `files`에는 없고 `items`에만 이미지가 들어오는 화면 엔진이 있다. */
const pasted = (c: DataTransfer) => {
  const files = pictures(c.files);
  return files.length ? files : [...c.items].filter((i) => i.type.startsWith('image/')).flatMap((i) => i.getAsFile() ?? []);
};

/** 링크는 앱 창이 아니라 기본 브라우저에서 연다. 편집 중에는 Ctrl을 누르고 눌러야 열린다. */
function onLink(e: MouseEvent, editable: boolean) {
  const a = (e.target as Element).closest('a');
  if (!a) return false;
  e.preventDefault();
  if (!editable || e.ctrlKey) void openLink(a.href).catch((x) => say(String(x)));
  return false;
}

/** 새 줄에 지금 시각을 적는다. 하루 동안 이어서 기록할 때 쓴다. */
function stamp(editor: Editor) {
  editor.commands.focus();
  const { $from } = editor.state.selection;
  if ($from.parent.textContent) editor.chain().setTextSelection($from.end()).enter().run();
  editor.commands.insertContent([{ type: 'text', text: clock(minutesOf(nowWall())).padStart(5, '0'), marks: [{ type: 'bold' }] }, { type: 'text', text: ' ' }]);
  editor.commands.unsetBold();
}

export function useRich(body: string, onChange: (body: string) => void, placeholder?: string) {
  // 이미지를 저장하는 동안 일정을 저장하면 그 이미지가 빠지므로 끝날 때까지 기다린다
  const jobs = useRef<Promise<unknown>>(Promise.resolve());
  const change = useRef(onChange);
  change.current = onChange;
  const later = (job: () => Promise<unknown>) => { jobs.current = jobs.current.then(job).catch((e) => say(String(e))); };

  const insertFiles = (editor: Editor, files: File[], pos?: number) => later(async () => {
    const saved: string[] = [];
    let problem = '';
    for (const f of files) await saveImage(f).then((h) => saved.push(h), (e) => (problem = String(e)));
    if (problem) say(problem);
    if (!saved.length || editor.isDestroyed) return;
    const content = saved.map((h) => ({ type: 'image', attrs: { src: `asset://${h}` } }));
    const chain = editor.chain().focus();
    (pos === undefined ? chain.insertContent(content) : chain.insertContentAt(Math.min(pos, editor.state.doc.content.size), content))
      // 이미지를 고른 채로 글자를 치면 이미지가 지워지므로 그 아래 줄로 커서를 옮긴다
      .command(({ tr, state }) => {
        if (!(tr.selection instanceof NodeSelection)) return true;
        const { to } = tr.selection;
        if (!tr.doc.nodeAt(to)?.isTextblock) tr.insert(to, state.schema.nodes.paragraph.create());
        tr.setSelection(TextSelection.create(tr.doc, to + 1));
        return true;
      }).run();
  });

  /** 글과 이미지가 섞인 내용. 안에 든 이미지는 저장하고, 주소만 있는 이미지는 빼고 알려 준다. */
  const insertHtml = (editor: Editor, doc: Document, foreign: HTMLImageElement[]) => later(async () => {
    let lost = 0;
    for (const img of foreign) {
      const data = /^data:(image\/[a-z]+);base64,(.+)$/s.exec(img.getAttribute('src') ?? '');
      try {
        if (!data) throw 0;
        img.dataset.asset = await saveImage(new Blob([Uint8Array.from(atob(data[2]), (c) => c.charCodeAt(0))], { type: data[1] }));
      } catch {
        img.remove();
        lost++;
      }
    }
    if (editor.isDestroyed) return;
    editor.view.focus();
    editor.view.pasteHTML(doc.body.innerHTML);
    if (lost) say(`이미지 ${lost}개를 넣지 못했습니다. 따로 복사해 붙여넣으세요`);
  });

  const editor = useEditor({
    extensions: extensions(imageUrl, true, placeholder, Diagram),
    content: parseBody(body),
    editorProps: {
      attributes: { class: 'ed rt', role: 'textbox', 'aria-multiline': 'true', 'aria-label': '본문' },
      handleDOMEvents: { click: (_, e) => onLink(e, true), auxclick: (_, e) => onLink(e, true) },
      // 본문에서도 Esc로 창을 닫을 수 있게 한다. 한글을 조합하는 중이면 조합만 끝낸다
      handleKeyDown: (view, e) => {
        if (e.altKey && e.code === 'KeyT') {
          e.preventDefault();
          stamp(editor);
          return true;
        }
        if (e.key === 'Escape' && !e.isComposing) view.dom.closest('dialog')?.dispatchEvent(new Event('cancel', { cancelable: true }));
        return false;
      },
      handlePaste: (_, e): boolean => {
        const c = e.clipboardData;
        if (!c) return false;
        const text = c.getData('text/plain');
        const html = c.types.includes('vscode-editor-data') ? '' : c.getData('text/html');
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const files = pasted(c);
        // 엑셀은 글과 함께 그림도 넣어 두므로, 글이 없을 때만 그림으로 본다
        if (files.length && !doc.body.textContent?.trim()) {
          insertFiles(editor, files);
          return true;
        }
        const foreign = [...doc.images].filter((i) => !hashOf(`asset://${i.dataset.asset}`));
        if (foreign.length) {
          insertHtml(editor, doc, foreign);
          return true;
        }
        if (/^\s*@start[a-z]+/.test(text) && !editor.isActive('codeBlock')) return insertUml(editor, text.replaceAll('\r\n', '\n').trim());
        if (html || !looksLikeMarkdown(text) || editor.isActive('codeBlock')) return false;
        const parsed = fromMarkdown(text);
        // 한 줄이면 쓰던 문장에 이어 붙인다
        return editor.commands.insertContent(parsed.length === 1 && parsed[0].type === 'paragraph' ? (parsed[0].content ?? []) : parsed);
      },
      handleDrop: (view, e, _slice, moved): boolean => {
        if (moved || !e.dataTransfer?.files.length) return false;
        e.preventDefault();
        const files = pictures(e.dataTransfer.files);
        if (files.length) insertFiles(editor, files, view.posAtCoords({ left: e.clientX, top: e.clientY })?.pos);
        else say('이미지 파일만 넣을 수 있습니다');
        return true;
      },
    },
    onUpdate: ({ editor }) => change.current(editor.isEmpty ? '' : JSON.stringify(editor.getJSON())),
  });
  return { editor, insertFiles, settled: () => jobs.current };
}

export function RichEditor({ rich: { editor, insertFiles } }: { rich: ReturnType<typeof useRich> }) {
  const file = useRef<HTMLInputElement>(null);
  /** 마크다운 원문으로 고치는 동안의 글. 고치는 대로 본문에 반영한다 */
  const [raw, setRaw] = useState<string | null>(null);
  const [lossy, setLossy] = useState(false);
  const toggle = () => {
    if (raw !== null) {
      setRaw(null);
      requestAnimationFrame(() => editor.commands.focus('end'));
      return;
    }
    setLossy(beyondMarkdown(editor.getJSON()));
    setRaw(toSource(editor.getJSON()));
  };
  return (
    <div className="rich">
      <Toolbar editor={editor} raw={raw !== null} onRaw={toggle} onImage={() => file.current!.click()} onStamp={() => stamp(editor)} />
      <input ref={file} type="file" accept={TYPES.join()} multiple hidden aria-label="이미지 파일" onChange={(e) => { e.stopPropagation(); insertFiles(editor, pictures(e.target.files ?? undefined)); e.target.value = ''; }} />
      {raw !== null && (
        <div className="ed raw">
          {lossy && <p className="sm">원문을 고치면 정렬과 합친 칸은 풀립니다</p>}
          <textarea autoFocus aria-label="마크다운 원문" spellCheck={false} value={raw} onChange={(e) => {
            setRaw(e.target.value);
            editor.commands.setContent({ type: 'doc', content: fromMarkdown(e.target.value) }, { emitUpdate: true });
          }} />
        </div>
      )}
      <EditorContent editor={editor} hidden={raw !== null} />
    </div>
  );
}

/** 읽기 전용 본문 */
export function RichView({ body }: { body: string }) {
  const editor = useEditor({
    editable: false,
    extensions: extensions(imageUrl, false, undefined, Diagram),
    content: parseBody(body),
    editorProps: { attributes: { class: 'rt' }, handleDOMEvents: { click: (_, e) => onLink(e, false), auxclick: (_, e) => onLink(e, false) } },
  });
  const shown = useRef(body);
  useEffect(() => {
    if (shown.current === body) return;
    shown.current = body;
    editor.commands.setContent(parseBody(body));
  }, [body]);
  return <EditorContent editor={editor} className="bd" />;
}
