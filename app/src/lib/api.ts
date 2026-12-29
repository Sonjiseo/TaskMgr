import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import type { Command } from './types';

const DEV = import.meta.env.VITE_API ?? 'http://127.0.0.1:1421';

/** 앱에서는 Tauri 명령으로, 브라우저에서 개발할 때는 `dev_server` 예제로 보낸다. */
export async function call<T = null>(command: Command): Promise<T> {
  if (isTauri()) return invoke<T>('call', { command });
  if (!import.meta.env.DEV) throw '앱 안에서만 쓸 수 있습니다';
  const res = await fetch(DEV, { method: 'POST', body: JSON.stringify(command) });
  const out = await res.json();
  if (!res.ok) throw out;
  return out;
}

export const pickBackupDir = () => invoke<boolean>('pick_backup_dir');
export const openBackupDir = () => invoke<void>('open_backup_dir');
export const inApp = isTauri();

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
