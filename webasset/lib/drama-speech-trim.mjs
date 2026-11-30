// 成片首尾「没人说话」部分的裁剪区间，以及分镜里语音核对结果的存储格式。
// 语音边界由 .agents/skills/drama-production/scripts/speech-check.py（FunASR）识别得到。

// 余量：避免裁掉首音 / 尾音
export const TRIM_HEAD_MARGIN = 0.12;
export const TRIM_TAIL_MARGIN = 0.3;
export const SPEECH_CHECK_STATUSES = new Set(['pass', 'review', 'fail']);

// Number(null) 是 0，会把「没识别到人声」当成有效时间，所以只认真正的数字
const finite = (value) => (typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))
  && Number.isFinite(Number(value)) ? Number(value) : NaN;

export function planSpeechTrim(check, { head = TRIM_HEAD_MARGIN, tail = TRIM_TAIL_MARGIN } = {}) {
  const duration = finite(check?.duration);
  const speechStart = finite(check?.speechStart);
  const speechEnd = finite(check?.speechEnd);
  const skip = (reason) => ({ trim: false, start: 0, end: Number.isFinite(duration) ? duration : 0, reason });
  if (check?.type === 'silent') return skip('silent');
  if (![duration, speechStart, speechEnd].every(Number.isFinite)) return skip('no-speech');
  const start = Math.max(0, speechStart - head);
  const end = Math.min(duration, speechEnd + tail);
  if (end - start < 0.5) return skip('too-short');
  const cutsHead = start >= 0.05;
  const cutsTail = duration - end >= 0.05;
  if (!cutsHead && !cutsTail) return skip('already-tight');
  return {
    trim: true,
    start: Number(start.toFixed(3)),
    end: Number(end.toFixed(3)),
    reason: cutsHead && cutsTail ? 'both' : cutsHead ? 'head' : 'tail',
  };
}

const seconds = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(Number(value).toFixed(3)) : 0);
const count = (value) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value)) : 0);
const text = (value, max = 200) => String(value ?? '').slice(0, max);

// 只保留已知字段并做类型归一，供分镜 JSON 持久化。
export function normalizeSpeechCheck(value) {
  if (!value || typeof value !== 'object') return undefined;
  // speech-check.py 的原始结果字段叫 speechStart / speechEnd，分镜里存成 start / end，两种输入都要认
  return {
    start: seconds(value.speechStart ?? value.start),
    end: seconds(value.speechEnd ?? value.end),
    duration: seconds(value.duration),
    status: SPEECH_CHECK_STATUSES.has(value.status) ? value.status : 'review',
    transcript: text(value.transcript),
    expected: text(value.expected),
    substitutions: count(value.substitutions),
    deletions: count(value.deletions),
    insertions: count(value.insertions),
    repeat: text(value.repeat, 60),
    checkedAt: /^\d{4}-\d{2}-\d{2}T/u.test(String(value.checkedAt || '')) ? String(value.checkedAt) : '',
    trimmed: value.trimmed === true,
  };
}
