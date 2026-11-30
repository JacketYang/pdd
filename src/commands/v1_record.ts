import { Recorder, type CaptureFile } from '../lib/capture';
import { launchProfile } from '../lib/browser';
import { DIR } from '../lib/paths';
import { log, rule, say } from '../lib/log';
import { pause } from '../lib/prompts';
import { chooseProfile } from '../lib/profiles';
import { writeCapture, writeReport } from '../lib/report';
import { buildSummary, type CaptureSummary } from '../lib/summary';
import { sleep } from '../lib/util';

const BACKEND_HOME = 'https://mms.pinduoduo.com/';

/**
 * V1：录制一次手动发布。
 * 用户在工具拉起的浏览器里登录商家后台、手动发一个商品；
 * 录制器抓下全部请求，并用四个回车把过程切成：登录 → 打开发布页选类目 → 填表 → 提交。
 * 产出：captures/v1-*.json（完整，已脱敏） + reports/v1-*.json（摘要）
 */
export async function v1Record(): Promise<void> {
  rule('V1 录制拼多多商品发布');
  say('这一步只需要做一次（以后每个新品类目各一次）。');
  say('工具会打开一个 Chrome 窗口，你在里面像平时一样登录、发一个商品；');
  say('它在旁边把所有网络请求记下来，用来搞清楚发布接口长什么样、要不要签名。');
  say('');

  const profile = await chooseProfile('pdd', '店铺');
  say(`\n启动浏览器（profile: ${profile.name}）...`);
  const ctx = await launchProfile(profile.dir);
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  const rec = new Recorder(ctx, { initialPhase: 'phase0_open_and_login' });

  try {
    await page.goto(BACKEND_HOME, { waitUntil: 'domcontentloaded', timeout: 60000 }).catch((e) => log(`open backend: ${String(e).split('\n')[0]}`, 'warn'));
    await sleep(1500);

    say('');
    say('① 浏览器已打开拼多多商家后台。如果还没登录：用「拼多多商家版」App 扫码登录。');
    say('   登录成功、看到后台首页后，回到这个窗口按回车。');
    await pause('   登录完成后按回车 → ');
    rec.mark('phase1_open_publish_pick_category');
    await rec.snapshotPages('after-login', DIR.screens);

    say('');
    say('② 进入「商品发布」页面，选择类目（建议先用你主做的类目，比如文具）。');
    say('   等类目的属性表单加载出来。先不要填商品信息。');
    await pause('   类目选好后按回车 → ');
    rec.mark('phase2_fill_form');
    await rec.snapshotPages('category-picked', DIR.screens);

    say('');
    say('③ 像平时一样填完一个商品：标题、图片、规格/SKU、价格、库存、物流模板……');
    say('   填完先不要点「发布」。');
    await pause('   填完（未发布）按回车 → ');
    rec.mark('phase3_submit');
    await rec.snapshotPages('form-filled', DIR.screens);
    await rec.dumpHtml('form-filled', DIR.html);

    say('');
    say('④ 点「发布」，等页面给出结果（成功提示或报错都行）。');
    await pause('   看到结果后按回车 → ');
    rec.mark('phase4_result');
    await sleep(3000);
    await rec.snapshotPages('after-submit', DIR.screens);
    await rec.dumpHtml('after-submit', DIR.html);

    say('\n整理录制结果...');
    await rec.flush();
    rec.stop();
    await sleep(300);
    await rec.flush();

    const capture: CaptureFile = rec.toJSON('v1-record', { store: profile.name, profileDir: profile.dir, homeUrl: BACKEND_HOME });
    const capturePath = writeCapture(`v1-${profile.name}`, capture);
    const summary = buildSummary(capture);
    const summaryPath = writeReport(`v1-${profile.name}`, summary);

    printSummary(summary, capture);
    say('');
    say(`完整录制（本地，已脱敏）: ${capturePath}`);
    say(`摘要报告（发给我）      : ${summaryPath}`);
    say(`截图目录               : ${DIR.screens}`);
    say('');
    say('下一步：菜单选 [5] 导出诊断包，把 zip 发给我；或者只发 reports/ 里的 v1 摘要。');
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

export function printSummary(s: CaptureSummary, cap: CaptureFile): void {
  const byId = new Map(cap.entries.map((e) => [e.id, e] as const));
  rule('V1 摘要');
  const sec = Math.round(s.durationMs / 1000);
  say(`录制时长 ${sec}s，请求总数 ${s.stats.total}，接口类 ${s.stats.byKind.api ?? 0}，POST ${s.stats.byMethod.POST ?? 0}，异常 ${s.stats.errors}`);
  say(`阶段分布: ${Object.entries(s.stats.byPhase)
    .map(([k, v]) => `${k}=${v}`)
    .join('  ')}`);
  say(`请求头里出现最多的 host: ${Object.entries(s.stats.byHost)
    .slice(0, 6)
    .map(([k, v]) => `${k}(${v})`)
    .join(', ')}`);

  const sigNames = Object.keys(s.signatureHeaders);
  if (sigNames.length) {
    say(`签名类请求头: ${sigNames.map((k) => `${k} ×${s.signatureHeaders[k]!.count} [${s.signatureHeaders[k]!.hosts.join(',')}] 样例 "${s.signatureHeaders[k]!.samplePrefix}…"`).join('\n              ')}`);
  } else {
    say('签名类请求头: 未发现（接口可能不要求签名，也可能用了别的名字——看完整录制）');
  }

  say('');
  say('候选接口（启发式猜测，仅供参考）:');
  let any = false;
  for (const [name, ids] of Object.entries(s.candidates)) {
    if (!ids.length) continue;
    any = true;
    say(`  ◆ ${name} (${ids.length})`);
    for (const id of ids.slice(0, 10)) {
      const e = byId.get(id);
      if (!e) continue;
      say(`      #${e.id} ${e.method} ${e.host}${e.path.slice(0, 80)} → ${e.status ?? '?'}  [${e.phase}]  req{${(e.requestBody?.json && Object.keys(e.requestBody.json as object).slice(0, 6).join(',')) || e.requestBody?.contentType?.split(';')[0] || '-'}}  res{${(e.responseBody?.json && Object.keys(e.responseBody.json as object).slice(0, 6).join(',')) || '-'}}`);
    }
  }
  if (!any) say('  （没有命中启发式规则——没关系，看下面的接口列表）');

  say('');
  say('全部接口（按出现次数，前 30）:');
  for (const ep of s.endpoints.slice(0, 30)) {
    say(`  ${ep.method.padEnd(4)} ${ep.host}${ep.path.slice(0, 70)}`);
    say(`       ×${ep.count} 状态[${ep.statuses.join(',')}] 阶段[${ep.phases.join(',')}] 签名头[${ep.signatureHeaderNames.join(',') || '-'}] 文件上传[${ep.hasMultipartFile ? '是' : '否'}]`);
    say(`       req{${ep.requestKeys.slice(0, 8).join(',')}}  res{${ep.responseKeys.slice(0, 8).join(',')}}`);
  }

  const pages = cap.navigations.filter((n) => !n.url.startsWith('about:'));
  if (pages.length) {
    say('');
    say('页面跳转:');
    for (const n of pages.slice(0, 15)) say(`  ${new Date(n.ts).toLocaleTimeString()}  ${n.url.slice(0, 120)}`);
  }
}
