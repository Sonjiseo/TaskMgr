import { describe, expect, it } from 'vitest';
import { parseQuick } from './quick';
import { firstOn, readRule, repeatName, writeRule } from './repeat';

const cats = [['meet', '회의'], ['todo', '할 일'], ['base', '기본']].map(([id, name]) => ({ id, name, color: '#000000', visible: true }));
/** 2027-01-06 수요일 10:00 기준 */
const read = (t: string, now = '2027-01-06T10:00') => {
  const q = parseQuick(t, now, cats);
  const hm = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  const when = !q.timed ? '' : `${q.day.slice(5)}${q.last > q.day ? `~${q.last.slice(5)}` : ''}${q.start === null ? '' : ` ${hm(q.start)}~${hm(q.end)}`} `;
  return `${when}${q.title}${q.due ? ' 기한' : ''}${q.rrule ? ` ${q.rrule}` : ''}${q.category_id ? ` #${q.category_id}` : ''}${q.location ? ` @${q.location}` : ''}`;
};

describe('빠른 입력', () => {
  it.each([
    ['내일 오후 3시 팀 회의', '01-07 15:00~16:00 팀 회의'],
    ['다음 주 화요일 3시 반 면담 #회의', '01-12 15:30~16:30 면담 #meet'],
    ['1/8 10시~12시 교육', '01-08 10:00~12:00 교육'],
    ['3~4시 전화', '01-06 15:00~16:00 전화'],
    ['10~2시 워크숍', '01-07 10:00~14:00 워크숍'],
    ['오전 10시~1시 심사', '01-07 10:00~13:00 심사'],
    ['11시~오후 1시 점심', '01-06 11:00~13:00 점심'],
    ['1시~오후 2시 상담', '01-06 13:00~14:00 상담'],
    ['오후 2시~3시 30분 발표', '01-06 14:00~15:30 발표'],
    ['팀 회의 내일 14:00-15:30', '01-07 14:00~15:30 팀 회의'],
    ['9시에 출근 보고', '01-07 9:00~10:00 출근 보고'],
    ['금요일까지 보고서 제출 #할일', '01-08 보고서 제출 기한 #todo'],
    ['1월 5일~7일 출장', '01-05~01-07 출장'],
    ['1/30~2/2 휴가', '01-30~02-02 휴가'],
    ['매주 월요일 10시 주간회의', '01-11 10:00~11:00 주간회의 FREQ=WEEKLY'],
    ['매주 월수금 9시 운동', '01-06 9:00~10:00 운동 FREQ=WEEKLY;BYDAY=MO,WE,FR'],
    ['매주 화 목 10시 스탠드업', '01-07 10:00~11:00 스탠드업 FREQ=WEEKLY;BYDAY=TU,TH'],
    ['매주 화요일, 목요일 10시 스탠드업', '01-07 10:00~11:00 스탠드업 FREQ=WEEKLY;BYDAY=TU,TH'],
    ['매주 월,수 정리', '01-06 정리 FREQ=WEEKLY;BYDAY=MO,WE'],
    ['3주마다 금요일 2시 점검', '01-08 14:00~15:00 점검 FREQ=WEEKLY;INTERVAL=3'],
    ['매월 마지막 금요일 3시 정산', '01-29 15:00~16:00 정산 FREQ=MONTHLY;BYDAY=-1FR'],
    ['매월 둘째 주 화요일 회의', '01-12 회의 FREQ=MONTHLY;BYDAY=2TU'],
    ['매달 첫째 월요일 9시 조회', '02-01 9:00~10:00 조회 FREQ=MONTHLY;BYDAY=1MO'],
    ['매월 말일 마감', '01-31 마감 FREQ=MONTHLY;BYMONTHDAY=-1'],
    ['3일마다 물 주기', '01-06 물 주기 FREQ=DAILY;INTERVAL=3'],
    ['매주 월요일 일 정리', '01-11 일 정리 FREQ=WEEKLY'],
    ['매주 일일 보고', '일일 보고 FREQ=WEEKLY'],
    ['격주 목요일 오후 2시 회고', '01-07 14:00~15:00 회고 FREQ=WEEKLY;INTERVAL=2'],
    ['평일 9:30 스탠드업 15분', '01-06 9:30~9:45 스탠드업 FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR'],
    ['매월 25일 급여 확인', '01-25 급여 확인 FREQ=MONTHLY'],
    ['모레 2시 1시간 반 인터뷰 @3층회의실', '01-08 14:00~15:30 인터뷰 @3층회의실'],
    ['15일 마감', '01-15 마감'],
    ['2주 뒤 점검', '01-20 점검'],
    ['밤 11시~새벽 1시 배포', '01-06 23:00~25:00 배포'],
    ['03:30 야간 점검', '01-07 3:30~4:30 야간 점검'],
  ])('%s', (input, want) => expect(read(input)).toBe(want));

  it('날짜처럼 보이는 낱말은 제목으로 둔다', () => {
    for (const t of ['오늘의 할일 정리', '내일배움카드 신청', '3시장 조사', '2/30 자료', '1:1 면담 준비 25시', '매주보고 양식', '제품 30분 데모', '#없는태그 정리']) expect(read(t)).toBe(t.replace('2/30 자료', '자료 2/30'));
  });
  it('연말에는 내년으로, 일요일에는 다음 주를 바로 이어지는 주로 본다', () => {
    expect(read('1/5 시무식', '2026-12-29T10:00')).toBe('01-05 시무식');
    expect(parseQuick('1/5 시무식', '2026-12-29T10:00').day).toBe('2027-01-05');
    expect(read('다음 주 월요일 회의', '2027-01-10T10:00')).toBe('01-11 회의');
  });
});

describe('반복 규칙', () => {
  it('이름을 읽을 수 있게 적고, 읽은 규칙을 그대로 다시 쓴다', () => {
    for (const [rule, name] of [
      ['FREQ=WEEKLY;BYDAY=TU,TH', '매주 화·목요일'], ['FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,SU', '3주마다 월·일요일'], ['FREQ=MONTHLY;BYDAY=-1FR', '매월 마지막 금요일'],
      ['FREQ=MONTHLY;INTERVAL=2;BYDAY=2TU', '2개월마다 둘째 화요일'], ['FREQ=MONTHLY;BYMONTHDAY=-1', '매월 말일'], ['FREQ=DAILY;INTERVAL=3', '3일마다'], ['FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '평일마다'],
    ]) { expect(repeatName(rule)).toBe(name); expect(writeRule(readRule(rule)!)).toBe(rule); }
    expect([repeatName('FREQ=YEARLY;BYMONTH=3'), repeatName(null)]).toEqual(['사용자 지정 반복', '반복 안 함']);
  });
  it('저장할 때와 같은 첫날을 알려 준다', () => {
    expect([['FREQ=WEEKLY;BYDAY=TU,TH', '2027-01-06'], ['FREQ=WEEKLY;INTERVAL=3;BYDAY=MO', '2027-01-06'], ['FREQ=MONTHLY;BYDAY=2TU', '2027-01-13'], ['FREQ=MONTHLY;BYDAY=-1FR', '2027-01-06'], ['FREQ=WEEKLY', '2027-01-06']].map(([r, d]) => firstOn(r, d)))
      .toEqual(['2027-01-07', '2027-01-25', '2027-02-09', '2027-01-29', '2027-01-06']);
  });
});
