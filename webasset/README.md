# WebAsset · 影视解说与游戏开发

在 HGame 根目录运行 `npm run webasset`。统一使用[角色](http://127.0.0.1:4174/#characters)、[场景](http://127.0.0.1:4174/#scenes)、[音效](http://127.0.0.1:4174/#audio)和[音乐](http://127.0.0.1:4174/#music)。游戏在各自项目工作台预览。

所有角色按设定、高模、精修、动画四阶段组织。查库复用，按稳定 ID 保存原始文件和版本。高模直开主 GLB，精修可切模型与 UV。动画内共用动作选择器切换 3D 与序列帧。归档文件不进入预览选项。

- 引擎库 UnityAsset、Anim58 维护原动作、模型素材、特效、贴花与材质。独立游戏运行不连接 WebAsset。

右上角选择项目后，角色和场景共用筛选，按项目分别记住搜索和已选条目。音效与音乐保持跨项目可用。分类映射保存在本机 `hgame-assets-cn/raw/shared/categories.json`。角色使用稳定 ID，场景按 `scene:<场景ID>`、`project:<工程名>`、原工程名依次匹配。

音乐页提供[纯音乐提示词与曲库评估](docs/MUSIC-LYRIA4.md)，可复制单条或导出完整 CSV。补缺方案独立于已入库音频。

### 复用

通过 `npm run lib -- stats` 清点音频和共享包，`npm run lib -- search campus --type scene` 查场景，`npm run lib -- use character brass-v1 --game <项目> --dry-run` 预查，移除预演参数复制。从同一角色档案查看各版本，导出时按版本 ID 选择。未配帧表的图集仅供参考。确认授权后再跨项目使用。

共享包在本机 hgame-assets-cn/raw/shared/ 下。index.json 为数组，单条含 type（character 或 scene）、id、name、project 和 files。目录按 type/id/文件名放置。每个文件记 name、sha256，预览图另记 size 为宽高数组，左右片依次排列。新版本用新 ID，文件名限英文数字、下划线、点、连字符。保留授权说明、原稿、配套数据和未验证项。共享目录不入 Git。Universal Sound FX 的独立 WAV、Unity 元数据与 manifest.json 位于 raw/universal-sound-fx/，不依赖原 Unity 工程。音乐、长音轨和短音效通过 music、stream 和 sfx 检索。

角色包使用 characterId 关联稳定档案 ID。没有源档的角色也可只登记包，后续按 ID 归并。files 内用 stage 指明 design、high、refine、motion 或 bake（历史 rig 归动画），序列帧按动作分图，每帧保留最小透明边界、脚底锚点、双脚和位移。production 数组可记录仅供查阅的文件，path 为 shared 内相对路径，version 为显示版本。场景左右片按 files 顺序横拼。已有独立正面全身稿标 designStage=front，四列选稿才用 selected + column。序列帧表可用 times 数组按帧记录持续 tick 数，fps 此时为每秒 tick 数。

## 功能

- 角色搜索、仅填写名字即可新增角色、查看角色道具和性格。
- 最多 4 张参考图：本地上传、剪贴板粘贴、删除。
- 高模和精修右上角显示 GLB 的顶点与三角面数量，顶点包含 UV 和法线拆点。所有网格都可切换线框，有蒙皮的模型可显示骨骼。
- 新动作统一 8 FPS，保留完整源片、实际时长、关键接触与位移。正式骨骼 GLB 标记 actionModel，用 STEP 持帧。animation.extras.clip、图集 actionId 与 actions 清单 id 一致，共用 times/fps 时序。切换预览保留动作、帧和播放状态。
- 序列帧按动作归档。首张图的 `sequence` 指向 shared 内的 JSON，含 fps 与 frames。每帧使用 rect、framePivot、可选 travelX 及从零开始的 page。多页用 pages 列出同包文件名，后续图页标注 `continuation: true`。角色包的 previewBounds 为所有动作共用的左、上、右、下边界，相对于根点。按点采样播放，点击切换适应窗口与原尺寸。

### 角色设定与选稿

先查资料、附件与版本包。已有定稿直接用，已有合格三视图或模型继续下游。

1. **四列正面全身稿**。仅在原创造型尚未选定时执行。一次生成一张一行四列的合图，四列分别是四个不同设计。保持正面、全身、统一比例和中性表情，手脚完整可见。候选阶段不制作三视图。
2. **选定方案**。从左到右按 1–4 编号。用户选定或明确接受推荐后，保留合图和选中列的独立原稿。固定脸型、轮廓、服装、配色及标志性细节。切换页面或查看其他列不会变更定稿。
3. **三视图**。只用选中的单人稿作为造型依据，同一张合图内完成建模视图。写实 CG 方形合图，铜哨水平 T 姿。上排正面和朝右正侧，下排通栏顶视，直腕，掌心朝下，五指分开。保存整图和单视图，并记录方向。历史试验稿注明实际角度。
4. 三视图核对后再用它制作高模，继续精修、低模拓扑、UV、纹理、绑定、动画和序列帧。已有历史资产据实登记，不强制补图。

在共享包的 production 数组中使用 `stage: "design"`。用 `designStage` 区分 `casting`（合图）、`selected`（定稿）和 `views`（三视图）。定稿记录整数 `column` 和合图的 `sourceSha256`，三视图的 `sourceSha256` 指向定稿。每张图另存自身的 `sha256`，用 `caption` 显示选中列或方向。未标注的旧图仅作参考。WebAsset 展示入库记录，选稿由制作时确认，页面不发起生图。

角色索引位于 `assets/characters/index.json`，图片位于相应角色的 `images/` 和 `generated/` 目录。网站只允许通过本机 API 访问登记图片；`assets/` 原始目录不会作为静态网站公开。迁移时完整复制了 15 个角色、54 张已登记图片；原 GameHub 的历史文件不删除，作为可恢复副本，但后续**只编辑 WebAsset 中的数据**。

## 漫剧场景

[场景生成流程](docs/DRAMA-SCENE-WORKFLOW.md)记录从核对分镜、按需补充场景状态到生图、入库和首帧选图的步骤。

## 3D 模型导入与后续生成集成

只接收 **glTF 2.0 二进制 `.glb`**（每个文件最多 150MB），纹理和几何数据必须内嵌；暂不支持需要独立贴图/`.bin` 文件的 `.gltf`，也不内置 Draco 等专用压缩解码器。使用 Blender 等软件导出 GLB，保留 UV 和 Run 动画片段，上传到对应角色的「高模」或「低模」。高模与低模分别存储，上传新的同类型模型只会替换该类型的旧记录，不影响另一类型。

模型索引保存在 `assets/characters/index.json` 的各角色 `models.high` / `models.low` 中，实际文件在 `assets/characters/<角色ID>/models/`。上传接口供未来模型生成流程直接调用：

```text
POST /api/character-models?characterId=<角色ID>&mode=high|low&name=<文件名.glb>
Content-Type: model/gltf-binary
Body: GLB 二进制内容
```

上传后模型立即登记，刷新角色页即可查看。模型文件只通过已登记文件白名单下的 `/files/models/` 路由读取；目录本身不会作为静态网站公开。目前角色库没有预先生成的高模或低模，未上传之前会显示空状态，不展示虚构模型。

## AI 功能依赖

「AI 补充资料」和「AI 生图」沿用原有本地 Codex CLI 工作流。请先安装并登录 Codex CLI。生图依赖 Codex 内置 imagegen 能力；工具不可用时会报错，不会切换到第三方服务。生成结果通过原生流程导入 WebAsset 的角色目录。无需浏览器 API Key。

本仓库包含仅供本机研究使用的用户提供角色图像；不要默认认为素材具有公开再分发或商用授权。不要未经确认发布到公网。

## 验证

`npm test` 运行站点服务、角色索引、图片路由和双形态数据持久化的测试。
