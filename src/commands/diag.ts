import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { zipSync } from 'fflate';
import { execSync } from 'node:child_process';
import { openPath } from '../lib/browser';
import { DATA_DIR, DIR, stamp } from '../lib/paths';
import { rule, say } from '../lib/log';
import { pause } from '../lib/prompts';
import { formatBytes } from '../lib/util';

function walk(dir: string, base: string, out: Record<string, string>): void {
  if (!fs.existsSync(dir)) return;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, d.name);
    const rel = path.posix.join(base, d.name);
    if (d.isDirectory()) walk(abs, rel, out);
    else if (d.isFile()) out[rel] = abs;
  }
}

/**
 * 导出诊断包：reports + captures（含截图/HTML）+ logs + 环境信息 → 一个 zip。
 * 不包含 profiles/（浏览器登录态）。captures 里的 cookie/签名在录制时已脱敏。
 */
export async function exportDiag(): Promise<void> {
  rule('导出诊断包');
  const files: Record<string, string> = {};
  walk(DIR.reports, 'reports', files);
  walk(DIR.captures, 'captures', files);
  walk(DIR.logs, 'logs', files);

  const system = {
    time: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch} ${JSON.stringify({ release: os.release(), hostname: os.hostname() })}`,
    dataDir: DATA_DIR,
    repoHead: gitHead(),
    files: Object.keys(files).length,
  };
  const payload: Record<string, Uint8Array> = {};
  let total = 0;
  for (const [rel, abs] of Object.entries(files)) {
    const buf = fs.readFileSync(abs);
    total += buf.length;
    payload[rel] = new Uint8Array(buf);
  }
  payload['system.json'] = new Uint8Array(Buffer.from(JSON.stringify(system, null, 2)));

  const zipped = zipSync(payload, { level: 6 });
  const out = path.join(DATA_DIR, `pdd-uploader-diag-${stamp()}.zip`);
  fs.writeFileSync(out, zipped);
  const mb = (zipped.length / 1024 / 1024).toFixed(1);
  say(`文件数 ${Object.keys(files).length}，原始 ${formatBytes(total)}，压缩后 ${mb} MB`);
  say(`诊断包: ${out}`);
  say('（不含浏览器登录态 profiles/ 目录；cookie/签名在录制时已脱敏）');
  await pause('按回车打开所在文件夹 → ');
  openPath(DATA_DIR);
}

function gitHead(): string {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 }).toString().trim();
  } catch {
    return 'unknown';
  }
}
