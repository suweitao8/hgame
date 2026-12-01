// 镜头观感连续性检查：相邻镜头（同一场景状态）之间的「主体曝光」与「色温」跳变。
// 首帧是逐镜独立生成的，光位没锁时特写会被打成正面美颜光、近景按文字走逆光，前后镜头一硬切就「不是同一场戏」
// （2026-12-01 第 48→49 镜：中心区域亮了 1.35 倍、色温偏暖 0.23）。这里只量全图与中心区域（宽 50% × 高 60%）
// 的平均 RGB，用中心区域当「主体曝光」的代理指标；构图变化本身也会让它跳动，所以结论只是「值得人工看一眼」的告警。
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { localMediaPath } from './drama-kf-match.mjs';

// 中心区域曝光比 ≥ 1.25（更亮）或 ≤ 0.72（更暗）且色温偏移 ≥ 0.15 → 同时变亮又变色，多半是换了光位；
// 色温变化不大时，主体与全画面曝光同向变化也要复核。较大的单项曝光或色温跳变仍独立告警。
export const CENTRE_RATIO_UP = 1.25;
export const CENTRE_RATIO_DOWN = 0.72;
export const CENTRE_RATIO_STRONG = 1.5;
export const CENTRE_RATIO_STRONG_DOWN = 0.6;
export const WARM_SHIFT = 0.15;
export const WARM_SHIFT_STRONG = 0.3;
const CENTRE_EXPOSURE_FACTOR = 1.28;
const WHOLE_EXPOSURE_FACTOR = 1.15;

const luma = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
const warm = (c) => c[0] / Math.max(1, c[2]);

// 一次 ffmpeg 输出 2 个像素的 RGB：第 1 个 = 全图平均，第 2 个 = 中心区域平均。
export function measureLook(file) {
  let out;
  try {
    out = execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-frames:v', '1', '-filter_complex',
      '[0:v]split=2[a][b];[a]scale=1:1:flags=area,format=rgb24[w];[b]crop=iw*0.5:ih*0.6,scale=1:1:flags=area,format=rgb24[c];[w][c]hstack',
      '-f', 'rawvideo', '-'], { maxBuffer: 1 << 10 });
  } catch (error) {
    throw new Error(`无法读取 ${file} 的平均色，请确认 ffmpeg 可用且文件可读取。`, { cause: error });
  }
  if (out.length < 6) throw new Error(`无法读取 ${file} 的平均色（得到 ${out.length} 字节）`);
  const whole = [out[0], out[1], out[2]];
  const centre = [out[3], out[4], out[5]];
  return { whole, centre, wholeLuma: luma(whole), centreLuma: luma(centre), centreWarm: warm(centre), wholeWarm: warm(whole) };
}

export function classifyLookJump(prev, next) {
  const centreRatio = next.centreLuma / Math.max(1, prev.centreLuma);
  const warmShift = next.centreWarm - prev.centreWarm;
  const brighter = centreRatio >= CENTRE_RATIO_UP;
  const darker = centreRatio <= CENTRE_RATIO_DOWN;
  const shifted = Math.abs(warmShift) >= WARM_SHIFT;
  const strongExposure = centreRatio >= CENTRE_RATIO_STRONG || centreRatio <= CENTRE_RATIO_STRONG_DOWN;
  const strongWarm = Math.abs(warmShift) >= WARM_SHIFT_STRONG;
  const wholeRatio = next.wholeLuma / Math.max(1, prev.wholeLuma);
  const exposureJump = (centreRatio >= CENTRE_EXPOSURE_FACTOR && wholeRatio >= WHOLE_EXPOSURE_FACTOR)
    || (centreRatio <= 1 / CENTRE_EXPOSURE_FACTOR && wholeRatio <= 1 / WHOLE_EXPOSURE_FACTOR);
  const flagged = (brighter || darker) && shifted || strongExposure || strongWarm || exposureJump;
  return { centreRatio, warmShift, flagged };
}

// 相邻且同一场景状态的两镜 → 一行。返回所有可比的相邻对（含未告警的），供 CLI 打印。
export function checkChapterLook({ projectDir, storyboard }) {
  const shots = storyboard.shots || [];
  const looks = new Map();
  const lookOf = (shot) => {
    if (looks.has(shot.id)) return looks.get(shot.id);
    const file = localMediaPath(projectDir, shot.keyframeUrl);
    const value = file && fs.existsSync(file) ? measureLook(file) : null;
    looks.set(shot.id, value);
    return value;
  };
  const rows = [];
  for (let i = 1; i < shots.length; i++) {
    const prev = shots[i - 1];
    const next = shots[i];
    if (prev.sceneStateId !== next.sceneStateId || !prev.sceneStateId) continue;
    const a = lookOf(prev);
    const b = lookOf(next);
    if (!a || !b) continue;
    rows.push({ from: prev.id, to: next.id, ...classifyLookJump(a, b) });
  }
  return rows;
}
