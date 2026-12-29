import { describe, expect, it } from 'vitest';
import { fillTitle, fromMarkdown, hashOf, looksLikeMarkdown, parseBody, toMarkdown, toSource } from './rich';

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

it('마크다운 원문으로 바꿨다가 돌아와도 글꼴, 색, 이미지 크기, 다이어그램이 남는다', () => {
  const look = { type: 'look', attrs: { f: 'batang', s: '20', c: 'red', b: null } };
  const content = [
    { type: 'paragraph', content: [{ type: 'text', text: '보통 ' }, { type: 'text', text: '꾸민 글', marks: [look] }, { type: 'text', text: ' 굵게', marks: [{ type: 'bold' }] }] },
    { type: 'image', attrs: { src: `asset://${'a'.repeat(64)}`, width: 320 } },
    { type: 'codeBlock', attrs: { language: 'plantuml' }, content: [{ type: 'text', text: '@startuml\n가 -> 나 : **부름**\n@enduml' }] },
  ];
  const source = toSource({ type: 'doc', content });
  expect(source).toContain('<span data-f="batang" data-s="20" data-c="red">꾸민 글</span>');
  expect(source).toContain('![|320](asset://');
  const back = fromMarkdown(source);
  expect(back.map((n) => n.type)).toEqual(['paragraph', 'image', 'codeBlock']);
  expect(back[0].content!.find((n) => n.text === '꾸민 글')?.marks).toEqual([{ type: 'look', attrs: { f: 'batang', s: '20', c: 'red', b: null } }]);
  expect(back[1].attrs?.width).toBe(320);
  expect(back[2]).toMatchObject(content[2]);
  expect(toSource({ type: 'doc', content: back })).toBe(source);
  // 밖으로 복사할 때는 이 앱에서만 쓰는 표시를 뺀다
  expect(toMarkdown({ type: 'doc', content })).not.toMatch(/span|asset/);
});
