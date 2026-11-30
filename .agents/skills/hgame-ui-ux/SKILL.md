---
name: hgame-ui-ux
description: Minimalist Anti-Bloat UI/UX standard & static/runtime verifier for HGame games AND WebAsset/tool web UIs. Enforces Zero-Prose (icon + number, 2-4 hanzi labels), Hard Button Budget, Zero-Button List Rows, Unified Concepts (no artificial tag splits or redundant labels), No Modals, and Subtract-First Check.
---

# HGame Minimalist Anti-Bloat UI/UX (`hgame-ui-ux`)

Whenever creating or editing a game HUD/menu OR a WebAsset/developer web tool UI, apply extreme **Subtract-First** minimalism: zero prose, zero redundant badges, zero inline buttons in lists, and minimum necessary controls. Verify games with `check-ui.mjs` + `snapshot.mjs --check-ui`.

## 1. Run Verification

```bash
# Static Anti-Bloat lint (from HGame root, or run check-ui.mjs directly):
npm run check:ui -- --dir <game-dir>
node .agents/skills/hgame-ui-ux/scripts/check-ui.mjs --demo

# Runtime HUD footprint (<= 10%), button budget & hidden debug check:
npm run snapshot -- <game-dir> --check-ui
```

## 2. Four Hard Anti-Bloat Rules (All Games)

1. **零句原则（Zero-Prose）**
   - 局内禁止出现任何完整句子（禁句号 `。` 等长句标点）或解释性段落（禁用 `<p>`、`<footer>`、`.subtitle`、`.instructions`、`.how-to-play`、`"操作说明 / 玩法介绍 / 规则说明 / Powered by"` 等）。
   - 信息只用 **「图标 + 数字」** 表达（如 `HP 3`、`×12`、`♥ 3`、`⚡ 50`），必要短标签严格控制在 **2–4 个汉字**（或 1–2 个短英文词）。
   - 凡是需要写字解释的机制，一律改为**视觉与音频反馈**：高亮、呼吸动画、虚线预览、预警圈、受击闪白、飘字与音效（`createVfxSystem` + `audio.playSynth`），严禁弹出 Toast 文字提示条。
   - 若开局需展示键鼠提示，仅允许在角色旁显示半透明按键图标，并在玩家首次移动后 `0.5s` 内自动淡出销毁；移动端统一使用 `createTouchControls({ mode: 'touch-only' })` 隐形呼出。

2. **按钮配额（Hard Button Budget）**
   - **首屏（Title）**：直接露出实时游戏画面，最多 **`1` 个主行动按钮**（或点击/移动任意位置直接开玩）；**严禁**放置独立「规则说明 / 玩法 / 帮助 / 教程」按钮。
   - **局内（In-Game）**：常驻非核心操作按钮**不超过 `1` 个**（最多角落放一个极简暂停或静音图标；单局短平快的直接 **`0` 按钮**）。严禁常驻「重开 / 返回 / 帮助 / 种子 / 调试」按钮。
   - **结算 / 暂停（Result / Pause）**：结算层主按钮保留「再来一局」，最多附带 **`1` 个次要图标按钮**（总按钮 `<= 2` 个，单个按钮文案 `<= 4` 个汉字或纯图标）。
   - **调试面板（Debug）**：所有压测 / FPS / 种子 / 调试面板默认必须带 `hidden` 隐藏，仅通过键盘 `` ` `` 键或 URL `?debug=1` 呼出。

3. **零阻断原则（No Modals）**
   - **禁止**任何新手教程弹窗、玩法说明弹窗、二次确认弹窗（同时禁止原生 `alert()` / `confirm()` / `prompt()` 与自定义 `"确定要…"` 弹窗）。
   - **禁止**在顶部或侧边堆砌多栏 HUD 卡片；所有常驻叠加 UI 仅贴屏边缘，总遮挡面积**不超过画布的 `10%`**（透明全屏定位壳如 `#hud { inset: 0; background: transparent }` 不计面积，只计实际可见元素与文本）。

4. **做减法检查（默认删光再加回）**
   - 生成任何 UI 前先自检：**删掉这段文字、这个角标或这个按钮，核心玩法还能不能跑通？能跑通就一律不准写。**
   - **严禁私自编造未被要求的状态角标、提醒标签、角色外号或台词**（例如 `"今晚自耗"`、`"不可干预"`、`"自动消耗"`、`"次日生效"`、`"点击装备"` 等胶囊，以及角色外号 `.role-pill`、无意义 `quote` 独白框、`"第 N 天 · 突发事件"` 眉标）。
5. **移动端竖屏优先 & 右下角半圆拇指舒适区（Portrait & Bottom-Right Thumb-Arc）**
   - **全面竖屏设计**：所有新游默认面向手机端 B站 Toy 竖屏单手/双手舒适持握体验设计（PC 端 Web 仅用于测试与开发）。
   - **交互重心下沉至右下角弧形半圆舒适区**：核心技能、主行动按钮、暂停/设置触发键、首屏开始与结算重开区，必须优先布局在以**屏幕右下角为圆心的 1/4 ~ 半圆弧形热区**（`centerY >= 0.5 * viewportHeight`，推荐使用引擎内置 `computeThumbArcLayout`、`createThumbArcHud`、`createTouchControls({ buttonLayout: 'portrait-arc' })` 与 `mountGameShell({ portraitFirst: true })`）。
   - **上半屏禁放高难触及按钮**：尽可能不把任何可点击按钮放在屏幕上半区（顶部边缘仅用于只读血条/分数展示，且 `pointer-events: none`），通过 `auditPortraitThumbZone` 自检验证零越界。

## 3. Conditional Rules（仅当玩法确实需要卡牌 / 商店 / 编队 / 抉择弹窗时）

1. **卡片即按钮 & 符号化词条（Whole-Card & Symbolic Tags）**
   - 三选一升级卡、商店物品、模式卡一律**整卡即按钮**（`<button type="button" class="card">...</button>`）；严禁卡片内再套 `<button>选择</button>`。
   - 卡面禁止背景故事与完整句（禁 `。`），单卡总字数 `<= 18` 字，仅保留「图标 + 短名 + 绿正/红负符号数值」（如 `⚔️ 狂暴` `+25% 攻速` `-10% 护甲`）。
2. **弹窗 HUD 隔离与单一关闭入口（Modal Isolation）**
   - 居中升级/事件/选人弹窗打开时，必须隐藏或遮断底层 HUD 数值条与边角按钮（推荐纯 CSS `#hud:has(#gameover:not([hidden]), #levelup:not([hidden])) :is(.bars, #readout) { visibility: hidden; }`），严禁背景数字透出叠加。
   - 关闭控件只留单一入口 + 点击黑色遮罩关闭（严禁页头 `✕` 与底部 `取消` 重复堆砌）。
3. **铺满图片卡片与实效信息面板（Full-Bleed Media & Rich Roster Cards）**
   - 卡片主视觉图/缩略图必须**无内边距贴边铺满容器高度（`100%`）或顶部全宽（`100%`）**，文本间距紧凑（`2px–4px`），严禁厚内边距留出大块垂直空白。
   - 选人/出战/编队卡必须直接复用真实属性与装备槽位信息（禁止退化为空壳姓名牌），未选中时确认键保持 `disabled`。
4. **抉择选项区规范（Direct Choice Buttons）**
   - 选项区必须有明确 `选项` 标题并控制为 `<= 4` 项；每个选项按钮只保留单层直白选项（必要时同行附简洁数值/成本），严禁拆成“主标题 + 装饰性副描述”两行堆叠。

## 4. Minimalist Reference Markup Patterns

```html
<!-- GOOD: edge HUD (<= 10%), <= 1 icon button, hidden debug -->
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
/* Hide edge HUD cleanly whenever an overlay is active */
#hud:has(#levelup:not([hidden]), #gameover:not([hidden])) :is(.bars, #readout, #pause, #debug) {
  visibility: hidden;
}
```

## 5. Web Tools, Asset Workbenches & Admin Panels（WebAsset / 工具网页极简铁律）

Whenever building or editing internal web apps, asset browsers (e.g. WebAsset), or inspector panels, enforce the exact same anti-bloat discipline as games:

1. **统一概念，禁拆无意义分类或标签（Unified Concepts）**
   - 同一心智资产必须统一命名与展示（如「音乐」页签下全部音频就是音乐，**严禁**因底层加载或时长差异强行露出一堆「短效 / BGM / 流式 / Buffer」标签、角标或拆类过滤）。
   - 严禁给下拉框、卡片或芯片添加自造工程术语（如 `"加载策略"`、`"原时长→去空白后"`、`"(去静音)"`、`"母档直读"` 等）；只有一个选项的 `<select>` 一律不得渲染。
2. **列表绝对零按钮（Zero-Button List Rows）**
   - 左侧/网格选择列表只做**选物切换**：每行最多保留 **1 个短标题 + 1 行极简数值**（如 `02:58 · 128 BPM`），单行省略不溢出。
   - **严禁**在列表项内塞入「播放 / 切歌 / 测结尾 / 删除 / 下载」等操作按钮、角标胶囊或长句说明。
3. **过滤区单维度收口（<= 1 Search + <= 1 Filter）**
   - 侧栏过滤区最多 **`1` 个搜索框 + `<= 1` 个单筛选下拉**；禁止二级 Tab 与下拉并存造成双重过滤，禁止两个窄下拉并排或堆叠。
4. **舞台与控制栏极简合并（Clean Stage & Merged Transport）**
   - 舞台顶部只留 **对象名称**（及必要的视图切换如 `3D / 平面`）；**严禁**擅自添加 `下载 PNG`、`打开母库检视台` 等下载或外链按钮，除非用户明确要求导出。
   - **零底层通道调试条（No Channel-Strip Bloat）**：3D 材质、贴花等预览视口下方**严禁**铺陈 `Color / Albedo / Normal / RM / ORM` 等底层贴图通道缩略图条，除非用户明确要求检视原始通道。
   - **零交互教程 & 零冗余工程计数（Zero Control Hints & Zero Filler Telemetry）**：
     - 指标展示只写 **核心纯数值 + 单位**（如 `29,508 三角面`、`23 骨骼`、`178.0s`、`-19.4 LUFS`、`128 BPM`、`2.04 MB`），禁止 `"属性名: 长句解释"` 前缀。
     - **严禁**在状态栏或视口底角塞入通用操作提示（如 `鼠标拖动旋转，滚轮缩放`、`拖拽平移`、`Drag to rotate`）或同质化废话计数（如单模型还写 `1 个网格 ·`、`未命名网格`、`（为流畅预览已限制绘制数量）`、`模型未包含 Run 动画`、长串 `v5.0 2贴图 · 1024×1024 · 214ms` 工程遥测），防止状态栏溢出截断 `...`。
   - **禁止孤立指标底栏与参数弹窗堆砌（No Orphan Metric Footer Bars / Parameter Dumps）**：严禁为了展示少量纯数值指标或低频调试项而占用一条跨屏底栏或塞入 `⚙` 参数弹窗（如把 `贴附 / 底面 / 缩放 / 旋转 / 透明 / 染色 / 参考角色` 全堆在预览页）；预览页底栏只保留用户真正需要调节的最少核心控件（例如贴花仅保留 `融合度`，材质无须底栏控制时直接零底栏让出 `100%` 视口高度；若底栏在当前模式下无可见控件则必须隐藏收起）。
   - **禁止在单项预览场景塞入无关参考物（No Unrequested Reference Props）**：贴花、材质、特效等单项预览场景只展示目标资产及其承载面，**严禁**私自加载未请求的「参考角色 / 比例模型」（如在贴花场景放一个 T-pose 角色），避免模型错误、动画缺失或干扰主体视觉。
   - 互斥操作合并为 **1 个自适应主按钮**（如 `播放` ↔ `暂停` ↔ `继续`，禁止同时摆播放和暂停两个按钮）；底栏常驻控件不超过 **3–4 项**，低频参数默认折叠收起。
5. **先减后加自检（Web Subtract-First Audit）**
   - 写完 HTML/JS 前逐一追问：删掉这个按钮、这个标签、这段提示字、这个下拉框，核心使用流能不能照常完成？能就全部删掉。
6. **纯只读预览铁律（Read-Only Showcase, Agent-Operated Backend）**
   - WebAsset 与工具展示页的唯一意义是**只读预览资产与检视产出成果**；所有角色、状态、模型、贴图、音频、动画的新增、修改、删除、改名与上传均由**本地 AI Agent / CLI 管线直接在文件系统与后端 API 处理并登记**。
   - **严禁**前端把展示页做成 CRUD 表单或摆放任何手动编辑控件：`新增 / 删除 / 保存 / 改名 / 上传 / 更换 / 导入` 按钮、`<input type="file">`，以及将名称、定位、背景、状态名、提示词等资产字段渲染为 `<input>` / `<textarea>` / `<select>`（除非用户明确要求交互式表单）。
   - 展示页只保留**选物切换、状态 Tab 切换、查看大图、播放音视频/动画**等纯只读浏览交互；空状态仅直白陈述事实（如 `暂无高模`、`暂无六视图`、`暂无提示词`），严禁出现引导手工上传或编辑的提示文案。
7. **禁复读标题、禁图例/字数废话、禁跨 Tab 冗余跳转按钮（No Echo Headers, No Legends, No Redundant Tab Jumps）**
   - 顶栏或选择器已展示当前对象名称（如项目名、章节标题）时，子视图内部**严禁**再重复渲染标题栏或复述标题（文本首行与当前章标题重复的 `# 第X章 ...` Markdown 标题行也应剔除）。
   - **严禁**摆放用户已知的视觉图例（如 `「对白」『传音』‘旁白’` 颜色说明）和非请求统计（如 `2583 字`、`0场 · 0镜 · 0.0s`、`共 N 条`）。
   - 顶栏已有 Tab 切换时，**严禁**在子视图内再加「去分镜」「查看角色」等跨 Tab 冗余跳转按钮。
   - 纯阅读/纯展示页（如「正文」）**零工具栏**，直接呈现内容主体；上下项步进控件（如 `‹ / ›`）仅放顶栏一处全局共享，不在各子视图内重复出现。
