/**
 * 脱敏：所有落盘的请求/响应都经过这里，cookie / 授权头 / 签名只保留长度和前缀。
 * 这样 reports/ captures/ 可以放心发出来分析，而真正的登录态只存在于浏览器 profile 里。
 */

export interface MultipartPart {
  name?: string;
  filename?: string;
  contentType?: string;
  size: number;
  text?: string;
}

export interface MultipartSummary {
  boundary: string;
  parts: MultipartPart[];
  note?: string;
}

/** 整个值都不保留的头 */
const HEADER_FULL_REDACT = new Set([
  'cookie',
  'set-cookie',
  'authorization',
  'proxy-authorization',
  'x-xsrf-token',
  'x-csrf-token',
  'x-csrfheader',
  'x-pdd-access-token',
]);

/** 只保留长度 + 前缀的头（签名类，需要看形状但不需要值） */
const HEADER_PREFIX_REDACT = new Set(['anti-content', 'x-anti-content', 'ac-token', 'pdd-ac']);

/** 字段名命中即脱敏（body 用） */
export const SENSITIVE_KEY =
  /(cookie|token|password|passwd|secret|authorization|signature|^policy$|ossaccesskeyid|x-oss-|accesskey|credential|sessionid|_m_h5_tk|privatekey)/i;

/** URL 参数名命中即脱敏。故意不含 sign/signature：V2 要用 capture 里的 URL 原样重放，签名类参数不是长期凭据 */
export const SENSITIVE_URL_PARAM = /(cookie|token|password|passwd|secret|authorization|accesskey|credential|sessionid|_m_h5_tk|privatekey)/i;

export function redactHeaderValue(name: string, value: string): string {
  const n = name.toLowerCase();
  if (HEADER_FULL_REDACT.has(n)) return `<redacted len=${value.length}>`;
  if (HEADER_PREFIX_REDACT.has(n)) return `<redacted len=${value.length} prefix=${value.slice(0, 12)}>`;
  if (value.length > 400) return value.slice(0, 400) + `…(len=${value.length})`;
  return value;
}

export function redactHeaders(h: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h)) out[k] = redactHeaderValue(k, v);
  return out;
}

export function redactUrl(u: string): string {
  try {
    const url = new URL(u);
    let changed = false;
    for (const k of [...url.searchParams.keys()]) {
      if (SENSITIVE_URL_PARAM.test(k)) {
        url.searchParams.set(k, '<redacted>');
        changed = true;
      }
    }
    return changed ? url.toString() : u;
  } catch {
    return u;
  }
}

export interface RedactOptions {
  /** 完整模式：不截断数组/字符串，用于 captures 原始录制 */
  full?: boolean;
  maxArray?: number;
  maxDepth?: number;
  maxString?: number;
  /** 额外把登录者身份 id（buyerId / memberId / loginId …）替换掉；V0 落盘 1688 响应正文时用 */
  identities?: boolean;
}

/** 身份类字段：值本身不是凭据，但能对应到具体账号 */
const IDENTITY_KEY = /^(userId|buyerId|buyerUserId|loginUserId|memberId|loginId|havanaId|wangwangId|openid|unionId|encryptedUserId|openUserId)$/i;

export function redactJson(v: unknown, opts: RedactOptions = {}): unknown {
  const maxDepth = opts.full ? 60 : (opts.maxDepth ?? 12);
  const maxArray = opts.full ? Infinity : (opts.maxArray ?? 200);
  const maxString = opts.full ? Infinity : (opts.maxString ?? 20000);
  return walk(v, 0);

  function walk(v: unknown, depth: number): unknown {
    if (depth > maxDepth) return '<max-depth>';
    if (Array.isArray(v)) {
      const arr = v.slice(0, maxArray).map((x) => walk(x, depth + 1));
      if (v.length > maxArray) arr.push(`<+${v.length - maxArray} more>`);
      return arr;
    }
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (typeof x === 'string' && SENSITIVE_KEY.test(k)) out[k] = `<redacted len=${x.length}>`;
        else if (opts.identities && (typeof x === 'string' || typeof x === 'number') && IDENTITY_KEY.test(k)) out[k] = `<redacted>`;
        else out[k] = walk(x, depth + 1);
      }
      return out;
    }
    if (typeof v === 'string' && v.length > maxString) return v.slice(0, maxString) + `…[+${v.length - maxString} chars]`;
    return v;
  }
}

/**
 * 只提取 multipart 的结构（字段名、文件名、类型、大小、小文本字段的值），不保留文件内容。
 * 注意：通过 CDP 拿到的 multipart 里文件部分的字节可能为空，size 以实际为准。
 */
export function summarizeMultipart(buf: Buffer, contentType: string): MultipartSummary {
  const m = /boundary=("?)([^";]+)\1/i.exec(contentType);
  if (!m) return { boundary: '', parts: [], note: 'no boundary in content-type' };
  const boundary = m[2]!;
  const delim = Buffer.from(`--${boundary}`);
  const parts: MultipartPart[] = [];
  let pos = buf.indexOf(delim);
  while (pos !== -1) {
    const next = buf.indexOf(delim, pos + delim.length);
    if (next === -1) break;
    const segment = buf.subarray(pos + delim.length, next); // 形如 \r\nheaders\r\n\r\nbody\r\n
    const hdrEnd = segment.indexOf('\r\n\r\n');
    if (hdrEnd !== -1) {
      const headerText = segment.subarray(0, hdrEnd).toString('utf8');
      let body = segment.subarray(hdrEnd + 4);
      if (body.length >= 2 && body[body.length - 2] === 13 && body[body.length - 1] === 10) body = body.subarray(0, body.length - 2);
      const headers: Record<string, string> = {};
      for (const line of headerText.split('\r\n')) {
        const i = line.indexOf(':');
        if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
      }
      const cd = headers['content-disposition'] ?? '';
      const name = /name="([^"]*)"/i.exec(cd)?.[1];
      const filename = /filename="([^"]*)"/i.exec(cd)?.[1];
      const size = body.length;
      const text = !filename && size > 0 && size < 4000 ? body.toString('utf8') : undefined;
      parts.push({ name, filename, contentType: headers['content-type'], size, text });
    }
    pos = next;
  }
  return { boundary, parts };
}
