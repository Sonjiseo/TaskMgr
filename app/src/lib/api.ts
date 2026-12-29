import { invoke, isTauri } from '@tauri-apps/api/core';
import type { Command } from './types';

/** 앱에서는 Tauri 명령으로, 브라우저에서 개발할 때는 `dev_server` 예제로 보낸다. */
export async function call<T = null>(command: Command): Promise<T> {
  if (isTauri()) return invoke<T>('call', { command });
  if (!import.meta.env.DEV) throw '앱 안에서만 쓸 수 있습니다';
  const res = await fetch(import.meta.env.VITE_API ?? 'http://127.0.0.1:1421', { method: 'POST', body: JSON.stringify(command) });
  const out = await res.json();
  if (!res.ok) throw out;
  return out;
}

export const pickBackupDir = () => invoke<boolean>('pick_backup_dir');
export const openBackupDir = () => invoke<void>('open_backup_dir');
export const inApp = isTauri();
