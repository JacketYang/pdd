# 拼多多多店 1688 铺货工具（个人自用）

从 1688 采集商品 → 按公式加价 → 自动发布到多个拼多多店铺。
设计文档见 [docs/DESIGN.md](docs/DESIGN.md)。

当前阶段：**Phase 0 — 验证**。先搞清楚两件事，再写业务代码：
1. 1688 详情页能不能拿到完整商品数据（V0）
2. 拼多多商家后台的发布接口长什么样、要不要签名、页面能不能替我们签（V1 / V2）

## 环境要求

- Windows 10（macOS / Linux 也能跑，用 `./start.sh`）
- Node.js ≥ 20（LTS）：https://nodejs.org/ ，安装时一路默认
- Chrome（没有就用 Edge；都没有时运行 `npx playwright install chromium`）
- Git（拉代码用）

## 第一次运行

```bat
git clone https://github.com/JacketYang/pdd.git
cd pdd
start.bat
```

`start.bat` 第一次会自动 `npm install`（约 1 分钟），以后直接进菜单。

以后更新代码：在 `pdd` 目录里执行 `git pull`（默认就在 `main` 分支，每次改动合并后会进 `main`），再双击 `start.bat`。
查看当前代码版本：`git log --oneline -1`。

## 菜单说明

```
[1] V0  1688 数据源探测
[2] V1  录制拼多多商品发布
[3] V2  接口探针
[4] V3  实发测试（待开放）
[5] 导出诊断包
[6] 打开数据目录
[7] 查看环境
```

### 建议顺序

**V0（5 分钟）**
1. 选 `[1]`，浏览器打开 1688，建议先登录（数据更全），回终端按回车
2. 粘贴 2~3 个文具类商品的详情页链接，空行结束
3. 每个商品约等 30 秒（打开页面、一路滚到底触发懒加载、抓接口），终端会打印分析：SKU/价格是否解析成功、主图/详情图/类目在哪个接口
4. 跑完把 `reports/v0-1688-*.json` 贴给我；接口的完整正文存在 `captures/v0-bodies-*.json`（本地，已脱敏），需要时用 `[5]` 打包一起发

**V1（10 分钟，只需一次）**
1. 选 `[2]`，输入店铺代号（如 `store1`，以后每店一个 profile）
2. 浏览器打开拼多多商家后台 → 扫码登录 → 回终端按回车
3. 进「商品发布」，选好类目 → 按回车
4. 像平时一样填完一个商品（不要点发布）→ 按回车
5. 点「发布」，看到结果 → 按回车
6. 终端会打印摘要，并写两个文件：
   - `captures/v1-store1-*.json`：完整录制（本地留着）
   - `reports/v1-store1-*.json`：摘要（**发给我**）

**V2（2 分钟）**
1. 选 `[3]`，从列表挑一个只读接口（默认第 1 个）
2. 用同一个店铺 profile，确认已登录后按回车
3. 看结论那一行：`✓` 表示页面能替我们签名 / 接口不校验签名；`✗` 表示要走备选方案

**导出**
选 `[5]`，生成 `%LOCALAPPDATA%\pdd-uploader\pdd-uploader-diag-*.zip`，发给我。
或者只发 `reports/` 下的 `v0-*.json` `v1-*.json` `v2-*.json`。

## 数据目录

`%LOCALAPPDATA%\pdd-uploader\`（可用环境变量 `PDD_UPLOADER_DATA_DIR` 改）

| 目录 | 内容 | 会不会发出去 |
|---|---|---|
| `profiles/` | 浏览器登录态（拼多多各店、1688） | **绝不**。等同于你的账号，不要拷给任何人 |
| `reports/` | V0/V1/V2 摘要 | 会 |
| `captures/` | 完整录制、截图、HTML、V0 接口正文（cookie/签名/账号 id 已脱敏；V0 正文可能几十 MB） | 诊断包里会带 |
| `logs/` | 运行日志 | 会 |

## 常见问题

**终端中文乱码**
用 Windows Terminal 或 PowerShell 打开 `start.bat`；旧版 cmd 窗口可能显示不全，不影响功能。

**提示无法启动浏览器**
- 确认装了 Chrome 或 Edge
- 如果同一个店铺 profile 的浏览器窗口还开着，先关掉
- 还不行：`npx playwright install chromium`，工具会自动退回用自带的 Chromium

**浏览器闪退 / 想中途停**
直接关浏览器窗口，终端会报错回到菜单；登录态已经保存在 profile 里，不会丢。

**V1 录制时手滑直接点了发布怎么办**
没关系，录制照样有效，按提示继续按回车即可。

## 开发者

```bash
npm install            # 已设 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD，不会下载 Chromium
npm run typecheck      # tsc --noEmit
npm run selftest       # 纯函数自测（脱敏、multipart、摘要、字段定位）
npm start              # 同 start.bat 的最后一步
```

代码结构：

```
src/cli.ts                 菜单
src/commands/v0_1688.ts    1688 数据源探测
src/commands/v1_record.ts  拼多多发布录制
src/commands/v2_probe.ts   页面内 fetch 探针
src/commands/diag.ts       诊断包导出
src/lib/capture.ts         网络录制器（阶段标记 / 脱敏 / multipart 结构）
src/lib/summary.ts         录制 → 摘要（接口分组、签名头、候选接口）
src/lib/redact.ts          脱敏
src/lib/browser.ts         持久化 profile 浏览器启动
src/lib/jsonwalk.ts        JSON 字段路径定位
src/lib/sniff.ts           页面接口嗅探
```
