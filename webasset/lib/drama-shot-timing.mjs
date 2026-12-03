export const MAX_SHOT_SECONDS = 10;

const SPEECH_RATES = { narration: 3, dialogue: 2.6, telepathy: 2.6 };
const SPEECH_PAD = 1.25;
const SPOKEN_SYMBOL = /[\p{L}\p{N}]/u;
const PAUSE = /([。！？.!?]+|[，、；：,;:]+|[…—]+)/gu;

function spokenCount(text) {
  return [...text].filter((character) => SPOKEN_SYMBOL.test(character)).length;
}

// 旁白 / 台词里实际要读出声的字数（不含标点与空白）
export function spokenCharCount(text) {
  return [...String(text ?? '')].filter((character) => SPOKEN_SYMBOL.test(character)).length;
}

// 与 speech-check.py 的 normalize 同口径（只留汉字 / 字母 / 数字），
// 用来判断成片核对之后剧本台词有没有改过
export function spokenText(text) {
  return String(text ?? '').replace(/[^\u4e00-\u9fffA-Za-z0-9]/g, '');
}

// 念给 Veo 的台词只做不改变字数的整理。实测（2026-12-01，53 条成片）：以逗号结尾的半句重复 / 多说率 29%、整句 7%，
// 三处「把最后一个分句再说一遍」全是半句；带破折号的 4 条里 2 条出错。所以半句补成整句、破折号当停顿、去掉套着的引号。
export function spokenLineForFlow(line) {
  const original = String(line ?? '').trim();
  const tidied = original
    .replace(/[「『」』]/gu, '')
    .replace(/—+/gu, '，')
    .replace(/[，,、；;：:]+$/u, '。');
  return tidied || original;
}

// 纯说话时长 = 字数 ÷ 语速 + 标点停顿，不含安全余量。
// 成片裁掉首尾无人声后应接近这个值；实测（2026-12-01，54 镜）旁白中位 3.7 字/秒、台词 2.7 字/秒，
// 预算语速故意偏慢，因为 Veo 开口早晚与语速波动大，预算一紧话就会被截断。
export function estimateSpeechSeconds(text, audioType = 'narration') {
  const line = String(text ?? '').trim();
  const rate = SPEECH_RATES[audioType];
  if (!rate || !spokenCount(line)) return 0;
  const pauses = [...line.matchAll(PAUSE)].reduce((sum, match) => {
    const [mark] = match;
    if (!spokenCount(line.slice(match.index + mark.length))) return sum;
    return sum + (/^[。！？.!?…—]/u.test(mark) ? 0.35 : 0.18);
  }, 0);
  return spokenCount(line) / rate + pauses;
}

// 生成时长 = 纯说话时长 + 安全余量（SPEECH_PAD），Flow 只能取整秒。
export function minimumShotSeconds(text, audioType = 'narration') {
  const speech = estimateSpeechSeconds(text, audioType);
  return speech ? Math.max(3, Math.ceil(SPEECH_PAD + speech)) : 3;
}

export function splitSpeechToMaxDuration(text, audioType = 'narration', maxChars = Infinity) {
  let remaining = String(text ?? '').trim();
  if (!remaining || !SPEECH_RATES[audioType]) return [remaining];
  const fits = (line) => spokenCount(line) <= maxChars && minimumShotSeconds(line, audioType) <= MAX_SHOT_SECONDS;
  const parts = [];
  while (!fits(remaining)) {
    let width = 0;
    let sentenceEnd = 0;
    let clauseEnd = 0;
    let fittingEnd = 0;
    for (const character of remaining) {
      width += character.length;
      const prefix = remaining.slice(0, width);
      if (!fits(prefix)) break;
      fittingEnd = width;
      if (/[。！？.!?]/u.test(character)) sentenceEnd = width;
      if (/[，、；：,;:…—\s]/u.test(character)) clauseEnd = width;
    }
    const cut = sentenceEnd || clauseEnd || fittingEnd || [...remaining][0].length;
    const part = remaining.slice(0, cut).trim();
    if (part) parts.push(part);
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

export function planFlowShot(shot) {
  const dialogue = String(shot.dialogue ?? '').trim();
  const duration = Number(shot.durationSec);
  const required = minimumShotSeconds(dialogue, shot.audioType);
  const prompt = String(shot.motionPrompt ?? '').trim();
  if (!Number.isFinite(duration) || duration <= 0 || duration > MAX_SHOT_SECONDS) {
    throw new Error(`分镜 ${shot.id} 的时长必须在 0–${MAX_SHOT_SECONDS} 秒内。`);
  }
  if (required > MAX_SHOT_SECONDS) {
    throw new Error(`分镜 ${shot.id} 念白预计需要 ${required} 秒，请先按意群拆成多个分镜。`);
  }
  if (Math.ceil(duration) < required) {
    throw new Error(`分镜 ${shot.id} 念白至少需要 ${required} 秒，请调整分镜时长。`);
  }
  if (!prompt) throw new Error(`分镜 ${shot.id} 缺少视频提示词。`);
  // 提示词里的台词可以原样，也可以是 spokenLineForFlow 整理过的（半句补句号、破折号当停顿、去掉套着的引号）
  const lines = [dialogue, spokenLineForFlow(dialogue)];
  if (SPEECH_RATES[shot.audioType] && dialogue && !lines.some((text) => prompt.includes(text) || prompt.includes(JSON.stringify(text)))) {
    throw new Error(`分镜 ${shot.id} 的视频提示词缺少完整台词。`);
  }
  return Math.max(3, Math.ceil(duration));
}

export function normalizeShotLines(rawLines, allowedTypes = SPEECH_RATES) {
  if (!Array.isArray(rawLines) || rawLines.length === 0) return null;
  const cleaned = rawLines
    .map((line) => {
      const rawType = typeof line?.audioType === 'string' ? line.audioType.trim() : '';
      const audioType = rawType === 'silent' || allowedTypes[rawType] || (allowedTypes instanceof Set && allowedTypes.has(rawType))
        ? rawType
        : 'dialogue';
      return {
        audioType,
        speaker: String(line?.speaker ?? '').trim(),
        dialogue: String(line?.dialogue ?? ''),
      };
    })
    .filter((line) => line.dialogue.trim() || line.audioType === 'silent');
  return cleaned.length ? cleaned : null;
}
