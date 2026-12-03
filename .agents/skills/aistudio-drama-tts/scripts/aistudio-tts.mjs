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
    force: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'fresh-dialog': { type: 'boolean' },
    concurrency: { type: 'string' },
    group: { type: 'boolean', default: false }, 'group-by-voice': { type: 'boolean', default: false }, 'max-group': { type: 'string' },
  },
});
if (!values.slug || !values.chapter || !values.batch) {
  console.error('Usage: node aistudio-tts.mjs --slug <slug> --chapter <n> --batch <batch> [--shots S01-01,S01-02] [--styles <json>] [--texts <json>] [--group | --group-by-voice] [--max-group 6] [--concurrency 2] [--fresh-dialog] [--force] [--dry-run]');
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
    styleChipText: () => clean(h.styleChip()?.innerText || '').replace(/\s*arrow_drop_down$/i, '').trim(),
    speechBox: () => [...document.querySelectorAll('textarea')].find((t) => h.visible(t) && /Type '<' for tags/.test(t.placeholder || '')),
    styleBox: () => [...document.querySelectorAll('textarea')].find((t) => h.visible(t) && /Describe the voice style/.test(t.placeholder || '')),
    runBtn: () => h.byText(/^Run\b/) || h.byLabel(/^Run\b/) || document.querySelector('button[data-testid*="run" i]'),
    audioSig: () => { const list = document.querySelectorAll('audio'); const last = list[list.length - 1]; const src = last?.currentSrc || last?.src || ''; return `${list.length}|${src.slice(0, 96)}|${src.length}`; },
    // Download 按钮文案前有图标（download Download）
    downloadBtn: () => h.byText(/download$/i) || h.byLabel(/^download$/i),
    editorReady: () => Boolean(h.speakerBtn() && h.speechBox() && document.documentElement.textContent.includes('gemini-3.8-flash-tts')),
  };
  return true;
};

const SPEECH_URL = 'https://aistudio.google.com/generate-speech';
const port = Number(values.port) || 9222;
const freshDialog = Boolean(values['fresh-dialog']);
const downloadDir = path.join(batchDir, 'download');
fs.mkdirSync(downloadDir, { recursive: true });
const listDownloads = () => new Set(fs.readdirSync(downloadDir));

const OPEN_ATTEMPTS = 5;
const OPEN_RETRY_PAUSE = 10000;
const hasCreate = () => [...document.querySelectorAll('[role="button"]')].some((b) => /Create new dialog/.test(b.innerText || '') && b.getBoundingClientRect().width > 0);

// 提前跳过已完成条目；按音色分桶派发到各并行标签页，最大化复用已选音色与编辑器会话
const results = [];
const pendingTasks = [];
for (const line of tasks) {
  if (line.skip) {
    log(line.id, 'exists, skipping');
    results.push({ id: line.id, ok: true, skipped: true });
  } else {
    pendingTasks.push(line);
  }
}

const byVoiceBuckets = new Map();
for (const task of pendingTasks) {
  if (!byVoiceBuckets.has(task.voice)) byVoiceBuckets.set(task.voice, []);
  byVoiceBuckets.get(task.voice).push(task);
}
const orderedQueue = [...byVoiceBuckets.values()].flat();
const requestedConcurrency = Number(values.concurrency || 2);
const workerCount = orderedQueue.length === 0 ? 0 : Math.max(1, Math.min(4, Number.isFinite(requestedConcurrency) ? requestedConcurrency : 2, orderedQueue.length));

// 串行锁：分别保护共享 Chrome 下载目录与 segments.json 写入，避免 FunASR 切分阻塞其他并发标签页下载
let dlLock = Promise.resolve();
const withDownloadLock = (fn) => {
  const next = dlLock.then(fn, fn);
  dlLock = next.catch(() => {});
  return next;
};
let segLock = Promise.resolve();
const withSegmentsLock = (fn) => {
  const next = segLock.then(fn, fn);
  segLock = next.catch(() => {});
  return next;
};
let downloadsDirected = false;
let controlWs = null;
let controlSeq = 0;

async function ensureControlWs() {
  if (controlWs && controlWs.readyState === WebSocket.OPEN) return controlWs;
  const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error('CDP 连接失败'));
  });
  controlWs = ws;
  return ws;
}

async function setBrowserDownloadBehavior(params) {
  const ws = await ensureControlWs();
  const id = ++controlSeq;
  await new Promise((resolve, reject) => {
    const onMsg = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id !== id) return;
      ws.removeEventListener('message', onMsg);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method: 'Browser.setDownloadBehavior', params }));
  });
}

async function ensureDownloadsDirected() {
  if (downloadsDirected) return;
  await setBrowserDownloadBehavior({ behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true });
  downloadsDirected = true;
}

async function runWorker(workerIdx, queue) {
  if (!queue.length) return;
  const tab = await openTab(SPEECH_URL, { port });
  const tag = workerCount > 1 ? `[W${workerIdx + 1}]` : '';
  const took = (effect, wait = 6000, interval = 150) => tab.waitFor(effect, { timeout: wait, interval }).then(() => true, () => false);
  const activate = async (label, effect, wait, finder, ...args) => {
    if (await tab.evaluate(effect).catch(() => false)) return;
    try { await tab.jsClick(finder, ...args); } catch (error) { log(tag, 'click', label, 'failed:', error.message.split('\n')[0]); }
    if (await took(effect, wait, 150)) return;
    const controls = await tab.evaluate(() => window.__h.controls()).catch(() => ['(页面不可达)']);
    throw new Error(`点「${label}」后没有反应 | 可见控件：${controls.join(' ; ').slice(0, 1200)}`);
  };
  const menuOpen = () => tab.evaluate(() => Boolean(window.__h.menuItem(/./))).catch(() => false);
  const dismissMenu = async () => {
    for (let i = 0; i < 2 && (await menuOpen()); i++) {
      await tab.jsClick(() => [...document.querySelectorAll('.cdk-overlay-backdrop')].pop()).catch(() => {});
      await sleep(220);
    }
  };

  let freshTab = true;
  let editorOpen = false;
  let lastStyle = null;
  let runCount = 0;

  const openEditor = async (lineId, forceNav = false) => {
    let opened = false;
    for (let attempt = 0; attempt < OPEN_ATTEMPTS && !opened; attempt++) {
      if (attempt > 0) {
        log(tag, lineId, `编辑器没打开，${OPEN_RETRY_PAUSE / 1000} 秒后重新加载（第 ${attempt + 1}/${OPEN_ATTEMPTS} 次）`);
        await sleep(OPEN_RETRY_PAUSE);
      }
      if (!freshTab && (attempt > 0 || forceNav)) await tab.call('Page.navigate', { url: SPEECH_URL });
      freshTab = false;
      const lastAttempt = attempt === OPEN_ATTEMPTS - 1;
      const ready = await tab.waitFor(hasCreate, { timeout: 240000, interval: 400, label: 'Create new dialog' }).then(() => true, () => false);
      if (!ready) {
        log(tag, lineId, 'landing not ready, at', await tab.evaluate(() => location.pathname).catch(() => 'unreachable'));
        if (lastAttempt) throw new Error(`重试 ${OPEN_ATTEMPTS} 次，落地页都没有就绪`);
        continue;
      }
      await tab.evaluate(HELPERS);
      await tab.jsClick(() => document.querySelector('[data-testid="create-new-dialog-card"]') || window.__h.byText(/Create new dialog/)).catch((error) => log(tag, lineId, 'click failed', error.message));
      opened = await tab.waitFor(() => Boolean(window.__h.speakerBtn()), { timeout: 90000, interval: 250, label: 'Speaker 1' }).then(() => true, async () => {
        log(tag, lineId, 'editor not open, now at', await tab.evaluate(() => location.pathname).catch(() => 'unreachable'));
        return false;
      });
    }
    if (!opened) throw new Error(`重试 ${OPEN_ATTEMPTS} 次，编辑器都没有打开`);
    await tab.evaluate(HELPERS);
    await tab.waitFor(() => document.documentElement.textContent.includes('gemini-3.8-flash-tts'), { timeout: 180000, interval: 250, label: 'Gemini 3.8 Flash TTS' });
    editorOpen = true;
    lastStyle = null;
    runCount = 0;
  };

  try {
    while (queue.length > 0) {
      const line = queue.shift();
      if (!line) break;
      const started = Date.now();
      try {
        const canReuse = !freshDialog && editorOpen && (await tab.evaluate(() => Boolean(window.__h?.editorReady?.())).catch(() => false));
        if (!canReuse) {
          await openEditor(line.id, !freshTab);
          log(tag, line.id, 'editor ready', Math.round((Date.now() - started) / 1000) + 's');
        } else {
          await tab.evaluate(HELPERS);
        }

        // 1. 音色：已在当前音色上时 0ms 跳过
        const voiceRe = new RegExp(`^${escapeRe(line.voice)}\\b`);
        const speakerSet = (src) => new RegExp(src).test(window.__h.speakerName());
        const optionReady = (name, src) => Boolean(window.__h.voiceOption(name, src));
        const voiceArgs = [line.voice, voiceRe.source];
        let picked = await tab.evaluate(speakerSet, voiceRe.source);
        for (let attempt = 0; attempt < 3 && !picked; attempt++) {
          await activate('Speaker 面板', () => Boolean(window.__h.search()), 10000, () => window.__h.speakerBtn());
          await tab.setValue(() => window.__h.search(), line.voice);
          await tab.waitFor(optionReady, { timeout: 30000, interval: 150, label: `voice ${line.voice}`, args: voiceArgs });
          await sleep(250);
          await tab.evaluate((src) => { window.__h.voiceSrc = src; }, voiceRe.source);
          await activate(`音色 ${line.voice}`, () => new RegExp(window.__h.voiceSrc).test(window.__h.speakerName()), 10000, (name, src) => window.__h.voiceOption(name, src), ...voiceArgs);
          picked = await tab.evaluate(speakerSet, voiceRe.source);
        }
        if (!picked) throw new Error(`未能切换到音色 ${line.voice}`);
        if (await tab.evaluate(() => Boolean(window.__h.search()))) {
          await tab.jsClick(() => window.__h.closeVoicePanel()).catch(() => {});
          await sleep(180);
        }

        // 2. Style：相同 Style 直接跳过；否则写入后直接读 chip 文案确认（仅不一致时才复开面板）
        const style = composeTtsStyle(line);
        if (lastStyle !== style) {
          const styleReady = () => Boolean(window.__h.styleBox());
          await activate('Style 下拉', styleReady, 10000, () => window.__h.styleChip());
          await tab.setValue(() => window.__h.styleBox(), style);
          await tab.evaluate(() => window.__h.styleBox().dispatchEvent(new Event('blur', { bubbles: true })));
          await sleep(160);
          await dismissMenu();
          const chipText = await tab.evaluate(() => window.__h.styleChipText());
          if (!chipText || !style.startsWith(chipText.slice(0, 12))) {
            await activate('Style 下拉', styleReady, 10000, () => window.__h.styleChip());
            const kept = await tab.evaluate(() => window.__h.styleBox().value);
            await dismissMenu();
            if (kept !== style) throw new Error(`Style 没有保留下来：${JSON.stringify(kept).slice(0, 80)}`);
          }
          lastStyle = style;
        }

        // 3. 写入台词
        await tab.waitFor(() => Boolean(window.__h.speechBox()), { timeout: 30000, interval: 150, label: 'speech textarea' });
        await tab.setValue(() => window.__h.speechBox(), line.text);
        await tab.evaluate(() => window.__h.speechBox().dispatchEvent(new Event('blur', { bubbles: true })));
        await sleep(120);
        const written = await tab.evaluate(() => window.__h.speechBox().value);
        if (written.replace(/\r\n/g, '\n').trim() !== line.text.trim()) throw new Error(`台词没有写进输入框：${JSON.stringify(written)}`);
        log(tag, line.id, 'voice', line.voice, '| chars', line.text.length, canReuse ? '| reuse' : '| fresh');

        // 4. Run → 等播放器更新并稳定完成
        await dismissMenu();
        const prevSnap = await tab.evaluate(() => ({
          audioSig: window.__h.audioSig(),
          clocks: (document.body.innerText.match(/\b\d+:[0-5]\d\b/g) || []).join(','),
        }));
        const startedSignal = (prev) => {
          const stop = Boolean(window.__h.byText(/\bstop\b/i) || window.__h.byLabel(/\bstop\b/i));
          const sig = window.__h.audioSig();
          if (stop) return 'stop';
          if (sig !== prev) return 'sig';
          return false;
        };
        await tab.jsClick(() => window.__h.runBtn());
        let beganKind = await tab.waitFor(startedSignal, { timeout: 4000, interval: 150, args: [prevSnap.audioSig] }).catch(() => false);
        if (!beganKind) {
          log(tag, line.id, 'Run 没反应，改用 Ctrl+Enter');
          await tab.evaluate(() => window.__h.speechBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, ctrlKey: true, bubbles: true })));
          beganKind = await tab.waitFor(startedSignal, { timeout: 8000, interval: 150, args: [prevSnap.audioSig] }).catch(() => false);
          if (!beganKind) {
            const controls = await tab.evaluate(() => window.__h.controls()).catch(() => ['(页面不可达)']);
            throw new Error(`按钮与 Ctrl+Enter 都没有开始生成 | 可见控件：${controls.join(' ; ').slice(0, 800)}`);
          }
        }

        const waitDeadline = Date.now() + Math.max(180000, Math.min(600000, line.text.length * 700));
        let stableTicks = 0;
        let lastSig = '';
        let ready = false;
        let sawRunning = beganKind === 'stop';
        let lastSnap = null;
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
            return { stop, runEnabled, dlEnabled, hasPlayerToggle, hasNonZeroClock, clocks: clocks.join(','), audioSig: window.__h.audioSig() };
          });
          lastSnap = snap;
          if (snap.stop) sawRunning = true;
          const freshOutput = runCount === 0 || sawRunning || snap.audioSig !== prevSnap.audioSig || snap.clocks !== prevSnap.clocks;
          if (!snap.stop && snap.runEnabled && snap.dlEnabled && (snap.hasNonZeroClock || snap.hasPlayerToggle) && freshOutput) {
            const sig = `${snap.clocks}|${snap.hasPlayerToggle}|${snap.audioSig}`;
            stableTicks = sig === lastSig ? stableTicks + 1 : 1;
            lastSig = sig;
            if (stableTicks >= 2) { ready = true; break; }
          } else {
            stableTicks = 0;
            lastSig = '';
          }
          await sleep(350);
        }
        if (!ready) {
          const controls = await tab.evaluate(() => window.__h.controls()).catch(() => ['(页面不可达)']);
          throw new Error(`等待超时：finished player | lastSnap=${JSON.stringify(lastSnap)} | 可见控件：${controls.join(' ; ').slice(0, 600)}`);
        }
        runCount += 1;

        // 5. 落盘（加锁串行化 Download，避免并行标签页冲突；5 秒无响应自动补点一次）
        await withDownloadLock(async () => {
          await ensureDownloadsDirected();
          const beforeDl = listDownloads();
          await tab.waitFor(() => Boolean(window.__h.downloadBtn()), { timeout: 30000, interval: 150, label: 'Download' });
          await tab.jsClick(() => window.__h.downloadBtn());
          let saved = null;
          let prevFile = '';
          let prevSize = -1;
          let retriedDl = false;
          const dlStart = Date.now();
          for (const deadline = dlStart + 60000; Date.now() < deadline && !saved;) {
            await sleep(150);
            const allNow = [...listDownloads()];
            const freshAll = allNow.filter((name) => !beforeDl.has(name));
            if (!retriedDl && freshAll.length === 0 && Date.now() - dlStart > 4500) {
              retriedDl = true;
              await tab.jsClick(() => window.__h.downloadBtn()).catch(() => {});
            }
            const fresh = freshAll.filter((name) => !/\.crdownload$/i.test(name));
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
          if (!saved) throw new Error('Download 后 60 秒内没有看到完整 WAV');
          fs.copyFileSync(saved, line.out);
          try { fs.unlinkSync(saved); } catch { /* keep */ }
        });

        const seconds = durationOf(line.out);
        const minExpectedSec = line.isGroup
          ? Math.min(20, line.children.reduce((s, c) => s + c.text.length, 0) * 0.08)
          : Math.min(0.8, line.text.length * 0.08);
        if (seconds < minExpectedSec) throw new Error(`音频时长可疑：${seconds.toFixed(2)} 秒`);

        if (line.isGroup) {
          log(tag, line.id, 'SAVED group', path.basename(line.out), '|', seconds.toFixed(2), 's, splitting...');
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
          });
          if (!splitRes.items?.length) {
            throw new Error(`合批切分失败(${line.id}): ${splitRes.reason || '无切分结果'}`);
          }
          await withSegmentsLock(async () => {
            const current = readJson(segmentsFile, []);
            const nowIso = new Date().toISOString();
            const groupName = path.basename(line.out);
            for (const item of splitRes.items) {
              const fileId = item.fileBase || safeFileSlug(item.id);
              const entry = {
                id: item.id,
                file: `voices/${fileId}.wav`,
                start: 0,
                end: item.clipDuration,
                voice: line.voice,
                expected: item.expected,
                ...(item.ttsText ? { ttsText: item.ttsText } : {}),
                engine: MODEL,
                style,
                batch: values.batch,
                sourceGroup: `voices/${groupName}`,
                transcript: item.transcript,
                matchRatio: item.matchRatio,
                generatedAt: nowIso,
              };
              const idx = current.findIndex((s) => s.id === item.id);
              if (idx >= 0) current[idx] = entry; else current.push(entry);
            }
            fs.writeFileSync(segmentsFile, JSON.stringify(current, null, 2) + '\n');
            segments.length = 0;
            segments.push(...current);
          });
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
            log(tag, item.id, item.ok ? 'SPLIT OK' : 'SPLIT FAIL', `${item.clipStart}s..${item.clipEnd}s (${item.clipDuration}s)`, `match=${item.matchRatio}`);
          }
        } else {
          await withSegmentsLock(async () => {
            const current = readJson(segmentsFile, []);
            const existing = current.findIndex((s) => s.id === line.id);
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
            if (existing >= 0) current[existing] = entry; else current.push(entry);
            fs.writeFileSync(segmentsFile, JSON.stringify(current, null, 2) + '\n');
            segments.length = 0;
            segments.push(...current);
          });
          const wall = Math.round((Date.now() - started) / 1000);
          results.push({ id: line.id, ok: true, file: `voices/${line.fileBase}.wav`, seconds: Number(seconds.toFixed(2)), voice: line.voice, wall });
          log(tag, line.id, 'SAVED', path.basename(line.out), '|', seconds.toFixed(2), 's | wall', wall + 's');
        }
      } catch (error) {
        const message = String(error?.message || error).slice(0, 500);
        results.push({ id: line.id, ok: false, error: message });
        log(tag, 'FAILED', line.id, message);
        editorOpen = false;
        lastStyle = null;
        await sleep(3000);
      }
    }
  } finally {
    await tab.close().catch(() => {});
  }
}

try {
  // 按音色分组均匀分配给各 worker，避免相邻 worker 频繁切音色
  const queues = Array.from({ length: workerCount }, () => []);
  if (workerCount > 0) {
    const voiceGroups = [...byVoiceBuckets.values()];
    voiceGroups.sort((a, b) => b.length - a.length);
    for (const grp of voiceGroups) {
      let targetIdx = 0;
      for (let w = 1; w < workerCount; w++) {
        if (queues[w].length < queues[targetIdx].length) targetIdx = w;
      }
      queues[targetIdx].push(...grp);
    }
    // 如果某个大音色桶全塞到一个 worker 而其它 worker 空闲，把溢出部分均衡分摊
    const avg = Math.ceil(orderedQueue.length / workerCount);
    for (let w = 0; w < workerCount; w++) {
      while (queues[w].length > avg) {
        const emptyIdx = queues.findIndex((q) => q.length < avg);
        if (emptyIdx < 0) break;
        queues[emptyIdx].push(queues[w].pop());
      }
    }
    log(`调度 ${orderedQueue.length} 项任务 → ${workerCount} 路并行后台标签页（按音色聚簇，复用编辑器）`);
    await Promise.all(queues.map((q, idx) => runWorker(idx, q)));
  }
} finally {
  if (downloadsDirected) await setBrowserDownloadBehavior({ behavior: 'default' }).catch(() => {});
  if (controlWs) { try { controlWs.close(); } catch { /* ignore */ } controlWs = null; }
}
console.log(JSON.stringify({ ok: results.every((r) => r.ok), batch: values.batch, segments: path.relative(dir, segmentsFile).split(path.sep).join('/'), results }, null, 2));
if (results.some((r) => !r.ok)) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
