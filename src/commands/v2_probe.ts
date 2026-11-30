import { launchProfile } from '../lib/browser';
import type { CaptureFile, CapturedEntry } from '../lib/capture';
import { DIR } from '../lib/paths';
import { log, rule, say } from '../lib/log';
import { askNumber, pause } from '../lib/prompts';
import { chooseProfile } from '../lib/profiles';
import { latestFile, readJson, writeReport } from '../lib/report';
import { SIG_HEADER_NAME } from '../lib/summary';
import { redactHeaders, redactUrl } from '../lib/redact';
import { headerOf, sleep, topKeys, truncate, tryParseJson } from '../lib/util';
import type { Request } from 'playwright';

const BACKEND_HOME = 'https://mms.pinduoduo.com/';

type ProbeResult =
  | {
      ok: true;
      status: number;
      statusText: string;
      url: string;
      redirected: boolean;
      responseHeaders: Record<string, string>;
      body: string;
      bodyLength: number;
      ms: number;
    }
  | { ok: false; error: string };

interface Candidate {
  entry: CapturedEntry;
  count: number;
}

/**
 * V2：接口探针。
 * 在已登录的商家后台页面上下文里用 fetch 重放一个只读接口，看：
 *  1. 能不能通（状态码 / 业务错误）
 *  2. 页面有没有自动给我们的请求加签名头（决定上传端能不能走"页面签名 + 直接发请求"）
 *  3. 和原始请求相比我们缺了哪些头
 */
export async function v2Probe(): Promise<void> {
  rule('V2 接口探针（页面内 fetch 是否自动带签名）');

  const capturePath = latestFile(DIR.captures, 'v1-');
  if (!capturePath) {
    say('没找到 V1 的录制文件，请先运行 [2] V1 录制。');
    return;
  }
  const cap = readJson<CaptureFile>(capturePath);
  say(`使用录制: ${capturePath}`);

  const candidates = pickCandidates(cap);
  if (!candidates.length) {
    say('录制里没有找到可重放的只读接口（状态 200 的 xhr/fetch）。');
    return;
  }

  say('');
  say('候选只读接口（来自 V1 录制，按出现次数）:');
  candidates.slice(0, 10).forEach((c, i) => {
    const e = c.entry;
    const resKeys = e.responseBody?.json ? topKeys(e.responseBody.json, 6).join(',') : '-';
    say(`  [${i + 1}] ${e.method} ${e.host}${e.path.slice(0, 60)}   ×${c.count}  res{${resKeys}}  原始签名头[${e.requestHeaders ? Object.keys(e.requestHeaders).filter((k) => SIG_HEADER_NAME.test(k)).join(',') : '-'}]`);
  });
  const idx = await askNumber('选择要重放的接口编号', 1, Math.min(candidates.length, 10), 1);
  const target = candidates[idx - 1]!.entry;

  const profile = await chooseProfile('pdd', '店铺');
  say(`\n启动浏览器（profile: ${profile.name}）...`);
  const ctx = await launchProfile(profile.dir);
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(BACKEND_HOME, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log(`open backend: ${String(e).split('\n')[0]}`, 'warn'));
    say('确认浏览器里是已登录状态（能看到后台首页）。如果掉了，先扫码登录。');
    await pause('  确认后按回车 → ');

    // 页面钩子线索：fetch/XHR 是否被改写、有没有签名相关脚本
    const hookHints = await page
      .evaluate(() => {
        const nativeFetch = /\{\s*\[native code\]\s*\}/.test(Function.prototype.toString.call(window.fetch));
        const nativeXhrSend = /\{\s*\[native code\]\s*\}/.test(Function.prototype.toString.call(XMLHttpRequest.prototype.send));
        const nativeXhrOpen = /\{\s*\[native code\]\s*\}/.test(Function.prototype.toString.call(XMLHttpRequest.prototype.open));
        const scripts = Array.from(document.scripts)
          .map((s) => s.src)
          .filter((s) => /anti|sign|sec|pfps|risk|captcha|slide|verify|font|finger/i.test(s))
          .slice(0, 10);
        const globals = Object.getOwnPropertyNames(window).filter((k) => /anti|sign|pfps|sec|_|\$/i.test(k)).slice(0, 40);
        return { nativeFetch, nativeXhrOpen, nativeXhrSend, scripts, globals, ua: navigator.userAgent, webdriver: navigator.webdriver };
      })
      .catch((e) => ({ error: String(e) }));

    // 抓我们自己那次 fetch 实际发出去的请求头
    const sent: { headers: Record<string, string> | null; at: number } = { headers: null, at: 0 };
    const onReq = (r: Request): void => {
      if (r.url() === target.url || r.url() === redactUrl(target.url)) {
        sent.at = Date.now();
        void r
          .allHeaders()
          .then((h) => {
            sent.headers = redactHeaders(h);
          })
          .catch(() => undefined);
      }
    };
    ctx.on('request', onReq);

    const body = target.requestBody?.json ?? (target.requestBody?.form ? target.requestBody.form : undefined);
    const rawText = body === undefined ? target.requestBody?.text : undefined;
    const contentType = target.requestBody?.contentType;

    say('\n在页面上下文里发请求...');
    const result: ProbeResult = await page.evaluate(
      async (args: { url: string; method: string; body: unknown; rawText?: string; contentType?: string }): Promise<ProbeResult> => {
        try {
          const headers: Record<string, string> = { accept: 'application/json, text/plain, */*' };
          const init: RequestInit = { method: args.method, credentials: 'include', headers };
          if (args.body !== undefined) {
            headers['content-type'] = args.contentType?.split(';')[0] ?? 'application/json';
            init.body = JSON.stringify(args.body);
          } else if (args.rawText !== undefined) {
            headers['content-type'] = args.contentType ?? 'text/plain';
            init.body = args.rawText;
          }
          const t0 = Date.now();
          const res = await fetch(args.url, init);
          const text = await res.text();
          const resHeaders: Record<string, string> = {};
          res.headers.forEach((v, k) => {
            resHeaders[k] = v;
          });
          return {
            ok: true,
            status: res.status,
            statusText: res.statusText,
            url: res.url,
            redirected: res.redirected,
            responseHeaders: resHeaders,
            body: text.slice(0, 6000),
            bodyLength: text.length,
            ms: Date.now() - t0,
          };
        } catch (e) {
          return { ok: false, error: String(e) };
        }
      },
      { url: target.url, method: target.method, body, rawText, contentType },
    );
    await sleep(1500);
    ctx.off('request', onReq);

    // 比对请求头
    const originalNames = target.requestHeaders ? Object.keys(target.requestHeaders).map((k) => k.toLowerCase()) : [];
    const sentHeaders = sent.headers;
    const oursNames = sentHeaders ? Object.keys(sentHeaders).map((k) => k.toLowerCase()) : [];
    const missing = originalNames.filter((k) => !oursNames.includes(k) && k !== 'content-length');
    const extra = oursNames.filter((k) => !originalNames.includes(k) && k !== 'content-length');
    const ourSig = oursNames.filter((k) => SIG_HEADER_NAME.test(k));
    const origSig = originalNames.filter((k) => SIG_HEADER_NAME.test(k));
    const bodyParsed = result.ok ? tryParseJson(result.body) : undefined;
    const looksLikeAuthError =
      !!result &&
      'ok' in result &&
      result.ok &&
      (result.status === 401 ||
        result.status === 403 ||
        /登录|login|unauthor|未登录|expired/i.test(result.body.slice(0, 2000)) ||
        (result.redirected && /login/i.test(result.url)));
    const looksLikeBusinessError =
      !!bodyParsed &&
      typeof bodyParsed === 'object' &&
      bodyParsed !== null &&
      (('success' in bodyParsed && (bodyParsed as { success: unknown }).success === false) ||
        ('error_code' in bodyParsed && Number((bodyParsed as { error_code: unknown }).error_code) !== 0) ||
        ('errorCode' in bodyParsed && Number((bodyParsed as { errorCode: unknown }).errorCode) !== 0));

    let verdict: string;
    if (!result.ok) verdict = `✗ fetch 本身失败: ${result.error}`;
    else if (looksLikeAuthError) verdict = `✗ 被当成未登录/无权限（${result.status}）——页面内 fetch 可能缺签名或 CSRF 头，看下面缺头列表`;
    else if (result.status >= 400) verdict = `✗ HTTP ${result.status}`;
    else if (looksLikeBusinessError) verdict = `△ HTTP 通了，但接口返回业务错误（可能缺参数/签名）——看响应体`;
    else if (origSig.length && ourSig.length) verdict = `✓ 接口通，且页面自动给我们的请求加了签名头 [${ourSig.join(',')}] —— 上传端可以走"页面签名 + 直接发请求"`;
    else if (origSig.length && !ourSig.length) verdict = `✓ 接口通，原始请求有签名头 [${origSig.join(',')}] 但我们的没有也放行了 —— 该接口不校验签名；发布接口是否校验要看 V3`;
    else verdict = `✓ 接口通（该接口原本就没有签名头，无法判断钩子；发布接口是否需要签名要看 V3）`;

    const report = {
      kind: 'v2-probe',
      version: 1,
      createdAt: new Date().toISOString(),
      store: profile.name,
      captureUsed: capturePath,
      target: { id: target.id, method: target.method, url: target.url, phase: target.phase, originalStatus: target.status, originalHeaders: target.requestHeaders, originalBody: target.requestBody },
      hookHints,
      sent: sentHeaders ? { headers: sentHeaders, missingComparedToOriginal: missing, extraComparedToOriginal: extra } : { note: '未能抓到我们发出的请求（可能被 service worker 或页面拦截）' },
      result,
      resultTopKeys: bodyParsed && typeof bodyParsed === 'object' ? topKeys(bodyParsed) : [],
      verdict,
    };
    const reportPath = writeReport(`v2-${profile.name}`, report);

    rule('V2 结果');
    say(`目标: ${target.method} ${target.url.slice(0, 120)}`);
    say('');
    say('页面钩子线索:');
    if ('error' in hookHints) say(`  (获取失败: ${hookHints.error})`);
    else {
      say(`  window.fetch 是否原生: ${hookHints.nativeFetch ? '是（未被改写）' : '否（被页面 JS 改写过 → 很可能就是签名钩子）'}`);
      say(`  XMLHttpRequest.send/open 是否原生: ${hookHints.nativeXhrSend && hookHints.nativeXhrOpen ? '是' : '否（被改写过）'}`);
      say(`  navigator.webdriver: ${hookHints.webdriver}`);
      say(`  可疑脚本: ${hookHints.scripts.length ? hookHints.scripts.map((s) => s.replace(/^https?:\/\//, '').slice(0, 70)).join('\n            ') : '无'}`);
      say(`  可疑全局变量: ${hookHints.globals.length ? hookHints.globals.join(', ').slice(0, 300) : '无'}`);
    }
    say('');
    say('我们的请求:');
    if (sentHeaders) {
      const entries = Object.entries(sentHeaders).filter(([k]) => k.toLowerCase() !== 'cookie');
      say(`  实际发出的头: ${entries.map(([k, v]) => `${k}=${v.length > 40 ? v.slice(0, 40) + '…' : v}`).join('\n                ')}`);
      say(`  cookie: ${headerOf(sentHeaders, 'cookie') ?? '(无)'}`);
      say(`  原始请求有而我们没有的头: ${missing.length ? missing.join(', ') : '无'}`);
      say(`  我们有而原始没有的头: ${extra.length ? extra.join(', ') : '无'}`);
      say(`  我们的签名头: ${ourSig.length ? ourSig.join(', ') : '无'}；原始的签名头: ${origSig.length ? origSig.join(', ') : '无'}`);
    } else say('  (未抓到)');
    say('');
    say('响应:');
    if (result.ok) {
      say(`  HTTP ${result.status} ${result.statusText}  ${result.ms}ms  ${result.redirected ? `(重定向到 ${result.url.slice(0, 80)})` : ''}  body ${result.bodyLength} 字节`);
      say(`  响应头: ${Object.entries(result.responseHeaders)
        .map(([k, v]) => `${k}=${v.length > 50 ? v.slice(0, 50) + '…' : v}`)
        .join('\n          ')}`);
      say(`  响应体前 600 字: ${truncate(result.body.replace(/\s+/g, ' '), 600)}`);
      if (bodyParsed && typeof bodyParsed === 'object') say(`  响应顶层键: ${topKeys(bodyParsed).join(', ')}`);
    } else say(`  失败: ${result.error}`);
    say('');
    say(`结论: ${verdict}`);
    say(`报告: ${reportPath}`);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

function pickCandidates(cap: CaptureFile): Candidate[] {
  const ok = cap.entries.filter(
    (e) =>
      e.kind === 'api' &&
      e.status === 200 &&
      /pinduoduo|pddpic|yangkeduo/i.test(e.host) &&
      !/upload|login|logout|captcha|sms|verify|sign|password|qrcode|risk|slide|\.js$|\.css$/i.test(e.path) &&
      (e.method === 'GET' || (e.method === 'POST' && (e.requestBody?.json !== undefined || e.requestBody?.form !== undefined || e.requestBody?.text !== undefined))) &&
      e.responseBody?.json !== undefined,
  );
  const groups = new Map<string, Candidate>();
  for (const e of ok) {
    const key = `${e.method} ${e.host}${e.path}`;
    const g = groups.get(key);
    if (g) g.count++;
    else groups.set(key, { entry: e, count: 1 });
  }
  return [...groups.values()].sort((a, b) => (a.entry.method === 'GET' ? 0 : 1) - (b.entry.method === 'GET' ? 0 : 1) || b.count - a.count);
}
