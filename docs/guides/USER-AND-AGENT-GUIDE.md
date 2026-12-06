# HGame 1.0.0 Engine Quick Index

> 纯 AI-Native 游戏开发索引：查能力先跑 `npm run api`，按需加载下方系统卡，勿盲扫底层源码。完整造游规范见 `.agents/skills/hgame/SKILL.md` 与 `docs/hgame/AGENTS.md`。

## 1. Lookup First (Zero Blind Scan)

```powershell
npm run api -- --map             # 需求 -> 模块 -> 关键 API 路由表
npm run api -- --recipe 2d       # 最小可运行接线: 2d | horde | 3d | ui | kit | network（单游戏内可用 current）
npm run api -- <keyword>         # 按关键词查函数签名与参数
npm run api -- --module post2d   # 查单个模块全部导出
```

## 2. Project Creation Matrix (`scripts/create-game.mjs`)

| Game Type | Command (from HGame root; basename must be ASCII slug `[A-Za-z0-9_-]`) |
|---|---|
| **常规 2D（默认 PixiJS v8）** | `node scripts/create-game.mjs "<dir>" --preset 2d --name "Title"`（改代码后 `npm run build:pixi`；切勿混入 legacy WebGL2D/Canvas2D） |
| **2D 万级同屏 / 弹幕** | `node scripts/create-game.mjs "<dir>" --preset horde --name "Horde"`（仅 10k+ GPU 实例化或 2D 光照后处理加 `--renderer webgl2d`） |
| **3D 动作 / 竞技场 / 策略** | `node scripts/create-game.mjs "<dir>" --preset 3d --name "3D"`（无需物理加 `--physics none`；光影与雾效在 `src/presentation.json`） |
| **卡牌 / 回合 / 叙事 / UI** | `node scripts/create-game.mjs "<dir>" --profile ui --with audio,save --name "Title"`（`tickHz: 0`，事件驱动） |
| **5 支柱速启原型（可选）** | `node scripts/create-game.mjs "<dir>" --archetype <action-2d\|horde-2d\|arena-3d\|card-ui> --theme <scifi\|arcane\|arcade\|cyber\|cozy\|ink> --name "Title"` |

- 加 `--bare` 生成极简空入口；加 `--dry-run` 仅预览配置不落盘。

## 3. System Cards (按需查阅，勿一次全读)

| ID | Capability | Card |
|---|---|---|
| 01 | Core lifecycle, `renderAlpha`, `hitStop`, GameplayTags, `sim/` RNG/checksum | [systems/01-core-lifecycle-tags.md](systems/01-core-lifecycle-tags.md) |
| 02 | Tweens & `SpringDamper1D/2D/3D` | [systems/02-tween-spring.md](systems/02-tween-spring.md) |
| 03 | 2D Sprites, dynamic `groundShadow`, `SpriteSheet`, `TileMap` A* | [systems/03-sprite-2d-pathfinding.md](systems/03-sprite-2d-pathfinding.md) |
| 04 | 2D 5k–150k+ Swarms (`webgl2d`, `SpriteCrowd2D`, `swarm-ecs`, `gpu-swarm-webgl2`) | [systems/04-horde-2d.md](systems/04-horde-2d.md) |
| 05 | 3D `ueFilmic`, `sky3d`, `MegaLights3D`, `IrradianceProbeVolume3D` | [systems/05-render-3d-megalights.md](systems/05-render-3d-megalights.md) |
| 06 | 3D Post Stack, SSGI/SSR, Culling, GPU Instancing, `SpringArm3D` | [systems/06-post-culling-camera-3d.md](systems/06-post-culling-camera-3d.md) |
| 07 | 3D GLB Rigged Models, Bone-VAT Crowds, World-Aligned PBR, Open World | [systems/07-model-vat-open-world.md](systems/07-model-vat-open-world.md) |
| 08 | Unified Quality Tiers (`low` / `medium` / `high` / `ultra`) | [systems/08-quality-tiers.md](systems/08-quality-tiers.md) |
| 09 | Touch-First, Arcade P1 (`WASD+JKL UIO`) / P2 (`Arrows+123456`) & Split-Screen | [systems/09-touch-arcade-splitscreen.md](systems/09-touch-arcade-splitscreen.md) |
| 10 | Commercial Red Dot Tree (Trie + DAG + DOM Binder) | [systems/10-red-dot.md](systems/10-red-dot.md) |
| 11 | 2D Art Slicing, Spatial `HRTF` Audio & Multi-Variant Cues | [systems/11-art-audio-pipeline.md](systems/11-art-audio-pipeline.md) |
| 12 | Deterministic Rapier 2D/3D, `createWorkerPhysicsWorld`, `createTraceRecorder` & Multiplayer | [systems/12-physics-trace-network.md](systems/12-physics-trace-network.md) |
| 13 | AI Decision Kernel (`createStateMachine` HFSM, `createBehaviorTree`, `createNavMesh3D`) | [systems/13-ai-fsm-bt-navmesh.md](systems/13-ai-fsm-bt-navmesh.md) |
| 14 | 2D Atmospheric Lighting/Bloom (`post2d`), 3D Terrain (`terrain3d`) & 17 Props | [systems/14-post2d-terrain3d-props.md](systems/14-post2d-terrain3d-props.md) |
| 15 | Commercial UI Kit (`PanelStack`, `VirtualList`, `i18n`) & `createVersionedStore` | [systems/15-ui-kit-i18n-versioned-save.md](systems/15-ui-kit-i18n-versioned-save.md) |
| 16 | 0-KB Synth SFX (`playSynth`) & Adaptive BGM Sequencer (`createBgm`) | [systems/16-procedural-bgm.md](systems/16-procedural-bgm.md) |
| 17 | Attributes, Status Effects, Skills & Cooldowns (`GameplayComponent`, `createGameplayActor`) | [systems/17-gameplay.md](systems/17-gameplay.md) |
| 18 | Branching Dialogue & Quest Progression (`createStoryRunner`, `createQuestLog`) | [systems/18-story-and-quests.md](systems/18-story-and-quests.md) |
| 19 | Inventory, Equipment & Reward Admission (`createInventory`) | [systems/19-inventory-and-equipment.md](systems/19-inventory-and-equipment.md) |
| 20 | Weighted Loot & Crafting (`createLootSystem`, `createCraftingBook`) | [systems/20-loot-and-crafting.md](systems/20-loot-and-crafting.md) |
| 21 | Skill timing with animation, sound and effect cues (`AbilityDefinition.timeline`) | [systems/21-ability-timelines.md](systems/21-ability-timelines.md) |
| 22 | Staged Encounters, Spawn Waves & Checkpoints (`EncounterComponent`) | [systems/22-encounters.md](systems/22-encounters.md) |
| 23 | Prefab Placement, Spawn Points & Trigger Volumes (`mountLevel`) | [systems/23-level-assembly.md](systems/23-level-assembly.md) |
| 24 | Level Preload, Scene Switching & Resource Ownership (`createLevelFlow`) | [systems/24-level-flow.md](systems/24-level-flow.md) |
| 25 | 5-Pillar Universal Game Kit (`blueprint`, `art-themes`, `audio-director`, `game-session`, `game-shell-dom`) | [systems/25-universal-game-kit.md](systems/25-universal-game-kit.md) |

## 4. Deep-Dive Guides (On Demand)

- 2D PixiJS 指南：[PIXI2D-STARTER.md](PIXI2D-STARTER.md) · 资产目录：[ASSET-CATALOG.md](ASSET-CATALOG.md)
- 美术与音频产线：[ASSET-AND-AUDIO-PIPELINE.md](ASSET-AND-AUDIO-PIPELINE.md) · VFX 管线：[VFX-PIPELINE.md](VFX-PIPELINE.md)
- 自动化验收与真机自测：[AI-VERIFICATION.md](AI-VERIFICATION.md) · 平台打包：[MINIGAME-PACKAGING.md](MINIGAME-PACKAGING.md)
