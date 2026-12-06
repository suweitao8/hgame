---
name: hgame-bilibili-toy
description: >-
  Bilibili Toy platform SDK integration (integrations/bilibili-toy.js),
  --target toy flat content-hashed ZIP packaging, preflight validation, and
  two-stage CLI publishing. Activate only when targeting or publishing to
  Bilibili Toy.
---

# HGame × Bilibili Toy Platform (`hgame-bilibili-toy`)

仅在项目明确面向 **B 站 Toy（`https://www.bilibili.com/toy/<slug>/index.html`）** 集成 SDK、打包或发布时使用。完整规范与 API 签名见 [references/toy-publish-standard.md](references/toy-publish-standard.md)、[references/toy-sdk-api.md](references/toy-sdk-api.md) 与 `types/toy.d.ts`。

## 1. Packaging & Preflight (`--target toy`)

严禁上传原始工程或普通 release 包，必须使用 `--target toy`（自动生成平铺根 `index.html`、entry `contenthash`、注入 `toy-sdk.js` 并过预检）：

```powershell
npm run package:toy -- "<game-dir>" --version 1.0 --slug <slug> --poster cover.png --icon icon.png
npm run toy:check -- "<dir-or-zip>" --slug <slug> --poster cover.png --icon icon.png
```

关键打包避坑：
- `index.html` 未压缩 `<= 1 MB`；全相对路径 `./`（禁 `/assets/...`）；清理废弃资产使包体远小于 `50 MB`。
- 动态加载 JSON 必须用 `fetch(new URL('../data/foo.json', import.meta.url))`（纯字符串 `fetch('./data/foo.json')` 不会被依赖追踪打包）。
- CSS 内联 `data:image/svg+xml` 禁用 `url(%23id)`，改用纯色或叠层填充。

## 2. SDK Integration (`vendor/hgame/integrations/bilibili-toy.js`)

不要裸调 `window.toy`，统一通过封装层接入（自带校验、限流退避与本地回退）：

```js
import { createToyBridge, createToyCloudSaveAdapter, loadBilibiliToySdk } from '../vendor/hgame/integrations/bilibili-toy.js';
await loadBilibiliToySdk();
const toy = createToyBridge({ gameId: gameConfig.id });
const cloudSave = createToyCloudSaveAdapter({ bridge: toy });
await cloudSave.load();
```

SDK 硬约束：
1. **云存储仅作存档点**：状态常驻内存，仅在过关/结算/`pagehide` 批量 `flush()`；单次批量读写，禁循环单键调用、禁轮询/放进 `update`。
2. **限流与排行榜**：`307044` 配额由全服共享，`createToyBridge` 自动退避重试；排行榜 `board: 1..5`，`score` 为整数 `[-16777216, 16777215]`，用 `myRank.ranked` 判断是否上榜。
3. **输入安全与隐私**：用户提交文本时调 `checkInputSafety`（非 `ok` 一律视为未通过）；绝不公开打印或外传 `toyOpenId`。
4. **App 能力与安全区**：`saveImageToAlbum`/`share`/`setContainerMode`/`getContainerState` 仅 B 站 App 支持（先查 `isSupport`）；启动与 `onContainerChange` 读取 `state.safeArea`（CSS px）映射为 `--toy-safe-*` 内边距，**右上角胶囊区不在 `safeArea` 内，禁放关键按钮**。
5. **用户手势与充电解锁**：`navigate`/`openChargePanel`/`requestCamera`/`requestMicrophone` 必须在点击手势内调用；`charge_unlock` 的 `minPrice` 单位为分（`1200` = 12 元），状态变更原地刷新 UI，**禁 `location.reload()`**。

## 3. Permissions & Two-Stage CLI Release

按 `toy:check` 输出的 `requiredCapabilities` 在创作后台提前申请能力权限（提示：使用 HGame `playSynth` / `createProceduralBgm` 零音频文件可免申 `AUDIO_VIDEO_UPLOAD`）。

使用官方 `toy` CLI（先跑 `toy version`、`toy --help-json`、`toy whoami`）执行**强制两段式发布**：
1. **Stage 1 预览（严禁带 `--yes`）**：
   - 首次：`toy create "<build-dir-or-zip>" --title "<title>" --slug <slug> --category GAME --poster <cover> --icon <icon> --visibility link-only --json`
   - 更新（先查 `toy history` / `toy mylist`，保持原 `--slug`）：`toy update <id> "<build-dir-or-zip>" --json`
   - 将返回的 `preview_url` 发给用户实机验证。
2. **Stage 2 用户明确确认后提审（加 `--yes`）**：列出 `id`/`title`/`slug` 与变更摘要，仅在用户确认后用完全相同的命令附加 `--yes` 提交；分享链接使用 `https://www.bilibili.com/toy/<slug>/index.html`。
