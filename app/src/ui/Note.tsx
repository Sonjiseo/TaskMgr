import { useEffect, useRef, useState } from 'react';
import { clock, minutesOf, nowWall } from '../lib/dates';
import { toMarkdown } from '../lib/rich';
import { edit, refresh, saveBody, say, useApp, colorOf } from '../state';
import type { Occurrence } from '../lib/types';
import { Icon, Modal, useLast } from './parts';
import { whenText } from './Popover';
import { RichEditor, useRich } from './Rich';

/** 하루 동안 열어 두고 이어 쓰는 기록 창. 저장 단추 없이 쓰는 대로 저장한다. */
function Page({ event, closing }: { event: Occurrence; closing: React.RefObject<(() => Promise<Occurrence>) | undefined> }) {
  const [state, setState] = useState<{ text: string; bad?: boolean }>({ text: '쓰는 대로 저장됩니다' });
  const now = useRef(event);
  const pending = useRef<string | null>(null);
  const timer = useRef(0);
  const flush = async () => {
    clearTimeout(timer.current);
    const body = pending.current;
    if (body === null) return;
    pending.current = null;
    try {
      const id = await saveBody(now.current.id, now.current.date, body);
      // 반복 일정은 처음 저장할 때 그날만 떨어져 나온다
      now.current = { ...now.current, id, body, ...(id !== now.current.id && { rrule: null, repeat_until: null }) };
      setState({ text: `${clock(minutesOf(nowWall())).padStart(5, '0')} 저장됨` });
    } catch (e) {
      pending.current ??= body;
      setState({ text: `저장하지 못했습니다. ${String(e)}`, bad: true });
    }
  };
  const rich = useRich(event.body, (body) => {
    pending.current = body;
    setState((s) => (s.bad ? s : { text: '저장 중' }));
    clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 600);
  }, '있었던 일을 이어서 적으세요. 캡처는 Ctrl V, 지금 시각은 Alt T');
  closing.current = async () => {
    await rich.settled();
    await flush();
    if (pending.current !== null) throw 0;
    return now.current;
  };
  useEffect(() => {
    rich.editor.commands.focus('end');
    const hide = () => void flush();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('blur', hide);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('blur', hide); };
  }, []);
  return (
    <>
      <div className="scr"><div className="paper">
        <h2><i className="dot" style={{ '--ec': colorOf(event) } as React.CSSProperties} />{event.title}</h2>
        <p className="sm">{whenText(event)}{event.location && `, ${event.location}`}{!!event.task && '. 할 일의 기록입니다'}{event.rrule && '. 반복 일정이지만 이 날짜에만 기록됩니다'}</p>
        <RichEditor rich={rich} />
      </div></div>
      <div className="ft">
        <span className={state.bad ? 'err' : 'sm'} role="status">{state.text}</span><span className="sp" />
        <button className="btn" onClick={() => navigator.clipboard.writeText(toMarkdown(rich.editor.getJSON())).then(() => say('마크다운으로 복사했습니다'), () => say('복사하지 못했습니다'))}>마크다운 복사</button>
        <button className="btn" data-edit>{event.task ? '할 일 편집' : '일정 편집'}</button>
        <button className="btn k" data-close>닫기</button>
      </div>
    </>
  );
}

export function Note() {
  const noting = useApp((s) => s.noting);
  const last = useLast(noting);
  const closing = useRef<() => Promise<Occurrence>>(undefined);
  const failed = useRef<unknown>(null);
  const close = async (then?: (o: Occurrence) => void) => {
    try {
      const o = await closing.current!();
      if (useApp.getState().noting !== noting) return;
      useApp.setState({ noting: null });
      if (o !== noting!.event) await refresh();
      then?.(o);
    } catch {
      if (failed.current === noting) return useApp.setState({ noting: null });
      failed.current = noting;
      say('저장하지 못했습니다. 내용을 복사해 두고 한 번 더 누르면 저장하지 않고 닫습니다');
    }
  };
  return (
    <Modal open={!!noting} label="기록" className="note" onClose={() => void close()}>
      <div style={{ display: 'contents' }} onClick={(e) => {
        const at = e.target as Element;
        if (at.closest('[data-close]')) void close();
        if (at.closest('[data-edit]')) void close(edit);
      }}>
        <button className="ib shut" aria-label="닫기" data-close><Icon name="x" /></button>
        {last && <Page key={last.key} event={last.event} closing={closing} />}
      </div>
    </Modal>
  );
}
