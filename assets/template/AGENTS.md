# Generated HGame Project Rules

## 1. Quality First (先把游戏做好玩、好看)
- **先通核心循环，再扩充内容**：优先把操作手感、视觉层次（前/中/背景分离、清晰剪影、打击/反馈特效）与音画反馈做扎实，尽早在项目工作台实机看截图试玩调优，不要把精力消耗在空壳菜单或过度文档上。横版手绘水彩与分件动画（首镜定稿、角色与道具分层、长景拼接、实机验收）及零外部资产全栈制作配方（程序 3C、2D/3D 程序化美术、策划节奏、0-KB 合成音效/BGM、地编打光与三段式 VFX）见 [docs/hgame/GAME-CRAFT.md](docs/hgame/GAME-CRAFT.md)。
- **查 API 不盲扫、不瞎造轮子**：查询引擎模块与当前项目入口优先运行 `npm run api -- --map`、`npm run api -- --recipe current`、`npm run api -- <keyword>`，优先复用 `vendor/hgame/` 已有能力。

## 2. Architecture & Engine Boundaries
1. **`engine.config.json` 为准**：只加载声明的 profile 与特性；不要跨栈混用渲染器（例如 PixiJS 项目不要混入 legacy `webgl2d` / `canvas2d` 渲染组件）。
2. **禁止手改同步文件**：`vendor/hgame/`、`assets/vendor/three/`、`docs/hgame/`、`docs/api/API-INDEX.json` 与核心 `scripts/*.mjs` 由 HGame 引擎同步维护（`.hgame-sync.json`），升级请从 HGame 根目录跑 `npm run sync:games -- --game <slug>`。
3. **单调度器与逻辑分离**：`app.start()` 是唯一 RAF 与固定步长调度器；UI 项目保持 `tickHz: 0` 事件驱动；模拟状态与视觉模型分离（3D 模型/材质改动不隐式影响碰撞与数值）。
4. **物理与资源规范**：启用物理时固定使用确定性 Rapier `0.21.0`；大体积二进制资产不进 Git，通过 `assets.manifest.json` 与 `npm run assets -- push|pull` 同步。

## 3. UI/UX & Controls
- 遵循 [docs/hgame/UI-UX-STANDARD.md](docs/hgame/UI-UX-STANDARD.md)：零长句说明、零教学/确认弹窗、精简边缘 HUD（`<= 10%` 画布）、`#debug` 默认 `hidden`（`` ` `` 或 `?debug=1` 呼出）、按目标方向和输入方式适配。仅横屏游戏按横屏视野和安全区验收，无需竖屏布局或右下角拇指区。竖屏触控动作游戏优先考虑右下角拇指区。
- **按品类选对实现**：动作/休闲类保持极简边缘 HUD；卡牌/自走棋/策略类使用简洁语义化 DOM 卡片（整卡可点、短词条+数值），**严禁为了绕过 DOM 检查而把复杂面板手画进 `<canvas>`**。

## 4. Docs, Git, Studio & Verification
- **迭代复盘**：按[开发与复盘模板](docs/hgame/ITERATION.md)固定相机、输入和种子，保留改前证据，复测核心操作、打断与重开。完整验收后用 `npm run score:game` 逐项检查回退。
- **设计文档**：重大玩法、数值、美术或关卡改动时同步更新 `docs/design/` 与 `GDD.md` 变更记录，并通过 `npm run check:design`。
- **独立项目工作台**：在游戏目录运行 `npm run studio`，由开发者启动并实测输出的本机网址。每个游戏独立浏览、筛选、预览和批注项目资产，端口可在 `studio.config.json` 配置。运行 `npm run accept:studio` 做隔离验收。保持 `game.config.json` 白名单键（`schemaVersion`, `id`, `name`, `version`, `entry`, `renderer`, `runtime`, `standalone`），确认游戏无 404 和运行时错误。WebAsset 仅供按需查找共享素材，游戏运行和验收无需注册或启动它。
- **Git 与交付**：独立在 `main` 分支开发（禁建分支或 worktree），交付前跑通验证并提交；发布打包统一用 `npm run release -- --version <ver>`（禁直接打包原始工程目录）。

## 5. Common Commands
```powershell
npm run api -- --map                    # 查引擎能力与模块
npm run api -- --recipe current         # 看当前入口接线
npm run lib -- search <词> --type vfx   # 查 WebAsset 现成 SFX/BGM/VFX/3D/材质/角色
npm run lib -- use <type> <id>          # 一键带依赖导进 ./assets/
npm run check:design                    # 设计文档一致性
npm test                                # 单元测试
npm run check                           # 快速静态/语法/UI 检查
npm run accept:studio                   # 完整实机验收（交付前必跑）
npm run release -- --version 1.0        # 打包精简可发布 ZIP
```
