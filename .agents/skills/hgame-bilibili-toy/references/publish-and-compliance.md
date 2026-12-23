# Bilibili Toy 打包、权限、合规与发布规范

整合官方 `/toy/publish/guide`、`/toy/publish/sdk`、`/toy/publish/sdk/cli`、`bilibili/toy` CLI 与 2026-12-23 安全规范升级。

---

## 1. 压缩包与路径硬标准

| 规则 | 标准 | 原因 |
| --- | --- | --- |
| **包体入口** | `index.html` 直接位于 ZIP 根目录（扁平包） | 避免目录层级歧义导致上传/预览失败 |
| **入口 `index.html` 体积** | **<= 1 MB**（1,048,576 bytes 未压缩） | 服务端硬拦截（`307000`），预览阶段即驳回；脚本/数据/图片须外置 |
| **非入口 HTML 体积** | **< 12 MB**（建议） | HTML 不像静态资源走强缓存，过大会拖慢每次打开 |
| **资源路径** | 全相对路径（`./style.css`、`./assets/...`） | Toy 部署在 `/toy/<slug>/` 下，根路径 `/assets/...` 或 `location.href = "/..."` 会 404/白屏 |
| **页面路由** | Hash 路由（`#/page`）或相对 HTML（`./page2.html`） | History 模式无对应 `.html` 刷新必 404；避免无故改动 `history.pushState` / `location.hash` |
| **Contenthash** | 入口 JS/CSS 带内容指纹（如 `main-<hash8>.js`） | Toy CDN 跨版本复用未变更文件，减少回访玩家下载量 |
| **图片尺寸上限** | 任意图片宽与高均 **< 10,000 px** | 本地 CLI 与服务端预检硬拦截 |
| **排除杂物** | 禁止打入 `.git/`、`node_modules/`、`__MACOSX/`、`.DS_Store`、`toy.yaml`、`*.md`、`.psd`/`.blend`/`.fbx` | 减小包体，防止泄露开发文件 |
| **分享链接** | `https://www.bilibili.com/toy/<slug>/index.html` | 不保证裸 `/<slug>/` 自动回退 `index.html` |

---

## 2. 元数据与视觉素材规范

- **`--slug`**：`[A-Za-z0-9_-]`，最长 64 字节。**首次创建后不可修改**，迭代更新（`toy update`）必须沿用原 slug。
- **`--poster`（封面）**：`.png` / `.jpg` / `.jpeg`，建议 4:3 横版（如 `1200×900`），竖版在信息流卡片会被裁切。
- **`--icon`（图标）**：`.png` / `.jpg` / `.jpeg`，**<= 512 KB** 且 **<= 1024 × 1024 px**（按文件头真实格式校验）。
- **`--category`**：`GAME | INTERACTIVE_PLAY | TOOL | TEST | GUIDE | COLLECTION | OTHER`。
- **`--visibility`**：`link-only | password | public`（`password` 需配合 `--access-password`，4–32 字符）。
- **`--theme`**：`dark | light`（默认 `dark`）。
- **`--watermark`（访问者水印）**：在「访问设置」中开启后，画面显示低干扰访问者 ID 水印用于追溯违规创作；**含自由文本输入（未接 `checkInputSafety` 时）或自由绘画/画布创作的 Toy 必须开启**。
- **`--app-only`**：限制仅 B 站 App UA 可访问（轻量防外泄，真实付费鉴权仍须依赖 `getChargeUnlock`）。

---

## 3. 账号能力权限矩阵（发布平台 → 权限申请）

> 权限按「账号申请、按 Toy 开通」：审核通过后给当前账号已有及后续新建 Toy 写入权限，但每个版本仍需正常审核；审核反馈约 **48 小时**。

| 权限名称 | 适用范围 | 申请条件与所需材料 | 生效/注意 |
| --- | --- | --- | --- |
| **外部服务访问** | 连接创作者服务器、外部 AI 或第三方接口等后台服务 | 完成 B 站账号实名认证；填写已完成工信部 ICP 备案的域名；上传**实名认证截图**和**域名备案/认证截图**（修改域名审核通过前旧域名继续生效） | **2027-01-23 起开启审核拦截**，后续逐步开启运行期拦截。一级域名自动覆盖子域名；仅填子域名精确匹配；不支持裸 IP；常见公共 API 走公共白名单 |
| **iframe 与外部请求** | 在 Toy 中嵌入 `<iframe>` 页面、加载站外脚本，或发起动态外部请求 | 粉丝数或作品累计使用量达到平台门槛后可开通（同时须具备「外部服务访问」） | **2027-01-23 起开启审核拦截**，后续逐步开启运行期拦截 |
| **大包体上传** | 提交超过平台普通包体额度的 Toy 包 | 历史 Toy 累计使用量 >= 10w（达标提交自动开通；未达标 48 小时内审核反馈） | 仍应尽量清理废弃资产控制包体 |
| **音视频上传 (`AUDIO_VIDEO_UPLOAD`)** | 包内含 `.mp3` / `.wav` / `.ogg` / `.mp4` 等音视频文件 | 在创作后台提前申请 | 若用纯 Web Audio 程序化合成（零音频文件），可免申请此权限 |
| **充电解锁 (`CHARGE_UNLOCK`)** | 使用 `getChargeUnlock` / `openChargePanel` / `onChargeUnlockChange` | 平台白名单开通 | 仅 >= 12 元档位可解锁（`minPrice` 单位为分，建议 >= `1200`） |

---

## 4. 平台托管「AI 接口」配置清单

- **入口**：发布平台右上角账号菜单 → `AI 接口`（位于 `用户协议`、`共享存档` 下方）。
- **步骤**：
  1. 点击 `添加 API Key`，填入大模型厂商 API Key（平台加密保存，保存后仅展示尾号，不暴露给前端）。
  2. 在 `开放给哪些 Toy` 列表中勾选需要启用 AI 能力的作品。
  3. 按 Toy 配置限流阈值：**每位玩家每分钟次数**、**每天总次数**（超限时玩家侧收到「次数已用完」提示）。
  4. **务必在模型厂商控制台设置月度/总额消费上限**，防止异常调用产生超额账单。
  5. 在系统提示词中严格约束模型输出范围与合规性（**平台不对 AI 生成内容做审核**）。

---

## 5. 合规与外链红线

1. **自由文本输入必选其一**：凡含留言、评论、昵称、聊天框等自由文本输入，提交前必须：
   - 接入 `window.toy.checkInputSafety({ text, scene })`（仅 `status === 'ok'` 放行），**或**
   - 开启「访问者水印」（`--watermark`）。
   - 未满足将被审核**直接驳回**。
2. **严禁第三方外链与网盘跳转**：Toy 内目前仅支持 B 站站内跳转（`toy.navigate`），不要放置外部网站链接、网盘链接或引导跳转按钮。
3. **静态资源尽量内嵌包内**：图片、音频、JSON、WASM 等直接随包发布并用相对路径读取，既避免外部服务域名审核，又提升加载稳定性。

---

## 6. 两段式 CLI 发布流程

前置自检：
```powershell
toy version
toy --help-json
toy whoami
```

1. **Stage 1：上传预览（禁止 `--yes`）**
   ```powershell
   # 首次创建
   toy create "<dir-or-zip>" --title "<title>" --slug <slug> --category GAME --poster cover.png --icon icon.png --visibility link-only --json

   # 迭代更新（先用 toy mylist / toy history 查原 id 与 slug）
   toy update <id> "<dir-or-zip>" --json
   ```
   将 `preview_url` 发给用户，在浏览器与 B 站 App 实机核验。
2. **Stage 2：用户明确确认后正式提审（附加 `--yes`）**
   列出 `id` / `title` / `slug` 与本次变更摘要，获得用户明确确认后，使用完全相同命令附加 `--yes` 提交审核。
