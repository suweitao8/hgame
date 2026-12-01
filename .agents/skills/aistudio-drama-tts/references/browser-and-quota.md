# AI Studio 采集与额度

## 生成与落盘

用有对应 Google 登录态的浏览器，按宿主的正常浏览器工具操作。打开 [Generate speech](https://aistudio.google.com/generate-speech)，创建对话并核对当前模型和 API key 状态。通过音色选择器搜索项目绑定名称，选择后以说话人上实际显示的音色名为准。每个 Speech block 必须有文本。Run 变灰时检查是否出现空白 block。Style 中写表演说明，Speech block text 只放剧本台词和 [官方支持的句内语音标签](https://aistudio.google.com/docs/speech-generation#prompting-guide)。

一次 Run 后先观察本次的 `Stop` 生成状态，待 Run 恢复时继续等播放器。**Run 恢复和 Download 启用都可能早于完整音轨**，曾出现 0.01 至 0.08 秒的下载。已验证的就绪条件是成品播放器显示 `Play`，音频已暂停或播完，浏览器媒体时长是有限正数且符合该句预期，Download 可用。可用 Playwright 读取页面的 `audio.duration`、`readyState` 和 `paused` 验证状态。等生成中的同一条结果，发现明确失败或限额后再决定是否补录。

以下片段用于确认当前结果已生成，控件名称以当前页面可见结构为准。时长阈值由当前台词或音效确定。

```js
const run = tab.playwright.getByRole("button", { name: /^Run Ctrl/ });
await run.click();
await tab.playwright.getByRole("button", { name: "Stop", exact: true }).waitFor({ state: "visible" });
await run.waitFor({ state: "visible" });
await tab.playwright.getByRole("button", { name: "Play", exact: true }).waitFor({ state: "visible" });
const durationSec = await tab.playwright.evaluate(() => {
  const audio = document.querySelector("audio");
  return audio?.readyState >= 2 && audio.paused ? audio.duration : 0;
});
const download = tab.playwright.getByRole("button", { name: "Download", exact: true });
if (!Number.isFinite(durationSec) || durationSec < minimumSeconds || !(await download.isEnabled())) {
  throw new Error("Audio is not complete");
}
const clickedAt = new Date().toISOString();
await download.click();
```

点击 **页面自带的 Download** 前记录 UTC 时间、镜号或批次、模型、音色和完整播放器时长。以浏览器确认的实际文件名为优先依据。Playwright 下载事件超时后，先检查浏览器正常落盘目录及这次点击前的目录快照。Chrome 可能按时间命名并附加 `(1)` 等编号，即使事件未返回也可能已保存。没有确认文件名时串行下载，每次确认新增的 WAV 后再执行下一次点击。

[collect-wavs.py](../scripts/collect-wavs.py) 用点击时间和 WAV 时长匹配正常下载，不依赖文件名。只传入已授权的下载目录，可用 `--pattern` 缩小文件范围。输入为 JSON 数组：

```json
[
  {"id":"S01-01","clickedAt":"2026-01-01T02:00:00.250Z","durationSec":4.83,"voice":"Charon","model":"gemini-3.8-flash-tts","previousFiles":[]}
]
```

```powershell
python .agents/skills/aistudio-drama-tts/scripts/collect-wavs.py --downloads "$downloads" --captures "$captures" --out "$voiceDir"
```

`previousFiles` 填点击前相关下载目录里的文件名，示例中的空数组适用于没有候选文件的目录。已有浏览器确认的文件名时改填 `filename`。匹配缺失或不唯一时先核对浏览器与下载目录，确认后再下载或重试。匹配结果输出镜号、实际来源文件名、WAV 长度和 SHA-256。合并语音以批次名采集，之后仍需用转写把每句对回镜号。

## 额度与费用口径

- **Playground 显示 No API key selected**。用这条记录判断此次未绑定付费 key。按 [Google AI Studio 计费说明](https://aistudio.google.com/docs/billing#is-AI-Studio-free)，AI Studio 使用保持免费，绑定付费 API key 使用付费功能时才进入相应项目计费。免费网页用量仍受服务限制。
- **API 项目用量**。在 [Usage](https://aistudio.google.com/usage) 查看选中项目、日期范围和 token、请求指标，在 [Rate limit](https://aistudio.google.com/rate-limit) 查对应模型的 RPM、TPM、RPD。项目统计缺少 TTS 行或显示 0 时，只能报告该项目面板的显示范围。网页免密钥用量或余额缺少可见记录时，以本次实际下载和请求证据说明能确认的部分。
- **付费估算**。按查询当天的 [模型定价](https://aistudio.google.com/docs/pricing#gemini-3.8-flash-tts) 和档位计算输入与输出。输出通常按生成音频长度计，包含重录，并以实际计费记录为准。保留获选音频秒数可估算输出成本，估算值标明不含重录和输入文本。
- **Flow 点数**。查 [Flow 点数说明](https://support.google.com/flow/answer/16526234) 对应的活动记录。它有自己的额度和显示口径，勿据此推算 AI Studio 网页 TTS 的限制。
