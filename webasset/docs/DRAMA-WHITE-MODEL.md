# WebAsset 漫剧 3D 白模制作与复用规范（场景 · 角色 · 道具总纲）

## 〇、三类 3D 白模资产制作逻辑总纲

所有漫剧分镜白模统一按**真实米制（Z 向上，`-Y` 主机位朝 `+Y` 看）**生产，场景、角色、道具三类资产各司其职、单源复用、互不串改：

| 资产类型 | 唯一真值源 | 模型精度与形态标准 | 色彩边界 | 分镜摆位（`staging.json`）写法 |
|---|---|---|---|---|
| **1. 场景基础白模** | `media/white-model/<LOC>/<state>/layout.json` → `base.blend` / `base.glb` | 声明式建筑/地形/门窗/固定陈设/光源位；**严格空景无人、无随身道具**；同址不同时段共用一份 | **纯灰阶材质**（`plaster`/`wood`/`stone`/`ground` 等），为角色和道具留出绝对对比底色 | 仅通过 `sceneId` + `stateId` 引用，可按镜开关门（`doors`）或隐藏遮挡构件（`hide`） |
| **2. 角色白模** | `characters.json`（`template` / `height` / `build` / `color`）+ `public/models/drama-rigs/*.glb` | 人形采用 **Anny `notoes` 高精素体库（24,540 三角面，光滑着色，20 骨标准蒙皮）**，按性别/胖瘦/年龄自动路由 9 档素体（`male` / `broad` / `heavy` / `slim` / `female` / `female_slim` / `elder` / `child`）；非人形走 `fox`/`golem`/`hydra`/`flying` 专属骨架 | **15 色高饱和鲜明区分色**，严禁 `slate`/灰白黑；同镜严禁撞色 | 只需写 `actor` / `at` / `yaw` / `pose` 与内置预设（`armRPose: "hold_blade_low"|"hold_item"`、`handRPose: "grip"|"fist"|"cup"`），**严禁覆写身高体型，严禁每镜乱猜手写歪骨骼** |
| **3. 关键道具 3D** | `props.json`（`model` / `size` / `scale` / `attach` / `color`）+ [build-props.py](../../.agents/skills/drama-production/scripts/build-props.py) 自建 `media/props/prop-<ID>.glb` | 真实米制低中模（地面物件底面 `z=0`、载具车头 `+Y`、兵器沿 `+Z` 伸出且握心 `z≈0.18m`）；手部附着自动剥离角色身高缩放，严格保持 `1:1` 真实米制防止穿模 | **15 色高饱和鲜明区分色**，严禁 `slate`/灰白黑；与同镜角色互不撞色 | 只需写 `{ id, at, yaw }` 或 `{ id, attach: { actor } }`；**`props.json.model` 强制优先于占位 `shape`**，挂点复用 `attach.preset`（`blade_low_r` / `blade_ready_r` / `book_l` / `basket_r`） |

> 升级/重建全套 9 档高精度人形素体库命令：
> `python .agents/skills/drama-production/scripts/anny-rig.py --build-library webasset/public/models/drama-rigs`

---

## 一、场景基础白模（layout.json）

每个场景状态先有**基础白模**（空景：墙体、门窗、固定陈设、地标、光源位，不含角色），分镜阶段再在它上面摆替身、道具、机位出逐镜透视图，作为首帧生成的第一张构图参考（`shot.whiteModelUrl`，`kf-jobs.mjs` 已按它出图）。

- 声明式布局 `layout.json` 是唯一源文件；Blender 无头按它生成 `base.blend`（可编辑）、`base.glb`（场景页 3D 预览）、`objects.json`（构件清单 + 布局哈希 + 机位）、`overview.png`（剖面总览）、`plan.png`（俯视）、`view-*.png`（验证机位）。
- 同一空间的时间 / 天气变体（如 `s_default` + `s_dusk`）共用一份：文件落在首个状态的目录，其余状态指向同一组文件。
- 单位米，Z 向上。约定**主机位在 -Y 一侧朝 +Y 看，+X 为画面右**；俯视图里 +Y 朝上。白模只做几何与占位，Workbench 棚灯出图、白底、灰阶材质。

工具：`.agents/skills/drama-production/scripts/white-model.mjs`（调 `white-model.py`）。

```bash
# 建 + 登记（--states 的首个状态决定目录；--layout 指定的文件会拷进目录）
node .agents/skills/drama-production/scripts/white-model.mjs build --slug <slug> --scene LOC_12 --states s_default,s_exterior --layout <layout.json>
# 批量生产时各任务只建不登记（--no-register），最后统一写入场景表
node .agents/skills/drama-production/scripts/white-model.mjs register --slug <slug> --scene LOC_12 --states s_default,s_exterior
# 状态：各场景状态有无基础白模；本章各镜有无透视图、是否过期（基础白模重建后）
node .agents/skills/drama-production/scripts/white-model.mjs status --slug <slug> --chapter 1
# 批量建完看总览联络表：主体布景缩成一角的用 reframe 收紧（按人工布景包围盒取景后重建；远景剪影用 --exclude "前缀" 排除）
node .agents/skills/drama-production/scripts/white-model.mjs sheet --slug <slug> --out <sheet.png>
node .agents/skills/drama-production/scripts/white-model.mjs reframe --slug <slug> --scene LOC_37 --exclude "far"
# 补导出 3D 预览用的 base.glb（早期建的目录；build 现在会一起产出），不带 --scene 补齐全部
node .agents/skills/drama-production/scripts/white-model.mjs export --slug <slug> --scene LOC_12
```

产物目录：`webasset/data/drama/<slug>/media/white-model/<LOC>/<首个状态>/`。登记写入场景状态的 `whiteModelUrl`（总览图）、`whiteModelFile`（`.blend`）、`whiteModelPrompt`（= `note`，场景页「白模说明」）。Blender 路径：`--blender` > 环境变量 `HGAME_BLENDER` > `.hgame.local.json` 的 `model3d.blenderPath` > PATH。

### 3D 预览

场景页点白模缩略图打开 3D 放大层，几何是 `base.glb`（分镜视图状态：梁和吊顶可见、比例网格不导出），画面固定 16:9。相机操作与「测试」页同一套：**飞行**（右键拖动看、WASD 移动、Q/E 升降、Shift 加速、滚轮调速、L 锁定准星）和**轨道**（拖拽环绕、滚轮缩放），速度按场景尺度自动定（小房间 2 m/s，大场地 30 m/s）。控制条：

- 机位下拉 = 总览（Blender 总览相机）、layout `views` 里的验证机位、俯视；数字键 1–9 直接切，R 回到当前机位。
- 焦距下拉改镜头；「复制机位」把当前机位按 `staging.json` 的 `camera` 格式（Blender 坐标 + 焦距）写进剪贴板，可直接粘进分镜摆位。
- 「顶梁」开关显示 / 隐藏总览里隐藏的顶梁和吊顶（默认隐藏，室内看剖面）。
- 悬停 / 点选构件显示名字，F 聚焦到它；点四周黑色区域或 Esc 关闭。

## layout.json

```jsonc
{
  "schemaVersion": 1,
  "sceneId": "LOC_12",              // 须与 --scene 一致
  "stateId": "s_default",           // 须与 --states 的首个状态一致
  "name": "徐知远木屋（卧室 + 肥皂作坊 + 院子）",
  "kind": "interior",               // interior | exterior
  "note": "白模说明：一段中文，空间、尺寸、固定陈设、门窗与光源方向、朝向约定、门 id",
  "overview": { "az": 225, "el": 52, "lens": 32, "margin": 1.08, "at": [0, 0, 0], "target": [0, 0, 0] },  // 可选：覆盖总览取景（az 机位方位角，el 仰角）
  // 大地形外景默认按全部构件取景，布景会缩成一角：改写 "overview": { "target": [布景中心的地面点 x,y,z], "size": [布景宽, 布景深], "height": 30 } 只按布景取景，远处地形照常渲染但不必入画
  "views": [ { "id": "ref", "at": [0, -17.5, 1.45], "look": [0, 10, 1.45], "lens": 40 } ],                // 可选：验证机位 -> view-ref.png
  "objects": [ /* 构件 */ ],
  "lights": [ { "id": "oil-lamp", "label": "床头油灯（暖）", "kind": "point", "at": [0.27, 2.83, 0.95] } ]
}
```

构件公共字段：`id`（唯一，必填）、`type`、`label`（中文名）、`mat`（灰阶分类）、`hide`（在哪些视图隐藏：`overview` / `plan` / `shot`，如顶梁 `"hide": ["overview", "plan"]`）、`repeat`（`{ "count": 5, "step": [0, 0.85, 0] }`，仅 box / cyl / sphere / rock / tree；**石头不做等距复制，而是逐份变化的散布**，见下）。

| type | 字段 | 锚点与说明 |
|---|---|---|
| `box` | `at`, `size [x,y,z]`, `rot`（绕 Z 度数）, `anchor` | `at` = 底面中心（`anchor: "center"` 为几何中心） |
| `plane` | `at`, `size [x,y]` | 0.02 厚薄板（水面、苔斑） |
| `cyl` | `at`, `r`, `h`, `rTop`（圆台 / 圆锥）, `segments` | `at` = 底面圆心 |
| `sphere` | `at`, `r`（数或 `[rx,ry,rz]`） | `at` = 球心 |
| `rock` | `at`, `size`, `seed`, `jitter`, `subdiv`, `rot`, `smooth`, `vary` | `at` = 底面中心；顶点抖动的二十面体，岩块用（默认 `smooth: true` 平滑着色，避免低模折面污染生图）。带 `repeat` 时每份都重新生成：沿 `step` 错位、三轴各自缩放、换朝向、换抖动种子——同样的岩块等距排下去会成格子，当参考图会把这个规整感带给生图；确实要等距复制的（路标石之类）写 `"vary": false` |
| `wall` | `from [x,y]`, `to [x,y]`, `h`, `t`, `openings []` | 墙中线两端。`openings`：`{ "kind": "door"｜"window", "at": 距 from 的距离, "w", "h", "sill", "lattice": true, "paper": true, "id", "label" }`；门生成可旋转的铰链（`id` 供摆位时开关） |
| `room` | `at [x0,y0]`, `size [sx,sy]`, `h`, `t`, `walls { s/e/n/w: [opening] }`, `omit []`, `cutaway []`, `floor`, `ceiling` | 四墙 + 地板（`ceiling: true` 加吊顶，总览 / 俯视隐藏）。`walls` 里开口的 `at` 用**绝对坐标**（南北墙量 x、东西墙量 y）。`omit` 省略某侧墙（共用墙另用 `wall`）；`cutaway` 的墙在总览 / 俯视隐藏（剖面，默认 `["s", "w"]`） |
| `roof` | `at`, `size`, `h`, `ridge`（`x`｜`y`）, `overhang`, `z` | 人字屋顶，`at` = 屋檐矩形一角（支持 `[x,y]` + `z` 或 `[x,y,z]`） |
| `building` | `at`, `size [x,y,z]`, `roof`（`gable`｜`chinese`｜`flat`）, `ridge`, `roofH`, `overhang`, `plinth`, `mat`, `roofMat` | **推荐建筑原语**：底面中心 `at` + 墙体 + 自动对齐屋顶（+可选石台基），从根上杜绝屋顶悬空与错位；**严禁用 `ramp` 拼屋顶** |
| `terrain` | `at`, `size`, `grid [rows(y)][cols(x)]`, `xs?`, `ys?`, `subdiv`, `smooth`, `z`, `amp` | 高度表（米，绝对 z）；`xs` / `ys` 给控制点绝对坐标（不等距），省略则等距。网格顶点落在控制点上，崖沿、路缘能精确成型。建好后登记高度函数供 `drape` 贴地 |
| `path` | `points [[x,y,(z)]…]`, `w`, `z`（抬高）, `drape` | 带状路面 / 河道 / 标线 |
| `fence` | `points`, `h`, `spacing`, `post`, `rails [离地高度…]`, `drape` | 护栏 / 篱笆 |
| `tree` | `at`, `h`, `trunk`, `canopy [x,y,z]`, `pine`, `style`（`bent_pine`）, `lean [dx,dy]`, `fork`, `drape` | 单棵树；地标古松/崖松优先用 `style: "bent_pine"`（曲干 + 分叉主枝 + 扁平层叠松冠），替代生硬直立圆锥 |
| `forest` | `at`, `size`, `count`, `seed`, `h [lo,hi]`, `gap`, `avoid [[x,y,r]…]`, `pine`, `drape` | 成片树木（按 seed 确定性撒点）；`avoid` 是不种树的空地（角色站位、机位处） |
| `stairs` | `at`, `size [宽,进深]`, `steps`, `h`, `dir` | `at` = 第一级落脚边中点，向 `dir`（`+y/-y/+x/-x`）上升 |
| `ramp` | `at`, `size`, `h`, `dir` | 楔形斜坡，`at` = 坡脚前缘中点 |

灰阶分类 `mat`：`plaster` 墙 / `ground` 地面 / `wood` 木构 / `furniture` 家具 / `soft` 布草 / `stone` 石陶 / `paper` 纸 / `metal` 金属 / `water` 水 / `foliage` 树冠 / `cloth` 旗布 / `asphalt` 沥青 / `paint` 标线 / `bark` 树干。

光源 `lights`：白模不打真实灯光，只记灯位与清单（`point` / `area` / `sun`，`sun` 可给 `dir` = 光线行进方向），供摆位时核对光向。

### 写布局的要求

1. 依据：场景状态的 `prompt` / `generationPrompt` / `lighting`、场景参考图（`refImageUrl`）；本章已用到该状态的，再对照 `continuityRuns[].layout` 与已出首帧。
2. 尺度真实：门 0.9×2.0 m、桌高 0.75 m、栏杆 1.0–1.1 m、人高参照 1.7 m；总览图里 1 m 网格可用来核对。
3. 空景无人物、无生物；反复出现且随镜头变化的物件（载具、随身道具）不进基础白模，摆位时作为 `props` 放入。
4. 验收：在 `views` 中必填与 AI 场景参考图同机位的 `ref` 机位产出 `view-ref.png`（`register` 自动优先登记为场景 `whiteModelUrl`，场景页「3D 预览」默认亦落于此平视近景）；运行 `build` 须满足 `geometryWarnings === []`（零悬空屋顶、零陷地屋顶、零树穿屋檐），再与 AI 图做 50% 叠图并在场景页 3D 预览绕飞核查细节。
5. 地形高度表的列数要与 `xs` 一致、行数与 `ys` 一致（错一位会把路面抬高几米）；路面带要比铺在上面的 `path` 略低。
6. 棚灯下近掠射角的远山会发黑并透出白缝，朝向灯的大平面会发白：远景山、雾层只在验证视图里可见（`hide: ["overview", "plan"]`）或干脆不建，洞腔、岩肩这类大平面的明暗交给首帧。
7. `overview.at` 硬写机位时别低于地面或水面（镜头钻到面片下面，整屏是它的背面）；大地形外景优先用 `overview.size` + `target` 取景。

## 道具 3D 低模与自动复用（`props.json`）

关键道具（兵器、载具、容器、文书、特色陈设）统一用 Blender 程序化脚本 `.agents/skills/drama-production/scripts/build-props.py` 自建真实米制低模 `.glb`，落入 `<项目>/media/props/prop-<PROP_ID>.glb`，并在 `props.json` 中固化 3D 规格，实现跨分镜与 WebAsset 道具页一站式复用：

```bash
# 生成项目道具 GLB 并顺带渲染 3/4 预览图供目视验收（可加 --only PROP_01,PROP_05 局部重出）
blender --background --factory-startup --python-exit-code 2 \
  -P .agents/skills/drama-production/scripts/build-props.py -- \
  --out-dir webasset/data/drama/<slug>/media/props \
  --preview-dir <临时预览目录>
```

- **建模与坐标约定**：米制单位、Z 向上、外法线统一朝外；地面/桌面摆放道具底面贴齐 `z=0`；载具以 `+Y` 为车头正前；手持兵器沿 `+Z` 伸出、握柄中心约在 `z=0.18m` 方便 `hand_r` / `hand_l` 骨骼抓握；按部件给分区材质（WebAsset 道具页「3D预览」呈现清晰结构，进入 `white-model.py` 分镜摆位时自动覆写为 `props.json` 的高对比区分色）。
- **`props.json` 3D 规格字段**：支持 `model`（如 `media/props/prop-PROP_05.glb`）、`shape`、`size [w, l, h]`、`scale`、`attach`（默认骨骼挂点 `{ bone, offset, grip, rot }`）与 `color`；WebAsset `#drama` 道具页支持直接编辑（`PATCH /api/drama/projects/:slug/props/:propId`）并点「3D预览」交互查看。
- **摆位单源强制复用（`props.json.model` 绝对优先于 `shape` 占位）**：`white-model.mjs stage` 会强制从 `props.json` 继承正式 3D 道具模型（`model`）、`size`、`scale`、`color` 与默认 `attach`——**只要 `props.json` 已登记 `model`（`.glb`），代码层会自动忽略 `staging` 中残留的 `shape` 占位或旧第三方路径**（除非单镜显式声明 `modelOverride: true`），严禁出现“建了道具 3D 却退回方块占位”的脱节。写 `staging.json` 时，已在 `props.json` 建好 `.glb` 的道具只需写 `{ "id": "PROP_01", "at": [...], "yaw": 0 }` 或 `{ "id": "PROP_05", "attach": { "actor": "CHAR_02" } }`，严禁再写 `shape` 或重复写第三方模型路径。
- **验收门禁**：每次新建或修改道具 `.glb` 后，必须先看 `--preview-dir` 产出的预览图确认轮廓、比例与法线无误，再验证 WebAsset `/files/drama/<slug>/media/props/prop-<PROP_ID>.glb` 返回 `200`。

## 分镜摆位（staging）

基础白模建好后，每个连续场写一份摆位文件，约定放在 `<项目>/staging/<章三位>/<首镜 ID>.json`：打开 `base.blend`，按分镜摆替身、道具、机位，核对轴线与入画遮挡，出逐镜透视图。

```jsonc
{
  "sceneId": "LOC_12", "stateId": "s_default",
  "name": "s01",                                  // 可选，输出目录名；缺省用首镜镜号
  "side": "B",                                    // 缺省轴线侧（自动选机位方向时用）
  "actors": { "CHAR_01": { "label": "徐恩贤（暮年）" } }, // 身高/体型/模板（height/build/template/size/tails/heads/color）以 characters.json（及分镜绑定造型）为唯一真值源，staging.actors 不得与之冲突；推荐省略由程序自动继承
  "allowCross": ["S03-04B"],                      // 允许跳轴的镜号
  // 命名锚点：坐标 [x,y,z]、{"on": "构件 id"}（基础白模该构件包围盒的顶面中心）、{"mark": "名"}，都可再加 offset [dx,dy,dz]
  "marks": { "pillow": { "on": "pillow" }, "bed-head": { "on": "mattress", "offset": [-0.45, 0, 0] }, "door-inner": [3.3, 1.83, 0] },
  // 场次级默认摆位：每镜只写变化的条目（按 actor / 道具 id 整体替换），without 列出不出现的
  "cast": [ { "actor": "CHAR_01", "at": [2.3, 2.6, 0.68], "pose": "lying", "yaw": 180 } ],
  "props": [ { "id": "PROP_04", "at": "stool", "size": [0.38, 0.28, 0.2], "yaw": 0 } ],
  "doors": { "inner-door": { "angle": 0 } },
  "shots": [
    {
      "id": "S01-03",                             // 分镜镜号；frames 缺省按时长 × 24
      "frame": {                                  // 语义化取景 → 自动解算机位（camera 显式写的 at / look / lens 优先）
        "subjects": ["CHAR_01", "CHAR_26"],       // 要收进画面的替身 / 道具（缺省 = 本镜全部）
        "size": "全景",                           // 8 档标准中英文：大远景/ews(12m) 远景/ls(5m) 全景/fs(2.35m) 中全景/mls(1.55m) 中景/ms(1.05m) 近景/mcu(0.68m) 特写/cu(0.42m) 大特写/ecu(0.22m)，兼容旧键 wide/full/medium/close/insert，或直接写画幅高度米数；自动按景别解剖高度定注视点
        "lens": 21.5,                             // 缺省按景别
        "from": -12,                              // 机位相对主体的方位角（度）：0 = 主体正南朝北看，90 = 正东朝西看；缺省按轴线垂线自动选
        "height": 1.45,                           // 机位高（米）
        "lookHeight": 1.0,                        // 全景时注视点至少抬到这个高度
        "offset": -0.35                           // 主体落在画面横向的位置：-1 左缘 … 0 居中 … 1 右缘
      },
      "cast": [ { "actor": "CHAR_01", "at": "bed-head", "pose": "sitting", "yaw": -25 }, { "actor": "CHAR_26", "at": "door-inner", "yaw": 162 } ],
      "props": [ { "id": "PROP_04", "at": [3.0, 1.93, 0.72], "size": [0.38, 0.28, 0.2], "yaw": 162 } ], // 载具可用 shape:"suv"；妖兽可用 shape:"fox"|"quadruped"（可写 tails）/ "serpent"|"hydra"（可写 heads）/ "flying"（均支持 color，+Y 为正前方）
      "doors": { "inner-door": { "angle": -90 } },                         // 门开启角（度，铰链旋转，正负看俯视）
      "hide": ["courtyard fence"],                                         // 本镜隐藏的布景构件 id
      "without": ["CHAR_26"]                                               // 本镜不出现的场次级默认替身 / 道具
    },
    {
      "id": "S01-06",
      "camera": { "at": [1.62, -0.39, 1.49], "look": [1.9, 2.6, 0.8], "lens": 22, "roll": 0, // roll 荷兰角（度，可选）
                  "move": { "to": [1.62, -0.72, 1.49], "lookTo": [1.9, 2.6, 0.85] } },   // move = 镜内终点（线性关键帧）
      "axis": [[0.82, 2.6, 0.79], [2.99, 2.04, 1.19]]                        // 可选，缺省取前两名替身头部连线
    }
  ]
}
```

替身与非人形角色白模模板（**`cast` 统一以 `+X` 为正前方，`yaw=0` 朝 `+X`**；`props` 仍以 `+Y` 为正前方）：

- **模板、身高与高对比颜色标准**：在 `characters.json`（及 `variants[]`）为每个角色固化 `template`（`humanoid` | `fox` | `quadruped` | `golem` | `serpent` | `hydra` | `flying`）、`height`（0.3–30 m）、`build`（`average`/`male`/`female`/`slim`/`child`/`elder`/`broad`）、**`color`**（15 色高饱和鲜明区分色：`blue`/`red`/`orange`/`yellow`/`green`/`cyan`/`plum`/`rose`/`coral`/`amber`/`teal`/`olive`/`purple`/`indigo`/`crimson`）、以及非人形专属的 `size [w,l,h]` / `tails` / `heads`；在 `props.json` 同样为关键道具绑定不撞色的鲜明 **`color`**（如 `red`/`yellow`/`cyan`/`green`/`plum`）。**因为白模场景本身是灰阶，严禁给任何角色或道具指定 `slate`（银灰）/ 灰 / 白 / 黑色**；同镜内所有入画角色与道具严禁使用同色系，`white-model.mjs stage` 会自动继承 `props.json` 颜色并核对同镜颜色冲突，`composeShotPrompt` 与 `kf-jobs.mjs` 会自动在提示词及分镜画面描述里注入「白模中某颜色角色/道具 = 具体名称」的一对一映射；`stage` 与 `audit-cast` 会强制校验跨分镜身高与体型比例零漂移，且 `root.scale` 锁死 `(1,1,1)`。
- **姿势、手势与可复用持械/持物抓握预设**：
  - `humanoid`（人形）：`pose` 支持 `standing` / `sitting` / `lying` / `crouching`（`at` 分别是脚下 / 坐面 / 脚底），`gesture` 支持 `rest` / `hold` / `raise`。
  - **可复用动捕全身/手臂/手势预设（严禁手敲骨骼欧拉角凑姿势）**：
    - `pose`（单一事实源 `webasset/public/models/drama-rigs/full-poses.json`，由 UE5 `Anim58` 35 套 AAA 级动捕动画经解剖学正交基闭环重定向至 Anny 20 骨，支持自由叠加手势与持械）：
      - 站立与运动：`standing`、`mc_idle`、`mc_walk`、`mc_run`、`mc_breathe_heavy`、`mc_grab_knees`、`mc_arms_crossed`（抱臂傲立）、`mc_wall_lean`（靠墙）、`mc_tired`、`mc_wave`、`mc_drink_idle`
      - 武侠持刀/剑：`martial_blade_stance`（沉腰提刀三七步）、`martial_blade_overlook`（宗师临渊背影）、`mc_sword_idle`（持兵戒备）、`mc_sword_block`（举兵横挡）、`mc_sword_crouch`（持兵潜伏）、`mc_sword_charge`（运功蓄力）、`mc_sword_down`（重伤倒地）、`mc_wudang_chop` / `mc_wudang_slice` / `mc_wudang_stab`（武当劈/斩/刺）、`mc_blade_idle` / `mc_blade_combat` / `mc_blade_slash`
      - 徒手格斗：`mc_boxer_guard`（护颌架势）、`mc_wingchun_strike`（冲拳）、`mc_punch`
      - 对话与情绪：`mc_talk_serious`（严肃交谈）、`mc_talk_furious`（怒斥）、`mc_talk_listen`（倾听）、`mc_talk_sad`（悲伤）、`mc_talk_laugh`（大笑）、`mc_talk_whisper`（低声耳语）、`mc_bow`（行礼）、`mc_point_warn`（指人警告）、`mc_sit_bed`（床沿端坐）、`mc_scared_crouch`（蹲跪求饶）、`mc_scared_stand`（惊恐退缩）
    - `armLPose` / `armRPose`：`rest`、`guard_low`、`hold_blade_low`（单手垂握长刀/重刀）、`hold_blade_ready`（持刀斜前戒备）、`hold_blade_shoulder`（扛刀）、`hold_item`（自然持物/托书）、`carry_waist`、`carry_chest`、`chest_clutch`、`raise`、`point`、`behind`。
    - **普通场景图 → 3D 地编匹配工具**：内置 `round_platform`（圆形石台/演武台）、`arc_pillars`（圆弧阵列石柱/战旗柱）、`chinese_roof`（单/重檐歇山飞檐屋顶）、`stairs` 等古建原语；支持 `white-model.mjs stage ... --overlay-ref <普通直线透视场景图>` 额外输出 50% 半透明叠图 `*_overlay.png` 核对透视与结构对齐（不污染正式白模图，严禁使用 360° 全景图）。
    - `handLPose` / `handRPose`（单一事实源 `webasset/public/models/drama-rigs/hand-poses.json`，全部由 UE5 `Anim58` 真实手部动画经解剖学掌面正交基重定向求解至 Anny 15 骨独立手指，左右手自动对称、0 穿模）：`open`（自然展掌）、`relax`（自然垂手微曲，`MM_Idle`）、`palm_flat`（微展摊掌，`DrinkingFemIdle01`）、`cup`（半握托杯/扶书，`DrinkingFemIdle01`）、`grip`（标准兵器环握，掌心留柄腔，`SwordAnimsetPro`）、`fist`（标准紧握拳，大拇指贴扣食指中节外侧，`Unleashed_Boxer`）、`point`（单指指向，`TauntsPack`）、`sword_finger`（仙侠双指剑诀，`TauntsPack`）。
    - **已验收姿态库与四视图验尸（推荐标准流）**：人形角色统一用 `pose: "custom"` 搭配 `webasset/public/models/drama-rigs/verified-poses.json`（经 4 视角 `pose-check` 验收的纯净骨骼库，支持 `poseBase`、`lowerPose` + `upperPose` 分区叠加、`blendPose: { pose, weight }` 权重混合，以及 `bones` 增量覆盖）。新创姿势先用 `pose-check` 输出正/右侧/3/4/顶视 4 宫格与贴地/扭转体检，过审后可用 `pose-save` 沉淀入库。
    - 道具 `attach.preset`（写在 `props.json` 的 `attach` 中全项目自动复用，单镜只需写 `"attach": { "actor": "CHAR_02" }`）：`blade_low_r` / `blade_low_l`（垂握长刀）、`blade_ready_r` / `blade_ready_l`（斜举持刀）、`blade_reverse_r`（反手握刃）、`book_r` / `book_l`（单手托书）、`basket_r` / `basket_l`（提篮/提灯）。
  - `fox` / `quadruped`（三尾妖狐 / 四足兽）：`pose` 支持 `standing` / `crouching` / `prowling` / `sitting` / `lying` / `rearing`，`gesture` 支持 `rest` / `snarl` / `raise`（各姿势严格保持骨段定长与截面不变）。
  - `golem`（木石机关傀儡）：方形木雕面甲、宽厚倒梯形胸甲 + 凸出胸口机关核、块状双肩平台与粗长垂地双臂；`pose` 支持 `standing` / `crouching` / `sitting` / `lying` / `carrying`，`gesture` 支持 `rest` / `hold` / `carry` / `raise`。
  - `serpent` / `hydra`（单/双头巨蟒）：螺旋盘踞蛇身 + S 形昂起躯干 + 分叉蛇首与信子；`pose` 支持 `standing` / `coiled` / `rearing` / `crouching` / `striking` / `lying` / `resting`，`gesture` 支持 `rest` / `raise` / `strike`。
  - `flying`（飞禽）：`pose` 支持 `standing` / `flying` / `soaring` / `crouching` / `lying`，`gesture` 支持 `rest` / `raise`。
- `move` 是镜内终点（仅位移/转角，严禁缩放），`appearAt` / `leaveAt` 是入画 / 出画的帧（相对镜首）。每镜的替身和道具只在自己的帧段可见，不会叠进别的镜头。

机位两种写法：`frame` 只说「拍谁、多大、从哪个方向」，距离由画幅高度和焦距反推（`画幅高 = 距离 × 传感器高 / 焦距`），没有 `from` 时在轴线指定一侧按垂线方向挑视线不被布景挡住的方向；房间小、`wide` 把机位推出墙外时，改小 `size` 或 `lens`（核对会报「被某面墙挡住」）。全景这类以房间为主体的镜头直接写 `camera` 更稳，3D 预览里飞好的机位用「复制机位」粘进来。

```bash
# 查看已验收姿态库 / 四视图验尸（正面+右侧+3/4+顶视 4 宫格 + 贴地与关节告警）/ 沉淀新姿势入库
node .agents/skills/drama-production/scripts/white-model.mjs pose-list [--layer full|lower|upper]
node .agents/skills/drama-production/scripts/white-model.mjs pose-check --pose kneel_right --strict
node .agents/skills/drama-production/scripts/white-model.mjs pose-check --lower lower_stride --upper upper_hold_blade_ready --hand grip --strict
node .agents/skills/drama-production/scripts/white-model.mjs pose-check --staging <staging.json> --shot S04-01B --actor CHAR_01 --strict
node .agents/skills/drama-production/scripts/white-model.mjs pose-save --staging <staging.json> --shot S04-01B --actor CHAR_01 --name kneel_right --layer full --label "单膝跪地"
# 校验全项目角色身高体型标准与全章 staging 跨分镜一致性
node .agents/skills/drama-production/scripts/white-model.mjs audit-cast --slug <slug> --chapter 1 --strict
# 一站式全章五维白模门禁（缺失/过期/越轴/姿势红线/构图漂移/道具悬空/边缘裁切汇总）
node .agents/skills/drama-production/scripts/white-model.mjs audit-chapter --slug <slug> --chapter 1 --strict
# 摆位文件在约定位置时不用 --staging；出图到 media/white-model/<章三位>/<name>/（已存在则自动 -v2、-v3），不动分镜
node .agents/skills/drama-production/scripts/white-model.mjs stage --slug <slug> --chapter 1 --run S01-01
node .agents/skills/drama-production/scripts/white-model.mjs stage --slug <slug> --chapter 1 --run S01-01 --guides  # 额外输出三分线+中心十字参考图 *_guides.png（不污染正式白模图），并校验每镜 composition 声明
node .agents/skills/drama-production/scripts/white-model.mjs stage --slug <slug> --chapter 1 --run S01-01 --video   # 同时渲染缩放锁定的白模预览视频（preview.mp4 + <镜号>.mp4）
node .agents/skills/drama-production/scripts/white-model.mjs stage --slug <slug> --chapter 1 --staging <staging.json> [--shots a,b]
node .agents/skills/drama-production/scripts/white-model.mjs stage --slug <slug> --chapter 1 --all          # 本章全部摆位文件
# 看过 camera-check.json 与逐镜图后登记：写每镜 whiteModelUrl（先备份分镜），并列出首帧需重出的镜号（不自动重出）
node .agents/skills/drama-production/scripts/white-model.mjs stage --slug <slug> --chapter 1 --run S01-01 --register
```

产物：`<镜号>.png`（镜首帧的透视图，1280×720）、`staged.blend`（整场可回放的摆位动画）、`camera-check.json`（每镜解算出的 `at` / `look` / 焦距、轴线侧别、离视线轴 / 动作轴的最近距离、镜内是否跨轴；逐主体的入画位置 `x`（0–1）、是否在画内、视线被哪个构件或替身挡住）。轴线侧别：`A` = 机位在前两名替身连线的左侧，`B` = 右侧，`ON` = 轴上。

`--register` 遇到告警（机位分布在轴线两侧、镜内跨轴、点名主体画外或被挡）默认不登记，确认机位无误后加 `--force`；被拦下的那次也会出图，落在同名的输出目录里供核对。

登记后 `kf-jobs.mjs` / `kf-chain.mjs` 把 `shot.whiteModelUrl` 固定为第一张参考图（构图、透视、比例、遮挡按它），基准镜只参考材质与灯光，紧邻前镜衔接姿态与道具。出图后端默认是 Codex `image_gen`；Codex 额度用尽时 `kf-chain.mjs … --backend flow` 改走 Flow 的 Nano Banana（`flow-image.mjs`，见 `drama-production` skill）。基础白模重建后，`status` 会把哈希对不上的逐镜透视图列为 `staleShots`，需要重新摆位。
