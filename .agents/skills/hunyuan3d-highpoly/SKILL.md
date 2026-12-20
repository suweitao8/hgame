---
name: hunyuan3d-highpoly
description: 为 WebAsset 角色制作高模（腾讯混元3D 网页自动化，已实测的 CDP 管线）。Use whenever the user asks to 制作高模、出模、给角色生成 3D 模型、跑混元3D、Hunyuan3D modeling, or wants to batch-process characters that lack models.high — even if they just say "把剩下的角色做了" or name a character id alone. Covers turnaround slicing, billing-gated generation, GLB download and server-API registration.
---

# 混元 3D 角色高模制作

按项目指定的浏览器方式操作 `https://3d.hunyuan.tencent.com/studio/creation/model/high`，
把角色定稿转面图变成带纹理的 2M GLB 并登记进 WebAsset。

**纪律（每条都有过教训，不要省略）：**
- 「立即生成」消耗账号次数（计费动作）。每批开始前把角色清单+参数报给用户确认；**只跑一次，失败不自动重试**（重复提交会重复扣次数）。
- **登记必须走服务端 API**（`register.mjs`）。手改 index.json 时运行中的服务端看不到，UI 会一直显示旧模型（2026-11-21 实测踩坑，服务端重启前内存目录是唯一真相）。
- 每个模型登记前**必须 Read 预览图核对内容**（确认是本角色，防止上传错图生成错模）。
- 遇到登录跳转、验证码、页面状态不明：停下报告，不猜测成功。

## CDP 脚本模式的一次性准备

1. 专用 CDP Chrome 在跑且已登录混元（用户通常已开好）：
   ```powershell
   & "${env:ProgramFiles}\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir="${env:LOCALAPPDATA}\GameHub-WebCdp-CDP" "https://3d.hunyuan.tencent.com/creation"
   ```
2. `cd <本项目>/.agents/skills/hunyuan3d-highpoly/scripts && npm install`（装 `ws`，一次性）。
3. WebAsset 服务在跑：`curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:4174/` 应为 200；不在则 `npm run webasset`（HGame 根目录）或 `node webasset/server.mjs`。

## 管线（单角色约 4 分钟，全部脚本裸 WebSocket CDP，不依赖 playwright）

> 为什么用裸 CDP：playwright 全量连接在该 Chrome（100+ targets）下会卡死数分钟甚至永久挂起；
> 裸 CDP 单 target 直连始终秒级可用。生成任务在网页端运行，脚本中断不影响它，重新采集即可。

### Step 0 — 盘点缺高模的角色

```bash
node --input-type=module -e "import {openAssetDb,resolveDefaultDbPath} from './webasset/lib/asset-db.mjs';const db=openAssetDb(resolveDefaultDbPath('./webasset'));console.log(db.listCharacters().filter(x=>!x.models?.high).map(x=>x.id).join('\n'));db.close()"
```

### Step 1 — 复核角色输入

先读 `~/.codex/skills/3d-and-game-art/references/character-pipeline.md`。所有角色遵守同一流程。先查 WebAsset 附件、角色包、当前项目和最新审核记录，合格高模直接复用。铜哨水平 T 姿方形合图，上排正面和朝右正侧面，下排通栏顶视图。逐格核对原稿、手指、直腕、掌心方向和真实像素。按项目检查器返回的 front、right、top 三个文件执行，禁止盲取旧目录。KaisenPK 使用 `node tools/anim58/check-heroes.mjs --views <ID>` 输出的 uploadArgs。

### Step 2 — 配额与计费确认

```bash
node .agents/skills/hunyuan3d-highpoly/scripts/check-quota.mjs
```

查当前可用配额，向用户列出角色、输入路径、V3.6 多视图三张、2M、纹理开、预计消耗和剩余配额。获得计费确认后再提交，失败不自动重试。

### Step 3 — 生成

使用 Studio 高模生成，最多并发两项。正面、朝右正侧、顶视依次使用 0、3、4 槽。确认参数和授权后执行。

```bash
node .agents/skills/hunyuan3d-highpoly/scripts/gen-studio.mjs --front <front.png> --right <right.png> --top <top.png> --before <before.png> --after <after.png>
```

### Step 4 — 采集（等约 210 秒后开始轮询）

```bash
node .agents/skills/hunyuan3d-highpoly/scripts/collect.mjs <creationId> <outGlb> <outPreview>
```

reload 页面捕获页面自身的 `creations/list`，取 COS 直链下载 GLB+预览图。仍在生成则输出 `{"status":"processing"}`（exit 2），60 秒后再试。**下载后验证 GLB magic `676c5446`。**

### Step 5 — 登记

已有版本先保留原件，未经授权不替换旧模型。以下命令仅适用于首次入库或已获替换授权的角色。

```bash
node .agents/skills/hunyuan3d-highpoly/scripts/register.mjs <characterId> high <outGlb>
```

服务端写文件+更新内存/磁盘目录+退役旧文件，UI 即时可见。

### Step 6 — 验证

Read 预览图，确认主体与本角色一致；不一致（上传错图/生成错模）立即停下报告，不要登记（已登记则修正）。

## 排错

| 症状 | 处理 |
|---|---|
| `hunyuan tab not found` | CDP Chrome 没开或没登录，提示用户 |
| 上传校验失败 | 核对 front、right、top 图片与槽位，检查页面状态，禁止自动重提 |
| collect 报 `creation not in list` | 任务太新，等 30 秒重试；或 totalCount 分页超 10 条，用 reload 重试 |
| quota 显示 0 | 当日配额用尽，报告剩余清单等刷新 |
| WebAsset UI 显示旧模型 | 确认登记走的是 register.mjs 而非手改 index.json；必要时重启 `node server.mjs` |

## 记录

每批结束后把 `角色 | 参数 | 结果(status/大小/assetId/creationId)` 追加到
`docs/HUNYUAN3D-MODELING-WORKFLOW.md` 的「已验证记录」表，并更新「剩余待生成」清单。
