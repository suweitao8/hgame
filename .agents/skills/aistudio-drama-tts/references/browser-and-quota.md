# AI Studio 采集与额度

## 生成与落盘

用有对应 Google 登录态的浏览器，按宿主的正常浏览器工具操作。打开 [Generate speech](https://aistudio.google.com/generate-speech)，创建对话并核对当前模型和 API key 状态。通过音色选择器搜索项目绑定名称，选择后以说话人上实际显示的音色名为准。每个 Speech block 必须有文本。Run 变灰时检查是否出现空白 block。Style 中写表演说明，Speech block text 只放剧本台词和 [官方支持的句内语音标签](https://aistudio.google.com/docs/speech-generation#prompting-guide)。

### 脚本自动采集

整批配音可用 [aistudio-tts.mjs](../scripts/aistudio-tts.mjs)（验证状态见下，没跑通的环节仍按本页手工流程）：

```powershell
node .agents/skills/aistudio-drama-tts/scripts/aistudio-tts.mjs --slug <slug> --chapter <n> --batch <批次> [--shots S01-01,S01-02] [--styles styles.json] [--texts texts.json] [--concurrency 2] [--fresh-dialog] [--force] [--dry-run]
```

- 读分镜的 `dialogue` 与音色绑定：旁白用 `project.defaultNarratorVoice` + `narratorVoiceStyle`，对白用说话者的 `voiceId` + `voiceStyle`；`--styles` / `--texts` 支持按镜号或角色覆盖表演提示与句内标签。
- 在本机 CDP Chrome（9222，与 Flow 共用）开启 `--concurrency`（默认 `2`，上限 `4`）个**后台标签页**并发执行，不抢前台焦点：按音色聚簇派发任务并在同一标签页内**复用已打开的编辑器会话**（同音色、同 Style 直接跳过面板设置），Style 写入后直接核对芯片显示文本（仅不一致时才复开面板），Run 后校验 `stop` 标志/音频签名变化，下载阶段通过独立浏览器级控制连接 + 互斥锁串行落盘到 `<项目>/media/speech/<章三位>/<批次>/voices/<镜号>.wav` 与 `segments.json`。
- **关键坑位沉淀（2026-12-03 优化）**：
  - 点击前判断状态必须用瞬时 `evaluate`（不要复用带超时的 `waitFor`，否则每次未打开面板前都会白等满超时）。
  - `Browser.setDownloadBehavior` 绑定在发起它的 CDP WebSocket 生命周期上：并发标签页结束后不能关闭绑定下载目录的那条连接，须由全程存活的浏览器级控制连接统一接管并在全部 worker 结束后再恢复默认。
  - **后台标签页里 CDP 的鼠标 / 按键事件靠不住**：`Input.dispatchMouseEvent` 点「Create new dialog」只触发埋点、路由不跳，坐标偏了还会点到编辑器自己的遮罩把编辑器整个关掉。脚本全部用页面内 `el.click()`。
  - 自定义 Style 的输入框在「Style」芯片弹出的下拉里（和预设项同一块面板），**要在输入框上派发 `blur` 才提交**，否则收起下拉就丢；收下拉用页面内点它的遮罩，Esc 不管用。写了自定义风格后芯片文案会变成风格内容，要按 `aria-label` 找它。
  - 短台词生成很快，`Stop` 只闪现一两秒，别拿它当「已开始」的唯一信号；后台标签页里 `audio` 不加载元数据（`duration` 一直是 null），时长要落盘后用 ffprobe 算。
  - 落地页加载 3 秒到 7 分钟不等（到 Google 的网络时好时坏，机器被别的任务占满时更慢），编辑器的模型列表也是另一次请求。脚本按镜重新导航最多重试 5 次；`Browser.setDownloadBehavior` 不要在刚开标签页时就设，那会让页面卡住不加载。
  - 探查用的临时脚本也要 `try/finally` 关标签页：留过十几个 AI Studio 标签页，把机器拖到 100% CPU。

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
