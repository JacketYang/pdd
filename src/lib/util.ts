export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export function truncate(s: string, limit: number): string {
  if (s.length <= limit) return s;
  return s.slice(0, limit) + `…[+${s.length - limit} chars]`;
}

export function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/** 只取 pathname，不含 query——用于按接口分组；完整 URL 在 entry.url 里 */
export function safePath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function err(e: unknown): string {
  return e instanceof Error ? (e.stack ?? e.message) : String(e);
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** 顶层键名概览，用于摘要 */
export function topKeys(v: unknown, max = 40): string[] {
  if (Array.isArray(v)) {
    if (!v.length) return ['<empty array>'];
    return [`<array len=${v.length}>`, ...topKeys(v[0], 10).map((k) => `[0].${k}`)];
  }
  if (isRecord(v)) return Object.keys(v).slice(0, max);
  return [];
}

/** 宽松 JSON 解析：支持 mtop 风格的 JSONP 包装 mtopjsonp1({...}) */
export function tryParseJson(text: string): unknown | undefined {
  const t = text.trim();
  if (!t) return undefined;
  try {
    return JSON.parse(t);
  } catch {
    /* fallthrough */
  }
  const m = /^[\w$.]+\s*\(([\s\S]*)\)\s*;?\s*$/.exec(t);
  if (m) {
    try {
      return JSON.parse(m[1]);
    } catch {
      /* fallthrough */
    }
  }
  return undefined;
}

export function headerOf(headers: Record<string, string> | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === lower) return v;
  return undefined;
}

export function inc(map: Record<string, number>, key: string): void {
  map[key] = (map[key] ?? 0) + 1;
}

export function topN(map: Record<string, number>, n: number): Record<string, number> {
  return Object.fromEntries(Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, n));
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** 从 1688 链接或纯数字里提取 offerId */
export function parseOfferId(input: string): string | null {
  const s = input.trim();
  const m = /\/offer\/(\d+)\.html/i.exec(s) ?? /[?&]offerId=(\d+)/i.exec(s) ?? /^(\d{6,})$/.exec(s);
  return m ? m[1]! : null;
}
