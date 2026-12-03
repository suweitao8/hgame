# WebAsset 漫剧场景生成流程

## 从分镜确定出图范围

1. 查本章原文、分镜、前后相连的镜头和现有场景库。用实际拍到的地点、状态和机位列单。能复用已验收的参考图时直接复用。
2. 记录每项使用的镜头、地点 ID、状态 ID、季节、时段、天气、光向和固定地标。原文有明确设定时沿用，缺省季节用春季，缺省时间用白天。同一地点确认有白天和晚上戏份时各建一个状态。黄昏、雪、雨或其他状态在镜头需要时增补。
3. 相关地点先定公共布景。同一栋房子共用建材、窗格、墙体方向、相通门与院外地标。同一时空共用季节、天色、天气与光向。跨年、回忆等时间跳切按分镜标明，保留足以识别同一地点的结构。
4. **同国同域美术风格统一**：在 `design/SCENE-ART.md` 先为每个国家/大区指定风格锚点图与建筑形制、建材、屋顶、窗格、植被与背景地貌约束（如沙漠异域邦国统一砂岩拱门平顶与棕榈沙丘，禁止混入汉式飞檐或江南白墙樱花）。同国新场景或修图必须把该国风格锚点图作为参考图传入，确保跨场景一眼同属一域。

## 生图、验收、入库

1. 先用 Codex 内置 ImageGen 做最常用机位的普通直线透视空镜。采用项目画幅和统一摄影设定。给出机位、可见地标、朝向、天气和真实光源。室内窗外要连到看得懂距离的实体地面、篱笆、树或建筑。场景制作停用 360° 全景、鱼眼和拼接。
2. 同址变体引用已验收主图，固定结构、陈设与镜头，修改实际需要的时间、天气或物件状态。相关房间与相邻外景复用共同地标和材质。反打等换机位需求补普通透视图，复杂空间用同一白模核对。
3. 在原尺寸核对门窗、梁柱、光照、物件数量和场景连贯性，在缩略图核对构图和辨识度。局部返修明确修改区域、可见景物及锁定的光向和几何。
4. 使用版本化文件保存验收图，将场景与状态写回项目数据。新增状态优先保留现有 ID 和参考图，已绑定的分镜继续按本场需要选择拍摄状态。图片上传用项目 API 的 `POST /media`，读取项目下现有场景后，以完整列表提交 `PUT /scenes`。两条接口的前缀均为 `/api/drama/projects/<项目 ID>`。
5. 每个场景状态**先建基础白模**（空景：墙体、门窗、固定陈设、地标、光源位，不含角色），再做分镜。对照验收图与 `generationPrompt` 写 `layout.json`，`white-model.mjs build` 用 Blender 无头生成 `base.blend`、总览图与俯视图并登记到场景状态（`whiteModelUrl` / `whiteModelFile` / `whiteModelPrompt`，场景页可看）。同一空间的时间、天气变体共用一份。用与验收图同机位的验证视图核对地标位置关系，`audit` 的 `scenes.missingWhiteModel` 列出缺口。格式、构件表与摆位出图见 [DRAMA-WHITE-MODEL.md](DRAMA-WHITE-MODEL.md)。

## 分镜交接

### 连续场景的机位与光照

先按剪辑顺序确定每段实际连续的地点和时空状态。同一地点切走再回来时，从新的接点重新规划。全场先定人物和关键物件的站位、灯的实际位置、动作或视线轴线，以及轴线两侧各自的机位。选一张能看清这些关系的基准镜。基准镜可晚于开场镜播放。

角色对话镜遵循 **180° 轴线正反打（Shot-Reverse-Shot / OTS）**：先用建立全景或双人关系中景确立左右站位与视线轴，随后双方发言时在**轴线同一侧**对称切机位（A 在左向右看带 B 虚焦肩背 ↔ B 在右向左看带 A 虚焦肩背，同属同一 `side` 不越轴），随情绪由宽过肩推进到单人近景/特写，避免多人轮流「各自正面独自入画」。同角色同机位连续发言合并在同一分镜 `lines` 中。

在分镜 JSON 的 `continuityRuns` 以 `firstShotId` 标记连续场，填写 `anchorShotId`、`layout`、`axis`、`sideA`、`sideB`、`lighting`。`shots` 里的 `id` 按播出顺序，每镜写 `side`（`a`、`b`、`on`）及 `framing`。从第二镜起，`match` 交代前镜收尾与本镜起幅共用的姿态、视线、动作或道具状态。

有连续运动时，写 `motion: { subject, in, out }`，其中方向是成片在银幕里的方向（`left`、`right`、`away`、`toward`、`still`）。同一主体的 ID 跨镜一致。短暂刹停或插镜后仍沿用已建立的行进方向。确有剧情转身时写 `motion.turn`，拍清主体如何转向。用全景建立新方向时写 `reestablish`。镜内连续过轴还要标记 `exitSide`，首帧沿用起始机位侧。剧情光线变化写 `lightChange`，并以 `lightChangeAt: 'shot'` 标记镜内变化，或以 `'cut'` 标记切点变化。检查时沿用原有场景材质、光位与曝光，也要确认这些变化接剧情。

1. 跑 `check-continuity` 检查整章计划。出图走 `kf-chain --run <场首镜ID>`，先出基准镜，再按镜序出本场。每镜继承同一张空间和灯位基准图，紧邻前镜用于接动作、视线与道具。
   - 摆位分两步：场景的基础白模只放固定陈设（见上文第 5 步）；到分镜阶段再为每个连续场写 `staging.json`，在 `base.blend` 上放角色替身、道具和每镜机位（可带镜内运动、门的开合）。机位可以先在场景页的白模 3D 预览里飞出来：放大层用「测试」页同款的飞行 / 轨道相机，选好焦距后「复制机位」直接得到 `camera` 的 `at / look / lens`。以人物视线或行进方向定轴，`white-model.mjs stage` 出各镜实际机位的透视图并在 `camera-check.json` 里核对机位相对轴线的位置与进出画方向，同场机位须在同一侧。看过图后 `--register` 把透视图登记到 `shot.whiteModelUrl`。首帧生成使用它作为首张构图参考，写实基准镜负责材质和灯光，紧邻前镜负责接动作与道具。基础白模重建后，`white-model.mjs status` 会把哈希对不上的透视图列为 `staleShots`，需要重新摆位。
2. 用 `review-continuity --stage keyframes --work-dir <出图暂存目录>` 拼图。逐切对照人物的银幕左右、角色朝向、光源、脸侧受光和地标。修完的镜头放回整场复核。按素材原文件登记后，用同一命令移除 `--work-dir` 生成登记版对照。审看当前版本后加 `--approve` 记录通过。调整计划或更换首帧后重新审看。
3. Flow 素材模式为有计划的场次检查整场首帧通过记录，继承同一机位与接点，并记录实际提交的首帧版本。成片入库后，用 `review-continuity --stage video` 查看每镜入点、四分点、中央和末帧，并按镜序播放。重点看镜内有无车辆倒行、人物突然掉头，以及剪辑点有无视线翻转或亮度跳变。平均亮度和色温用于定位，画面复核后才加 `--approve`。正式场景合片会检查对应版本的成片审看结果，场景与章节预览可播放待修镜头。

```powershell
node .agents/skills/drama-production/scripts/drama-ops.mjs check-continuity --slug <slug> --chapter <n>
node .agents/skills/drama-production/scripts/kf-chain.mjs --slug <slug> --chapter <n> --run <firstShotId> --work-dir <dir> --dry-run
node .agents/skills/drama-production/scripts/drama-ops.mjs review-continuity --slug <slug> --chapter <n> --run <firstShotId> --stage keyframes
node .agents/skills/drama-production/scripts/drama-ops.mjs review-continuity --slug <slug> --chapter <n> --run <firstShotId> --stage video
node .agents/skills/drama-production/scripts/white-model.mjs stage --slug <slug> --chapter <n> --staging <staging.json> [--register]
```

### 素材交接

入库前按播放顺序并排复核同一场景状态的相邻首帧。用 `drama-ops.mjs contact-sheet --slug <slug> --chapter <n>` 查看联络表，用 `check-frames` 的 `LOOK` 提示定位曝光或色温变化。可将两镜的亮度直方图放在同一刻度下比较，并取相同人物和布景材质（如脸、枕套、被面）确认。门打开、闪电、换机位带入更多明亮背景时，按画面和剧情判断变化是否合理。定出基准帧后优先让同场镜头延续光向、色温与人物曝光，再用漫画预览回看实际切点。

按三个步骤制作视频。先核对逐镜念白和时长，再为选定分镜生成视频，最后核验成品后入库。

审片先从正式分镜制作漫画预览。每镜使用分镜首帧、按角色绑定生成的语音和剧本原文字幕。已核对的音轨可复用，成片响度统一到约 −19 LUFS。使用 [AI Studio 配音技能](../../.agents/skills/aistudio-drama-tts/SKILL.md) 导出单场和整章速览。发布后在分镜页点右上「章节预览」播放整章，或点场景行「场景预览」播放独立裁切的片段。**强制规程**：任何分镜增删拆并、台词/旁白文本改动、配音重录或首帧图更新，都会使已有 `tts-preview` 失效并导致「章节预览」变灰禁用、场景行「▶ 场景预览」隐藏；必须在当轮改动内补齐或重映射受影响分镜音频并立刻执行 `render-preview.py` + `publish-preview.mjs` 刷新发布（确认 `voicePreview.upToDate === true`），绝不允许改完后让用户无法预览。

当前为纯漫画形式，暂不进入动态制作；视频相关流程保留备用。纯漫画分镜不做运镜与 10 秒时长限制（仅带 `videoUrl` 的视频镜保留 10s 校验），分镜表去掉「参数」列，景别与画面构图直接在「画面描述」中约束；「场景 / 角色」列仅显示名称，不附加状态名。

漫画预览与单镜/场景视频都可以在播放条右侧切换倍速。默认 1×，可选 1.25×、1.5×、1.75× 和 2×。同一页面内打开下一段预览时沿用当前倍速。

1. （仅动态视频模式）旁白先按句子和意群拆分。预计 12 秒的旁白至少拆成两镜，各自保留对应画面。预算包含中文语速、标点停顿和结尾留白。拆分及 Flow 提交共用预算，动态单镜硬上限 10 秒。较长的口播分镜优先从自然停顿处分开。
2. 首帧提示词交代起始画面。视频提示词分开写画面动作和声音。画面按起始、中段、收尾三段写出连续动作和运镜，沿用首帧人物、机位和光线。旁白和传音在画外完整念对应的一段，画面人物保持闭嘴。人物对白保持口型同步。生成前核对完整台词和提交时间。
3. 下载后用媒体探测检查长度与音轨。入库前试听每句头尾，核对无漏字、无串词及停顿自然。音轨存在和时长正确只能证明文件具备播放条件，完整念白以实际试听为准。

已有人工分镜的章节按原镜号逐镜校正。拆镜后把原有首帧留在对应的原镜，续镜使用新镜号和独立画面。WebAsset 保存会补足短于念白预算的时长，超过 10 秒的内容需先拆镜。Flow 提交沿用分镜时长，按整秒向上取整。

入库后，分镜表的「视频」列以该镜首帧作封面显示成片，点击弹出单镜预览窗（原生控制条：拖动进度、调音量、全屏；Esc 或点遮罩关闭）；「画面」列仍是整章时间线连播。尚未生成的镜头在「视频」列显示「待生成」。表格顶部不再放汇总栏，场景统计下沉到场景行。

分镜表按相邻镜头实际引用的地点与状态分组。连续的同地点、同状态镜头可以跨过剧情段落边界。中间切到其他地点或状态时另起一组。每组顶部汇总显示场景名、镜数、时长和成片进度，点击场景名可收起边框内的分镜。已有至少三条成片时显示「场景预览」，按镜序合并该组已有视频并标出缺失镜号。单镜视频从各自的「视频」列观看。

分镜表合并走 `POST /api/drama/projects/<slug>/storyboards/<章>/scene-runs/<组首镜ID>/merge`。服务端按同一规则查找分组，生成 `media/scene-<章>-run-<起始镜序号>.mp4` 和输入清单，输入未变时复用。现有 `merge-scene` 命令仍用于整段剧情成片。Flow 成片音频采样率可能不同，合并会统一到 24fps 和 48k 立体声，并按 **−16 LUFS** 应用静态增益，真峰上限为 −1 dBTP。输入清单保存每镜的测量值和增益。

表格右上角的「成片预览」把本章已有成片按镜序拼成一条 `media/chapter-<章三位>.mp4`，没成片的镜头留空跳过。每次点击先问 `GET /api/drama/projects/<slug>/storyboards/<章>/preview/status`：相对上次合并有成片新增、替换、移除，或台词 / 字幕有变化时弹窗说明原因，确认后才重新拼接，否则直接播放。场景预览和章节预览都会烧字幕：文字取分镜 `dialogue` 原文（识别结果只用来定时间，不上屏），时间取该成片里识别到的人声分段（`webasset/scripts/drama-speech-segments.py`，FunASR VAD，结果按文件缓存在 `media/.subtitles/`；识别不可用时退回 `speechCheck` 的整段人声区间），每条不超过 16 字、底部居中、微软雅黑，同时落一份同名 `.srt`。每条成片在合并片里定长到整帧（只补不裁，最多补 1 帧），清单的 `segments` 记录各段起点，字幕按它偏移，拼接处不会累积漂移（之前按探测时长累加，到第 4 场已错开 1 秒以上）。单镜视频预览也带字幕，但成片本身不动：打开分镜表时前端整章取一次 `GET /api/drama/projects/<slug>/storyboards/<章>/subtitles`（与合并片同一套分句和时间，附字号 / 底边距比例），放大层按播放进度把字幕叠在画面上；还没识别过的成片接口先列在 `pending` 里并退回 `speechCheck` 的时间，服务端在写队列之外补识别（56 条约 30 秒），前端每 4 秒再取，放大层开着也会自动补上。识别缓存 `media/.subtitles/<成片名>.json` 记人声分段、时长与画面尺寸，算法版本号变了会整体重识别。

可在 HGame 根目录先预览实际提交的提示词和秒数。去掉 `--dry-run` 才会连接 Flow 网络会话进行生成。下载和 `register-shot --video` 都会用 `ffprobe` 检查成片，并做**首帧对照**（`webasset/lib/drama-kf-match.mjs`）：把成片第 0 帧与本章全部首帧缩成 128×72 灰度图算相关系数排序，本镜首帧必须排第一、且相似度 ≥ 0.75（`STALE_MATCH`），否则拒绝入库（`--force` 强制）：排不上第一是挂错了首帧（WRONG），排第一但不够像是首帧重出后成片没跟着重做（STALE，实测旧成片只剩 0.03–0.62，正常 ≥ 0.85）。Flow 弹层会保留全部历史上传，一旦挂错首帧，成片就是别的镜头，而时长与音轨都正常，只有这步能发现；全章复核用 `drama-ops.mjs check-frames --slug <slug> --chapter <n>`。提示栏若残留上一轮的首帧芯片或旧提示词，脚本会先点「清除提示」再按提示栏容器定位帧芯片的 cancel，不依赖固定视口坐标；挂上首帧后还会把芯片缩略图与本地首帧逐像素比对（相关系数 ≥ 0.7），不过就在计费点击前中止。宽屏下 Flow 画廊是双列瀑布流、新片不在首位，脚本按内容认领成片（对不上本镜首帧的卡片直接跳过），提交后出错可用 `flow-gen.mjs --recover` 从画廊找回已生成的片子而不重复扣点。

**光照与人物延续**：首帧是逐镜独立生成的，光位没锁时特写会被模型打成正面美颜光、近景按文字走逆光，同一场景里逆光/顺光会交替出现，人物脸型也会漂移（2026-12-01 第 48→49 镜）。两层约束：① 场景状态上的 `lighting`（光照锁定：一段光位/色温/曝光描述，场景页可查看，随 `PUT /scenes` 保存），`composeShotPrompt` 把它拼进该状态所有镜头的提示词；② `kf-jobs.mjs` 默认把同场景状态的前一镜首帧作为第一张参考图，再加一张同角色最近的特写/近景/中景首帧稳住面孔，提示词末尾加「光照与色调严格延续参考图里的前一镜头」。按顺序重出用 `kf-chain.mjs`（前一镜刚出的首帧立即成为后一镜的参考）。`check-frames` 同时输出观感告警（`LOOK` 行：相邻同场景状态镜头的中心区域曝光比与色温偏移同时跳变），只是提示人工看一眼。首帧换了，对应成片必须重做，否则 `check-frames` 会判 WRONG。

**事件只演一次**：滑坡、白光吞没、闭眼、踹门这类一次性事件只能分配给一个镜头（旁白/台词讲到它的那一镜），相邻镜头只呈现它发生前或发生后的静止状态（2026-12-01 第 9/10 镜各演了一次滑坡、第 11/12 镜各演了一次白光吞没、第 44/45 镜各闭了一次眼）。分镜文本四个字段各司其职：`visual` 是这一镜的**起始状态**，写成状态不写过程（不写「正在/骤然/瞬间/随后/最后」），事件镜写事件发生前一刻，上一镜的 `endVisual` 就是这一镜的 `visual`；`visual` 还要写具体——`composeShotPrompt` 把它原样拼进首帧提示词，写笼统了出图只能靠模型脑补姿势神态（2026-12-02 第 1 章 50 个人物镜里 48 个太简），所以每个出场角色的体态与朝向、左右手各在何处、头与视线、眉眼嘴表情都要逐个写清，人物之间的左右前后与距离也要写；`motionAction` 只写这一镜内发生的变化，已经发生在首帧或上一镜里的事不再写；`endVisual` 是事件完成后的状态；`sfx` 只列这一镜里真实发生的声音——环境声可以延续，事件声（急刹、崩塌、闪爆、踹门、出鞘、心跳停止）只出现在事件镜，不要把整场音效原样复制到每一镜。视频提示词模板会把 `visual` 当作「首帧状态」交给 Flow，所以 `visual` 里写了正在发生的事件，成片就会从事件中途起画、下一镜再演一次。改完分镜文本、出图出片之前跑 `drama-ops.mjs check-events --slug <slug> --chapter <n>` 复核：`REPEAT` 是同一事件在相邻两镜重演，`SFX` 是事件声复制到相邻镜，`START` 是 `visual` 写成了正在发生的过程，`THIN` 是人物镜的 `visual` 里体态 / 肢体 / 视线 / 表情有一类整段没写到（词表候选，不影响退出码）。

**机位与空间约束**：运动主体（车、马、奔跑的人）必须在分镜的 `directing` 字段里写清机位在主体哪一侧、看到哪一面、主体朝向与行进方向，整组镜头站在同一侧。`directing` 随 `PUT storyboards` 保留，`composeShotPrompt`（首帧）与 `buildFlowMotionPrompt`（视频）都会拼入；视频提示词另有通用约束「整镜机位不换边、主体保持首帧的朝向与行进方向」。背景：2026-12-01 盘山公路组的首帧一镜车头朝向镜头、一镜车尾朝向镜头，成片里车一镜之内先「正开」后「倒开」；同时环境音里写了「山石崩塌/白光闪爆」，Veo 把音效画成了塌方和爆炸。所以事件声只写在事件镜，运动主体的镜头先写 `directing` 再出首帧，首帧 `extra` 覆盖与 `directing` 保持同一侧。

```powershell
node .agents/skills/drama-production/scripts/drama-ops.mjs audit --slug huigui-xiuxian --chapter 1
node .agents/skills/drama-production/scripts/flow-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S01-01,S01-01B --dry-run
```

每个状态用 `prompt` 保存分镜可以复用的环境描述，用可选 `generationPrompt` 保存实际生成场景图的完整提示词。`refImageUrl` 指向验收图，`generatedAt` 记录该图的生成时间。空镜、画幅、镜头规格及生图排除项放在 `generationPrompt`。场景页可展开完整生图提示词。

每个镜头用 `地点ID:状态ID` 指定 `sceneStateId`。先确认状态和版本，再将对应的环境参考图与必要的角色、道具图传入首帧生成。镜头文本写清构图与剧情动作。WebAsset 的场景跳转显示分镜指定的状态。

## 道具表

分镜里反复出现、需要跨镜保持一致的物件（载具、秘籍、肥皂、兵器等）登记在项目的 `props.json`（ID `PROP_nn`），WebAsset 漫剧页有独立「道具」tab（侧栏列表 + 参考图 + 出图提示词 + 本章绑定它的分镜）。分镜用 `propIds` 绑定道具，保存分镜时保留该字段（只校验格式，不强制已登记）；`composeShotPrompt` 会把道具以 `道具「名称」：外观` 的形式排在角色描述之后、镜头描述之前，所以出首帧前先 `bind-prop`，再把道具参考图和角色六视图、场景空镜一起作为 `--ref` 传给生图。

```bash
node .agents/skills/drama-production/scripts/drama-ops.mjs register-prop --slug huigui-xiuxian --name "银色公司SUV" --category 载具 --desc "…" --prompt "出图外观" --file suv-ref.png
node .agents/skills/drama-production/scripts/drama-ops.mjs bind-prop --slug huigui-xiuxian --chapter 1 --prop PROP_01 --shots S02-01,S02-01-C2,S02-01B,S02-01B-C2
```

接口：`GET /api/drama/projects/<slug>` 返回 `props`；`PUT /api/drama/projects/<slug>/props`（`{ props: [...] }`，字段 `id/name/category/desc/aliases/prompt/refImageUrl/generatedAt`，ID 重复或不符 `PROP_数字` 返回 400）。

交付前检查本章实际使用的状态都有正确图像，能从 WebAsset 打开原图，相关机位和同一时空能互相对照。重新核对新状态对应的镜头引用。已有首帧如需跟随新场景图调整，按实际需要单独更新该镜。

## 角色批量改名

制作端把规则保存在项目的 `design/CAST-LOCALIZATION.json`。其中 `characters` 是角色列表，每项包含 `id`、原本名 `from`、新本名 `name` 和可选的 `terms` 称呼映射。`phrases` 可以记录全项目适用的完整短语，`chapters` 可以按 `001.md` 这类文件名限定有歧义的对白和简称。

```sh
node webasset/scripts/localize-drama-cast.mjs --slug <项目ID>
node webasset/scripts/localize-drama-cast.mjs --slug <项目ID> --apply
node webasset/scripts/localize-drama-cast.mjs --slug <项目ID> --restore <备份名>
```

预览列出受影响的文件和已挂音视频的分镜文本差异。同一个称呼归属多个角色时，操作会停止。应用会保留角色和造型 ID、素材链接及旧音轨的转写证据，旁白或台词变更后把已有语音核对标记为待复核。备份在项目的 `.backups/` 下，保存原文件、校验值和需更新语音的镜头。恢复会验证这些文件仍是应用后的版本或原始版本，遇到之后的编辑会停止。
