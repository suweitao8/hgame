#!/usr/bin/env node
// AI Studio 网页 TTS 逐镜合成（Gemini 3.8 Flash TTS，模型固定）：读分镜的台词 / 音色 / Style，在后台标签页里
// 「新建对话 → 选音色 → 填 Style 与台词 → Run → 等播放器就绪 → 页面 Download」，WAV 落到
// <项目>/media/speech/<章三位>/<batch>/voices/<镜号>.wav，并写 segments.json（供 render-preview.py / voice-consistency.py）。
// 用法：node aistudio-tts.mjs --slug <slug> --chapter <n> --batch <批次名> [--shots S01-01,S01-02] [--styles <json>] [--force] [--dry-run]
//   前置：本机 CDP Chrome（9222）已登录 AI Studio（与 Flow 共用），全程在后台标签页操作，不抢前台标签页焦点。
//   Style：旁白用 project.narratorVoiceStyle，角色用 characters.json 的 voiceStyle 或逐镜 --styles 覆盖；
//   角色对白默认按镜/按句独立生成以保留强烈情感，仅同场景同角色连续对白（且同 Style）才合批；旁白可用 --group / --group-by-voice 合批。
//   已有同名 WAV 的镜头跳过（--force 重出）。网页免密钥额度用尽时 Run 会报错，原样抛出。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { openTab } from './cdp-tab.mjs';
import { splitBatchWav } from './split-batch-wav.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
export const MODEL = 'gemini-3.8-flash-tts';
export const STYLE_BASELINE = '用普通话念出下面的台词，语气自然、像真人说话，不要加多余的语气词';
export const DIALOGUE_STYLE_BASELINE = '用普通话表演下面的台词，贴合角色当下的情绪、年龄与呼吸状态';

export const safeFileSlug = (id) => String(id).replace(/[^A-Za-z0-9_-]/g, '_');

export function resolveLineVoice(item, { project = {}, characters = [], styleOverrides = {} } = {}) {
  if (item.audioType === 'narration' || item.speaker === '旁白') {
    return {
      voice: project.defaultNarratorVoice,
      style: styleOverrides[item.id] || styleOverrides['旁白'] || item.voiceStyle || project.narratorVoiceStyle || '',
    };
  }
  const speaker = String(item.speaker ?? '').trim();
  const firstCharRef = item.characterIds?.[0];
  const firstCharId = typeof firstCharRef === 'string' ? firstCharRef : firstCharRef?.characterId;
  const character = (speaker && characters.find((c) => c.id === speaker || c.name === speaker || c.aliases?.includes(speaker)))
    || (firstCharId && characters.find((c) => c.id === firstCharId));
  const variantRef = Array.isArray(item.characterIds)
    ? item.characterIds.find((ref) => typeof ref === 'object' && ref?.characterId === character?.id)
    : null;
  const variant = variantRef?.variantId
    ? character?.variants?.find((v) => v.id === variantRef.variantId)
    : null;
  return {
    voice: character?.voiceId,
    style: styleOverrides[item.id]
      || (item.shotId ? styleOverrides[item.shotId] : '')
      || item.voiceStyle
      || variant?.voiceStyle
      || styleOverrides[character?.id]
      || styleOverrides[speaker]
      || character?.voiceStyle
      || '',
  };
}

export function composeTtsStyle(line) {
  if (line.type === 'narration') {
    return [STYLE_BASELINE, line.style].filter(Boolean).join('；');
  }
  if (line.style) {
    return [DIALOGUE_STYLE_BASELINE, line.style].join('；');
  }
  return STYLE_BASELINE;
}

export function expandShotLines(shot) {
  const raw = Array.isArray(shot.lines) && shot.lines.length > 0 ? shot.lines : null;
  if (!raw || raw.length === 1) {
    const first = raw?.[0];
    return [{
      id: shot.id,
      shotId: shot.id,
      fileBase: safeFileSlug(shot.id),
      sceneId: shot.sceneId || '',
      audioType: first?.audioType || shot.audioType,
      speaker: first?.speaker ?? shot.speaker,
      characterIds: shot.characterIds,
      dialogue: first?.dialogue ?? shot.dialogue,
      ttsText: first?.ttsText ?? shot.ttsText,
      voiceStyle: first?.voiceStyle ?? shot.voiceStyle,
    }];
  }
  return raw.map((entry, idx) => {
    const id = `${shot.id}#${idx + 1}`;
    return {
      id,
      shotId: shot.id,
      fileBase: `${safeFileSlug(shot.id)}_L${idx + 1}`,
      sceneId: shot.sceneId || '',
      audioType: entry?.audioType || shot.audioType,
      speaker: entry?.speaker ?? shot.speaker,
      characterIds: shot.characterIds,
      dialogue: entry?.dialogue ?? '',
      ttsText: entry?.ttsText,
      voiceStyle: entry?.voiceStyle ?? shot.voiceStyle,
    };
  });
}

function makeGroupTask(chunk, voicesDir = '') {
  if (chunk.length === 1) return chunk[0];
  const first = chunk[0];
  const safeVoice = safeFileSlug(first.voice);
  const groupId = `group-${safeVoice}-${safeFileSlug(first.id)}-${safeFileSlug(chunk[chunk.length - 1].id)}`;
  const sep = chunk.length > 4 ? '\n<long pause> <long pause>\n' : '\n<long pause>\n';
  return {
    id: groupId,
    isGroup: true,
    type: first.type,
    sceneId: first.sceneId,
    voice: first.voice,
    style: first.style,
    text: chunk.map((l) => String(l.text || '').trim()).join(sep),
    out: voicesDir ? path.join(voicesDir, `${groupId}.wav`) : `${groupId}.wav`,
    children: chunk,
    skip: false,
  };
}

function canMergeSameShotLine(first, next) {
  return !next.skip
    && Boolean(first.shotId)
    && next.shotId === first.shotId
    && next.type === first.type
    && next.voice === first.voice
    && (next.style || '') === (first.style || '')
    && (first.type === 'narration' || (next.speaker || '') === (first.speaker || ''));
}

function canMergeDialogueRun(first, next) {
  return !next.skip
    && next.type !== 'narration'
    && next.sceneId === first.sceneId
    && (next.speaker || '') === (first.speaker || '')
    && next.voice === first.voice
    && (next.style || '') === (first.style || '');
}

/**
 * 构建合成任务列表：
 * - 未开 `grouped` 时，同一分镜内同角色同风格的多句（`shot.lines`）仍会合并为一次请求，保证语气连贯后再按停顿切分；
 * - 旁白（narration）：`byVoice` 时全章按音色+Style 合批，`grouped` 时同场景连续合批；
 * - 角色对话（非 narration）：因需强烈情感表演，禁止跨场景合批，仅同场景同角色连续对白（且同 Style）可合并。
 */
export function buildTasks(rawLines, { grouped = false, byVoice = false, maxGroup = Infinity, voicesDir = '' } = {}) {
  if (!grouped) {
    const tasks = [];
    let i = 0;
    while (i < rawLines.length) {
      const first = rawLines[i];
      if (first.skip || !first.shotId) {
        tasks.push(first);
        i += 1;
        continue;
      }
      const chunk = [first];
      let j = i + 1;
      while (j < rawLines.length && chunk.length < maxGroup && canMergeSameShotLine(first, rawLines[j])) {
        chunk.push(rawLines[j]);
        j += 1;
      }
      tasks.push(makeGroupTask(chunk, voicesDir));
      i = j;
    }
    return tasks;
  }
  if (byVoice) {
    const narrationBuckets = new Map();
    for (const line of rawLines) {
      if (line.skip || line.type !== 'narration') continue;
      const key = `${line.voice}\0${line.style || ''}`;
      if (!narrationBuckets.has(key)) narrationBuckets.set(key, []);
      narrationBuckets.get(key).push(line);
    }
    const flushedBuckets = new Set();
    const tasks = [];
    let i = 0;
    while (i < rawLines.length) {
      const line = rawLines[i];
      if (line.skip) {
        tasks.push(line);
        i += 1;
        continue;
      }
      if (line.type === 'narration') {
        const key = `${line.voice}\0${line.style || ''}`;
        if (!flushedBuckets.has(key)) {
          flushedBuckets.add(key);
          const bucket = narrationBuckets.get(key) || [];
          for (let offset = 0; offset < bucket.length; offset += maxGroup) {
            tasks.push(makeGroupTask(bucket.slice(offset, offset + maxGroup), voicesDir));
          }
        }
        i += 1;
        continue;
      }
      const chunk = [line];
      let j = i + 1;
      while (j < rawLines.length && chunk.length < maxGroup && canMergeDialogueRun(line, rawLines[j])) {
        chunk.push(rawLines[j]);
        j += 1;
      }
      tasks.push(makeGroupTask(chunk, voicesDir));
      i = j;
    }
    return tasks;
  }

  const tasks = [];
  let i = 0;
  while (i < rawLines.length) {
    const first = rawLines[i];
    if (first.skip) {
      tasks.push(first);
      i += 1;
      continue;
    }
    const chunk = [first];
    let j = i + 1;
    while (j < rawLines.length && chunk.length < maxGroup) {
      const next = rawLines[j];
      if (next.skip || next.sceneId !== first.sceneId || next.type !== first.type || next.voice !== first.voice || (next.style || '') !== (first.style || '')) {
        break;
      }
      if (first.type !== 'narration' && (next.speaker || '') !== (first.speaker || '')) {
        break;
      }
      chunk.push(next);
      j += 1;
    }
    tasks.push(makeGroupTask(chunk, voicesDir));
    i = j;
  }
  return tasks;
}

async function main() {
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    slug: { type: 'string' }, chapter: { type: 'string' }, batch: { type: 'string' }, shots: { type: 'string' },
    styles: { type: 'string' }, texts: { type: 'string' }, 'data-root': { type: 'string' }, port: { type: 'string' },
    force: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    group: { type: 'boolean', default: false }, 'group-by-voice': { type: 'boolean', default: false }, 'max-group': { type: 'string' },
  },
});
if (!values.slug || !values.chapter || !values.batch) {
  console.error('Usage: node aistudio-tts.mjs --slug <slug> --chapter <n> --batch <batch> [--shots S01-01,S01-02] [--styles <json>] [--texts <json>] [--group | --group-by-voice] [--max-group 6] [--force] [--dry-run]');
  process.exit(1);
}
const chPad = String(Number(values.chapter)).padStart(3, '0');
const dir = path.join(values['data-root'] || path.join(REPO_ROOT, 'webasset/data/drama'), values.slug);
const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const storyboard = readJson(path.join(dir, 'storyboards', `${chPad}.json`));
if (!storyboard) throw new Error(`分镜不存在：${path.join(dir, 'storyboards', `${chPad}.json`)}`);
const project = readJson(path.join(dir, 'project.json'), {});
const characters = readJson(path.join(dir, 'characters.json'), []);
const styleOverrides = values.styles ? JSON.parse(fs.readFileSync(values.styles, 'utf8')) : {};
const textOverrides = values.texts ? JSON.parse(fs.readFileSync(values.texts, 'utf8')) : {};
const only = values.shots ? new Set(values.shots.split(',').map((s) => s.trim()).filter(Boolean)) : null;

const batchDir = path.join(dir, 'media', 'speech', chPad, values.batch);
const voicesDir = path.join(batchDir, 'voices');
fs.mkdirSync(voicesDir, { recursive: true });
const segmentsFile = path.join(batchDir, 'segments.json');
const segments = readJson(segmentsFile, []);
const durationOf = (file) => Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString().trim());

const lines = storyboard.shots
  .filter((shot) => !only || only.has(shot.id))
  .flatMap(expandShotLines)
  .map((item) => {
    const { voice, style } = resolveLineVoice(item, { project, characters, styleOverrides });
    const dialogue = String(item.dialogue ?? '').trim();
    const text = String(textOverrides[item.id] ?? item.ttsText ?? dialogue).trim();
    const out = path.join(voicesDir, `${item.fileBase}.wav`);
    return {
      id: item.id,
      shotId: item.shotId,
      fileBase: item.fileBase,
      sceneId: item.sceneId || '',
      speaker: String(item.speaker ?? '').trim(),
      dialogue,
      text,
      voice,
      style,
      type: item.audioType,
      out,
      skip: fs.existsSync(out) && !values.force,
    };
  })
  .filter((line) => line.text && line.type !== 'silent');
for (const line of lines) if (!line.voice) throw new Error(`${line.id}: 没有绑定音色（旁白取 defaultNarratorVoice，对白取说话者的 voiceId）`);

const byVoice = Boolean(values['group-by-voice']);
const grouped = Boolean(values.group || byVoice);
const explicitMaxGroup = values['max-group'] !== undefined ? Number(values['max-group']) : null;
const maxGroup = byVoice
  ? (explicitMaxGroup && explicitMaxGroup > 0 ? Math.max(2, explicitMaxGroup) : Infinity)
  : Math.max(2, explicitMaxGroup || 6);

const tasks = buildTasks(lines, { grouped, byVoice, maxGroup, voicesDir });

if (values['dry-run']) {
  const showGroups = grouped || tasks.some((t) => t.isGroup);
  const payload = {
    ok: true,
    dryRun: true,
    batchDir,
    lines: lines.map(({ id, type, speaker, dialogue, text, voice, style, skip }) => ({ id, type, speaker, dialogue, text, voice, style, skip })),
    ...(showGroups ? {
      groups: tasks.map((t) => (t.isGroup
        ? { id: t.id, type: t.type, count: t.children.length, chars: t.text.length, shots: t.children.map((c) => c.id), voice: t.voice, style: t.style, text: t.text }
        : { id: t.id, type: t.type, speaker: t.speaker, count: 1, chars: t.text.length, shots: [t.id], voice: t.voice, style: t.style, text: t.text, skip: t.skip })),
    } : {}),
  };
  console.log(JSON.stringify(payload, null, 2));
  process.exit(0);
}

const T0 = Date.now();
const log = (...parts) => console.log(`${String(Math.round((Date.now() - T0) / 1000)).padStart(4)}s`, ...parts);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// 页面内助手：每次导航后注入；页面函数里一律用 window.__h.*
const HELPERS = () => {
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const h = window.__h = {
    visible: (el) => Boolean(el) && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0,
    byText: (re, selector = 'button, [role="button"]') => [...document.querySelectorAll(selector)].find((el) => h.visible(el) && re.test(clean(el.innerText || ''))),
    // 按 aria-label 找（Run 这类按钮的可见文字随状态变，aria-label 不变）
    byLabel: (re, selector = 'button, [role="button"], [aria-label]') => [...document.querySelectorAll(selector)].find((el) => h.visible(el) && re.test(clean(el.getAttribute('aria-label') || ''))),
    // 打开着的菜单里的条目（Style 预设菜单等）
    menuItem: (re) => [...document.querySelectorAll('.cdk-overlay-pane button.mat-mdc-menu-item, button.mat-mdc-menu-item, [role="menuitem"]')].find((el) => h.visible(el) && re.test(clean(el.innerText || el.getAttribute('aria-label') || ''))),
    // 诊断：当前可见控件一览（标签 | 文案 | aria-label），排查看不到 / 点不动的控件
    controls: () => [...document.querySelectorAll('button, [role="button"], textarea, input, [aria-label]')].filter((el) => h.visible(el)).map((el) => el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.split(' ').slice(0, 2).join('.') : '') + ' | ' + clean(el.innerText || el.value || '').slice(0, 40) + ' | ' + clean(el.getAttribute('aria-label') || '') + (el.disabled ? ' | disabled' : '')).slice(0, 80),
    // 面板里的条目（音色搜索结果、关闭按钮）
    inPanel: (re) => [...document.querySelectorAll('.cdk-overlay-pane button, .cdk-overlay-pane [role="option"], [role="dialog"] button')].find((el) => re.test(clean(el.innerText || '') || clean(el.getAttribute('aria-label') || '')) && h.visible(el)),
    // 音色面板自己的关闭按钮：在搜索框所在的那个浮层里找，别误点「Close run settings panel」
    closeVoicePanel: () => { const pane = h.search()?.closest('.cdk-overlay-pane'); return pane ? [...pane.querySelectorAll('button')].find((b) => /^close$/i.test(clean(b.innerText)) || /关闭面板|close panel/i.test(b.getAttribute('aria-label') || '')) : null; },
    // 音色搜索结果里的那一张卡（aria-label 就是音色名）；没渲染出来再退回按文案找
    voiceOption: (name, src) => (name ? document.querySelector(`.cdk-overlay-pane button.voice-card-content[aria-label="${name}"]`) : null) || h.inPanel(new RegExp(src)),
    speakerName: () => clean(h.speakerBtn()?.innerText || '').replace(/^Speaker 1 - /, ''),
    search: () => [...document.querySelectorAll('input')].find((i) => /Search/i.test(i.placeholder || '') && h.visible(i)),
    speakerBtn: () => h.byText(/^Speaker 1\b/),
    // 「Style」芯片（class attribute-chip、aria-label Style）：写了自定义风格后文案会变成风格内容，所以按 aria-label 找
    styleChip: () => [...document.querySelectorAll('button.attribute-chip')].find((b) => h.visible(b) && /style/i.test(clean(b.getAttribute('aria-label') || ''))) || null,
    speechBox: () => [...document.querySelectorAll('textarea')].find((t) => h.visible(t) && /Type '<' for tags/.test(t.placeholder || '')),
    styleBox: () => [...document.querySelectorAll('textarea')].find((t) => h.visible(t) && /Describe the voice style/.test(t.placeholder || '')),
    runBtn: () => h.byText(/^Run\b/) || h.byLabel(/^Run\b/) || document.querySelector('button[data-testid*="run" i]'),
    // 最新一段音频的 data: WAV（后台标签页里 audio 不加载元数据，拿不到 duration，时长落盘后用 ffprobe 算）
    wavData: () => { const list = document.querySelectorAll('audio'); const src = list[list.length - 1]?.currentSrc || list[list.length - 1]?.src || ''; return src.startsWith('data:audio/wav') ? src : null; },
    // Download 按钮文案前有图标（download Download）
    downloadBtn: () => h.byText(/download$/i) || h.byLabel(/^download$/i),
  };
  return true;
};

const SPEECH_URL = 'https://aistudio.google.com/generate-speech';
const tab = await openTab(SPEECH_URL, { port: Number(values.port) || 9222 });
// 点一个控件并确认它起了作用。只用页面内的 el.click()：后台标签页里 CDP 鼠标事件的坐标不可靠，点偏到遮罩上会把编辑器整个关掉。
// effect 是「起了作用」的页面判断（已经成立就不点）；wait 是机器满载时等页面反应的时间；没反应就报错并附上可见控件
const took = (effect, wait = 6000) => tab.waitFor(effect, { timeout: wait, interval: 500 }).then(() => true, () => false);
const activate = async (label, effect, wait, finder, ...args) => {
  if (await took(effect, wait)) return;
  try { await tab.jsClick(finder, ...args); } catch (error) { log('click', label, 'failed:', error.message.split('\n')[0]); }
  if (await took(effect, wait)) return;
  const controls = await tab.evaluate(() => window.__h.controls()).catch(() => ['(页面不可达)']);
  throw new Error(`点「${label}」后没有反应 | 可见控件：${controls.join(' ; ').slice(0, 1200)}`);
};
// 收掉 Style 下拉（下拉开着时 Run 点不动）：CDP 的按键 / 鼠标事件在后台标签页里送不到页面，Esc 不管用，
// 所以在页面内点下拉自己的遮罩（最后一个 .cdk-overlay-backdrop）。编辑器自己也有遮罩，所以只在菜单条目可见时才点
const menuOpen = () => tab.evaluate(() => Boolean(window.__h.menuItem(/./))).catch(() => false);
const dismissMenu = async () => {
  for (let i = 0; i < 2 && (await menuOpen()); i++) {
    await tab.jsClick(() => [...document.querySelectorAll('.cdk-overlay-backdrop')].pop()).catch(() => {});
    await sleep(1200);
  }
};
// 下载落到批次的 download 目录（结束恢复浏览器默认行为）
const downloadDir = path.join(batchDir, 'download');
fs.mkdirSync(downloadDir, { recursive: true });
const listDownloads = () => new Set(fs.readdirSync(downloadDir));

const OPEN_ATTEMPTS = 5;
const OPEN_RETRY_PAUSE = 20000;
const hasCreate = () => [...document.querySelectorAll('[role="button"]')].some((b) => /Create new dialog/.test(b.innerText || '') && b.getBoundingClientRect().width > 0);
const results = [];
let freshTab = true;
let downloadsDirected = false;
try {
  for (const line of tasks) {
    if (line.skip) { log(line.id, 'exists, skipping'); results.push({ id: line.id, ok: true, skipped: true }); continue; }
    // 单镜失败不中止整批：记下来继续下一条，末尾汇总（已有 WAV 的镜头下次自动跳过）
    try {
      const started = Date.now();
      // 每条台词一个新对话：状态干净，播放器与 Download 只对应这一条。
      // 落地页的引导和编辑器的懒加载分片都靠网络：到 Google 的网络不稳时落地页要几分钟才出来，点「新建对话」还会落到 /520 错误页。
      // 所以以 Speaker 按钮出现为准，没出现就重新导航整镜重试。
      let opened = false;
      for (let attempt = 0; attempt < OPEN_ATTEMPTS && !opened; attempt++) {
        if (attempt > 0) { log(line.id, `编辑器没打开，${OPEN_RETRY_PAUSE / 1000} 秒后重新加载（第 ${attempt + 1}/${OPEN_ATTEMPTS} 次）`); await sleep(OPEN_RETRY_PAUSE); }
        // 刚打开的标签页已经在这一页，不用再导航一次
        if (!freshTab) await tab.call('Page.navigate', { url: SPEECH_URL });
        freshTab = false;
        await sleep(2500);
        const lastAttempt = attempt === OPEN_ATTEMPTS - 1;
        const ready = await tab.waitFor(hasCreate, { timeout: 240000, interval: 2000, label: 'Create new dialog' }).then(() => true, () => false);
        if (!ready) {
          log(line.id, 'landing not ready, at', await tab.evaluate(() => location.pathname).catch(() => 'unreachable'));
          if (lastAttempt) throw new Error(`重试 ${OPEN_ATTEMPTS} 次，落地页都没有就绪`);
          continue;
        }
        log(line.id, 'page ready', Math.round((Date.now() - started) / 1000) + 's');
        await tab.evaluate(HELPERS);
        // 这张卡收不到 CDP 鼠标事件（埋点会触发、路由不跳），只认页面内 el.click()
        await tab.jsClick(() => document.querySelector('[data-testid="create-new-dialog-card"]') || window.__h.byText(/Create new dialog/)).catch((error) => log(line.id, 'click failed', error.message));
        opened = await tab.waitFor(() => Boolean(window.__h.speakerBtn()), { timeout: 90000, interval: 1000, label: 'Speaker 1' }).then(() => true, async () => {
          log(line.id, 'editor not open, now at', await tab.evaluate(() => location.pathname).catch(() => 'unreachable'));
          return false;
        });
      }
      if (!opened) throw new Error(`重试 ${OPEN_ATTEMPTS} 次，编辑器都没有打开`);
      await tab.evaluate(HELPERS);
      // 运行设置面板里的模型列表也要等一次请求（实测编辑器打开后 3 秒还没有、13 秒才出现），网络慢时更久；用 textContent 核对模型
      await tab.waitFor(() => document.documentElement.textContent.includes('gemini-3.8-flash-tts'), { timeout: 180000, interval: 1000, label: 'Gemini 3.8 Flash TTS' });

      // 音色：打开 Speaker 面板 → 搜索 → 等列表停稳 → 点那张卡；以 Speaker 按钮文案为准，没变就再点一次（最多三次）
      // 页面函数拿不到 Node 侧的变量：正则一律以 source 字符串传进去
      const voiceRe = new RegExp(`^${escapeRe(line.voice)}\\b`);
      const speakerSet = (src) => new RegExp(src).test(window.__h.speakerName());
      const optionReady = (name, src) => Boolean(window.__h.voiceOption(name, src));
      const voiceArgs = [line.voice, voiceRe.source];
      let picked = await tab.evaluate(speakerSet, voiceRe.source);
      for (let attempt = 0; attempt < 3 && !picked; attempt++) {
        await tab.evaluate(HELPERS);
        await activate('Speaker 面板', () => Boolean(window.__h.search()), 10000, () => window.__h.speakerBtn());
        await tab.setValue(() => window.__h.search(), line.voice);
        await tab.waitFor(optionReady, { timeout: 30000, label: `voice ${line.voice}`, args: voiceArgs });
        await sleep(2500);
        await tab.evaluate((src) => { window.__h.voiceSrc = src; }, voiceRe.source);
        // 选中后 Speaker 按钮文案立刻变成音色名；面板会留着显示「Current voice」
        await activate(`音色 ${line.voice}`, () => new RegExp(window.__h.voiceSrc).test(window.__h.speakerName()), 10000, (name, src) => window.__h.voiceOption(name, src), ...voiceArgs);
        picked = await tab.evaluate(speakerSet, voiceRe.source);
      }
      await tab.evaluate(HELPERS);
      if (await tab.evaluate(() => Boolean(window.__h.search()))) { await tab.jsClick(() => window.__h.closeVoicePanel()).catch(() => {}); await sleep(800); }
      log(line.id, 'speaker', JSON.stringify(await tab.evaluate(() => window.__h.speakerBtn()?.innerText)));

      // Style：自定义 Style 的输入框在「Style」芯片弹出的下拉里（和预设项同一块面板），收起下拉就不可见。
      // 写入后要在输入框上派发 blur 才提交（不提交的话收起就丢）；点遮罩收起（下拉开着时 Run 点不动），再点开核对值还在
      const style = composeTtsStyle(line);
      const styleReady = () => Boolean(window.__h.styleBox());
      await activate('Style 下拉', styleReady, 10000, () => window.__h.styleChip());
      await tab.setValue(() => window.__h.styleBox(), style);
      await tab.evaluate(() => window.__h.styleBox().dispatchEvent(new Event('blur', { bubbles: true })));
      await sleep(1000);
      await dismissMenu();
      await activate('Style 下拉', styleReady, 10000, () => window.__h.styleChip());
      const kept = await tab.evaluate(() => window.__h.styleBox().value);
      await dismissMenu();
      if (kept !== style) throw new Error(`Style 没有保留下来的：${JSON.stringify(kept).slice(0, 80)}`);
      log(line.id, 'style chip:', JSON.stringify(await tab.evaluate(() => window.__h.styleChip()?.innerText)));
      await tab.waitFor(() => Boolean(window.__h.speechBox()), { timeout: 30000, label: 'speech textarea' });
      await tab.setValue(() => window.__h.speechBox(), line.text);
      await tab.evaluate(() => window.__h.speechBox().dispatchEvent(new Event('blur', { bubbles: true })));
      await sleep(500);
      const written = await tab.evaluate(() => window.__h.speechBox().value);
      if (written.replace(/\r\n/g, '\n').trim() !== line.text.trim()) throw new Error(`台词没有写进输入框：${JSON.stringify(written)}`);
      log(line.id, 'voice', line.voice, '| chars', line.text.length, '| style chars', style.length);

      // Run → 等播放器有完整时长。短台词的 Stop 只闪现一两秒，不拿它当唯一信号：
      // 点完看 10 秒内有没有 Stop / 音频 / Download，都没有再在页面内发一次 Ctrl+Enter
      const before = listDownloads();
      await dismissMenu();
      await tab.evaluate(HELPERS);
      const signs = () => Boolean(window.__h.byText(/\bstop\b/i)) || Boolean(window.__h.byLabel(/\bstop\b/i)) || document.querySelectorAll('audio').length > 0 || Boolean(window.__h.downloadBtn());
      await tab.jsClick(() => window.__h.runBtn());
      if (!(await took(signs, 10000))) {
        log(line.id, 'Run 没反应，改用 Ctrl+Enter');
        await tab.evaluate(() => window.__h.speechBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, ctrlKey: true, bubbles: true })));
        if (!(await took(signs, 10000))) {
          const controls = await tab.evaluate(() => window.__h.controls()).catch(() => ['(页面不可达)']);
          throw new Error(`按钮与 Ctrl+Enter 都没有开始生成 | 可见控件：${controls.join(' ; ').slice(0, 800)}`);
        }
      }
      // 等生成结束：Stop 消失、Run 恢复、Download 可用，且播放器出现非零时长或 Play/Pause 按钮并连续稳定 2 秒
      const waitDeadline = Date.now() + Math.max(180000, Math.min(600000, line.text.length * 700));
      let stableTicks = 0;
      let lastSig = '';
      let ready = false;
      while (Date.now() < waitDeadline) {
        const snap = await tab.evaluate(() => {
          const stop = Boolean(window.__h.byText(/\bstop\b/i)) || Boolean(window.__h.byLabel(/\bstop\b/i));
          const run = window.__h.runBtn();
          const runEnabled = Boolean(run && !run.disabled);
          const dl = window.__h.downloadBtn();
          const dlEnabled = Boolean(dl && !dl.disabled);
          const hasPlayerToggle = Boolean(window.__h.byLabel(/^(play|pause)$/i) || window.__h.byText(/^(play_circle|pause_circle)$/i));
          const clocks = document.body.innerText.match(/\b\d+:[0-5]\d\b/g) || [];
          const hasNonZeroClock = clocks.some((c) => c !== '0:00');
          return { stop, runEnabled, dlEnabled, hasPlayerToggle, hasNonZeroClock, clocks: clocks.join(',') };
        });
        if (!snap.stop && snap.runEnabled && snap.dlEnabled && (snap.hasNonZeroClock || snap.hasPlayerToggle)) {
          const sig = `${snap.clocks}|${snap.hasPlayerToggle}`;
          stableTicks = sig === lastSig ? stableTicks + 1 : 1;
          lastSig = sig;
          if (stableTicks >= 2) { ready = true; break; }
        } else {
          stableTicks = 0;
          lastSig = '';
        }
        await sleep(1000);
      }
      if (!ready) {
        const controls = await tab.evaluate(() => window.__h.controls()).catch(() => ['(页面不可达)']);
        throw new Error(`等待超时：finished player | 可见控件：${controls.join(' ; ').slice(0, 600)}`);
      }
      // 落盘：始终走页面 Download 按钮（<audio> 的 data:audio/wav 只是 ~5KB 流式占位片断，不是完整音轨）
      if (!downloadsDirected) {
        await tab.browserCall('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true });
        downloadsDirected = true;
      }
      const beforeDl = listDownloads();
      await tab.waitFor(() => Boolean(window.__h.downloadBtn()), { timeout: 30000, label: 'Download' });
      await tab.jsClick(() => window.__h.downloadBtn());
      let saved = null;
      let prevFile = '';
      let prevSize = -1;
      for (const deadline = Date.now() + 120000; Date.now() < deadline && !saved;) {
        await sleep(500);
        const fresh = [...listDownloads()].filter((name) => !beforeDl.has(name) && !/\.crdownload$/i.test(name));
        const wav = fresh.find((name) => /\.wav$/i.test(name));
        if (!wav) continue;
        const candidate = path.join(downloadDir, wav);
        const size = fs.statSync(candidate).size;
        if (size > 20000 && wav === prevFile && size === prevSize) {
          saved = candidate;
        } else {
          prevFile = wav;
          prevSize = size;
        }
      }
      if (!saved) throw new Error('Download 后 120 秒内没有看到完整 WAV');
      fs.copyFileSync(saved, line.out);
      try { fs.unlinkSync(saved); } catch { /* keep */ }
      const seconds = durationOf(line.out);
      const minExpectedSec = line.isGroup
        ? Math.min(20, line.children.reduce((s, c) => s + c.text.length, 0) * 0.08)
        : Math.min(0.8, line.text.length * 0.08);
      if (seconds < minExpectedSec) throw new Error(`音频时长可疑：${seconds.toFixed(2)} 秒`);
      if (line.isGroup) {
        log(line.id, 'SAVED group', path.basename(line.out), '|', seconds.toFixed(2), 's, splitting...');
        const splitRes = splitBatchWav({
          wavPath: line.out,
          spec: {
            batch: values.batch,
            voice: line.voice,
            style,
            engine: MODEL,
            lines: line.children.map((c) => ({
              id: c.id,
              fileBase: c.fileBase,
              expected: c.dialogue,
              ...(c.text !== c.dialogue ? { ttsText: c.text } : {}),
            })),
          },
          outDir: voicesDir,
          segmentsOut: segmentsFile,
        });
        const latestSegments = readJson(segmentsFile, []);
        segments.length = 0;
        segments.push(...latestSegments);
        if (!splitRes.items?.length) {
          throw new Error(`合批切分失败(${line.id}): ${splitRes.reason || '无切分结果'}`);
        }
        for (const item of splitRes.items) {
          results.push({
            id: item.id,
            groupId: line.id,
            ok: item.ok,
            file: `voices/${item.fileBase || safeFileSlug(item.id)}.wav`,
            seconds: item.clipDuration,
            matchRatio: item.matchRatio,
            transcript: item.transcript,
            voice: line.voice,
            ...(item.ok ? {} : { error: `切分对齐匹配度过低 (${item.matchRatio}): ${item.transcript}` }),
          });
          log(item.id, item.ok ? 'SPLIT OK' : 'SPLIT FAIL', `${item.clipStart}s..${item.clipEnd}s (${item.clipDuration}s)`, `match=${item.matchRatio}`);
        }
      } else {
        const existing = segments.findIndex((s) => s.id === line.id);
        const entry = {
          id: line.id,
          file: `voices/${line.fileBase}.wav`,
          start: 0,
          end: Number(seconds.toFixed(2)),
          voice: line.voice,
          expected: line.dialogue,
          ...(line.text !== line.dialogue ? { ttsText: line.text } : {}),
          engine: MODEL,
          style,
          batch: values.batch,
          generatedAt: new Date().toISOString(),
        };
        if (existing >= 0) segments[existing] = entry; else segments.push(entry);
        fs.writeFileSync(segmentsFile, JSON.stringify(segments, null, 2) + '\n');
        results.push({ id: line.id, ok: true, file: entry.file, seconds: Number(seconds.toFixed(2)), voice: line.voice, wall: Math.round((Date.now() - started) / 1000) });
        log(line.id, 'SAVED', path.basename(line.out), '|', seconds.toFixed(2), 's | wall', Math.round((Date.now() - started) / 1000) + 's');
      }
    } catch (error) {
      const message = String(error?.message || error).slice(0, 500);
      results.push({ id: line.id, ok: false, error: message });
      log('FAILED', line.id, message);
      await sleep(OPEN_RETRY_PAUSE);
    }
  }
} finally {
  await tab.browserCall('Browser.setDownloadBehavior', { behavior: 'default' }).catch(() => {});
  await tab.close();
}
console.log(JSON.stringify({ ok: results.every((r) => r.ok), batch: values.batch, segments: path.relative(dir, segmentsFile).split(path.sep).join('/'), results }, null, 2));
if (results.some((r) => !r.ok)) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
