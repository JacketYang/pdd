import fs from 'node:fs';
import path from 'node:path';
import { DIR, ensureDirs } from './paths';
import { ask } from './prompts';
import { say } from './log';

export interface Profile {
  name: string;
  dir: string;
}

function safeName(n: string): boolean {
  return /^[A-Za-z0-9_-]{1,32}$/.test(n);
}

export function profileDirFor(prefix: string, name: string): string {
  return path.join(DIR.profiles, `${prefix}-${name}`);
}

export function listProfiles(prefix: string): string[] {
  ensureDirs();
  if (!fs.existsSync(DIR.profiles)) return [];
  return fs
    .readdirSync(DIR.profiles, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith(`${prefix}-`))
    .map((d) => d.name.slice(prefix.length + 1))
    .sort();
}

/** 固定名字的 profile（如 1688），不存在就创建 */
export function ensureProfile(prefix: string, name: string): Profile {
  ensureDirs();
  const dir = profileDirFor(prefix, name);
  fs.mkdirSync(dir, { recursive: true });
  return { name, dir };
}

async function createProfile(prefix: string): Promise<Profile> {
  for (;;) {
    const n = await ask('输入新 profile 名称（例如 store1，只用字母/数字/-/_）: ');
    if (safeName(n)) return ensureProfile(prefix, n);
    say('名称不合法，重新输入。');
  }
}

/**
 * 选择或新建一个店铺 profile。
 */
export async function chooseProfile(prefix: string, label = '店铺'): Promise<Profile> {
  const existing = listProfiles(prefix);
  if (!existing.length) {
    say(`还没有${label} profile，先创建一个。`);
    return createProfile(prefix);
  }
  say(`已有${label} profile:`);
  existing.forEach((n, i) => say(`  [${i + 1}] ${n}`));
  say('  [n] 新建');
  const a = (await ask('选择（输入数字或 n）: ')).toLowerCase();
  if (a !== 'n') {
    const i = Number(a);
    if (Number.isInteger(i) && i >= 1 && i <= existing.length) {
      return ensureProfile(prefix, existing[i - 1]!);
    }
  }
  return createProfile(prefix);
}
