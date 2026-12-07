---
name: drama-production
description: WebAsset 漫剧项目管理工作区（#drama）端到端制作管线与标准规范。Use whenever the user asks to 制作漫剧、生成漫剧角色六视图、生成场景空镜参考图、拆解分镜、生成16:9分镜AI首帧、用 Google Flow 生成分镜视频（flow-gen.mjs）、在 ZCode 里用 Codex CLI 生图、配置Google Flow音色、或审计与入库漫剧章节资产（包括操作 webasset/data/drama/* 与 #drama 预览窗口）。
---

# WebAsset 漫剧制作管线（35mm 超写实横屏标准）

面向 `http://127.0.0.1:4174/#drama` 漫剧工作区与 `webasset/data/drama/<slug>/` 的标准化 AI 影视漫剧生产规范。所有高频审计、入库、提示词刷新与校验操作统一通过 [drama-ops.mjs](scripts/drama-ops.mjs) 完成。

> **分镜设计前置必读**：凡涉及分镜拆解、景别规划、对话正反打/越肩镜头（OTS）、180° 轴线、白模机位摆位或首帧构图验收，必须先阅读并严格执行专职技能 [drama-storyboard-design](../drama-storyboard-design/SKILL.md)。
>
> **单章漫剧固化制作流程（2026-12-07 最终拍板，WebAsset 已移除独立「速看」Tab，统一收口于「漫剧」工作台）**：
> 每制作新的一章（如第 21–140 章），严格按以下 6 步闭环执行：
> 1. **原文审读与缺口资产补齐（含角色服装/身份变体主动核查）**：通读 `chapters/<章三位>.md`，优先复用 `scenes.json` / `characters.json` / `props.json` 存量资产；**每章写分镜前必须主动核查主角及核心角色是否发生身份/组织/职级/年龄跃迁**（例如加入新宗门/世家/帮派、晋升高层/教头/长老、脱胎换骨返老还童、或折寿白发衰老），严禁让已加入组织或身居高位的角色长期套用早期粗麻布衣：
>    - **新服装/跨年龄变体**：确认出现新身份服饰时，**必须主动在 `characters.json` 中为该角色新增对应 `variant`**（如 `v_black_instructor` 玄黑武师、`v_qingyun_disciple` 宗门仙袍等），传入该角色基准定妆六视图作 `--ref` 锁脸，用 **Codex CLI** (`codex-imagegen.mjs`) 生成 16:9 深灰影棚新装六视图 → 目视验收 → 写入 `characters.json` 后再写分镜绑定该 `variantId`。
>    - **新场景**：用宿主内置 `image-generator` 生成 16:9 直线透视空镜（无人物/文字水印、严守同国画风）→ 目视验收 → `drama-ops.mjs register-scene` 入库 → 用 `blender -b --factory-startup -P webasset/scripts/render-drama-whitemodel.py -- --project <项目目录> --build-scenes-spec <spec.json> --write` 生成同机位极简 3D 基础白模（`base.blend` / `base.glb` / `view-ref.png` / `plan.png` / `objects.json`）。
>    - **新角色 / 群像**：必须用 **Codex CLI** (`codex-imagegen.mjs`) 生成 16:9 深灰影棚六视图或群像四列图（`view-prompt --form ensemble`）→ 目视验收 → `register-char` 入库并绑定 Flow 官方音色。
> 2. **编写纯旁白分镜与 3D 几何白模 `blocking`（`storyboards/<章三位>.json`）**：
>    - **100% 纯旁白与统一定量体量规范（严禁随机缩水成速看梗概）**：全章所有镜头与 `lines[]` 统一为 `audioType: "narration"`、`speaker: "旁白"`，采用第三人称影视解说风，**按原著字数严格分档定标**（`audit` 的 `narrationStandard.pass` 自动门禁校验）：
>      - 原著 `< 4500` 字：**`10–12` 镜**，总旁白 **`550–750` 字**（约 `32–42` 句）；
>      - 原著 `4500–7500` 字：**`12–14` 镜**，总旁白 **`650–850` 字**（约 `38–48` 句）；
>      - 原著 `> 7500` 字 / 卷终高潮章：**`14–16` 镜**，总旁白 **`750–950` 字**（约 `44–56` 句）；
>      - **全项目绝对下限**：单章不得少于 **`10` 镜**、总旁白不得少于 **`600` 字**（原著不足 2500 字除外）。
>    - **单镜旁白结构与标点铁律**：每镜 `lines[]` 固定 **`3–5` 条短句**（优先 `4` 句，单镜约 `55–85` 字），**单句严格 `<= 21` 字**，完整保留原著起承转合、心理转折与核心细节；禁用 `「」『』……——` 与行尾逗号，严守 `glossary.json` 统一译名（绝不带入原文机翻变体）。
>    - **景别配比与白模 `blocking`**：建立类 `25%–40%` / 叙事主力 `45%–60%` / 特写点睛 `10%–20%`，每镜内嵌 `blocking` 几何体块摆位与高对比色块（`cyan`/`yellow`/`green`/`purple`/`orange`/`rose`/`red`，同镜不撞色），`visual` 末尾写一次 `【白模指定：...】`。
> 3. **渲染白模与脚本门禁**：执行 `blender -b --factory-startup -P webasset/scripts/render-drama-whitemodel.py -- --project <项目目录> --chapter <n> --write` → `refresh-prompts` → `audit` / `check-framing`（确保 `narrationStandard.pass === true`、`framing.issueCount === 0`、`whiteModelColorCollisions === []`、`missingColorMapInVisual === []`）并目视复核白模构图。
> 4. **Codex CLI 按场链式生成 16:9 写实首帧**：严格使用 **Codex CLI**，跨场并行、同场串行链式延续参考（首镜传白模+场景空镜+角色定妆；后续近/中景改传白模+本场基准首帧+角色定妆，严禁重传宽全景空镜防人数跳变；超出 5 张参考图时用 `ffmpeg vstack` 自动拼图），全部裁切为标准 `1280×720` JPG。
> 5. **质检、调色与入库收官**：拼接联络表（`contact-sheet`）逐镜目视审查人脸、人数、动作与连戏（发现穿帮/多余人物立即裁剪单人参考图重出）→ `register-shot --keyframe` 入库 → `grade-frames` DI 调色对齐 → `check-comic`（`ok: true, missing: 0`）→ 同步 `chapters.json`（`status: "storyboarded"`, `shotCount`）。
> 6. **统一旁白语音合成与预览发布（批量后置或单章即刻）**：画面批量完工后，统一对全章纯旁白 `lines[]` 进行语音合成并执行 `render-preview.py` + `publish-preview.mjs` 发布可播预览。
>
> **第 2 章实测固化闭环（默认标准，每章必遵）**：
> 1. **分镜与白模（先定场、再居中近景、无因不动）**：每场仅用 **1 镜全景定场**锁定所有在场角色的固定世界坐标 `at` 与朝向 `yaw`；后续镜头默认原样继承（`Δat=0, Δyaw=0`），**仅当本镜旁白或台词明确给出位移/转身原因时才允许移动演员**，调整构图一律移动相机。凡单人对白镜必须切入 **45–65mm 浅景深近景/过肩近景**并让**说话人居中主位**；所有长台词按语义拆入 `lines[]`（每行 `<= 21` 字）。
> 2. **白模与首帧双端审查（严禁孤立单张验收）**：白模须跑通 `white-model.mjs stage --register --guides` 与 `audit-chapter --strict`（`flaggedShots === 0`）并**逐镜放大目视复核朝向/遮挡/视角**；近景/反打首帧**严禁再传入同一张宽全景场景底图**（改以本场基准镜/定场镜作光照材质参考，防止同远景反复套图导致人数 7→2→5 跳变或角色闪现）；首帧生成后必须**按场整排连看**核对空间方位、服装、视线与白模 1:1 对齐，并跑通 `check-framing`（`issueCount === 0`）与 `check-comic`（`ok: true`）。
> 3. **静默配音与预览发布（支持先图后音批量模式）**：统一用 Playwright CDP `aistudio-tts.mjs --group --concurrency 2` 静默生成 WAV（多 Chrome Profile 账号支持 `--target-id <tabId> --fresh-dialog` 直连指定账号标签页；支持单场先行 `publish-preview.mjs --scene SC01` 在 WebAsset 试看，整章完成后用 `render-preview.py` + `publish-preview.mjs` 正式发布并实机验证 `voicePreview.upToDate === true`）。若用户要求**先批量出多章图片、后续统一（如 Colab）批量合成语音**，则每章完成「分镜过 `check-framing`/`check-voices` → 白模过 `audit-chapter --strict` 且目视核查（注意 `white-model.mjs` 朝向基准：`yaw: -90` 正面朝机位 `-Y`、`-60` 右前 3/4、`-125` 左前 3/4）→ 首帧逐张目视审查入库过 `check-comic` → 同步 `chapters.json`」，确保 `lines[]` 严格使用 `{ audioType, speaker, dialogue }`、`sceneStateId` 严格写为 `LOC_XX:s_...`，方便后续一键批量配音。

## 一、核心制作铁律（已实测踩坑沉淀）

1. **统一画风与三类画幅规范（全横屏）**
   - **画风**：35mm 电影级超写实真人影视摄影质感（真实皮肤毛孔、毛发、布料肌理与自然电影布光），**严禁动漫、卡通、手绘插画或文字水印**。
   - **角色参考图（2026-12-07 拍板固化：`漫剧三列三视图 · 《杀戮都市：O》写实 3D CG 电影风`）**：
     - **新版漫剧角色三视图（推荐默认，单源常量见 [character-image-prompt.mjs](../../../webasset/lib/character-image-prompt.mjs) 与 [drama-character-views.mjs](../../../webasset/lib/drama-character-views.mjs) `character-humanoid-3col`）**：单张 **`16:9` 水平等分三列**（不设水平分割线，严禁四栏/六格）——**左列** `3/4` 正面自然直立全身（双脚平贴地面、双臂自然垂放体侧，严禁叉腰/抱臂/摆拍，头到鞋完整入画，全身脸保持清晰不模糊）+ **中列** 平视正脸带肩胸像 + **右列** `3/4` 脸带肩胸像；不需要 90° 纯侧脸、不需要双手特写、不需要背面全身。
     - **固化画风（《杀戮都市：O》/ GANTZ:O 级写实 3D CG 电影 Lookdev）**：保留真实人体解剖结构与立体光影的同时，还原角色精致高颜值骨相与神韵；次表面散射（SSS）通透皮肤与微距毛孔（无油光蜡像感）、Groom 级根根分明发丝、物理级织物纤维/金属/玉石微高光、柔和主光 + 自然 AO + 克制轮廓边缘光；三列完全无表情闭嘴中性静息脸，统一哑光深灰背景 `#333333`，无字无水印无手持物。绝不做普通真人 Cosplay 路人照或二次元平涂。
     - **WebAsset 角色 Tab 入口**：`http://127.0.0.1:4174/`「角色 → 参考/生成图 → 生成图 → **漫剧**」（`mode=drama`），与「影视（六视图）」「模型（T-pose 双视图）」三者独立并存；后续生图优先走 Playwright 脚本 [chatgpt-image.mjs](scripts/chatgpt-image.mjs) 操作本机 Chrome CDP（`9222`）已登录的 `https://chatgpt.com/`（SPA 点击「新聊天」防硬刷新触发验证，出图 `1672×941` PNG）。
     - **存量兼容**：既有 16:9 深灰影棚六视图（`character-humanoid-sheet`）继续保留兼容。
   - **非人形生物 / 怪物参考图**：不套人形六视图，按体态选注册视图（版式移植自 cg58，单源注册表 [drama-character-views.mjs](../../../webasset/lib/drama-character-views.mjs)，`view-prompt --list` 可查原文）：**四脚怪兽**（四足 / 多足 / 蠕行 / 浮游 / 触手等自由构型）→ `2×2` 非等分（左列 40% / 右列 60%，上排 60% / 下排 40%：左上正面全身、右上 `3/4` 主视、左下 `3/4` 头部特写、右下 `90°` 完整侧面）；**双足尾兽**（两脚直立 + 粗长尾）→ 三列 `1:1:2`（左上正面头部、左下 `3/4` 头部、中列正面全身、右列 `3/4` 全身含完整尾巴）；**飞行怪兽**（有翼）→ 三列 `1:2:1`（左上正面面部、左下 `3/4` 面部、中列正面全身含翼展、右列 `3/4` 背面全身）。同样 `16:9` 深灰影棚、静止姿态、无特效；画风仍是真人影视实拍质感（真实皮毛 / 鳞甲 / 骨质肌理），不是 CG。体态不明确的怪物先问用户，不要猜。
   - **群像 / 背景板角色参考图**（`role=群像·…`，如御剑修士、世家长老、护卫队）：**不出单人六视图**，一张 `16:9` 群像四列图一次给出四名不同成员——横向四等分，每列一人正面全身站姿，从左至右 ①–④，逐人精准写长相与穿搭（五维差异：年龄、脸型、体型、袍色、发型），袍色拉开以便远景靠色块剪影区分。用 `view-prompt --form ensemble --member ×4` 组提示词（`--write` 把四人编号名册写进 `shotPrompt`），`register-char --view ensemble` 入库。写分镜时**只描述四人各自在什么位置、在做什么**（用 ①–④ 指代），不再逐人复述长相。
   - **场景参考图与基础白模**：按实际机位出**项目画幅的直线透视空镜**，严格无人物、无文字招牌/水印；**停用 360° 全景、鱼眼与拼接**。出图范围、同址变体与入库细则见 [DRAMA-SCENE-WORKFLOW.md](../../../webasset/docs/DRAMA-SCENE-WORKFLOW.md)。**每个场景状态还必须先有一份基础白模**（空景：墙体、门窗、固定陈设、地标、光源位，不含角色；`layout.json` → Blender 无头生成 `base.blend` + 总览 / 俯视图），格式与命令见 [DRAMA-WHITE-MODEL.md](../../../webasset/docs/DRAMA-WHITE-MODEL.md)。
   - **分镜首帧与成品视频**：**`16:9`（`1280×720`）平直电影透视**。分镜阶段在基础白模上摆替身、道具与机位、核对轴线，把各镜透视图登记到 `whiteModelUrl`，作为首帧生成的**第一张构图参考**（机位、透视、比例、遮挡按它；基准镜只参考材质与灯光，紧邻前镜衔接姿态与道具）。配合场景和角色参考生成写实首帧，再转成品视频。
2. **角色防撞脸与造型规范**
   - **主要人形角色首张直接出六视图**：从剧情提取性格和造型依据，挑选匹配的演员与公开参考照，标明各图参考的骨相、眉眼、神态或体态。按项目要求确定写实程度，出图前核对服装、发型和六格版式，再把实际参考图传入一次生成完整六视图。仅在用户明确要求试妆或视觉方案对比时生成额外头像。已有用户认可的角色图可直接用作定脸参考。逐格检查同一张脸、头发、服饰、手部、前后全身及完整鞋履后入库。
   - 必须显式写出互不重叠的 **7 维五官档案**：脸型（窄鹅蛋/国字/长方菱形/方圆/窄瓜子/心形）、眉型、眼型（丹凤/杏眼/圆眼/下垂眼）、鼻型、嘴型、肤色、年龄纹路（皱纹/胡茬/泪沟/微痣）。
   - 同一角色跨年龄/换装形态（如老人 vs 青年）**必须把基准造型图作为参考图传入**，锁死同一张骨相。
   - **成年女性角色**：除非原著明确设定容貌平庸，否则按顶流影视女主/女团门面标准设计高颜值 + 匀称曲线身材，采用轻盈显身材的日常时尚穿搭（露肩/吊带/超短裙/热裤），避免强行套硬挺通勤外套和违和丝袜；**未成年角色严格保持质朴幼态**。
3. **具体子空间独立建场景与同国同域画风统一**
   - 按实际镜头机位所在的具体空间拆分场景（如 `徐恩贤木屋`、`徐恩贤肥皂作坊`、`登仙乡草地`、`登仙乡断崖`、`普通集市`、`盘山公路`、`武林盟演武台`），禁止用泛化大词（如“仙侠世界集市”）。
   - **同国同域美术风格统一铁律**：同一国家/大区内的全部场景必须共用一套建筑形制、建材肌理、屋顶/门窗样式、植被与地貌光色；开始批量生图前先在项目 `design/SCENE-ART.md` 写入**分国风格规范与唯一风格锚点图**（例如异域大漠邦国统一采用砂岩拱门平顶、雪松挑台与棕榈沙丘，严禁混入汉式灰瓦飞檐或江南白墙樱花；北方王朝严禁混入徽派粉墙马头墙）。生成或重修该国任一场景时，**必须将该国风格锚点图作为 `--ref` 首张风格参考传入**，并在 `prompt` / `generationPrompt` 中写死禁止混入的异域/他国元素。
4. **纯漫画分镜不限运镜与时长，按统一合/拆镜标准编排（10s / Flow 仅作动态备用）**
   - **纯漫画现行规则**：当前为纯漫画形式（不出动态视频），**取消单镜 `<= 10s` 时长上限与运镜限制**；`PUT /storyboards` 仅在分镜挂有 `videoUrl` 时校验 10s 上限。分镜表已去掉「参数」列，景别与构图视角直接在 `visual`（画面描述）里约束清楚。
   - **合镜 / 拆镜唯一标准**：
     - **合并为 1 镜（默认）**：同场景、同时段内同一角色连续台词，或同一旁白连续叙述同一件事/动作结果，**一律合并进同一镜的 `lines[]`**，由 `segments.json` 按音频停顿切割逐句字幕；**严禁仅为凑 `<= 10s` 硬拆冗余 `-C2`，也不为过场旁白单开手部/细节特写镜**。
     - **允许拆新镜（仅 4 类）**：① 对话换人（正反打）；② 换场景或明显换时段；③ 叙事需要独立展示的视觉新主体/奇观；④ 不可替代的核心情绪或反转关键特写。
   - **动态出片备用（仅 Flow 视频模式启用）**：若后续转为动态视频，单镜硬上限 `<= 10s`（最佳 `3s–8.5s`），[drama-server.mjs](../../../webasset/lib/drama-server.mjs) 的 `splitSpeechToMaxDuration()` 与 Flow 提交共用念白预算，超过 10 秒须拆镜。
   - **纯旁白影视解说铁律（全项目统一量化标准，完全去掉角色对话）**：
     1. **全章 100% 纯旁白**：所有镜头与 `lines[]` 统一固定为 `audioType: "narration"`、`speaker: "旁白"`，**彻底取消角色分角对话（`dialogue`）**，全篇以第三人称影视解说口吻推进剧情、交代冲突与心理转折（人物情绪与金句一律由旁白转述点睛）。
     2. **单章统一定量体量（严禁随机缩水）**：按原著字数分档（`<4500` 字：`10–12` 镜 / `550–750` 字；`4500–7500` 字：`12–14` 镜 / `650–850` 字；`>7500` 字：`14–16` 镜 / `750–950` 字），绝对下限 `>= 10` 镜且 `>= 600` 字；每镜拆为 `3–5` 条 `lines[]` 短句（优先 `4` 句），**单句严格 `<= 21` 字**（适合 16:9 字幕单行不换行 + TTS 自然换气停顿），完整还原原著关键过程、铺垫与情绪张力，严禁把 7000–9000 字章节压缩成 5–7 镜速看提纲。
     3. **TTS 友好的标点与译名规范**：① 禁用直角引号 `「」『』`、省略号 `……`、破折号 `——` 与行尾半句逗号 `，`（防 TTS 结巴或断句错乱）；② 严格对齐 `glossary.json` 与前序章节专有名词（如《回归修仙传》统一用 `陈知远`、`周承岳`、`王明川`、`顾云灵`、`青云世家`、`慕容世家`、`伐仙武录`、`断岳剑法`、`断脉刀`、`神魔殿`、`大燕国`、`燕京城`，严禁带入原文机翻变体）；③ `shot.dialogue` 等于 `lines[]` 拼接。
     4. **音画同频与自动门禁**：每镜旁白所述动作、情绪与结果必须与本镜首帧画面一一对应，不提前剧透下镜、不滞后复述上镜；每次写完分镜必跑 `drama-ops.mjs audit` 确认 `narrationStandard.pass === true`。
   - **Flow 视频 `motionPrompt` 规范**（由 `buildFlowMotionPrompt()` 模板生成，`flow-gen.mjs` 原文提交；手写版须遵守同一结构）：
     - 固定骨架：① 单镜锁 `Single continuous unbroken shot, no cuts, no camera angle changes.` → ② `Duration: Ns.` + 无缝衔接首帧（保留构图/身份/服装/光线/调色）+ `Camera:` → ③ `Starting state (as in the first frame):`（照抄 `visual`，只是首帧现状描述）→ ④ 时间轴 → ⑤ `Audio:`；
     - **时间轴由 `motionAction` 驱动**：一句一拍（按 `。`/`；`/换行切分，上限 `min(4, ⌊秒数/2⌋)`，超出的相邻句自动合并），按顺序首尾相接铺满 `0 → N-尾帧`，从首帧起就开始动作；尾帧预留 `2s`（`>= 6s` 镜）/ `1s`（`4–5s` 镜）写「运镜缓停、动作收住、无新动作、画面稳定」，`<= 3s` 镜不留尾帧。每拍写首帧**之后**发生的动作、运镜与环境动势（雪/风/火光/布料），不重复首帧前已完成的动作，姿势须与首帧一致（如首帧侧卧就不要写「伏在」）；
     - **显式时间码直通**：`motionAction` 含 `0-2s:` / `2–8s：` 形式时整段原样输出，不再自动排布；
     - **`Audio:`**（模板生成，台词经 `spokenLineForFlow` 整理）：说话人作主语、紧贴引号台词。旁白镜 `An off-screen Mandarin narrator (音色). Nobody on screen speaks; their mouths stay closed. The narrator says only the following line, verbatim and exactly once, with no repetition, stutter or added words, at a clear natural pace, starting within the first 0.5 seconds: "台词"。 After the line there is no more speech until the shot ends.`；对话镜 `Only <角色> speaks in Mandarin (音色), with synchronized lips. Every other character stays silent. <角色> says only the following line…`；众人镜 `They say only the following line…`。台词只做不改变字数的整理：以逗号 / 顿号结尾的半句补成「。」、破折号当「，」、去掉「」。两者都带 `Ambience:`（取自 `sfx`）并写死 `no background music, subtitles, on-screen text`。依据（2026-12-01 实测 53 条成片）：以逗号结尾的半句重复 / 多说率 29%、整句 7%，三处「把最后一个分句再说一遍」全是半句——所以**台词必须写成整句**（`audit` 的 `speechScriptRisk.fragmentLineShots` 会列出半句），单镜超过 20 字容易结巴（`longLineShots`）。
   - **时长估算分两层**（`drama-shot-timing.mjs`）：纯说话时长 = 字数 ÷ 语速（旁白 `3`、台词 `2.6` 字/秒）+ 标点停顿；生成时长 = 纯说话时长 + `1.25s` 安全余量，Flow 取整秒。`flow-gen --dry-run` 的 `speech` 字段与 `audit` 的 `speechBudget` 都列出「字数 → 纯说话时长 → 生成时长」。**不要压预算**：实测 54 镜有 5 镜话说到片尾最后 0.02 秒，预算一紧就被截断；空白靠入库裁剪解决，不靠缩短生成时长。
   - **成片入库必须过语音核对并裁掉首尾无人声**（`register-shot --video` 自动做，`check-speech` 可对存量重跑）：FunASR 人声检测定首尾，裁到「首音前 `0.12s` / 尾音后 `0.3s`」；转写与剧本逐字比对，**重复、多说、漏说**判 `fail`，同音字识别误差不算；呻吟、语气词这类非台词人声识别不了属正常（`review`），用户已确认可以接受，不列入重出。实测 54 镜裁剪后 389s → 262s（片尾无人声中位 `2.4s`）。下载原件不动（`media/flow-downloads/`），`check-speech --trim` 可重复裁；场景合并片按成片文件变化自动重合。**核对之后又改了台词的镜头，旧结论作废**（成片念的还是旧文本）：`audit` 把它们列在 `speechCheck.scriptChangedShots`、不计入 `pass`。**重出规则（用户 2026-12-01 定）**：只有旁白 / 对白的内容不对才需要重出（漏说、重复、多说、说错，或台词改过后成片还是旧文本）；一律先把清单列给用户判断——镜号 + 剧本台词 + 成片实际念的——**不要直接重出**。开发测试阶段额度充足，不用汇报点数，也不要拿额度当理由去卡重出。
5. **Google Flow 官方 30 音色强制绑定**
   - **漫画预览**：先用 [AI Studio 漫剧配音技能](../aistudio-drama-tts/SKILL.md) 将分镜首帧、合成语音和原文字幕剪成单场及整章速览（页面入口为右上「章节预览」、场景行「场景预览」），确认对白、咬字和分镜节奏。当前为纯漫画形式，不生成视频，下方 Flow 动态出片步骤暂停。
   - **成片原声**：正式视频同时生成对白、旁白和传音，成片预览使用原声。FunASR 用于核对视频里的实际念白。
   - Flow 不使用外部参考音频，必须在 `project.json`（`defaultNarratorVoice`）和 `characters.json`（每角色 `voiceId` + `voiceStyle`）中绑定官方 30 音色（见 [google-flow-voices.mjs](../../../webasset/lib/google-flow-voices.mjs)）。默认旁白使用 `Charon`（沉稳知性）。
   - 音色绑定会以**文字声线**写进 `motionPrompt` 的 `Audio:`（Flow 不认音色名，`flow-gen.mjs` 也不操作音色选择器），只能缩小跨镜差异，成片旁白音色仍以试听为准（见 `references/flow-video.md`）。
6. **全面停用 360° 全景图与鱼眼图（先普通直线透视场景图，再 3D 叠图地编）**
   - **严禁生成 360° 全景图、等距柱状图或鱼眼图**：所有新建场景一律生成项目画幅（`16:9`）的**普通直线透视空镜参考图**；
   - 随后对照该普通场景图编写 `layout.json` 并执行 `white-model.mjs build`，用 `view-ref.png` 与普通场景图做 **50% 半透明叠图校准**（或摆位时加 `--overlay-ref <普通场景图>` 输出 `*_overlay.png`），确认大殿/屋檐/柱列/石阶/栏杆与原图基本重合后再进入分镜摆位。
7. **动分镜 JSON 前先备份**
   - `webasset/data/` 不在 git 里，没有历史可回（2026-12-01 丢过一次手写精修版）。只有 `motionPromptAuto: true` 或带旧模板句 `Continue smoothly from the provided first frame and establish the initial movement.` 的提示词会被自动重写；手写版在保存与 `refresh-prompts` 中一律保留。`refresh-prompts --force-motion` 会自动存一份到 `<slug>/.backups/`；重建分镜（auto-parse）仍会整章覆盖，操作前先复制 `storyboards/<章三位>.json`。
8. **强制收尾门禁：改了场景分镜、台词、语音或首帧必须立即更新预览**
   - **触发条件**：凡是对某场 / 某章做过以下任一修改——**新增/拆分/合并/删除分镜、改台词或旁白文本、重录或替换语音 WAV、调整景别/画面描述并换出首帧（`register-shot --keyframe`）**——都会使既有 `tts-preview` 失效（WebAsset 会隐藏全部「▶ 场景预览」并将「章节预览」禁用为「预览待更新」）。
   - **必须闭环（绝不改完让用户不能预览）**：上述任一改动结束前，同一回合内必须完成：
     1. 用 `render-preview.py --project <项目> --chapter <n> --segments <清单> --plan` 核对缺口（例如并镜后原 `S05-01`/`S05-02` 变更为 `S05-01#1`/`S05-01#2`）；
     2. 若有新增或改字分镜，按 `aistudio-drama-tts` 补录或重映射 WAV 至全员 `ready: true`；
     3. 立即执行 `render-preview.py` 重渲整章，并用 `publish-preview.mjs` 发布到 WebAsset；
     4. 用 `drama-ops.mjs audit --slug <slug> --chapter <n>` 确认 `voicePreview.upToDate === true`（`previewSyncRequired === false`），保证页面「▶ 章节预览」与全部「▶ 场景预览」立即可播。
9. **多人同框必须逐名绑定 `characterIds` / `propIds`、锁死高对比白模区分色、并在 `visual` 写明颜色与名称对应**
   - **白模角色与武器/道具形状体积匹配标准（`props.json` 自建 3D `.glb` 单源强制复用）**：白模必须同时摆出角色（按 `characters.json` 真实身高比例）与手中/场景核心武器道具。**关键道具（兵器、载具、容器、文书、特色陈设）统一用 Blender 程序化脚本 [build-props.py](scripts/build-props.py) 按真实米制尺度自建可复用 `.glb`**（落至 `webasset/data/drama/<slug>/media/props/prop-<PROP_ID>.glb`，并把 `model` / `size` / `scale` / `attach` / `color` 登记进 `props.json`），不借用外形不贴合的第三方 Polygon 资产；**`white-model.mjs stage` 强制单源复用 `props.json` 的 `model`（`.glb`）并自动忽略 `staging` 中残留的 `shape` 占位或旧第三方路径**（摆位文件只需写 `{ id, at, yaw }` 或 `{ id, attach }`，严禁再写 `shape` 退回方块建模），WebAsset `#drama` 道具页同步支持编辑与「3D预览」。保证外形轮廓、长短比例与握持位置基本对得上（不悬空、不穿模），使白模具备真实透视与遮挡参考意义；无需为过场旁白镜做超画幅需要的多余精调。
   - **高对比互不撞色白模体系（严禁银灰/灰阶色）**：`characters.json` 与 `props.json` 必须为每个角色、道具指定明确、互相显著区分的高饱和 `color`（15 色鲜明区分色板：`blue` 蓝、`red` 红、`orange` 橙、`yellow` 亮黄、`green` 翠绿、`cyan` 天青、`plum` 紫、`rose` 粉、`coral` 橘红、`amber` 金黄、`teal` 青、`olive` 草绿、`purple` 深紫、`indigo` 靛蓝、`crimson` 暗红），**因为白模场景本身是灰阶，严禁给任何角色或道具指定 `slate`（银灰）/ 灰 / 白 / 黑色**，且**同镜内严禁出现同色系的角色或道具**（`white-model.mjs stage` 与 `drama-ops.mjs audit` 的 `forbiddenColorActors` / `forbiddenColorProps` / `whiteModelColorCollisions` 自动检测）。
   - **画面描述（`visual`）零模糊三要素（不重复场景、不重复外貌穿搭、不重复颜色）**：因为每条分镜已绑定唯一 `sceneStateId`、角色定妆六视图（`characterIds`）与道具参考图（`propIds`），`visual` 中**不必重复指定场景名称、角色外貌/身形/年龄/服装或道具外观**（避免写串穿搭或与参考图打架），只聚焦景别机位、姿态动作、视线表情与空间关系，必须写清以下三点：
     1. **具体入画角色姓名与姿态位置**（严禁「六位同事」「几个武人」「众人」等模糊人数统称；凡画面出现的固定角色须全数绑定 `characterIds`）；
     2. **具体入画道具名称与位置/手持状态**（凡画面出现的道具须绑定 `propIds` 并在 `visual` 自然点出道具全名，不加生硬前缀或外观括号）；
     3. **白模颜色对应声明（仅末尾写一次）**：只要该镜有白模，统一仅在 `visual` 末尾写一次标准标注（如 `【白模指定：蓝色角色=徐知远、亮黄色角色=朱家女儿、翠绿色道具=竹篮煮土豆】`），**严禁在正文里再次给角色/道具写白模颜色或「角色定妆」**。`composeShotPrompt` 拼生图提示词时会自动去重，保证生图不会认错人或道具。
   - 若同框人数 > 3 名导致触发 Codex 5 张参考图上限，必须将多余角色定妆六视图用 `ffmpeg vstack` / `xstack` 拼成 1–2 张多角色拼图（`kf-jobs.mjs` 已支持自动拼图），确保**每位入画角色均有像素级定妆参考**（`drama-ops.mjs audit` 的 `vagueGroupShots` / `unboundCharMentions` / `missingBoundInVisual` / `missingColorMapInVisual` / `whiteModelColorCollisions` 须全空）。

## 二、6 步标准作业流

1. **审计当前章缺口**：运行 `audit` 查看角色/场景/分镜超时/音色覆盖与预览同步状态（`voicePreview.upToDate` / `previewSyncRequired`）。
2. **确认音色齐全**：运行 `check-voices` 确保旁白与本章所有角色均绑定合法 Flow 音色。
3. **补齐 16:9 角色六视图**：按上面的角色规范确定参考图与画风，直接用宿主内置生图（见下方「按宿主生图」）并行生成缺图角色 → 逐张看图质检 → `register-char` 入库。怪物 / 非人形生物改用对应体态视图：`view-prompt --form <quadruped|bipedal|flying> --desc "<体貌>"` 组提示词（`--write` 写回造型），入库时带 `register-char --view <同一体态>`。群像 / 背景板角色（`role=群像·…`）不出六视图，改出群像四列图：`view-prompt --form ensemble --member ×4`（每条一人长相+穿搭），`register-char --view ensemble`。
4. **补齐场景直线透视空镜**：先在 `design/SCENE-ART.md` 确定各国家/大区的风格锚点图与材质形制规范，再按 [DRAMA-SCENE-WORKFLOW.md](../../../webasset/docs/DRAMA-SCENE-WORKFLOW.md) 的机位清单生成缺图场景（严禁人物/文字；同国场景必须携带该国风格锚点图作 `--ref`） → 逐张看图并横向对照同国已有场景图质检 → `register-scene` 入库。
4b. **给每个场景建基础白模并用普通场景图 50% 叠图校准**（`audit` 的 `allScenes.missing` / 本章 `scenes.missingWhiteModel` 列出缺口）：对照普通直线透视场景参考图与 `generationPrompt` 写 `layout.json`（米制、主机位在 -Y 侧朝 +Y 看；优先复用 `round_platform` / `arc_pillars` / `chinese_roof` / `stairs` 等建筑原语；`box` 的 `at` 为中心点、台下地形须下凹防穿模；空景无人）→ `white-model.mjs build`（同一空间的时间 / 天气变体用 `--states a,b` 共用一份；批量生产加 `--no-register`，最后统一 `register`）→ 看 `overview.png`、`plan.png` 并将 `view-ref.png` 与普通场景图做 **50% 叠图比对**，地标与建筑位置高度对得上参考图才算过。格式与构件表见 [DRAMA-WHITE-MODEL.md](../../../webasset/docs/DRAMA-WHITE-MODEL.md)。
4c. **给关键道具自建可复用 3D 低模**：在 [build-props.py](scripts/build-props.py) 为项目新增/维护道具建模函数（真实米制尺度、多部件分区材质、外法线校验；载具 `+Y` 朝车头、底面贴地 `z=0`；兵器沿 `+Z` 伸出、握径 `3.5–4.0cm`、握心约 `z=0.18m` 匹配掌心握腔共轴预设）→ 无头运行 Blender 导出 `media/props/prop-<PROP_ID>.glb` 并加 `--preview-dir` 渲染 3/4 预览图目视验收轮廓无畸变 → 把 `model`、`size`、`scale`、`attach`、`color` 写入 `props.json`（或在 WebAsset `#drama` 道具页保存并用「3D预览」复核），后续全部分镜摆位自动继承复用。
5. **拆分审校分镜并先交全场景白模审核，用户确认后再出 16:9 首帧，并同步刷新预览**：确认无 `9:16/anime` 残留（纯漫画模式不限单镜时长与运镜；仅带 `videoUrl` 的动态镜受 `<=10s` 约束，需要时跑 `refresh-prompts`）→ **先摆位出白模透视图**：严格按 [drama-storyboard-design](../drama-storyboard-design/SKILL.md) 写 `staging.json`（优先复用 `full-poses.json` 35 套自动贴地动捕全身姿势 + `hand-poses.json` 8 套 15 骨手势 + 掌心握腔共轴 `attach.preset` + 三分法/低仰拍/OTS 电影构图，严禁手敲僵硬站桩与歪刀柄），`white-model.mjs stage`（可选 `--overlay-ref <普通场景图>` 校准）出逐镜透视图并在 `camera-check.json` 里核对轴线与 `audit-cast --strict` → **逐镜看白模图复检：双脚平贴地面无翘脚、手指与握刀零穿模、景别与构图无穿头**后再 `--register` 登记到 `shot.whiteModelUrl` → **【硬性门禁】把本场全部分镜白模汇总提交用户确认机位/景别/姿势/道具后再开始生图（严禁未经用户确认白模就擅自批量出首帧）** → 用户确认后出首帧（`kf-jobs.mjs` 的参考图 = 本镜白模透视图 + 场次基准镜 + 紧邻前镜 + 角色定妆图 + 场景空镜 + 道具图，Codex 最多 5 张、按优先级保留；角色参考图必须在这一步给进去；面孔延续参考只取同一造型的镜头，同一角色的年轻 / 暮年造型互不参考，否则发型会串）→ 看图质检（逐张跟定妆图对脸和发型，离模的带定妆图重出；核查人景比例——人物不要过大、房间家具按真实尺度，别让场景像缩小模型；无鱼眼弯曲；镜多时先跑 `contact-sheet` 拼联络表总览）→ `register-shot --keyframe` 入库 → **只要分镜或首帧有变动，立刻用 `render-preview.py` + `publish-preview.mjs` 重渲并发布漫画预览**（**只用首帧生成，不出尾帧**）。
6. **生成 Flow 视频并入库（参考图模式）**：`flow-ref-gen.mjs --dry-run` 核对每镜秒数、素材清单与 `motionPrompt`（对照首帧查姿势/口型）→ 把镜数、每镜秒数、设置组合、目标 Flow 项目页报给用户确认，并说明旁白音色不受控 → 去掉 `--dry-run` 真跑：Flow「素材」模式，**第 1 张素材是本镜首帧，后面依次挂角色定妆图**，提示词先逐张写明每张图的用途（首帧 = 起幅，定妆图 = 锁脸 / 发型 / 服装），再接本镜 `motionPrompt`；串行提交，每张素材上传后都与本地文件做像素比对 → 整批 `register-videos` 入库（门禁全过才写；语音识别整批只加载一次模型，逐镜 `register-shot` 每条约多等 16 秒；核对 `fail` 的镜头列入重出清单给用户判断）→ 试听成片 → 在 WebAsset `#drama` 用「视频」列逐镜弹窗审片，整场出完后点场景行的「▶ 场景预览」合并连播检查切换（等价 `merge-scene`）。**素材只用普通图片**：不要用 Flow「角色」库的角色当素材。带定妆图提交被「生成知名人士相关内容」等政策误拒时（年轻男女的棚拍人像六视图容易触发），脚本自动改成只挂首帧重做一次，结果里标 `sheetsDropped: true`——这些镜头的人物一致性只靠首帧，汇报时列出来。Flow 的「异常活动」拦截原因不明（2026-12-01 有过整段连拦，连刚出过片的镜头也被拦）：撞上后隔 `--retry-wait`（默认 90 秒）重做一次，再拦就 `--skip-blocked` 跳过这一镜；连着两镜都被拦脚本会整批停手，这时 `--restore-only` 恢复页面、把标签页还给用户，让账号歇十几分钟后先拿 1 镜探路，过了再续。用户 2026-12-01 判断这种整段拦截是提交频率太高：宁可 `--gap 180` 慢慢出，不要密着提交。画面里看不见人的镜头用 `--no-char-refs` 只挂首帧，提交间隔 `--gap`（默认 60 秒）。旧的 `flow-gen.mjs` 是只挂首帧的「帧」模式（挂不了参考图），用户 2026-12-01 起不再用它出片，只留作 `--recover` 找回旧片。**台词定稿后再出视频**：视频出完之后改台词 / 拆镜，成片念的就是旧文本，整镜要重出（`audit` 的 `speechCheck.scriptChangedShots`）。前置条件、事件流与排错见 [references/flow-video.md](references/flow-video.md)。

### 按资产类型分工生图（2026-12-06 用户拍板）

角色六视图、场景空镜、道具参考图与分镜首帧均不走本地 ComfyUI，并严格按以下分工执行：

| 资产类型 | 指定生图引擎 | 原因与参考图上限 |
|---|---|---|
| **场景空镜 / 道具参考图** | **允许使用 Antigravity 内置 `image-generator`** | 单资产仅需 0–2 张风格/基准参考图，出图快且画质稳（单次上限 3 图够用） |
| **角色六视图 / 漫剧三列三视图 / 分镜首帧（`keyframe`）** | **优先使用 Playwright `chatgpt-image.mjs`（`https://chatgpt.com/` 对话生图）或 Codex CLI**（`codex-imagegen.mjs`） | 均支持多图参考与 `1672×941` 高清出图；当 Codex CLI 额度耗尽时优先走 `chatgpt-image.mjs`（复用本机 Chrome CDP `9222` 已登录态），备选 Flow `flow-image.mjs` |

- 画幅写在提示词里（如 `16:9 横版`）；实测 16:9 出 `1672×941` PNG，约 4 分钟、Codex 侧约 3 万 token。
- `--ref` 传入的图是唯一视觉依据：换装、跨年龄形态必须带基准造型图。
- 用 `--out` 直接落到 `webasset/data/drama/<slug>/media/`，别让原图只留在 `~/.codex/generated_images/`。

**出分镜首帧**（以 S01-02 为例）。提示词用该镜的 `prompt` 字段（`composeShotPrompt` 已拼好角色与环境）；`--ref` 带 `characterIds` 里每个造型在 `characters.json` 的 `sixViewUrl`（没有则 `refImageUrl`），加 `sceneStateId`（如 `LOC_12:s_default`）对应状态在 `scenes.json` 的 `refImageUrl`：

```bash
node -e "const sb=require('./webasset/data/drama/huigui-xiuxian/storyboards/001.json');process.stdout.write(sb.shots.find(s=>s.id==='S01-02').prompt)" > s01-02-prompt.txt
node .agents/skills/drama-production/scripts/codex-imagegen.mjs --prompt @s01-02-prompt.txt \
  --ref webasset/data/drama/huigui-xiuxian/media/char-CHAR_01-v_ch0_elder-sixview.png \
  --ref webasset/data/drama/huigui-xiuxian/media/scene-LOC_12-s_default-rectilinear-v1.png \
  --out s01-02-kf.png
ffmpeg -y -i s01-02-kf.png -vf "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720" -frames:v 1 s01-02-kf.jpg
node .agents/skills/drama-production/scripts/drama-ops.mjs register-shot --slug huigui-xiuxian --chapter 1 --shot S01-02 --keyframe s01-02-kf.jpg
```

- 各宿主出图尺寸不一（Codex `1672×941`，盘上旧首帧有 `1376×768`），而 Flow 以 `crop_16_9` 裁首帧：看图质检通过后，先按上面的 ffmpeg 缩放裁切到 `1280×720` 再入库，免得被 Flow 二次裁切。`register-shot` 会按 `shot-<章三位>-<镜号>-kf.<ext>` 命名拷进 `media/`，所以 `--out` 放暂存目录即可。

**按场景批量出首帧**（镜多时用这条）：`kf-jobs.mjs` 为整个场景生成分镜提示词 + 参考图清单（场景空镜 + 各角色定妆图 + `propIds` 道具图，每镜再补一句「镜头起始画面」），`imagegen-batch.mjs` 并行调 `codex-imagegen.mjs`（每张约 1 分钟，并发 5–6 路稳定），拼联络表看图质检后逐镜 `register-shot --keyframe`。

```bash
# overrides.json 按镜号覆盖：chars（只带某几个角色或 "none"）、noEnv / noSceneRef（天空等不落地点的镜头）、noVfx、extra（镜头起始画面）、refs（追加参考图）、anchor / anchorPath（延续参考用哪一镜或哪张图，"none" 关闭）
node .agents/skills/drama-production/scripts/kf-jobs.mjs --slug huigui-xiuxian --chapter 1 --scene SC02 --out kf-sc02-jobs.json --overrides sc02-overrides.json
node .agents/skills/drama-production/scripts/imagegen-batch.mjs kf-sc02-jobs.json 5          # 加 --dry-run 只校验任务
```

- Codex `image_gen` **最多接受 5 张参考图**，超出直接拒绝；人多的大全景用 `chars` 只带最要紧的 3–4 个角色（S05-03 六人群像带了 4 个）。
- 偶发输出 2×2 拼贴/分格（S03-05 出过一次），提示词末尾已固定追加「只输出单幅完整电影画面」；仍出拼贴就换措辞重出一张。
- 首帧里的 VFX 文字（`vfxCue`，如「五气朝元·…」）对静态首帧没有意义甚至会跑偏，御剑/雷法类镜头用 `noVfx` 去掉。
- **光照与人物延续（前后镜头及相邻同时段场景必须色调一致）**：首帧逐镜独立生成时，特写会被模型打成正面美颜光、相邻子场景也容易出现一晴一阴或冷暖大跳变。① 每个场景状态在 `scenes.json` 必须写死 `lighting`（时段、主光方向、软硬度、色温），**相邻不同子场景若处于相同时间与相同天气**（如暗巷→长街→药铺、广场→殿阶、洞口→林地），出场景图与分镜首帧时必须共享同一色温锚点，不得颜色差距过大；② 同场分镜走 `kf-chain.mjs` 链式延续参考（严禁同场并行盲出）；③ 整章出完后必跑 `drama-ops.mjs grade-frames --slug <slug> --chapter <n>` 做按连续同时段/同天气分组的柔和 DI 调色对齐，再过 `drama-ops.mjs check-frames` 确认 `lookJumps === []` 与 `crossSceneLookJumps === []`。

```bash
# 链式重出：按顺序逐镜「带延续参考出首帧」，前一镜刚出的图立即成为后一镜的参考；产物先放暂存目录，质检后再入库
node .agents/skills/drama-production/scripts/kf-chain.mjs --slug huigui-xiuxian --chapter 1 --scene SC05 --shots S05-03,S05-04,S05-04-C2 --work-dir "$TEMP/kf-fix" --overrides overrides.json
# Codex 额度用尽时换 Flow 的 Nano Banana 出首帧（jobs.json 同格式）：需要已登录的 Flow 项目标签页（CDP 9222），图片生成 0 点数，提交后约 40 秒一张；
# 同一张参考图只上传一次。串行链式时每镜约 1.5–2.5 分钟（新透视图 / 前镜首帧各要上传一次）
node .agents/skills/drama-production/scripts/kf-chain.mjs --slug huigui-xiuxian --chapter 1 --run S01-01 --work-dir "$TEMP/kf-nb" --backend flow
node .agents/skills/drama-production/scripts/flow-image.mjs kf-jobs.json --dry-run      # 只走到挂好素材、填好提示词，不提交
# 全章观感告警：相邻同场景状态镜头的中心区域曝光/色温跳变（LOOK 行只是提示人工看一眼）
node .agents/skills/drama-production/scripts/drama-ops.mjs check-frames --slug huigui-xiuxian --chapter 1
```

- 延续参考会把前一镜里的人带进后一镜：群像/空镜用 `extra` 写明「画面里只有…，X 不在画内」（S05-03 出过一次，徐恩贤被带进全景中央）。
- 首帧换了，对应成片必须重做（Flow 从首帧起画），否则 `check-frames` 会判 WRONG；要重做的镜号先列给用户判断，不直接重做。
- **事件只演一次（分镜规划铁律，用户 2026-12-01 定）**：滑坡、白光吞没、闭眼、踹门这类一次性事件只能分配给**一个**镜头，而且是旁白/台词讲到它的那一镜；相邻镜头只呈现它发生前或发生后的静止状态。2026-12-01 第 9/10 镜各演了一次滑坡、第 11/12 镜各演了一次白光吞没、第 44/45 镜各闭了一次眼，根因是规划没有成文规则。写分镜时四个字段各司其职：
  - `visual` = 这一镜的**起始状态**（首帧上已经存在的画面），写成状态不写过程：不写「正在 / 骤然 / 瞬间 / 随后 / 最后」。事件镜的 `visual` 写事件发生前一刻；上一镜的 `endVisual` 就是这一镜的 `visual`（接戏）。
  - **画面描述要写具体（直接承载构图与人物约束）**：分镜表已去掉「参数」列，「场景 / 角色」列仅显示名称；`visual` 会被 `composeShotPrompt` 原样拼进首帧提示词，写笼统了出图只能靠模型自己脑补姿势和神态——第 1 章 50 个人物镜里 48 个太简（平均 50 来字，如「小女孩站在门槛边捧着竹篮」「徐知远在肥皂作坊整理木模」，站坐、朝向、手、眼神、表情都没写）。纯漫画模式下不再写动态运镜（「镜头推近」「环绕」），而是直接在 `visual` 里写清**景别、机位角度与构图**（全景 / 中景 / 近景 / 特写、俯仰角度、前景遮挡与远近主次），并对画面里每个出场角色逐个写清：① 体态与朝向（站 / 坐 / 蹲 / 跪 / 半坐 / 侧卧，后背或手撑在哪，身体正对 / 侧对 / 背对镜头，在画面哪一侧、离镜头远近）；② 手臂与手（左右手各在何处：抬 / 垂 / 撑 / 握 / 捧 / 扶，掌心朝向，拿着什么）；③ 头与视线（头仰 / 低 / 偏 / 转向谁，眼睛看向谁或何处，睁着还是闭着）；④ 表情（眉、眼皮、嘴各是什么状态：眉头微蹙 / 眼皮半垂 / 嘴唇抿紧 / 嘴角松垂——情绪要落在五官上，不写「很伤心」「很紧张」这类概括词）。再写清人物之间的关系：谁在谁的左右 / 前后、相距多远、一坐一站的高差、谁挡住谁。外貌和服装由定妆图与 `shotPrompt` 负责，不用重复；位置一律用「画面左侧 / 右侧、前景 / 后景」，不写东南西北。有人物的镜 `visual` 一般 `80–200` 字；群像镜至少把台词点到的那个人写全，其余人写体态与朝向；人很小、看不见表情时写明「只见背影」「脸看不清」。妖兽同样写具体：爪 / 翅 / 尾 / 信子代替手，头部朝向、竖瞳、獠牙代替表情。需要固定机位侧别与行进朝向时可选填 `directing`。写法示意——改前「小女孩站在作坊一侧的门槛边，捧着冒热气的竹篮。老人半坐在靠左窗的床头，朝画面右侧看她。」，改后「通向作坊的房门敞开，邻家女孩站在门槛内侧，身体侧对镜头、面朝左边的床，双脚并拢；双手把冒热气的竹篮捧在腰前，指尖扣着篮沿，肩膀微微耸起，眉头微蹙、嘴唇抿紧，目光落在老人脸上。老人半坐在靠左窗的床头，左手撑在身侧的席面上，右手搭在被沿，肩背微驼；他朝画面右侧看她，眼皮半垂，嘴角松垂。床脚的小凳在前景，两人之间隔着半间屋子。」写完跑 `check-events`，`THIN` 行点名的镜就是四类里有一类整段没写到；改了 `visual` 再跑 `refresh-prompts` 重组 `prompt`。
  - `motionAction` = **只写这一镜内发生的变化**；已经发生在首帧上或上一镜里的事不再写。
  - `endVisual` = 事件完成后的状态。
  - `sfx` = **只列这一镜里真实发生的声音**。环境声（雨、风、火盆）可跨镜延续，事件声（急刹、崩塌、闪爆、踹门、出鞘、心跳停止）只出现在事件镜；不要把整场音效原样复制到每一镜——Veo 会把音效词直接画成画面（「山石崩塌/白光闪爆」写进环境音，平静行驶的镜头里就长出塌方和爆炸）。
  - `directing`（可选）= **机位与空间约束**：机位在主体哪一侧、看到哪一面、主体朝向与行进方向，`composeShotPrompt` 与 `buildFlowMotionPrompt` 都会拼进去（视频提示词里另有通用约束：整镜机位不换边、主体不换朝向）。运动主体（车、马、奔跑的人）必写，且整组镜头站在同一侧：2026-12-01 盘山公路四镜里首帧一镜「车头朝向镜头」一镜「车尾朝向镜头」，成片里车就一会儿正开一会儿倒开。写法示例：「机位始终在银色SUV的正后方偏左、与车尾保持固定距离跟拍，整镜只看到车尾和左侧车身、尾灯朝向镜头，不绕到车头前方；车在紧贴岩壁的右侧车道向前驶向远处弯道，全程车头朝前、车尾朝向镜头」。首帧的 `extra` 覆盖也要和 `directing` 同一侧，别再写「车头朝向镜头驶来」又把车放在靠山车道。
  - **静态首帧要画本镜台词讲的事（用户 2026-12-01 指出）**：配音速览一镜只有一张图，上面「`visual` 写事件发生前一刻」会让旁白讲的事件在画面里落空——第 11 镜旁白念「一道白光闪过」，首帧却是车停在雨里；第 37 镜旁白讲「盖过茅屋」，首帧画的是下一句的熬皂。所以事件镜的 `visual` 直接写事件发生中或刚发生完的状态，下一镜写它的后态（第 11 镜白光吞车 → 第 12 镜白光散去、车已消失）；不要把相邻那句台词的内容画进本镜；台词里有的人、物、动作要在画里（「七人就傻了」画里就得有七个人）。画面不再出现原本绑定的道具 / 角色时同步解绑（`bind-prop --remove`、改 `characterIds`），否则提示词会把它们带进画面。逐镜核对的办法：把每镜首帧和它的台词并排过一遍。`check-events` 的 `START` 提示只针对 Flow 动态出片；静态速览里台词本身就是动作（咳嗽、坐起）时，首帧画动作进行中是对的。

**只用首帧生成，不出尾帧（用户 2026-12-01 定）**：每个分镜只出首帧，`flow-gen.mjs` 只挂「开始」帧槽，后续画面交给 AI 发挥——单首帧成片更不容易漂移、更自然，成本也更低。`endVisual` 只是「事件完成后的状态」文字，供 `check-events` 判断一次性事件有没有在相邻镜头重演，不对应任何图片，不要为它出图，也不要给分镜写 `endFrameUrl / endShotType / endPrompt`（保存时会被丢弃）。

8. **电影分镜景别规范（8 档单源标准）与白模防穿帮红线**
   - **8 档标准景别与四端单源一致**（详规见 [DRAMA-SHOT-FRAMING.md](../../../webasset/docs/DRAMA-SHOT-FRAMING.md)，单源注册表 [drama-shot-framing.mjs](../../../webasset/lib/drama-shot-framing.mjs)）：`shot.shotType` 必须严格取自 8 档标准名——`大远景(EWS,18-24mm)` / `远景(LS,24-28mm)` / `全景(FS,28-35mm)` / `中全景(MLS,35-40mm)` / `中景(MS,40-50mm)` / `近景(MCU,50-85mm)` / `特写(CU,75-105mm)` / `大特写(ECU,85-135mm)`，严禁自造混合词（「近景特写」「中近景」「小全景」）。同一镜头的 `shot.shotType`、`visual` 导语景别、可见身体部位与白模 `frame.size` 必须四端一致。
   - **视点—景别绑定铁律（客观旁白 vs 主观对话）**：**旁白（`narration`）**属第三人称客观视角，主打 **`远景 / 全景 / 中全景`**（宏大场景用 `大远景`，整章旁白客观宽景占比 `>= 55%`），避免频繁用主观贴脸的 `近景` 念旁白；**对话（`dialogue`）**属主观交互视角，除首镜建立空间外主打 **`中景 / 近景`** 正反打（情绪爆点切 `特写`，整章对话交互景占比 `>= 60%`），严禁用 `大远景 / 远景` 拍对话。
   - **景别—细节粒度契约**：`大远景/远景` 写环境格局、光位与群体剪影，**禁写微表情与指尖细节**；`近景`（胸口以上）**禁写腰下/膝盖/鞋履动作**；`特写/大特写` **禁写全身站坐**，且 `>= 3` 人同框严禁标特写、无角色且无绑定道具的纯空镜严禁标近景/特写。
   - **30° 法则、景别阶梯与整章配比**：同轴线一侧同主体切下一镜，机位角度变化 `>= 30°` 且景别至少跨一档（建立 `远/全` → 推进 `中全/中/近` → 爆点 `特写/大特写` → 余韵拉回），同场非正反打严禁连续 `>= 3` 镜同景别；整章推荐配比：建立类 `25%–40%`、叙事主力 `45%–60%`、特写点睛 `10%–20%`。写完必跑 `drama-ops.mjs check-framing --slug <slug> --chapter <n>`。
   - **角色对话正反打与 180° 视线轴线（Shot-Reverse-Shot / OTS）**：
     - **先立空间再切正反打**：双人或多人对话前，先以建立全景或双人关系中景交代「谁在左、谁在右、相距多远」，确定一条 **180° 视线轴线**。
     - **对称过肩与视线匹配**：对话双方 A、B 交替发言时，机位须留在**同一轴线侧**对称摆位——拍 A 时 A 占左 1/3 面向右侧（右前景带出 B 虚焦肩背），切反打拍 B 时 B 占右 1/3 面向左侧（左前景带出 A 虚焦肩背），在 `continuityRuns` 中同属同一 `side`（不会越轴）；多人对话亦按空间先后或主次关系成对正反打/群像带视线接力，**严禁连续多镜轮流“单人正面独自入画”对空气说话**。
     - **景别推进与例外**：随情绪升温由「双人宽过肩 / 关系中景」→「单人过肩近景」→「特写反应切」，始终保留肩廓或共同前景/地标作空间锚点；单人独白、梦呓或刚醒自语不套正反打，一旦有第二位对话者交互即切回正反打。同角色同机位连续发言并入同一分镜 `lines`，由 TTS 合批加停顿切分字幕，不无故拆镜。
   - **机位高度与焦距服务权力与情绪**：压迫/灾难/巨物感用贴地低仰角（`0.3–0.6m`）+ `24–28mm` 广角（弱势主体放下方 `1/3`、压迫物占上方 `2/3`），危机时刻可配合 `5°–10°` `roll` 荷兰角；沉浸感用 OTS 当事人过肩视角；孤寂/死寂余韵用 `85–135mm` 长焦浅景深。
   - **三层纵深与框中框**：前景（虚焦树枝、门框、护栏、车窗 A 柱、飞溅碎石）+ 中景主体 + 后景环境，拉开立体层次；平稳叙事用水平线与低反差，爆点制造高反差光影与强斜向动势。
   - **视觉落点接力（Eye-Trace）**：上一镜观众视线停在何处，下一镜的核心冲突点落在相近视觉区或形成明确因果对切。
   - **白模防穿帮红线**：① 载具用 `shape: "suv"` 且 `size: [宽x, 长y, 高z]` 沿行驶方向 `+Y`，严禁用实心灰砖代替车辆；② 岩壁与石头默认 `smooth: true`，严禁平直低模三角面进首帧参考；③ 首帧提示词须显式抛弃白模灰面与低模几何折面，只取机位、焦距透视与遮挡比例；④ 跨机位（`>30°`）切镜时，前镜原图只能作为光影/外观参考，严禁沿用前镜背景构图。
   - **同场时间与曝光硬锁**：① 同一场景的**每条分镜 `visual`** 必须显式写清时段与主光（如 `寒冬深夜室内，床头油灯暖橙微光为主光、左窗极暗冷蓝雪夜微光`），严禁后续镜头省略时间导致生图模型漂成白天/清晨；② 每条首帧提示词必须原样携带 `scenes.json` 中该状态的 `lighting` 约束，并写明曝光基调（如深夜室内 `-1 EV` 低照度、禁止日光与白亮窗口）；③ 入库前须对比主锚点首帧目视氛围与平均亮度（`luma`），偏差过大必须重抽后再 `register-shot`。

## 三、`drama-ops.mjs` / `flow-gen.mjs` 命令速查

脚本按自身位置定位仓库，可在任意目录运行；`register-*` 会经本地 WebAsset 校验媒体可访问（默认 `http://127.0.0.1:4174`，可用 `WEBASSET_URL` 覆盖），先确认服务在跑。

```bash
# 1. 审计项目与指定章节进度（缺图、超10s分镜、音色、旧提示词残留）
node .agents/skills/drama-production/scripts/drama-ops.mjs audit --slug huigui-xiuxian --chapter 1

# 2. 校验旁白与全部角色 Google Flow 官方音色
node .agents/skills/drama-production/scripts/drama-ops.mjs check-voices --slug huigui-xiuxian

# 3. 登记角色 16:9 六视图（可选附带参考图路径与 Flow 音色；怪物带 --view <quadruped|bipedal|flying>）
node .agents/skills/drama-production/scripts/drama-ops.mjs register-char \
  --slug huigui-xiuxian --char CHAR_01 --variant v_ch0_elder \
  --file <image.jpg> --ref /files/drama/huigui-xiuxian/media/char-CHAR_01-v_modern_shirt-sixview.jpg \
  --voice Schedar

# 3b. 怪物 / 非人形生物：列出视图注册表，或按体态组装定妆图提示词（--write 写回该造型的 viewLayout / prompt / shotPrompt）
node .agents/skills/drama-production/scripts/drama-ops.mjs view-prompt --list
node .agents/skills/drama-production/scripts/drama-ops.mjs view-prompt --form quadruped --desc "<怪物体貌>" \
  --slug huigui-xiuxian --char CHAR_40 --variant v_default --write
#    入库时文件名按视图后缀落盘：-quadruped-view / -bipedal-view / -flying-view（人形仍为 -sixview）
node .agents/skills/drama-production/scripts/drama-ops.mjs register-char \
  --slug huigui-xiuxian --char CHAR_40 --variant v_default --view quadruped --file <image.jpg>

# 3c. 群像 / 背景板角色：一张 16:9 四列图、每列一人；四个 --member 按从左到右顺序各写一人长相+穿搭（恰好 4 条）
node .agents/skills/drama-production/scripts/drama-ops.mjs view-prompt --form ensemble --name 御剑修士 \
  --member "<① 长相+穿搭>" --member "<②>" --member "<③>" --member "<④>" \
  --slug huigui-xiuxian --char CHAR_87 --variant v_default --write
#    shotPrompt 自动变成带编号名册「御剑修士四人组（参考图从左至右①–④）：①…；②…；③…；④…」；
#    分镜只写四人的位置与动作（如「①领飞在前，②③并排居中，④殿后」），不再逐人复述长相
node .agents/skills/drama-production/scripts/drama-ops.mjs register-char \
  --slug huigui-xiuxian --char CHAR_87 --variant v_default --view ensemble --file <image.jpg>

# 4. 登记场景参考图（直线透视空镜；写入 refImageUrl / generatedAt，prompt 与 generationPrompt 走项目 API PUT /scenes）
node .agents/skills/drama-production/scripts/drama-ops.mjs register-scene \
  --slug huigui-xiuxian --scene LOC_12 --state s_default --file <scene.jpg>

# 5. 登记分镜首帧 / 成品视频（--video 会先做首帧对照：成片第 0 帧必须与本镜首帧最像，否则拒绝入库，--force 强制；
   随后自动语音核对并裁掉首尾无人声，结果写入 shot.speechCheck，fail 会打 WARNING；--no-trim 只核对不裁，--no-speech-check 两者都跳过）
node .agents/skills/drama-production/scripts/drama-ops.mjs register-shot \
  --slug huigui-xiuxian --chapter 1 --shot S01-01 \
  --keyframe <kf.jpg> --video <shot.mp4>

# 5a. 批量入库成片：把 flow-gen 下载到 media/flow-downloads/ 的原件（shot-<章>-<镜号>.mp4）一次入库；
     --shots all = 本章所有有首帧的镜头。所有门禁和语音识别都过了才动 media/ 与分镜，一条不过整批不入库；
     识别模型整批只加载一次（逐镜 register-shot 约 16 秒/条的固定开销）；--src-dir 指定其它原件目录
node .agents/skills/drama-production/scripts/drama-ops.mjs register-videos --slug huigui-xiuxian --chapter 1 --shots S02-01,S02-01-C2 [--no-trim] [--force]

# 5b. 道具表（props.json，ID 固定 PROP_nn）：不带 --prop 新建；--file 把参考图拷进 media/prop-<ID>.<ext>
node .agents/skills/drama-production/scripts/drama-ops.mjs register-prop --slug huigui-xiuxian \
  --name "银色公司SUV" --category 载具 --desc "<剧情用途>" --alias "SUV,公司车" --prompt "<出图外观>" --file <ref.png>
#     绑定到分镜：写入 propIds，并给尚未出首帧的镜头重拼 prompt（道具以「道具「名」：外观」排在角色之后）
node .agents/skills/drama-production/scripts/drama-ops.mjs bind-prop --slug huigui-xiuxian --chapter 1 --prop PROP_01 --shots S02-01,S02-01B [--remove]

# 6. 刷新本章分镜 prompt（重写模板版 motionPrompt 并升级旧模板，保留手写版；--force-motion 全量重写并自动备份到 <slug>/.backups/）
node .agents/skills/drama-production/scripts/drama-ops.mjs refresh-prompts --slug huigui-xiuxian --chapter 1

# 7. 拼接本章已出首帧的联络表（默认 media/contact-sheet-ch001.jpg）
node .agents/skills/drama-production/scripts/drama-ops.mjs contact-sheet --slug huigui-xiuxian --chapter 1

# 8. 帧模式出片（只挂首帧；2026-12-01 起出片改用下面的 8b 参考图模式，这里留作 --recover / --attach-check 用）。
   预演 Flow 提交载荷（秒数 / 首帧路径 / motionPrompt；不连浏览器、不计费），去掉 --dry-run 才真跑；
   --attach-check 只演练上传首帧 + 芯片像素比对（不计费）；--recover 不提交，按内容从画廊找回已生成的本镜成片（找不到只记这一镜失败，继续找回后面的）；
   --inflight 2|3 流水线提交（默认 1 = 提交 → 等出片 → 下载 严格串行）：后提交的镜头先出片会按首帧认给对应镜头，
   首帧相像（相关系数 ≥ 0.75，认不出是哪镜）的镜头自动退回串行；单镜失败（Flow 策略拦截 / 上传没发出去 / 超时）不中止整批：
   脚本按「已认领成片 + 新增失败卡 = 在跑条数」把出片的认走、其余记 shot_failed 继续跑，结束输出 ok:false + failed 名单（退出码 2）
node .agents/skills/drama-production/scripts/flow-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S01-01,S01-01B --dry-run
node .agents/skills/drama-production/scripts/flow-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S01-01 --recover
node .agents/skills/drama-production/scripts/flow-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S02-01,S02-01-C2,S02-01B --inflight 2

# 8b. 参考图模式出片（现行默认）：Flow「素材」模式，第 1 张素材 = 本镜首帧，后面 = characterIds 各造型定妆图（--props 再挂 propIds 道具图），
     提示词 = 逐张图的用途说明 + 本镜 motionPrompt；串行提交、认领「提交后新出现的第一条成片」；每张素材上传后与本地文件像素比对，挂错自动撤掉重试；
     --dry-run 只走到挂好素材、填好提示词；出完把页面恢复成「帧 · Omni 1.2 Flash · 360p」。
     素材只用普通图片：不要把 Flow「角色」库的角色当素材。画面里看不见人的镜头加 --no-char-refs 只挂首帧；
     --gap <秒> 提交间隔（默认 60；整段被拦过就拉到 180，宁慢勿密）；--retry-wait <秒> 被拦后隔多久重做一次（0 = 不重做）；
     被「异常活动」连拦的镜头 --skip-blocked 跳过、继续后面的镜头，连着两镜都被拦则整批停手；
     --only-chars S03-01B=CHAR_04;S03-01B-C2=CHAR_28,CHAR_29 镜头绑定很多角色、画面里只看得见几个时只挂看得见的定妆图；
     中途停掉后 --restore-only 只把页面恢复成「帧」模式并清空提示栏（连着几镜都被「异常活动」拦下就停手，过一段时间再试）
node .agents/skills/drama-production/scripts/flow-ref-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S01-01,S01-01B --dry-run
node .agents/skills/drama-production/scripts/flow-ref-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S01-01,S01-01B,S01-02
node .agents/skills/drama-production/scripts/flow-ref-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S02-01,S02-01B,S02-02 --no-char-refs S02-01,S02-01B,S02-02 --gap 60 --skip-blocked

# 9. 合并某场景已出片的分镜成一条 scene-<章>-<场景>.mp4（写回 scenes[].videoUrl；输入未变直接复用；
   各镜音频按 -16 LUFS 静态增益归一、真峰封顶 -1 dBTP，镜头硬切时音量不跳；烧字幕并落同名 .srt，见 9d）
node .agents/skills/drama-production/scripts/drama-ops.mjs merge-scene --slug huigui-xiuxian --chapter 1 --scene SC01

# 9b-comic. 纯漫画首帧审计（纯漫画形式用这个，不查视频）：MISSING=缺首帧，STALE=白模比首帧新（首帧过期），两者出现退出码 1；
#           NOWM=缺白模透视图，TYPE=空镜景别标注可疑（提示复核）；`layout=` 仅参考，用 `--sheet <out.jpg>` 输出白模/首帧并排对照图看图核对构图
node .agents/skills/drama-production/scripts/drama-ops.mjs check-comic --slug huigui-xiuxian --chapter 1 [--sheet out.jpg]
#           生图后逐镜综合审查（含白模对照、邻镜曝光色温跳变；加 --vision 调多模态逐张检查多手/第三臂/多余油灯/边缘残肢/姿势冲突，失败退出码 1）：
node .agents/skills/drama-production/scripts/drama-ops.mjs review-keyframes --slug huigui-xiuxian --chapter 1 [--shots S01-01,S01-06] [--sheet review.jpg] [--vision]

# 9b. 全章首帧对照：每条已入库成片的第 0 帧与本章全部首帧排序，本镜首帧必须排第一且相似度 ≥ 0.75；
#     WRONG=挂错首帧，STALE=排第一但不够像（首帧重出后成片没跟着重做），任一出现退出码 1；LOOK 行只是观感告警
node .agents/skills/drama-production/scripts/drama-ops.mjs check-frames --slug huigui-xiuxian --chapter 1

# 9c. 事件规划审计（改完分镜文本、出图出片之前跑）：REPEAT=同一事件在相邻两镜重演，SFX=事件声跟着整场音效复制到相邻镜，
#     START=visual 写成了正在发生的过程，THIN=人物镜的 visual 缺体态 / 肢体 / 视线 / 表情里的某一类。词表候选，给人复核用，不影响退出码
node .agents/skills/drama-production/scripts/drama-ops.mjs check-events --slug huigui-xiuxian --chapter 1

# 9d. 章节预览与字幕：分镜表右上「章节预览」每次点击先问 preview/status（成片新增 / 替换 / 移除、台词或字幕变化 = 需要更新），
#     需要就弹窗确认再 POST preview：把有成片的镜头按镜序拼成 media/chapter-<章三位>.mp4，没成片的留空跳过。
#     场景预览（scene-runs/<组首镜ID>/merge）与章节预览都烧字幕：文字取 dialogue 原文，时间取成片人声分段
#     （webasset/scripts/drama-speech-segments.py，缓存 media/.subtitles/<成片名>.json，首次约 20 秒），同时落 .srt。
#     每条成片在合并片里定长到整帧、清单 segments 记各段起点——字幕偏移只能按它累加，按探测时长累加会逐镜漂移
# 单镜视频预览的字幕不烧进成片：GET …/storyboards/<章>/subtitles 整章取（同一套分句和时间），前端叠在放大层的视频上；
#     没识别过的成片先列在 pending、服务端在写队列外补识别（约 30 秒），前端每 4 秒再取
curl -s http://127.0.0.1:4174/api/drama/projects/huigui-xiuxian/storyboards/1/preview/status
curl -s -X POST http://127.0.0.1:4174/api/drama/projects/huigui-xiuxian/storyboards/1/preview
curl -s http://127.0.0.1:4174/api/drama/projects/huigui-xiuxian/storyboards/1/subtitles

# 10. 手改某镜 motionPrompt 的起幅描述 / 环境音并标记为手写版（Flow 策略误判时改中性措辞）
node .agents/skills/drama-production/scripts/patch-motion.mjs --slug huigui-xiuxian --chapter 1 --shot S04-04 \
  --start "病榻上的老人安静地躺着…" --ambience "低沉的环境音/远处清脆的铃声"

# 11. 长任务（整场 flow-gen、批量生图）用分离进程跑，再轮询日志，绕开工具单次 10 分钟上限
powershell -NoProfile -File .agents/skills/drama-production/scripts/run-detached.ps1 \
  -Script .agents/skills/drama-production/scripts/flow-gen.mjs -Prefix "$env:TEMP/flow-sc02" \
  -Args "--slug huigui-xiuxian --chapter 1 --shots S02-01,S02-01-C2 --timeout-sec 900"
node .agents/skills/drama-production/scripts/job-wait.mjs <pid> "$env:TEMP/flow-sc02"

# 12. 语音核对：识别每条成片的人声首尾与转写，和剧本逐字比对（漏说 / 重复 / 多说 = fail，需重出）；
     默认只报告；--trim 从下载原件重新裁掉首尾无人声（可重复执行），结果写回 shot.speechCheck
node .agents/skills/drama-production/scripts/drama-ops.mjs check-speech --slug huigui-xiuxian --chapter 1 [--trim] [--shots S02-01B,S04-01]

# 13. 基础白模与摆位出图（详见 webasset/docs/DRAMA-WHITE-MODEL.md）
#     build：layout.json -> base.blend + base.glb + objects.json + overview.png / plan.png / view-*.png，并登记到场景状态
#            （同一空间的时间 / 天气变体 --states a,b 共用一份；批量生产加 --no-register，最后统一 register）
node .agents/skills/drama-production/scripts/white-model.mjs build --slug huigui-xiuxian --scene LOC_12 --states s_default,s_exterior --layout <layout.json>
node .agents/skills/drama-production/scripts/white-model.mjs register --slug huigui-xiuxian --scene LOC_12 --states s_default,s_exterior
#     3D 预览：场景页点白模缩略图打开放大层（飞行 / 轨道相机、机位 / 焦距切换、复制机位直接粘进 staging.json）；缺 base.glb 的旧目录用 export 补
node .agents/skills/drama-production/scripts/white-model.mjs export --slug huigui-xiuxian --scene LOC_12
#     stage：在基础白模上按摆位文件摆替身 / 道具 / 机位，出逐镜透视图 <镜号>.png + camera-check.json（轴线 + 入画 / 遮挡核对）；
#            摆位文件约定在 <项目>/staging/<章三位>/<首镜 ID>.json，--run 直接取，--all 跑本章全部；机位写 frame（主体 + 景别 + 方位）自动解算，camera 显式写的优先；
#            不带 --register 只出图；--register 写回 shot.whiteModelUrl（先备份分镜，列出首帧需重出的镜号，不自动重出），核对有告警要 --force
node .agents/skills/drama-production/scripts/white-model.mjs stage --slug huigui-xiuxian --chapter 1 --run S01-01 [--shots a,b] [--out <dir>] [--register] [--force]
#     status：各场景状态有无基础白模；本章各镜有无透视图、是否过期（基础白模重建后哈希对不上 = staleShots）
node .agents/skills/drama-production/scripts/white-model.mjs status --slug huigui-xiuxian --chapter 1
#     sheet / reframe：批量建完先看总览联络表，主体布景缩成一角的（大地形上的建筑群）按人工布景包围盒收紧取景后重建
#     分区遮罩与手势（Unity AvatarMask 模式，drama-rigs/poses.json）：cast 成员除 base `pose`（standing/walking/combat/kneeling/crouching/sitting/lying/custom）外，
#            可按部位叠加：`lowerPose`（stand/walk/sit/kneel/crouch/lie/lie_bent）、`upperPose`（rest/lie_rest/chest_clutch/carry_waist/carry_chest/weapon_ready/arms_crossed/hands_behind/point_r）、
#            单臂 `armLPose`/`armRPose`（自动左右镜像）、手部 12 骨握持/放松 `handPose`/`handLPose`/`handRPose`（open/relax/cup/grip/fist/point）、`headPose`（neutral/pillow_rest/look_down/look_up），
#            以及通用数组 `poseLayers: [{ mask: "lower|upper|arms|arm_l|arm_r|hand_l|hand_r|head|torso", pose: "..." }]` 与逐骨覆盖 `bones: { "<bone>": [rx, ry, rz] }`。
node .agents/skills/drama-production/scripts/white-model.mjs sheet --slug huigui-xiuxian --out <sheet.png>
node .agents/skills/drama-production/scripts/white-model.mjs reframe --slug huigui-xiuxian --scene LOC_37 --exclude "far"
```

## 四、常见排错

| 现象 | 原因 | 处理 |
|---|---|---|
| 两个角色长得像 | 仅写了年龄体型，未锁定五官差异 | 为每位角色补齐不同脸型/眼型/眉型/鼻型/唇型/肤色后重生成 |
| 同国不同场景画风割裂（如大漠邦国里冒出汉式飞檐或江南樱花，北方王朝混入白墙马头墙） | 缺分国风格锚点与建材/屋顶约束，各镜单靠文字自由发挥 | 在 `design/SCENE-ART.md` 锁定该国风格锚点图、建材形制与禁用元素，带锚点图作风格 `--ref`（并带原场景图锁构图）重出后 `register-scene` |
| 怪物参考图出了人脸、手部特写或站姿 | 直接套用了人形六视图提示词 | 用 `view-prompt --form quadruped\|bipedal\|flying --desc "<体貌>"` 重组提示词重出，`register-char --view` 入库 |
| 群像角色（御剑修士、世家长老等）被出了单人六视图，分镜里永远只有一张脸 | 把 `role=群像·…` 当成特定个人定妆 | 改出群像四列图：`view-prompt --form ensemble --member ×4` + `register-char --view ensemble`，分镜用 ①–④ 写位置与动作 |
| 群像四列图里出现同一人的多角度、或某列挤了两个人 | 成员描述太像，或没写「四人是四个不同的人」 | 四人在年龄 / 脸型 / 体型 / 袍色 / 发型上拉开差异后重出；注册表版式已含约束，不要手写提示词绕过它 |
| 广角首帧墙体地面呈弧形弯曲 | 直接把 360° 全景图作为广角生图参考 | 改引同场景已出平直首帧（微调机位）或先 `ffmpeg v360` 展平底图 |
| Flow 生成时人物乱张嘴或切镜 | `motionPrompt` 缺单镜约束或未标旁白闭嘴 | 加上 `Single continuous unbroken shot, no cuts` 与 `subject does not speak and mouth stays closed` |
| 旁白念不完、单镜超 10 秒 | 原文长段独白未拆分 | 用 `splitSpeechToMaxDuration()` 按意群拆镜，审核每镜预算和实测试听 |
| 成片片头 / 片尾有长段没人说话 | Veo 开口早晚与语速不可控，生成时长必须留安全余量 | 入库时自动裁到人声首尾（`register-shot --video`）；存量成片跑 `check-speech --trim`，不要去压生成时长 |
| `check-speech` 报 `fail`：识别文本比剧本多 / 少了字 | Veo 把半句说了两遍、多说或漏说 | 列入重出清单给用户判断，不直接重出；同音字差异不算，呻吟 / 语气词这类非台词人声（`review`）可接受 |
| `audit` 的 `speechCheck.scriptChangedShots` 非空 | 成片核对之后台词 / 旁白文本又被改写或拆分，成片念的是旧文本 | 列入重出清单给用户判断（镜号 + 新旧台词），不要拿旧的 `pass` 当通过，也不要直接重出；改写或拆分台词后跑 `audit` 取名单 |
| 成片把最后一个分句又说了一遍 / 句尾多出几个字 / 句中结巴 | 台词是以逗号结尾的半句，或带破折号、单镜超过 20 字（实测半句出错率是整句的 4 倍） | 台词写成整句、拆短（`audit` 的 `speechScriptRisk`）；模板会把半句补成「。」、破折号当停顿兜底；仍出错就改写后重出 |
| `flow_failure` 后某镜 `shot_failed`（知名人士 / 有害内容政策） | Flow 内容策略误判：年轻女性正面近景/特写的首帧、临终描写 | 改措辞无效；换中景 / 3/4 侧转、视线不看镜头的首帧后单独重试一次，仍失败列入清单给用户；整批不中止 |
| `shot_failed` 带 `frame upload failed: Uploaded item … never appeared` | 选完文件后上传没发出去（列表里连「正在上传」都没出现） | 脚本 20 秒没见条目已自动重传（`upload_retried`，最多 2 次）；仍失败只废这一镜，单独重跑即可 |
| 脚本被外部打断（CDP 挂起、进程被杀），当时有多镜在生成 | 画廊里的新成片没被认领 | 对在跑名单跑 `--recover`（找不到的镜只记失败、继续），不要重复提交 |
| 前端改后 WebAsset 测试校验不过 | 修改了后端解析或 16:9 约束 | 跑 `npm run test:webasset` 并重启 `node webasset/server.mjs` 后实测 HTTP 200 |
| `flow-gen.mjs` 迟迟没有 `shot_start` 事件 | CDP 连接挂起（偶发） | 终止后重跑；仍挂起用 `browser-automation` 的 rawcdp 单 target 通道排查 |
| `No flow.google.com tab found in CDP Chrome` | Chrome 没开远程调试，或没开 Flow 项目页 | 先开 `flow.google.com/project/<id>` 标签页，再用 `/json/list` 核对 |
| `念白至少需要 N 秒` / `视频提示词缺少完整台词` | 分镜时长低于念白预算，或 `motionPrompt` 没带台词 | 按意群拆镜或改提示词，重跑 `--dry-run` 直到通过 |
| `成片时长不符` / `缺少可覆盖念白时长的音轨` | Veo 实出时长与计划不一致 | 只重跑这一镜，不要整批重跑（先确认该镜是否已扣点） |
| 提交后脚本报错/超时，但 Flow 里成片已生成 | 等待阶段被旧卡片或别的问题打断 | 用 `flow-gen.mjs --recover --shots <镜号>` 按内容从画廊找回，不要重复提交 |
| `register-shot --video` 拒绝入库（`Video frame 0 matches … better than …`） | 成片是从别的首帧生成的（首帧挂错） | 作废该条（归档到 media/rejected/），核对首帧后用 flow-gen 重做这一镜，再 `check-frames` 复核全章 |
| `Attached start frame … does not look like the local keyframe` | 提示栏芯片与本镜首帧像素对不上 | 在计费点击前已中止；先 `--attach-check` 演练，仍不过就核对 Flow 弹层与首帧文件 |
| `设置触发器`、`选择画面图像` 等步骤超时 | Flow 页面改版，中文文案变了 | 只读核对 `references/flow-video.md` 的选择器表，再改脚本 |
| `codex-imagegen.mjs` 报 `CODEX_UNAVAILABLE` | Codex CLI 未安装或未登录 | `codex login status`；必要时设 `CODEX_CLI_PATH` |
| Codex 报 `The '<模型>' model is not supported when using Codex with a ChatGPT account`（`model_not_found`） | Codex 桌面端切换模型会改写全局 `config.toml` 的默认模型，命令行配 ChatGPT 登录不一定能用 | 设环境变量 `HGAME_CODEX_MODEL` 为当前账号可用的模型再跑（2026-12-01 实测 `gpt-6.1-terra`、`gpt-6.1-sol` 可用）；不要改用户的全局配置 |
| Codex 报 imagegen 工具不可用 | Codex 侧 imagegen 能力不可用 | 原样报错给用户，不切换到 ComfyUI 或 API Key |
| `white-model.mjs stage --register` 报「staleKeyframes」非空 | 该镜的 `whiteModelUrl` 换了，已出首帧是从旧白模透视图生成的 | 把镜号列给用户判断，确认后按新透视图重出首帧（成片随之重做），不自动重出 |
| `status` 列出 `staleShots` | 基础白模重建过，逐镜透视图的 `baseHash` 对不上 | 用同一份 staging 重新 `stage` 出图并登记，再看 `staleKeyframes` |
| 白模验证机位整片发黑 / 相机像在地形下面 | 地形 `grid` 的列数与 `xs`、行数与 `ys` 不一致（高度表错位一列会把路面抬高几米） | 对齐 `xs` / `ys` 与 `grid`；路面带要比铺在上面的 `path` 略低 |
