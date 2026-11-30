---
name: colab-comfyui-studio
description: Google Colab + ComfyUI + Qwen3.8-27B + WebAsset `#studio` 远程生图、S3 视频、白模参考与流式文本对话自动化管线。Use whenever the user asks to 启动或停机 Colab ComfyUI / Qwen3.8 LLM、重连或更新 Colab Notebook、切换 Colab GPU（L4/A100/T4，禁止使用 G4）、维护三合一显存切换、或调试 WebAsset `#studio`（Qwen-Image-2.1-Turbo / Sulphur-3 S3 / MiniMax H3 / 白模目录 / 文本 SSE）。
---

# Colab + ComfyUI + LLM + WebAsset `#studio` 管线

通过 **Google Drive (`gdrive` CLI) + Google Colab (`browser` subagent) + 本地 WebAsset (`http://127.0.0.1:4174/#studio`)** 打通云端 GPU 推理与本地 4-Tab 创作台（`生图` / `生视频` / `白模` / `文本`）。

---

## 核心铁律（必须遵守）

1. **严禁往用户本机下载模型或大型运行库**：所有 `.safetensors`、`.gguf`、`llama.cpp` 运行库与环境依赖一律只在 **Google Colab 云端（及 Google Drive）** 下载和运行。
2. **GPU 分配优先级**：**`L4（24GB 高 RAM，首选）→ A100（40GB 高 RAM，次选）→ T4（15–16GB 高 RAM，兜底）`**；**严禁使用 `G4（RTX PRO 6000 Blackwell 96GB）`**。
3. **停机彻底释放算力**：绝不能只点停代码 Cell；必须执行 **代码执行程序 → 断开连接并删除运行时**，并验证 **管理会话** 为空及原 Tunnel 返回 `HTTP 530` / `connected: false`。
4. **安全卫生纪律**：禁止将个人邮箱、本机绝对路径、HF Token、Drive ID 以外的凭据或临时 `trycloudflare.com` 公网域名提交到 Git 仓库。

---

## 核心组件与 `#studio` 4-Tab 架构

| 组件 | 路径 / 入口 | 说明 |
|---|---|---|
| 主三合一 Notebook | `tools-local/colab/comfyui_minimax_h3.ipynb` | gitignored，6 个 Cell；Cell 5 含 `ENABLE_QWEN38_LLM` 开关（关=纯 ComfyUI 生图+视频；开=单卡 L4 自动腾显存三合一） |
| 独立 LLM Notebook | `tools-local/colab/colab_qwen38_27b_llm.ipynb` | gitignored，4 个 Cell；单卡运行 `Qwen3.8-27B-abliterated` (`Q4_K` + 预编译 `llama.cpp b12833`) |
| WebAsset 后端 | `webasset/lib/comfy-studio-server.mjs` | `/api/comfy/*`、`/api/comfy/llm/*`、`/api/comfy/white-models`、`/files/comfy-studio/*`、`/files/white-models/*` |
| WebAsset 前端 | `webasset/public/index.html`、`webasset/public/js/hgame-studio.js` | `#studio` 四 Tab 彻底隔离：`生图` / `生视频` / `白模` / `文本` |
| 运行时缓存（gitignored） | `webasset/.cache/comfy-studio/` | `config.json`（`url` + `llmUrl`）、`history.json`、`chats.json`、`outputs/`、`white-models/` |
| 单元测试 | `webasset/tests/comfy-studio.test.mjs` | 覆盖帧数/尺寸换算、S3/H3 路由、LLM SSE 与会话持久化、自动 `admin/unload`、白模目录 CRUD |

### `#studio` 4-Tab 功能边界
1. **`生图`**：默认 `Qwen-Image-2.1-Turbo`（原生中文 + 原生参考图，`8` 步），支持 `Ctrl+V` 粘贴参考图；左侧仅显示图片记录。
2. **`生视频`**：统一默认 **Sulphur-3（`s3_ref2va_pruned_w6a8.safetensors`）+ 固定 4 步**（无论纯文生、图生还是参考视频生视频，均走 `MiniMaxH3ReferenceToVideo`）；UI 仅保留 **时长（`3s/5s/10s/15s`）+ 规格（`480p/720p/1080p`）+ 比例 + 参考图 + 参考视频**；支持 **`Ctrl+V` 直接粘贴 `.mp4/.webm/.mov` 视频文件**；左侧仅显示视频记录。
3. **`白模`**：独立只读白模库，自动扫描 `webasset/.cache/comfy-studio/white-models/`（由 Antigravity 离线生成后放入，网站不调 Antigravity / Blender）；不展示生成栏，支持预览、删除与一键 **「做参考视频」** 带入 `生视频`。
4. **`文本`**：ChatGPT 式左侧会话列表（按首问生成标题、轮数、`新对话`、`✕` 删除，持久化于 `chats.json`）；端到端 **SSE 流式输出（`stream: true`）**，实时渲染 `<think>` / `reasoning_content` 与正文；支持 `Enter` 发送（`Shift+Enter` 换行）。

---

## 标准操作流

### 1. GPU 分级与 Drive 模型持久化

- **L4（24GB 高 RAM，首选）**：`EXTRA_ARGS = ""`（默认 `DynamicVRAM` 即可同时跑 Qwen2.1 与 Sulphur-3 / H3 24GB 量化权重；若跑超大视频 OOM 可降为 `--lowvram`）。
- **A100（40GB 高 RAM，次选）**：`EXTRA_ARGS = ""`；若开三合一模式，可同时常驻更多权重且 LLM 速度约 `55–70 tok/s`（L4 为 `~14 tok/s`）。
- **T4（15–16GB 高 RAM，兜底）**：固定 `EXTRA_ARGS = "--lowvram"`。
- **Drive 缓存目录**：
  - ComfyUI 模型：`MyDrive/ComfyUI_Colab/models`（`CACHE_MODELS_ON_DRIVE = True`，续开仅需跑 Cell 1 → 2 → 5，Cell 3/4 自动 `[跳过已存在]`）。
  - 云端 LLM 权重：`MyDrive/LLM_Colab/models`（剩余空间 `< 18 GB` 时自动回落 `/content/models`）。

### 2. 启动、多模态接入与停机核验

1. **浏览器自动化边界**：
   - 使用 `browser` subagent 操作 Colab；遇到 `accounts.google.com` 登录、Drive OAuth 授权或 reCAPTCHA 时，等待用户手动确认后再用 `send_message` 唤醒同一 subagent 继续。
   - 切换 GPU 类型前，先在 **管理会话** 删除旧运行时再改类型连接；若用户接管浏览器按 Stop，必须停止浏览器操作等待用户指示。
   - 按用户当前诉求选模式：只需生图+生视频时 **关闭 Cell 5 `ENABLE_QWEN38_LLM = False`** 省下 17GB 显存开销；需要文本+生图+生视频同机免重启切换时开启 `ENABLE_QWEN38_LLM = True`（LLM 空闲 `180s` 或 WebAsset 触发 `POST /admin/unload` 自动让显存，切回文本时代理自动调 ComfyUI `POST /free` 再拉起 `llama-server`）。
2. **动态注册 Tunnel 地址到 WebAsset**：
   - 注册 ComfyUI（不影响已保存的 `llmUrl`）：
     ```powershell
     Invoke-RestMethod -Uri "http://127.0.0.1:4174/api/comfy/config" -Method Post -ContentType "application/json" -Body (@{ url = "https://<comfy-subdomain>.trycloudflare.com" } | ConvertTo-Json)
     ```
   - 注册 LLM（不影响已保存的 ComfyUI `url`）：
     ```powershell
     Invoke-RestMethod -Uri "http://127.0.0.1:4174/api/comfy/llm/config" -Method Post -ContentType "application/json" -Body (@{ url = "https://<llm-subdomain>.trycloudflare.com" } | ConvertTo-Json)
     ```
3. **停机检查（每次收工必查）**：
   - 断开并删除运行时后，检查原 Tunnel URL 返回 `HTTP 530` / 连接失败，或 `/api/comfy/llm/status` 返回 `connected: false`。

### 3. 修改与热更新 Colab Notebook

1. 本地编辑 `tools-local/colab/*.ipynb`。
2. 校验 JSON 与全部 code cell Python 语法：
   ```powershell
   node -e "const fs=require('fs'), {execFileSync}=require('child_process'); const nb=JSON.parse(fs.readFileSync('tools-local/colab/comfyui_minimax_h3.ipynb','utf8')); for(const c of nb.cells) if(c.cell_type==='code') execFileSync('python',['-c','import sys,ast; ast.parse(sys.stdin.read())'],{input:c.source.join(''),stdio:'pipe'}); console.log('NB_OK');"
   ```
3. 用裸 `gdrive` 命令原地更新（先 `gdrive readonly search` 查 ID）：
   ```powershell
   gdrive mutate update <FILE_ID> "tools-local/colab/comfyui_minimax_h3.ipynb"
   ```

### 4. 分辨率、帧率与 WebAsset 验收

- **`resolveStudioDimensions(resolution, aspectRatio)`**（32 像素对齐）：
  - `1080p`：`16:9 → 1920×1088`、`4:3 → 1440×1088`、`1:1 → 1088×1088`、`3:4 → 1088×1440`、`9:16 → 1088×1920`
  - `720p`：`16:9 → 1280×736`、`4:3 → 960×736`、`1:1 → 736×736`、`3:4 → 736×960`、`9:16 → 736×1280`
  - `480p`：`16:9 → 864×480`、`4:3 → 640×480`、`1:1 → 480×480`、`3:4 → 480×640`、`9:16 → 480×864`
- **参考视频比例对齐**：上传/粘贴参考图后前端按自然宽高比自动匹配最接近的 `vidRatio`。
- **帧数网格 `snapH3Frames(seconds)`**：24fps 对齐 `17k + 5`（`3s → 73`、`5s → 124`、`10s → 243`、`15s → 362`）。
- **改动 WebAsset 后必做**：
  1. `node --test webasset/tests/comfy-studio.test.mjs` 与 `npm run test:webasset` 全绿；
  2. **重启 `node webasset/server.mjs`（`4174/4175`）**；
  3. 无头浏览器实机确认接口、UI 与控制台零报错。

---

## 已验证模型配方

### 1. 生图：`Qwen-Image-2.1-Turbo`（主选 8 步） / `FLUX.1-schnell`（兜底 4 步）
- `Comfy-Org/Qwen-Image-2.1`：`qwen_image_2.1_turbo_int8_convrot.safetensors` + `qwen3vl_8b_w4a8.safetensors` + `qwen_image_2.1_vae_bf16.safetensors`
- `buildQwenImage21Prompt`：`UNETLoader → QwenImage21Cache → CLIPLoader(type="qwen_image") → TextEncodeQwenImage21(传参考图时挂 vae + images.image_1) → KSampler(steps=8, cfg=1.0, euler, simple) → VAEDecode → SaveImage`

### 2. 视频统一主线：`Sulphur-3 (s3_ref2va)` 固定 4 步
- **UNet**：`s3_ref2va_pruned_w6a8.safetensors`（同时覆盖文生、`<Picture 1>` 图生、`<Video 1>` + `<Picture 1>` 参考视频换角）
- **LoRA**：`minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors`（`euler` + `beta` + `steps=4`）
- **VAE**：`minimax_h3_video_vae_int8_convrot.safetensors` + `minimax_h3_audio_vae_fp32.safetensors`
- **CLIP**：`qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors`（后端已过滤 `*generation_tail*` 防止 `CLIPLoader` 误选）
- **ComfyUI 加速**：Cell 2 安装 `triton` + `sageattention`，Cell 5 `USE_SAGE_ATTENTION = True` 自动传 `--use-sage-attention`；仅当未安装 `s3_ref2va` 时后端回退 `minimax_h3_ref2va` / `minimax_h3_fl2va`

### 3. 云端文本：`Qwen3.8-27B-abliterated`（无限制越狱版）
- **模型**：`huihui-ai/Huihui-Qwen3.8-27B-abliterated-GGUF` → `Huihui-Qwen3.8-27B-abliterated-Q4_K.gguf`（`15.66 GB`）
- **运行库**：GitHub `ggml-org/llama.cpp` Release **`b12833`** 预编译 `llama-b12833-bin-ubuntu-cuda-12.8-x64.tar.gz` + `cudart-llama-b12833-bin-ubuntu-cuda-12.8-x64.tar.gz`（Colab 安装仅需十余秒）
- **参数**：`--host 127.0.0.1 --port 8090 --ctx-size 8192 -ngl 99 --flash-attn on --alias Qwen3.8-27B-abliterated`
- **注意**：Q4_K 在 L4（300 GB/s 带宽）约 `14 tok/s`，`Qwen3.8` 默认带 `<think>` 推理，**WebAsset 必须走 SSE `stream: true`** 防止长思考触发隧道 100s 空闲断连

---

## 已踩坑与排错清单

| 现象 / 错误 | 根因 | 解决方案 |
|---|---|---|
| 只停了 Cell 但 Colab 仍在扣算力 | 后台进程与 VM 仍保持连接 | 必须执行 **断开连接并删除运行时**，并验证隧道返回 `HTTP 530` |
| 文本对话卡在「思考中...」甚至超 100s 失败 | 非流式请求在长 `<think>` 期间无字节回传，被 Cloudflare 断连 | `/api/comfy/llm/chat` 与代理统一使用 SSE `stream: true` 逐字回传 |
| 预编译 `llama-server` 报找不到 `libggml-cuda.so` / `libcudart` | `b12833` tarball 解压后二进制位于子目录 `llama-b12833/` | 递归 `glob` 查找 `llama-server` 并将全部 `.so` 所在目录拼入 `LD_LIBRARY_PATH` |
| 参考视频上传后 `/history` 把输入视频当成品保存 | `LoadVideo` 会在 ComfyUI `outputs` 中吐出 `type: "input"` 条目 | 后端轮询 `/history` 时显式过滤 `entry.type === 'input'` |
| `ImageScale` 强制改分辨率导致人物拉伸变形 | 默认 `crop: "disabled"` | `ImageScale` 统一使用 `crop: "center"` + `upscale_method: "lanczos"` |
| `CLIPLoader` 误选 `qwen3vl_32b_h3_generation_tail_*` 报错 | `generation_tail_50_63` 按字母序排在 Heretic 之前且不能单独做主模型 | 后端过滤 `*generation_tail*` 并优先匹配 `*heretic*` |
| `ModuleNotFoundError: No module named 'torchsde'` | Cell 2 过滤 `requirements.txt` 时 `startswith("torch")` 误杀 `torchsde` | 使用正则 `^(?:torch\|torchvision\|torchaudio)(?:$\|[<>=!~;\s\[])` |
| `main.py: unrecognized arguments: --normalvram` | ComfyUI 0.46.0 无 `--normalvram` 参数 | 24GB+ 卡将 `EXTRA_ARGS` 留空 `""`；T4 用 `--lowvram` |
| PowerShell 下直接跑 `gdrive.cmd` 或 `&&` 失败 | PowerShell 5.1 语法差异及插件包装路径拦截 | 直接用裸命令 `gdrive`；多命令串行用 `cmd /c "... && ..."` |
