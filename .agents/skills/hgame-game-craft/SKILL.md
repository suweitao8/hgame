---
name: hgame-game-craft
description: >-
  Self-contained zero-external-asset game production craft for HGame across all
  6 disciplines: Engineering/3C, Procedural 2D/3D Art, Game Design & Pacing,
  Procedural WebAudio SFX & Adaptive BGM, 2D/3D Level Staging, and Procedural
  Multi-Layer VFX. Activate whenever designing or polishing gameplay feel,
  visuals, audio, levels, or effects without relying on external assets.
---

# HGame 全栈自制工艺手册（`hgame-game-craft` · 零外部资产）

本技能让 AI **不依赖任何外部美术/音频/模型/特效资产**，仅用 HGame 内置能力与代码即可全栈做出具备商业质感的 2D/3D 游戏，覆盖**程序、美术、策划、音效、地编、特效**六大工序。

---

## 1. 程序与 3C 手感（Engineering & Feel）

- **逻辑与表现彻底解耦**：`src/sim/` 只跑确定性状态机与数值，不碰 DOM/Canvas/Three/Pixi；视觉层通过事件队列消费（`hit` / `kill` / `dash` / `cast` / `levelup`）。
- **动作/即时制 3C 黄金参数**：
  - **输入缓冲 `0.10–0.14s`** + **土狼时间 `0.08–0.12s`**（平台跳跃/冲刺/普攻连段必加，彻底消除“按了没反应”）。
  - **三段攻击帧**：前摇 `0.06–0.12s`（拉弓/举刀蓄势）→ 判定 `0.06–0.10s`（出伤害+刀光+顿帧）→ 后摇 `0.10–0.18s`（可被冲刺取消）。
  - **受击保护**：玩家受击后 `0.45–0.75s` 无敌帧 + 击退初速 + 闪白，严禁帧触即秒。
  - **镜头阻尼**：用 `SpringDamper2D/3D` 或 `damp(cur, target, 8..12, dt)` 跟随并沿移动/瞄准方向加 `8–15%` 视口前瞻。

---

## 2. 零外部资产美术（Procedural 2D & 3D Art）

**硬底线：严禁用单色纯圆、单色方块、默认灰白胶囊当成品角色或道具。**

### 统一配色法则（60-30-10）
- **60% 背景/地表**：低饱和度、中低明度（如 `#161d2b` / `#28362a` / `#2b2434`），绝不用纯黑 `#000` 或刺眼高饱和背景。
- **30% 环境/道具/掩体**：与地表拉出明度差（+12~25%），同色相微偏移。
- **10% 主角/技能/危险信号**：高对比高明度焦点色（主角暖金/青白，敌方弹幕与预警用猩红/亮橙，增益用翠绿/冰蓝）。

### 2D 程序化绘制（`ProceduralAtlas.register` / Canvas2D）
每个角色/怪物/道具至少包含 **5 层结构**（且自动生成 `_white` 受击闪白帧）：
1. **接地投影**：底部半透明深色椭圆接触影（`rgba(0,0,0,0.32)`），消除“漂浮感”。
2. **暗色外轮廓 + 主剪影**：比主色深 40% 的 `2px` 描边或暗边，确保任何背景下清晰可读。
3. **2~3 层体块明暗**：顶部受光高光面 + 主体色 + 底部阴影面（径向/线性渐变，禁死平纯色）。
4. **朝向特征件**：头盔/眼睛/武器/披风/尾翼/炮口，让玩家一眼看清朝向与职业定位。
5. **程序化生命力动效**：待机微呼吸（`scaleY = 1 + 0.04*sin(t*4)`）、移动微前倾+起伏、攻击/落地瞬间挤压拉伸（`1.22 × 0.82` 弹簧回弹）。

### 3D 程序化造型与 PBR（Three.js + HGame 原生材质）
- **静态环境与建筑**：用 `createWorldMaterialPalette`（内置 8 种无缝程序化 PBR 纹理：`stone`/`wood`/`concrete`/`soil`/`grass`/`plaster`/`metal`/`smooth`，开启 `normalStrength: 0.45` + `aoIntensity: 0.35` + `roughnessVariation: 0.25`）搭配 `createProceduralModelSlots` 17 种标准件（`box`/`slab`/`stair`/`column`/`foliage`/`fence`/`door`/`window`/`bench`/`lantern`/`arch`/`crate`/`barrel`/`crystal`/`rock`/`pine`/`turret`）。
- **动态角色/怪物/武器（`THREE.Group` 多部件拼装）**：
  - 至少 **4–7 个层次部件**（如躯干 + 头部/护目镜 + 左右肩甲/肢体 + 武器/背饰 + 局部 `emissive` 能量核心），严禁单个 `BoxGeometry`/`CapsuleGeometry`。
  - 材质加顶底区分（金属甲 `metalness: 0.65, roughness: 0.32`，布料/皮毛 `roughness: 0.82`），开启 `castShadow = true`。
  - 通过子骨骼节点 `rotation`/`position` 驱动待机呼吸、迈步摆臂、攻击挥砍与受击后仰。

---

## 3. 策划与节奏（Design, Core Loop & Balance）

- **3–15–60 体验法则**：进局 **3 秒**凭画面懂目标；**15 秒**打出第一次爽快正反馈（首杀/连击/掉落）；**60 秒**完成至少一次有感成长抉择。
- **锯齿波次曲线（Sawtooth Pacing）**：`热身(弱敌熟悉操作) → 爬坡(混编新敌) → 喘息发奖(3~5s 升级/回血) → 旗帜高潮(精英/Boss)`；禁止第 1 波直接最高压或全程平直刷怪。
- **有意义的 Build 抉择**：升级/卡牌/词条必须带来**机制变化或联动协同**（穿透、分裂、连锁闪电、暴击触发冰环、风险-回报双刃词条），禁止全堆乏味的 `+5% 攻击`。
- **黄金数值核验**：普通怪 TTK `0.5–2.5s`、玩家抗击打 `4–12` 次、穿场耗时 `8–20s`；数值复杂时可跑 `node .agents/skills/hgame/scripts/sim-balance.mjs --config <balance.json>`。

---

## 4. 零外部资产音效与动态配乐（Procedural Audio）

直接使用 `app.services.audio.playSynth(preset, opts)`（已做 `-14 dB` 响度校准，**24 个 0-KB 预设**，无需任何外部 `.mp3`）：
- **战斗与打击**：`hit`、`crit`、`slash`、`shoot`、`laser`、`explosion`、`block`、`hurt`、`cast`
- **动作与移动**：`jump`、`dash`、`step`
- **正反馈与经济**：`pickup`、`coin`、`powerup`、`comboStep`（传 `step: comboCount` 自动半音升调！）、`retroOneUp`、`retroClear`
- **UI 与状态**：`click`、`card`、`microTick`、`textBlip`、`heartbeat`、`defeat`

**听感升级 3 技巧**：
1. **防听觉疲劳**：高频触发音效必加 `pitchJitter: 0.08–0.14`；连续命中用 `comboStep` 逐级升调。
2. **多层叠音出厚度**：重击/暴击不要只播一声——主撞击 `hit` + 叠加 `crit`（或 `slash`）+ 击杀延迟 `40ms` 补 `coin` / `explosion`（低音量）。
3. **自适应程序化 BGM**：用 `audio.createBgm('adventure' | 'dungeon' | 'cyber' | 'boss' | 'chill' | 'victory')`；按在场敌数/低血量/Boss 战动态调用 `bgm.setIntensity(0.25..1.0)` 推动情绪起伏。

---

## 5. 零外部资产地编与打光（Level Staging）

- **视觉三层纵深**：
  - **2D**：远景渐变/星尘/轮廓层（慢速视差） → 中景地表网格/纹理地砖 + 掩体/地形机关 + 场地边界发光墙 → 前景漂浮微尘/光晕/暗角。
  - **3D**：`createProceduralSky3D` 天空 + `createHeightfieldTerrain3D` 岛屿/缓坡起伏或 `modular-level` 地编 + 边界围栏/山岩收口（不露虚空断崖）+ 环境雾效。
- **战术空间法则**：
  - 出生点安全缓冲（首个敌人接触 `>= 2.5s`，严禁贴脸刷怪）。
  - 战场至少保留 **2 条绕行通道**，掩体/柱子/高危区/地标占场地 `15–25%`（既不空旷死板也不卡死寻路）。
  - 地图中心或目标点放明确**视觉地标**（祭坛/水晶/发光门/高塔）。
- **3D 光影三要素**：主方向光斜向打影（`castShadow`）+ 冷暖双色 `HemisphereLight` 压出阴影层次 + 关键地标/灯笼/水晶配局部暖/冷点光与轻度雾效。关卡数据可用 `npm run check:level -- --level <level.json>` 验连通与节奏。

---

## 6. 零外部资产三段式特效（Procedural VFX & Juice）

使用 `createVfxSystem`（`vendor/hgame/vfx/index.js`，PixiJS 项目配合 `JuiceSystem`），**内置 `createProceduralVfxAtlas`（11 种 0-KB 程序化贴图：`glow`/`spark`/`ring`/`wave`/`smoke`/`shard`/`rune_ring`/`trail`/`fireball_flipbook`/`shield_hex`/`snowflake`）与 7 种内置几何体（`sphere`/`hemisphere`/`ring`/`disc`/`cone`/`cylinder`/`crystal`）**，零外部贴图即可做出商业感三段式特效：

1. **蓄力/预警段（Anticipation）**：`vfx.spawnTelegraph({ shape: 'circle'|'sector'|'line', duration, ... })` + 聚拢粒子 + `audio.playSynth('cast')`。
2. **爆发命中段（Impact）**：同时叠加 4 层反馈：
   - 形态主体：`vfx.slashArc(...)` / `vfx.lightningBolt(...)` / `vfx.playEffect(recipe)`（`ring` 扩散冲击波 + `glow` 瞬时强光）
   - 碎屑飞溅：`vfx.burstParticles({ count: 14, shape: VFX_SHAPE.HIT_SPARK, ... })` + 伤害跳字 `vfx.popupNumber({ value, isCrit })`
   - 受击反馈：敌体闪白（`_white` 帧 / `CROWD_STATUS.FLASH_92`）+ 顿帧 `30–50ms` + 轻震屏 `trauma 0.25–0.45` + 屏幕微脉冲 `vfx.screenPulse(...)`
   - 同步音效：`hit`/`crit` + `pitchJitter`
3. **余韵消散段（Decay）**：`smoke` 慢速上升淡出 + 余烬火星重力下落 + 地面短暂灼痕/光环衰减。

---

## 7. 交付前实机自审 5 问（必看截图！）

跑完 `npm run accept:webasset` 后，**必须亲自读取 `build/acceptance/desktop.png` 与 `mobile.png`** 逐项自检，任一项不达标立刻迭代：
1. **辨识度**：不看文字，1 秒内能否分清玩家、敌人、子弹/危险区与可交互物体？
2. **美术层次**：有没有前景/中景/背景层次和光影明暗？是否彻底消灭了“单色圆圈打方块”的 Demo 感？
3. **画面完整**：有没有穿帮、截断、重叠、空白死角或纯黑虚空？
4. **爽感闭环**：操作、命中、击杀、升级、结算是否都有对应的视觉+音效+动效反馈？
5. **耐玩度**：30 秒实机游玩有没有节奏起伏和想再开一局的冲动？
