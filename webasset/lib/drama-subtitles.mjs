// 漫剧字幕：给剧本原文（分镜的 dialogue）按成片里的实际人声定时间，输出 ASS（烧进场景 / 章节合并片）和 SRT。
// 时间轴来自 scripts/drama-speech-segments.py（FunASR：VAD 按停顿切人声段落 + 逐段转写），按成片文件缓存；
// 转写文字只用来数字数，字幕一律显示剧本原文，识别的同音字误差不会进字幕。
// 识别不可用时退回语音核对（speechCheck）留下的整段人声区间，按字数均分。
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { TRIM_HEAD_MARGIN } from './drama-speech-trim.mjs';

const execFileP = promisify(execFile);
const WEBASSET_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SEGMENTS_PY = path.join(WEBASSET_ROOT, 'scripts', 'drama-speech-segments.py').split(path.sep).join('/');
// 成片人声分段的缓存目录（每条成片一个 json，按文件 mtime + 大小失效）
const SEGMENTS_CACHE_DIR = '.subtitles';

// 字幕算法版本：切句 / 排布 / 样式规则变了就 +1，已合并的视频会自动重做；缓存里记的内容变了也 +1，旧的成片识别缓存作废
export const SUBTITLE_VERSION = 2;
// 默认样式：字号、描边、边距按视频高度等比缩放（360p 时字号 22）
export const SUBTITLE_STYLE = Object.freeze({
  fontName: 'Microsoft YaHei',
  fontSizeRatio: 0.062,
  outlineRatio: 0.075,
  shadowRatio: 0.028,
  marginVRatio: 0.06,
  marginLRRatio: 0.03,
  maxChars: 16,
  minChars: 3,
  minSec: 0.6,
  leadIn: 0.08,
  tail: 0.25,
  // 识别不出字的段落（叹词、咳嗽）按这个语速估字数
  assumedCharsPerSec: 3,
});

const SIGNIFICANT = /[\u4e00-\u9fffA-Za-z0-9]/u;
const STRONG_PUNCT = '。！？!?；…—';
const WEAK_PUNCT = '，、：,:';
const ALL_PUNCT = `${STRONG_PUNCT}${WEAK_PUNCT}`;
const OUTER_QUOTES = [['「', '」'], ['『', '』'], ['“', '”'], ['‘', '’']];
const countChars = (text) => [...text].filter((ch) => SIGNIFICANT.test(ch)).length;
const round3 = (value) => Math.round(value * 1000) / 1000;
// 一句按人声段落交界切开时，前后两段都至少要有这么多字
const minSplit = 4;

const pad2 = (n) => String(n).padStart(2, '0');

export function resolveSubtitleStyle(width, height, overrides = {}) {
  const base = { ...SUBTITLE_STYLE, ...overrides };
  const fontSize = Math.max(12, Math.round(height * base.fontSizeRatio));
  const style = {
    fontName: base.fontName,
    fontSize,
    outline: Number((fontSize * base.outlineRatio).toFixed(2)),
    shadow: Number((fontSize * base.shadowRatio).toFixed(2)),
    marginV: Math.round(height * base.marginVRatio),
    marginLR: Math.round(width * base.marginLRRatio),
    maxChars: Math.min(base.maxChars, Math.floor((width - Math.round(width * base.marginLRRatio) * 2) / fontSize)),
    minChars: base.minChars,
    minSec: base.minSec,
    leadIn: base.leadIn,
    tail: base.tail,
    assumedCharsPerSec: base.assumedCharsPerSec,
  };
  return style;
}

// 字幕文字：去掉整句外层的引号
export function subtitleText(dialogue) {
  let text = String(dialogue ?? '').trim();
  for (let i = 0; i < 2; i += 1) {
    const pair = OUTER_QUOTES.find(([open]) => text.startsWith(open));
    if (!pair || !text.endsWith(pair[1])) break;
    text = text.slice(1, -1).trim();
  }
  return text;
}

// 按标点把一句台词切成字幕单位：在句末标点和停顿标点处切，太短的并给相邻句，太长的按字数对半再切。
export function splitClauses(text, { maxChars = 16, minChars = 3 } = {}) {
  const pieces = [];
  const chars = [...String(text ?? '')];
  let current = '';
  chars.forEach((ch, index) => {
    current += ch;
    if (!ALL_PUNCT.includes(ch)) return;
    // 连续标点（如「……」）算同一个停顿
    const next = chars[index + 1];
    if (next !== undefined && ALL_PUNCT.includes(next)) return;
    if (countChars(current) === 0) return;
    pieces.push(current);
    current = '';
  });
  if (current.trim()) pieces.push(current);
  const trimmed = pieces.map((piece) => piece.trim()).filter(Boolean);
  const merged = [];
  for (const piece of trimmed) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && countChars(prev) < minChars) merged[merged.length - 1] = prev + piece;
    else merged.push(piece);
  }
  if (merged.length > 1 && countChars(merged[merged.length - 1]) < minChars) {
    merged[merged.length - 2] += merged.pop();
  }
  const out = [];
  // 没有标点可切的长句按字数均分，每条不超过上限
  const splitLong = (piece) => {
    const total = countChars(piece);
    const parts = Math.ceil(total / maxChars);
    if (parts <= 1) {
      out.push(piece);
      return;
    }
    let from = 0;
    for (let p = 1; p < parts; p += 1) {
      const at = offsetAfterChars(piece, Math.round((total * p) / parts));
      out.push(piece.slice(from, at));
      from = at;
    }
    out.push(piece.slice(from));
  };
  merged.forEach(splitLong);
  return out;
}

// 字幕上显示的文字：去掉句首的停顿标点和句尾的逗号 / 句号 / 分号（问号、感叹号、省略号保留）
const displayText = (clause) => clause.replace(/^[\s，、：,]+/u, '').replace(/[，、：,。；]+$/u, '').trim();

/**
 * 一条成片的字幕：把剧本原文的各句对到人声段落上。
 * @param {{ dialogue: string, segments: Array<{ start: number, end: number, chars?: number }>, duration?: number, style?: object }} params
 * @returns {Array<{ start: number, end: number, text: string }>}
 */
export function buildShotCues({ dialogue, segments, duration, style = {} }) {
  const { maxChars = 16, minChars = 3, minSec = 0.6, leadIn = 0.08, tail = 0.25, assumedCharsPerSec = 3 } = style;
  const text = subtitleText(dialogue);
  const pieces = text ? splitClauses(text, { maxChars, minChars }) : [];
  const segs = (Array.isArray(segments) ? segments : [])
    .filter((seg) => Number.isFinite(seg?.start) && Number.isFinite(seg?.end) && seg.end > seg.start)
    .sort((a, b) => a.start - b.start);
  if (!pieces.length || !segs.length) return [];
  // 每个段落的「字数」：识别出字的按识别字数，没识别出字的（叹词、咳嗽）按时长估
  const weights = segs.map((seg) => (Number(seg.chars) > 0 ? Number(seg.chars) : Math.round((seg.end - seg.start) * assumedCharsPerSec)));
  const totalWeight = weights.reduce((sum, value) => sum + value, 0);
  const totalChars = pieces.reduce((sum, piece) => sum + countChars(piece), 0);
  // 剧本里第 n 个有效字说完的时刻：按累计字数比例落到某个段落，段内再按比例。正好落在一段的结尾、后面还有段落时，
  // 取下一段开口的时刻（中间的停顿留给上一条字幕）
  const timeAt = (charsBefore) => {
    if (charsBefore <= 0 || totalChars <= 0) return segs[0].start;
    if (charsBefore >= totalChars) return segs[segs.length - 1].end;
    let remaining = (charsBefore / totalChars) * totalWeight;
    for (let i = 0; i < segs.length; i += 1) {
      if (remaining <= weights[i]) {
        const frac = weights[i] > 0 ? remaining / weights[i] : 1;
        return frac >= 0.999 && i < segs.length - 1 ? segs[i + 1].start : segs[i].start + (segs[i].end - segs[i].start) * frac;
      }
      remaining -= weights[i];
    }
    return segs[segs.length - 1].end;
  };
  // 一句没有标点可切、却跨过好几个人声段落时，按段落交界切开（前后都至少 minSplit 个字），字幕跟着说话走
  const units = [];
  let consumed = 0;
  for (const piece of pieces) {
    const count = countChars(piece);
    const cuts = [];
    for (let j = 1; j < segs.length; j += 1) {
      const weightBefore = weights.slice(0, j).reduce((sum, value) => sum + value, 0);
      const p = Math.round((weightBefore / totalWeight) * totalChars) - consumed;
      if (p >= minSplit && count - p >= minSplit && !cuts.some((cut) => Math.abs(cut.p - p) < minSplit)) cuts.push({ p, time: segs[j].start });
    }
    cuts.sort((a, b) => a.p - b.p);
    let from = 0;
    let startAt = timeAt(consumed);
    for (const cut of cuts) {
      const at = offsetAfterChars(piece, cut.p);
      if (at <= from) continue;
      units.push({ text: piece.slice(from, at), startAt });
      from = at;
      startAt = cut.time;
    }
    units.push({ text: piece.slice(from), startAt });
    consumed += count;
  }
  const limit = Number.isFinite(duration) ? Math.max(0, duration - 0.05) : Infinity;
  const cues = units
    .map((unit) => ({ text: displayText(unit.text), start: Math.max(0, round3(unit.startAt - leadIn)), end: 0 }))
    .filter((unit) => unit.text);
  // 上一条在下一条出现时消失，相邻两条不重叠；最后一句多停一会儿
  cues.forEach((cue, index) => {
    cue.end = index === cues.length - 1 ? Math.min(limit, Math.max(round3(segs[segs.length - 1].end + tail), cue.start + minSec)) : cues[index + 1].start;
  });
  return cues.filter((cue) => cue.end > cue.start);
}

// 第 n 个有效字之后的位置
function offsetAfterChars(text, n) {
  let seen = 0;
  let index = 0;
  while (index < text.length && seen < n) {
    if (SIGNIFICANT.test(text[index])) seen += 1;
    index += 1;
  }
  return index;
}

// 语音核对（speechCheck）存的是裁剪前的人声起止：裁过首部的成片从 start - TRIM_HEAD_MARGIN 开始，换算回成片自己的时间轴
export function speechSpanSegments(check, duration) {
  const start = Number(check?.start);
  const end = Number(check?.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
  const offset = check?.trimmed === true && start >= 0.05 ? start - TRIM_HEAD_MARGIN : 0;
  const from = Math.max(0, round3(start - offset));
  const to = Number.isFinite(duration) ? Math.min(round3(end - offset), round3(duration)) : round3(end - offset);
  if (to <= from) return null;
  const chars = String(check?.transcript || '').split('').filter((ch) => SIGNIFICANT.test(ch)).length;
  return [{ start: from, end: to, chars }];
}

const assEscape = (text) => String(text).replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\r?\n/g, '\\N');

export function formatAssTime(sec) {
  const cs = Math.max(0, Math.round(sec * 100));
  return `${Math.floor(cs / 360000)}:${pad2(Math.floor(cs / 6000) % 60)}:${pad2(Math.floor(cs / 100) % 60)}.${pad2(cs % 100)}`;
}

export function formatSrtTime(sec) {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${pad2(Math.floor(ms / 3600000))}:${pad2(Math.floor(ms / 60000) % 60)}:${pad2(Math.floor(ms / 1000) % 60)},${String(ms % 1000).padStart(3, '0')}`;
}

export function buildAss({ cues, width, height, style = {} }) {
  const resolved = resolveSubtitleStyle(width, height, style);
  const header = [
    '[Script Info]', 'ScriptType: v4.00+', `PlayResX: ${Math.round(width)}`, `PlayResY: ${Math.round(height)}`,
    'WrapStyle: 2', 'ScaledBorderAndShadow: yes', '', '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${resolved.fontName},${resolved.fontSize},&H00FFFFFF,&H00FFFFFF,&H00000000,&H7F000000,0,0,0,0,100,100,0,0,1,${resolved.outline},${resolved.shadow},2,${resolved.marginLR},${resolved.marginLR},${resolved.marginV},1`,
    '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', '',
  ].join('\n');
  return header + cues.map((cue) => `Dialogue: 0,${formatAssTime(cue.start)},${formatAssTime(cue.end)},Default,,0,0,0,,${assEscape(cue.text)}\n`).join('');
}

export function buildSrt(cues) {
  return cues.map((cue, index) => `${index + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${cue.text}\n`).join('\n');
}

// 识别用的 Python：带 FunASR 和 torch 的那个环境，HGAME_SPEECH_PYTHON 优先，其次 .hgame.local.json 的 speech.pythonExe
export function resolveSpeechPython() {
  if (process.env.HGAME_SPEECH_PYTHON) return process.env.HGAME_SPEECH_PYTHON;
  try {
    const local = JSON.parse(readFileSync(path.join(WEBASSET_ROOT, '..', '.hgame.local.json'), 'utf8'));
    const exe = local?.speech?.pythonExe;
    if (exe && existsSync(exe)) return exe;
  } catch {
    // 没有本地配置时回退到 PATH 上的 python
  }
  return 'python';
}

// 有台词、要出字幕的成片
const speakingItems = (items) => items.filter(({ shot }) => shot?.audioType !== 'silent' && subtitleText(shot?.dialogue));

// 读识别缓存：每条成片一个 json，按文件 mtime + 大小失效。返回已缓存的与还没缓存的
function readSegmentCache(cacheDir, files) {
  const cached = new Map();
  const pending = [];
  for (const { id, file } of files) {
    const stat = statSync(file);
    const key = `${Math.round(stat.mtimeMs)}|${stat.size}`;
    const cacheFile = path.join(cacheDir, `${path.basename(file)}.json`);
    let entry = null;
    if (existsSync(cacheFile)) {
      try {
        const raw = JSON.parse(readFileSync(cacheFile, 'utf8'));
        if (raw?.version === SUBTITLE_VERSION && raw?.key === key && Array.isArray(raw.segments)) {
          entry = { segments: raw.segments, duration: Number.isFinite(raw.duration) ? raw.duration : undefined, width: Number(raw.width) || 0, height: Number(raw.height) || 0 };
        }
      } catch {
        // 缓存损坏就重新识别
      }
    }
    if (entry) cached.set(id, entry);
    else pending.push({ id, file, key, cacheFile });
  }
  return { cached, pending };
}

/**
 * 成片的人声分段（相对成片自身时间轴，秒）及其时长、画面尺寸。按文件缓存，只有没缓存过的才交给识别脚本；
 * recognize 为 false 时只读缓存，没缓存的条目不出现在结果里。
 * @returns {Promise<Map<string, { segments: Array<{ start: number, end: number, chars: number }>, duration?: number, width: number, height: number }>>}
 */
export async function loadShotSegments({ cacheDir, files, recognize = true }) {
  const { cached, pending } = readSegmentCache(cacheDir, files);
  if (!pending.length || !recognize) return cached;
  mkdirSync(cacheDir, { recursive: true });
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'hgame-drama-subs-'));
  const jobPath = path.join(tmpDir, 'job.json').split(path.sep).join('/');
  writeFileSync(jobPath, JSON.stringify({ files: pending.map(({ id, file }) => ({ id, path: file.split(path.sep).join('/') })) }), 'utf8');
  try {
    const { stdout } = await execFileP(resolveSpeechPython(), [SEGMENTS_PY, jobPath], {
      encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' }, maxBuffer: 64 * 1024 * 1024, timeout: 20 * 60 * 1000,
    });
    const line = stdout.split(/\r?\n/).find((text) => text.startsWith('__RESULT__'));
    if (!line) throw new Error('识别脚本没有返回结果');
    for (const entry of JSON.parse(line.slice('__RESULT__'.length)).results || []) {
      const item = pending.find((candidate) => candidate.id === entry.id);
      if (!item) continue;
      const record = {
        version: SUBTITLE_VERSION, key: item.key, duration: entry.duration, width: entry.width, height: entry.height,
        segments: (entry.segments || []).map((seg) => ({ start: seg.start, end: seg.end, chars: seg.chars })),
      };
      writeFileSync(item.cacheFile, JSON.stringify(record) + '\n', 'utf8');
      cached.set(entry.id, { segments: record.segments, duration: entry.duration, width: entry.width, height: entry.height });
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
  return cached;
}

// 后台补识别的队列：同一项目一次只跑一个，后到的等前一个跑完再看看还缺什么
const warming = new Map();

/**
 * 给还没缓存的成片补识别并写缓存，不返回字幕，失败不抛。单镜字幕这种只读缓存的入口用它，别让加载模型的二三十秒占着请求。
 * @returns {Promise<number>} 这次新识别的成片数
 */
export function warmShotSegments({ projectDir, items }) {
  const cacheDir = path.join(projectDir, 'media', SEGMENTS_CACHE_DIR);
  const files = speakingItems(items).map(({ shot, file }) => ({ id: shot.id, file }));
  const task = (warming.get(projectDir) || Promise.resolve())
    .then(() => loadShotSegments({ cacheDir, files: readSegmentCache(cacheDir, files).pending }))
    .then((fresh) => fresh.size)
    .finally(() => { if (warming.get(projectDir) === task) warming.delete(projectDir); });
  warming.set(projectDir, task);
  return task.catch(() => 0);
}

/**
 * 一批成片各自的字幕。items: [{ shot, file, duration? }]（duration 用来夹住该成片最后一条字幕，没给就用识别缓存里记的）。
 * 没给 style 时按缓存里记的成片尺寸各自算。识别失败时退回 speechCheck 的整段人声区间，并在 warnings 里说明；
 * recognize 为 false 时只读缓存，还没识别过的成片列在 pending 里（同样先退回 speechCheck）。
 */
export async function collectShotCues({ projectDir, items, style = null, recognize = true }) {
  const cacheDir = path.join(projectDir, 'media', SEGMENTS_CACHE_DIR);
  const speaking = speakingItems(items);
  const cuesByShot = new Map(items.map(({ shot }) => [shot.id, []]));
  const sources = {};
  const warnings = [];
  const pending = [];
  let segmentsById = new Map();
  if (speaking.length) {
    try {
      segmentsById = await loadShotSegments({ cacheDir, files: speaking.map(({ shot, file }) => ({ id: shot.id, file })), recognize });
    } catch (error) {
      warnings.push(`人声分段识别失败，字幕按整段人声时间均分：${String(error?.message || error).split('\n').pop()}`);
    }
  }
  for (const { shot, duration } of speaking) {
    const entry = segmentsById.get(shot.id);
    const clipDuration = Number.isFinite(duration) ? duration : entry?.duration;
    let segments = entry?.segments;
    let source = 'vad';
    if (!segments?.length) {
      if (!recognize && !entry) pending.push(shot.id);
      segments = speechSpanSegments(shot.speechCheck, clipDuration);
      source = 'speechCheck';
      if (!segments) {
        sources[shot.id] = 'none';
        warnings.push(`${shot.id} 没有可用人声时间，这条没有字幕`);
        continue;
      }
    }
    sources[shot.id] = source;
    cuesByShot.set(shot.id, buildShotCues({
      dialogue: shot.dialogue, segments, duration: clipDuration,
      style: style ?? resolveSubtitleStyle(entry?.width || 640, entry?.height || 360),
    }));
  }
  return { cuesByShot, sources, warnings, pending };
}

// 字幕输入摘要：台词、语音核对的人声起止、样式任一变化都会让已合并的视频重做。不含识别结果（同一成片文件的识别结果是确定的）
export function subtitleDigest({ items, width, height, style = {} }) {
  const payload = {
    version: SUBTITLE_VERSION,
    style: resolveSubtitleStyle(width, height, style),
    items: items.map(({ shot }) => {
      const check = shot?.speechCheck || {};
      return { id: shot.id, dialogue: subtitleText(shot.dialogue), audioType: shot.audioType, speech: [check.start, check.end, check.trimmed === true] };
    }),
  };
  return createHash('sha1').update(JSON.stringify(payload)).digest('hex');
}

// 把各条成片的字幕挪到合并片的时间轴上（offset = 前面各条成片的时长之和）
export function offsetCues(cues, offset) {
  return cues.map((cue) => ({ ...cue, start: round3(cue.start + offset), end: round3(cue.end + offset) }));
}
