/**
 * 1688 商品数据：抓包分析 + 解析器（纯函数，无浏览器依赖，可自测）。
 *
 * V0 第一轮实测（2026-12-25，3 个文具商品）结论：
 *  - PC 详情页全局变量里没有商品数据；数据来自 h5api.m.1688.com 的 mtop 接口（JSONP）
 *  - mtop.1688.wosc.queryOfferSkuSelectorModel → $.data.skuSelectorBizModel
 *      skuInfoMap / originalSkuInfoMap（键 = "规格1>规格2"）、skuProps[].value[].{name,imageUrl}、
 *      skuSelectorModel.tradeModel.{beginAmount, mixModel.mixAmount, offerPriceModel.currentPrices[]}、freightInfo
 *  - 主图 / 详情图 / 商品类目 还没定位——analyze1688 在所有响应正文 + HTML 里按值找（图片 URL）而不是按键名猜
 */
import { formatBytes, isRecord, tryParseJson, truncate } from './util';

/** sniff.ts 的 Sniffed 的结构子集：分析函数只依赖这些字段 */
export interface SniffedItem {
  url: string;
  resourceType?: string;
  method?: string;
  postData?: string;
  status?: number;
  contentType?: string;
  text?: string;
  size?: number;
  error?: string;
}

export interface ApiOverview {
  api: string;
  service?: string;
  method?: string;
  status?: number;
  bytes?: number;
  /** 正文里出现的图片 URL 次数 */
  imageUrls: number;
  /** 其中商品图（/img/ibank/）的次数 */
  productImages: number;
  /** 正文（HTML）里 <img 数量 */
  htmlImages?: number;
  json: boolean;
}

/** 某类标量值在 JSON 里出现的位置（数组下标已泛化为 []），count = 出现次数 */
export interface PathHit {
  api: string;
  service?: string;
  path: string;
  sample: string;
  count: number;
}

/** 一个"图片列表"候选：数组 / 以值为图片 URL 的 map */
export interface ImageListCandidate {
  api: string;
  service?: string;
  path: string;
  count: number;
  /** 'string' = 元素直接是 URL；否则是元素对象里放 URL 的字段名 */
  element: string;
  sample: string;
  /** 看起来是详情图（路径含 desc/detail） */
  detailLike: boolean;
  /** 看起来是规格图（路径含 skuProps / skuInfoMap / sku） */
  skuLike: boolean;
  /** 列表里商品图（/img/ibank/）的数量 */
  productImages: number;
}

export interface DetailCandidate {
  api: string;
  service?: string;
  path: string;
  kind: 'html' | 'imageList' | 'url';
  sample: string;
}

export interface CategoryHit {
  api: string;
  service?: string;
  path: string;
  value: string;
  /** 来自店铺/卖家类接口（shopcard 等），多半是店铺类目而不是商品类目 */
  likelyShop: boolean;
}

export interface DimValue {
  name?: string;
  imageUrl?: string;
}

export interface DimInfo {
  name?: string;
  rawKeys: string[];
  values: DimValue[];
}

export interface AlibabaSku {
  name: string;
  specs: string[];
  skuId?: string | number;
  price?: number;
  originalPrice?: number;
  discountPrice?: number;
  stock?: number;
  imageUrl?: string;
  /** 混批/批发价（1688 的 multiPrice，通常比 price 低一个固定值） */
  multiPrice?: number;
  specId?: string;
  raw: Record<string, unknown>;
}

export interface AlibabaFreight {
  deliveryFee?: string;
  totalCost?: number;
  unitWeight?: number;
  location?: string;
  onePieceFreePostage?: boolean;
  marketingFreePostage?: boolean;
  freeDeliverFee?: boolean;
  templateRemark?: string;
}

export interface AlibabaProduct {
  offerId: string;
  sourceApi: string;
  title?: string;
  /** 主图（skuSelectorModel.mainImageList[].fullPathImageURI，全尺寸） */
  mainImages: string[];
  dims: DimInfo[];
  skus: AlibabaSku[];
  beginAmount?: number;
  mixAmount?: number;
  tiers: Array<{ beginAmount?: number; price?: number }>;
  onePieceFreePostage?: boolean;
  unitWeight?: unknown;
  hasFreightTemplate?: boolean;
  /** SKU 标价（skuInfoMap[].price）范围 */
  priceRange?: { min?: number; max?: number };
  /** 页面主价格文字，如 "9.20-20.80"（tradeModel.priceDisplay） */
  priceDisplay?: string;
  /** SKU 面板里的标价范围文字，如 "￥13.20-￥24.80" */
  skuPriceScale?: string;
  /** tradeModel 里的价格范围（通常是 multiPrice） */
  tradePriceRange?: { min?: number; max?: number };
  freight?: AlibabaFreight;
}

export interface DomImage {
  src: string;
  w: number;
  h: number;
  alt?: string;
}

export interface HtmlAnalysis {
  title: string;
  ogTitle?: string;
  ogImage?: string;
  ogDescription?: string;
  /** HTML 里出现的 alicdn 图片 URL（去重；只保留前 60 个，总数在 imageUrlCount） */
  imageUrls: string[];
  imageUrlCount: number;
  /** 每个图片 URL 前面的属性/键名（src / data-src / imageUrl …），用来判断来源 */
  imageContexts: Array<{ url: string; attr: string; before: string }>;
  /** 图片文件名后缀分布，如 ".jpg_310x310.jpg" ×12 */
  suffixes: Record<string, number>;
  /** 去掉尺寸后缀后的唯一图片数 */
  uniqueImages: number;
  breadcrumb?: string;
  categoryLikeStrings: string[];
  jsonLdBlocks: number;
  iframes: string[];
  windowGlobals: string[];
  /** HTML 内嵌的、含本商品 offerId 的 <script> 块 */
  inlineJson: Array<{ preview: string; length: number }>;
  /** 页面 DOM 里实际渲染出来的大图（由 V0 通过 page.evaluate 采集后填入） */
  domImageCount?: number;
  domImages?: DomImage[];
  /** 类目相关键在 HTML 里的上下文片段（前后各几十字符） */
  categoryContexts: string[];
}

export interface SkuSelectorAnalysis {
  bizKeys: string[];
  modelKeys: string[];
  dims: DimInfo[];
  skuCount: number;
  sampleKey?: string;
  sample?: Record<string, unknown>;
  tradeModel?: unknown;
  freightInfo?: unknown;
  onePieceFreePostage?: unknown;
  skuPriceScale?: unknown;
  skuPriceType?: unknown;
}

export interface AlibabaAnalysis {
  kind: 'alibaba-1688-analysis';
  version: 2;
  offerId: string;
  createdAt: string;
  apis: ApiOverview[];
  imagePaths: PathHit[];
  imageLists: ImageListCandidate[];
  detailCandidates: DetailCandidate[];
  categoryHits: CategoryHit[];
  pricePaths: PathHit[];
  sku: SkuSelectorAnalysis | null;
  parsed: AlibabaProduct | null;
  html: HtmlAnalysis | null;
  /** 页面上 class 含 price 的元素文字（看页面实际展示什么价） */
  priceTexts?: string[];
  notes: string[];
}

export interface V0Verdict {
  sku: boolean;
  skuCount: number;
  mainImageCandidates: string[];
  detailCandidates: string[];
  categoryCandidates: string[];
  notes: string[];
}

export const SKU_SELECTOR_API = 'mtop.1688.wosc.queryOfferSkuSelectorModel';

const IMG_URL_RE = /^(?:https?:)?\/\/[^\s"'\\]*alicdn\.com\/[^\s"'\\]*/i;
const IMG_EXT_RE = /\.(jpe?g|png|webp|gif)([_ .?]|$)/i;
const IBANK_RE = /\/img\/ibank\//i;
const NUM_RE = /^\d+(\.\d+)?$/;
const SHOP_API_RE = /shop|store|seller|member|profile|card/i;
const DETAIL_KEY_RE = /desc|detail/i;
const DETAIL_FALSE_RE = /descUrlPlaceHolder|link|redirect|target|jump|star/i;
const SKU_PATH_RE = /skuProp|skuInfoMap|skuMap|skuList|skuImage|\.skus?\b/i;
const CAT_KEY_RE = /cat/i;
const CAT_FALSE_RE = /indicate|duplicate|scatter|catalog|communicate|allocate|delicate|advocate|educate|locat|dedicat|complicat|concat|catch|attr|certificat|authenticat|dedupl|categoriz/i;

/** h5api mtop 接口名：优先 URL 里的 api 参数，其次 /h5/<api>/<v>/ 路径；其它请求返回 pathname */
export function apiNameOf(url: string): string {
  if (url.startsWith('window://')) return url;
  try {
    const u = new URL(url);
    const api = u.searchParams.get('api');
    if (api) return api;
    const m = /\/h5\/(mtop\.[^/]+)\//.exec(u.pathname);
    return m ? m[1]! : u.pathname;
  } catch {
    return url;
  }
}

/** mtop 聚合接口的 serviceName：URL 的 data 参数或 POST body（JSON / form）里的 mmgaRequest.serviceName */
export function serviceNameOf(item: SniffedItem): string | undefined {
  const candidates: string[] = [];
  try {
    const d = new URL(item.url).searchParams.get('data');
    if (d) candidates.push(d);
  } catch {
    /* ignore */
  }
  if (item.postData) candidates.push(item.postData);
  for (const c of candidates) {
    let json = tryParseJson(c);
    if (json === undefined) {
      try {
        const d = new URLSearchParams(c).get('data');
        if (d) json = tryParseJson(d);
      } catch {
        /* ignore */
      }
    }
    if (!isRecord(json)) continue;
    const scan = (o: Record<string, unknown>, depth: number): string | undefined => {
      if (depth > 4) return undefined;
      if (typeof o.serviceName === 'string') return o.serviceName;
      for (const v of Object.values(o)) {
        if (isRecord(v)) {
          const s = scan(v, depth + 1);
          if (s) return s;
        } else if (typeof v === 'string' && v.startsWith('{')) {
          const inner = tryParseJson(v);
          if (isRecord(inner)) {
            const s = scan(inner, depth + 1);
            if (s) return s;
          }
        }
      }
      return undefined;
    };
    const s = scan(json, 0);
    if (s) return s;
  }
  return undefined;
}

export function isImageUrl(v: string): boolean {
  if (!IMG_URL_RE.test(v)) return false;
  // /img/ibank/ 下没扩展名的也是图，但 .html 不是
  return IMG_EXT_RE.test(v) || (IBANK_RE.test(v) && !/\.html?($|\?)/i.test(v));
}

function generalize(path: string): string {
  return path.replace(/\[\d+\]/g, '[]');
}

/** 按出现顺序遍历所有对象/数组/标量；visit 在进入节点时调用一次 */
function walkNodes(root: unknown, visit: (path: string, node: unknown) => void, maxNodes = 400000): void {
  const queue: Array<{ v: unknown; p: string }> = [{ v: root, p: '$' }];
  let i = 0;
  while (i < queue.length && i < maxNodes) {
    const { v, p } = queue[i++];
    visit(p, v);
    if (Array.isArray(v)) {
      v.forEach((x, idx) => queue.push({ v: x, p: `${p}[${idx}]` }));
    } else if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) queue.push({ v: x, p: `${p}.${k}` });
    }
  }
}

class HitCollector {
  private map = new Map<string, PathHit>();
  constructor(private kind: 'image' | 'price') {}
  add(api: string, service: string | undefined, path: string, sample: string): void {
    const g = generalize(path);
    const key = `${api}|${service ?? ''}|${g}`;
    const hit = this.map.get(key);
    if (hit) hit.count++;
    else this.map.set(key, { api, service, path: g, sample: truncate(sample, this.kind === 'image' ? 120 : 40), count: 1 });
  }
  list(limit: number): PathHit[] {
    return [...this.map.values()].sort((a, b) => b.count - a.count).slice(0, limit);
  }
}

/** "a.b.c" 取值；遇到不存在的键返回 undefined */
export function getPath(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, k) => (isRecord(acc) ? acc[k] : undefined), obj);
}

function toNum(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string' && NUM_RE.test(v.trim())) return Number(v);
  return undefined;
}

/** 对象里第一个值是图片 URL 的字段名 */
function imageFieldOf(o: Record<string, unknown>): string | undefined {
  for (const [k, v] of Object.entries(o)) if (typeof v === 'string' && isImageUrl(v)) return k;
  return undefined;
}

export function parseDims(biz: Record<string, unknown> | undefined): DimInfo[] {
  const model = isRecord(biz?.skuSelectorModel) ? (biz!.skuSelectorModel as Record<string, unknown>) : undefined;
  const props = (biz?.skuProps ?? model?.skuPropsList) as unknown;
  if (!Array.isArray(props)) return [];
  return props.map((p) => {
    const r = isRecord(p) ? p : {};
    const values = (r.value ?? r.values ?? r.valueList) as unknown;
    return {
      name: unescapeHtml(String(r.prop ?? r.propName ?? r.name ?? r.attrName ?? r.attributeName ?? r.title ?? '')) || undefined,
      rawKeys: Object.keys(r),
      values: (Array.isArray(values) ? values : []).map((v) => {
        const vr = isRecord(v) ? v : {};
        return {
          name: unescapeHtml(String(vr.name ?? vr.value ?? vr.text ?? vr.attrValue ?? '')) || undefined,
          imageUrl: (vr.imageUrl ?? vr.image ?? vr.imgUrl ?? vr.url) as string | undefined,
        };
      }),
    };
  });
}

export function parseSkus(json: unknown): AlibabaSku[] {
  const biz = getPath(json, 'data.skuSelectorBizModel');
  if (!isRecord(biz)) return [];
  const cur = (biz.skuInfoMap ?? {}) as Record<string, unknown>;
  const orig = (biz.originalSkuInfoMap ?? {}) as Record<string, unknown>;
  return Object.entries(cur)
    .filter(([, v]) => isRecord(v))
    .map(([name, v]) => {
      const r = v as Record<string, unknown>;
      const o = isRecord(orig[name]) ? (orig[name] as Record<string, unknown>) : {};
      return {
        name: unescapeHtml(name),
        specs: splitSpecKey(name),
        skuId: (r.skuId ?? r.id ?? o.skuId) as string | number | undefined,
        specId: (r.specId ?? o.specId) as string | undefined,
        price: toNum(r.price ?? r.discountPrice ?? o.price),
        originalPrice: toNum(o.price ?? r.originalPrice),
        discountPrice: toNum(r.discountPrice),
        stock: toNum(r.canBookCount ?? r.amountOnSale ?? o.canBookCount),
        imageUrl: (r.imageUrl ?? r.skuImage ?? r.image) as string | undefined,
        multiPrice: toNum(r.multiPrice),
        raw: r,
      };
    });
}

/** 从 queryOfferSkuSelectorModel 响应解析成标准商品结构（只含已确认字段；主图/详情/类目等定位后再补） */
export function parseSkuSelector(json: unknown, offerId = '', title?: string): AlibabaProduct | null {
  const biz = getPath(json, 'data.skuSelectorBizModel');
  if (!isRecord(biz)) return null;
  const skus = parseSkus(json);
  const model = isRecord(biz.skuSelectorModel) ? (biz.skuSelectorModel as Record<string, unknown>) : {};
  const trade = isRecord(model.tradeModel) ? (model.tradeModel as Record<string, unknown>) : {};
  const priceModel = isRecord(trade.offerPriceModel) ? (trade.offerPriceModel as Record<string, unknown>) : {};
  const currentPrices = Array.isArray(priceModel.currentPrices) ? (priceModel.currentPrices as unknown[]) : [];
  const tiers = currentPrices.map((t) => {
    const r = isRecord(t) ? t : {};
    return { beginAmount: toNum(r.beginAmount ?? r.startAmount ?? r.amount), price: toNum(r.price ?? r.unitPrice) };
  });
  const freight = (isRecord(model.freightInfo) ? model.freightInfo : isRecord(biz.freightInfo) ? biz.freightInfo : {}) as Record<string, unknown>;
  const prices = skus.map((s) => s.price).filter((p): p is number => p !== undefined);
  const mainImages = imageUrlsOf(model.mainImageList ?? biz.mainImageList ?? model.imageList);
  return {
    offerId,
    sourceApi: SKU_SELECTOR_API,
    title,
    mainImages,
    dims: parseDims(biz),
    skus,
    beginAmount: toNum(trade.beginAmount ?? trade.offerBeginAmount),
    mixAmount: toNum(getPath(trade, 'mixModel.mixAmount')),
    tiers,
    onePieceFreePostage: typeof biz.onePieceFreePostage === 'boolean' ? biz.onePieceFreePostage : undefined,
    unitWeight: freight.unitWeight,
    hasFreightTemplate: getPath(model, 'extraInfo.offerModelSign.hasFreightTemplate') as boolean | undefined,
    priceRange: prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : undefined,
    priceDisplay: typeof trade.priceDisplay === 'string' ? trade.priceDisplay : undefined,
    skuPriceScale: typeof biz.skuPriceScale === 'string' ? biz.skuPriceScale : undefined,
    tradePriceRange: toNum(trade.minPrice) !== undefined || toNum(trade.maxPrice) !== undefined ? { min: toNum(trade.minPrice), max: toNum(trade.maxPrice) } : undefined,
    freight: {
      deliveryFee: typeof freight.deliveryFee === 'string' ? freight.deliveryFee : undefined,
      totalCost: toNum(freight.totalCost),
      unitWeight: toNum(freight.unitWeight),
      location: typeof freight.location === 'string' ? freight.location : undefined,
      onePieceFreePostage: typeof biz.onePieceFreePostage === 'boolean' ? biz.onePieceFreePostage : undefined,
      marketingFreePostage: typeof freight.marketingFreePostage === 'boolean' ? freight.marketingFreePostage : undefined,
      freeDeliverFee: typeof freight.freeDeliverFee === 'boolean' ? freight.freeDeliverFee : undefined,
      templateRemark: typeof freight.templateRemark === 'string' ? freight.templateRemark : undefined,
    },
  };
}

export function analyzeSkuSelector(json: unknown): SkuSelectorAnalysis | null {
  const biz = getPath(json, 'data.skuSelectorBizModel');
  if (!isRecord(biz)) return null;
  const model = isRecord(biz.skuSelectorModel) ? (biz.skuSelectorModel as Record<string, unknown>) : {};
  const skuMap = (biz.skuInfoMap ?? biz.originalSkuInfoMap ?? {}) as Record<string, unknown>;
  const entries = Object.entries(skuMap);
  const sample = entries.find(([, v]) => isRecord(v));
  return {
    bizKeys: Object.keys(biz),
    modelKeys: Object.keys(model),
    dims: parseDims(biz),
    skuCount: entries.length,
    sampleKey: sample?.[0],
    sample: sample && isRecord(sample[1]) ? (sample[1] as Record<string, unknown>) : undefined,
    tradeModel: model.tradeModel,
    freightInfo: model.freightInfo ?? biz.freightInfo,
    onePieceFreePostage: biz.onePieceFreePostage,
    skuPriceScale: biz.skuPriceScale,
    skuPriceType: biz.skuPriceType,
  };
}

/** 去掉 1688 图片的尺寸后缀和 query，用于"唯一图片"计数 */
export function imageBase(url: string): string {
  return url.replace(/\.(jpe?g|png|webp|gif)_[^/]*?\.(jpe?g|png|webp|gif)(\?[^/]*)?$/i, '.$1').replace(/\?.*$/, '');
}

function imageSuffix(url: string): string {
  const m = /\.(jpe?g|png|webp|gif)(_[^/]*?\.(jpe?g|png|webp|gif))?(\?[^/]*)?$/i.exec(url);
  return m ? `${m[1]!.toLowerCase()}${m[2] ? m[2].toLowerCase() : ''}` : '(other)';
}

/** 从一段 HTML 文本里抽出所有 alicdn 图片 URL（去重） */
export function imageUrlsOfHtml(text: string): string[] {
  const h = text.replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const out: string[] = [];
  for (const m of h.matchAll(/(?:https?:)?\/\/[^\s"'\\()<>]*alicdn\.com\/[^\s"'\\()<>]*/gi)) {
    const url = m[0].replace(/[.,;)&]+$/, '');
    if (isImageUrl(url) && !out.includes(url)) out.push(url);
  }
  return out;
}

/** 用正则从 HTML 里抽 og 元信息、图片（含来源属性）、面包屑、iframe、全局变量、内嵌 JSON */
export function analyzeHtml(html: string, offerId: string): HtmlAnalysis {
  const h = html.replace(/\\\//g, '/').replace(/&amp;/g, '&');
  const title = (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(h)?.[1] ?? '').replace(/\s+/g, ' ').trim();
  const meta = (prop: string): string | undefined => {
    const a = new RegExp(`<meta[^>]*property=["']${prop}["'][^>]*content=["']([^"']*)["']`, 'i').exec(h)?.[1];
    const b = new RegExp(`<meta[^>]*content=["']([^"']*)["'][^>]*property=["']${prop}["']`, 'i').exec(h)?.[1];
    return (a ?? b)?.trim();
  };
  const imageUrls: string[] = [];
  const imageContexts: HtmlAnalysis['imageContexts'] = [];
  const suffixes: Record<string, number> = {};
  const bases = new Set<string>();
  const re = /(?:https?:)?\/\/[^\s"'\\()<>]*alicdn\.com\/[^\s"'\\()<>]*/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(h)) && imageUrls.length < 300) {
    const url = m[0].replace(/[.,;)]+$/, '');
    if (!isImageUrl(url)) continue;
    if (imageUrls.includes(url)) continue;
    imageUrls.push(url);
    bases.add(imageBase(url));
    const sfx = imageSuffix(url);
    suffixes[sfx] = (suffixes[sfx] ?? 0) + 1;
    if (imageContexts.length < 40) {
      const before = h.slice(Math.max(0, m.index - 70), m.index);
      const attr = /([\w-]+)\s*[=:]\s*\\?["']?$/i.exec(before)?.[1] ?? '?';
      imageContexts.push({ url, attr, before: before.slice(-40) });
    }
  }
  const crumbMatch = /<(\w+)[^>]*class="[^"]*(?:crumb|bread)[^"]*"[^>]*>([\s\S]*?)<\/\1>/i.exec(h);
  const breadcrumb = crumbMatch ? crumbMatch[2]!.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) : undefined;
  const categoryLikeStrings = [...new Set([...h.matchAll(/"(cat[\w]*|category[\w]*|leaf[\w]*cat[\w]*)"\s*:\s*"([^"]{1,60})"/gi)].map((x) => `${x[1]}=${x[2]}`))].slice(0, 15);
  const categoryContexts = [...new Set([...h.matchAll(/.{0,160}"(?:leafCat|cat|category)[\w]*"\s*:\s*(?:"[^"]{0,60}"|-?\d+).{0,80}/gi)].map((x) => x[0].replace(/\s+/g, ' ')))].slice(0, 8);
  const jsonLdBlocks = (h.match(/<script[^>]+type=["']application\/ld\+json["']/gi) ?? []).length;
  const iframes = [...new Set([...h.matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)].map((x) => x[1]!))].slice(0, 10);
  const windowGlobals = [...new Set([...h.matchAll(/window\.(__[A-Za-z0-9_$]+)\s*=/g)].map((x) => x[1]!))].slice(0, 40);
  const inlineJson: HtmlAnalysis['inlineJson'] = [];
  const offerRe = new RegExp(`"offerId"\\s*:\\s*"?${offerId}"?`, 'g');
  let om: RegExpExecArray | null;
  while ((om = offerRe.exec(h)) && inlineJson.length < 6) {
    const start = Math.max(0, h.lastIndexOf('<script', om.index));
    const end = h.indexOf('</script>', om.index);
    inlineJson.push({ preview: h.slice(start, start + 140).replace(/\s+/g, ' '), length: end > start ? end - start : 0 });
  }
  return { title, ogTitle: meta('og:title'), ogImage: meta('og:image'), ogDescription: meta('og:description')?.slice(0, 200), imageUrls: imageUrls.slice(0, 60), imageUrlCount: imageUrls.length, imageContexts, categoryContexts, suffixes, uniqueImages: bases.size, breadcrumb, categoryLikeStrings, jsonLdBlocks, iframes, windowGlobals, inlineJson };
}

/** 正文里 <img 的数量（详情 HTML 判断用） */
export function countImgTags(text: string): number {
  return (text.match(/<img\b/gi) ?? []).length;
}

/** 商品图（1688 商品图都在 /img/ibank/ 下；imgextra / tps / tfs 是页面图标） */
export function isProductImageUrl(v: string): boolean {
  return IBANK_RE.test(v) && IMG_URL_RE.test(v);
}

/** 1688 的 SKU 键里 ">" 可能被转义成 "&gt;"，名称里也可能有 HTML 实体 */
export function unescapeHtml(s: string): string {
  return s
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** 把 SKU 键 "规格1>规格2" 拆成规格值列表 */
export function splitSpecKey(key: string): string[] {
  return unescapeHtml(key)
    .split(/>/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function imageUrlOfListElement(el: unknown): string | undefined {
  if (typeof el === 'string') return isImageUrl(el) ? el : undefined;
  if (!isRecord(el)) return undefined;
  // 优先全尺寸字段，再退到任意图片字段
  for (const k of ['fullPathImageURI', 'fullPathImageUri', 'imageUrl', 'image', 'imgUrl', 'url', 'img']) {
    const v = el[k];
    if (typeof v === 'string' && isImageUrl(v)) return v;
  }
  const f = imageFieldOf(el);
  return f ? String(el[f]) : undefined;
}

/** 图片列表 / 图片对象数组 → URL 列表（去重） */
export function imageUrlsOf(node: unknown): string[] {
  const out: string[] = [];
  const push = (u: string | undefined): void => {
    if (u && !out.includes(u)) out.push(u);
  };
  if (Array.isArray(node)) node.forEach((el) => push(imageUrlOfListElement(el)));
  else if (isRecord(node)) Object.values(node).forEach((v) => push(typeof v === 'string' && isImageUrl(v) ? v : imageUrlOfListElement(v)));
  return out;
}

/** 对一个商品页抓到的所有接口响应 + 页面 HTML + window.context 做整体分析 */
export function analyze1688(items: SniffedItem[], html: string | null, offerId: string, domImages: DomImage[] = [], extra: { context?: unknown; priceTexts?: string[] } = {}): AlibabaAnalysis {
  const all: SniffedItem[] = [...items];
  if (extra.context !== undefined) {
    all.unshift({ url: 'window://context', resourceType: 'global', method: 'GET', status: 200, contentType: 'application/json', text: JSON.stringify(extra.context) });
  }
  const apis: ApiOverview[] = [];
  const image = new HitCollector('image');
  const price = new HitCollector('price');
  const imageLists: ImageListCandidate[] = [];
  const details: DetailCandidate[] = [];
  const categories: CategoryHit[] = [];
  const catSeen = new Set<string>();
  const notes: string[] = [];
  let sku: SkuSelectorAnalysis | null = null;
  let parsed: AlibabaProduct | null = null;
  const titleFromHtml = html ? (/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').replace(/\s+/g, ' ').replace(/\s*[-_|]\s*阿里巴巴\s*$/, '').trim() : undefined;

  for (const it of all) {
    const api = apiNameOf(it.url);
    const service = serviceNameOf(it);
    const json = it.text ? tryParseJson(it.text) : undefined;
    const isJson = json !== undefined;
    const overview: ApiOverview = { api, service, method: it.method, status: it.status, bytes: it.size, imageUrls: 0, productImages: 0, json: isJson };
    if (it.error) notes.push(`${api}${service ? `[${service}]` : ''}: ${it.error}`);
    apis.push(overview);

    if (!isJson) {
      // 非 JSON 正文（iframe 里的详情 HTML 等）：按 HTML 处理
      const text = it.text ?? '';
      overview.htmlImages = countImgTags(text);
      const urls = imageUrlsOfHtml(text);
      overview.imageUrls = urls.length;
      overview.productImages = urls.filter(isProductImageUrl).length;
      if (urls.length) {
        const product = urls.filter(isProductImageUrl);
        imageLists.push({ api, service, path: '<html-body>', count: urls.length, element: 'string', sample: urls[0]!, detailLike: DETAIL_KEY_RE.test(api + ' ' + (service ?? '')) || overview.htmlImages >= 3, skuLike: false, productImages: product.length });
        details.push({ api, service, path: '<html-body>', kind: 'html', sample: `<img ×${overview.htmlImages}, 商品图 ${product.length}, 首图 ${truncate(product[0] ?? urls[0]!, 100)}` });
      }
      continue;
    }

    walkNodes(json, (path, node) => {
      if (Array.isArray(node)) {
        if (node.length >= 3 && path.split('.').length <= 8) {
          const sampleSlice = node.slice(0, 12);
          const urls = imageUrlsOf(sampleSlice);
          if (urls.length >= 3 && urls.length >= Math.ceil(sampleSlice.length * 0.6)) {
            const product = urls.filter(isProductImageUrl).length;
            imageLists.push({ api, service, path: generalize(path), count: node.length, element: typeof sampleSlice[0] === 'string' ? 'string' : 'object', sample: urls[0]!, detailLike: DETAIL_KEY_RE.test(path), skuLike: SKU_PATH_RE.test(path), productImages: Math.round((product / urls.length) * node.length) });
          }
        }
        return;
      }
      if (isRecord(node)) {
        const vals = Object.values(node);
        if (vals.length >= 3 && vals.length <= 200 && path.split('.').length <= 8 && vals.every((v) => typeof v === 'string' && isImageUrl(v))) {
          const product = vals.filter((v) => isProductImageUrl(v as string)).length;
          imageLists.push({ api, service, path: generalize(path), count: vals.length, element: 'string', sample: String(vals[0]), detailLike: DETAIL_KEY_RE.test(path), skuLike: SKU_PATH_RE.test(path), productImages: product });
        }
        return;
      }
      if (typeof node !== 'string') {
        if (typeof node === 'number' && CAT_KEY_RE.test(path.slice(path.lastIndexOf('.') + 1))) {
          const key = path.slice(path.lastIndexOf('.') + 1);
          if (!CAT_FALSE_RE.test(key)) {
            const g = generalize(path);
            const seen = `${api}|${service ?? ''}|${g}`;
            if (!catSeen.has(seen)) {
              catSeen.add(seen);
              categories.push({ api, service, path: g, value: String(node), likelyShop: SHOP_API_RE.test(api + ' ' + (service ?? '')) });
            }
          }
        }
        return;
      }
      const key = path.slice(path.lastIndexOf('.') + 1);
      if (isImageUrl(node)) {
        overview.imageUrls++;
        if (isProductImageUrl(node)) {
          overview.productImages++;
          image.add(api, service, path, node);
        }
      }
      if (/<img\b/i.test(node)) {
        // 字符串里内嵌的 HTML（详情描述）：里面的图也算这个接口的商品图
        overview.productImages += imageUrlsOfHtml(node).filter(isProductImageUrl).length;
      }
      if (DETAIL_KEY_RE.test(key) && !DETAIL_FALSE_RE.test(key)) {
        if (/<img\b/i.test(node)) details.push({ api, service, path: generalize(path), kind: 'html', sample: `<img ×${countImgTags(node)}, 商品图 ${imageUrlsOfHtml(node).filter(isProductImageUrl).length}, len=${node.length}` });
        else if (isProductImageUrl(node)) details.push({ api, service, path: generalize(path), kind: 'url', sample: node });
        else if (/\.s?html?(\?|$)/i.test(node) && !/link|redirect|target|jump/i.test(key)) details.push({ api, service, path: generalize(path), kind: 'url', sample: node });
      }
      if (CAT_KEY_RE.test(key) && !CAT_FALSE_RE.test(key) && node.length > 0 && node.length < 80) {
        const g = generalize(path);
        const seen = `${api}|${service ?? ''}|${g}`;
        if (!catSeen.has(seen)) {
          catSeen.add(seen);
          categories.push({ api, service, path: g, value: node, likelyShop: SHOP_API_RE.test(api + ' ' + (service ?? '')) });
        }
      }
      if (/price/i.test(key) && NUM_RE.test(node) && node.length < 12) price.add(api, service, path, node);
    });
    if (api === SKU_SELECTOR_API && !sku) {
      sku = analyzeSkuSelector(json);
      parsed = parseSkuSelector(json, offerId, titleFromHtml);
    }
  }

  apis.sort((a, b) => b.productImages - a.productImages || b.imageUrls - a.imageUrls);
  imageLists.sort((a, b) => b.productImages - a.productImages || b.count - a.count);
  const htmlAnalysis = html ? analyzeHtml(html, offerId) : null;
  if (htmlAnalysis) {
    htmlAnalysis.domImageCount = domImages.length;
    htmlAnalysis.domImages = domImages.slice(0, 40);
  }
  if (!sku) notes.push(`没抓到 ${SKU_SELECTOR_API}——页面可能没加载完、没登录被风控，或接口名变了`);
  if (!parsed?.mainImages.length) notes.push('没拿到 skuSelectorModel.mainImageList（主图）');
  if (!imageLists.some((c) => c.productImages >= 3)) notes.push('没有找到 ≥3 张商品图的列表');
  if (!details.some((d) => d.kind !== 'url' || isProductImageUrl(d.sample))) notes.push('没有找到详情描述（含 <img 的 HTML）');
  if (!categories.some((c) => !c.likelyShop && /leaf|category|cat$/i.test(c.path))) notes.push('没有找到商品类目键');
  if (htmlAnalysis && htmlAnalysis.imageUrls.length === 0 && domImages.length === 0) notes.push('页面里没有 alicdn 图片——可能没加载出来或被风控');

  return {
    kind: 'alibaba-1688-analysis',
    version: 2,
    offerId,
    createdAt: new Date().toISOString(),
    apis,
    imagePaths: image.list(25),
    imageLists: imageLists.filter((c) => c.productImages >= 3).slice(0, 20),
    detailCandidates: details.slice(0, 30),
    categoryHits: categories.slice(0, 40),
    pricePaths: price.list(20),
    sku,
    parsed,
    html: htmlAnalysis,
    priceTexts: extra.priceTexts?.slice(0, 30),
    notes,
  };
}

/** 自动判断：哪些字段已经能定位（给出最佳候选路径），哪些还缺 */
export function verdictOf(a: AlibabaAnalysis): V0Verdict {
  const main = a.imageLists.filter((c) => !c.detailLike && !c.skuLike && c.productImages >= 3).map((c) => `${c.api}${c.service ? `[${c.service}]` : ''} ${c.path} ×${c.count}${c.element !== 'string' ? ` (.${c.element})` : ''}`);
  if (a.parsed?.mainImages.length) main.unshift(`skuSelectorModel.mainImageList ×${a.parsed.mainImages.length}`);
  const detail = a.detailCandidates.filter((d) => d.kind !== 'url' || isProductImageUrl(d.sample)).map((d) => `${d.api}${d.service ? `[${d.service}]` : ''} ${d.path} ${d.kind}`);
  const cat = a.categoryHits.filter((c) => !c.likelyShop).map((c) => `${c.api}${c.service ? `[${c.service}]` : ''} ${c.path} = ${c.value}`);
  const notes: string[] = [];
  if (!a.parsed?.skus.length) notes.push('SKU 没解析出来');
  if (!main.length) notes.push('主图列表还没定位');
  if (!detail.length) notes.push('详情图还没定位');
  if (!cat.length) notes.push('商品类目还没定位');
  return { sku: !!a.parsed?.skus.length, skuCount: a.parsed?.skus.length ?? 0, mainImageCandidates: main, detailCandidates: detail, categoryCandidates: cat, notes };
}

export function printAnalysis(a: AlibabaAnalysis, domImageCount = 0): void {
  const out = console.log;
  const tag = (x: { api: string; service?: string }): string => `${x.api}${x.service ? `[${x.service}]` : ''}`;
  out(`\n  ══ 1688 分析 · offer ${a.offerId} ══`);
  if (a.html) {
    out(`  标题: ${a.html.title}`);
    out(`  页面价格文字: ${a.priceTexts?.length ? a.priceTexts.slice(0, 12).join(' | ') : '(无)'}`);
    out(`  HTML 内 alicdn 图片: ${a.html.imageUrlCount} 个（去尺寸后缀 ${a.html.uniqueImages} 张）  DOM ≥200px: ${domImageCount} 张`);
    out(`  iframe: ${a.html.iframes.length ? a.html.iframes.map((u) => u.replace(/^https?:\/\//, '').slice(0, 70)).join(' | ') : '(无)'}`);
    out(`  含 offerId 的内嵌 script: ${a.html.inlineJson.length} 个${a.html.inlineJson.length ? '，最大 ' + Math.max(...a.html.inlineJson.map((j) => j.length)) + 'B' : ''}`);
    out(`  类目相关字符串: ${a.html.categoryLikeStrings.slice(0, 6).join(' | ') || '(无)'}`);
    for (const c of a.html.categoryContexts.slice(0, 3)) out(`      …${c}…`);
  }
  out(`\n  接口 ${a.apis.length} 个（按商品图数排序）:`);
  for (const x of a.apis.filter((x) => x.productImages || x.htmlImages).slice(0, 12)) out(`      ▣ ${tag(x)}  ${x.method ?? '?'} ${x.status ?? '?'}${x.bytes ? ` ${formatBytes(x.bytes)}` : ''}  商品图 ${x.productImages}${x.htmlImages ? ` <img×${x.htmlImages}` : ''}`);
  out(`\n  商品图列表（≥3 张 /img/ibank/ 图）:`);
  for (const c of a.imageLists.slice(0, 8)) out(`      ${c.detailLike ? '详情?' : c.skuLike ? '规格图' : '主图?'} ${tag(c)}  ${c.path}  ×${c.count}（商品图 ${c.productImages}）\n              ${c.sample.slice(0, 90)}`);
  out(`\n  详情候选:`);
  for (const d of a.detailCandidates.slice(0, 8)) out(`      ${d.kind.padEnd(9)} ${tag(d)}  ${d.path}  ${d.sample.slice(0, 90)}`);
  out(`\n  类目候选（★=店铺类接口）:`);
  for (const c of a.categoryHits.slice(0, 10)) out(`      ${c.likelyShop ? '★' : ' '} ${tag(c)}  ${c.path} = ${c.value}`);

  if (a.sku) {
    out(`\n  queryOfferSkuSelectorModel:  维度 ${a.sku.dims.map((d) => `${d.name ?? '?'}(${d.values.length})`).join(' × ') || '-'}   SKU ${a.sku.skuCount}   样例键: ${a.sku.sampleKey ?? '-'}`);
    out(`      skuSelectorModel 键: ${(a.sku.modelKeys ?? []).join(', ')}`);
    if (a.sku.sample) out(`      样例 SKU: ${JSON.stringify(a.sku.sample, (_k, v) => (typeof v === 'string' && v.length > 80 ? v.slice(0, 80) + '…' : v)).slice(0, 400)}`);
    out(`      tradeModel(截断): ${JSON.stringify(a.sku.tradeModel, (_k, v) => (typeof v === 'string' && v.length > 60 ? v.slice(0, 60) + '…' : v)).slice(0, 500)}`);
    out(`      freightInfo: ${JSON.stringify(a.sku.freightInfo).slice(0, 300)}`);
  }
  if (a.parsed) {
    const p = a.parsed;
    out(`\n  解析器试跑 → 标准 Product:`);
    out(`      标题: ${p.title}`);
    out(`      主图 ${p.mainImages.length} 张   维度 ${p.dims.length}（${p.dims.map((d) => `${d.name ?? '?'}:${d.values.length}`).join('，')}）   SKU ${p.skus.length}`);
    out(`      价格: 页面显示 ${p.priceDisplay ?? '-'}   SKU 标价 ${p.skuPriceScale ?? '-'}   起批量 ${p.beginAmount ?? '?'}   混批 ${p.mixAmount ?? '-'}   运费 ${p.freight?.deliveryFee ?? '?'}${p.freight?.totalCost !== undefined ? ` 预估 ${p.freight.totalCost}` : ''}`);
    for (const s of p.skus.slice(0, 4)) out(`      ${s.specs.join(' > ')}  price=${s.price} multiPrice=${s.multiPrice} stock=${s.stock} skuId=${s.skuId}`);
  }
  if (a.notes.length) {
    out(`\n  注意:`);
    for (const n of a.notes) out(`      ! ${n}`);
  }
}
