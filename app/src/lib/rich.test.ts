import { describe, expect, it } from 'vitest';
import { fillTitle, fromMarkdown, hashOf, looksLikeMarkdown, parseBody, toMarkdown } from './rich';

const md = `# 제목

본문 **굵게** *기울임* \`코드\` [링크](https://example.com/a)

- 하나
- 둘
  - 안쪽

1. 첫째
2. 둘째

- [ ] 할 일
- [x] 끝낸 일

> 인용

\`\`\`
const a = 1 < 2;
\`\`\`

| 이름 | 값 |
| --- | --- |
| 가 | 1 |`;

describe('본문', () => {
  it('마크다운을 읽고 다시 내보내도 같은 내용이다', () => {
    const doc = { type: 'doc', content: fromMarkdown(md) };
    expect(doc.content.map((n) => n.type).filter((t) => t !== 'paragraph')).toEqual(['heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock', 'table']);
    const out = toMarkdown(doc);
    for (const part of ['# 제목', '**굵게**', '[링크](https://example.com/a)', '- 하나', '  - 안쪽', '1. 첫째', '- [ ] 할 일', '- [x] 끝낸 일', '> 인용', 'const a = 1 < 2;']) expect(out).toContain(part);
    expect(fromMarkdown(out).map((n) => n.type)).toEqual(doc.content.map((n) => n.type));
  });
  it('줄바꿈을 지킨다', () => {
    expect(JSON.stringify(fromMarkdown('- 가\n\n나\n다'))).toContain('hardBreak');
  });
  it('이미지 주소는 링크로, 저장한 이미지는 글자로 바꾼다', () => {
    expect(JSON.stringify(fromMarkdown('![그림](https://example.com/a.png)'))).not.toContain('"image"');
    expect(toMarkdown({ type: 'doc', content: [{ type: 'image', attrs: { src: `asset://${'a'.repeat(64)}` } }] })).toBe('(이미지)');
  });
  it('예전 메모를 문단으로 읽는다', () => {
    expect(parseBody('가\n\n나').content?.length).toBe(3);
    expect(parseBody('{"type":"doc" 아님').content?.[0].content?.[0].text).toBe('{"type":"doc" 아님');
  });
  it('마크다운인지 알아본다', () => {
    expect(['# 제목', '- 목록', '1. 하나', '가 **나** 다', '| a | b |'].every(looksLikeMarkdown)).toBe(true);
    expect(['그냥 글', '#태그', '3-4시', '-5도', '2027. 1. 5'].some(looksLikeMarkdown)).toBe(false);
  });
  it('저장한 이미지 주소만 인정한다', () => {
    expect(hashOf(`asset://${'0'.repeat(64)}`)).toBe('0'.repeat(64));
    expect([`asset://${'0'.repeat(63)}`, 'https://a.com/b.png', 'asset://../x', null].map(hashOf)).toEqual([null, null, null, null]);
  });
  it('템플릿 제목의 날짜', () => expect(fillTitle('회의 {날짜}', '2027-01-05')).toBe('회의 1/5'));
});
