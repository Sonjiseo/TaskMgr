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
}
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
  first_day: 0 | 1;
  weekend: boolean;
  work_start: number;
  work_end: number;
  remind: number;
  remind_day: number;
  /** 빠른 입력을 여는 전역 단축키. 비어 있으면 쓰지 않는다 */
  hotkey: string;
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
  | { cmd: 'add_category'; name: string; color: string }
  | { cmd: 'set_category'; category: Category }
  | { cmd: 'move_category'; id: string; by: number }
  | { cmd: 'delete_category'; id: string }
  | { cmd: 'add_template' | 'set_template'; template: Template }
  | { cmd: 'delete_template'; id: string }
  | { cmd: 'set_settings'; settings: Settings }
  | { cmd: 'undo' | 'backups' | 'backup_now' }
  | { cmd: 'restore_backup'; name: string };
