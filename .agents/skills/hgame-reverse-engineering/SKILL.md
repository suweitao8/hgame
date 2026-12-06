---
name: hgame-reverse-engineering
description: >-
  Read-only clean-room reverse engineering and spec-to-HGame scaffolding workflow
  for Unity, Unreal, Godot, RPG Maker, GameMaker, Ren'Py, and HTML5 games.
  Extracts unencrypted game data into sanitized *.clean-spec.json payloads and
  validates 1-1-2-1 MVP slices before expanding. Never bypasses DRM or anti-cheat.
---

# HGame 唯一游戏逆向入口（`hgame-reverse-engineering` / LeanRea）

本技能为 HGame **唯一游戏逆向入口**，合并 LeanRea 取证与净室规格装配（需配合 [`../hgame/SKILL.md`](../hgame/SKILL.md)）：涵盖「外部游戏只读取证 → 脱敏 `*.clean-spec.json` 校验 → HGame 最小切片装配」全流程。**仅分析用户有权访问的未加密/开放数据，绝不绕过 DRM、反作弊或在线认证。** 研究产物落在 `.hgame.local.json` 的 `reWorkspaceDir` 内，不污染原游戏目录。

## 1. Core Discipline: 1-1-2-1 MVP Slice + Dual Gates

1. **首版只做 `1-1-2-1` 最小垂直切片**：1 套角色与相机、1~2 把核心武器、2~3 种代表敌人、1 套 ~60 秒波次、`<= 5` 核心升级项。
2. **SI 单位归一化 + 零 `unknown`**：`unitSystem` 须为 `"SI_METERS_SECONDS_RADIANS"` 并记录 `unitConversions`；未提取的底层细节标 `status: "hgame-fallback"` 并填引擎推荐值，严禁保留 `"unknown"` / `null` / `NaN`。
3. **双门禁放行前严禁扩充**：在 **`npm run re:eval`**（合规防火墙 + 4 项无量纲比值 + 评分 `>= 90`）与 **`npm run re:doctor`**（30s 实机移动/击杀/威胁/画面四项体检）双绿前，禁止扩充武器库、堆外围系统或开十万同屏二创。

## 2. Extract vs Fallback Split

- **全力提取（80% 精力）**：武器/角色数值表、掉落/商店权重、波次公式、技能前后摇状态机、3C 手感常数（移速 / FOV / 弹簧臂距离 / 顿帧）。所有数值标注 `seen`（附 `file:line`）、`inferred`（附依据）或 `hgame-fallback`。
- **直接交由 HGame 原生接管（0% 精力逆向）**：底层渲染 Shader、骨骼状态机、寻路/物理求解器、私有贴图与音频 → 标 `hgame-fallback`，映射到 `createSwarmSimulation` / `createBoneVatCrowd3D` / `createVfxSystem` / `audio.playSynth` / `camera3d` / `navmesh3d`。
- **取证省 Token**：合并只读探测命令、输出限行、`rg -uu` 定位后切片读取，禁整读大文件。遇强加密/反作弊 0 秒熔断转黑盒录屏观测；默认禁止拉起 Ghidra 全量反编译。

## 3. Standard Pipeline (From HGame Root)

```powershell
# 1. 快拆 + 自动探针 + 脱敏规格 -> Gate 1（合规/SI 单位/4 项比值/评分 >= 90）
npm run re:extract -- "<original-game-dir>" --slug <slug> --json
npm run re:probe -- --slug <slug>
npm run re:spec -- --slug <slug> --probe --ip-terms "TermA,TermB"
npm run re:eval -- --slug <slug>

# 2. Gate 1 放行后装配 1-1-2-1 工程（含 src/sim/spec.json 与 src/sim/doctor.js）
npm run re:forge -- --slug <slug> [--out "<new-game-dir>"] [--assets-from "<curated-dir>"]
# 或直接校验并装配指定 clean-spec：
node .agents/skills/hgame-reverse-engineering/scripts/validate-spec.mjs "<clean-spec.json>" --scaffold "<new-game-dir>"

# 3. 接线 window.__HGAME_DOCTOR__ 后过 Gate 2（30s 四项体检）与磁盘清理
npm run re:doctor -- "<new-game-dir>"
npm run re:clean -- --audit --max-mb 500
```

- **Gate 1 校验项（`validate-spec.mjs`）**：拦截本机路径、二进制名（`.dll/.exe/.pak/...`）与 `> 3` 行源码片段；验证 4 项无量纲比值：`playerSpeed/(playerRadius*2)` ∈ `[2.5, 15]`、`arenaSpan/playerSpeed` ∈ `[6, 40]s`、`gruntHp/weaponEffectiveDps` ∈ `[0.1, 5.0]s`、`playerHp/gruntHitDamage` ∈ `[3, 25]`。
- **Gate 2 校验项（`re:doctor`）**：Test A 移动与边界、Test B 瞄准与击杀 TTK、Test C 敌群威胁与防御、Test D 非空画面与零报错。

## 4. 逆向证据闭环与按需参考

按需查阅 `references/`（不要一次性全读）：
- 工具清单与引擎适配：`references/playbooks/tool-catalog.md`、`references/portable-workflow.md`、`references/playbooks/engine-playbooks.md`
- Unity 2D/3D 映射：`references/UNITY-SOURCE-TO-HTML.md`
- 录屏抽帧与二进制快径：`references/gameplay-video-evidence.md`、`references/native-game-binary-fast-paths.md`
- 制造包契约与完整证据审计：`references/production-contract.md`、`references/evidence-pipeline.md`、`assets/handoff/`

完整逆向证据闭环脚本位于 `.agents/skills/hgame-reverse-engineering/scripts/`：`scripts/start-research.mjs`、`scripts/plan-rebuild.mjs`、`scripts/audit-coverage.mjs`、`scripts/audit-function-index.mjs`、`scripts/export-ghidra-function-index.ps1`、`scripts/audit-research.mjs`、`compare-tick-traces.mjs`（配合 `createConfirmedFrameScheduler`）、`compare-game-traces.mjs` 与 `inventory.mjs`。
