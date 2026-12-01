import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { classifyLookJump } from './drama-look-check.mjs';
import { auditShotContinuity } from './drama-shot-continuity.mjs';

const WIDTH = 240;
const HEIGHT = 136;
const FRAME_BYTES = WIDTH * HEIGHT * 3;
const FFMPEG = process.env.HGAME_FFMPEG || 'ffmpeg';
const FFPROBE = process.env.HGAME_FFPROBE || 'ffprobe';
const REVIEW_FORMAT = 1;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const continuityFileHash = (file) => digest(fs.readFileSync(file));

function mediaFile(projectDir, url) {
  const prefix = `/files/drama/${path.basename(projectDir)}/media/`;
  if (!url?.startsWith(prefix)) return '';
  const mediaDir = path.join(projectDir, 'media');
  const file = path.resolve(mediaDir, url.slice(prefix.length));
  const relative = path.relative(mediaDir, file);
  return relative && !relative.startsWith('..') && !path.isAbsolute(relative) && fs.existsSync(file) ? file : '';
}

function inputs({ projectDir, run, stage, workDir }) {
  const files = run.shots.map((shot) => {
    if (stage === 'video') return mediaFile(projectDir, shot.videoUrl);
    return workDir ? path.join(workDir, `${shot.id}-kf.png`) : mediaFile(projectDir, shot.keyframeUrl);
  });
  const missing = run.shots.filter((_, i) => !files[i] || !fs.existsSync(files[i])).map((s) => s.id);
  if (missing.length) throw new Error(`缺少${stage === 'video' ? '成片' : '首帧'}：${missing.join(', ')}`);
  const fingerprint = digest(JSON.stringify([
    REVIEW_FORMAT, stage, run.plan, run.state?.lighting,
    run.shots.map(({ id, visual, directing, shotType, camera, motionAction, endVisual, characterIds, propIds, keyframeUrl,
      dialogue, audioType, sfx, durationSec, motionPrompt, motionPromptAuto }, i) => {
      const keyframe = stage === 'video' && mediaFile(projectDir, keyframeUrl);
      return [
        id, visual, directing, shotType, camera, motionAction, endVisual, characterIds, propIds,
        dialogue, audioType, sfx, durationSec, motionPromptAuto ? null : motionPrompt,
        continuityFileHash(files[i]), keyframe ? continuityFileHash(keyframe) : null,
      ];
    }),
  ]));
  return { files, fingerprint };
}

export function reviewArtifactPaths({ projectDir, chapterId, run, stage }) {
  const dir = path.join(projectDir, 'media', `continuity-${String(chapterId).padStart(3, '0')}`);
  if (!/^[A-Za-z0-9_-]+$/u.test(run.firstShotId)) throw new Error('连续场首镜 ID 无效');
  const base = path.join(dir, `${run.firstShotId}-${stage}`);
  return { dir, sheet: `${base}.jpg`, evidence: `${base}.json` };
}

function readEvidence(target) {
  return fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) : null;
}

export function requireContinuityApproval(options) {
  const { evidence, sheet } = reviewArtifactPaths(options);
  const { fingerprint } = inputs(options);
  const saved = readEvidence(evidence);
  if (!saved?.approvedAt || saved.fingerprint !== fingerprint || !fs.existsSync(sheet) || saved.sheetHash !== digest(fs.readFileSync(sheet))) {
    throw new Error(`${options.run.firstShotId}: ${options.stage === 'video' ? '成片' : '首帧'}整场审看尚未通过，或计划、素材已有更新。请运行 review-continuity。`);
  }
  return saved;
}

export function requireSceneContinuityApproval({ projectDir, chapterId, storyboard, scenes, sceneId }) {
  if (!storyboard.continuityRuns?.length) return;
  const { runs, issues } = auditShotContinuity(storyboard, scenes);
  if (issues.length) throw new Error(issues[0].message);
  for (const run of runs.filter((item) => item.shots.some((shot) => shot.sceneId === sceneId))) {
    if (!run.plan) throw new Error(`${run.firstShotId}: 正式合片前须完成连续场计划`);
    requireContinuityApproval({ projectDir, chapterId, run, stage: 'video' });
  }
}

export function verifyFlowContinuitySource({ projectDir, storyboard, scenes, shot, videoPath }) {
  const source = `${videoPath}.continuity.json`;
  if (!fs.existsSync(source)) return;
  const { shotId, videoHash, keyframeHash, fingerprint } = readEvidence(source);
  const keyframe = mediaFile(projectDir, shot.keyframeUrl);
  const { runs, issues } = auditShotContinuity(storyboard, scenes);
  const run = runs.find((item) => item.plan && item.shots.some((member) => member.id === shot.id));
  if (issues.length || !run || shotId !== shot.id || !keyframe || continuityFileHash(keyframe) !== keyframeHash
    || continuityFileHash(videoPath) !== videoHash || inputs({ projectDir, run, stage: 'keyframes' }).fingerprint !== fingerprint) {
    throw new Error(`${shot.id}: 成片、首帧或场次计划与 Flow 提交时的版本不匹配`);
  }
}

function sampleFrame(file, seconds = 0, final = false) {
  const frame = execFileSync(FFMPEG, ['-v', 'error', '-threads', '1', '-ss', String(seconds), '-i', file,
    '-map', '0:v:0', '-frames:v', '1', '-vf',
    `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=rgb24${final ? ',reverse' : ''}`,
    '-threads', '1', '-f', 'rawvideo', '-'], { maxBuffer: FRAME_BYTES * 2, timeout: 15000 });
  if (frame.length !== FRAME_BYTES) throw new Error(`无法提取画面：${path.basename(file)} @ ${seconds}s`);
  return frame;
}

function look(frame) {
  const whole = [0, 0, 0];
  const centre = [0, 0, 0];
  let centres = 0;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const i = (y * WIDTH + x) * 3;
      const included = x >= WIDTH * .25 && x < WIDTH * .75 && y >= HEIGHT * .2 && y < HEIGHT * .8;
      if (included) centres += 1;
      for (let c = 0; c < 3; c++) {
        whole[c] += frame[i + c];
        if (included) centre[c] += frame[i + c];
      }
    }
  }
  const luma = ([r, g, b], n) => (r * 0.299 + g * 0.587 + b * 0.114) / n;
  return {
    wholeLuma: luma(whole, WIDTH * HEIGHT),
    centreLuma: luma(centre, centres),
    centreWarm: centre[0] / Math.max(centres, centre[2]),
  };
}

function sampleTimes(file, stage) {
  if (stage === 'keyframes') return [0];
  const info = JSON.parse(execFileSync(FFPROBE, ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=duration:format=duration', '-of', 'json', file], { timeout: 15000, encoding: 'utf8' })
  );
  const duration = Number(info.streams?.[0]?.duration) || Number(info.format?.duration);
  if (!(duration > 0)) throw new Error(`无法读取视频时长：${path.basename(file)}`);
  return [0, duration * .25, duration * .5, duration * .75, duration];
}

function encodeSheet(frames, shotIds, stage) {
  const columns = stage === 'video' ? 5 : Math.min(4, frames.length);
  const rows = stage === 'video' ? shotIds.length : Math.ceil(frames.length / columns);
  const labelHeight = 24;
  const gap = 6;
  const width = columns * (WIDTH + gap);
  const height = rows * (HEIGHT + labelHeight + gap);
  const canvas = Buffer.alloc(width * height * 3, 23);
  const labels = [];
  const windowsFont = process.platform === 'win32' && process.env.WINDIR
    ? path.join(process.env.WINDIR, 'Fonts', 'arial.ttf') : '';
  const font = windowsFont && fs.existsSync(windowsFont)
    ? `fontfile='${windowsFont.replaceAll('\\', '/').replace(':', '\\:')}':` : '';
  for (const [i, frame] of frames.entries()) {
    const x = (i % columns) * (WIDTH + gap);
    const y = Math.floor(i / columns) * (HEIGHT + labelHeight + gap);
    const id = shotIds[stage === 'video' ? Math.floor(i / columns) : i].replace(/[^A-Za-z0-9_-]/gu, '_');
    const marker = stage === 'video' ? [' IN', ' 25%', ' 50%', ' 75%', ' OUT'][i % columns] : '';
    labels.push(`drawtext=${font}text='${id}${marker}':expansion=none:x=${x + 6}:y=${y + 4}:fontsize=15:fontcolor=white`);
    for (let line = 0; line < HEIGHT; line++) {
      frame.copy(canvas, ((y + labelHeight + line) * width + x) * 3, line * WIDTH * 3, (line + 1) * WIDTH * 3);
    }
  }
  return execFileSync(FFMPEG, ['-v', 'error', '-f', 'rawvideo', '-pixel_format', 'rgb24', '-video_size', `${width}x${height}`,
    '-i', 'pipe:0', '-vf', labels.join(','), '-frames:v', '1', '-threads', '1', '-q:v', '3', '-f', 'image2pipe', '-c:v', 'mjpeg', '-'],
  { input: canvas, timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
}

function writeAtomic(file, bytes) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, bytes);
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function reviewSceneContinuity(options) {
  const { run, stage, approve } = options;
  const { files, fingerprint } = inputs(options);
  const { dir, sheet, evidence } = reviewArtifactPaths(options);
  const previous = readEvidence(evidence);
  if (approve) {
    if (previous?.fingerprint !== fingerprint || !fs.existsSync(sheet) || previous.sheetHash !== digest(fs.readFileSync(sheet))) {
      throw new Error(`${run.firstShotId}: 请先生成并审看当前版本的整场对照图`);
    }
    const approved = { ...previous, approvedAt: new Date().toISOString() };
    writeAtomic(evidence, JSON.stringify(approved, null, 2));
    return approved;
  }
  const frames = [];
  const shots = run.shots.map((shot, index) => {
    const file = files[index];
    const times = sampleTimes(file, stage);
    const samples = times.map((at, index) => {
      const final = stage === 'video' && index === times.length - 1;
      const frame = sampleFrame(file, final ? Math.max(0, at - .5) : at, final);
      frames.push(frame);
      return { at, ...(final ? { final: true } : {}), ...look(frame) };
    });
    const { lightChange, lightChangeAt } = run.plan.shots[index];
    return {
      id: shot.id, samples, lightChange, lightChangeAt,
      drift: samples.slice(1).map((sample) => ({ at: sample.at, ...classifyLookJump(samples[0], sample) })),
    };
  });
  const cuts = shots.slice(1).map((next, index) => {
    const from = shots[index];
    const jump = classifyLookJump(from.samples.at(-1), next.samples[0]);
    const lightChange = next.lightChangeAt === 'shot' ? undefined : next.lightChange;
    return { from: from.id, to: next.id, ...jump, lightChange, needsReview: jump.flagged && !lightChange };
  });
  const bytes = encodeSheet(frames, shots.map(({ id }) => id), stage);
  if (inputs(options).fingerprint !== fingerprint) throw new Error(`${run.firstShotId}: 素材在审看取样期间变更，请重试`);
  const report = { stage, firstShotId: run.firstShotId, sheet, fingerprint, sheetHash: digest(bytes), shots, cuts };
  if (previous?.fingerprint === fingerprint && previous.sheetHash === report.sheetHash && previous.approvedAt) report.approvedAt = previous.approvedAt;
  fs.mkdirSync(dir, { recursive: true });
  writeAtomic(sheet, bytes);
  writeAtomic(evidence, JSON.stringify(report, null, 2));
  return report;
}
