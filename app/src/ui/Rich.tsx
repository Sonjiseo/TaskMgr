import type { Editor } from '@tiptap/core';
import { NodeSelection, TextSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import { useEffect, useRef } from 'react';
import { imageUrl, openLink, saveImage } from '../lib/api';
import { clock, minutesOf, nowWall } from '../lib/dates';
import { extensions, fromMarkdown, hashOf, looksLikeMarkdown, parseBody } from '../lib/rich';
import { say } from '../state';
import { Icon } from './parts';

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
    if (lost) say(`이미지 ${lost}개는 주소만 있어 넣지 못했습니다. 이미지를 따로 복사해 붙여넣으세요`);
  });

  const editor = useEditor({
    extensions: extensions(imageUrl, true, placeholder),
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

const TOOLS: [name: string, label: string, isOn: [string, object?], run: (e: Editor) => void][] = [
  ['제목', '큰 제목', ['heading', { level: 1 }], (e) => e.chain().focus().toggleHeading({ level: 1 }).run()],
  ['소제목', '소제목', ['heading', { level: 2 }], (e) => e.chain().focus().toggleHeading({ level: 2 }).run()],
  ['B', '굵게 (Ctrl B)', ['bold'], (e) => e.chain().focus().toggleBold().run()],
  ['I', '기울임 (Ctrl I)', ['italic'], (e) => e.chain().focus().toggleItalic().run()],
  ['목록', '글머리 목록', ['bulletList'], (e) => e.chain().focus().toggleBulletList().run()],
  ['1.', '번호 목록', ['orderedList'], (e) => e.chain().focus().toggleOrderedList().run()],
  ['체크', '체크리스트', ['taskList'], (e) => e.chain().focus().toggleTaskList().run()],
  ['인용', '인용', ['blockquote'], (e) => e.chain().focus().toggleBlockquote().run()],
  ['코드', '코드 블록', ['codeBlock'], (e) => e.chain().focus().toggleCodeBlock().run()],
  ['표', '표 넣기', ['table'], (e) => { if (!e.isActive('table')) e.chain().focus().insertTable({ rows: 3, cols: 3 }).run(); }],
];
const TABLE: [string, (e: Editor) => void][] = [
  ['행 추가', (e) => e.chain().focus().addRowAfter().run()], ['열 추가', (e) => e.chain().focus().addColumnAfter().run()],
  ['행 삭제', (e) => e.chain().focus().deleteRow().run()], ['열 삭제', (e) => e.chain().focus().deleteColumn().run()],
  ['표 삭제', (e) => e.chain().focus().deleteTable().run()],
];

export function RichEditor({ rich: { editor, insertFiles } }: { rich: ReturnType<typeof useRich> }) {
  const file = useRef<HTMLInputElement>(null);
  const active = useEditorState({ editor, selector: ({ editor: e }) => TOOLS.map(([, , on]) => e.isFocused && e.isActive(...on)) });
  // 단추를 눌러도 본문의 선택 영역이 풀리지 않게 한다
  const hold = (e: React.PointerEvent) => e.preventDefault();
  return (
    <div className="rich">
      <div className="bar2" role="toolbar" aria-label="서식" onPointerDown={hold} onMouseDown={(e) => e.preventDefault()}>
        {TOOLS.map(([name, label, , run], i) => (
          <button key={name} type="button" aria-label={label} title={label} aria-pressed={active[i]} style={name === 'I' ? { fontStyle: 'italic' } : undefined} onClick={() => run(editor)}>{name}</button>
        ))}
        <button type="button" aria-label="이미지 넣기" title="이미지 넣기" onClick={() => file.current!.click()}><Icon name="img" size={18} /></button>
        <button type="button" aria-label="지금 시각 넣기 (Alt T)" title="지금 시각 넣기 (Alt T)" onClick={() => stamp(editor)}><Icon name="clock" size={18} /></button>
        {active[9] && <span className="tbl">{TABLE.map(([name, run]) => <button key={name} type="button" onClick={() => run(editor)}>{name}</button>)}</span>}
      </div>
      <input ref={file} type="file" accept={TYPES.join()} multiple hidden aria-label="이미지 파일" onChange={(e) => { e.stopPropagation(); insertFiles(editor, pictures(e.target.files ?? undefined)); e.target.value = ''; }} />
      <EditorContent editor={editor} />
    </div>
  );
}

/** 읽기 전용 본문 */
export function RichView({ body }: { body: string }) {
  const editor = useEditor({
    editable: false,
    extensions: extensions(imageUrl, false),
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
