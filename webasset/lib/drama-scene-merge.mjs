// 场景视频合并：把同一场景内已有成片的分镜按顺序用 ffmpeg concat 成一条 mp4，供分镜表"场景行"预览切换是否顺畅。
// 章节分镜表按连续分组输出 media/scene-<章三位>-run-<起始镜序号>.mp4。
// 剧情段落合并沿用 media/scene-<章三位>-<场景ID>.mp4。两者都保留输入清单（分镜、文件、mtime、大小）与各段起点（segments）。
// 清单与当前输入完全一致时直接复用已有产物，不重复编码。
// 合并时把剧本台词按成片里的人声定时间，烧成字幕（webasset/lib/drama-subtitles.mjs）；
// chapterPreviewStatus 在点「章节预览」时先判断章节视频是否需要更新；
// chapterShotSubtitles 给单镜视频预览出同一套字幕（前端叠在播放器上，成片本身不动）。
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { groupDramaShotsByScene } from '../public/js/hgame-drama-scene-state.mjs';
import { SUBTITLE_STYLE, buildAss, buildSrt, collectShotCues, offsetCues, resolveSubtitleStyle, subtitleDigest, warmShotSegments } from './drama-subtitles.mjs';

const execFileP = promisify(execFile);

export class SceneMergeError extends Error {
  constructor(message, code, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

// 把分镜/场景里的媒体 URL（/files/drama/<slug>/media/x.mp4）解析成项目目录内的本地路径；越界或非本地返回 null。
export function resolveDramaMediaPath(projectDir, slug, url) {
  const prefix = `/files/drama/${slug}/`;
  if (typeof url !== 'string' || !url.startsWith(prefix)) return null;
  const rel = url.slice(prefix.length);
  if (!rel || rel.includes('\\') || rel.split('/').some((p) => !p || p === '.' || p === '..') || path.isAbsolute(rel)) return null;
  const file = path.resolve(projectDir, rel);
  const root = path.resolve(projectDir);
  return file.startsWith(root + path.sep) ? file : null;
}

async function probeDuration(file) {
  const { stdout } = await execFileP('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { timeout: 30000 });
  return Number(stdout.trim());
}

// 合并时的响度归一目标（LUFS）。各条 Flow 成片的积分响度实测能差 10 LU 以上（第 1 章 −25.3…−14.6），
// 镜头硬切时音量会明显一跳，所以每条先量一次再补/衰减一个静态增益；null 关闭。
export const DEFAULT_LOUDNESS_TARGET = -16;
// 真峰上限（dBTP）：增益后也不许超过。接近上限的片子少加一点，而不是上限制器压动态。
const MAX_TRUE_PEAK = -1;
// 合并片的帧率与音频采样率：每条成片都定长到整帧，一帧正好 2000 个采样
const MERGE_FPS = 24;
const MERGE_SAMPLE_RATE = 48000;

// 量一条成片的积分响度与真峰。静音或量不出来（-inf）返回 null，这种片子原样拼接。
async function measureLoudness(file) {
  const { stdout, stderr } = await execFileP('ffmpeg', ['-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { timeout: 60000, maxBuffer: 8e6 });
  const log = `${stdout || ''}\n${stderr || ''}`;
  const summary = log.slice(log.lastIndexOf('Summary:'));
  const integrated = Number(/I:\s*(-?[0-9.]+) LUFS/.exec(summary)?.[1]);
  if (!Number.isFinite(integrated)) return null;
  const truePeak = Number(/Peak:\s*(-?[0-9.]+) dBFS/.exec(summary)?.[1]);
  return { integrated, truePeak: Number.isFinite(truePeak) ? truePeak : 0 };
}

function loudnessGainDb(measured, target) {
  if (measured === null || measured === undefined) return 0;
  return Number(Math.min(target - measured.integrated, MAX_TRUE_PEAK - measured.truePeak).toFixed(2));
}

/**
 * @param {{ projectDir: string, slug: string, storyboard: object, sceneId?: string, firstShotId?: string, scenes?: object[], chapterId: number, loudnessTarget?: number|null }} params
 * @returns {Promise<{ videoUrl: string, file: string, shotIds: string[], shotCount: number, totalSec: number, durationSec: number, missingShotIds: string[], mergedAt: string, reused: boolean, loudness: Array<{ shotId: string, gainDb: number, integratedLufs: number|null }>, loudnessGains: Record<string, number>, subtitles: object }>}
 */
export function mergeChapterShots({ projectDir, slug, storyboard, chapterId }) {
  const base = `chapter-${String(chapterId).padStart(3, '0')}`;
  return mergeShots({ projectDir, slug, shots: storyboard.shots ?? [], chapterId,
    base, label: `第 ${chapterId} 章`, loudnessTarget: null, chapterPreview: true });
}

export async function mergeSceneShots({ projectDir, slug, storyboard, sceneId, firstShotId, scenes = [], chapterId, loudnessTarget = DEFAULT_LOUDNESS_TARGET }) {
  let shots;
  let outputKey = sceneId;
  if (firstShotId !== undefined) {
    const group = groupDramaShotsByScene(storyboard, scenes).find((item) => item.shots[0].id === firstShotId);
    if (!group?.scene) throw new SceneMergeError('找不到对应的场景分组，请刷新分镜表。', 'SCENE_RUN_NOT_FOUND', 404);
    if (!group.canPreview) throw new SceneMergeError('场景预览至少需要 3 条已生成的视频。', 'SCENE_TOO_FEW_VIDEOS');
    ({ shots } = group);
    sceneId = group.scene.id;
    outputKey = `run-${group.startIndex + 1}`;
  } else {
    shots = (Array.isArray(storyboard?.shots) ? storyboard.shots : []).filter((s) => s?.sceneId === sceneId);
  }
  if (!shots.length) throw new SceneMergeError(`场景 ${sceneId} 没有分镜。`, 'SCENE_EMPTY', 404);
  const base = `scene-${String(chapterId).padStart(3, '0')}-${outputKey}`;
  return mergeShots({ projectDir, slug, shots, sceneId, chapterId, base, label: `场景 ${sceneId}`, loudnessTarget });
}

async function mergeShots({ projectDir, slug, shots, sceneId, chapterId, base, label, loudnessTarget, chapterPreview = false, subtitles = true, subtitleStyle = {} }) {
  const { withVideo, missingShotIds, inputs } = collectMergeInputs({ projectDir, slug, shots, chapterPreview, label });
  const mediaDir = path.join(projectDir, 'media');
  mkdirSync(mediaDir, { recursive: true });
  const out = path.join(mediaDir, `${base}.mp4`);
  const manifestPath = path.join(mediaDir, `${base}.json`);

  // 各条成片的时长 / 音轨 / 尺寸（合并要用，字幕的时间偏移与字号也靠它）
  const probed = [];
  for (const { shot, file } of withVideo) {
    const info = await probeVideo(file);
    if (!info.width || !info.height) {
      if (chapterPreview) throw new SceneMergeError(`分镜 ${shot.id} 缺少视频画面。`, 'VIDEO_MISSING');
    }
    probed.push(info);
  }
  const [width, height] = evenSize(probed[0]);
  const digest = subtitleDigest({ items: withVideo, width, height, style: subtitleStyle });

  if (existsSync(out) && existsSync(manifestPath)) {
    try {
      const prev = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (manifestIsCurrent(prev, { inputs, loudnessTarget, subtitles, digest })) {
        const loudness = Array.isArray(prev.loudness) ? prev.loudness : [];
        return {
          videoUrl: `/files/drama/${slug}/media/${base}.mp4`,
          file: out,
          shotIds: inputs.map((i) => i.shotId),
          shotCount: inputs.length,
          totalSec: sumShotSeconds(withVideo),
          durationSec: await probeDuration(out),
          missingShotIds,
          mergedAt: String(prev.mergedAt || ''),
          reused: true,
          loudness,
          loudnessGains: gainsByShotId(loudness),
          subtitles: prev.subtitles === true ? { ...prev.subtitleReport, reused: true } : { enabled: false },
        };
      }
    } catch { /* 清单损坏就重新合并 */ }
  }

  // 各条成片的音频采样率（44.1k/48k）与视频 timebase 可能不一致，concat demuxer 只拼包不重采样，
  // 必须走 concat filter：每条先统一 24fps + yuv420p、音频重采样 48k 立体声，画面与声音定长到同一整帧数，再首尾相接。
  const tmpOut = path.join(mediaDir, `.tmp-${base}-${process.pid}.mp4`);
  const args = ['-v', 'error', '-y'];
  const filters = [];
  const pairs = [];
  const loudness = [];
  let inputIndex = 0;
  for (const [shotIndex, { shot, file }] of withVideo.entries()) {
    const { hasAudio, frames } = probed[shotIndex];
    // 画面只补最后一帧不裁，声音补静音或裁掉编码器尾垫，都定到同样的样本数
    const samples = frames * (MERGE_SAMPLE_RATE / MERGE_FPS);
    let fit = '';
    if (chapterPreview) {
      const info = probed[shotIndex];
      if (info.width !== width || info.height !== height) {
        fit = `,scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
      }
      fit += ',setsar=1';
      args.push('-threads', '1');
    }
    args.push('-i', file);
    const v = inputIndex;
    filters.push(`[${v}:v]fps=${MERGE_FPS}${fit},format=yuv420p,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop_duration=2,trim=end_frame=${frames},setpts=PTS-STARTPTS[v${v}]`);
    if (hasAudio) {
      // 静态增益归一到同一积分响度，镜头之间切换时音量不跳；真峰封顶，不上限制器。
      const measured = loudnessTarget === null ? null : await measureLoudness(file);
      const gainDb = loudnessTarget === null ? 0 : loudnessGainDb(measured, loudnessTarget);
      loudness.push({ shotId: shot.id, gainDb, integratedLufs: measured ? measured.integrated : null, truePeakDbtp: measured ? measured.truePeak : null });
      filters.push(`[${v}:a]aresample=${MERGE_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo${gainDb ? `,volume=${gainDb}dB` : ''},apad=pad_dur=2,atrim=end_sample=${samples},asetpts=PTS-STARTPTS[a${v}]`);
      pairs.push(`[v${v}][a${v}]`);
    } else {
      // 无音轨的分镜补一段等长静音，保证拼接后音画对齐
      args.push('-f', 'lavfi', '-i', `anullsrc=r=${MERGE_SAMPLE_RATE}:cl=stereo`);
      const a = inputIndex + 1;
      filters.push(`[${a}:a]atrim=end_sample=${samples},asetpts=PTS-STARTPTS[a${v}]`);
      pairs.push(`[v${v}][a${v}]`);
      inputIndex += 1;
    }
    inputIndex += 1;
  }
  filters.push(`${pairs.join('')}concat=n=${withVideo.length}:v=1:a=1[v][a]`);

  // 每条成片在合并片里的起点 = 前面各段定长之和；字幕挪到合并片时间轴靠它，也记进清单备查
  const segments = [];
  let offset = 0;
  withVideo.forEach(({ shot }, index) => {
    segments.push({ shotId: shot.id, startSec: Math.round(offset * 1e6) / 1e6, durationSec: probed[index].segmentSec });
    offset += probed[index].segmentSec;
  });

  // 字幕：剧本原文按各条成片里的人声定时间，挪到合并片的时间轴后烧进画面
  let subtitleReport = { enabled: false };
  if (subtitles) {
    const style = resolveSubtitleStyle(width, height, subtitleStyle);
    const collected = await collectShotCues({
      projectDir,
      items: withVideo.map(({ shot, file }, index) => ({ shot, file, duration: probed[index].duration })),
      style,
    });
    const cues = [];
    withVideo.forEach(({ shot }, index) => {
      cues.push(...offsetCues(collected.cuesByShot.get(shot.id) || [], segments[index].startSec));
    });
    if (cues.length) {
      writeFileSync(path.join(mediaDir, `${base}.ass`), buildAss({ cues, width, height, style }), 'utf8');
      writeFileSync(path.join(mediaDir, `${base}.srt`), buildSrt(cues), 'utf8');
      // ass 滤镜的文件名按 ffmpeg 的工作目录解析，下面用 media/ 当工作目录，路径里不用转义
      filters.push(`[v]ass=${base}.ass[vs]`);
    } else {
      // 这一组没有台词：清掉上一次合并留下的字幕文件
      for (const ext of ['.ass', '.srt']) {
        try { unlinkSync(path.join(mediaDir, `${base}${ext}`)); } catch { /* 没有旧文件 */ }
      }
    }
    const bySource = {};
    for (const source of Object.values(collected.sources)) bySource[source] = (bySource[source] || 0) + 1;
    subtitleReport = { enabled: true, cues: cues.length, shotCount: withVideo.length, bySource, warnings: collected.warnings, hasAss: cues.length > 0 };
  }

  const videoLabel = subtitleReport.hasAss ? '[vs]' : '[v]';
  if (chapterPreview) args.push('-filter_complex_threads', '2');
  args.push(
    '-filter_complex', filters.join(';'),
    '-map', videoLabel, '-map', '[a]',
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
    tmpOut,
  );
  const mergedAt = new Date().toISOString();
  try {
    await execFileP('ffmpeg', args, { timeout: 15 * 60 * 1000, maxBuffer: 8e6, cwd: mediaDir });
    renameSync(tmpOut, out);
    writeFileSync(manifestPath, JSON.stringify({ sceneId, chapterId, mergedAt, loudnessTarget, inputs, segments, loudness, subtitles: Boolean(subtitles), subtitleDigest: digest, subtitleReport }, null, 2) + '\n', 'utf8');
  } catch (error) {
    try { unlinkSync(tmpOut); } catch { /* ignore */ }
    throw new SceneMergeError(`${label}合并失败：${error.message}`, 'MERGE_FAILED', 500);
  }
  return {
    videoUrl: `/files/drama/${slug}/media/${base}.mp4`,
    file: out,
    shotIds: inputs.map((i) => i.shotId),
    shotCount: inputs.length,
    totalSec: sumShotSeconds(withVideo),
    durationSec: await probeDuration(out),
    missingShotIds,
    mergedAt,
    reused: false,
    loudness,
    loudnessGains: gainsByShotId(loudness),
    subtitles: subtitleReport,
  };
}

// 合并的输入：有成片的分镜（章节预览里文件不存在的直接跳过）及其文件清单。状态检查与合并共用。
function collectMergeInputs({ projectDir, slug, shots, chapterPreview, label }) {
  const withVideo = [];
  const missingShotIds = [];
  for (const sh of shots) {
    if (!sh.videoUrl) { missingShotIds.push(sh.id); continue; }
    const file = resolveDramaMediaPath(projectDir, slug, sh.videoUrl);
    if (chapterPreview && file && !existsSync(file)) { missingShotIds.push(sh.id); continue; }
    if (!file || !existsSync(file)) {
      throw new SceneMergeError(`分镜 ${sh.id} 的视频文件不存在或不在本项目内。`, 'VIDEO_MISSING');
    }
    withVideo.push({ shot: sh, file });
  }
  if (!withVideo.length) throw new SceneMergeError(`${label} 还没有任何分镜视频，无法合并。`, chapterPreview ? 'CHAPTER_NO_VIDEOS' : 'SCENE_NO_VIDEOS');
  const inputs = withVideo.map(({ shot, file }) => {
    const st = statSync(file);
    return { shotId: shot.id, file: path.basename(file), mtimeMs: Math.round(st.mtimeMs), size: st.size };
  });
  return { withVideo, missingShotIds, inputs };
}

// 已合并的视频是否还能直接用：输入清单、响度目标、字幕摘要都一致
function manifestIsCurrent(prev, { inputs, loudnessTarget, subtitles, digest }) {
  if (!prev || JSON.stringify(prev.inputs) !== JSON.stringify(inputs) || prev.loudnessTarget !== loudnessTarget) return false;
  return subtitles ? prev.subtitles === true && prev.subtitleDigest === digest : prev.subtitles !== true;
}

async function probeVideo(file) {
  const probed = JSON.parse((await execFileP('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,duration:format=duration', '-of', 'json', file], { timeout: 30000 })).stdout);
  const video = (probed.streams || []).find((s) => s.codec_type === 'video');
  const audio = (probed.streams || []).find((s) => s.codec_type === 'audio');
  const seconds = (value) => Number(value) || 0;
  // 该成片在合并片里占的整帧数：画面、声音、容器时长里最长的向上取整到整帧。concat 只按整段首尾相接，
  // 声音比画面长十几毫秒时下一段前会多出一帧，累到章末字幕就错开一两秒，所以每段先定长，再按帧数累加偏移。
  const frames = Math.max(1, Math.ceil(Math.max(seconds(video?.duration), seconds(audio?.duration), seconds(probed.format?.duration)) * MERGE_FPS - 1e-3));
  return {
    duration: seconds(probed.format?.duration),
    hasAudio: Boolean(audio),
    width: video?.width || 0,
    height: video?.height || 0,
    frames,
    segmentSec: frames / MERGE_FPS,
  };
}

// 编码器要求偶数尺寸
const evenSize = ({ width, height }) => [width - width % 2, height - height % 2];

/**
 * 章节预览是否需要更新：只比对输入清单与字幕摘要，不编码。每次点「章节预览」先问这里，需要更新再弹窗确认。
 * changes.added / replaced / removed 是相对上次合并新增、换了文件、不再参与的镜头；subtitles 为 true 表示台词或字幕样式变了。
 */
export async function chapterPreviewStatus({ projectDir, slug, storyboard, chapterId }) {
  const base = `chapter-${String(chapterId).padStart(3, '0')}`;
  const { withVideo, missingShotIds, inputs } = collectMergeInputs({ projectDir, slug, shots: storyboard.shots ?? [], chapterPreview: true, label: `第 ${chapterId} 章` });
  const videoFile = path.join(projectDir, 'media', `${base}.mp4`);
  const manifestPath = path.join(projectDir, 'media', `${base}.json`);
  const exists = existsSync(videoFile) && existsSync(manifestPath);
  let prev = null;
  if (exists) {
    try { prev = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { prev = null; }
  }
  const first = await probeVideo(withVideo[0].file);
  const [width, height] = evenSize(first);
  const digest = subtitleDigest({ items: withVideo, width, height });
  let preview = null;
  if (manifestIsCurrent(prev, { inputs, loudnessTarget: null, subtitles: true, digest })) {
    const durationSec = await probeDuration(videoFile).catch(() => 0);
    if (Number.isFinite(durationSec) && durationSec > 0) {
      preview = {
        videoUrl: `/files/drama/${slug}/media/${base}.mp4`,
        mergedAt: String(prev.mergedAt || ''),
        durationSec,
        shotCount: inputs.length,
        subtitles: prev.subtitleReport,
      };
    }
  }
  const prevKeys = new Map((prev?.inputs || []).map((i) => [i.shotId, `${i.mtimeMs}|${i.size}`]));
  const currentIds = new Set(inputs.map((i) => i.shotId));
  return {
    exists,
    upToDate: preview !== null,
    preview,
    mergedAt: exists ? String(prev?.mergedAt || '') : '',
    shotIds: inputs.map((i) => i.shotId),
    shotCount: inputs.length,
    totalShots: (storyboard.shots || []).length,
    missingShotIds,
    changes: {
      added: inputs.filter((i) => !prevKeys.has(i.shotId)).map((i) => i.shotId),
      replaced: inputs.filter((i) => prevKeys.has(i.shotId) && prevKeys.get(i.shotId) !== `${i.mtimeMs}|${i.size}`).map((i) => i.shotId),
      removed: [...prevKeys.keys()].filter((id) => !currentIds.has(id)),
      subtitles: exists && !(prev?.subtitles === true && prev.subtitleDigest === digest),
    },
  };
}

/**
 * 单镜视频预览的字幕：本章每条已有成片各在自己时间轴上的字幕，与合并片用同一套分句和时间，由前端叠在播放器上。
 * 只读识别缓存：还没识别过的成片列在 pending 里；warm 为 true 时在后台补识别（不 await，不占调用方的写队列），前端隔几秒再来取。
 * @returns {Promise<{ shots: Record<string, { cues: Array<{ start: number, end: number, text: string }>, source: string }>, pending: string[], style: object }>}
 */
export async function chapterShotSubtitles({ projectDir, slug, storyboard, warm = false }) {
  const { fontName, fontSizeRatio, outlineRatio, shadowRatio, marginVRatio } = SUBTITLE_STYLE;
  const result = { shots: {}, pending: [], style: { fontName, fontSizeRatio, outlineRatio, shadowRatio, marginVRatio } };
  const withVideo = (Array.isArray(storyboard?.shots) ? storyboard.shots : []).flatMap((shot) => {
    const file = shot?.id && shot.videoUrl ? resolveDramaMediaPath(projectDir, slug, shot.videoUrl) : null;
    return file && existsSync(file) ? [{ shot, file }] : [];
  });
  if (!withVideo.length) return result;
  const items = withVideo.map(({ shot, file }) => ({ shot, file }));
  const collected = await collectShotCues({ projectDir, items, recognize: false });
  for (const { shot } of withVideo) {
    const cues = collected.cuesByShot.get(shot.id) || [];
    if (cues.length) result.shots[shot.id] = { cues, source: collected.sources[shot.id] };
  }
  result.pending = collected.pending;
  if (result.pending.length && warm) {
    const waiting = new Set(result.pending);
    warmShotSegments({ projectDir, items: items.filter(({ shot }) => waiting.has(shot.id)) })
      .catch((error) => console.error(`[drama] 单镜字幕识别失败 ${slug}: ${error?.message || error}`));
  }
  return result;
}

function gainsByShotId(loudness) {
  return Object.fromEntries((loudness || []).map((l) => [l.shotId, l.gainDb]));
}

function sumShotSeconds(list) {
  return Number(list.reduce((sum, { shot }) => sum + (Number(shot.durationSec) || 0), 0).toFixed(2));
}
