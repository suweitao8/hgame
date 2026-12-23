# HGame Repository Rules

HGame is an **AI-Native Universal HTML5 Game Template & Production Kit** built atop a standalone 2D/3D/UI runtime (`assets/runtime/`).

## 1. Execution, Quality & Token Discipline
- **中文简洁回复**：不复述需求，最终回复聚焦修改摘要、验证结果与未解决问题；严禁掩盖失败或未验证项。
- **游戏品质优先（Quality & Playable First）**：开发游戏时把主要精力投入**核心玩法手感、视觉层次（前/中/背景分离、清晰剪影、动效与粒子反馈）与音画体验**；先做通最小可玩垂直切片并在项目工作台实机看截图迭代，严禁沉迷堆砌形式文档、空壳系统或为了绕过静态检查而把复杂 UI 手画进 Canvas。
- **精准定位、先证据后修改**：查引擎能力必须先跑 `npm run api -- --map` / `--recipe <2d|horde|3d|ui|kit|network>` / `<keyword>` 或 `npm run anim:kits`；禁止盲扫全库或通读 `assets/runtime/` 底层源码。仅在并行有明显收益时启 subagent（必须 `Workspace: 'inherit'`）。
- **风险匹配验证**：迭代期跑与改动匹配的局部检查，交付前过对应硬性门禁。

## 2. Architecture & Safety Boundaries
- 3D 游戏和使用 3D 场景的混合项目默认执行[HGame 3D 游戏制作规范](docs/guides/HGAME-3D.md)。
- **核心路径与版本**：运行时在 `assets/runtime/`（`VERSION` 须与 `index.js` 的 `HGAME_VERSION` 及根 `package.json` 一致）；脚手架 `scripts/create-game.mjs`；下游同步 `scripts/sync-games.mjs`（不触碰游戏 `src/`、`tests/` 与自制资产）；打包 `scripts/package-game.mjs`；资产库 `webasset/`（`npm run webasset`、`npm run assets:db -- sync`、`npm run assets:backup`）；可选联机工作区 `network/`。
- **模块边界**：`core/`（单 RAF 调度器与 Scene/Entity）、`platform/`（浏览器/WebAsset 适配）、`physics/`（固定确定性 Rapier `0.21.0`）、`lockstep/`（仅确认帧调度）、`network/`（仅传输与房间同步，不吸收游戏规则）。UI 项目保持 `tickHz: 0`。
- **公共仓库安全与下游隔离**：严禁提交私有材质/专有游戏资产/逆向 dump/密钥/本机路径；保留 `LICENSE`、Rapier/Three 声明与 `.env.example`。修改 HGame 仓库时，**禁止静默修改全局 Skill 目录或外部游戏项目**。
- **Zero-GUI-Editor**：严禁在 HGame 中开发拖拽式可视化编辑器。

## 3. Git & Project Studio
- **Direct `main` 单会话开发**：禁止 `git reset --hard`、`git clean -fd`；**仅在 `main` 活跃工作区开发**，严禁创建特性分支、`git worktree` 或 `Workspace: 'branch'|'share'`。开发完成后过检并在 `main` 提交（有远端则 `git push`）。
- **独立项目工作台**：在游戏目录运行 `npm run studio`，由开发者启动并实测输出的本机网址。每个游戏独立浏览、筛选、预览和批注项目资产，端口可在 `studio.config.json` 配置。运行 `npm run accept:studio` 做隔离验收。保持 `game.config.json` 白名单键（`schemaVersion`, `id`, `name`, `version`, `entry`, `renderer`, `runtime`, `standalone`），确认游戏无 404 和运行时错误。WebAsset 仅供按需查找共享素材，游戏运行和验收无需注册或启动它。

## 4. Skills, UI & Asset Pipelines (按需查阅，避免噪音)
- **核心 Skills（`.agents/skills/`）**：
  - `hgame`：造游工作流、选栈决策、SQLite 资产库、打包与按需校验脚本（`check-level` / `sim-balance` / `check-story-graph`）。
  - `hgame-game-craft`：横版手绘水彩与分件动画、零外部资产全栈制作工艺（程序 3C 手感、2D/3D 程序化美术、Three.js 手绘卡通 `modules/hand-ink-toon`、策划节奏、24 预设 0-KB 合成音效与自适应 BGM、地编打光、三段式零贴图 VFX 及截图视觉自审）。
  - `hgame-ui-ux`：游戏极简 UI 规范（Zero-Prose、无阻断弹窗、横竖屏分方向适配、语义化 `data-game-controls` DOM 栏与卡片而非手绘 Canvas UI）。WebAsset 后台界面规范见 `webasset/AGENTS.md`。
  - `hgame-vfx-production`：战斗特效生产、序列帧图集、Niagara/Unity 迁移与 WebAsset/实机一致审片。
  - `hgame-reverse-engineering`：外部游戏只读逆向取证、`clean-spec` 合规与 `1-1-2-1` 最小切片双门禁（`re:eval` + `re:doctor`）。
  - `hgame-novel-adapt`：小说/剧本改编为 HGame 游戏（`SOURCE_BIBLE`、分镜演出表与剧本校验）。
  - `hgame-bilibili-toy`：B 站 Toy 平台政策、审核合规、AI 接口、SDK 封装、`--target toy` 打包与两段式 CLI 发布（仅在面向 B 站 Toy 时激活）。
  - `hunyuan3d-highpoly`：WebAsset 角色混元 3D 高模自动化生成与登记。
- **媒体与 3D 产线**：2D 概念/精灵仅用宿主内置生图（禁本地 ComfyUI txt2img）；音频先查 WebAsset 存量，新制通用音频须回流 WebAsset 并经 `process:audio` 达标；3D 模型与 23(+3) 骨骼动画遵循 T5 LOD 预算、`npm run anim:kits` 优先、不混 `realistic`/`anime` 且不用 `turn_in_place` 槽位。详细产线参数见 `docs/guides/ASSET-AND-AUDIO-PIPELINE.md` 与 `docs/rendering/ASSET-MODEL-LOD-SPEC.md`。

新建或重做 3D 人形角色时，先按[写实 CG 四视图](.agents/skills/hgame-game-craft/SKILL.md#人形角色写实-cg-四视图)审正面、朝右前 3/4、朝右正侧、背面，再做局部融合雕刻、独立材质与转台检查。

## 5. Verification Gates
- **仓库校验**：`npm run check`（`test` + `check:physics` + `check:types` + `check:api-index`；涉及 `network/` 用 `npm run check:all`；WebAsset 用 `npm run test:webasset`；逆向链用 `npm run test:re`）。运行时行为变更须同步测试与 `CHANGELOG.md`。
- **游戏验收**：游戏完工交付前必须跑通 `npm run accept:studio -- <game-dir>`（覆盖配置、语法、UI、单测、截图、实机操控与项目工作台校验；仅跑 Node 测试时严禁宣称浏览器已覆盖）。重大玩法/数值变更同步更新 `docs/design/` 并过 `npm run check:design`。
