import type { CaptureFile, CapturedEntry } from './capture';
import { inc, isRecord, topKeys, topN } from './util';

export interface SignatureHeaderInfo {
  name: string;
  count: number;
  hosts: string[];
  samplePrefix: string;
  firstTs: number;
}

export interface EndpointSummary {
  method: string;
  host: string;
  path: string;
  count: number;
  statuses: number[];
  phases: string[];
  requestContentTypes: string[];
  responseContentTypes: string[];
  requestKeys: string[];
  responseKeys: string[];
  hasMultipartFile: boolean;
  sampleUrl: string;
  sampleEntryId: number;
  sampleRequestHeaderNames: string[];
  signatureHeaderNames: string[];
  firstTs: number;
  lastTs: number;
}

export interface CandidateIds {
  publish: number[];
  imageUpload: number[];
  categoryTemplate: number[];
  authOrUser: number[];
  goodsList: number[];
}

export interface CaptureSummary {
  kind: 'capture-summary';
  version: 1;
  createdAt: string;
  capture: string;
  meta: Record<string, unknown>;
  durationMs: number;
  markers: CaptureFile['markers'];
  navigations: CaptureFile['navigations'];
  screens: CaptureFile['screens'];
  htmlDumps: CaptureFile['htmlDumps'];
  stats: {
    total: number;
    byKind: Record<string, number>;
    byMethod: Record<string, number>;
    byPhase: Record<string, number>;
    byHost: Record<string, number>;
    errors: number;
  };
  signatureHeaders: Record<string, SignatureHeaderInfo>;
  endpoints: EndpointSummary[];
  timeline: Array<{ id: number; ts: number; phase: string; method: string; path: string; status?: number; req?: string; res?: string }>;
  candidates: CandidateIds;
}

/** 签名类请求头的名字特征（cookie 单独处理，不算签名） */
export const SIG_HEADER_NAME = /anti|sign|token|nonce|csrf/i;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isInterestingEntry(e: Pick<CapturedEntry, 'kind' | 'method'>): boolean {
  return e.kind === 'api' || !SAFE_METHODS.has(e.method);
}

function bodyAsText(e: CapturedEntry): string {
  const b = e.requestBody;
  if (!b) return '';
  if (b.json !== undefined) return JSON.stringify(b.json).slice(0, 40000);
  if (b.form) return JSON.stringify(b.form).slice(0, 40000);
  return (b.text ?? b.rawText ?? '').slice(0, 40000);
}

function responseAsText(e: CapturedEntry): string {
  const b = e.responseBody;
  if (!b) return '';
  if (b.json !== undefined) return JSON.stringify(b.json).slice(0, 40000);
  return (b.text ?? '').slice(0, 40000);
}

/** 启发式：按路径 / 请求体 / 响应体关键字猜接口用途。只是提示，最终以人工读 capture 为准。 */
export function classifyEntries(entries: CapturedEntry[]): CandidateIds {
  const ids = (pred: (e: CapturedEntry) => boolean): number[] => entries.filter(pred).map((e) => e.id);
  const api = (e: CapturedEntry): boolean => isInterestingEntry(e);
  const uploadish = /upload|image|img|pic|oss|cos\.|cdn\./i;
  return {
    publish: ids(
      (e) =>
        api(e) &&
        e.method === 'POST' &&
        !/upload|search|suggest|draft|oss|cos\.|captcha|login/i.test(e.path) &&
        (/(goods|item|product|spu)_?(name|title|id|list)|sku_?(list|info|props)|category_?id|cat_?id|skuList|goodsName/i.test(bodyAsText(e)) ||
          /(goods|item|product|spu)_?id/i.test(resJsonKeysOnly(e))),
    ),
    imageUpload: ids(
      (e) => api(e) && e.method !== 'GET' && (e.requestBody?.multipart?.parts.some((p) => p.filename !== undefined) === true || /upload/i.test(e.path)),
    ),
    categoryTemplate: ids((e) => api(e) && /cat|category|template|propert|attr|brand|spec/i.test(e.path) && !uploadish.test(e.path)),
    authOrUser: ids((e) => api(e) && /login|logout|user|account|shop|mall|merchant|passport|whoami|session|captcha|sms|verify|risk/i.test(e.path)),
    goodsList: ids((e) => api(e) && /(goods|item|product|spu)/i.test(e.path) && /list|page|query|search/i.test(e.path) && !uploadish.test(e.path)),
  };
}

/** 只在响应 JSON 的键名里找（避免把标题之类的文本误判） */
function resJsonKeysOnly(e: CapturedEntry): string {
  const j = e.responseBody?.json;
  if (j === undefined) return '';
  const keys: string[] = [];
  const walk = (v: unknown, d: number): void => {
    if (d > 4 || keys.length > 500) return;
    if (Array.isArray(v)) {
      for (const x of v.slice(0, 3)) walk(x, d + 1);
    } else if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) {
        keys.push(k);
        walk(x, d + 1);
      }
    }
  };
  walk(j, 0);
  return keys.join(' ');
}

export function buildSummary(cap: CaptureFile): CaptureSummary {
  const byKind: Record<string, number> = {};
  const byMethod: Record<string, number> = {};
  const byPhase: Record<string, number> = {};
  const byHost: Record<string, number> = {};
  const sig: Record<string, SignatureHeaderInfo> = {};
  let errors = 0;

  for (const e of cap.entries) {
    inc(byKind, e.kind);
    inc(byMethod, e.method);
    inc(byPhase, e.phase);
    inc(byHost, e.host || '?');
    if (e.error || e.errors?.length) errors++;
    if (e.requestHeaders) {
      for (const [k, v] of Object.entries(e.requestHeaders)) {
        if (k.toLowerCase() === 'cookie' || !SIG_HEADER_NAME.test(k)) continue;
        const s = (sig[k] ??= { name: k, count: 0, hosts: [], samplePrefix: '', firstTs: e.ts });
        s.count++;
        if (!s.hosts.includes(e.host)) s.hosts.push(e.host);
        if (!s.samplePrefix) s.samplePrefix = v.slice(0, 28);
      }
    }
  }

  const interesting = cap.entries.filter(isInterestingEntry);
  const groups = new Map<string, EndpointSummary>();
  for (const e of interesting) {
    const key = `${e.method} ${e.host}${e.path}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        method: e.method,
        host: e.host,
        path: e.path,
        count: 0,
        statuses: [],
        phases: [],
        requestContentTypes: [],
        responseContentTypes: [],
        requestKeys: [],
        responseKeys: [],
        hasMultipartFile: false,
        sampleUrl: e.url,
        sampleEntryId: e.id,
        sampleRequestHeaderNames: [],
        signatureHeaderNames: [],
        firstTs: e.ts,
        lastTs: e.ts,
      };
      groups.set(key, g);
    }
    g.count++;
    g.lastTs = e.ts;
    if (e.status !== undefined && !g.statuses.includes(e.status)) g.statuses.push(e.status);
    if (!g.phases.includes(e.phase)) g.phases.push(e.phase);
    const rct = e.requestBody?.contentType;
    if (rct && !g.requestContentTypes.includes(rct)) g.requestContentTypes.push(rct);
    const sct = e.responseBody?.contentType;
    if (sct && !g.responseContentTypes.includes(sct)) g.responseContentTypes.push(sct);
    if (e.requestBody?.multipart?.parts.some((p) => p.filename !== undefined)) g.hasMultipartFile = true;
    if (!g.requestKeys.length && e.requestBody?.json !== undefined) g.requestKeys = topKeys(e.requestBody.json);
    if (!g.responseKeys.length && e.responseBody?.json !== undefined) g.responseKeys = topKeys(e.responseBody.json);
    if (!g.sampleRequestHeaderNames.length && e.requestHeaders) g.sampleRequestHeaderNames = Object.keys(e.requestHeaders);
    if (e.requestHeaders) {
      for (const k of Object.keys(e.requestHeaders)) {
        if (k.toLowerCase() !== 'cookie' && SIG_HEADER_NAME.test(k) && !g.signatureHeaderNames.includes(k)) g.signatureHeaderNames.push(k);
      }
    }
  }

  const endpoints = [...groups.values()].sort((a, b) => b.count - a.count || a.firstTs - b.firstTs);
  const timeline = interesting
    .filter((e) => e.kind === 'api' || e.method !== 'GET')
    .map((e) => ({
      id: e.id,
      ts: e.ts,
      phase: e.phase,
      method: e.method,
      path: `${e.host}${e.path}`.slice(0, 200),
      status: e.status,
      req: e.requestBody?.contentType?.split(';')[0],
      res: e.responseBody?.contentType?.split(';')[0],
    }));

  return {
    kind: 'capture-summary',
    version: 1,
    createdAt: new Date().toISOString(),
    capture: cap.kind,
    meta: cap.meta,
    durationMs: cap.endedAt - cap.startedAt,
    markers: cap.markers,
    navigations: cap.navigations,
    screens: cap.screens,
    htmlDumps: cap.htmlDumps,
    stats: { total: cap.entries.length, byKind, byMethod, byPhase, byHost: topN(byHost, 20), errors },
    signatureHeaders: sig,
    endpoints,
    timeline,
    candidates: classifyEntries(cap.entries),
  };
}
