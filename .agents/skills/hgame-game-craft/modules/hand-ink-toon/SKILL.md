---
name: hgame-hand-ink-toon
description: Use when creating or upgrading a Three.js/WebGL2 3D web game, selecting a default 3D cartoon art style, or working on cel-shaded materials, hand-drawn ink outlines, shadows, procedural skies, or cartoon character motion in a browser game.
---

# GameHub 手绘卡通 3D（V1.1）

## 适用与默认

用户已认可这套视觉方案。**之后新建 3D 网页游戏且没有明确要求其他美术风格时，默认考虑并复用本 Skill**。已存在的项目必须先确认引擎和渲染管线；明确要求写实、像素风或其他美术风格时不强制覆盖。非 Three.js 的引擎（Babylon.js / Unity WebGL 等）先判断适配成本，不得直接声称这套 Three.js 模块可运行。

本模块属于 `hgame-game-craft`，位于 `$HOME\Desktop\HGame\.agents\skills\hgame-game-craft\modules\hand-ink-toon\`，用于 HGame `--preset 3d`（Three.js）项目。

## 硬约束

- 适用于 **Three.js WebGL2**。当前对齐 Three.js `0.187.0`，其他版本必须先运行浏览器回归。
- 视觉层只读游戏模拟状态，不得因缩放、倾斜、阴影改变碰撞体、寻路、技能时序、输入或联机同步。
- 默认复用 `runtime/` 里的独立模块；不得依赖外部私有项目路径，也不得复制私有研究资源中的纹理、Draco 模型和音频。
- 如项目已有材质系统，先做小场景 A/B，再迁移。保留开关/回滚途径，不一次性删除原渲染器。
- 遵守目标项目 AGENTS.md、既有脚本加载顺序、版本和测试规则。

## 一次性接入

```powershell
# 在任意 Three.js 3D 游戏项目中（绝对路径也可）：
node "$HOME\Desktop\HGame\.agents\skills\hgame-game-craft\modules\hand-ink-toon\scripts\install.mjs" "."
# 如尚未安装与本 Skill 兼容的 Three.js：
npm install three@0.187.0
```

安装脚本把独立运行模块复制到项目 `src/visual/gamehub-hand-ink-toon/`。默认**不覆盖已有文件**；若明确要求更新可追加 `--force`。不会改动现有 `package.json`、代码、原有 Shader 或资源。运行时不访问 GameHub 路径。

完整代码接入、光照与性能建议见 [references/integration.md](references/integration.md)。核心入口：

```js
import { HandInkPipeline } from './src/visual/gamehub-hand-ink-toon/HandInkPipeline.js';
const visuals = new HandInkPipeline({ renderer, scene, camera, withSky: true, withLighting: true });
mesh.material = visuals.toon('#89b87a', { shadowMode: 'soft' });
// 游戏中：visuals.render(elapsedSeconds);  resize 时：visuals.resize(width, height);
```

### 渲染技术参数（默认）

| 项目 | GameHub V1.1 默认值 |
|---|---|
| 双色 Toon 阴影 | 柔和阈值 `0.20–0.40`；硬阈值 `0.10–0.15` |
| 阴影色彩 | HSV 色相 `-0.02`，明度系数 `0.5` |
| 手绘墨线 | `#10100f`，强度 `0.95`，宽度 `1.5` |
| 描边技术 | 深度 + 法线 + 表面 ID + 世界坐标断笔 |
| 太阳光 | 强度 `3.5`，位置 `(90,120,80)` |
| 补光 | 半球光 `0.22`；阴影贴图 `2048²` |
| 天空 | 512² 程序云噪声，速度 `0.65`，阈值 `0.27` |
| LUT / 氛围 | 默认关闭；最大设备像素比建议 `1.75` |

## 角色活力与缩放 Tween

`runtime/characterMotion.js` 可选：`getCharacterMotionTarget(actor, time)` 和 `tweenCharacterMotion(previous, target, deltaSeconds)` 提供待机呼吸、移动弹跳、投射压缩和冲刺拉伸。把结果**只应用到角色视觉子节点**（`body.scale` / `body.position.y` / `body.rotation`），绝不缩放根碰撞体、寻路坐标或整个物理场景。只需 `actor.vx/vy`、`actor.dashTime`、`actor.throwFlash` 和 `time`；非飞镖游戏可自行映射技能动画信号。

**默认采用克制幅度**：普通移动时各轴缩放变化尽量控制在 ±2%，上下弹跳不超过约 `0.05` 世界单位，倾斜不超过约 `0.04 rad`；冲刺/投掷的短时 squash & stretch 尽量不超过 ±5%。只有用户明确要求夸张卡通弹性时才提高幅度。始终保证动画不会让角色看起来像橡皮球。

## 验收清单

1. GameHub V1.1 / 原生卡通 A/B 至少各截图一张；角色正面、侧面和障碍物边缘都应可辨认。
2. 确认 WebGL2、Shader 无编译错误、页面无控制台异常、截图不全黑。
3. 改变分辨率/设备像素比，确认墨线宽度、天空噪声和光影没有异常。
4. 移动端模拟和实际设备（有条件时），检查 GPU 开销与性能；可用 `withSky:false`、`withLighting:false` 或 `setEnabled(false)` 降级。
5. 角色缩放 Tween 要验证不影响真实命中判定、碰撞、速度和联机确定性。

**仅把模块复制到目录不算迁移完成**：必须在目标游戏内用真实浏览器验证。
