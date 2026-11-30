import fs from 'node:fs';
import path from 'node:path';
import { DIR, ensureDirs } from './paths';

let logFile: string | null = null;

function currentLogFile(): string {
  if (!logFile) {
    ensureDirs();
    logFile = path.join(DIR.logs, `cli-${new Date().toISOString().slice(0, 10)}.log`);
  }
  return logFile;
}

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

/** 写日志文件并打印（debug 只写文件） */
export function log(msg: string, level: LogLevel = 'info'): void {
  const line = `${new Date().toISOString()} [${level}] ${msg}`;
  try {
    fs.appendFileSync(currentLogFile(), line + '\n');
  } catch {
    /* 日志写不进去也不能影响主流程 */
  }
  if (level === 'debug') return;
  console.log(level === 'info' ? msg : `[${level}] ${msg}`);
}

/** 面向用户的提示：不带时间戳、不写日志 */
export function say(msg = ''): void {
  console.log(msg);
}

export function rule(title = ''): void {
  console.log('');
  console.log(`──── ${title} ────`);
}
