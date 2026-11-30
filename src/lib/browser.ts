import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium, type BrowserContext } from 'playwright';
import { log } from './log';

export type ChannelPref = 'auto' | 'chrome' | 'msedge' | 'chromium';

const LOCK_FILES = ['lockfile', 'SingletonLock', 'SingletonSocket', 'SingletonCookie', 'SingletonSymlink', 'DevToolsActivePort'];

/** 清掉上次异常退出留下的锁文件，否则 Chrome 会拒绝用同一个 profile 启动 */
export function cleanProfileLocks(profileDir: string): void {
  for (const f of LOCK_FILES) {
    try {
      fs.rmSync(path.join(profileDir, f), { force: true });
    } catch {
      /* 文件可能被占用，忽略 */
    }
  }
}

/**
 * 用持久化 profile 启动一个有头浏览器（默认 Chrome，没有就 Edge，再没有就 Playwright 自带 Chromium）。
 * 登录态存在 profileDir 里，关掉再开还在。
 */
export async function launchProfile(profileDir: string, pref: ChannelPref = 'auto'): Promise<BrowserContext> {
  fs.mkdirSync(profileDir, { recursive: true });
  cleanProfileLocks(profileDir);
  const order: Array<'chrome' | 'msedge' | 'chromium'> = pref === 'auto' ? ['chrome', 'msedge', 'chromium'] : [pref];
  let lastErr: unknown;
  for (const ch of order) {
    try {
      log(`launch browser: profile=${profileDir} channel=${ch}`);
      return await chromium.launchPersistentContext(profileDir, {
        channel: ch === 'chromium' ? undefined : ch,
        headless: false,
        viewport: null,
        locale: 'zh-CN',
        timezoneId: 'Asia/Shanghai',
        // 去掉 "Chrome 正受到自动测试软件的控制" 提示条；profile 是用户自己的，窗口看起来和平时一样
        ignoreDefaultArgs: ['--enable-automation'],
        acceptDownloads: true,
      });
    } catch (e) {
      lastErr = e;
      log(`launch failed (${ch}): ${e instanceof Error ? e.message.split('\n')[0] : e}`, 'warn');
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message.split('\n').slice(0, 3).join(' ') : String(lastErr);
  throw new Error(
    `无法启动浏览器。请确认已安装 Chrome 或 Edge；如果该 profile 的浏览器窗口还开着，请先关掉。\n${msg}\n仍不行可运行: npx playwright install chromium`,
  );
}

/** Windows / macOS / Linux 上本机常见浏览器路径检测 */
export function detectBrowsers(): string[] {
  const out: string[] = [];
  const pf = process.env.PROGRAMFILES ?? 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA ?? '';
  const candidates: Array<[string, string]> =
    process.platform === 'win32'
      ? [
          ['Chrome', path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe')],
          ['Chrome (x86)', path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe')],
          ['Chrome (用户目录)', local ? path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe') : ''],
          ['Edge', path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')],
          ['Edge (用户目录)', local ? path.join(local, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : ''],
        ]
      : process.platform === 'darwin'
        ? [
            ['Chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
            ['Edge', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
          ]
        : [
            ['Chrome', '/usr/bin/google-chrome'],
            ['Chrome', '/usr/bin/google-chrome-stable'],
            ['Chromium', '/usr/bin/chromium'],
          ];
  for (const [name, p] of candidates) {
    if (p && fs.existsSync(p)) out.push(`${name}: ${p}`);
  }
  return out;
}

export function openPath(p: string): void {
  try {
    const cmd = process.platform === 'win32' ? 'explorer' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    // 没有图形环境（比如 xdg-open 不存在）时静默失败，不能让进程崩掉
    const child = spawn(cmd, [p], { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
  } catch {
    /* ignore */
  }
}
