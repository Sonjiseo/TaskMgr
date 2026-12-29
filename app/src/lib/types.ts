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
}
export interface Occurrence extends EventInput {
  id: string;
  date: Day;
}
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
}
export interface Data {
  settings: Settings;
  categories: Category[];
  counts: Record<string, number>;
  events: Occurrence[];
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
  | { cmd: 'add_category'; name: string; color: string }
  | { cmd: 'set_category'; category: Category }
  | { cmd: 'move_category'; id: string; by: number }
  | { cmd: 'delete_category'; id: string }
  | { cmd: 'add_template' | 'set_template'; template: Template }
  | { cmd: 'delete_template'; id: string }
  | { cmd: 'set_settings'; settings: Settings }
  | { cmd: 'undo' | 'backups' | 'backup_now' }
  | { cmd: 'restore_backup'; name: string };
