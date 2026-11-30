import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page, Request, Response } from 'playwright';
import { SENSITIVE_KEY, redactHeaders, redactJson, redactUrl, summarizeMultipart, type MultipartSummary } from './redact';
import { stamp } from './paths';
import { err, headerOf, safeHost, safePath, truncate } from './util';

export type EntryKind = 'api' | 'document' | 'static' | 'other';

export interface RequestBodyCapture {
  contentType?: string;
  size?: number;
  json?: unknown;
  text?: string;
  form?: Record<string, string>;
  multipart?: MultipartSummary;
  rawText?: string;
}

export interface ResponseBodyCapture {
  contentType?: string;
  size?: number;
  json?: unknown;
  text?: string;
  truncated?: boolean;
}

export interface CapturedEntry {
  id: number;
  ts: number;
  phase: string;
  kind: EntryKind;
  method: string;
  url: string;
  host: string;
  path: string;
  resourceType: string;
  pageUrl: string;
  requestHeaders?: Record<string, string>;
  requestBody?: RequestBodyCapture;
  status?: number;
  responseAt?: number;
  responseHeaders?: Record<string, string>;
  responseBody?: ResponseBodyCapture;
  error?: string;
  errors?: string[];
}

export interface Marker {
  label: string;
  ts: number;
}

export interface Screen {
  label: string;
  ts: number;
  pageIndex: number;
  pageUrl: string;
  file: string;
}

export interface HtmlDump {
  label: string;
  ts: number;
  pageIndex: number;
  pageUrl: string;
  file: string;
  bytes: number;
}

export interface CaptureFile {
  kind: string;
  version: 1;
  createdAt: string;
  startedAt: number;
  endedAt: number;
  meta: Record<string, unknown>;
  markers: Marker[];
  navigations: { url: string; ts: number }[];
  screens: Screen[];
  htmlDumps: HtmlDump[];
  entries: CapturedEntry[];
}

const STATIC_EXT =
  /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif|css|js|mjs|woff2?|ttf|eot|otf|mp4|webm|mp3|wav|map|wasm)(\?|#|$)/i;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function pushError(entry: CapturedEntry, msg: string): void {
  (entry.errors ??= []).push(msg);
}

function parseForm(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const [k, v] of new URLSearchParams(text).entries()) out[k] = SENSITIVE_KEY.test(k) ? `<redacted len=${v.length}>` : v;
  } catch {
    /* ignore */
  }
  return out;
}

/**
 * 录制一个 BrowserContext 里的全部网络活动。
 * - 静态资源只记 method/url/status
 * - 接口（xhr/fetch）、文档、所有非 GET 请求：记请求头、请求体结构、响应头、响应体（JSON 完整解析，已脱敏）
 * - 支持阶段标记（mark），用于把一次手动操作切成登录 / 选类目 / 填表 / 提交几段
 */
export class Recorder {
  readonly entries: CapturedEntry[] = [];
  readonly markers: Marker[] = [];
  readonly navigations: { url: string; ts: number }[] = [];
  readonly screens: Screen[] = [];
  readonly htmlDumps: HtmlDump[] = [];

  private phase = 'phase0_start';
  private seq = 0;
  private stopped = false;
  private readonly pending = new Set<Promise<void>>();
  private readonly reqMap = new WeakMap<Request, CapturedEntry>();
  private readonly bodyLimit: number;
  private readonly startedAt = Date.now();

  private readonly handlers: {
    request: (r: Request) => void;
    response: (r: Response) => void;
    failed: (r: Request) => void;
    page: (p: Page) => void;
  };

  constructor(
    private readonly ctx: BrowserContext,
    opts: { bodyLimit?: number; initialPhase?: string } = {},
  ) {
    this.bodyLimit = opts.bodyLimit ?? 512 * 1024;
    if (opts.initialPhase) this.phase = opts.initialPhase;
    this.handlers = {
      request: (r) => {
        void this.onRequest(r);
      },
      response: (r) => {
        void this.onResponse(r);
      },
      failed: (r) => {
        const e = this.reqMap.get(r);
        if (e) e.error = r.failure()?.errorText ?? 'failed';
      },
      page: (p) => this.hookPage(p),
    };
    ctx.on('request', this.handlers.request);
    ctx.on('response', this.handlers.response);
    ctx.on('requestfailed', this.handlers.failed);
    ctx.on('page', this.handlers.page);
    for (const p of ctx.pages()) this.hookPage(p);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.ctx.off('request', this.handlers.request);
    this.ctx.off('response', this.handlers.response);
    this.ctx.off('requestfailed', this.handlers.failed);
    this.ctx.off('page', this.handlers.page);
  }

  mark(label: string): void {
    this.phase = label;
    this.markers.push({ label, ts: Date.now() });
  }

  currentPhase(): string {
    return this.phase;
  }

  async flush(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  /** 给所有打开的页面截图，便于事后对照 */
  async snapshotPages(label: string, dir: string): Promise<void> {
    for (const [i, p] of this.ctx.pages().entries()) {
      try {
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${stamp()}-${label}-p${i}.png`);
        await p.screenshot({ path: file, timeout: 15000 });
        this.screens.push({ label, ts: Date.now(), pageIndex: i, pageUrl: redactUrl(p.url()), file });
      } catch (e) {
        this.markers.push({ label: `screenshot-failed:${label}`, ts: Date.now() });
        void e;
      }
    }
  }

  /** 保存页面 HTML（看 DOM 结构用） */
  async dumpHtml(label: string, dir: string): Promise<void> {
    for (const [i, p] of this.ctx.pages().entries()) {
      try {
        const html = await p.content();
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `${stamp()}-${label}-p${i}.html`);
        fs.writeFileSync(file, html);
        this.htmlDumps.push({ label, ts: Date.now(), pageIndex: i, pageUrl: redactUrl(p.url()), file, bytes: Buffer.byteLength(html) });
      } catch {
        /* ignore */
      }
    }
  }

  toJSON(kind: string, meta: Record<string, unknown> = {}): CaptureFile {
    return {
      kind,
      version: 1,
      createdAt: new Date().toISOString(),
      startedAt: this.startedAt,
      endedAt: Date.now(),
      meta,
      markers: this.markers,
      navigations: this.navigations,
      screens: this.screens,
      htmlDumps: this.htmlDumps,
      entries: this.entries,
    };
  }

  private hookPage(p: Page): void {
    p.on('framenavigated', (f) => {
      if (f === p.mainFrame()) this.navigations.push({ url: redactUrl(f.url()), ts: Date.now() });
    });
  }

  private track(p: Promise<void>): void {
    this.pending.add(p);
    void p.finally(() => this.pending.delete(p));
  }

  private classify(r: Request): EntryKind {
    const t = r.resourceType();
    if (t === 'xhr' || t === 'fetch') return 'api';
    if (t === 'document') return 'document';
    if (['image', 'media', 'font', 'stylesheet', 'script', 'manifest', 'texttrack', 'eventsource', 'websocket'].includes(t)) return 'static';
    if (STATIC_EXT.test(r.url())) return 'static';
    return 'other';
  }

  private pageUrls(): string {
    try {
      return this.ctx
        .pages()
        .map((p) => p.url())
        .join(' | ');
    } catch {
      return '';
    }
  }

  private isInteresting(entry: Pick<CapturedEntry, 'kind' | 'method'>): boolean {
    return entry.kind === 'api' || entry.kind === 'document' || !SAFE_METHODS.has(entry.method);
  }

  private async onRequest(r: Request): Promise<void> {
    if (this.stopped) return;
    const kind = this.classify(r);
    const method = r.method();
    const url = r.url();
    const entry: CapturedEntry = {
      id: ++this.seq,
      ts: Date.now(),
      phase: this.phase,
      kind,
      method,
      url: redactUrl(url),
      host: safeHost(url),
      path: safePath(url),
      resourceType: r.resourceType(),
      pageUrl: this.pageUrls(),
    };
    this.entries.push(entry);
    this.reqMap.set(r, entry);
    if (!this.isInteresting(entry)) return;

    try {
      entry.requestHeaders = redactHeaders(await r.allHeaders());
    } catch (e) {
      pushError(entry, `requestHeaders: ${err(e)}`);
    }

    try {
      const ct = headerOf(entry.requestHeaders, 'content-type') ?? r.headers()['content-type'] ?? '';
      if (/multipart\/form-data/i.test(ct)) {
        const buf = r.postDataBuffer();
        if (buf && buf.length) {
          const multipart = summarizeMultipart(buf, ct);
          const body: RequestBodyCapture = { contentType: ct, size: buf.length, multipart };
          if (!multipart.parts.length) body.rawText = truncate(buf.toString('utf8'), 4000);
          entry.requestBody = body;
        } else {
          entry.requestBody = { contentType: ct, rawText: truncate(r.postData() ?? '', 4000) };
        }
      } else {
        const buf = r.postDataBuffer();
        const text = buf && buf.length ? buf.toString('utf8') : (r.postData() ?? undefined);
        if (text != null && text.length) {
          const body: RequestBodyCapture = { contentType: ct || undefined, size: text.length };
          if (/json/i.test(ct) || /^[\[{]/.test(text.trim())) {
            try {
              body.json = redactJson(JSON.parse(text), { full: true });
            } catch {
              body.text = truncate(text, this.bodyLimit);
            }
          } else if (/x-www-form-urlencoded/i.test(ct)) {
            body.form = parseForm(text);
            body.text = truncate(text, this.bodyLimit);
          } else {
            body.text = truncate(text, this.bodyLimit);
          }
          entry.requestBody = body;
        }
      }
    } catch (e) {
      pushError(entry, `requestBody: ${err(e)}`);
    }
  }

  private async onResponse(res: Response): Promise<void> {
    if (this.stopped) return;
    const entry = this.reqMap.get(res.request());
    if (!entry) return;
    entry.status = res.status();
    entry.responseAt = Date.now();
    if (!this.isInteresting(entry)) return;

    try {
      entry.responseHeaders = redactHeaders(await res.allHeaders());
    } catch (e) {
      pushError(entry, `responseHeaders: ${err(e)}`);
    }

    try {
      const ct = headerOf(entry.responseHeaders, 'content-type') ?? res.headers()['content-type'] ?? '';
      if (/json|text|javascript|xml|x-www-form-urlencoded/i.test(ct) && !/event-stream/i.test(ct)) {
        const buf = await res.body();
        const text = buf.toString('utf8');
        const body: ResponseBodyCapture = { contentType: ct, size: buf.length };
        try {
          body.json = redactJson(JSON.parse(text), { full: true });
        } catch {
          body.text = truncate(text, this.bodyLimit);
          body.truncated = text.length > this.bodyLimit;
        }
        entry.responseBody = body;
      } else {
        entry.responseBody = { contentType: ct };
      }
    } catch (e) {
      // 重定向等情况下 body 不可用，这是正常的
      pushError(entry, `responseBody: ${err(e).split('\n')[0]}`);
    }
  }
}
