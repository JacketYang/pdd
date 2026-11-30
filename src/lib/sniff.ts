import type { Page, Response } from 'playwright';
import { redactUrl } from './redact';
import { truncate } from './util';

export interface Sniffed {
  url: string;
  ts: number;
  status: number;
  contentType: string;
  resourceType: string;
  text?: string;
  size?: number;
  error?: string;
}

export interface Sniffer {
  items: Sniffed[];
  flush(): Promise<void>;
  detach(): void;
}

/**
 * 轻量接口嗅探器：只抓指定 host 的 xhr/fetch（以及 JSONP）响应文本。
 * 用于 V0 在 1688 页面上抓 mtop 详情接口。
 */
export function attachApiSniffer(page: Page, apiHosts: RegExp, jsonpHosts: RegExp, limit = 4 * 1024 * 1024): Sniffer {
  const items: Sniffed[] = [];
  const pending = new Set<Promise<void>>();

  const onRes = (res: Response): void => {
    const url = res.url();
    const rt = res.request().resourceType();
    const isJsonp = rt === 'script' && jsonpHosts.test(url);
    if (!((rt === 'xhr' || rt === 'fetch') && apiHosts.test(url)) && !isJsonp) return;
    const ct = res.headers()['content-type'] ?? '';
    if (!/json|text|javascript|xml/i.test(ct) && !isJsonp) return;
    const item: Sniffed = { url: redactUrl(url), ts: Date.now(), status: res.status(), contentType: ct, resourceType: rt };
    items.push(item);
    const p = res
      .text()
      .then((t) => {
        item.text = truncate(t, limit);
        item.size = t.length;
      })
      .catch((e) => {
        item.error = String(e);
      })
      .finally(() => pending.delete(p));
    pending.add(p);
  };

  page.on('response', onRes);
  return {
    items,
    async flush(): Promise<void> {
      await Promise.allSettled([...pending]);
    },
    detach(): void {
      page.off('response', onRes);
    },
  };
}
