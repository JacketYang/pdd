import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright';
import { analyze1688, countImgTags, printAnalysis, verdictOf, type AlibabaAnalysis, type DomImage, type SniffedItem, type V0Verdict } from '../lib/alibaba1688';
import { launchProfile } from '../lib/browser';
import { DIR, stamp } from '../lib/paths';
import { log, rule, say } from '../lib/log';
import { askLines, pause } from '../lib/prompts';
import { ensureProfile } from '../lib/profiles';
import { redactJson } from '../lib/redact';
import { writeCapture, writeReport } from '../lib/report';
import { attachApiSniffer } from '../lib/sniff';
import { formatBytes, parseOfferId, sleep, tryParseJson } from '../lib/util';

const HOME = 'https://www.1688.com/';
const API_HOSTS = /1688\.com|alicdn\.com|taobao\.com/;
const JSONP_HOSTS = /h5api\.m\.(1688|taobao)\.com/;

export interface PageInfo {
  inputUrl: string;
  offerId: string;
  finalUrl: string;
  title: string;
  status: number | null;
  looksLikeCaptcha: boolean;
  screenshot: string | null;
  htmlFile: string | null;
  /** 完整接口正文落盘文件（本地，脱敏） */
  bodyFile: string | null;
  iframes: Array<{ url: string; htmlBytes: number; imgTags: number; file?: string }>;
  /** 页面实际加载的图片数（resourceType=image） */
  loadedImages: number;
  apiCount: number;
  apiErrors: string[];
  /** 序列化后 ≥30KB 的 window 全局变量及大小（window.context 是 1688 页面的 SSR 数据） */
  windowGlobals: Record<string, number>;
  contextBytes: number | null;
}

export interface V0Report {
  kind: 'v0-1688';
  version: 2;
  createdAt: string;
  profile: string;
  offers: Array<{ page: PageInfo; analysis: AlibabaAnalysis; verdict: V0Verdict }>;
  notes: string[];
}

/** 完整正文文件（captures/，本地用；发诊断包时会带上，已脱敏） */
interface BodyFile {
  kind: 'v0-1688-bodies';
  version: 2;
  offerId: string;
  createdAt: string;
  /** window.context 等 SSR 数据（JSON 可序列化时） */
  globals?: Record<string, unknown>;
  items: Array<{
    n: number;
    url: string;
    method?: string;
    postData?: string;
    status?: number;
    contentType?: string;
    resourceType: string;
    size?: number;
    error?: string;
    body: { json: unknown } | { text: string } | null;
  }>;
}

function redactBody(text: string | undefined): BodyFile['items'][number]['body'] {
  if (!text) return null;
  const json = tryParseJson(text);
  if (json !== undefined) return { json: redactJson(json, { full: true, identities: true }) };
  return { text };
}

function writeBodies(offerId: string, items: SniffedItem[], globals: Record<string, unknown>): string {
  const file: BodyFile = {
    kind: 'v0-1688-bodies',
    version: 2,
    offerId,
    createdAt: new Date().toISOString(),
    globals,
    items: items.map((it, n) => ({
      n,
      url: it.url,
      method: it.method,
      postData: it.postData,
      status: it.status,
      contentType: it.contentType,
      resourceType: it.resourceType ?? 'xhr',
      size: it.size,
      error: it.error,
      body: redactBody(it.text),
    })),
  };
  return writeCapture(`v0-bodies-${offerId}`, file);
}

interface ProbeResult {
  page: PageInfo;
  items: SniffedItem[];
  html: string | null;
  domImages: DomImage[];
  context: unknown;
  priceTexts: string[];
}

interface PageData {
  context?: string;
  globals: Record<string, string>;
  globalsRaw: Record<string, number>;
  priceTexts: string[];
}

/** 一步步滚到底，触发懒加载（详情区、推荐区都是滚到才请求） */
async function scrollToBottom(page: Page): Promise<void> {
  for (let i = 0; i < 30; i++) {
    const done = await page
      .evaluate(() => {
        window.scrollBy(0, 900);
        return window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 50;
      })
      .catch(() => true);
    await sleep(300);
    if (done) break;
  }
  await sleep(2000);
}

/** 取 window.context（1688 页面 SSR 数据）+ 其它大全局变量 + 页面价格文字 */
async function collectPageData(page: Page): Promise<PageData> {
  return page
    .evaluate((): PageData => {
      const out: PageData = { globals: {}, globalsRaw: {}, priceTexts: [] };
      const w = window as unknown as Record<string, unknown>;
      const big: Array<[string, unknown]> = [];
      try {
        const c = JSON.stringify(w.context);
        if (c) out.context = c.length > 16 * 1024 * 1024 ? c.slice(0, 16 * 1024 * 1024) : c;
      } catch {
        out.context = undefined;
      }
      for (const k of Object.getOwnPropertyNames(w)) {
        if (k === 'context') continue;
        let v: unknown;
        try {
          v = w[k];
        } catch {
          continue;
        }
        if (!v || typeof v !== 'object') continue;
        if (v instanceof Node) continue;
        try {
          const s = JSON.stringify(v);
          if (s && s.length >= 30000) out.globalsRaw[k] = s.length;
          if (s && s.length >= 30000 && big.length < 5) big.push([k, JSON.parse(s)]);
        } catch {
          /* 不可序列化 / 循环引用，跳过 */
        }
      }
      for (const [k, v] of big) out.globals[k] = JSON.stringify(v).slice(0, 8 * 1024 * 1024);
      for (const el of Array.from(document.querySelectorAll('[class*="price"],[class*="Price"]'))) {
        const t = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (t && t.length <= 60) out.priceTexts.push(t);
      }
      out.priceTexts = [...new Set(out.priceTexts)].slice(0, 40);
      return out;
    })
    .catch((): PageData => ({ globals: {}, globalsRaw: {}, priceTexts: [] }));
}

async function probePage(ctx: BrowserContext, url: string): Promise<ProbeResult> {
  const offerId = parseOfferId(url) ?? `x${Date.now() % 100000}`;
  const page = await ctx.newPage();
  const sniff = attachApiSniffer(page, API_HOSTS, JSONP_HOSTS);
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => {
    say(`  打开失败: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    return null;
  });
  await sleep(5000);
  // 滚两下触发懒加载（主图轮播），再一路滚到底触发详情区
  await page.mouse.wheel(0, 1200).catch(() => undefined);
  await sleep(1500);
  await scrollToBottom(page);
  const title = await page.title().catch(() => '');
  const finalUrl = page.url();
  const pageData = await collectPageData(page);
  await sniff.flush();
  sniff.detach();

  // DOM 里真正渲染出来的大图（naturalWidth ≥ 200）：主图轮播一般都在这里
  const domImages = await page
    .evaluate(() =>
      Array.from(document.images)
        .map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight, alt: i.alt || undefined }))
        .filter((x) => x.w >= 200 && x.h >= 200 && x.src)
        .slice(0, 80) as DomImage[],
    )
    .catch(() => [] as DomImage[]);

  // iframe：1688 的详情描述常放在 iframe 里，单独存一份
  const iframes: PageInfo['iframes'] = [];
  const frames = page.frames().filter((f) => f !== page.mainFrame());
  for (const [i, f] of frames.slice(0, 6).entries()) {
    const u = f.url();
    if (!/^https?:/.test(u)) continue;
    const content = await f.content().catch(() => '');
    const rec = { url: u, htmlBytes: content.length, imgTags: countImgTags(content) } as PageInfo['iframes'][number];
    if (content.length > 200) {
      try {
        fs.mkdirSync(DIR.html, { recursive: true });
        rec.file = path.join(DIR.html, `${stamp()}-pc-${offerId}-frame${i}.html`);
        fs.writeFileSync(rec.file, content);
      } catch {
        rec.file = undefined;
      }
    }
    iframes.push(rec);
  }

  fs.mkdirSync(DIR.screens, { recursive: true });
  let screenshot: string | null = null;
  try {
    screenshot = path.join(DIR.screens, `${stamp()}-pc-${offerId}.png`);
    await page.screenshot({ path: screenshot, timeout: 15000 });
  } catch {
    screenshot = null;
  }
  let html: string | null = null;
  let htmlFile: string | null = null;
  try {
    html = await page.content();
    fs.mkdirSync(DIR.html, { recursive: true });
    htmlFile = path.join(DIR.html, `${stamp()}-pc-${offerId}.html`);
    fs.writeFileSync(htmlFile, html);
    // window.context 序列化失败（循环引用等）时，退而保存它的原始 <script> 文本
    if (pageData.context === undefined) {
      const m = /<script[^>]*>\s*window\.contextPath[\s\S]*?<\/script>/i.exec(html);
      if (m) fs.writeFileSync(path.join(DIR.html, `${stamp()}-pc-${offerId}-context.js`), m[0]);
    }
  } catch {
    html = null;
  }
  await page.close().catch(() => undefined);

  const items: SniffedItem[] = sniff.items;
  const context = pageData.context ? tryParseJson(pageData.context) : undefined;
  const globals: Record<string, unknown> = { ...(context !== undefined ? { context } : {}) };
  for (const [k, v] of Object.entries(pageData.globals)) {
    const parsed = tryParseJson(v);
    if (parsed !== undefined) globals[k] = parsed;
  }
  const bodyFile = writeBodies(offerId, items, globals);
  const info: PageInfo = {
    inputUrl: url,
    offerId,
    finalUrl,
    title,
    status: resp?.status() ?? null,
    looksLikeCaptcha: /_____tmd_____|punish|captcha|滑动验证|security-check|login\.taobao|login\.1688/i.test(finalUrl + ' ' + title),
    screenshot,
    htmlFile,
    bodyFile,
    iframes,
    loadedImages: sniff.imageUrls.length,
    apiCount: items.length,
    apiErrors: items.filter((i) => i.error).map((i) => `${i.url.slice(0, 80)}: ${i.error}`),
    windowGlobals: pageData.globalsRaw,
    contextBytes: pageData.context?.length ?? null,
  };
  return { page: info, items, html, domImages, context, priceTexts: pageData.priceTexts };
}

function printPage(p: PageInfo): void {
  say(`\n  [${p.offerId}] ${p.finalUrl}`);
  say(`      标题: ${p.title || '(无)'}   HTTP ${p.status ?? '?'}   ${p.looksLikeCaptcha ? '⚠ 疑似验证码/登录页' : ''}`);
  say(`      接口 ${p.apiCount} 个，加载图片 ${p.loadedImages} 张，iframe ${p.iframes.length} 个${p.apiErrors.length ? `，读取失败 ${p.apiErrors.length} 个` : ''}`);
  for (const f of p.iframes) say(`      iframe: ${f.url.replace(/^https?:\/\//, '').slice(0, 90)}  ${formatBytes(f.htmlBytes)}  <img×${f.imgTags}`);
  say(`      截图: ${p.screenshot ? path.basename(p.screenshot) : '(失败)'}   HTML: ${p.htmlFile ? path.basename(p.htmlFile) : '(失败)'}`);
  say(`      window.context: ${p.contextBytes ? formatBytes(p.contextBytes) : '(取不到)'}${Object.keys(p.windowGlobals).length ? `   其它大全局变量: ${Object.entries(p.windowGlobals).map(([k, v]) => `${k}(${formatBytes(v)})`).join(', ')}` : ''}`);
  say(`      接口正文（本地）: ${path.basename(p.bodyFile!)}`);
}

/**
 * V0：1688 数据源探测（第二版）。
 * 打开 1~3 个详情页，把页面上所有接口的完整响应正文落盘，再自动分析：
 *   - 解析 queryOfferSkuSelectorModel → SKU / 阶梯价 / 起批量
 *   - 在所有正文 + HTML 里按"值"找图片列表、详情 HTML、类目字段（不再按键名猜）
 */
export async function v0Probe(): Promise<void> {
  rule('V0 1688 数据源探测');
  say('目的：确认从 1688 详情页能拿到完整商品数据（SKU、阶梯价、起批量、主图、详情图、类目、运费），');
  say('并把每个字段在数据里的位置找出来。不涉及任何拼多多操作。');
  say('');

  const profile = ensureProfile('1688', 'main');
  say('启动浏览器（profile: 1688-main）...');
  const ctx = await launchProfile(profile.dir);
  try {
    const home = ctx.pages()[0] ?? (await ctx.newPage());
    await home.goto(HOME, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log(`open 1688: ${String(e).split('\n')[0]}`, 'warn'));
    say('');
    say('建议先登录 1688（数据更全、不容易出滑块）。登录后回到这里按回车。');
    await pause('  登录完成（或不需要登录）按回车 → ');

    say('');
    const urls = await askLines('粘贴 1~3 个商品的 1688 详情页链接（形如 https://detail.1688.com/offer/xxxxxxxx.html），每行一个，空行结束:');
    if (!urls.length) {
      say('没有输入链接，退出。');
      return;
    }
    const picked = urls.slice(0, 3).filter((u) => parseOfferId(u));
    if (!picked.length) {
      say('没有识别到有效的 1688 详情页链接。');
      return;
    }

    const offers: V0Report['offers'] = [];
    for (const url of picked) {
      say(`\n打开 ${url}  （等 12 秒让接口和图片加载完）`);
      const r = await probePage(ctx, url);
      const analysis = analyze1688(r.items, r.html, r.page.offerId, r.domImages, { context: r.context, priceTexts: r.priceTexts });
      offers.push({ page: r.page, analysis, verdict: verdictOf(analysis) });
    }

    const notes: string[] = [];
    if (offers.some((o) => o.page.looksLikeCaptcha)) notes.push('有页面像验证码/登录页，建议登录后重试');
    if (offers.every((o) => !o.verdict.sku)) notes.push('一个 SKU 都没解析出来——看截图确认页面是否正常');
    if (offers.every((o) => !o.verdict.mainImageCandidates.length)) notes.push('主图列表未定位');
    if (offers.every((o) => !o.verdict.detailCandidates.length)) notes.push('详情图未定位');
    if (offers.every((o) => !o.verdict.categoryCandidates.length)) notes.push('商品类目未定位');

    const report: V0Report = { kind: 'v0-1688', version: 2, createdAt: new Date().toISOString(), profile: profile.name, offers, notes };
    const reportPath = writeReport('v0-1688', report);

    rule('V0 结果');
    for (const o of offers) {
      printPage(o.page);
      printAnalysis(o.analysis, o.analysis.html?.domImageCount ?? 0);
      const v = o.verdict;
      say(`\n  ⇒ SKU ${v.sku ? '✓' : '✗'}(${v.skuCount})   主图 ${v.mainImageCandidates.length ? '✓' : '✗'}   详情 ${v.detailCandidates.length ? '✓' : '✗'}   类目 ${v.categoryCandidates.length ? '✓' : '✗'}`);
    }
    say('');
    say('━━ 汇总 ━━');
    for (const n of notes) say(`  ! ${n}`);
    say(`  摘要报告（发给我）: ${reportPath}`);
    say(`  接口完整正文: ${offers.map((o) => path.basename(o.page.bodyFile!)).join(', ')}（在 captures/，本地；需要时用 [5] 打包）`);
    say('');
    say('把 reports/ 下最新的 v0-1688-*.json 内容贴给我即可（太大就运行 [5] 导出诊断包发 zip）。');
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
