---
name: hgame
description: >-
  Core workflow for creating, iterating, testing, and packaging 2D, 3D, and UI
  HTML5 games with HGame 1.0.0. Activate when building or modifying an HGame
  project or working in the HGame repository.
---

# HGame 1.0.0 Game Development Runbook

## 1. Quality-First Workflow (先把游戏做好玩、好看)

1. **Vertical Slice First**：先做通 1 个完整、有手感的最小可玩循环（操作 → 核心交互/战斗反馈 → 胜负/成长 → 重开），尽早在项目工作台实机试玩并看截图调优，再逐步扩充内容。不要先堆砌庞大外围系统或空壳菜单。
2. **Visual & Game-Feel Bar (拒绝纯色方块 Demo 感)**：
   - **3D 角色与近景美术**：开工先读 [角色造型与实机验收](../hgame-game-craft/SKILL.md#角色造型与实机验收)。新建或重做人形时，先审日系三维动画电影质感的写实 CG 正面、朝右前 3/4、朝右正侧、背面四视图。先做一个代表角色，在实际机位验证四视角造型、材质和动作，再批量制作。球、盒、胶囊简单拼接只用于占位或碰撞，增加部件、换色和布光不能让占位角色通过成品验收。用户指定的几何风格按目标设计验收。
   - **禁止把原型占位圆圈/胶囊/纯色方块当成品交差**：2D 游戏必须有清晰的背景纵深/地表质感、带朝向与剪影特征的角色/敌怪（优先用精灵图集或分层绘制，配呼吸/位移倾斜/攻击伸缩动效）；3D 游戏必须有明确主光+冷暖补光+真实投影+地面纹理/环境道具，避免纯灰地面上单色方块互撞。
   - **打击感与即时反馈**：每次攻击/命中/受伤/拾取/升级都应同时给出视觉（前摇预警、刀光/轨迹、受击闪白、粒子、短顿帧、轻震屏）+ 听觉（`audio.playSynth` 或已入库 SFX 分层）反馈。
   - **必看实机截图自审**：每次重要视觉改动与交付前，必须亲自用图片读取工具查看 `build/acceptance/desktop.png` 与 `mobile.png`，确认构图清晰、主体醒目、无文字遮挡/穿帮后再继续或交付。
3. **Lookup & Asset-Reuse First (零盲扫查 API + 一键复用现成高质量资产)**：
   - 查引擎能力与最小接线代码优先用 CLI，严禁通读 `assets/runtime/` 或 `three/` 源码：
     ```powershell
     npm run api -- --map
     npm run api -- --recipe <2d|horde|3d|ui|kit|network>   # 游戏项目内可用 --recipe current
     npm run api -- <keyword>
     ```
   - **按项目约束选择资产路线**：程序化 2D/3D 美术、24 套 0-KB 合成音效 + 6 种自适应 BGM、程序化地编与三段式零贴图 VFX 见专项技能 `hgame-game-craft`。如需直接复用本地 WebAsset 共享资产库（可选加速），可用 `npm run lib` 一键查库并带依赖导入：
     ```powershell
     npm run lib -- stats
     npm run lib -- search <关键词> --type <sfx|music|stream|vfx|model|material|character|all>
     npm run lib -- use <type> <id> --game "<game-dir>"     # 游戏根目录内可省略 --game
     ```

---

## 2. Choose One Clean Stack (选对技术栈，切勿混用)

从 HGame 根目录生成新项目（目录名须为 ASCII slug `[A-Za-z0-9_-]`，中文名用 `--name`）：

| Game Type | Recommended Command | Notes |
|---|---|---|
| **常规 2D（默认推荐）** | `node scripts/create-game.mjs "<dir>" --preset 2d --name "标题"` | PixiJS v8；改代码后运行 `npm run build:pixi`。**勿混入 legacy WebGL2D/Canvas2D 组件** |
| **2D 万级同屏 / 割草弹幕** | `node scripts/create-game.mjs "<dir>" --preset horde --name "标题"` | PixiJS + CPU Swarm；仅 10k+ GPU 实例化或 2D 光照后处理时加 `--renderer webgl2d` |
| **3D 动作 / 竞技场 / 策略** | `node scripts/create-game.mjs "<dir>" --preset 3d --name "标题"` | Three.js + Rapier3D；无需物理时加 `--physics none` |
| **卡牌 / 回合 / 叙事 / UI** | `node scripts/create-game.mjs "<dir>" --profile ui --with audio,save --name "标题"` | `tickHz: 0`，事件驱动，禁止 60Hz 空转循环 |
| **5 支柱速启原型（可选）** | `node scripts/create-game.mjs "<dir>" --archetype <action-2d\|horde-2d\|arena-3d\|card-ui> --theme <scifi\|arcane\|arcade\|cyber\|cozy\|ink> --name "标题"` | 预置 Title/HUD/Choice/Result/Save 骨架（`action-2d`/`horde-2d` 用 WebGL2D） |

- 常用可选参数：`--bare`（极简空入口）、`--physics rapier2d|rapier3d|none`、`--with audio,save,model3d,...`、`--dry-run`。

---

## 3. Core Engineering Rules

1. **Single Loop & Clean Separation**：`app.start()` 是唯一 RAF 与固定步长调度器；模拟逻辑（`src/sim/`）与渲染/DOM 分离；3D 展示模型不隐式决定碰撞或数值。
2. **Engine Copy Boundary**：游戏项目内的 `vendor/hgame/`、`docs/hgame/` 由引擎同步维护，不要在单游戏内手改；升级引擎文件用 `npm run sync:games -- --game <slug>`。
3. **VFX & Audio Reuse**：
   - 非 Pixi 项目统一用 `createVfxSystem`（`vendor/hgame/vfx/index.js`：`emitHitImpact`, `burstParticles`, `slashArc`, `lightningBolt`, `spawnTelegraph`, `popupNumber`, `screenPulse`, `playEffect`, `CROWD_STATUS`），避免手写零散粒子数组或 DOM 飘字；Pixi 项目用 `src/engine/` 内置 `JuiceSystem`。
   - 音频优先复用 WebAsset 存量（`http://127.0.0.1:4174/#audio` / `#music`）或 `audio.playSynth` / `createProceduralBgm` 零体积合成；新做的通用音频须回流 WebAsset。
4. **Asset Pipelines (On-Demand)**：
   - 2D 图集切图：`npm run process:assets -- --input sheet.png --grid 3 --bg white --mode actor --out-dir "<game-dir>/assets/actors"`
   - 音频批处理与入库：`node scripts/process-audio.mjs --batch` + `npm run assets:db -- sync`
   - 3D 模型规范化与骨骼动画：`npm run process:model3d -- doctor`、`npm run anim:kits`
   - 二进制资产 CAS 同步：`npm run assets -- push|pull|verify "<game-dir>"`
   - 详细产线参数见 [ASSET-AND-AUDIO-PIPELINE.md](../../../docs/guides/ASSET-AND-AUDIO-PIPELINE.md) 与 [ASSET-MODEL-LOD-SPEC.md](../../../docs/rendering/ASSET-MODEL-LOD-SPEC.md)。
5. **独立项目工作台**
   - 在游戏目录运行 `npm run studio`，按[迭代模板](../../../docs/guides/ITERATION.md)固定输入和取景，保留前后对照。WebAsset 仅按需查找共享素材。
   - `game.config.json` 必须满足白名单：`id === <slug>`，仅保留 `schemaVersion`、`id`、`name`、`version`、`entry`、`renderer`、`runtime`、`standalone`。
   - 亲自检查游戏与工作台加载，确认无 404 和运行时报错，再提供可玩链接。

---

## 4. Verification, Optional Checkers & Packaging

```powershell
# 游戏项目交付前必跑：
npm test
npm run accept:studio                            # 或根目录 npm run accept:studio -- "<game-dir>"
npm run score:game                               # 看验证权重、分项与回退
node scripts/accept.mjs . --verify-fresh

# 打包发布（禁止直接压缩原始工程目录）：
npm run release -- --version 1.0                 # 或根目录: npm run package:game -- "<game-dir>" --version 1.0
```

- **设计文档同步**：重大玩法、数值、美术或关卡改动同步更新 `docs/design/` 与 `GDD.md` 变更记录，并通过 `npm run check:design`。
- **按需专项校验工具**（仅在对应玩法存在配置文件时调用，不强迫所有游戏都造这些 JSON）：
  - 关卡连通性与波次节奏（`level.json` / `campaign.json`）：`npm run check:level -- --level <level.json>`（支持 `grid-2d` / `lane-defense` / `arena` / `modular-3d`）
  - 数值/抽卡蒙特卡洛（`balance.json`）：`node .agents/skills/hgame/scripts/sim-balance.mjs --config <balance.json> --runs 1000`
  - 分支剧情/事件图（`story.json`）：`node .agents/skills/hgame/scripts/check-story-graph.mjs --story <story.json> --max-chars 60`

---

## 5. Companion Skills (按需激活，仅 4 个)

| Scenario | Skill |
|---|---|
| **零外部资产全栈制作工艺**（程序 3C、2D/3D 程序化美术、策划节奏、0-KB 多层音效/BGM、地编构图、三段式复合 VFX） | `hgame-game-craft` |
| 游戏 HUD / 菜单 / 卡片界面设计与竖屏触控布局 | `hgame-ui-ux` |
| 对外部游戏做只读逆向取证并按净室 `clean-spec` 装配 HGame 工程 | `hgame-reverse-engineering` |
| 接入 B 站 Toy SDK、打 `--target toy` 包或用 `toy` CLI 发布 | `hgame-bilibili-toy` |

> 完整引擎指南按需查阅：[USER-AND-AGENT-GUIDE.md](../../../docs/guides/USER-AND-AGENT-GUIDE.md)、[AI-VERIFICATION.md](../../../docs/guides/AI-VERIFICATION.md)、[PIPELINE-3D.md](../../../docs/rendering/PIPELINE-3D.md)。
