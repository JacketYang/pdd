import fs from 'node:fs';
import path from 'node:path';
import { DIR, stamp } from './paths';

export function writeJson(dir: string, name: string, data: unknown): string {
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, `${name}-${stamp()}.json`);
  fs.writeFileSync(p, JSON.stringify(data, null, 2));
  return p;
}

export const writeReport = (name: string, data: unknown): string => writeJson(DIR.reports, name, data);
export const writeCapture = (name: string, data: unknown): string => writeJson(DIR.captures, name, data);

/** 文件名带时间戳，字典序即时间序；取最新 */
export function latestFile(dir: string, prefix: string, ext = '.json'): string | null {
  if (!fs.existsSync(dir)) return null;
  const list = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith(ext))
    .sort();
  return list.length ? path.join(dir, list[list.length - 1]!) : null;
}

export function readJson<T>(p: string): T {
  return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
}

export function listFiles(dir: string, prefix: string, ext = '.json'): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith(ext))
    .sort()
    .map((f) => path.join(dir, f));
}
