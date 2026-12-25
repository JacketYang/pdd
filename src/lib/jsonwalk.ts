import { isRecord } from './util';

export interface WalkOptions {
  maxDepth?: number;
  maxNodes?: number;
  maxHits?: number;
}

/**
 * 广度优先遍历 JSON，找出键名命中正则的路径（如 `$.globalData.offerBaseInfo.subject`）。
 * 用于 V0：拿到 1688 页面数据后，不用人眼读几 MB 的 JSON 就能定位字段。
 */
export function findKeyPaths(root: unknown, patterns: Record<string, RegExp>, opts: WalkOptions = {}): Record<string, string[]> {
  const maxDepth = opts.maxDepth ?? 10;
  const maxNodes = opts.maxNodes ?? 300000;
  const maxHits = opts.maxHits ?? 25;
  const hits: Record<string, string[]> = {};
  for (const k of Object.keys(patterns)) hits[k] = [];

  let nodes = 0;
  const queue: Array<{ v: unknown; p: string; d: number }> = [{ v: root, p: '$', d: 0 }];
  while (queue.length && nodes < maxNodes) {
    const item = queue.shift()!;
    nodes++;
    const { v, p, d } = item;
    if (Array.isArray(v)) {
      if (d < maxDepth) {
        v.forEach((x, i) => {
          if (i < 3 || i === v.length - 1) queue.push({ v: x, p: `${p}[${i === v.length - 1 && i >= 3 ? 'last' : i}]`, d: d + 1 });
        });
      }
      continue;
    }
    if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) {
        for (const [name, re] of Object.entries(patterns)) {
          if (hits[name]!.length < maxHits && re.test(k)) hits[name]!.push(`${p}.${k}`);
        }
        if (d < maxDepth) queue.push({ v: x, p: `${p}.${k}`, d: d + 1 });
      }
    }
  }
  return hits;
}
