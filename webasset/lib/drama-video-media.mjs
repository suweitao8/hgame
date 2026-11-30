import { execFileSync } from 'node:child_process';
import { MAX_SHOT_SECONDS, minimumShotSeconds } from './drama-shot-timing.mjs';

const DURATION_TOLERANCE = 0.1;

export function verifyShotVideo(file, shot) {
  const requested = Number(shot.durationSec);
  const planned = Math.max(3, Math.ceil(requested));
  const required = minimumShotSeconds(shot.dialogue, shot.audioType);
  if (!Number.isFinite(requested) || requested <= 0 || planned > MAX_SHOT_SECONDS || planned < required) {
    throw new Error(`分镜 ${shot.id} 的时长与念白预算不符，无法登记视频。`);
  }

  let probe;
  try {
    probe = JSON.parse(execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration:stream=codec_type,duration',
      '-of', 'json', file,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 }));
  } catch (error) {
    throw new Error(`无法探测分镜 ${shot.id} 的成片，请确认 ffprobe 可用且文件可读取。`, { cause: error });
  }
  const video = probe.streams?.find((stream) => stream.codec_type === 'video');
  const audio = probe.streams?.find((stream) => stream.codec_type === 'audio');
  const durationSec = Number(video?.duration ?? probe.format?.duration);
  const containerSec = Number(probe.format?.duration);
  if (!video || !Number.isFinite(durationSec) || !Number.isFinite(containerSec) ||
      // 容器时长含音频尾部填充，会比计划秒数多几毫秒（10 秒镜常见 10.008），硬上限按容差放宽
      Math.max(durationSec, containerSec) > MAX_SHOT_SECONDS + DURATION_TOLERANCE ||
      Math.abs(durationSec - planned) > DURATION_TOLERANCE) {
    throw new Error(`分镜 ${shot.id} 成片时长不符，计划 ${planned} 秒，实测视频 ${durationSec} 秒、容器 ${containerSec} 秒。`);
  }
  const audioSec = Number(audio?.duration ?? containerSec);
  if (shot.audioType !== 'silent' && String(shot.dialogue ?? '').trim() &&
      (!audio || !Number.isFinite(audioSec) || audioSec < required - DURATION_TOLERANCE)) {
    throw new Error(`分镜 ${shot.id} 的成片缺少可覆盖念白时长的音轨。`);
  }
  return { durationSec, hasAudio: Boolean(audio) };
}
