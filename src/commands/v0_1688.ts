import fs from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { launchProfile } from '../lib/browser';
import { findKeyPaths } from '../lib/jsonwalk';
import { DIR, stamp } from '../lib/paths';
import { log, rule, say } from '../lib/log';
import { askLines, pause } from '../lib/prompts';
import { ensureProfile } from '../lib/profiles';
import { writeCapture, writeReport } from '../lib/report';
import { attachApiSniffer, type Sniffed } from '../lib/sniff';
import { formatBytes, parseOfferId, sleep, topKeys, tryParseJson } from '../lib/util';

const HOME = 'https://www.1688.com/';
const API_HOSTS = /1688\.com|alicdn\.com|taobao\.com/;
const JSONP_HOSTS = /h5api\.m\.(1688|taobao)\.com/;

/** 想在数据里定位的字段 → 键名正则 */
const PATTERNS: Record<string, RegExp> = {
  offerId: /^(offerId|offerID|offer|itemId|id)$/i,
  title: /^(subject|title|offerTitle|goodsName|name)$/i,
  sku: /^(sku|skus|skuInfo|skuInfoList|skuInfoMap|skuList|skuModel|skuProps|skuPropList|skuProperty|saleProp|salePropList)$/i,
  price: /price/i,
  tier: /priceRange|priceRanges|tier|beginAmount|minOrderQuantity|mixAmount|saleRange|amountConsistency/i,
  image: /^(imageList|images|image|img|imgs|mainImage|imageUrls|pic|pics|carousel|whiteImage|skuImage|imageUrl|thumbUrl|imageUrlList)$/i,
  detail: /detail|desc|description/i,
  freight: /freight|shipping|postage|sendGoods|unitWeight/i,
  category: /category|catName|catID|categoryId/i,
  stock: /canBookCount|amount|quantity|stock|inventory|supplyQuantity/i,
};

export interface ApiSummary {
  url: string;
  status: number;
  contentType: string;
  size?: number;
  topKeys: string[];
  keyPaths: Record<string, string[]>;
  error?: string;
}

export interface PageProbe {
  inputUrl: string;
  offerId: string | null;
  finalUrl: string;
  title: string;
  status: number | null;
  looksLikeCaptcha: boolean;
  screenshot: string | null;
  htmlFile: string | null;
  globals: Record<string, number>;
  dumps: Record<string, { file: string; bytes: number; topKeys: string[]; keyPaths: Record<string, string[]> } | { error: string }>;
  api: ApiSummary[];
}

export interface V0Report {
  kind: 'v0-1688';
  version: 1;
  createdAt: string;
  profile: string;
  pc: PageProbe[];
  wap: PageProbe[];
  verdict: {
    pcGlobalsWithData: string[];
    pcApiWithData: string[];
    wapApiWithData: string[];
    found: Record<string, boolean>;
    notes: string[];
  };
}

function summarizeApi(items: Sniffed[]): ApiSummary[] {
  return items.map((it) => {
    const parsed = it.text ? tryParseJson(it.text) : undefined;
    const keyPaths = parsed === undefined ? {} : findKeyPaths(parsed, PATTERNS, { maxHits: 12, maxNodes: 200000 });
    return {
      url: it.url,
      status: it.status,
      contentType: it.contentType,
      size: it.size,
      topKeys: parsed === undefined ? [] : topKeys(parsed),
      keyPaths,
      error: it.error,
    };
  });
}

/** 把页面上可能带商品数据的全局变量找出来并落盘 */
async function dumpGlobals(page: Page, offerId: string): Promise<{ globals: Record<string, number>; dumps: PageProbe['dumps'] }> {
  const globals = await page
    .evaluate(() => {
      const out: Record<string, number> = {};
      for (const k of Object.getOwnPropertyNames(window)) {
        if (!/^__|data|init|INIT|Data|State|state|config|Config/.test(k)) continue;
        try {
          const s = JSON.stringify((window as unknown as Record<string, unknown>)[k]);
          if (s) out[k] = s.length;
        } catch {
          out[k] = -1; // 循环引用 / 不可序列化
        }
      }
      return out;
    })
    .catch(() => ({}) as Record<string, number>);

  const dumps: PageProbe['dumps'] = {};
  for (const [k, size] of Object.entries(globals)) {
    if (size < 2000) continue;
    if (size > 80 * 1024 * 1024) {
      dumps[k] = { error: `too large (${formatBytes(size)})` };
      continue;
    }
    try {
      const s = await page.evaluate((key: string) => {
        try {
          return 'OK:' + JSON.stringify((window as unknown as Record<string, unknown>)[key]);
        } catch (e) {
          return 'ERR:' + String(e);
        }
      }, k);
      if (s.startsWith('ERR:')) {
        dumps[k] = { error: s.slice(4) };
        continue;
      }
      const text = s.slice(3);
      const file = path.join(DIR.captures, `v0-${offerId}-${k.replace(/[^A-Za-z0-9_]/g, '_')}.json`);
      fs.writeFileSync(file, text);
      const parsed = tryParseJson(text);
      dumps[k] = {
        file,
        bytes: text.length,
        topKeys: parsed === undefined ? [] : topKeys(parsed),
        keyPaths: parsed === undefined ? {} : findKeyPaths(parsed, PATTERNS, { maxHits: 12, maxNodes: 300000 }),
      };
    } catch (e) {
      dumps[k] = { error: String(e) };
    }
  }
  return { globals, dumps };
}

async function probePage(ctx: import('playwright').BrowserContext, url: string, label: string): Promise<PageProbe> {
  const offerId = parseOfferId(url) ?? `x${Date.now() % 100000}`;
  const page = await ctx.newPage();
  const sniff = attachApiSniffer(page, API_HOSTS, JSONP_HOSTS);
  const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => {
    say(`  打开失败: ${e instanceof Error ? e.message.split('\n')[0] : e}`);
    return null;
  });
  await sleep(5000);
  // 滚一下触发懒加载
  await page.mouse.wheel(0, 1500).catch(() => undefined);
  await sleep(1500);
  const title = await page.title().catch(() => '');
  const finalUrl = page.url();
  await sniff.flush();
  sniff.detach();

  fs.mkdirSync(DIR.screens, { recursive: true });
  let screenshot: string | null = null;
  try {
    screenshot = path.join(DIR.screens, `${stamp()}-${label}-${offerId}.png`);
    await page.screenshot({ path: screenshot, timeout: 15000 });
  } catch {
    screenshot = null;
  }
  let htmlFile: string | null = null;
  try {
    const html = await page.content();
    fs.mkdirSync(DIR.html, { recursive: true });
    htmlFile = path.join(DIR.html, `${stamp()}-${label}-${offerId}.html`);
    fs.writeFileSync(htmlFile, html);
  } catch {
    htmlFile = null;
  }

  const { globals, dumps } = await dumpGlobals(page, offerId);
  const api = summarizeApi(sniff.items);
  await page.close().catch(() => undefined);

  return {
    inputUrl: url,
    offerId: parseOfferId(url),
    finalUrl,
    title,
    status: resp?.status() ?? null,
    looksLikeCaptcha: /_____tmd_____|punish|captcha|滑动验证|security-check/i.test(finalUrl + ' ' + title),
    screenshot,
    htmlFile,
    globals,
    dumps,
    api,
  };
}

function hasData(p: PageProbe): boolean {
  const dumpHit = Object.values(p.dumps).some((d) => 'keyPaths' in d && (d.keyPaths.sku?.length || d.keyPaths.price?.length));
  const apiHit = p.api.some((a) => a.keyPaths.sku?.length || a.keyPaths.price?.length);
  return dumpHit || apiHit;
}

function printProbe(label: string, p: PageProbe): void {
  say(`\n  [${label}] ${p.inputUrl}`);
  say(`      标题: ${p.title || '(无)'}   状态: ${p.status ?? '?'}   ${p.looksLikeCaptcha ? '⚠ 疑似验证码/风控页' : ''}`);
  const gk = Object.entries(p.globals).sort((a, b) => b[1] - a[1]).slice(0, 6);
  say(`      页面全局变量候选: ${gk.length ? gk.map(([k, v]) => `${k}(${v < 0 ? '不可序列化' : formatBytes(v)})`).join(', ') : '无'}`);
  for (const [k, d] of Object.entries(p.dumps)) {
    if (!('keyPaths' in d)) {
      say(`      ${k}: 无法导出 (${d.error.slice(0, 60)})`);
      continue;
    }
    say(`      ${k}: 已导出 ${formatBytes(d.bytes)} → ${path.basename(d.file)}`);
    for (const [name, paths] of Object.entries(d.keyPaths)) {
      if (paths.length) say(`          ${name.padEnd(9)} ${paths.slice(0, 4).join('  ')}${paths.length > 4 ? `  …+${paths.length - 4}` : ''}`);
    }
  }
  const withData = p.api.filter((a) => Object.values(a.keyPaths).some((v) => v.length));
  say(`      接口响应: ${p.api.length} 个，其中含商品字段的 ${withData.length} 个`);
  for (const a of withData.slice(0, 5)) {
    say(`          ${a.url.replace(/^https?:\/\//, '').slice(0, 90)}  [${a.status}] ${a.size ? formatBytes(a.size) : ''}`);
    for (const [name, paths] of Object.entries(a.keyPaths)) {
      if (paths.length) say(`              ${name.padEnd(9)} ${paths.slice(0, 3).join('  ')}${paths.length > 3 ? `  …+${paths.length - 3}` : ''}`);
    }
  }
}

/**
 * V0：1688 数据源探测。
 * 打开 1~3 个详情页（PC + wap），导出页面全局数据与接口响应，定位 SKU/价格/图片/详情/运费的字段路径。
 */
export async function v0Probe(): Promise<void> {
  rule('V0 1688 数据源探测');
  say('目的：确认从 1688 详情页能拿到完整商品数据（SKU、阶梯价、起批量、图片、详情、运费），');
  say('并定位每个字段在数据里的位置。不涉及任何拼多多操作。');
  say('');

  const profile = ensureProfile('1688', 'main');
  say(`启动浏览器（profile: 1688-main）...`);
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

    const pc: PageProbe[] = [];
    const wap: PageProbe[] = [];
    for (const url of picked) {
      const id = parseOfferId(url)!;
      say(`\n打开 PC 页 ${url}`);
      pc.push(await probePage(ctx, url, 'pc'));
      const wapUrl = `https://m.1688.com/offer/${id}.html`;
      say(`打开 wap 页 ${wapUrl}`);
      wap.push(await probePage(ctx, wapUrl, 'wap'));
    }

    const found: Record<string, boolean> = {};
    for (const k of Object.keys(PATTERNS)) {
      found[k] = [...pc, ...wap].some((p) =>
        Object.values(p.dumps).some((d) => 'keyPaths' in d && d.keyPaths[k]?.length) || [...pc, ...wap].some((p) => p.api.some((a) => a.keyPaths[k]?.length)),
      );
    }
    const notes: string[] = [];
    if (pc.some((p) => p.looksLikeCaptcha)) notes.push('PC 页出现疑似验证码/风控页，建议登录后重试或放慢节奏');
    if (!found.sku) notes.push('没有定位到 SKU 字段——可能数据在未导出的变量里，或需要登录');
    if (!found.tier) notes.push('没有定位到阶梯价/起批量字段');
    if (!found.detail) notes.push('没有定位到详情字段');

    const report: V0Report = {
      kind: 'v0-1688',
      version: 1,
      createdAt: new Date().toISOString(),
      profile: profile.name,
      pc,
      wap,
      verdict: {
        pcGlobalsWithData: pc.flatMap((p) => Object.entries(p.dumps).filter(([, d]) => 'keyPaths' in d).map(([k]) => k)),
        pcApiWithData: pc.flatMap((p) => p.api.filter((a) => Object.values(a.keyPaths).some((v) => v.length)).map((a) => a.url)),
        wapApiWithData: wap.flatMap((p) => p.api.filter((a) => Object.values(a.keyPaths).some((v) => v.length)).map((a) => a.url)),
        found,
        notes,
      },
    };
    const apiCapturePath = writeCapture(`v0-api-${stamp()}`, { pc: pc.map((p) => ({ url: p.inputUrl, api: p.api })), wap: wap.map((p) => ({ url: p.inputUrl, api: p.api })) });
    const reportPath = writeReport('v0-1688', report);

    rule('V0 结果');
    pc.forEach((p) => printProbe('PC', p));
    wap.forEach((p) => printProbe('WAP', p));
    say('');
    say('字段定位汇总:');
    for (const [k, v] of Object.entries(found)) say(`  ${v ? '✓' : '✗'} ${k}`);
    for (const n of notes) say(`  ! ${n}`);
    say('');
    say(`接口响应汇总（本地）: ${apiCapturePath}`);
    say(`摘要报告（发给我）  : ${reportPath}`);
    say('');
    say(`数据是否够用: ${[...pc, ...wap].some(hasData) ? '✓ 至少有一个来源拿到了商品数据' : '✗ 没拿到，看截图和报告'}`);
  } finally {
    await ctx.close().catch(() => undefined);
  }
}
