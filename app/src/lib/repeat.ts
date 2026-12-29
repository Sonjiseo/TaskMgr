export const REPEATS: [rule: string, name: string][] = [
  ['', '반복 안 함'],
  ['FREQ=DAILY', '매일'],
  ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '평일마다'],
  ['FREQ=WEEKLY', '매주'],
  ['FREQ=WEEKLY;INTERVAL=2', '2주마다'],
  ['FREQ=MONTHLY', '매월'],
  ['FREQ=YEARLY', '매년'],
];
export const repeatName = (rule: string | null) => REPEATS.find(([r]) => r === (rule ?? ''))?.[1] ?? '사용자 지정 반복';
/** 날짜를 옮겨도 규칙 자체는 달라지지 않는 반복. 하루를 끌어 옮기면 그날만 바꾸는 뜻이다. */
export const everyDay = (rule: string | null) => !!rule && /FREQ=DAILY|BYDAY=MO,TU,WE,TH,FR/.test(rule);
