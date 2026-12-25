import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function defaultDataDir(): string {
  const env = process.env.PDD_UPLOADER_DATA_DIR;
  if (env && env.trim()) return path.resolve(env.trim());
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'pdd-uploader');
  }
  return path.join(os.homedir(), '.pdd-uploader');
}

/** 数据目录：登录态、数据库、截图、报告都在这里；代码目录保持干净 */
export const DATA_DIR = defaultDataDir();
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const DIR = {
  profiles: path.join(DATA_DIR, 'profiles'),
  captures: path.join(DATA_DIR, 'captures'),
  screens: path.join(DATA_DIR, 'captures', 'screens'),
  html: path.join(DATA_DIR, 'captures', 'html'),
  reports: path.join(DATA_DIR, 'reports'),
  logs: path.join(DATA_DIR, 'logs'),
} as const;

export function ensureDirs(): void {
  for (const d of Object.values(DIR)) fs.mkdirSync(d, { recursive: true });
}

/** 文件名用的时间戳：20261130-153012 */
export function stamp(d: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
