// 首帧对照（防「张冠李戴」与「首帧换了、成片还是旧的」）：把成片第 0 帧和本章每个镜头的首帧都缩成 128×72 灰度图，
// 两两算皮尔逊相关系数。两层判断：
//   1. 相对排序——成片必须与本镜首帧最像（排第一，或与第一名只差 TIE_MARGIN 以内）。挂错首帧的成片在别的首帧上得分 0.9+、
//      本镜只有 0.17–0.25；而 Veo 会重绘首帧，正确成片与本镜首帧也可能只有 0.85–0.9，所以单看排序抓不到「陈旧」。
//   2. 绝对下限 STALE_MATCH——排第一但低于它，说明成片是从这一镜更早的一版首帧生成的（2026-12-01 重出首帧后，
//      13 条旧成片得分 0.03–0.62，正常成片 ≥ 0.85）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { planSpeechTrim } from './drama-speech-trim.mjs';

export const MATCH_WIDTH = 128;
export const MATCH_HEIGHT = 72;
// 本镜首帧排第一但相似度低于此值：成片是旧版首帧生成的（陈旧），或首帧被改得面目全非。
export const STALE_MATCH = 0.75;
// 最像的「别的首帧」只比本镜首帧高出不到这个值时视为并列（两张首帧几乎相同的镜头），不算张冠李戴。
export const TIE_MARGIN = 0.03;
const TRIM_FRAME_MATCH = 0.97;
const TRIM_DURATION_TOLERANCE_SEC = 0.08;

// 取指定时间的成片画面，默认第 0 帧，缩成 width×height 灰度图。
export function extractGray(file, { width = MATCH_WIDTH, height = MATCH_HEIGHT, at = 0 } = {}) {
  let out;
  try {
    const seek = at > 0 ? ['-ss', String(at)] : [];
    out = execFileSync('ffmpeg', ['-v', 'error', ...seek, '-i', file, '-frames:v', '1', '-vf', `scale=${width}:${height},format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1 << 24 });
  } catch (error) {
    throw new Error(`无法从 ${file} 提取首帧灰度图，请确认 ffmpeg 可用且文件可读取。`, { cause: error });
  }
  const frameBytes = width * height;
  const frames = Math.floor(out.length / frameBytes);
  if (!frames) throw new Error(`无法从 ${file} 提取首帧灰度图（得到 ${out.length} 字节）`);
  return new Uint8Array(out.buffer, out.byteOffset, frameBytes);
}

export function pearson(a, b) {
  if (a.length !== b.length || !a.length) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = 0; i < a.length; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= a.length;
  meanB /= b.length;
  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] - meanA;
    const y = b[i] - meanB;
    cov += x * y;
    varA += x * x;
    varB += y * y;
  }
  if (varA === 0 || varB === 0) return 0;
  return cov / Math.sqrt(varA * varB);
}

// `/files/drama/<slug>/media/x.mp4` → `<projectDir>/media/x.mp4`；非项目内 URL 返回空串。
export function localMediaPath(projectDir, url) {
  const rel = String(url || '').replace(/^\/files\/drama\/[^/]+\//, '');
  if (!rel || rel === url) return '';
  return path.join(projectDir, rel);
}

// 本章全部有 <field> 帧的镜头 → Map(shotId → 灰度向量)。缓存按「路径|mtime|大小」 keyed，帧重出后自动失效。
function frameVectors(projectDir, storyboard, field, cache) {
  const vectors = new Map();
  for (const shot of storyboard.shots || []) {
    if (!shot[field]) continue;
    const file = localMediaPath(projectDir, shot[field]);
    if (!file || !fs.existsSync(file)) continue;
    const stat = fs.statSync(file);
    const key = `${file}|${stat.mtimeMs}|${stat.size}`;
    if (!cache.has(key)) cache.set(key, extractGray(file));
    vectors.set(shot.id, cache.get(key));
  }
  return vectors;
}

export function keyframeVectors(projectDir, storyboard, cache = new Map()) {
  return frameVectors(projectDir, storyboard, 'keyframeUrl', cache);
}

export function matchStartFrame(framePx, vectors, shotId) {
  const scored = [...vectors]
    .map(([id, px]) => ({ id, score: pearson(framePx, px) }))
    .sort((a, b) => b.score - a.score);
  const rank = scored.findIndex((s) => s.id === shotId) + 1;
  const own = rank ? scored[rank - 1].score : 0;
  const best = scored[0] || { id: '', score: 0 };
  const second = scored[1] || null;
  const tiedWithBest = rank !== 1 && best.score - own < TIE_MARGIN;
  // matched：这张成片确实是从本镜首帧生成的（排序过关）；stale：matched 但相似度低于 STALE_MATCH，首帧换过版本了。
  const matched = Boolean(rank) && (rank === 1 || tiedWithBest);
  const stale = matched && own < STALE_MATCH;
  return { rank, own, best, second, total: scored.length, matched, stale, ok: matched && !stale };
}

export function checkShotStartFrame({ projectDir, storyboard, shotId, videoPath, cache = new Map() }) {
  return matchStartFrame(extractGray(videoPath), keyframeVectors(projectDir, storyboard, cache), shotId);
}

function verifiedTrimStart({ check, videoPath, masterPath, opening }) {
  if (!check?.trimmed) return null;
  const trim = planSpeechTrim({ duration: check.duration, speechStart: check.start, speechEnd: check.end });
  if (!trim.trim || trim.start <= 0) return null;
  const length = trim.end - trim.start;
  const duration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
    '-of', 'csv=p=0', videoPath], { encoding: 'utf8', timeout: 10000 }).trim());
  if (!Number.isFinite(duration) || Math.abs(duration - length) > TRIM_DURATION_TOLERANCE_SEC) return null;
  if (pearson(opening, extractGray(masterPath, { at: trim.start })) < TRIM_FRAME_MATCH) return null;
  const midpoint = length / 2;
  const middle = extractGray(videoPath, { at: midpoint });
  return pearson(middle, extractGray(masterPath, { at: trim.start + midpoint })) >= TRIM_FRAME_MATCH ? trim.start : null;
}

function checkRegisteredFrame({ projectDir, chapterId, shot, videoPath, vectors }) {
  const opening = extractGray(videoPath);
  const current = matchStartFrame(opening, vectors, shot.id);
  if (current.ok || !Number.isInteger(chapterId) || chapterId < 1 || !/^[a-z0-9_-]+$/i.test(shot.id)) return current;
  const chapter = String(chapterId).padStart(3, '0');
  const masterPath = path.join(projectDir, 'media', 'flow-downloads', `shot-${chapter}-${shot.id}.mp4`);
  if (!fs.existsSync(masterPath) || masterPath === videoPath) return current;
  let master;
  try {
    master = matchStartFrame(extractGray(masterPath), vectors, shot.id);
  } catch {
    return current;
  }
  if (!master.ok) return current;
  try {
    const start = verifiedTrimStart({ check: shot.speechCheck, videoPath, masterPath, opening });
    if (start !== null) return { ...master, verifiedTrimStart: start };
  } catch {
    // 下载原件或裁剪文件无法比较时保留原告警。
  }
  return { ...current, matchingDownload: true };
}

export function checkChapterStartFrames({ projectDir, storyboard, chapterId }) {
  const cache = new Map();
  const vectors = keyframeVectors(projectDir, storyboard, cache);
  const rows = [];
  for (const shot of storyboard.shots || []) {
    const videoPath = localMediaPath(projectDir, shot.videoUrl);
    if (!videoPath || !fs.existsSync(videoPath)) continue;
    rows.push({ shotId: shot.id, ...checkRegisteredFrame({ projectDir, chapterId, shot, videoPath, vectors }) });
  }
  return rows;
}
