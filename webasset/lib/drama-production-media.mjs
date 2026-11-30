import { spokenCharCount, spokenText } from './drama-shot-timing.mjs';

export function getShotVideoStatus(shot) {
  if (!shot.videoUrl) return 'missing';
  if (shot.audioType === 'silent' || !spokenCharCount(shot.dialogue)) return 'pass';
  const check = shot.speechCheck;
  if (check?.expected && check.expected !== spokenText(shot.dialogue)) return 'stale';
  if (check?.status === 'fail') return 'fail';
  return check?.status === 'pass' && check.expected ? 'pass' : 'review';
}
