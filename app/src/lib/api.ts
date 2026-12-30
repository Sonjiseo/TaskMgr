import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { Alert, Command, EventInput, ShareCommand } from './types';

const DEV = import.meta.env.VITE_API ?? 'http://127.0.0.1:1421';

/** 앱에서는 Tauri 명령으로, 브라우저에서 개발할 때는 `dev_server` 예제로 보낸다. */
async function send<T>(to: 'call' | 'share_call', path: string, command: unknown): Promise<T> {
  if (isTauri()) return invoke<T>(to, { command });
  if (!import.meta.env.DEV) throw '앱 안에서만 쓸 수 있습니다';
  const res = await fetch(DEV + path, { method: 'POST', body: JSON.stringify(command) });
  const out = await res.json();
  if (!res.ok) throw out;
  return out;
}
export const call = <T = null>(command: Command) => send<T>('call', '', command);
export const share = <T = null>(command: ShareCommand) => send<T>('share_call', '/share', command);

export type Ask = { kind: 'compose'; event: EventInput } | { kind: 'open' | 'alert'; alert: Alert } | { kind: 'notice'; text: string };
/** 트레이, 단축키, 알림에서 화면에 부탁한 일 */
export function onAsk(run: (a: Ask) => void) {
  if (!inApp) return () => {};
  const take = () => void invoke<Ask[]>('take_asks').then((l) => l.forEach(run));
  const off = listen('ask', take);
  take();
  return () => void off.then((f) => f());
}
/** 공휴일을 받아 온다. 받지 못하면 `false` */
export const updateHolidays = async (): Promise<boolean> => (inApp ? invoke('update_holidays') : (await fetch(`${DEV}/holidays`, { method: 'POST' })).json());
/** 뒤에서 공휴일을 새로 받았을 때 */
export const onHolidays = (run: () => void) => { if (inApp) void listen('holidays', run); };
/** 작은 입력창에서 넣은 것이 있을 때 */
export const onChanged = (run: () => void) => { if (inApp) void listen('changed', run); };

/** 달력 없이 뜨는 작은 입력창. 브라우저에서는 주소에 `?quick=event`를 붙여 연다 */
export type QuickKind = 'event' | 'task';
const asked = new URLSearchParams(location.search).get('quick');
export const isQuick = asked !== null;
/** 트레이나 단축키로 열 때마다 */
export function onQuick(run: (kind: QuickKind) => void) {
  if (!inApp) return void run(asked === 'task' ? 'task' : 'event');
  const take = () => void invoke<QuickKind | null>('take_quick').then((k) => k && run(k));
  void listen('quick', take).then(take);
}
export const quickShow = (height: number, open: boolean, dark: boolean) => { if (inApp) void invoke('quick_show', { height, open, dark }); };
export const quickHide = () => { if (inApp) void invoke('quick_hide'); };
export const quickMore = (event: EventInput) => { if (inApp) void invoke('quick_more', { event }); };
export const snooze = (alert: Alert) => invoke<void>('snooze', { alert });
export const testAlert = () => invoke<void>('test_alert');
/** 단축키와 자동 시작을 저장된 설정에 맞추고, 되지 않은 이유를 돌려준다 */
export const applySystem = () => (inApp ? invoke<string[]>('apply_system') : Promise.resolve([]));

/** 화면 전체의 크기. 브라우저의 확대/축소와 같아서 요소의 배치가 어긋나지 않는다 */
export const applyScale = (scale: string) => { if (inApp) void invoke('set_scale', { scale }); };

export const pickBackupDir = () => invoke<boolean>('pick_backup_dir');
export const openBackupDir = () => invoke<void>('open_backup_dir');
export const inApp = isTauri();
/** 앱에서만 보이는 것을 보일지. 브라우저에서 시험할 때는 `localStorage.unibody`로 켠다 */
export const asApp = inApp || (import.meta.env.DEV && localStorage.getItem('unibody') === 'true');

/** 이미지를 저장하고 해시를 돌려준다. */
export async function saveImage(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (inApp) return invoke<string>('save_image', bytes);
  const res = await fetch(`${DEV}/image`, { method: 'POST', body: bytes });
  const out = await res.json();
  if (!res.ok) throw out;
  return out;
}
export const imageUrl = (hash: string) => (inApp ? convertFileSrc(hash, 'img') : `${DEV}/img/${hash}`);
export const openLink = async (url: string) => { inApp ? await invoke<void>('open_link', { url }) : window.open(url, '_blank', 'noopener'); };
