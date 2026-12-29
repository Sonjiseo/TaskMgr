import type { Editor } from '@tiptap/core';
import { useEditorState } from '@tiptap/react';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { FONTS, fontCss, INKS, MARKS, SIZES } from '../lib/fonts';
import type { Look } from '../lib/rich';
import { SAMPLE } from '../lib/uml';
import { useApp } from '../state';
import { Drop } from './fields';
import { Icon, type IconName } from './parts';

/** 도구막대에서 여는 판. 본문의 선택이 풀리지 않게 커서를 가져오지 않는다. */
function Menu({ label, face, on, wide, children }: { label: string; face: ReactNode; on?: boolean; wide?: boolean; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null), box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current!.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); } };
    document.addEventListener('pointerdown', out, true);
    document.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('pointerdown', out, true); document.removeEventListener('keydown', esc, true); };
  }, [open]);
  return (
    <span ref={box} className="mn">
      <button ref={ref} type="button" className={wide ? 'wd' : undefined} aria-label={label} title={label} aria-expanded={open} aria-pressed={on} onClick={() => setOpen(!open)}>{face}{wide && <Icon name="down" size={14} />}</button>
      {open && <Drop anchor={ref} role="menu" aria-label={label}>{children(() => setOpen(false))}</Drop>}
    </span>
  );
}

const BLOCKS: [string, number, CSSProperties][] = [['본문', 0, {}], ['큰 제목', 1, { fontSize: 20, fontWeight: 750 }], ['제목', 2, { fontSize: 17, fontWeight: 700 }], ['소제목', 3, { fontWeight: 700 }]];
type Tool = [icon: IconName | string, label: string, on: [string, object?], run: (e: Editor) => void];
const TEXT: Tool[] = [
  ['B', '굵게 (Ctrl B)', ['bold'], (e) => e.chain().focus().toggleBold().run()],
  ['I', '기울임 (Ctrl I)', ['italic'], (e) => e.chain().focus().toggleItalic().run()],
  ['U', '밑줄 (Ctrl U)', ['underline'], (e) => e.chain().focus().toggleUnderline().run()],
  ['S', '취소선', ['strike'], (e) => e.chain().focus().toggleStrike().run()],
];
const LISTS: Tool[] = [
  ['ul', '글머리 목록', ['bulletList'], (e) => e.chain().focus().toggleBulletList().run()],
  ['ol', '번호 목록', ['orderedList'], (e) => e.chain().focus().toggleOrderedList().run()],
  ['todo', '체크리스트', ['taskList'], (e) => e.chain().focus().toggleTaskList().run()],
];
const BLOCK: Tool[] = [
  ['quote', '인용', ['blockquote'], (e) => e.chain().focus().toggleBlockquote().run()],
  ['code', '코드 블록', ['codeBlock'], (e) => e.chain().focus().toggleCodeBlock().run()],
  ['uml', '다이어그램 (PlantUML)', ['codeBlock', { language: 'plantuml' }], (e) => { if (!e.isActive('codeBlock')) insertUml(e, SAMPLE); }],
  ['table', '표', ['table'], (e) => { if (!e.isActive('table')) e.chain().focus().insertTable({ rows: 3, cols: 3 }).run(); }],
];
const TABLE: [string, (e: Editor) => void][] = [
  ['행 추가', (e) => e.chain().focus().addRowAfter().run()], ['열 추가', (e) => e.chain().focus().addColumnAfter().run()],
  ['행 삭제', (e) => e.chain().focus().deleteRow().run()], ['열 삭제', (e) => e.chain().focus().deleteColumn().run()],
  ['칸 합치기/나누기', (e) => e.chain().focus().mergeOrSplit().run()], ['제목 행', (e) => e.chain().focus().toggleHeaderRow().run()],
  ['표 삭제', (e) => e.chain().focus().deleteTable().run()],
];
const SIDE_ICON: Record<string, IconName> = { left: 'al', center: 'ac', right: 'ar' };
const SIDES = [['left', '왼쪽'], ['center', '가운데'], ['right', '오른쪽']] as const;

export const insertUml = (e: Editor, text: string) => e.chain().focus().insertContent({ type: 'codeBlock', attrs: { language: 'plantuml' }, content: [{ type: 'text', text }] }).run();

function LinkBox({ editor, close }: { editor: Editor; close: () => void }) {
  const [url, setUrl] = useState<string>(editor.getAttributes('link').href ?? '');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current!.focus(), []);
  const apply = () => {
    const t = url.trim(), href = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
    close();
    const chain = editor.chain().focus().extendMarkRange('link');
    if (!t) chain.unsetLink().run();
    else if (editor.state.selection.empty && !editor.isActive('link')) chain.insertContent({ type: 'text', text: t, marks: [{ type: 'link', attrs: { href } }] }).run();
    else chain.setLink({ href }).run();
  };
  return (
    <div className="lk" onMouseDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
      <input ref={ref} className="in" aria-label="링크 주소" placeholder="https://" value={url} onChange={(e) => { e.stopPropagation(); setUrl(e.target.value); }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); apply(); } }} />
      <button type="button" className="btn o" onClick={apply}>{url.trim() ? '적용' : '링크 해제'}</button>
    </div>
  );
}

export function Toolbar({ editor, raw, onRaw, onImage, onStamp }: { editor: Editor; raw: boolean; onRaw: () => void; onImage: () => void; onStamp: () => void }) {
  const base = useApp((s) => s.settings.font) || FONTS[0].id;
  const now = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      on: [...TEXT, ...LISTS, ...BLOCK].filter(([, , on]) => e.isFocused && e.isActive(...on)).map(([icon]) => icon).filter((x, _, all) => x !== 'code' || !all.includes('uml')),
      level: (e.getAttributes('heading').level as number | undefined) ?? 0,
      look: e.getAttributes('look') as Look,
      side: ((e.getAttributes('heading').align ?? e.getAttributes('paragraph').align) as string | null) ?? 'left',
      link: e.isActive('link'),
    }),
  });
  const tool = ([icon, label, , run]: Tool) => (
    <button key={icon} type="button" aria-label={label} title={label} aria-pressed={now.on.includes(icon)} onClick={() => run(editor)}>{icon.length > 1 ? <Icon name={icon as IconName} size={18} /> : <span className={`t${icon}`}>{icon}</span>}</button>
  );
  const look = (a: Look) => editor.chain().focus().setMark('look', a).run();
  const swatches = (k: 'c' | 'b', list: Record<string, [string, string]>, close: () => void) => (
    <div className="sws">
      {[['', ['없음', '']] as const, ...Object.entries(list)].map(([id, [name]]) => (
        <button key={id} type="button" role="menuitemradio" aria-checked={(now.look[k] ?? '') === id} aria-label={name} title={name} {...(id && { [`data-${k}`]: id })} onClick={() => { close(); look({ [k]: id || null }); }}>{id ? '가' : <Icon name="x" size={16} />}</button>
      ))}
    </div>
  );
  const font = FONTS.find((f) => f.id === (now.look.f ?? base)) ?? FONTS[0];
  // 단추를 눌러도 본문의 선택 영역이 풀리지 않게 한다
  return (
    <div className="bar2" role="toolbar" aria-label="서식" onPointerDown={(e) => { if (!(e.target as Element).closest('input')) e.preventDefault(); }} onMouseDown={(e) => { if (!(e.target as Element).closest('input')) e.preventDefault(); }}>
      {!raw && (
        <>
          <Menu wide label="문단 모양" face={BLOCKS[now.level]?.[0] ?? '소제목'}>
            {(close) => <div className="opts">{BLOCKS.map(([name, level, style]) => <button key={level} type="button" role="menuitemradio" aria-checked={now.level === level} style={style} onClick={() => { close(); if (level) editor.chain().focus().setHeading({ level: level as 1 | 2 | 3 }).run(); else editor.chain().focus().setParagraph().run(); }}>{name}</button>)}</div>}
          </Menu>
          <Menu wide label="글꼴" face={font.name}>
            {(close) => <div className="opts tall">{FONTS.map((f) => <button key={f.id} type="button" role="menuitemradio" aria-checked={f === font} onClick={() => { close(); look({ f: f.id === base ? null : f.id }); }}><span style={{ fontFamily: fontCss(f.id), fontSize: 16 }}>{f.name}</span>{f.note && <small>{f.note}</small>}</button>)}</div>}
          </Menu>
          <Menu wide label="글자 크기" face={now.look.s ?? '크기'}>
            {(close) => <div className="opts">{[null, ...SIZES].map((s) => <button key={s} type="button" role="menuitemradio" aria-checked={(now.look.s ?? null) === (s === null ? null : String(s))} onClick={() => { close(); look({ s: s === null ? null : String(s) }); }}>{s ?? '기본'}</button>)}</div>}
          </Menu>
          <i className="dv" />
          {TEXT.map(tool)}
          <Menu label="글자색" face={<span className="tC" data-c={now.look.c ?? undefined}>가</span>}>{(close) => swatches('c', INKS, close)}</Menu>
          <Menu label="형광펜" face={<span className="tH" data-b={now.look.b ?? 'yellow'}>가</span>} on={!!now.look.b}>{(close) => swatches('b', MARKS, close)}</Menu>
          <button type="button" aria-label="서식 지우기" title="서식 지우기" onClick={() => editor.chain().focus().unsetAllMarks().run()}><Icon name="erase" size={18} /></button>
          <i className="dv" />
          <Menu label="정렬" face={<Icon name={SIDE_ICON[now.side] ?? 'al'} size={18} />}>
            {(close) => <div className="opts">{SIDES.map(([id, name]) => <button key={id} type="button" role="menuitemradio" aria-checked={now.side === id} onClick={() => { close(); const align = id === 'left' ? null : id; editor.chain().focus().updateAttributes('paragraph', { align }).updateAttributes('heading', { align }).run(); }}>{name}</button>)}</div>}
          </Menu>
          {LISTS.map(tool)}
          <i className="dv" />
          {BLOCK.map(tool)}
          <Menu label="링크" face={<Icon name="link" size={18} />} on={now.link}>{(close) => <LinkBox editor={editor} close={close} />}</Menu>
          <button type="button" aria-label="이미지 넣기" title="이미지 넣기 (Ctrl V로도 됩니다)" onClick={onImage}><Icon name="img" size={18} /></button>
          <button type="button" aria-label="지금 시각 넣기 (Alt T)" title="지금 시각 넣기 (Alt T)" onClick={onStamp}><Icon name="clock" size={18} /></button>
        </>
      )}
      {raw && <span className="sm rw">마크다운 원문</span>}
      <span className="sp" />
      <button type="button" className="md1" aria-label="마크다운 원문으로 고치기" title="마크다운 원문으로 고치기" aria-pressed={raw} onClick={onRaw}>MD</button>
      {!raw && now.on.includes('table') && <span className="tbl">{TABLE.map(([name, run]) => <button key={name} type="button" onClick={() => run(editor)}>{name}</button>)}</span>}
    </div>
  );
}
