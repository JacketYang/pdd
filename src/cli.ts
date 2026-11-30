import { detectBrowsers, openPath } from './lib/browser';
import { log, say } from './lib/log';
import { DATA_DIR, DIR, ensureDirs } from './lib/paths';
import { ask, closeRL, pause } from './lib/prompts';
import { listProfiles } from './lib/profiles';
import { v0Probe } from './commands/v0_1688';
import { v1Record } from './commands/v1_record';
import { v2Probe } from './commands/v2_probe';
import { exportDiag } from './commands/diag';

function banner(): void {
  say('拼多多多店 1688 铺货工具 · Phase 0 验证工具');
  say(`数据目录: ${DATA_DIR}`);
  say(`Node ${process.version} · ${process.platform}`);
}

async function showEnv(): Promise<void> {
  say('');
  say(`Node: ${process.version}（需要 ≥ 20）`);
  say(`数据目录: ${DATA_DIR}`);
  say(`  登录态 profiles/: ${listProfiles('pdd').length ? listProfiles('pdd').map((n) => `pdd-${n}`).join(', ') : '(无)'}${listProfiles('1688').length ? ` 1688-${listProfiles('1688').join(',')}` : ''}`);
  say(`  报告 reports/: ${DIR.reports}`);
  const browsers = detectBrowsers();
  say(`浏览器: ${browsers.length ? browsers.join(' ; ') : '未检测到 Chrome/Edge（可运行 npx playwright install chromium 作为备选）'}`);
}

async function main(): Promise<void> {
  ensureDirs();
  banner();
  log(`cli start, dataDir=${DATA_DIR}`);

  if (Number(process.versions.node.split('.')[0]) < 20) {
    say('[!] Node 版本过低，建议升级到 20 以上的 LTS。');
  }

  for (;;) {
    say('');
    say('──────────────────────────────────────────');
    say('[1] V0  1688 数据源探测（登录 1688 + 打开 1~3 个商品页）');
    say('[2] V1  录制拼多多商品发布（登录后台 + 手动发一个商品）');
    say('[3] V2  接口探针（页面内 fetch 是否自动带签名）');
    say('[4] V3  实发测试（待 V1 报告分析后开放）');
    say('[5] 导出诊断包（发给开发者用）');
    say('[6] 打开数据目录');
    say('[7] 查看环境');
    say('[0] 退出');
    const c = await ask('选择: ');
    try {
      switch (c) {
        case '1':
          await v0Probe();
          break;
        case '2':
          await v1Record();
          break;
        case '3':
          await v2Probe();
          break;
        case '4':
          say('V3 需要 V1 的录制结果分析后再提供（上传接口的 payload 模板要从录制里提取）。');
          break;
        case '5':
          await exportDiag();
          break;
        case '6':
          openPath(DATA_DIR);
          break;
        case '7':
          await showEnv();
          break;
        case '0':
        case 'q':
        case 'quit':
        case 'exit':
          closeRL();
          log('cli exit');
          process.exit(0);
          break;
        default:
          say('没有这个选项。');
      }
    } catch (e) {
      const msg = e instanceof Error ? e.stack ?? e.message : String(e);
      log(`command failed: ${msg}`, 'error');
      say('');
      say(`[✗] 出错: ${e instanceof Error ? e.message.split('\n')[0] : String(e)}`);
      say('    详细信息已写入 logs/。可以选 [5] 导出诊断包发给我。');
      await pause('按回车回到菜单 → ');
    }
  }
}

main().catch((e) => {
  log(`fatal: ${e instanceof Error ? e.stack ?? e.message : String(e)}`, 'error');
  console.error(e);
  process.exit(1);
});
