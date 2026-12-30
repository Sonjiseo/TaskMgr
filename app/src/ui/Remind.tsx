import { useApp } from '../state';
import { REMIND_OFF } from '../lib/types';
import { hoursText } from '../lib/dates';
import { Select } from './fields';
import type { IconName } from './parts';

const TIMED: [number, string][] = [[REMIND_OFF, '알리지 않음'], [0, '시작할 때'], [5, '5분 전'], [10, '10분 전'], [15, '15분 전'], [30, '30분 전'], [60, '1시간 전'], [120, '2시간 전'], [1440, '하루 전']];
/** 종일 일정은 시작하는 날 0시부터 센다 */
const ALL_DAY: [number, string][] = [[REMIND_OFF, '알리지 않음'], [-540, '당일 오전 9시'], [900, '전날 오전 9시'], [360, '전날 오후 6시'], [2340, '이틀 전 오전 9시'], [9540, '일주일 전 오전 9시']];
export const remindName = (m: number, allDay: boolean) => (allDay ? ALL_DAY : TIMED).find(([v]) => v === m)?.[1] ?? `${hoursText(Math.abs(m))} ${m < 0 ? '뒤' : '전'}`;

/** `value`가 없으면 설정을 따른다. `onPick`이 숫자만 받는 곳(설정)에서는 `base`를 끈다. */
export function RemindSelect({ value, allDay, onPick, base = true, icon, label = '알림' }: { value: number | null; allDay: boolean; onPick: (m: number | null) => void; base?: boolean; icon?: IconName; label?: string }) {
  const s = useApp((a) => a.settings);
  const list = allDay ? ALL_DAY : TIMED;
  const known = value === null || list.some(([v]) => v === value);
  return (
    <Select icon={icon} label={label} value={value === null ? 'base' : String(value)} onPick={(v) => onPick(v === 'base' ? null : +v)}
      options={[
        ...(base ? [{ value: 'base', name: remindName(allDay ? s.remind_day : s.remind, allDay), note: '기본' }] : []),
        ...list.map(([v, name]) => ({ value: String(v), name })),
        ...(known ? [] : [{ value: String(value), name: remindName(value, allDay) }]),
      ]} />
  );
}
