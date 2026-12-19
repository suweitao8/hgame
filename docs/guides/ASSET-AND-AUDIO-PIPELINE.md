# HGame 2D Art & Audio Asset Pipeline Guide

This guide documents HGame's editor-free, AI-first asset workflows for 2D grid sprites, dynamic ground shadows, spatial audio, and multi-variant sound effects.

## 1. 2D Art Grid Batching & Dynamic Ground Shadows

> **Image Generation Policy:** Generate all 2D art, character concepts, turnaround sheets, and sprite grids using the active LLM/Agent host's built-in image generation tool (e.g., Codex `imagegen`, Antigravity `image-generator`). **Do not use local ComfyUI workflows for 2D image generation** — local ComfyUI is reserved strictly for 3D mesh generation from approved images.

### Generation Tiers
Generate square (`1:1`) images with a **pure white `#FFFFFF` background (`--bg white`, recommended default to eliminate green spill on character soles/edges)**, or transparent alpha / `#00FF00` green chroma-key, and **zero ground shadow** in the prompt so shadows are not baked into tilt/bounce animations:

| Grid Tier | Script Option | Max Export Size | Typical Assets |
|---|---|---|---|
| `3x3` (9-cell) | `--grid 3` | `341 px` | UI icons, cards, relics, small minions |
| `2x2` (4-cell) | `--grid 2` | `512 px` | Playable heroes, NPCs, medium/large enemies |
| `1x1` (Single) | `--grid 1` | `768 px` (actors) / `1280 px` (backgrounds) | Giant bosses, stage/combat backgrounds |

### Automated Batch Processing (`scripts/process-assets.mjs`)

```bash
npm run process:assets -- --input raw-sheet.png --grid 3 --bg white --mode actor --out-dir assets/actors --names hero,slime,bat
```

What the pipeline performs (zero native dependencies, pure Node `node:zlib` PNG codec):
1. Uniformly splits `1x1`, `2x2`, or `3x3` cells row-major.
2. Removes backgrounds cleanly (`transparent` noise threshold, `green` `#00FF00` chroma-key + edge despill preserving interior greens, or `white` corner/perimeter BFS flood-fill preserving dark-outlined interior white eye highlights).
3. Strips faint dark sole fringes in `'actor'` mode, tight-crops empty padding, downscales with premultiplied bilinear filtering to respect the tier cap without upscaling, and leaves actor sprites shadow-free by default (`--bake-shadow` opts in to static baking).

### Runtime Dynamic Ground Shadows & Grid Sheets

Enable `groundShadow: true` (or `{ widthRatio, heightRatio, alpha, tuckRatio, jumpScale }`) on `Sprite2D` inside `createCanvas2DAdapter`:

- The shadow is drawn at the character's rest foot plane **before** `sprite.offsetY`, `sprite.rotation`, and `hitFlash` run.
- Tilting during a run wobble does not tilt the shadow off the floor; jumping (`offsetY < 0`) shrinks and softens the shadow; `hitFlash` flashes only the character silhouette, never the ground shadow.
- Load packed grid sheets at runtime via `SpriteSheet.fromGrid(image, { columns: 3, rows: 3, inset: 1 })`.

## 2. Audio Format, Spatialization & Multi-Variant Cues

### Format Decision: Preprocessed `.mp3` vs `.ogg`
Web HTML5 games built with HGame standardize on preprocessed **`.mp3`** (mono for SFX / stereo for BGM) rather than `.ogg`-only assets:
- `.mp3` decodes across 100% of desktop browsers, Android, iOS Safari, and embedded `WKWebView` environments (many Apple WebKit versions lack native Ogg Vorbis support).
- Converting downloaded website MP3s to OGG adds lossy re-encoding artifacts without fixing loop/latency issues on its own.
- Instead, HGame fixes MP3 encoder-padding delay and loop seams cleanly:
  1. `scripts/process-audio.mjs` measures decoded PCM samples, rejects outlier-duration/silent takes from a 4-candidate generation batch, keeps the 2-4 most consistent variants, trims leading/trailing silence, aligns loudness to the group median, clamps outlier tails cleanly, and outputs mono (`24 kHz`, `96 kbps`) SFX or stereo (`44.1 kHz`, `128 kbps`) BGM `.mp3` files.
  2. At runtime, `analyzeAudioBuffer()` inspects decoded `AudioBuffer` PCM data so `play()` skips leading silence padding on one-shots and binds `source.loopStart` / `source.loopEnd` inside the active waveform for gapless loops.

### Batch Audio Curation (`scripts/process-audio.mjs`)

Requires `ffmpeg` on `PATH`:

```bash
npm run process:audio -- --cue rifle_shot --inputs take1.mp3,take2.mp3,take3.mp3,take4.mp3 --out-dir assets/audio/sfx
```

### Music Duration & No-Slicing Rule (`--only-music`)

- **No Musical Slicing / Only Trim Leading & Trailing Silence**: Never slice, crop, or truncate musical content out of a song (including trying to extract short stingers from full-length tracks). Only leading and trailing dead-silence gaps may be trimmed (`SILENCE_TRIM` / head-tail `-45 dB` trim).
- **Mini-Game BGM Duration Budget (`60s – 120s`)**: Target **60s – 120s** complete tracks for BGM (soft warning threshold `> 125s` in `music_report.json`). If a generator outputs a >120s track, **regenerate** rather than slicing it short.
- **Short Stingers**: Author short 1–4s stingers via dedicated short-SFX / musical stinger / procedural synth channels (`universal/stinger/stinger_<name>.wav`) instead of cutting them out of full BGM tracks.

### 2.1 固定音频制作、缺口增补与 WebAsset 共享回流 SOP（所有 HGame 游戏必遵）

任何 HGame 游戏在开发过程中发现音乐、音效或角色配音缺口时，**禁止只在单个游戏目录私自生成后就结束**，必须按以下 4 步回流 WebAsset 公共音频库以便后续所有游戏复用：

1. **Step 1 — 先查站内现有库与 `synth.js`（零重复制作）**：
   - 先检索 `webasset/hgame-assets-cn/built/audio/{cue_table,streams_table,music_table}.json`（或在 `http://127.0.0.1:4174/#audio` 与 `#music` 搜索）及 `assets/runtime/platform/audio/synth.js`（16 个 0 KB 动态预设）。只有确认缺失对应题材/质感时才新生成。
2. **Step 2 — 按 4 条独立产线分流制作与目录落点**：
   - **产线 1（`60s–120s` 完整 BGM）**：使用音乐生成站（如 Flow Music），严禁正文裁剪；通用题材落入 `webasset/hgame-assets-cn/raw/audio_ai_staging/universal/bgm/bgm_<category>_<name>_<bpm>bpm.wav`（仅单游戏专属 IP 曲可落入 `games/<slug>/bgm/`）。
   - **产线 2（短音效 / 天气生态 Loop / 1–4s 旋律 Stinger）**：使用 ElevenLabs Sound Effects，**必须关闭 Auto 模式并手动锁定精确时长**（短 SFX `0.5s–2.0s`、无缝环境 Loop 开启 `Loop` 并取 `>= 4.0s` 如 `4.2s`、短 Stinger `1.1s–2.0s` 闭合和弦）；高频动作 4 选 3，强信号 UI / 长 Loop / 短 Stinger 4 选 1。SFX 落入 `universal/sfx/<cueName>/<cueName>_01..03.wav`（`< 4s` 进 `cue_table.json`，`>= 4s` 自动进 `streams_table.json`），短 Stinger 落入 `universal/stinger/stinger_<name>.wav`。
   - **产线 3（角色气声、战斗短呼与中文台词配音）**：固定使用 Google AI Studio 的 **`Gemini 3.8 Flash TTS`**（`gemini-3.8-flash-tts`，流程见 `.agents/skills/aistudio-drama-tts/SKILL.md`；持续的表演提示写 Style，句内用官方语音标签），经 ffmpeg 去首尾 `-42 dB` 静音后统一落入 `universal/sfx/<voice_cue>/`（单游戏剧情长台词可归游戏目录，通用战斗/情绪拟音一律进 `universal/sfx/`）。禁止本地语音合成。
   - **产线 4（零体积动态音）**：需随参数实时变调的波形/连击音阶/对话滚屏直接沉淀入 `assets/runtime/platform/audio/synth.js`。
3. **Step 3 — 统一过管线与告警归零**：
   ```bash
   # 仅增量重建音乐与 Stinger 表（music_table.json + music_report.json）
   node scripts/process-audio.mjs --only-music

   # 全量重建 SFX / Streams / Music 表并自动执行 cueSpreadAlerts 组内 RMS 对齐
   node scripts/process-audio.mjs --batch
   ```
   验收红线：`music_report.json` 中 `passed === true && alertCount === 0 && bgmLongWarningCount === 0 && stingerLongWarningCount === 0`；`audio_loudness_report.json` 中 `clippingAlertCount === 0 && cueSpreadAlertCount === 0 && boostCapWarningCount === 0`。
4. **Step 4 — 同步登记与 WebAsset 实机复用验证**：
   - 运行 `npm run assets:db -- sync` 更新资产索引，并确认 `http://127.0.0.1:4174/assets/cn/audio/{cue_table,streams_table,music_table}.json` 及新增 `.mp3` 返回 `HTTP 200`，游戏侧直接通过 WebAsset URL / `cueName` 引用复用。

### Runtime 3D/2D Spatial Audio & Anti-Repetition Cues

```js
// Sync Web Audio listener from Three.js camera or Camera2D every frame
audio.updateListenerFromCamera(camera);

// Register 2-4 curated variants (loudness normalized, outlier tails aligned, zero back-to-back repeats)
audio.registerCue('rifle_shot', [buf1, buf2, buf3], {
  bus: 'spatial',
  pitchJitter: 0.02,
  gainJitter: 0.04,
  maxConcurrent: 4,
});

// 3D HRTF left/right ear binaural playback with distance attenuation
const handle = await audio.playCue('rifle_shot', {
  position: { x: -6, y: 1.5, z: -4 }, // left ear
  refDistance: 2,
});
handle?.setPosition({ x: 6, y: 1.5, z: -4 }); // moves smoothly to right ear

// 2D survivor/platformer stereo panning + distance falloff
await audio.playCue('hit_sfx', {
  position2D: { x: enemy.x, y: enemy.y },
  panRange: 480,
});
```

Master output passes through a built-in `DynamicsCompressorNode` (`threshold: -10 dB`, `ratio: 6:1`) across `sfx`, `spatial`, `music`, and `ambience` buses, preventing clipping even during dense multi-enemy combat.

## 3. Zero-Asset Procedural Audio (`playSynth` & `createBgm`)

When a game ships without external `.mp3` audio packs, use HGame's built-in WebAudio synthesizers directly on `app.services.audio`:

```js
audio.playSynth('hit', { volume: 0.75, pitchJitter: 0.08 }); // 10 presets: hit|slash|shoot|explosion|pickup|powerup|click|hurt|laser|jump
const bgm = audio.createBgm({ mood: 'dungeon', intensity: 0.4 }); // 6 moods: dungeon|cyber|boss|chill|adventure|victory
bgm.start();
bgm.setIntensity(0.9);
```

## 4. Local 3D AI Modeling, Pose Normalization & UltraTex PBR (`scripts/process-model3d.mjs`)

HGame connects to a local ComfyUI (`Trellis2-GGUF` + `UltraTex LowVRAM GGUF`) and headless Blender pipeline configured via gitignored `.hgame.local.json` (see `.hgame.local.example.json`) or `HGAME_MODEL3D_DIR` / `HGAME_MODEL3D_COMFY_URL` / `HGAME_MODEL3D_COMFY_DIR` / `HGAME_MODEL3D_BLENDER` env vars.

1. **Preflight check**:
   ```bash
   npm run process:model3d -- doctor
   ```
2. **Image-to-3D GLB (Trellis2-GGUF)** — defaults `--faces 10000` for real-time WebGL budgets, or `--quality high` (`High_Quality_GGUF`, 50 steps + `MeshRefiner` + `SmoothNormals`, default `400000` tris); 2:1 front+side sheets auto-crop the front half via `--panel auto|left|right|full`:
   ```bash
   npm run process:model3d -- generate --input ref.png --faces 10000 --out raw.glb
   npm run process:model3d -- generate --input sheet.png --quality high --out hq_raw.glb
   ```
3. **Orientation Inspection & Blender Pose Normalization** — required before UltraTex `alignment=front` and before game import (`-Y_blender` / `+Z_gltf` forward, `+Z_blender` / `+Y_gltf` up, `min_z = 0` ground origin, ASCII paths only; inspect `qa` first since `High_Quality_GGUF` may already be upright):
   ```bash
   npm run process:model3d -- inspect raw.glb --out-dir qa_6view
   npm run process:model3d -- normalize raw.glb --rx -90 --origin ground --out norm.glb --qa-dir qa_norm
   ```
4. **PBR Re-Texturing (UltraTex LowVRAM GGUF) + Multi-View QA Render** — use `--quality high` (`padding=4`, `steps=6`, `extra_steps=4`, `texture_size=4096`) and `--ref-panel auto|left|right|full` for dual-view sheets:
   ```bash
   npm run process:model3d -- texture --mesh norm.glb --ref ref.png --quality high --out final.glb --pbr-dir pbr --qa-dir qa_utx
   ```


### 4.1 固定低显存角色建模流水线（12GB GPU · 统一 T5 五级 LOD 规范 · 支持十万人同屏）

人形角色建模前先按[写实 CG 四视图](../../.agents/skills/hgame-game-craft/SKILL.md#人形角色写实-cg-四视图)审核正面、朝右前 3/4、朝右正侧与背面，检查局部融合雕刻和独立材质。造型试作与下列运行时 LOD 资产分开验收。

详见全量分级标准 [ASSET-MODEL-LOD-SPEC.md](../rendering/ASSET-MODEL-LOD-SPEC.md)。本规范贯彻**「资产侧唯一标准，运行时动态定档」**：所有角色均按同一套 T5 规范统一生产，不区分主角、NPC 与群集兵种（通过 `bone-vat.js` 的 `priority` 与 `minLod` 在运行时定档）：

| 档位 | `--preset` | 目标四边面 (`--target-quads`) | LOD0 预算上限（4 权重） | LOD1 / LOD2 减面与降权重 | 贴图尺寸 | 适用范围 |
|---|---|---:|---|---|---:|---|
| **T5 全角色统一标准（含绑定 + `Run`）** | `low`（兼容 `t5` / `npc` / `general`） | 2,800 四边面 | **推荐 ≤ 6,000 面 / ≤ 7,500 顶点** | **LOD1**: `1,800–3,000`（默认 `2,400` 面，4w，重展大块 UV + 单张 `256×256` sRGB `Color×AO`）<br>**LOD2**: `1,000–1,400` / `128px`（细节人形）或 `600–900` / `64px`（简模小动物，严格 `2w`，禁 Mipmap + `LinearFilter`）<br>**LOD3/4**: `2 Tris` 公告牌（仅烘 `Run` 序列帧，`18°` 俯仰 + `6px` 扩边，静止锁第 0 帧）+ 点精灵 | 1024×1024 PBR（LOD0） | 全部人形/类人形/小动物角色 |
| **T5 复杂配饰硬上限** | `complex`（兼容 `hero`） | 3,800 四边面 | **硬上限 ≤ 8,000 面 / ≤ 10,000 顶点** | 同上（LOD1 ~2,400 面 / 4w / `256px` 单 Color，LOD2 600–1,400 面 / `2w` / `64–128px` 单 Color） | 1024×1024 PBR（LOD0） | 披风/盔甲等复杂配饰角色 |
| **高模烘焙母版** | `high` | 16,000 四边面 | ≤ 65,535 顶点（16 位索引红线） | — | 2048×2048 PBR | 展示预览 / 法线与颜色烘焙源 |

**实测耗时明细（RTX 4070 12GB，带 `--reserve-vram 4.8`，2026-11-18「丑橘」实测全套 `335.6s` + 自动绑定动画 `~3s` ≈ 5 分 39 秒）**：
1. **单视图 AI 3D 生模**（ComfyUI `TRELLIS.2-4B GGUF Q4_K_M`、`euler` 12步、`max_num_tokens=20480`）：约 **4.2 – 7.5 分钟**（显存余量充足时「丑橘」实测 `251.7s`；桌面/编辑器占显存多时约 7.5 分钟）。
2. **Blender 姿态归一化 `normalize`**：约 **1–2 秒**。
3. **高模四边面重建 + Auto Unwrap + 2K 烘焙 `remesh-bake`**（可选，仅主角或需展示高模时跑）：约 **1 – 2 分钟**。
4. **统一角色低模重拓扑 + UV + 1K PBR 烘焙 + 自动绑定 & 默认 `Run` 动画**：`remesh-bake --preset low --rig-run`（`generate --remesh --low-out` 默认已自动开启 `--rig-run`，加 `--no-rig` 可关闭），合计约 **28–48 秒**（其中自动绑定+`Run` 动画约 **~3 秒**）。
5. **WebAsset 上传 + 多视角与 `Run` 播放检查**：约 **5–10 秒**。
- **单角色全流程总耗时**：**仅出低模（含 UV+贴图+绑定+`Run`）约 5 分钟**（显存偏紧时约 8 分钟）；**高模 + 低模（含绑定+`Run`）全套约 `5.6 分钟`**（显存偏紧时约 `9–10 分钟`）。

**标准固定命令**：
```bash
# 1. 对 WebAsset 已有高模生成/刷新统一 T5 低模并上传（自动内嵌 LOD0..LOD3 + 双路径自动绑定 + Anim58 Run）：
node scripts/process-model3d.mjs character-pack --from-webasset --character-id <id> --low-only --upload --qa-dir .tmp/qa-<id>

# 2. 从图片一条命令出全套（ComfyUI 生模 -> 归一化 -> 高模 + 统一 T5 低模 LOD0..LOD3 + UV + 贴图 + 23(+3) 绑定 + Run）：
node scripts/process-model3d.mjs generate --input <front.png> --out <char_high.glb> \
  --quality high --normalize --origin ground --target-height 1.0 \
  --remesh --low-out <char_low.glb> --preset low

# 3. 对已有高模直接烘焙统一 T5 角色（自动内嵌 LOD0(4w)+LOD1(2w)+LOD2(1w)+紧包LOD3 + 23(+3) 绑定）：
node scripts/process-model3d.mjs remesh-bake --input <norm_high.glb> --out <low.glb> --preset low --rig-run

# 4. 对已有低模单独重绑定 / 补动画（默认自动附带 --rig-engine auto、--lod1-tris 2400、--lod2-tris 1200[小动物自动750/64px]、--lod3-tight）：
node scripts/process-model3d.mjs rig-run --input <low.glb> --out <low_run.glb> --qa-dir <qa_run_dir>

# 5. 对已构建角色 GLB 执行 LOD 0~3 自动化资产质检门禁：
node scripts/verify-character-lods.mjs <low.glb>
```

- **固定 LOD 1~3 重构与 `LOD 3 Run-Only` 规范**：
  - **LOD 1（`1,800–3,000` 面，默认 `2,400`，`4w`）**：经拓扑防护 + `CUSTOM_NORMAL` 平滑法线传递 + 重展大块 UV（头脸面积权重 `1.9×`）后，从 LOD 0 烘焙单张 `256×256` sRGB `Color × mix(1.0, AO, 0.45)`（无 Normal/ORM，开启 Mipmap，运行时采用轻量 `MeshLambertMaterial`）。
  - **LOD 2（`1,000–1,400` / `128px` 或小动物 `600–900` / `64px`，严格 `2w`）**：同上流程但**严格限制 2 骨骼权重**、**关闭 Mipmap**（`generateMipmaps = false` + `LinearFilter`），并写入 `"singleColorOnly": true`、`"colorSize": 64|128`、`"atlasCompatible": true` 供 Mega Atlas 合批。
  - **LOD 3（`2 Tris` 公告牌，`Run-Only` 极省规范）**：默认**只烘焙 1 条 `Run` 动作**（`8×8` `1024×1024`、`18°` 俯仰角、对齐主场景晴昼日光 + `Standard` 单次 Linear→sRGB、单帧独立 `6px` Alpha 扩边）；运行时**凡处于移动/活跃状态一律播放 `Run` 循环，凡静止/待机一律锁定使用 `Run` 第 0 帧**，采用 Unlit `MeshBasicMaterial`（`toneMapped: true`、`alphaTest: 0.45`）确保与 LOD 0 亮度一致且零黑边。
  - **LOD 分级错帧骨骼更新（URO）**：运行时通过 `createLodAnimationScheduler`（`DEFAULT_LOD_ANIMATION_RATES`）按 **`LOD 0: 24Hz` / `LOD 1: 12Hz` / `LOD 2: 6Hz` / `LOD 3: 6Hz`** 黄金比例错帧更新 `AnimationMixer`，中远景角色可削减 75%–88% CPU 骨骼更新开销且无同帧卡顿尖峰。
- **固定双路径自动绑定规范（`--rig-engine auto`）**：
  - **高大成人角色（`z_arm_rel >= 0.685`）**：自动走 Blender **Auto-Rig Pro**（Smart + Pseudo-Voxels + Unreal 23-bone glTF）并对齐姿态后重定向 Anim58 `Run`。**严禁在 `rig-run` / `remesh-bake` 调用 Blender 时传入 `--factory-startup`**（由 `buildBlenderLaunchArgs` 强制守卫，确保 Auto-Rig Pro 与 Auto Unwrap 正常加载）。
  - **小动物 / 短手 Q 版角色（`z_arm_rel < 0.685`）**：自动走原生 **23(+3) 根 UE 骨链**，并应用已定型规则：
    1. **圆润体型脊柱居中**：放宽躯干 Y 过滤至 `0.26 * H`，取 `15%/85%` 分位中点并将 `y_torso` 约束在髋部 `±0.05 * H` 内，避免脊柱前偏贴腹。
    2. **焊接代理权重迁移**：先在无缝焊接代理上做 `ARMATURE_AUTO` 再传回 UV 分裂网格，消除接缝撕裂。
    3. **骨盆起伏与短肢摆幅增强**：骨盆竖直起伏缩放保底 `>= 0.36 * (H / 1.75)`；按躯干宽厚比 `w_mid / H` 给上臂/前臂/手施加外展清肚偏移；对 `upperarm_l/r`、`thigh_l/r`、`calf_l/r` 相对帧均值施加 `1.18x` 摆幅增强。
    4. **斗篷/尾巴独立次级摆动**：检测到身后配饰时生成 `cape_01-03`（父骨骼 `spine_03`）或 `tail_01-03`（父骨骼 `pelvis`），权重严格隔离，不与四肢互抢权重。
  - **Anim58 `Run` 强制要求**：标准角色资产统一通过 `.hgame.local.json` 的 `model3d.runAnimGlb`（即 `WudangSword_Animset__MM_Run_Fwd.glb`）重定向真实跑步动作，**严禁对正式角色传递 `--anim-glb procedural`**（`procedural` 仅作离线无动作源兜底）。
- **低模绑定 QA 核验清单**：
  - 核验输出 JSON：高大成人角色（`z_arm_rel >= 0.685`）必须确认 `rig.engine === "auto_rig_pro"` 且 `rig.bindEngine === "PSEUDO_VOXELS"`。
  - 检查 `--qa-dir` 输出的 `f06/`、`f18/` 多视角图：四肢摆幅饱满、短手不穿腹、脊柱居中、斗篷/尾巴随动自然。
  - 执行 `node scripts/verify-character-lods.mjs <low.glb>` 确认 LOD 0~3 面数、单 Color 贴图、2w/4w 权重与 `2 Tris` LOD3 全绿，随后执行 `npm run assets:db -- sync` 同步资产库。
- ⚠️ **避坑固定规则**：
  - ComfyUI 必须带 `--reserve-vram 4.8` 启动（可写入本地 ComfyUI 启动脚本或 CLI 参数），勿跑 `pipeline_type="512"` 的纹理 GGUF（会产生彩色噪点）。
  - AI 概念图不使用 `--multiview`（非严格正交会导致额头凸起/耳朵撕裂），也不再默认跑 8–10 分钟的 UltraTex 重绘。

## 5. KTX2 Texture Compression & toktx Toolchain (`scripts/lib/toktx.mjs`)

- **toktx is the default encoder**: `scripts/process-assets.mjs --ktx2` and `webasset/hgame-assets-cn/tools/pack-for-game.mjs` both resolve the binary through `scripts/lib/toktx.mjs` — `TOKTX_BIN` env → `toktxPath` in `.hgame.local.json` → PATH. Diffuse/albedo textures encode as ETC1S, normal/roughness/MR data textures as UASTC, always with `--genmipmap`.
- **Fail-closed release gates**:
  - `node scripts/process-assets.mjs --ktx2 --require-toktx` (or `HGAME_REQUIRE_TOKTX=1`) errors out when toktx is missing; without the flag it falls back to the plain container but prints an explicit warning.
  - `node webasset/hgame-assets-cn/tools/pack-for-game.mjs --release` refuses the WebP fallback and requires real compression; the default dev mode keeps the WebP fallback with a warning.
  - `node scripts/package-game.mjs` audits every packaged `.ktx2`: uncompressed payloads or incomplete mip chains fail the package (`--allow-uncompressed-ktx2` opts out for development only).
- **Install (optional, no PATH changes required)**: download a KTX-Software release, unzip anywhere, and point `.hgame.local.json` at it: `"toktxPath": "<path-to>/toktx.exe"`.
- **Verify an artifact**: `inspectKtx2(buffer)` (exported by `scripts/lib/toktx.mjs`) reads the header and reports `vkFormat`, `levelCount`, `compressed`, `fullMipChain`; the release-gate tests (`tests/ktx2-release-gate.test.mjs`) cover the strict/non-strict and audit paths with a stub encoder.

---

## 6. 场景沙盘、原创视觉替换与包体瘦身实战规范

以下规范沉淀自《皇室闯关（BHero）》实机打磨与全量原创改造经验，适用于多章节大厅展示、3D 战斗场景视觉统一及发布瘦身：

### 6.1 大厅章节微缩沙盘构图与展示比例标准
- **多章节沙盘锁定同一透视**：第 1/2/3/N 大关的大厅微缩沙盘必须统一使用**正前方对称 3/4 俯视方石底座视角**（底部石台前沿水平正对镜头、双塔位于后方左右角、中轴河流/瀑布垂直居中贯穿上下双桥）。严禁一关正视角、一关斜 45° 菱形混用，否则会出现视觉尺寸悬殊及 CSS 瀑布/雪花特效错位。
- **展示尺寸与特效对齐**：9:16 移动端舞台中，`.arena-visual-wrap` 推荐设置为 `height: 96%; max-height: 66cqw; max-width: 80cqw`，保证沙盘饱满充盈上部展示区且不挤压下方关卡网格；叠加瀑布/水雾/飘落动画时，`left: 50%; transform: translateX(-50%)` 必须水平居中以严格贴合中轴水流。
- **彩带与镂空背景精确扣底**：纯深蓝/纯白底沙盘在四边 BFS 泛洪去底后，需针对上方彩带/拱门形成的**封闭天空口袋区域**补充色相保护扣底（例如仅对 `B - R >= 24` 的纯深蓝天空像素扣透，保护建筑暗部暖色石墙），再做 `0.75px` 高斯抗锯齿边缘羽化并紧裁留 `4px` 透明边距。

### 6.2 原创零版权 UI、程序化场景纹理与视觉统一
- **纯 CSS 与 Canvas 2D 替代切图和旧版权 UI**：大厅网格/菱格底纹（`linear-gradient` 多层斜纹叠加放射辉光）与 3D 斜切高光按钮全部用纯 CSS 实现（零切图依赖、无畸变）；局内卡牌金属稀有度边框、无缝 3D 河水贴图与 3D 火焰/烟尘粒子直接用 Canvas 2D 运行时生成（`createCanvas` + `CanvasTexture`）。
- **角色「服装—武器—攻击飞弹」色相统一**：程序化 3D 兵种（`procedural-characters`）的衣着主色、手持武器配饰色与远程投射物（`projectiles3d`）及命中光效须保持同色系对应（例如黑皮衣配钛银钢枪、绯红围巾法杖配绯红晶球、紫雷法袍配紫金双环雷球），避免“黑衣拿霓虹绿武器”等色相割裂，并以单元测试校验配色映射不回归。
- **3D 与 2D/UI 分层清理**：当战场单位与建筑已切换为程序化 3D 模型后，移除场景对遗留 2D 纸片立牌贴图和旧 `.glb` 试用模型的构建引用，仅保留真实加载的地形法线/图集（如 `card_normal.jpg`、`page_normal.jpg`、`atlas.webp`、`tower_rubble.png`）。

### 6.3 发布前死资产巡检与单测防回流
- 每次大规模美术重构或打包前，按资产子目录统计体积并核查 `src/` / `index.html` / `style.css` 真实引用；清理废弃 `.glb`、旧 2D 立牌、`assets/vfx/`、删减卡面及冗余 `albedo` 大图，可使包体从 ~87 MB 降至 ~11 MB（低于 50 MB 预算线 `30%` 以内）。
- 在项目单元测试（如 `tests/paper-terrain.test.mjs`）中明确加入 **`!fs.existsSync(legacyPath)`** 与**源码零遗留路径引用**断言，防止后续开发误引旧版/版权/臃肿资源回流。
