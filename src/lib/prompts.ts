import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';

let rl: readline.Interface | null = null;

export function getRL(): readline.Interface {
  if (!rl) {
    rl = readline.createInterface({ input, output });
    rl.on('SIGINT', () => {
      console.log('\n已中断。');
      process.exit(130);
    });
  }
  return rl;
}

export async function ask(q: string): Promise<string> {
  return (await getRL().question(q)).trim();
}

export async function pause(msg = '按回车继续...'): Promise<void> {
  await getRL().question(msg);
}

/** 多行输入：每行一条，空行结束 */
export async function askLines(intro: string): Promise<string[]> {
  console.log(intro);
  const out: string[] = [];
  for (;;) {
    const line = (await getRL().question('')).trim();
    if (!line) break;
    out.push(line);
  }
  return out;
}

export async function askNumber(q: string, min: number, max: number, def: number): Promise<number> {
  for (;;) {
    const raw = await ask(q);
    if (!raw) return def;
    const n = Number(raw);
    if (Number.isInteger(n) && n >= min && n <= max) return n;
    console.log(`请输入 ${min}~${max} 之间的数字（直接回车 = ${def}）`);
  }
}

export function closeRL(): void {
  rl?.close();
  rl = null;
}
