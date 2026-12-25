import type { Page, Request, Response } from 'playwright';
import { redactUrl } from './redact';
import { truncate } from './util';

export interface Sniffed {
  url: string;
  ts: number;
  method: string;
  /** GET 为空；POST 时为请求体（JSON 或 form 编码，截断） */
  postData?: string;
  status: number;
  contentType: string;
  resourceType: string;
  /** 完整响应正文（上限 limit）；图片不记正文 */
  text?: string;
  size?: number;
  error?: string;
}

export interface Sniffer {
  /** 接口响应（xhr / fetch / JSONP script / iframe 文档），按时间顺序 */
  items: Sniffed[];
  /** 页面实际加载过的图片 URL（resourceType=image），去重——用来对照哪些图是真正显示出来的 */
  imageUrls: string[];
  flush(): Promise<void>;
  detach(): void;
}

/**
 * 轻量接口嗅探器：抓指定 host 的 xhr/fetch（以及 JSONP）响应正文，顺带记下请求方法和 POST body。
 * 用于 V0 在 1688 页面上抓 mtop 详情接口。
 */
export function attachApiSniffer(page: Page, apiHosts: RegExp, jsonpHosts: RegExp, limit = 4 * 1024 * 1024): Sniffer {
  const items: Sniffed[] = [];
  const imageUrls: string[] = [];
  const pending = new Set<Promise<void>>();
  const postDataByRequest = new WeakMap<Request, string | undefined>();

  const onRequest = (req: Request): void => {
    const rt = req.resourceType();
    if (rt !== 'xhr' && rt !== 'fetch' && rt !== 'script') return;
    let body: string | undefined;
    try {
      const raw = req.postData();
      if (raw) body = truncate(raw, 20000);
    } catch {
      body = undefined;
    }
    postDataByRequest.set(req, body);
  };

  /** iframe 里的文档请求（主框架导航不算） */
  const isIframeDoc = (req: Request): boolean => {
    if (req.resourceType() !== 'document') return false;
    try {
      return req.frame().parentFrame() !== null;
    } catch {
      return false;
    }
  };

  const onRes = (res: Response): void => {
    const req = res.request();
    const url = res.url();
    const rt = req.resourceType();
    if (rt === 'image') {
      if (apiHosts.test(url)) {
        const u = redactUrl(url);
        if (!imageUrls.includes(u) && imageUrls.length < 500) imageUrls.push(u);
      }
      return;
    }
    const isJsonp = rt === 'script' && jsonpHosts.test(url);
    const isIframe = isIframeDoc(req);
    if (!((rt === 'xhr' || rt === 'fetch') && apiHosts.test(url)) && !isJsonp && !(isIframe && apiHosts.test(url))) return;
    const ct = res.headers()['content-type'] ?? '';
    if (!/json|text|javascript|xml|html/i.test(ct) && !isJsonp) return;
    const item: Sniffed = {
      url: redactUrl(url),
      ts: Date.now(),
      method: req.method(),
      postData: postDataByRequest.get(req),
      status: res.status(),
      contentType: ct,
      resourceType: rt,
    };
    items.push(item);
    const p = res
      .text()
      .then((t) => {
        item.text = truncate(t, limit);
        item.size = t.length;
      })
      .catch((e) => {
        item.error = String(e).split('\n')[0];
      })
      .finally(() => pending.delete(p));
    pending.add(p);
  };

  page.on('request', onRequest);
  page.on('response', onRes);
  return {
    items,
    imageUrls,
    async flush(): Promise<void> {
      await Promise.allSettled([...pending]);
    },
    detach(): void {
      page.off('request', onRequest);
      page.off('response', onRes);
    },
  };
}
