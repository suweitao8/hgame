---
name: hgame
description: >-
  Core workflow for creating, iterating, auditing, testing, or packaging 2D, 3D,
  or UI HTML5 games with HGame 1.0.0. Use when building or modifying an HGame
  project, working in the HGame repository, planning mobile performance or
  encounter capacity, recording new HGame workflow ideas/rules, or managing
  shared/project game assets through the SQLite asset database.
---

# HGame 1.0.0 开发与资产管理规范 (`hgame`)

本机所有游戏统一用 HGame 开发。本 Skill 与全部 `hgame-*` 技能随引擎一起存放在 `$HOME\Desktop\HGame\.agents\skills\`，和引擎代码同仓库、同版本管理；改技能就改这里。做项目过程中的新想法、流程改进与避坑经验记在 [references/ideas-and-changelog.md](references/ideas-and-changelog.md)。

- **资产数据库管理规范（必读）**：[references/asset-db.md](references/asset-db.md)
- 3D 游戏和使用 3D 场景的混合项目开工前必读[HGame 3D 游戏制作规范](../../../docs/guides/HGAME-3D.md)。
- **项目想法与迭代日志**：[references/ideas-and-changelog.md](references/ideas-and-changelog.md)
- **配套专项技能**：见文末第 6 节

---

## 0. 仓库定位、安装与快速验证

- **HGame 引擎仓库**：`$HOME\Desktop\HGame`。`.hgame.local.json` 的 `gamesRootDir` 指向游戏父目录（如 `$HOME\Desktop\HTML`），新游戏建在该目录下。
- **技能分发**：Antigravity（`~/.gemini/config/skills`）与 Codex（`~/.codex/skills`、`~/.agents/skills`）里的 `hgame*` 是指向本仓库的 Junction。链接缺失时运行任一命令：
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File "$HOME\Desktop\AgentSkills\scripts\sync-agent-links.ps1"   # 全部技能
  node "$HOME\Desktop\HGame\scripts\sync-skills.mjs"                                                              # 仅 HGame 技能
  ```
- **安装/修复**（Node >= 22.12）：`npm ci`（联机可选 `npm ci --prefix network`）；报 EPERM 先关闭 WebAsset/node 进程再试。复制 `.hgame.local.example.json` 为 `.hgame.local.json` 并改本机路径。`npm run api -- --map` 能输出能力表即可用，完整校验 `npm run check`。
- **零盲扫查 API**（严禁通读 `assets/runtime/` 或 `three/` 源码）：
  ```powershell
  npm --prefix "$HOME\Desktop\HGame" run api -- --map
  npm --prefix "$HOME\Desktop\HGame" run api -- --recipe <2d|horde|3d|ui|kit|network>   # 游戏项目内可用 --recipe current
  npm --prefix "$HOME\Desktop\HGame" run api -- <keyword>
  ```

---

## 1. 资产数据库管理红线（必须用 SQLite 数据库管理资产）

**严禁把二进制资产或散落的资产清单放进技能目录，严禁靠手翻目录/手维护零散 JSON 管理资产。** 所有共享与项目资产（角色、3D 模型、SFX、BGM、场景、贴图、VFX）统一纳入 **SQLite 资产数据库**（`$HOME\Desktop\HGame\webasset\data\assets.db`），完整规范见 [references/asset-db.md](references/asset-db.md)：

```powershell
# 1. 查库状态 / 检索资产（开发前先查库复用）
npm --prefix "$HOME\Desktop\HGame" run assets:db -- status
npm --prefix "$HOME\Desktop\HGame" run assets:db -- search <关键词> --domain <audio|character|scene>
npm --prefix "$HOME\Desktop\HGame" run lib -- stats
npm --prefix "$HOME\Desktop\HGame" run lib -- search <关键词> --type <sfx|music|stream|vfx|model|material|character|scene|all>

# 2. 按需带依赖导入目标游戏
npm --prefix "$HOME\Desktop\HGame" run lib -- use <type> <id> --game "<game-dir>"

# 3. 新增/修改/清理资产后：同步入库并校验完整性
npm --prefix "$HOME\Desktop\HGame" run assets:db -- sync
npm --prefix "$HOME\Desktop\HGame" run assets:db -- verify

# 4. 重大资产变更后做快照备份（见 assets:backup 配置目录）
npm --prefix "$HOME\Desktop\HGame" run assets:backup
```

硬规则：
1. **先查库再制作**：新做音效、BGM、角色、场景或贴图前，先跑 `assets:db -- search` 或 `lib -- search` 查重。
2. **入库闭环**：新产出的通用音频、角色、模型或场景资产回流 WebAsset 后执行 `assets:db -- sync`（含文件大小与 SHA-256），交付前跑 `assets:db -- verify`，确保无幽灵引用或磁盘缺失。
3. **技能与资产解耦**：技能只保存规范、方法论、轻脚本与变更日志；二进制资产与索引由 SQLite 数据库与 WebAsset/CAS（`npm run assets -- push|pull|verify`）托管。
4. **本地私有 PBR 材质库**：不进公开仓库，按需使用本地 `tools-local/pbr-library/` 下的工具与说明。

---

## 2. 品质优先工作流（先把游戏做好玩、好看）

### 全项目移动端最低支持标准

- 统一以 **iPhone 11（A13）** 为最低支持机型，目标为持续战斗稳定 **30 FPS**（每帧 33.3 毫秒）。机型基线与系统版本分别记录。高端机可提升画质或帧率，玩法、碰撞、技能预警与触控响应保持一致。
- 原型阶段就给主场景定预算，分别列出同屏存活数、同时攻击数、整场总量。按档增加敌人并测最重组合，含多人施法、阴影、透明特效、召唤物、击败和增援重叠。以实测留有余量的档位安排常态战斗，优先用分波补充总量。各项目独立测算人数。
- 默认在 iPhone 11 真机的目标浏览器或发布容器内连续运行至少 10 分钟，测热机后的最重战斗、换场和重开。记录系统、容器、实际渲染尺寸、帧率、P95 帧间隔、长帧、触控、发热降频与内存异常。目标为热机后持续 30 FPS，P95 帧间隔建议不超过 35 毫秒。未达标先查脚本、动画、过度绘制与分辨率，再调并发量。
- 无真机时继续做桌面压测与移动视口回归，交付标注「iPhone 11 真机待验」。不得用模拟设备尺寸或桌面 GPU 帧率认定真机达标。

### 制作与验收

1. **Vertical Slice First**：先做通 1 个完整、有手感的最小可玩循环（操作 → 核心交互/战斗反馈 → 胜负/成长 → 重开），尽早在独立项目工作台（`npm run studio`）实机试玩并看截图调优，再扩充内容。不要先堆庞大外围系统或空壳菜单。
2. **Visual & Game-Feel Bar（拒绝纯色方块 Demo 感）**：
   - **3D 角色与近景美术**：开工先读 [角色造型与实机验收](../hgame-game-craft/SKILL.md#角色造型与实机验收)。新建或重做人形时，先审日系三维动画电影质感的写实 CG 正面、朝右前 3/4、朝右正侧、背面四视图。先做一个代表角色，在实际机位验证四视角造型、材质与动作，再批量制作。球/盒/胶囊拼接只作占位或碰撞，加部件、换色和布光不能让占位角色通过成品验收。
   - **2D / 3D 成品底线**：2D 必须有背景纵深/地表质感、带朝向与剪影特征的角色/敌怪（优先精灵图集或分层绘制，配呼吸/位移/攻击动效）；3D 必须有明确主光 + 冷暖补光 + 真实投影 + 地面纹理/环境道具。
   - **打击感与即时反馈**：攻击/命中/受伤/拾取/升级同时提供视觉（前摇预警、刀光轨迹、受击闪白、粒子、短顿帧、轻震屏）+ 听觉（`audio.playSynth` 或已入库 SFX 分层）反馈。
   - **必看实机截图自审**：重要视觉改动与交付前，亲自用图片读取工具查看目标设备与方向的实机截图（`build/acceptance/desktop.png`、`mobile.png`）。仅横屏游戏只验横屏截图；默认移动截图为竖屏且支持手机时补采手机横屏截图。确认无遮挡/穿帮再交付。

---

## 3. 技术栈选型（选对技术栈，切勿混用）

从 HGame 根目录生成新项目（目录名须为 ASCII slug `[A-Za-z0-9_-]`，中文名用 `--name`）：

| Game Type | Recommended Command | Notes |
| --- | --- | --- |
| **常规 2D（默认推荐）** | `node scripts/create-game.mjs "<dir>" --preset 2d --name "标题"` | PixiJS v8；改代码后运行 `npm run build:pixi`。**勿混入 legacy WebGL2D/Canvas2D** |
| **2D 万级同屏 / 割草弹幕** | `node scripts/create-game.mjs "<dir>" --preset horde --name "标题"` | PixiJS + CPU Swarm；仅 10k+ GPU 实例化或 2D 光照后处理时加 `--renderer webgl2d` |
| **3D 动作 / 竞技场 / 策略** | `node scripts/create-game.mjs "<dir>" --preset 3d --name "标题"` | Three.js + Rapier3D；无需物理时加 `--physics none`；手绘卡通风格见 `hgame-game-craft` 的 hand-ink-toon 模块 |
| **卡牌 / 回合 / 叙事 / UI** | `node scripts/create-game.mjs "<dir>" --profile ui --with audio,save --name "标题"` | `tickHz: 0`，事件驱动，禁止 60Hz 空转循环 |
| **5 支柱速启原型（可选）** | `node scripts/create-game.mjs "<dir>" --archetype <action-2d\|horde-2d\|arena-3d\|card-ui> --theme <scifi\|arcane\|arcade\|cyber\|cozy\|ink> --name "标题"` | 预置 Title/HUD/Choice/Result/Save 骨架（`action-2d`/`horde-2d` 用 WebGL2D） |

常用可选参数：`--bare`、`--physics rapier2d|rapier3d|none`、`--with audio,save,model3d,...`、`--dry-run`。

---

## 4. 核心工程红线

1. **单主循环与模拟渲染分离**：`app.start()` 是唯一 RAF 与固定步长调度器；模拟逻辑（`src/sim/`）与渲染/DOM 分离；3D 展示模型不隐式决定碰撞或数值。
2. **引擎边界**：游戏项目内的 `vendor/hgame/`、`docs/hgame/` 由引擎同步维护，不在单游戏内手改；升级用 `npm run sync:games -- --game <slug>`。
3. **VFX 与音频复用**：非 Pixi 项目统一用 `createVfxSystem`（`vendor/hgame/vfx/index.js`），Pixi 项目用 `src/engine/` 内置 `JuiceSystem`；音频优先复用 SQLite 资产库或 `audio.playSynth` / `createProceduralBgm` 零体积合成，新做通用音频须回流并 `assets:db -- sync`。
4. **资产产线（按需）**：2D 图集切图 `npm run process:assets -- --input sheet.png --grid 3 --bg white --mode actor --out-dir "<game-dir>/assets/actors"`；音频批处理 `node scripts/process-audio.mjs --batch`；3D 模型 `npm run process:model3d -- doctor`、`npm run anim:kits`。参数见 [ASSET-AND-AUDIO-PIPELINE.md](../../../docs/guides/ASSET-AND-AUDIO-PIPELINE.md) 与 [ASSET-MODEL-LOD-SPEC.md](../../../docs/rendering/ASSET-MODEL-LOD-SPEC.md)。
5. **独立项目工作台与配置白名单**：在游戏目录运行 `npm run studio`，按[迭代模板](../../../docs/guides/ITERATION.md)固定输入和取景、保留前后对照；`game.config.json` 必须满足 `id === <slug>`，只保留 `schemaVersion`、`id`、`name`、`version`、`entry`、`renderer`、`runtime`、`standalone`；亲自确认无 404 与运行时报错再交付。

---

## 5. 验收、专项校验与打包

```powershell
# 游戏项目交付前必跑
npm test
npm run accept:studio                            # 或根目录 npm run accept:studio -- "<game-dir>"
npm run score:game
node scripts/accept.mjs . --verify-fresh

# 打包发布（禁止直接压缩原始工程目录）
npm run release -- --version 1.0                 # 或根目录 npm run package:game -- "<game-dir>" --version 1.0
npm run package:toy -- "<game-dir>" --version 1.0 --slug <slug> --poster cover.png --icon icon.png   # B 站 Toy，见 hgame-bilibili-toy
```

- 重大玩法/数值/美术/关卡改动同步更新 `docs/design/` 与 `GDD.md`，并通过 `npm run check:design`。
- 按需专项校验（仅在对应配置文件存在时调用）：
  - 关卡连通性与波次节奏：`npm --prefix "$HOME\Desktop\HGame" run check:level -- --level <level.json>`（支持 `grid-2d` / `lane-defense` / `arena` / `modular-3d`）
  - 数值/抽卡蒙特卡洛：`node "$HOME\Desktop\HGame\.agents\skills\hgame\scripts\sim-balance.mjs" --config <balance.json> --runs 1000`
  - 分支剧情图：`node "$HOME\Desktop\HGame\.agents\skills\hgame\scripts\check-story-graph.mjs" --story <story.json> --max-chars 60`

---

## 6. 配套专项 Skill（都在本仓库 `.agents/skills/`）

| 场景 | Skill |
| --- | --- |
| 程序 3C、2D/3D 程序化美术与 PBR、Three.js 手绘卡通渲染、策划节奏、0-KB 音效/BGM、地编构图、三段式 VFX | `hgame-game-craft` |
| 游戏 HUD / 菜单 / 卡片界面设计与横屏、竖屏分方向适配 | `hgame-ui-ux` |
| 战斗 VFX 生产、序列帧图集、Niagara/Unity 迁移、抓击训练与审片 | `hgame-vfx-production` |
| 研究或复刻他人游戏：只读逆向取证与 `clean-spec` 装配 | `hgame-reverse-engineering` |
| 小说/剧本改编为 HGame 游戏 | `hgame-novel-adapt` |
| B 站 Toy 平台政策、审核合规、AI 接口、SDK 封装、`--target toy` 打包与两段式发布 | `hgame-bilibili-toy` |
| WebAsset 角色高模（混元 3D） | `hunyuan3d-highpoly` |

> 完整引擎指南按需查阅：[USER-AND-AGENT-GUIDE.md](../../../docs/guides/USER-AND-AGENT-GUIDE.md)、[AI-VERIFICATION.md](../../../docs/guides/AI-VERIFICATION.md)、[PIPELINE-3D.md](../../../docs/rendering/PIPELINE-3D.md)。
