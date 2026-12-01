---
name: aistudio-drama-tts
description: "Use when a WebAsset 漫剧 needs AI Studio 配音, official Gemini/Flow preset voices, shot-aligned subtitles, a 场景速览 or 章节速览 from existing storyboard frames, or a check of AI Studio speech usage and quota."
---

# AI Studio 漫剧配音与速览

用 Google AI Studio 合成旁白和对白，将正式分镜首帧和原文字幕剪成单场及整章速览。速览用于确认台词、表演和镜头节奏。用户确认效果后，再按 `drama-production` 流程生成动态镜头。

## 配音

1. 用 `render-preview.py --plan` 从项目分镜列出镜号、台词、音色和可复用音轨。旁白取 `defaultNarratorVoice`，对白用说话者的 `voiceId`。只给缺失或已失效的镜头生成新音轨。项目绑定缺失时先核对现有角色设定。
2. 在 AI Studio 的 [Generate speech](https://aistudio.google.com/generate-speech) 使用 **Gemini 3.8 Flash TTS**（`gemini-3.8-flash-tts`）。模型固定不换：2026-12-01 核对官方文档，它已是 AI Studio 最强 TTS；同时不再做本地语音合成。每句对白单独写表演提示，给出角色此刻的情绪、重音、停顿和易误读词。剧本文本用于发音与字幕，持续的表演提示放 Style。句内咳嗽、喘息或停顿可用官方语音标签。
3. 优先逐镜生成与下载，已验证的镜头直接复用。多说话人同段合成时先记录轮次和镜号，拆段后逐镜做转写核对。按 [采集与额度](references/browser-and-quota.md) 等待完整播放器状态，通过页面 Download 保存 WAV 并验证落盘。
4. 用本地 ASR 核对语句。对漏说、多说、重复和读错的词定向补录。近音转写、喘息及咳嗽可单独标为待试听，保留原句字幕。为确认采用的音频写分镜音轨清单，格式见 [本地合成预览](references/render.md)。

## 本地合成预览

运行 [render-preview.py](scripts/render-preview.py) 逐镜对齐配音和原文字幕，按分镜组织场景及整章 MP4。只做一场时传 `--scene <场次ID>`，直接使用正式分镜。默认逐镜约 `-19 LUFS`，保留对白的语气动态。验收以最终 MP4 的音频响度、音画解码、分场顺序和字幕为准。原始 WAV、替换记录与导出视频独立保存。

## 查询额度

先核对 Playground 顶部是否绑定 API key。查 [采集与额度](references/browser-and-quota.md) 中实际可见的当期面板，并明确区分网页免密钥用量、API 项目限额、API 费用与 Google Flow 点数。后台缺少相应账号口径时，报告已验证的生成或落盘数量及无法读取的余额。
