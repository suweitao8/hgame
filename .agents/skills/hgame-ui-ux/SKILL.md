---
name: hgame-ui-ux
description: >-
  Minimalist game UI/UX standard and static/runtime verifier for HGame projects.
  Enforces zero-prose HUDs, clean button budgets, no blocking tutorial modals,
  portrait mobile thumb-arc ergonomics, and concise interactive cards.
---

# HGame Game UI/UX Standard (`hgame-ui-ux`)

游戏 UI 的核心目标是**一眼看懂、立刻能玩、不遮挡主画面**，把说明文字变成直观的视觉与音效反馈。

## 1. Verification

```powershell
npm run check:ui -- --dir "<game-dir>"
npm run snapshot -- "<game-dir>" --check-ui
```

## 2. Core Rules (All Games)

1. **零废话（Zero-Prose）**
   - 局内禁止解释性段落、`<p>`、`<footer>`、`.subtitle`、`.instructions`、`"操作说明 / 玩法介绍 / 规则说明 / How to play / Powered by"` 以及弹出式文字 Toast。
   - 状态信息用 **图标 + 数值**（如 `♥ 3`、`×12`、`⚡ 50`）和 `2–4` 字短标签表达；机制反馈交给动效、预警圈、闪白与音效（`createVfxSystem` / `audio.playSynth`）。
2. **零阻断（No Blocking Modals）**
   - 禁止新手教程弹窗、玩法说明弹窗与二次确认弹窗（含 `alert`/`confirm`/`prompt`）。
   - 常驻 HUD 贴屏边缘、总遮挡面积 `<= 10%` 画布；`#debug` 默认带 `hidden`，仅通过 `` ` `` 键或 `?debug=1` 呼出。
3. **按钮精简与做减法（Subtract-First）**
   - 写任何文字、角标或按钮前先问：删掉它玩家还能正常玩吗？能就删掉。
   - **首屏（Title）**：直接露出实时游戏画面，主行动按钮 `<= 1` 个，严禁独立「规则 / 帮助 / 教程」按钮。
   - **结算 / 暂停**：保留「再来一局」+ 最多 `1` 个次要图标按钮（总按钮 `<= 2` 个，按钮文案 `<= 4` 汉字或纯图标）。
   - **严禁私自编造装饰性角标、角色外号胶囊或无意义独白框**。
4. **竖屏移动端优先 & 右下角拇指弧区**
   - 面向手机竖屏（如 B 站 Toy）设计时，动作/街机类核心操作按钮优先锚定右下角拇指舒适区（`cy >= 0.52 * viewportHeight`，按钮 `>= 48px`，推荐 `createThumbArcHud` / `createTouchControls({ buttonLayout: 'portrait-arc' })` / `mountGameShell({ portraitFirst: true })`），顶部边缘仅做只读遥测（`pointer-events: none`）。

## 3. Genre-Fit Layout & Anti-Workaround Rule (按品类合理设计)

- **动作 / 街机 / 割草类**：局内常驻非核心按钮 `<= 1` 个（角落暂停或静音图标，短局可为 `0` 个），保持画面最大可见面积。
- **卡牌 / 自走棋 / 塔防 / 策略 / 经营类**：把核心玩法操作栏（商店、卡槽、技能栏、建造栏、加速/刷新）放进语义化 DOM 容器 **`data-game-controls`**（或 `.action-bar` / `.shop-bar` / `.skill-bar` / `.deck-bar` / `.slot-bar` / `.build-bar`），`check-ui` 与 `snapshot --check-ui` 会自动放行该区域的多按钮玩法交互（仍严格检查防重叠、防出界、零废话、禁规则按钮）。**严禁为了绕过 DOM 检查而把复杂面板/商店/列表全部手画进 `<canvas>`**。
- 卡片与抉择规范：
  - **整卡即按钮**（`<button type="button" class="card">...</button>`），禁止卡片内再套「选择」按钮。
  - 卡面不写完整句（禁 `。`），单卡信息控制在 `<= 18` 字（图标 + 短名 + 绿正/红负数值，如 `⚔️ 狂暴 +25% 攻速`）。
  - 居中升级/事件/结算浮层打开时，隐藏底层边缘 HUD 避免数字重影；关闭仅留单一入口或点遮罩关闭。
  - 抉择区用明确 `选项` 标题且 `<= 4` 项，每项为单层直白选项（必要时同行附数值/成本），不做“标题 + 装饰副文案”两行堆叠。

```html
<!-- 策略 / 自走棋 / 塔防：用 data-game-controls 承载合法 DOM 玩法栏 -->
<div class="shop-bar" data-game-controls>
  <button type="button" class="card"><span>🔥 火蜥</span><em class="pos">2 金</em></button>
  <button type="button" id="reroll">刷新 2G</button>
  <button type="button" id="buy-xp">升级 4G</button>
</div>
```

## 4. Reference Markup Pattern

```html
<canvas id="game" aria-label="游戏画面"></canvas>
<div id="hud" aria-live="polite">
  <div class="bars"><div id="hp" class="bar hp"><i></i></div></div>
  <div id="readout"><span>♥ 3</span><span>×12</span></div>
  <button id="pause" type="button" aria-label="暂停">⏸</button>
  <div id="debug" hidden></div>
  <div id="levelup" hidden>
    <button type="button" class="card" data-upgrade="frenzy">
      <span class="name">⚔️ 狂暴</span>
      <span class="pos">+25% 攻速</span>
      <span class="neg">-10% 护甲</span>
    </button>
  </div>
  <div id="gameover" hidden>
    <div id="result">×12</div>
    <button id="restart" type="button">再来一局</button>
  </div>
</div>
```

```css
#hud:has(#levelup:not([hidden]), #gameover:not([hidden])) :is(.bars, #readout, #pause, #debug) {
  visibility: hidden;
}
```
