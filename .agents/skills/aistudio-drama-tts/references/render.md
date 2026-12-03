# 本地合成预览

输入使用已存在的分镜首帧、与剧本核对过的语音 WAV 和分镜音轨清单。Node.js、FFmpeg 和 FFprobe 需在 PATH。Python 需安装 NumPy 和 SoundFile，可用 `.hgame.local.json` 的 `speech.pythonExe`。首次在仓库根目录执行 `npm ci --prefix webasset/tools/drama-remotion`，Remotion 首次渲染会下载自己的无头 Chromium。

为所选场次或章节的镜头填写 JSON 数组，每条的 `file` 相对清单目录。在单镜 WAV 中使用 `start: 0` 至实际时长。多镜共用 WAV 时，分别登记对应时间范围，转写、语气词或非语言音效的试听记录可放在同一清单里。

```json
[
  {"id":"S01-01","file":"voices/S01-01.wav","start":0,"end":4.83,"voice":"Charon","expected":"这一行填写分镜原文。"}
]
```

合成预览前先核对音色一致性。脚本按音色分组，以组内中位数为基准，可用 `--reference Charon=S01-01` 指定基准镜；有镜头偏离基频、明亮度或原始响度时退出码为 1，这些镜头应回 AI Studio 重出，不要靠响度归一化掩盖。需要 `speech.pythonExe` 环境里有 librosa。

```powershell
& $speech.pythonExe .agents/skills/aistudio-drama-tts/scripts/voice-consistency.py --segments "$segments"
```

```powershell
$speech = (Get-Content -Raw -LiteralPath '.hgame.local.json' | ConvertFrom-Json).speech
& $speech.pythonExe .agents/skills/aistudio-drama-tts/scripts/render-preview.py --project "$project" --chapter 1 --scene SC01 --segments "$segments" --plan
& $speech.pythonExe .agents/skills/aistudio-drama-tts/scripts/render-preview.py --project "$project" --chapter 1 --scene SC01 --segments "$segments" --out "$sceneOutput"
& $speech.pythonExe .agents/skills/aistudio-drama-tts/scripts/render-preview.py --project "$project" --chapter 1 --segments "$segments" --out "$output"
```

项目目录包含 `project.json`、`characters.json`、`storyboards/` 和首帧文件。输出用漫剧项目数据目录之外、尚未创建的路径。脚本核对单镜覆盖、原文和绑定音色，校验通过后一起发布各场 MP4、整章 MP4 和 `mix-evidence.json`。视频按原分镜顺序，字幕使用原文。镜长 = 念白 + 开口前 0.10 秒 + 收声后 0.16 秒，再按景别补到最短停留（全景 / 远景 / 大远景 2.2 秒、中景 1.8 秒、近景 / 特写 1.4 秒），每个场景的最后一镜多留 0.45 秒。改台词、音色、首帧或景别都会让已发布的速览标记为待更新。响度校准按镜执行，整章 AAC 解码后重新切镜测量并记录。

`--plan` 可省略 `--segments` 以列出全新任务。提供已有语音清单时，每镜返回 `ready` 和待处理原因。`requiresSpeech: false` 表示镜头使用分镜时长和静音音轨，无需配音。单场可使用整章清单，只核对所选镜头，输出保留原场次编号的 MP4 和验收记录。

Remotion 按分镜顺序渲染画面和字幕。固定机位保持原图。缓推、缓拉和横移使用按帧缓动，首尾平缓起停。字幕保持固定位置。FFmpeg 负责分场剪切、合入已校准的语音和校验导出文件。

速览是静态首帧加配音：审看时逐镜核对首帧画的是不是这句台词讲的事。旁白讲的事件画面里没有、或画面画的是相邻那句台词的内容时，按 `drama-production` 的「静态首帧要画本镜台词讲的事」改画面描述后重出首帧，再重新导出。

确认整章导出后，用现成的文件发布到本地 WebAsset 分镜页。发布前会比对分镜顺序、台词、音色和首帧版本。发布后重新打开分镜页，点击右上「章节预览」或场景行「场景预览」播放，输入改动后会标记「预览待更新」。

```powershell
node .agents/skills/aistudio-drama-tts/scripts/publish-preview.mjs --project "$project" --chapter 1 --input "$output"
```

交付前抽查字幕画面，确认长句可读，分场首尾衔接正常。用语音核对记录区分逐字通过、近音转写和待试听的表演。
