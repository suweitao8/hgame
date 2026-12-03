---
name: aistudio-drama-tts
description: "Use when a WebAsset 漫剧 needs AI Studio 配音, official Gemini/Flow preset voices, shot-aligned subtitles, a 场景速览 or 章节速览 from existing storyboard frames, or a check of AI Studio speech usage and quota."
---

# AI Studio 漫剧配音与速览

用 Google AI Studio 合成旁白和对白，将正式分镜首帧和原文字幕剪成单场及整章速览。速览用于确认台词、表演和镜头节奏。用户确认效果后，再按 `drama-production` 流程生成动态镜头。

## 配音

1. 用 `render-preview.py --plan` 从项目分镜列出镜号、台词、音色和可复用音轨。旁白取 `defaultNarratorVoice`，对白用说话者的 `voiceId`。只给缺失或已失效的镜头生成新音轨。项目绑定缺失时先核对现有角色设定。
2. 在 AI Studio 的 [Generate speech](https://aistudio.google.com/generate-speech) 使用 **Gemini 3.8 Flash TTS**（`gemini-3.8-flash-tts`）。整批可用 [aistudio-tts.mjs](scripts/aistudio-tts.mjs)（`--slug <slug> --chapter <n> --batch <批次> [--shots] [--styles styles.json] [--texts texts.json] [--group | --group-by-voice] [--max-group 6] [--concurrency 2] [--fresh-dialog]`；它在本机 CDP Chrome 打开 1–4 个**并发后台标签页**（默认 `--concurrency 2`），按音色聚簇派发任务并在同一标签页内**复用已打开的编辑器会话**（同音色、同 Style 零等待跳过），仅在异常恢复或 `--fresh-dialog` 时重开新对话，WAV 与 `segments.json` 落到 `media/speech/<章三位>/<批次>/`。加 `--group` 可将同场景连续同音色、同 Style 的旁白合批；加 `--group-by-voice` 则可整章按音色合批**旁白**，再由 [split-batch-wav.mjs](scripts/split-batch-wav.mjs) 用本机 FunASR 对齐并在镜间静音谷底自动切回单镜 WAV，验证状态与页面坑位见 [采集与额度](references/browser-and-quota.md)）。模型固定不换：2026-12-01 核对官方文档，它已是 AI Studio 最强 TTS；同时不再做本地语音合成。
   - **旁白与角色对话拆分铁律**：**旁白**固定同一条简短基线 Style（全章一致，不逐句改写以免音色漂移）可按音色整章合批；**角色对话严禁跨场景或隔镜合批（保持情绪与场景契合），但同一分镜内或同场景连续由同一角色说的话（`shot.lines` 或连续同人同风格分镜）应放在一次请求中合并生成，句间自动插入 `<long pause>` 拉开静音谷底，再经 `split-batch-wav.mjs` 按静音谷底切回逐句 WAV 对齐字幕**。对于包含 `<cough>` / `<breath>` / `<sigh>` 等拟声段的连续对白，切分时会结合 `<long pause>` 间隙与相邻实词台词锚定切点，避免因拟声词 ASR 漏识误报失败。
   - **情感表达与标签**：角色对白按镜头当下状态（如垂暮濒死虚弱、惊醒呛咳、惊疑颤抖、孩童关切等）通过 `--styles` 给出精准表演提示，并配合 `--texts` 注入官方语音标签（`<short pause>`、`<long pause>`、`<breath>`、`<sigh>`、`<cough>` 等，非英语台词也用英文标签）和标点顿挫；`segments.json` 的 `expected` 保持分镜原台词，带标签文本记为 `ttsText`。剧本文本只放台词和句内标签。
3. 脚本按任务在并发标签页内复用编辑器并等待完整播放器（含结束标志与新音频签名校验）后加锁串行下载；已有同名 WAV 的镜头跳过，`--force` 重出。手工补录时按 [采集与额度](references/browser-and-quota.md) 等待完整播放器状态，通过页面 Download 保存 WAV 并验证落盘。
4. 用本地 ASR 核对语句。对漏说、多说、重复和读错的词定向补录。近音转写、喘息及咳嗽可单独标为待试听，保留原句字幕。再用 `voice-consistency.py` 核对音色一致性：同一音色各镜的基频、明亮度或原始响度偏离基准即判为漂移，该镜回 AI Studio 重出。响度归一化只能拉平电平，拉不平换人和喊虚的听感。为确认采用的音频写分镜音轨清单，格式见 [本地合成预览](references/render.md)。

## 本地合成预览

运行 [render-preview.py](scripts/render-preview.py) 逐镜对齐配音和原文字幕，按分镜组织场景及整章 MP4，并用 [publish-preview.mjs](scripts/publish-preview.mjs) 发布到 WebAsset。只做一场时传 `--scene <场次ID>`，直接使用正式分镜。默认逐镜约 `-19 LUFS`，保留对白的语气动态。验收以最终 MP4 的音频响度、音画解码、分场顺序和字幕为准。原始 WAV、替换记录与导出视频独立保存。

**强制同步闭环（改分镜 / 改语音必同步预览）**：凡是修改、拆并了场景分镜，或更改了台词/旁白、更新了首帧、替换了配音 WAV，结束前必须执行「`--plan` 检查缺口 → 补齐或重映射缺失/变更镜音频至全员 `ready` → 重跑 `render-preview.py` + `publish-preview.mjs` → 校验 WebAsset 接口 `voicePreview.upToDate === true`」，确保「▶ 章节预览」与所有场次「▶ 场景预览」始终立即可播，绝不把禁用态的「预览待更新」交还给用户。

## 查询额度

先核对 Playground 顶部是否绑定 API key。查 [采集与额度](references/browser-and-quota.md) 中实际可见的当期面板，并明确区分网页免密钥用量、API 项目限额、API 费用与 Google Flow 点数。后台缺少相应账号口径时，报告已验证的生成或落盘数量及无法读取的余额。
