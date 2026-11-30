/**
 * 无浏览器自测：沙箱里没有 Chrome，所以只测纯函数部分。
 * 运行：npm run selftest
 */
import { redactHeaders, redactJson, redactUrl, summarizeMultipart } from './lib/redact';
import { buildSummary, classifyEntries } from './lib/summary';
import type { CaptureFile, CapturedEntry } from './lib/capture';
import { findKeyPaths } from './lib/jsonwalk';
import { parseOfferId, tryParseJson } from './lib/util';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures++;
    console.log(`  ✗ ${name} ${detail}`);
  }
}

console.log('redact');
{
  const h = redactHeaders({ Cookie: 'a=b; c=d', 'Anti-Content': '0aAbCdEfGh123456', Accept: '*/*', Authorization: 'Bearer xyz' });
  check('cookie fully redacted', h.Cookie === '<redacted len=8>', h.Cookie);
  check('anti-content keeps prefix', h['Anti-Content'] === '<redacted len=16 prefix=0aAbCdEfGh12>', h['Anti-Content']);
  check('accept untouched', h.Accept === '*/*');
  check('authorization redacted', h.Authorization === '<redacted len=10>');
  const j = redactJson({ a: 1, token: 'secretvalue', nested: { password: 'p', list: [1, 2, { sign: 'x' }] } }) as Record<string, unknown>;
  check('json token redacted', j.token === '<redacted len=11>');
  check('json nested password redacted', (j.nested as Record<string, unknown>).password === '<redacted len=1>');
  check('json keeps numbers', j.a === 1);
  const u = redactUrl('https://x.com/api?a=1&token=abc&sign=zzz');
  check('url sensitive params redacted, sign kept', u.includes('token=%3Credacted%3E') && u.includes('sign=zzz'), u);
}

console.log('multipart');
{
  const boundary = '----WebKitFormBoundaryABC123';
  const head1 = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="folder_id"\r\n\r\n0\r\n`);
  const head2 = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`);
  const fileBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const buf = Buffer.concat([head1, head2, fileBytes, Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const s = summarizeMultipart(buf, `multipart/form-data; boundary=${boundary}`);
  check('two parts', s.parts.length === 2, JSON.stringify(s.parts));
  check('text field', s.parts[0]?.name === 'folder_id' && s.parts[0]?.text === '0');
  check('file field', s.parts[1]?.filename === 'a.jpg' && s.parts[1]?.size === 7 && s.parts[1]?.contentType === 'image/jpeg');
}

console.log('jsonwalk / parse');
{
  const data = { globalData: { offerBaseInfo: { subject: 'x', skuModel: { skuProps: [{ prop: '颜色' }], skuInfoMap: { '1': { price: '1.00' } } } }, imageList: [{ url: 'a' }] } };
  const hits = findKeyPaths(data, { sku: /sku/i, image: /^imageList$/i });
  check('finds sku paths', hits.sku!.length >= 2, JSON.stringify(hits));
  check('finds image path', hits.image![0] === '$.globalData.imageList', JSON.stringify(hits.image));
  check('jsonp parse', JSON.stringify(tryParseJson('mtopjsonp1({"a":1})')) === '{"a":1}');
  check('offerId from url', parseOfferId('https://detail.1688.com/offer/123456789.html') === '123456789');
  check('offerId from bare', parseOfferId('987654321') === '987654321');
}

console.log('summary');
{
  const mk = (id: number, over: Partial<CapturedEntry>): CapturedEntry => ({
    id,
    ts: 1000 + id,
    phase: 'phase3_submit',
    kind: 'api',
    method: 'POST',
    url: 'https://mms.pinduoduo.com/vodka/api/goods/add',
    host: 'mms.pinduoduo.com',
    path: '/vodka/api/goods/add',
    resourceType: 'xhr',
    pageUrl: 'https://mms.pinduoduo.com/',
    ...over,
  });
  const entries: CapturedEntry[] = [
    mk(1, { method: 'GET', url: 'https://mms.pinduoduo.com/vodka/api/goods/list?page=1', path: '/vodka/api/goods/list', requestHeaders: { Cookie: 'x', 'Anti-Content': 'abc' }, responseBody: { json: { result: [{ goods_id: 1 }] } }, status: 200 }),
    mk(2, { method: 'GET', url: 'https://mms.pinduoduo.com/vodka/api/goods/list?page=2', path: '/vodka/api/goods/list', requestHeaders: { Cookie: 'x', 'Anti-Content': 'abc' }, responseBody: { json: { result: [] } }, status: 200 }),
    mk(3, { requestHeaders: { Cookie: 'x', 'Anti-Content': 'abc', 'Content-Type': 'application/json' }, requestBody: { contentType: 'application/json', json: { goods_name: 'test', sku_list: [{ price: 1 }] } }, responseBody: { json: { result: { goods_id: 42 } } }, status: 200 }),
    mk(4, { method: 'POST', url: 'https://mms.pinduoduo.com/chat/api/upload', path: '/chat/api/upload', requestBody: { contentType: 'multipart/form-data; boundary=x', multipart: { boundary: 'x', parts: [{ name: 'file', filename: 'a.jpg', size: 0 }] } }, status: 200 }),
    mk(5, { kind: 'static', method: 'GET', url: 'https://img.pddpic.com/x.png', host: 'img.pddpic.com', path: '/x.png', resourceType: 'image', status: 200 }),
  ];
  const cap: CaptureFile = { kind: 'test', version: 1, createdAt: '', startedAt: 0, endedAt: 10, meta: {}, markers: [], navigations: [], screens: [], htmlDumps: [], entries };
  const s = buildSummary(cap);
  check('total 5', s.stats.total === 5);
  check('endpoints exclude static', s.endpoints.length === 3, String(s.endpoints.length));
  check('list grouped count 2', s.endpoints.find((e) => e.path === '/vodka/api/goods/list')?.count === 2);
  check('signature header detected', s.signatureHeaders['Anti-Content']?.count === 3);
  const c = classifyEntries(entries);
  check('publish candidate', c.publish.includes(3));
  check('upload candidate', c.imageUpload.includes(4));
  check('goodsList candidate', c.goodsList.some((id) => id === 1 || id === 2));
}

if (failures) {
  console.log(`\n${failures} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
