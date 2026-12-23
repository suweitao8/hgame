---
name: hgame-bilibili-toy
description: >-
  Use when building, integrating, auditing, packaging, or publishing Bilibili
  Toy (bilibili.com/toy) games with HGame: platform policy updates and review
  gates, permissions (外部服务访问 / iframe / 大包体 / 音视频), AI 接口,
  checkInputSafety or visitor watermark compliance, window.toy SDK through
  integrations/bilibili-toy.js, safeArea adaptation, --target toy packaging,
  toy:check preflight, or two-stage toy CLI publishing.
---

# HGame × B 站 Toy 平台 (`hgame-bilibili-toy`)

面向 **B 站 Toy（`https://www.bilibili.com/toy/<slug>/index.html`）** 的平台规则与 HGame 打包发布规范，本机唯一来源。平台规则与 SDK 迭代频繁，**收到官方公告或变更时先更新本 Skill 与 [references/changelog.md](references/changelog.md)**，不要在单个游戏仓库重复维护。

- 平台变更日志（按时间倒序）：[references/changelog.md](references/changelog.md)
- 打包、权限、合规与两段式 CLI 发布细则：[references/publish-and-compliance.md](references/publish-and-compliance.md)
- HGame `--target toy` 打包标准（ZIP 结构、contenthash、路径与体积）：[references/toy-publish-standard.md](references/toy-publish-standard.md)
- `window.toy` JS SDK 速查：[references/toy-sdk-api.md](references/toy-sdk-api.md) | 类型声明：[types/toy.d.ts](types/toy.d.ts)

---

## 1. 合规红线与审核拦截门禁（2026-12-23 更新）

提交审核或规划新功能前逐条核对：

| 门禁项 | 生效状态 | 必须满足的条件 |
| --- | --- | --- |
| **自由文本输入安全** | **已严格执行**（违者直接驳回） | 留言、评论、昵称、聊天框等自由文本输入，必须接入 `window.toy.checkInputSafety`（**仅 `status === 'ok'` 放行**，`unavailable` 不等于通过），**或**在后台「访问设置」开启**访问者水印**（CLI `--watermark`）。自由绘画/画布类作品同样需开启访问者水印。 |
| **外部服务访问 / `<iframe>`** | **2027-01-23 起审核拦截**（后续逐步开启运行期拦截） | 含外部接口/资源请求或 `<iframe>` 的作品须在 2027-01-23 前完成：① B 站账号实名认证；② 后台「权限申请」开通「外部服务访问」（用 `<iframe>`、站外脚本或动态外部请求还须申请「iframe 与外部请求」）；③ 登记已完成工信部 ICP 备案的域名并上传实名认证截图 + 域名备案/认证截图。 |
| **第三方外链与网盘** | **严格禁止** | 仅支持 B 站站内跳转（`window.toy.navigate`），禁止放置第三方外链、网盘链接或入口。 |
| **包体与入口体积** | **硬拦截（`307000`）** | ZIP 根目录直接放 `index.html`；入口 `index.html` 未压缩 **<= 1 MB**；全相对路径 `./`（禁 `/assets/...`）；图片宽高均 **< 10,000 px**；`--icon` <= 512 KB 且 <= 1024×1024 px。 |

外部服务与域名：一级域名获批后覆盖全部子域名，只填子域名则精确匹配，**不支持裸 IP**；权限审核约 **48 小时**；外部接口统一 **HTTPS / WSS**；静态资源优先打进包内用相对路径加载；云存档、排行榜、AI、输入检测优先用 Toy SDK（免域名申请）。

## 2. 平台托管「AI 接口」（2026-12-23 上线）

需要大模型能力时优先用平台托管的 AI 接口，无需玩家自备 Key，也不暴露 Key：

1. **配置**：发布平台右上角账号菜单 → **AI 接口** → **添加 API Key** → 在「开放给哪些 Toy」勾选目标作品。
2. **费用与限额**：费用由创作者厂商账户承担；后台按 Toy 设置「每位玩家每分钟次数」与「每天总次数」，**并在模型厂商控制台设消费上限**。
3. **内容安全自负**：平台不审核 AI 生成内容，必须在提示词中约束输出；允许玩家自由输入 prompt 时同样遵守 `checkInputSafety` / 访问者水印。
4. 接入前登录 `/toy/publish/sdk` 核对最新方法签名，回填到 [references/toy-sdk-api.md](references/toy-sdk-api.md) 与 `types/toy.d.ts`。

## 3. HGame 打包与预检（`--target toy`）

严禁上传原始工程或普通 release 包，必须用 `--target toy`（自动生成平铺根 `index.html`、entry `contenthash`、注入 `toy-sdk.js` 并过预检）：

```powershell
npm run package:toy -- "<game-dir>" --version 1.0 --slug <slug> --poster cover.png --icon icon.png
npm run toy:check -- "<dir-or-zip>" --slug <slug> --poster cover.png --icon icon.png
```

- 清理废弃资产使包体远小于 `50 MB`；动态加载 JSON 用 `fetch(new URL('../data/foo.json', import.meta.url))`（纯字符串路径不会被依赖追踪打包）。
- CSS 内联 `data:image/svg+xml` 禁用 `url(%23id)`，触控按钮图标优先用真实内联 `<svg>` 元素。
- 不打入 `vendor/hgame/VERSION`（`package-game.mjs` 已自动排除）。
- 按 `toy:check` 输出的 `requiredCapabilities` 提前在后台申请权限；用 `playSynth` / `createProceduralBgm` 零音频文件可免申 `AUDIO_VIDEO_UPLOAD`。

## 4. SDK 接入（统一走 `vendor/hgame/integrations/bilibili-toy.js`）

不要裸调 `window.toy`，通过封装层接入（自带校验、限流退避与本地回退）：

```js
import { createToyBridge, createToyCloudSaveAdapter, loadBilibiliToySdk } from '../vendor/hgame/integrations/bilibili-toy.js';
await loadBilibiliToySdk();
const toy = createToyBridge({ gameId: gameConfig.id });
const cloudSave = createToyCloudSaveAdapter({ bridge: toy });
await cloudSave.load();
```

1. **返回值与错误**：数据类接口返回 `{ status, data }`，先判断 `status === 'ok'`；存储/排行榜/输入检测/媒体接口失败时 reject，必须 `try/catch`。
2. **云存储仅作存档点**：状态常驻内存，只在过关、结算、`pagehide` 批量 `flush()`；禁循环单键调用、禁轮询或放进 `update`。全服共享限流 `307044` 由 `createToyBridge` 自动退避；排行榜 `board: 1..5`，`score` 为整数 `[-16777216, 16777215]`，用 `myRank.ranked` 判断是否上榜。
3. **输入安全与隐私**：玩家提交文本时调 `checkInputSafety`（勿每次按键触发），非 `ok` 一律视为未通过；绝不打印、埋点或外传 `toyOpenId`。
4. **App 能力与胶囊避让**：`saveImageToAlbum` / `share` / `closeBrowser` / `onContainerChange` / `getContainerState` / `setContainerMode` 仅 B 站 App 支持（先查 `isSupport`）。启动与 `onContainerChange` 读取 `state.safeArea` 并缓存到 `sessionStorage`。Toy 仅右上角有胶囊（不计入 `safeArea.top`）：标记 `html[data-toy="true"]`，只对右上角按钮做 `top >= 54px` 与 `--sa-right` 避让，左侧 HUD/摇杆不叠加偏移。横竖屏按 `hgame-ui-ux` 区分。
5. **用户手势与充电解锁**：`navigate` / `openChargePanel` / `requestCamera` / `requestMicrophone` 必须在点击手势内调用；`charge_unlock` 的 `minPrice` 单位为**分**（`1200` = 12 元，6 元档不解锁），状态变化原地刷新 UI，**禁 `location.reload()`**。

## 5. 两段式 CLI 发布（强制）

用官方 `toy` CLI（先跑 `toy version`、`toy --help-json`、`toy whoami`）：

1. **Stage 1 预览（严禁带 `--yes`）**：
   - 首次：`toy create "<build-dir-or-zip>" --title "<title>" --slug <slug> --category GAME --poster <cover> --icon <icon> --visibility link-only --json`
   - 更新（先查 `toy history` / `toy mylist`，保持原 `--slug`）：`toy update <id> "<build-dir-or-zip>" --json`
   - 把返回的 `preview_url` 发给用户实机验证。
2. **Stage 2 用户明确确认后提审（加 `--yes`）**：列出 `id` / `title` / `slug` 与变更摘要，用户确认后用完全相同的命令附加 `--yes` 提交。分享链接用 `https://www.bilibili.com/toy/<slug>/index.html`。

## 6. 平台变更时更新本 Skill

用户粘贴新的 Toy 公告、群通知或 SDK 变更时：

1. 有 `bilibili.com/opus/...` 或官方文档链接时，先核对原文与截图。
2. 按时间倒序在 [references/changelog.md](references/changelog.md) 追加记录（日期、来源、生效时间、影响面、要点）。
3. 同步更新本文件的门禁表与对应 `references/*.md`、`types/toy.d.ts`；涉及打包行为时同步 `scripts/package-game.mjs` / `toy:check` 并跑相关测试。
4. 只改 `$HOME\Desktop\HGame\.agents\skills\hgame-bilibili-toy\`，链接已覆盖 Antigravity 与 Codex。
