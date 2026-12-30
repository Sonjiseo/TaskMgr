import type { Holidays } from './holidays';
import type { Day, Wall } from './dates';

/** `src-tauri/src/model.rs`와 같은 모양 */
export interface EventInput {
  category_id: string;
  title: string;
  location: string;
  /** Tiptap JSON. 1단계에서 쓴 것은 일반 글자다. */
  body: string;
  all_day: boolean;
  start: Wall;
  end: Wall;
  rrule: string | null;
  repeat_until: Day | null;
  /** 시작하기 몇 분 전에 알릴지. 없으면 설정을 따르고, `REMIND_OFF`면 알리지 않는다 */
  remind: number | null;
  /** 카테고리를 공유해도 보내지 않는다 */
  private: boolean;
}
export const REMIND_OFF = -1;
export interface Occurrence extends EventInput {
  id: string;
  date: Day;
  /** 할 일을 달력에 놓은 것이면 원래 할 일. 이때 `id`는 `task:<할 일 ID>`다 */
  task?: Task;
  /** 구독한 일정이면 그 친구. 보기만 할 수 있다 */
  owner?: string;
  owner_name?: string;
  /** 친구가 붙인 카테고리 이름 */
  category?: string;
}

export type Level = 'busy' | 'title' | 'full';
export type Who = 'none' | 'some' | 'all';
/** 친구가 나에게 공개한 카테고리 */
export interface SharedCalendar { id: string; name: string; level: Level; fresh: boolean; sub: { color: string; visible: boolean } | null }
export interface Friend {
  /** 새로 공개하는 캘린더까지 모두 구독 */
  every: boolean;
  id: string; name: string; addr: string; code: string;
  /** 상대가 먼저 요청했는지 */
  asked: boolean; asked_at: number;
  /** `check`: 내가 번호를 확인해야 함, `wait`: 상대가 확인해야 함, `ended`: 상대가 끊음 */
  state: 'check' | 'wait' | 'on' | 'ended';
  seen_at: number | null; synced_at: number | null; error: string | null;
  calendars: SharedCalendar[];
  /** 일부 공개한 내 카테고리 가운데 이 친구에게 보여주는 것 */
  grants: string[];
}
export interface Sharing { rev: number; on: boolean; port: number; name: string; /** 이 PC의 IPv4 주소. 네트워크에 연결되지 않았으면 없다 */ addr: string | null; trouble: string | null; friends: Friend[]; open: Record<string, { who: Who; level: Level }> }
export type ShareCommand =
  | { cmd: 'state' | 'sync' | 'seen' }
  | { cmd: 'events'; from: Day; to: Day }
  | { cmd: 'search'; q: string }
  | { cmd: 'setup'; on: boolean; port: number; name: string }
  | { cmd: 'request'; addr: string }
  | { cmd: 'confirm' | 'remove_friend'; id: string }
  | { cmd: 'rename_friend'; id: string; name: string }
  | { cmd: 'open'; category: string; who: Who; level: Level }
  | { cmd: 'grant'; friend: string; category: string; on: boolean }
  | { cmd: 'subscribe_all'; friend: string; on: boolean }
  | { cmd: 'subscribe'; friend: string; calendar: string; on: boolean }
  | { cmd: 'set_sub'; friend: string; calendar: string; color: string; visible: boolean }
  | { cmd: 'copy'; owner: string; id: string; date: Day; category_id: string };

export interface Task {
  id: string;
  category_id: string;
  title: string;
  body: string;
  due: Day | null;
  start: Wall | null;
  minutes: number;
  done_at: Wall | null;
  remind: number | null;
}
export interface Results {
  events: (Occurrence & { snippet: string })[];
  tasks: (Task & { snippet: string })[];
}
export interface Alert { id: string; date: Day; title: string; text: string; end: Wall }
export type Scope = 'one' | 'next' | 'all';
export interface Category {
  id: string;
  name: string;
  color: string;
  visible: boolean;
}
export interface TrashItem {
  id: string;
  scope: Scope;
  days_left: number;
  event: Occurrence;
}
export interface Template {
  id: string;
  name: string;
  /** `{날짜}`는 일정 날짜로 바뀐다 */
  title: string;
  category_id: string;
  minutes: number;
  body: string;
}
export interface Settings {
  /** 색과 모양. `themes.ts`에 있다. */
  design: 'minimal' | 'vivid' | 'soft' | 'nord' | 'rose' | 'latte' | 'solar' | 'contrast';
  /** 밝기 */
  theme: 'auto' | 'light' | 'dark';
  /** 비어 있으면 테마의 색을 쓴다 */
  accent: string;
  shape: 'soft' | 'solid' | 'bar';
  motion: boolean;
  density: 'normal' | 'cozy' | 'tight';
  /** 화면 전체의 크기 */
  scale: 'normal' | 'small';
  /** 일정을 눌렀을 때 나오는 미리보기의 크기 */
  preview: 'small' | 'normal' | 'large';
  first_day: 0 | 1;
  weekend: boolean;
  work_start: number;
  work_end: number;
  remind: number;
  remind_day: number;
  /** 빠른 입력을 여는 전역 단축키. 비어 있으면 쓰지 않는다 */
  hotkey: string;
  /** 장소를 적을 때 전에 쓴 장소를 보여 준다 */
  places: boolean;
  holidays: boolean;
  holiday_auto: boolean;
  /** 회사에서 정한 공휴일 주소나 파일 */
  holiday_from: string;
  /** 본문의 기본 글꼴. 비어 있으면 Pretendard */
  font: string;
  tray: boolean;
  autostart: boolean;
}
export interface Data {
  settings: Settings;
  categories: Category[];
  counts: Record<string, number>;
  events: Occurrence[];
  tasks: Task[];
  trash: TrashItem[];
  templates: Template[];
  holidays: Holidays;
}
export interface Backups {
  dir: string;
  list: { name: string; daily: boolean; bytes: number; at: Wall }[];
}
export const BASE_CATEGORY = 'base';

export type Command =
  | { cmd: 'load'; from: Day; to: Day }
  | { cmd: 'create_event'; event: EventInput }
  | { cmd: 'update_event'; id: string; date: Day; scope: Scope; event: EventInput }
  | { cmd: 'set_body'; id: string; date: Day; body: string }
  | { cmd: 'delete_event'; id: string; date: Day; scope: Scope }
  | { cmd: 'restore_event'; id: string }
  | { cmd: 'purge'; ids: string[] }
  | { cmd: 'add_task' | 'set_task'; task: Task }
  | { cmd: 'delete_task'; id: string }
  | { cmd: 'search'; q: string }
  | { cmd: 'places' }
  | { cmd: 'add_category'; name: string; color: string }
  | { cmd: 'set_category'; category: Category }
  | { cmd: 'move_category'; id: string; by: number }
  | { cmd: 'delete_category'; id: string }
  | { cmd: 'add_template' | 'set_template'; template: Template }
  | { cmd: 'delete_template'; id: string }
  | { cmd: 'set_holiday'; day: Day; name: string | null }
  | { cmd: 'import_holidays'; text: string }
  | { cmd: 'set_settings'; settings: Settings }
  | { cmd: 'undo' | 'redo' | 'backups' | 'backup_now' }
  | { cmd: 'restore_backup'; name: string };
