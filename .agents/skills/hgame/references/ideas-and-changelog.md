# HGame Skill 想法与迭代日志

做项目过程中产生的新想法、流程改进、避坑规则与待办统一记录在此文件（按时间倒序），验证有效后沉淀进 `SKILL.md` 或对应 `references/*.md`。

---

## 2026-12-24 — hgame 系列技能全部收回 HGame 仓库

- **变更原因**：`hgame` 曾同时存在于 `AgentSkills/hgame`、`HGame/.agents/skills/hgame` 与 `AgentSkills/game-development/modules/hgame` 三处，其余 `hgame-*` 在 HGame，来源分裂、脚本重复、引用漂移。
- **核心落地**：
  1. `hgame`、`hgame-*` 与 `hunyuan3d-highpoly` 统一放在 `HGame/.agents/skills/`，随引擎同仓库版本管理；`HGame/scripts/sync-skills.mjs` 分发给 Antigravity 与 Codex，`AgentSkills/scripts/sync-agent-links.ps1` 会顺带调用它。
  2. 全局 `bilibili-toy` 并入 `hgame-bilibili-toy`（平台规则、变更日志、合规与 SDK 速查 + HGame 打包封装）。
  3. 退役 `game-development`：手绘卡通模块迁入 `hgame-game-craft/modules/hand-ink-toon`，本机私有 PBR 材质库工具迁入 `tools-local/pbr-library/`。
  4. 下方 2026-12-23「升级为全局 Skill」一条已被本条取代，仅保留作历史记录。

## 2026-12-23 — 统一移动端最低支持机型

所有后续项目以 iPhone 11 为最低支持机型，按持续战斗 30 FPS 做预算。真机验收、并发人数与分波测试见 [全局制作规范](../SKILL.md#全项目移动端最低支持标准)。具体敌人数保留在各项目设计中。

## 2026-12-23 — 升级为全局 Skill & 明确 SQLite 资产数据库管理红线

- **变更原因**：做项目时对 HGame 工作流与规范想法很多，原先拆在 `HGame/.agents/skills/hgame` 与 `AgentSkills/game-development/modules/hgame` 两处，修改不便且容易漂移。
- **核心落地**：
  1. 将 `hgame` 正式收编为 `$HOME\Desktop\AgentSkills\hgame\` 顶级全局 Skill，软链至 `.agents` / `.gemini` / `.codex` / `.trae`。
  2. 明确 **资产统一走 SQLite 数据库管理**（`$HOME\Desktop\HGame\webasset\data\assets.db` + `assets:db` / `lib` / `assets:backup`），全局 Skill 保持轻量、零二进制资产堆积。
  3. 同步解耦 `game-development` 旧壳，并保护 `HGame/scripts/sync-skills.mjs` 不再覆盖 `AgentSkills` 中的全局权威 Skill。

---

<!-- 后续项目新想法直接追加到最顶部：
## YYYY-MM-DD — <主题>
- **背景/项目**：...
- **规则/改进**：...
- **是否已沉淀到 SKILL.md**：是 / 待验证
-->
