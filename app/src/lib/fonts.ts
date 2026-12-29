/** 본문에서 고를 수 있는 글꼴. 앱에 들어 있어 인터넷 없이 보인다. 파일은 `src/fonts.css`에서 읽는다. */
export interface Font { id: string; name: string; note?: string; css: string }
export const FONTS: Font[] = [
  { id: 'pretendard', name: '프리텐다드', css: '"Pretendard Variable"' },
  { id: 'suit', name: 'SUIT', css: 'SUIT' },
  { id: 'wanted', name: '원티드 산스', css: '"Wanted Sans Variable"' },
  { id: 'noto', name: '노토 산스', css: '"Noto Sans KR Variable"' },
  { id: 'plex', name: 'IBM 플렉스 산스', css: '"IBM Plex Sans KR"' },
  { id: 'dodum', name: '고운돋움', css: '"Gowun Dodum"' },
  { id: 'batang', name: '고운바탕', note: '명조', css: '"Gowun Batang"' },
  { id: 'hahmlet', name: '함렛', note: '명조', css: '"Hahmlet Variable"' },
  { id: 'pen', name: '나눔손글씨 펜', note: '손글씨', css: '"Nanum Pen Script"' },
  { id: 'd2', name: 'D2Coding', note: '고정폭', css: 'D2Coding' },
  { id: 'malgun', name: '맑은 고딕', note: 'Windows', css: '"Malgun Gothic"' },
];
export const fontCss = (id: string | null | undefined) => {
  const f = FONTS.find((x) => x.id === id);
  return f && `${f.css},"Pretendard Variable","Malgun Gothic",sans-serif`;
};
export const SIZES = [12, 14, 16, 18, 20, 24, 28, 32, 40];

/** 글자색과 형광펜. 다른 프로그램에 붙여넣을 때 쓰는 색이고, 앱 안의 색은 어두운 화면에 맞춰 `style.css`에서 바꾼다. */
export const INKS: Record<string, [string, string]> = {
  red: ['빨강', '#c0281c'], orange: ['주황', '#a34f00'], green: ['초록', '#1d7a38'], blue: ['파랑', '#1a5fc4'], purple: ['보라', '#6d42c1'], pink: ['분홍', '#b32d7a'], gray: ['회색', '#666666'],
};
export const MARKS: Record<string, [string, string]> = {
  yellow: ['노랑', '#fff1a8'], green: ['초록', '#cdeed3'], blue: ['파랑', '#cfe3ff'], pink: ['분홍', '#ffd6e4'], gray: ['회색', '#e6e6e6'],
};
