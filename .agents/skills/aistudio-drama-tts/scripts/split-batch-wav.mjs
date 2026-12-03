#!/usr/bin/env node
// 将同一场景合批生成的 AI Studio TTS 长音频按 FunASR（FSMN-VAD + SenseVoiceSmall）转写对齐，
// 在镜间静音谷底自动切分为单镜 WAV，并更新 segments.json。
// 用法：node split-batch-wav.mjs --wav <合批.wav> --spec <spec.json> --out-dir <voicesDir> [--segments-out <segments.json>] [--python <exe>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
const SEGMENTS_PY = path.join(REPO_ROOT, 'webasset/scripts/drama-speech-segments.py');

export const MIN_MATCH_RATIO = 0.65;
const MAX_SEGMENTS_PER_LINE = 10;
const EXEC_MAX_BUFFER = 128 * 1024 * 1024;
const AUDIO_TAG_RE = /<\s*(?:cough|breath|sigh|gasp|laugh|cry|pant|groan|sob|yawn)\s*>/i;
const INTERJECTION_ONLY_RE = /^[咳啊呼嗯唔呃唉哎哈哼嘶哇呜呀哦嘿啧喂呐呵哟]+$/u;

export function isNonVerbalLine(line) {
  const tts = String(line?.ttsText || '');
  if (AUDIO_TAG_RE.test(tts)) return true;
  const cleaned = cleanSpeechText(line?.expected || '');
  return Boolean(cleaned && cleaned.length <= 6 && INTERJECTION_ONLY_RE.test(cleaned));
}

export function cleanSpeechText(text) {
  return String(text || '')
    .replace(/<[^>]*>/g, '')
    .replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '');
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a[i - 1];
    for (let j = 1; j <= n; j++) {
      const cost = ca === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

export function similarityScore(expectedRaw, transcriptRaw) {
  const a = cleanSpeechText(expectedRaw);
  const b = cleanSpeechText(transcriptRaw);
  if (!a && !b) return 1;
  if (!a || !b) return 0;
  const maxLen = Math.max(a.length, b.length);
  const dist = levenshtein(a, b);
  return Math.max(0, 1 - dist / maxLen);
}

/**
 * 将 FunASR 返回的按顺序排列的 VAD 语音段对齐并合并到 N 镜台词。
 * @param {Array<{start: number, end: number, text: string}>} asrSegments
 * @param {Array<{id: string, expected: string}>} lines
 */
export function alignSegmentsToLines(asrSegments, lines) {
  const N = Array.isArray(lines) ? lines.length : 0;
  const M = Array.isArray(asrSegments) ? asrSegments.length : 0;
  if (N === 0) return { ok: true, items: [] };
  if (M < N) {
    return {
      ok: false,
      reason: `VAD 段数(${M})少于镜数(${N})，停顿可能未拉开`,
      items: [],
    };
  }

  function solveDp(maxSegsPerLine) {
    const dp = Array.from({ length: N + 1 }, () => new Array(M + 1).fill(-Infinity));
    const back = Array.from({ length: N + 1 }, () => new Array(M + 1).fill(-1));
    dp[0][0] = 0;

    for (let i = 1; i <= N; i++) {
      const line = lines[i - 1];
      const alignTarget = line.ttsText || line.expected;
      const weight = Math.max(1, cleanSpeechText(alignTarget).length);
      for (let j = i; j <= M - (N - i); j++) {
        const minK = maxSegsPerLine > 0 ? Math.max(i - 1, j - maxSegsPerLine) : i - 1;
        for (let k = minK; k < j; k++) {
          if (!Number.isFinite(dp[i - 1][k])) continue;
          const mergedText = asrSegments.slice(k, j).map((s) => s.text || '').join('');
          const sim = similarityScore(alignTarget, mergedText);
          // 句间加入 <long pause> 时停顿更宽，优先在更宽的静音间隙处切分（小权重，不压倒台词文本匹配）
          const gapBonus = i > 1 && k > 0
            ? Math.min(1.5, Math.max(0, Number(asrSegments[k].start) - Number(asrSegments[k - 1].end))) * 0.25
            : 0;
          const total = dp[i - 1][k] + sim * weight + gapBonus;
          if (total > dp[i][j]) {
            dp[i][j] = total;
            back[i][j] = k;
          }
        }
      }
    }
    return { dp, back };
  }

  let { dp, back } = solveDp(M <= N * MAX_SEGMENTS_PER_LINE ? MAX_SEGMENTS_PER_LINE : 0);
  if (!Number.isFinite(dp[N][M])) {
    ({ dp, back } = solveDp(0));
  }

  const ranges = new Array(N);
  let cur = M;
  for (let i = N; i >= 1; i--) {
    const k = back[i][cur];
    if (k < 0) {
      return { ok: false, reason: '动态规划对齐失败', items: [] };
    }
    ranges[i - 1] = [k, cur];
    cur = k;
  }

  const rawItems = ranges.map(([k, j], i) => {
    const line = lines[i];
    const slice = asrSegments.slice(k, j);
    const transcript = slice.map((s) => s.text || '').join('');
    const alignTarget = line.ttsText || line.expected;
    const matchRatio = Number(similarityScore(alignTarget, transcript).toFixed(3));
    const nonVerbal = isNonVerbalLine(line);
    const start = Number(slice[0].start);
    const end = Number(slice[slice.length - 1].end);
    return {
      id: line.id,
      ...(line.fileBase ? { fileBase: line.fileBase } : {}),
      expected: line.expected,
      ...(line.ttsText ? { ttsText: line.ttsText } : {}),
      ...(nonVerbal ? { nonVerbal: true } : {}),
      transcript,
      start,
      end,
      segmentCount: slice.length,
      matchRatio,
      ok: matchRatio >= MIN_MATCH_RATIO,
    };
  });

  // 含咳嗽/喘息等拟声段的合批，只要有清晰对白邻句通过文本锚定且本段有实际发声时长，即允许按静音谷底切分
  const hasVerbalAnchor = rawItems.some((item) => !item.nonVerbal && item.ok);
  const items = rawItems.map((item) => (
    item.nonVerbal && !item.ok && item.end > item.start && hasVerbalAnchor
      ? { ...item, ok: true }
      : item
  ));

  return {
    ok: items.every((item) => item.ok),
    items,
  };
}

/**
 * 在两镜间隙 [leftEndSec, rightStartSec] 内寻找能量最低的 20ms 窗口中心点作为切点。
 */
export function findQuietCut(samples, sampleRate, leftEndSec, rightStartSec) {
  const mid = (leftEndSec + rightStartSec) / 2;
  if (!samples || !samples.length || rightStartSec - leftEndSec < 0.04) {
    return mid;
  }
  const win = Math.max(1, Math.round(sampleRate * 0.02));
  const hop = Math.max(1, Math.round(sampleRate * 0.01));
  const startIdx = Math.max(0, Math.floor(leftEndSec * sampleRate));
  const endIdx = Math.min(samples.length, Math.ceil(rightStartSec * sampleRate));
  if (endIdx - startIdx <= win) return mid;

  let bestCenter = mid;
  let bestEnergy = Infinity;
  for (let pos = startIdx; pos + win <= endIdx; pos += hop) {
    let sumSq = 0;
    for (let t = pos; t < pos + win; t++) {
      const v = samples[t];
      sumSq += v * v;
    }
    if (sumSq < bestEnergy) {
      bestEnergy = sumSq;
      bestCenter = (pos + win / 2) / sampleRate;
    }
  }
  return bestCenter;
}

function resolvePythonExe(explicitPython) {
  if (explicitPython) return explicitPython;
  try {
    const local = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.hgame.local.json'), 'utf8'));
    if (local?.speech?.pythonExe) return local.speech.pythonExe;
  } catch {
    // ignore
  }
  return 'python';
}

function readPcm16k(wavPath) {
  const raw = execFileSync('ffmpeg', [
    '-v', 'error', '-i', wavPath, '-ac', '1', '-ar', '16000', '-f', 'f32le', '-',
  ], { maxBuffer: EXEC_MAX_BUFFER });
  return new Float32Array(raw.buffer, raw.byteOffset, Math.floor(raw.byteLength / 4));
}

function durationOf(wavPath) {
  return Number(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wavPath,
  ]).toString().trim());
}

function runFunAsrOnWav(wavPath, pythonExe) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hgame-tts-split-'));
  try {
    // drama-speech-segments.py 的 probe_size 期望输入包含 v:0 视频流，给纯音频套一个零成本黑帧外壳供其探针读取。
    const wrapped = path.join(tmpDir, 'wrapped.mkv');
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=black:s=16x16:r=1',
      '-i', wavPath,
      '-shortest', '-c:v', 'mpeg4', '-c:a', 'pcm_s16le',
      wrapped,
    ], { stdio: 'pipe' });

    const jobPath = path.join(tmpDir, 'job.json');
    fs.writeFileSync(jobPath, JSON.stringify({ files: [{ id: 'batch', path: wrapped }] }));
    const stdout = execFileSync(pythonExe, [SEGMENTS_PY, jobPath], {
      encoding: 'utf8',
      maxBuffer: EXEC_MAX_BUFFER,
    });
    const line = stdout.split(/\r?\n/).find((l) => l.startsWith('__RESULT__'));
    if (!line) throw new Error('drama-speech-segments.py 未返回 __RESULT__');
    const parsed = JSON.parse(line.slice('__RESULT__'.length));
    return parsed.results[0];
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function splitBatchWav({ wavPath, spec, outDir, segmentsOut, pythonExe }) {
  const python = resolvePythonExe(pythonExe);
  const asrResult = runFunAsrOnWav(wavPath, python);
  const totalDuration = durationOf(wavPath);
  const alignment = alignSegmentsToLines(asrResult.segments || [], spec.lines || []);
  if (!alignment.items.length) {
    return {
      ok: false,
      wavPath,
      totalDuration,
      vadSegments: asrResult.segments || [],
      reason: alignment.reason || '对齐结果为空',
      items: [],
    };
  }

  const samples = readPcm16k(wavPath);
  const cuts = [];
  for (let i = 0; i < alignment.items.length - 1; i++) {
    const leftEnd = alignment.items[i].end;
    const rightStart = alignment.items[i + 1].start;
    cuts.push(findQuietCut(samples, 16000, leftEnd, rightStart));
  }

  fs.mkdirSync(outDir, { recursive: true });
  const existingSegments = segmentsOut && fs.existsSync(segmentsOut)
    ? JSON.parse(fs.readFileSync(segmentsOut, 'utf8'))
    : [];

  const now = new Date().toISOString();
  const groupName = path.basename(wavPath);
  const outputs = alignment.items.map((item, i) => {
    const clipStart = i === 0
      ? Math.max(0, item.start - 0.12)
      : Math.max(cuts[i - 1], item.start - 0.08);
    const clipEnd = i === alignment.items.length - 1
      ? Math.min(totalDuration, item.end + 0.18)
      : Math.min(cuts[i], item.end + 0.08);
    const fileId = String(item.fileBase || item.id).replace(/[^A-Za-z0-9_-]/g, '_');
    const outFile = path.join(outDir, `${fileId}.wav`);
    const clipLen = Math.max(0.05, clipEnd - clipStart);
    execFileSync('ffmpeg', [
      '-v', 'error', '-y',
      '-i', wavPath,
      '-ss', clipStart.toFixed(3),
      '-t', clipLen.toFixed(3),
      '-c:a', 'pcm_s16le',
      outFile,
    ], { stdio: 'pipe' });
    const clipDuration = Number(durationOf(outFile).toFixed(2));
    const gapAfter = i < alignment.items.length - 1
      ? Number((alignment.items[i + 1].start - item.end).toFixed(3))
      : null;

    const entry = {
      id: item.id,
      file: `voices/${fileId}.wav`,
      start: 0,
      end: clipDuration,
      voice: spec.voice,
      expected: item.expected,
      ...(item.ttsText ? { ttsText: item.ttsText } : {}),
      engine: spec.engine || 'gemini-3.8-flash-tts',
      style: spec.style || '',
      batch: spec.batch || '',
      sourceGroup: `voices/${groupName}`,
      transcript: item.transcript,
      matchRatio: item.matchRatio,
      generatedAt: now,
    };

    if (segmentsOut) {
      const idx = existingSegments.findIndex((s) => s.id === item.id);
      if (idx >= 0) existingSegments[idx] = entry;
      else existingSegments.push(entry);
    }

    return {
      ...item,
      clipStart: Number(clipStart.toFixed(3)),
      clipEnd: Number(clipEnd.toFixed(3)),
      clipDuration,
      gapAfter,
      outFile,
    };
  });

  if (segmentsOut) {
    fs.mkdirSync(path.dirname(segmentsOut), { recursive: true });
    fs.writeFileSync(segmentsOut, JSON.stringify(existingSegments, null, 2) + '\n', 'utf8');
  }

  const failedIds = outputs.filter((o) => !o.ok).map((o) => o.id);
  return {
    ok: alignment.ok,
    wavPath,
    totalDuration: Number(totalDuration.toFixed(3)),
    vadCount: (asrResult.segments || []).length,
    passedCount: outputs.length - failedIds.length,
    failedIds,
    cuts: cuts.map((c) => Number(c.toFixed(3))),
    items: outputs,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      wav: { type: 'string' },
      spec: { type: 'string' },
      'out-dir': { type: 'string' },
      'segments-out': { type: 'string' },
      python: { type: 'string' },
    },
  });
  if (!values.wav || !values.spec || !values['out-dir']) {
    console.error('Usage: node split-batch-wav.mjs --wav <batch.wav> --spec <spec.json> --out-dir <voicesDir> [--segments-out <segments.json>] [--python <exe>]');
    process.exit(1);
  }
  const spec = JSON.parse(fs.readFileSync(values.spec, 'utf8'));
  const result = splitBatchWav({
    wavPath: path.resolve(values.wav),
    spec,
    outDir: path.resolve(values['out-dir']),
    segmentsOut: values['segments-out'] ? path.resolve(values['segments-out']) : undefined,
    pythonExe: values.python,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}
