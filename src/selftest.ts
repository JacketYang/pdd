/**
 * 无浏览器自测：沙箱里没有 Chrome，所以只测纯函数部分。
 * 运行：npm run selftest
 */
import { redactHeaders, redactJson, redactUrl, summarizeMultipart } from './lib/redact';
import { buildSummary, classifyEntries } from './lib/summary';
import type { CaptureFile, CapturedEntry } from './lib/capture';
import { findKeyPaths } from './lib/jsonwalk';
import { analyze1688, analyzeHtml, imageBase, isProductImageUrl, parseSkuSelector, serviceNameOf, splitSpecKey, verdictOf } from './lib/alibaba1688';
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

console.log('1688 解析 / 分析');
{
  const img = (n: string) => `https://cbu01.alicdn.com/img/ibank/O1CN01${n}_!!123456-0-abc.jpg_310x310.jpg`;
  const skuResp = {
    api: 'mtop.1688.wosc.queryOfferSkuSelectorModel',
    ret: ['SUCCESS::调用成功'],
    data: {
      skuSelectorBizModel: {
        skuProps: [{ fid: 1, prop: '型号', value: [{ name: 'HB', imageUrl: img('a') }, { name: '2B', imageUrl: img('b') }] }, { fid: 2, prop: '包装', value: [{ name: '可选' }] }],
        skuInfoMap: { 'HB&gt;可选': { price: '1.50', canBookCount: 999, skuId: 1, multiPrice: '1.10', specId: 's1' }, '2B&gt;可选': { price: '1.60', canBookCount: 500, skuId: 2, multiPrice: '1.20', specId: 's2' } },
        originalSkuInfoMap: { 'HB&gt;可选': { price: '1.80' }, '2B&gt;可选': { price: '1.80' } },
        skuPriceScale: '￥1.50-￥1.60',
        onePieceFreePostage: true,
        skuSelectorModel: {
          mainImageList: [{ fullPathImageURI: img('m1') }, { fullPathImageURI: img('m2') }],
          tradeModel: { beginAmount: 2, minPrice: '1.10', maxPrice: '1.20', priceDisplay: '1.10-1.20', mixModel: { mixAmount: 48 }, offerPriceModel: { currentPrices: [{ beginAmount: 2, price: '1.60' }, { beginAmount: 100, price: '1.40' }] } },
          freightInfo: { unitWeight: 0.1, deliveryFee: 'TEMPLATED', totalCost: 2.8 },
        },
      },
    },
  };
  const p = parseSkuSelector(skuResp, '123', 'T')!;
  check('dims parsed (prop)', p.dims.length === 2 && p.dims[0]!.name === '型号' && p.dims[0]!.values.length === 2 && p.dims[1]!.name === '包装', JSON.stringify(p.dims));
  check('skus parsed', p.skus.length === 2 && p.skus[0]!.price === 1.5 && p.skus[0]!.originalPrice === 1.8 && p.skus[0]!.stock === 999 && p.skus[0]!.skuId === 1 && p.skus[0]!.multiPrice === 1.1 && p.skus[0]!.specId === 's1', JSON.stringify(p.skus[0]));
  check('sku key split (&gt; / >)', p.skus[0]!.specs.join('|') === 'HB|可选' && p.skus[0]!.name === 'HB>可选' && splitSpecKey('a>b').length === 2, JSON.stringify(p.skus[0]!.specs));
  check('main images from mainImageList', p.mainImages.length === 2 && p.mainImages[0] === img('m1'), JSON.stringify(p.mainImages));
  check('price display / freight', p.priceDisplay === '1.10-1.20' && p.skuPriceScale === '￥1.50-￥1.60' && p.freight?.deliveryFee === 'TEMPLATED' && p.freight?.totalCost === 2.8 && p.tradePriceRange?.min === 1.1, JSON.stringify([p.priceDisplay, p.freight, p.tradePriceRange]));
  check('tiers / amounts', p.tiers.length === 2 && p.tiers[1]!.price === 1.4 && p.beginAmount === 2 && p.mixAmount === 48 && p.onePieceFreePostage === true, JSON.stringify(p.tiers));
  check('price range', p.priceRange?.min === 1.5 && p.priceRange?.max === 1.6, JSON.stringify(p.priceRange));
  const jsonp = `mtopjsonp1(${JSON.stringify(skuResp)})`;
  check('jsonp sku parse', parseSkuSelector(tryParseJson(jsonp), '123')!.skus.length === 2);
  check('non-sku json → null', parseSkuSelector({ data: {} }) === null);

  const dataParam = encodeURIComponent(JSON.stringify({ mmgaRequest: { serviceName: 'pcOfferCertificateService', x: 1 } }));
  check('serviceName from url data', serviceNameOf({ url: `https://h5api.m.1688.com/h5/mtop.1688.mmga.offerdetail.service/1.0/?jsv=2.7.2&data=${dataParam}` }) === 'pcOfferCertificateService');
  check('serviceName from form post', serviceNameOf({ url: 'https://h5api.m.1688.com/h5/mtop.1688.mmga.offerdetail.service/1.0/', postData: 'data=' + encodeURIComponent(JSON.stringify({ mmgaRequest: { serviceName: 'offerReadFnService' } })) }) === 'offerReadFnService');
  check('imageBase strips size suffix', imageBase(img('a')) === 'https://cbu01.alicdn.com/img/ibank/O1CN01a_!!123456-0-abc.jpg', imageBase(img('a')));

  const items = [
    { url: `https://h5api.m.1688.com/h5/mtop.1688.wosc.queryOfferSkuSelectorModel/1.0/?jsv=2.7.2&api=mtop.1688.wosc.queryOfferSkuSelectorModel`, method: 'GET', status: 200, contentType: 'application/javascript', resourceType: 'script', text: jsonp, size: jsonp.length },
    { url: 'https://h5api.m.1688.com/h5/mtop.1688.moga.pc.shopcard/1.0/?api=mtop.1688.moga.pc.shopcard', method: 'GET', status: 200, contentType: 'application/javascript', resourceType: 'script', text: `mtopjsonp2(${JSON.stringify({ data: { model: { mainCategoryName: '办公用品' } } })})` },
    { url: 'https://h5api.m.1688.com/h5/mtop.1688.wosc.queryOfferDetailModel/1.0/?api=mtop.1688.wosc.queryOfferDetailModel', method: 'GET', status: 200, contentType: 'application/json', resourceType: 'xhr', text: JSON.stringify({ data: { offerModel: { imageList: [img('c'), img('d'), img('e'), img('f')], catName: '中性笔', categoryId: 123456, subject: '测试笔', detailUrl: 'https://cbu01.alicdn.com/img/ibank/desc/x.html' } } }) },
    { url: 'https://detail.1688.com/offer/desc.html', method: 'GET', status: 200, contentType: 'text/html', resourceType: 'document', text: `<html><body><img src="${img('g')}"><img src="${img('h')}"><img src="${img('i')}"></body></html>` },
    { url: 'https://h5api.m.1688.com/h5/mtop.1688.mmga.offerdetail.service/1.0/?api=mtop.1688.mmga.offerdetail.service', method: 'POST', status: 200, contentType: 'application/json', resourceType: 'xhr', postData: `data=${encodeURIComponent(JSON.stringify({ mmgaRequest: { serviceName: 'pcOdRateCardInfoMergeService' } }))}`, text: JSON.stringify({ data: { result: { model: { detailLink: 'https://air.1688.com/x.html', specAttrs: 'x', authentication: 'SGS', location: '浙江' } } } }) },
  ];
  const context = { leafCategoryName: '铅笔', categoryId: 1033089, categoryPath: '文具 > 笔类 > 铅笔', description: `<p><img src="${img('d1')}"><img src="${img('d2')}"><img src="${img('d3')}"></p>`, imageList: [img('c1'), img('c2'), img('c3'), img('c4')] };
  const a = analyze1688(items, '<html><head><title>测试笔 - 阿里巴巴</title></head><body></body></html>', '123', [{ src: img('c'), w: 790, h: 790 }], { context, priceTexts: ['¥1.10', '混批价'] });
  check('sku analysis present', a.sku?.skuCount === 2 && a.parsed?.skus.length === 2);
  check('image list candidate found', a.imageLists.some((c) => c.path === '$.data.offerModel.imageList' && c.count === 4 && !c.detailLike), JSON.stringify(a.imageLists));
  check('iframe html → detail candidate', a.detailCandidates.some((d) => d.kind === 'html' && d.path === '<html-body>'), JSON.stringify(a.detailCandidates));
  check('detailUrl flagged', a.detailCandidates.some((d) => d.kind === 'url' && d.path === '$.data.offerModel.detailUrl'));
  check('shop category flagged', a.categoryHits.find((c) => c.value === '办公用品')?.likelyShop === true, JSON.stringify(a.categoryHits));
  check('product category not flagged', a.categoryHits.some((c) => c.value === '中性笔' && !c.likelyShop) && a.categoryHits.some((c) => c.value === '123456') && a.categoryHits.some((c) => c.value === '铅笔' && c.path.endsWith('leafCategoryName')), JSON.stringify(a.categoryHits));
  check('category false positives excluded', !a.categoryHits.some((c) => /specAttrs|authentication|location/.test(c.path)), JSON.stringify(a.categoryHits));
  check('detailLink not a detail candidate', !a.detailCandidates.some((d) => d.path.endsWith('detailLink')), JSON.stringify(a.detailCandidates));
  check('context description → detail html', a.detailCandidates.some((d) => d.kind === 'html' && d.api === 'window://context' && d.path === '$.description'), JSON.stringify(a.detailCandidates));
  check('context imageList is a product image list', a.imageLists.some((c) => c.api === 'window://context' && c.path === '$.imageList' && c.productImages === 4), JSON.stringify(a.imageLists));
  check('product image url filter', isProductImageUrl(img('a')) && !isProductImageUrl('https://img.alicdn.com/imgextra/i4/x.png'));
  check('price texts kept', a.priceTexts?.[0] === '¥1.10');
  check('apis sorted by product images', a.apis[0]?.api === 'window://context' && a.apis[0]?.productImages === 7, JSON.stringify(a.apis.map((x) => [x.api, x.productImages])));
  check('dom images attached', a.html?.domImageCount === 1 && a.html?.title === '测试笔 - 阿里巴巴');
  const v = verdictOf(a);
  check('verdict all located', v.sku && v.mainImageCandidates.length > 0 && v.detailCandidates.length > 0 && v.categoryCandidates.length > 0, JSON.stringify(v));

  const h = analyzeHtml('<html><head><title>T</title><meta property="og:image" content="https://cbu01.alicdn.com/img/ibank/a.jpg"></head><body><iframe src="https://detail.1688.com/offer/desc.html"></iframe><script>window.__INIT_DATA={"offerId":"1"};</script></body></html>', '1');
  check('og:image', h.ogImage === 'https://cbu01.alicdn.com/img/ibank/a.jpg');
  check('iframe + global', h.iframes.length === 1 && h.windowGlobals.includes('__INIT_DATA'));
  check('inline json with offerId', h.inlineJson.length === 1);
  const ident = redactJson({ buyerId: 'b1', userId: 'u1', keep: 'x' }, { identities: true }) as Record<string, unknown>;
  check('identity redaction', ident.buyerId === '<redacted>' && ident.userId === '<redacted>' && ident.keep === 'x', JSON.stringify(ident));
}

if (failures) {
  console.log(`\n${failures} 项失败`);
  process.exit(1);
}
console.log('\n全部通过');
