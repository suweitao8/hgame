# Google Flow 分镜视频生成（`flow-gen.mjs` / `flow-ref-gen.mjs`）

脚本用 CDP 接管一台已登录 Google Flow 的 Chrome，按分镜顺序逐镜「锁设置 → 挂素材 → 填提示词 → 点开始生成 → 等新视频 → 下载 → 校验」。本文件是前置条件、载荷口径、计费规则与已知坑；画幅、时长与提示词写法的铁律在 `SKILL.md`。

## 参考图模式（`flow-ref-gen.mjs`，2026-12-01 起的现行方式）

用户 2026-12-01 定：成片用 Flow「**素材**」模式，**第 1 张素材是本镜首帧，后面依次挂角色定妆图**（`--props` 再挂道具图），提示词写清每张图是干什么的。原因是只挂首帧时角色一动样貌就变，把定妆图一起给进去才稳；Flow「帧」模式一次只收一张首帧、挂不了参考图，所以 `flow-gen.mjs` 不再用于出片（只留 `--recover` 找回旧片）。

- 素材顺序：`keyframeUrl` 首帧 → `characterIds` 各造型的 `sixViewUrl` → （`--props`）`propIds` 道具图。每张都现传，传完与本地文件做 128×72 灰度像素比对（相关系数 ≥ 0.7），挂错就撤掉重试；不认库里同名旧图（重出首帧后文件名不变）。
- 提示词 = 逐张用途说明（首帧 =「视频必须从这张图开始并延续它」；定妆图 =「同一人的多视角，脸 / 发型 / 发际线 / 肤色 / 体型 / 服装每帧每角度都保持一致，年龄和特征不变」）+ 本镜 `motionPrompt` 原文。范文写在 `media/flow-downloads/shot-<章>-<镜号>.refmode.prompt.txt`。
- 提交与认领：严格串行，一镜提交后认领「画廊里新出现的第一条成片」；认领前先核对时长（±0.75 秒）和第 0 帧与首帧的相关系数（≥ 0.6），不符的当作无关旧片放过——画廊懒加载会让旧片在提交后才渲染出来、被当成新片（2026-12-01 S02-01-C2 就这样认领到了场景 1 的 S01-06，被 `register-videos` 的时长门禁拦下）。素材模式下成片第 0 帧与首帧相关约 0.87（帧模式 0.9+），`register-videos` 的首帧对照门禁照常能过。单镜约 100–160 秒（两张素材各要 20–25 秒上传）。中途停掉后用 `--restore-only` 把页面恢复成「帧」模式。
- 出完恢复「帧 · Omni 1.2 Flash · 360p」，共用 `flow-gen.mjs` 的 Flow 标签页锁文件（`%TEMP%/hgame-flow-gen-http___127_0_0_1_9222.lock`），两个脚本不会同时动页面。
- **素材只用普通图片**：不要用 Flow「角色」库的角色当素材。
- **内容策略误拒（已退款）**：带定妆图提交时，年轻男女的棚拍人像六视图会被「生成知名人士相关内容」政策误拒（2026-12-01 S03-01、S03-01-C2 挂全明勋 + 姜敏熙定妆图，10 多秒就出失败卡；同一首帧只挂首帧就过）。脚本自动改成只挂首帧重做一次（结果里 `sheetsDropped: true`），再拒就跳过并列给用户；这类镜头的人物一致性只靠首帧，清单里要标出来。失败卡识别看「画廊最前面一张是不是提交后新插进来的卡片」——画廊是虚拟列表，只渲染前十几张，数失败卡个数会漏。
- **「异常活动」拦截**：提示为「我们发现了一些异常活动。请注意，修改页面的浏览器扩展程序可能会导致问题」（已退款），提交后 3 秒内就出现。2026-12-01 实测：09:32 场景 2 前两镜正常，09:40 起连续 10 次提交全被拦——包括换过首帧的 S02-01B（6 次）、S02-01B-C2（2 次），以及 09:32 刚出过片、提示词没变的 S02-01——所以不是某一镜的内容，更像账号 / 会话被临时限制；用户判断是提交频率太高（当天上午帧模式 46 条 + 素材模式 13 条连着出）。撞上后隔 `--retry-wait`（默认 90 秒）重做一次；再拦就 `--skip-blocked` 跳过这一镜，连着两镜都被拦脚本整批停手（`--restore-only` 恢复页面、把标签页还给用户），让账号歇够再拿 1 镜探路（实测：歇 30 分钟仍被拦，离最后一次提交 95 分钟后放行），过了再续，`--gap` 拉到 180——续出时之前被拦的镜头都正常，证实是频率限制；不要硬闯。提交间隔默认 60 秒（`--gap`）。画面里看不见人的镜头（车外镜、空镜、怪物镜）加 `--no-char-refs` 只挂首帧：提示词里一提角色，模型就容易让人出现在画面里。
- 质检口径（用户同日指出）：首帧要逐张跟定妆图对脸和发型（离模先重出首帧），还要看人景比例——人物过大、房间家具画得矮小像缩小模型的首帧不能用（`kf-jobs.mjs` 的 `extra` 里写真实尺度约束、`anchor` 指向全景定场镜）。对脸要对着定妆图本身，不能只在联络表里看相邻镜头像不像：2026-12-01 垂暮徐恩贤在场景 3/4 被带成披肩长发（定妆图是稀疏花白短发），整段首帧重出；`kf-jobs.mjs` 的面孔延续参考因此改成只取同一造型的镜头。首帧还要对照分镜的机位描述（S02-01 分镜是车尾跟拍，首帧画成了车头迎面）。

## 前置条件

| 项 | 要求 | 核对方式 |
|---|---|---|
| Chrome | 开了远程调试（默认 `http://127.0.0.1:9222`），已登录 Flow（ULTRA），并已打开一个 `flow.google.com/project/<id>` 标签页 | `curl -s http://127.0.0.1:9222/json/list` 里能看到该标签页 |
| 本机工具 | 仓库依赖已装（`playwright-core`）；`ffprobe` 在 `PATH` | `node -e "require('playwright-core')"`、`ffprobe -version` |
| 分镜数据 | 每镜有 `keyframeUrl` 且本地文件存在；`motionPrompt` 非空并含完整台词；`durationSec` 在 `(0, 10]` 且不低于念白预算 | `--dry-run`，报错会指出是哪一项 |
| 运行目录 | 任意；脚本按自身位置定位仓库 | — |

## 命令

```bash
# 1) 预演：打印每镜的秒数、首帧路径与将要提交的 motionPrompt，不连浏览器、不计费
node .agents/skills/drama-production/scripts/flow-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S01-01,S01-01B --dry-run

# 1b) 演练：只上传首帧、把芯片与本镜首帧逐像素比对后清空，不提交、不计费（只用首帧生成，不挂尾帧）
node .agents/skills/drama-production/scripts/flow-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S01-01 --attach-check

# 2) 真跑：按 --shots 顺序逐镜提交，每镜完成后再做下一镜
node .agents/skills/drama-production/scripts/flow-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S01-01,S01-01B

# 2b) 找回：提交后脚本报错/超时但 Flow 已出片时不重复提交，按内容从画廊认领本镜成片
node .agents/skills/drama-production/scripts/flow-gen.mjs --slug huigui-xiuxian --chapter 1 --shots S01-01 --recover

# 3) 入库（ffprobe 复核时长与音轨，并做首帧对照：第 0 帧与本镜首帧不像就拒绝，--force 强制）
node .agents/skills/drama-production/scripts/drama-ops.mjs register-shot --slug huigui-xiuxian --chapter 1 --shot S01-01 --video webasset/data/drama/huigui-xiuxian/media/flow-downloads/shot-001-S01-01.mp4

# 4) 全章复核：每条成片第 0 帧与本章全部首帧排序，本镜首帧必须排第一且相似度 ≥ 0.75
#    WRONG = 挂错首帧；STALE = 排第一但不够像（首帧重出后成片没跟着重做）；任一出现退出码 1；LOOK 行只是相邻镜头的光照/观感告警
node .agents/skills/drama-production/scripts/drama-ops.mjs check-frames --slug huigui-xiuxian --chapter 1
```

可选参数：`--out-dir <dir>`（默认 `webasset/data/drama/<slug>/media/flow-downloads/`）、`--cdp-url`、`--project-url`（与当前标签页不符时跳转）、`--timeout-sec`（每镜等待新视频，默认 240）。

`--dry-run` 输出顶层带 `settings`（脚本锁死的设置组合）与 `creditsNote`，每镜带 `estimatedCredits`（按约 1 点/秒外推，只有 6 秒 = 6 点是实测）。

## 缺首帧时先补图

该镜没有 `keyframeUrl` 时 `--dry-run` 直接报错。先按 `SKILL.md`「出分镜首帧」出图、缩放到 `1280×720` 并 `register-shot --keyframe`，再回到本流程。

## 提交内容

- 只提交两样：`shot.keyframeUrl` 对应的首帧文件 + `shot.motionPrompt` 原文。`shot.prompt` 是首帧生图提示词，**不会**发给 Flow。只用首帧生成（不挂「结束」帧槽）：单首帧成片更不容易漂移、更自然，成本也更低。
- 设置被脚本锁死为 `视频 · 帧 · 16:9 · 360p · x1`，时长 = `max(3, ceil(durationSec))` 秒（`planFlowShot`，上限 10）；胶囊文字不是这个组合就直接报错，不会提交。
- 事件流（stdout 每行一个 JSON，`t` = 距启动秒数）：`shot_start` → `start_frame_uploaded`（列表里出现传完的条目；中途关掉弹层重开会打 `picker_reopened`，选完文件 20 秒列表里没出现条目会重传并打 `upload_retried`）→ `start_frame_attached`（`pixelMatch` = 芯片缩略图与本镜首帧的相关系数，< 0.7 中止）→ `shot_prompt_preview`（含锁定后的设置胶囊与提示词）→ `shot_submitted` → `candidate_skipped`（画廊里渲染出来但对不上本镜首帧的旧片）/ `shot_downloaded`（含 `startFrameMatch`/`startFrameRank`）；出问题时 `flow_failure`（在跑名单 + 原因）→ `shot_failed`（被拒 / 没出片的那镜，整批继续）。结束输出 `{ ok, inflight, failed: [镜号], results }`，有失败镜时退出码 2。
- `--inflight N`（默认 1）：1 = 严格串行；2–4 = 同时挂 N 条在 Flow 里生成，提交下一镜（设时长 + 传首帧约半分钟）不再等上一镜出片。后提交的镜头先出片时，候选成片按首帧认给对应镜头（`shot_downloaded.claimedDuring` = 当时在收的镜号）；两张首帧相关系数 ≥ 0.75（认不出是哪镜）时打 `inflight_reduced` 并退回串行。实测（2026-12-01，每镜挂首尾两帧）：并发 2 约 80 秒/镜，并发 3 约 47–55 秒/镜，上限被传帧准备时间卡住；Flow 侧同时生成 3 条没有排队。
- **单镜失败不中止整批**：Flow 的失败卡不带镜号，但每次提交只会让画廊多一张卡（成片或失败卡），所以脚本报 `flow_failure` 后按排除法等「已认领成片 + 新增失败卡」凑齐在跑条数，认领到的是出片的，其余记 `shot_failed`（最多等 5 分钟）；传帧没成（`frame upload failed`）只废这一镜，关弹层、清提示栏后继续下一镜。脚本被外部打断（CDP 挂起、进程被杀）时才需要对在跑名单逐镜 `--recover`，它现在找不到也只记该镜失败、继续找回后面的。
- 产物：`media/flow-downloads/shot-<章三位>-<镜号>.mp4`。成片按内容认领：没见过的卡片先下到 `.cand`，第 0 帧与本镜首帧的相关系数在本章全部首帧里排第一才换成正式文件（`webasset/lib/drama-kf-match.mjs`），随后 `verifyShotVideo` 用 `ffprobe` 核对时长与计划相差 ≤ 0.1s、总长 ≤ 10s、非静音镜的音轨要覆盖念白预算。

## 计费与重试

- 「开始生成」是计费动作。已知点数：`360p · 6 秒 · x1` = 6 点；其余时长按约 1 点/秒外推，准确值以设置面板底部「生成将消耗 N 个点数」为准。
- **真跑前先向用户确认**：镜号列表、每镜秒数、设置组合（`视频 · 帧 · 16:9 · 360p · x1`）、目标 Flow 项目页（当前 CDP 标签页的 `flow.google.com/project/<id>`，不是目标项目就用 `--project-url`）。同时说明旁白音色不受控（见「已知限制」）。开发测试阶段额度充足，不用汇报点数（用户 2026-12-01 明确）；需要重出的镜头一律先列清单给用户判断。
- 脚本每镜只点一次「开始生成」，不自动重新提交。单镜失败不中止整批（见上），跑完看结束输出里的 `failed` 名单：先到 Flow 画廊确认该镜是否其实已生成并扣点；已生成就用 `--recover --shots <镜号>` 找回（不提交、不计费），确实没出片再单独重跑这一镜；不要整批重跑。

## 已知限制

- **Flow 音色**：脚本不操作音色选择，`project.json` 的 `defaultNarratorVoice` 与角色 `voiceId` 是 WebAsset 侧的记录。旁白音色由 Veo 按 `motionPrompt` 中的声线描述生成，跨镜一致性以成片试听为准。对白和旁白只用视频生成时内嵌的音轨，禁止独立 TTS 补配。
- **`connectOverCDP` 偶发挂起**：2026-12-01 在 39 个 target 的 DevSpace Chrome 上出现过 >100s 零输出，同日复测 379ms 正常。长时间没有 `shot_start` 就按挂起处理：终止后重跑；仍挂起再用 `browser-automation` 的 rawcdp 单 target 通道排查，别让它空等。
- **画廊懒加载 + 窗口遮挡**：视频卡未渲染时只有 `img[alt="生成的视频缩略图"]`，渲染后 img 会被换成 `<video>`；Chrome 窗口被其它窗口完全遮挡时不会自动渲染（`Page.captureScreenshot` 也超时），成片早就好了脚本却一直等不到。脚本每轮用 CDP 鼠标逐张悬停前 8 张卡片强制渲染。
- **宽屏下新片不在首位，成片按内容认领**：视口够宽（实测 2560px）时画廊是双列瀑布流，新成片落在哪一列、哪一行没有规律（2026-12-01 一条 6 秒新片落在左列第 2 行），「左上角即最新」的假设会把旧卡片当成本镜成片下载（实测下到过一条 7 秒的 S05-04B-C2 旧片）。脚本不再依赖位置：没见过的 src 先下载，第 0 帧与本章全部首帧排序、本镜首帧排第一才认领（`start_frame_attached` 管提交前，`startFrameRank` 管下载后），对不上的记 `candidate_skipped` 继续等。
- **错误卡按数量判断**：错误卡的位置过滤已去掉（双列布局下画廊左缘 x≈822，旧的 `x<815` 过滤会漏检），提交后 `flow-error-tile` 数量一增加就判失败。
- **生成慢与失败卡**：单人近景 6–10 秒镜约 1–5 分钟，双人对话镜可能更久，单镜超时建议 `--timeout-sec 900`。Flow 侧失败时首格会变成 `flow-error-tile`（如「音频生成失败，请尝试使用其他提示」），脚本检测到新出现的错误卡就按排除法归因（`flow_failure` → `shot_failed`）并继续后面的镜头；被拒的镜单独重试一次，再失败就停下改提示词（2026-12-01 S01-03 小女孩台词镜首轮音频生成失败）。超时退出后成片若才生成，用 `--recover` 按内容取回登记，不要重复提交。
- **选完文件上传没发出去**：点「上传媒体」并选好文件后，素材列表里偶尔连「正在上传」都不出现（2026-12-01 S03-03B-C2 有一帧等了 120 秒；此前 44 次上传从未出现，文件本身正常）。脚本 20 秒没见到条目会重传（最多 2 次，`upload_retried`），仍不出现只废这一镜（`shot_failed` + `frame upload failed`），单独重跑即可。
- **页面是中文 UI，选择器依赖文案**。Flow 改版后脚本会在 `设置触发器` / `选择画面图像` / `开始生成` 等步骤超时，先只读核对下表再改脚本。
- **首帧必须是刚上传的那张**：弹层「选择画面图像」会保留历史上传，重做首帧后文件名不变（`shot-001-<镜号>-kf.png`），按文件名复用旧条目会拿到旧像素；上一镜的帧芯片若没清掉也会静默变成首帧（2026-12-01 S03-02 两种情况都出过：成片是上一镜的老人病榻 + 本镜的水珠提示词）。脚本现在上传前要求提示栏为空、每个进程只上传不按名复用、附加后在页面内把芯片缩略图画到 canvas 与本地首帧逐像素比对（128×72 灰度相关系数，同一张图实测 0.97，不同镜头 < 0.6，`CHIP_MIN_MATCH = 0.7`），任一不满足就在计费点击前中止；日志出现带 `pixelMatch` 的 `start_frame_attached` 才算附加完成。下载后与入库前（`register-shot --video`）再各做一次成片第 0 帧对照，全章复核用 `drama-ops.mjs check-frames`。2026-12-01 场景 4 的 S04-02-C2 就是加固前挂到了 S04-02 的首帧上，时长与音轨都正常，靠这步排序核对才发现。
- **Flow 内容策略误判**：年轻貌美的东亚女性正面近景/特写**首帧**容易触发「知名人士」策略（2026-12-01 S03-02：中景 3/4 侧转首帧通过，正面脸部特写被拒；换成「中景、四分之三侧脸、视线落在手上」后一次通过），临终/死亡描写（「用尽最后力气」「心跳停止」「生机散尽」）会触发「有害内容」策略；失败会退款，改措辞对「知名人士」无效。处理：换更宽/侧转的机位重出首帧，把提示词改成中性措辞（服装只写大类、死亡写成「安静地睡着」），用 `patch-motion` 式手改并把 `motionPromptAuto` 去掉以免被刷新覆盖；每镜最多改一次再试，仍失败就留给人工判断。

## 页面选择器（2026-12-01 实测）

| 元素 | 选择器 / 文案 |
|---|---|
| 提示输入框 | `[role="textbox"]`（placeholder「您希望创作什么？」） |
| 首帧槽 | 文字 `开始` 的按钮；挂上后该槽变成文本为 `cancel` 的芯片（只用首帧，不碰 `结束` 槽） |
| 设置胶囊 | `button[aria-label="设置触发器"]`，文本如 `视频 · 360p · 6 秒 crop_16_9 x1` |
| 设置面板 | `.cdk-overlay-pane`：视频 / 帧 / `16:9` / `360p` / 时长滑块 `input[type="range"]`（值 + 3 = 秒，即 3–15 秒）/ `x1` |
| 首帧上传 | `开始` → 弹层「选择画面图像」→「上传媒体」→「添加到提示」 |
| 提交 | `button[aria-label="开始生成"]`，提示为空时 `disabled` |

画廊静止时不渲染带 `src` 的 `<video>`（懒加载），脚本靠滚到顶部让卡片渲染后再识别新视频。

## motionPrompt 的来源与保护

- 模板版由 `webasset/lib/drama-server.mjs` 的 `buildFlowMotionPrompt()` 生成；手写精修版存在分镜 JSON 的 `motionPrompt` 字段。
- `drama-ops.mjs refresh-prompts` 默认保留手写版；`--force-motion` 会把全章 `motionPrompt` 覆盖成模板，且没有备份。`webasset/data/` 不在 git 里，跑之前先复制一份 `storyboards/<章三位>.json`。
- 写提示词时对照首帧图核对姿势与口型：首帧是闭嘴侧卧，提示词就不能写「伏在床上剧烈喘息」。
