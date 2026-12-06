import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { buildAttachmentDisposition, createStaticHandler, MIME } from './server-core.mjs';
import { serveMediaFile } from './media-file.mjs';
import { buildDramaVideoFilename, resolveDramaSceneState } from '../public/js/hgame-drama-scene-state.mjs';
import { MAX_SHOT_SECONDS, minimumShotSeconds, normalizeShotLines, spokenLineForFlow, splitSpeechToMaxDuration } from './drama-shot-timing.mjs';
import { normalizeSpeechCheck } from './drama-speech-trim.mjs';
import { GOOGLE_FLOW_VOICE_MAP } from './google-flow-voices.mjs';
import { DEFAULT_CHARACTER_VIEW_ID, listCharacterViews, resolveCharacterView } from './drama-character-views.mjs';
import { chapterPreviewStatus, chapterShotSubtitles, mergeChapterShots, mergeSceneShots, SceneMergeError } from './drama-scene-merge.mjs';
import { getShotVideoStatus } from './drama-production-media.mjs';
import { getVoicePreview } from './drama-voice-preview.mjs';
import { auditShotContinuity, shotContinuityText, videoContinuityOptions } from './drama-shot-continuity.mjs';
import { requireSceneContinuityApproval } from './drama-continuity-review.mjs';
import { resolveWhiteModelColorLabel } from './drama-white-model-colors.mjs';
import { shotTypeToEnglish } from './drama-shot-framing.mjs';

export { splitSpeechToMaxDuration, spokenLineForFlow } from './drama-shot-timing.mjs';

const SLUG_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const MAX_JSON_BYTES = 16 * 1024 * 1024;
const MAX_MEDIA_BYTES = 50 * 1024 * 1024;

const SCENE_ART_INSTRUCTIONS = /360\s*(?:度|°|-degree)|空镜|等距柱状|鱼眼|无(?:任何)?人物|\b(?:equirectangular|fish-?eye|panoram(?:a|ic)|no people|no characters)\b/i;

const CAMERA_EN = {
  固定: 'static locked camera',
  缓推: 'slow dolly push-in',
  缓拉: 'slow dolly pull-out',
  横移: 'smooth lateral tracking shot',
  环绕: 'orbiting camera movement',
  跟拍: 'handheld follow shot',
};

const CHAPTER_STATUSES = new Set([
  'unstarted',
  'outlined',
  'storyboarded',
  'imaging',
  'producing',
  'done',
]);

const SHOT_STATUSES = new Set(['draft', 'review', 'locked']);
const AUDIO_TYPES = new Set(['dialogue', 'telepathy', 'narration', 'silent']);
const PROP_ID_RE = /^PROP_\d{1,4}$/u;

const MEDIA_EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
};

const ALLOWED_MEDIA_EXTS = new Set(Object.values(MEDIA_EXT_BY_MIME));

class HttpError extends Error {
  constructor(status, message, code = 'BAD_REQUEST') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function sendJson(response, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

async function readBufferBounded(request, maxBytes) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new HttpError(413, '请求体过大', 'PAYLOAD_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(request, maxBytes = MAX_JSON_BYTES) {
  const raw = (await readBufferBounded(request, maxBytes)).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, '无效的 JSON 请求体', 'INVALID_JSON');
  }
}

async function writeJsonAtomic(filePath, data) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  await rename(tmpPath, filePath);
}

async function readJsonSafe(filePath, fallback = null) {
  try {
    return JSON.parse(await readFile(filePath, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function assertValidSlug(slug) {
  const s = String(slug || '').trim();
  if (!SLUG_RE.test(s)) {
    throw new HttpError(400, '无效的项目标识 slug', 'INVALID_SLUG');
  }
  return s;
}

function parseChapterId(rawId) {
  const raw = String(rawId || '').trim();
  if (!/^\d+$/.test(raw)) {
    throw new HttpError(400, '无效的章节编号', 'INVALID_CHAPTER_ID');
  }
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num <= 0) {
    throw new HttpError(400, '无效的章节编号', 'INVALID_CHAPTER_ID');
  }
  return num;
}

function padChapterId(chapterId) {
  return String(chapterId).padStart(3, '0');
}

function isInside(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function resolveProjectDir(dramaRoot, slug) {
  const cleanSlug = assertValidSlug(slug);
  const projectDir = path.resolve(dramaRoot, cleanSlug);
  if (!isInside(dramaRoot, projectDir) || projectDir === path.resolve(dramaRoot)) {
    throw new HttpError(403, '非法路径', 'FORBIDDEN');
  }
  return { slug: cleanSlug, projectDir };
}

function normalizeSlugCandidate(value, fallback = 'drama-project') {
  const ascii = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (SLUG_RE.test(ascii)) return ascii;
  return fallback;
}

function stripYamlFrontmatter(markdownText) {
  const text = String(markdownText || '').replace(/^\uFEFF/, '');
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(text);
  return {
    frontmatter: match ? match[0] : '',
    body: match ? text.slice(match[0].length) : text,
  };
}

function resolveAspectRatio() {
  return '16:9';
}

function resolveResolution() {
  return '1280x720';
}

function buildPowerCueMatchers(glossary) {
  const matchers = [];
  const ps = glossary?.power_systems || {};
  for (const group of [ps.martial_arts, ps.cultivation]) {
    if (!Array.isArray(group)) continue;
    for (const item of group) {
      const cue = String(item?.visual_cue || item?.note || '').trim();
      const rawName = String(item?.name || '').trim();
      if (!rawName || !cue) continue;
      const aliases = rawName
        .replace(/（[^）]*）|\([^)]*\)/g, '')
        .split('/')
        .map((s) => s.trim())
        .filter((s) => s.length >= 2);
      for (const alias of aliases) {
        matchers.push({ keyword: alias, label: `${alias}·${cue}` });
      }
    }
  }
  matchers.sort((a, b) => b.keyword.length - a.keyword.length);
  return matchers;
}

function detectVfxCue(text, matchers) {
  if (!text || !matchers.length) return '';
  for (const m of matchers) {
    if (text.includes(m.keyword)) return m.label;
  }
  return '';
}

function matchSpeakerFromText(contextText, candidateChars, fallbackSpeaker = '') {
  if (!contextText) return fallbackSpeaker;
  let best = null;
  let bestIdx = -1;
  for (const ch of candidateChars) {
    const idx = contextText.lastIndexOf(ch.name);
    if (idx > bestIdx) {
      bestIdx = idx;
      best = ch.name;
    }
  }
  if (best) return best;
  // Match common title references like 金部长 / 全科长 / 吴次长 / 徐代理
  const titleMap = [
    ['金部长', '金永勋'],
    ['全科长', '全明勋'],
    ['吴次长', '吴贤硕'],
    ['徐代理', '徐恩贤'],
    ['血目子', '禐立'],
    ['怪君', '赵衍（怪君）'],
  ];
  for (const [alias, fullName] of titleMap) {
    if (contextText.includes(alias)) {
      const found = candidateChars.find((c) => c.name === fullName || c.name.includes(fullName.slice(0, 2)));
      return found ? found.name : alias;
    }
  }
  return fallbackSpeaker;
}

// Continue from the highest existing suffix so a non-compact list (deleted entries)
// never produces a duplicate CHAR_/LOC_ id.
function nextEntityId(items, prefix) {
  const re = new RegExp(`^${prefix}(\\d+)$`);
  let max = 0;
  for (const item of items || []) {
    const m = re.exec(String(item?.id || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix}${String(max + 1).padStart(2, '0')}`;
}

function resolveCharacterVariant(character, { variantId, chapterId } = {}) {
  const variants = Array.isArray(character.variants) ? character.variants : [];
  const explicit = variantId && variants.find((variant) => variant.id === variantId);
  if (explicit) return explicit;

  const scoped = variants.filter((variant) => Array.isArray(variant.storyboardChapters) && variant.storyboardChapters.length);
  if (!scoped.length) {
    if (variants.length > 1 && variants.some((variant) => variant.shotPrompt)) return undefined;
    return variants[0];
  }

  const matches = scoped.filter((variant) => variant.storyboardChapters.includes(Number(chapterId)));
  return matches.length === 1 ? matches[0] : undefined;
}

export function composeShotPrompt({ project = {}, shot = {}, characters = [], scenes = [], props = [], chapterId, continuity } = {}) {
  const ratio = resolveAspectRatio(project.aspectRatio);
  const parts = [
    ratio === '9:16' ? 'vertical 9:16 short drama composition' : 'widescreen 16:9 cinematic composition',
    String(project.stylePrompt || '').trim(),
  ];

  const reference = resolveDramaSceneState(scenes, shot.sceneStateId, shot.locationId);
  if (reference) {
    const { scene, state } = reference;
    const environment = String(state?.prompt || '').trim();
    if (environment && !SCENE_ART_INSTRUCTIONS.test(environment)) {
      parts.push(environment);
    } else {
      if (scene.name) parts.push(`${scene.name}（${state?.mood || state?.name || '场景'}）`);
      if (scene.desc) parts.push(scene.desc);
    }
    // 光照锁定：同一场景状态的所有镜头共用一段光位/色温/曝光描述。首帧是逐镜独立生成的，
    // 不锁的话特写会被模型打成正面美颜光、近景按文字走逆光，前后镜头的光位会交替（2026-12-01 第 48/49 镜）。
    const lighting = String(state?.lighting || '').trim();
    if (lighting) parts.push(`光照锁定：${lighting}`);
  }

  const charBindings = Array.isArray(shot.characterIds) ? shot.characterIds : [];
  for (const binding of charBindings) {
    const charId = typeof binding === 'string' ? binding : binding?.characterId;
    const variantId = typeof binding === 'object' ? binding?.variantId : '';
    const ch = characters.find((item) => item.id === charId || item.name === charId);
    if (!ch) continue;
    const variant = resolveCharacterVariant(ch, { variantId, chapterId });
    parts.push(variant?.shotPrompt || variant?.prompt || ch.name);
  }

  // 道具：用「道具「名」：外观」的形式排在角色之后、镜头描述之前，让首帧带上有参考图的关键物件
  const propIds = Array.isArray(shot.propIds) ? shot.propIds : [];
  for (const propId of propIds) {
    const prop = props.find((item) => item.id === propId || item.name === propId);
    if (!prop) continue;
    const detail = String(prop.prompt || prop.desc || '').trim();
    parts.push(detail ? `道具「${prop.name}」：${detail}` : `道具「${prop.name}」`);
  }

  let hasAutoWmColorMap = false;
  if (shot.whiteModelUrl) {
    const wmColorMapParts = [];
    for (const binding of charBindings) {
      const charId = typeof binding === 'string' ? binding : binding?.characterId;
      const variantId = typeof binding === 'object' ? binding?.variantId : '';
      const ch = characters.find((item) => item.id === charId || item.name === charId);
      if (!ch) continue;
      const variant = resolveCharacterVariant(ch, { variantId, chapterId });
      const shotColor = (typeof binding === 'object' ? binding?.color : undefined) ?? shot.whiteModelColors?.[charId] ?? variant?.color ?? ch.color;
      const colorLabel = resolveWhiteModelColorLabel(shotColor);
      if (colorLabel) wmColorMapParts.push(`${colorLabel}角色=${ch.name}`);
    }
    for (const propId of propIds) {
      const prop = props.find((item) => item.id === propId || item.name === propId);
      if (!prop) continue;
      const colorLabel = resolveWhiteModelColorLabel(prop.color);
      if (colorLabel) wmColorMapParts.push(`${colorLabel}道具=${prop.name}`);
    }
    if (wmColorMapParts.length) {
      parts.push(`白模颜色指定：${wmColorMapParts.join('、')}`);
      hasAutoWmColorMap = true;
    }
  }

  if (shot.vfxCue) parts.push(String(shot.vfxCue).trim());
  const shotTypeEn = shotTypeToEnglish(shot.shotType);
  if (shotTypeEn) parts.push(shotTypeEn);
  // 机位与空间约束：机位在主体哪一侧、看到哪一面、主体朝向与行进方向——首帧构图必须先站对边，成片才不会「倒着开」
  if (shot.directing) parts.push(String(shot.directing).trim());
  if (continuity) parts.push(continuity);
  if (shot.visual) {
    const cleanVisual = hasAutoWmColorMap
      ? String(shot.visual).replace(/\s*【(?:场景：[^｜】]*｜)?白模(?:颜色)?指定：[^】]*】\s*$/u, '').trim()
      : String(shot.visual).trim();
    if (cleanVisual) parts.push(cleanVisual);
  }

  const seen = new Set();
  const deduped = [];
  for (const part of parts) {
    const clean = String(part || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    deduped.push(clean);
  }
  return deduped.join(', ');
}

// Pre-stamp template boilerplate: the only legacy marker that still proves a motionPrompt is machine-written.
const LEGACY_MOTION_PROMPT = /Continue smoothly from the provided first frame and establish the initial movement\./u;
// An author-supplied timeline such as "0-2s: …" is passed through verbatim instead of being re-timed.
const TIMED_BEAT = /(?:^|\n|\s)\d+\s*(?:-|–|—|~|到|至)\s*\d+\s*(?:s|秒)/u;
const MAX_MOTION_BEATS = 4;

// Only machine-written prompts may be regenerated; anything else is hand-authored and must survive saves and refreshes.
export function isAutoMotionPrompt(shot = {}) {
  return shot.motionPromptAuto === true || LEGACY_MOTION_PROMPT.test(String(shot.motionPrompt || ''));
}

function flowVoiceTraits(...voiceIds) {
  return voiceIds
    .map((id) => GOOGLE_FLOW_VOICE_MAP.get(id)?.description || '')
    .filter(Boolean)
    .map((text) => text.charAt(0).toLowerCase() + text.slice(1));
}

function splitMotionBeats(text, maxBeats) {
  const sentences = String(text || '').split(/\n|;|；|(?<=。)/u).map((part) => part.trim()).filter(Boolean);
  if (sentences.length <= maxBeats) return sentences;
  const size = Math.ceil(sentences.length / maxBeats);
  return Array.from({ length: Math.ceil(sentences.length / size) }, (_, index) => sentences
    .slice(index * size, (index + 1) * size)
    .reduce((merged, sentence) => (merged && !/[。！？.!?]$/u.test(merged) ? `${merged}；` : merged) + sentence, ''));
}

export function buildFlowMotionPrompt(shot = {}, { project = {}, characters = [], continuity, allowReorientation, allowAxisChange } = {}) {
  const cameraKey = CAMERA_EN[shot.camera] ? shot.camera : '固定';
  const camera = CAMERA_EN[cameraKey];
  const seconds = Math.max(3, Math.ceil(Number(shot.durationSec) || 3));
  const visual = String(shot.visual || '').trim();
  const directing = String(shot.directing || '').trim();
  const action = String(shot.motionAction || '').trim();
  const line = String(shot.dialogue || '').trim();
  const sfx = String(shot.sfx || '').trim();
  const type = shot.audioType || 'silent';
  // Flow ignores voice names, so the bound voice is injected as a written timbre that stays identical across shots.
  const narrator = [...flowVoiceTraits(project.defaultNarratorVoice), 'Chinese movie-recap style'].join(', ');
  const speaker = characters.find((item) => item.name === shot.speaker || item.id === shot.speaker);
  const speakerTraits = [...flowVoiceTraits(speaker?.voiceId), String(speaker?.voiceStyle || '').trim()]
    .filter(Boolean).join('; ');
  // The speaker is the grammatical subject of "says", right next to the quoted line, so Veo has exactly one
  // speaker and one utterance to realise; it is also told that nothing is said after the line, instead of being
  // asked to stretch the line towards the end of the clip.
  const noSpeech = 'Nobody on screen speaks; their mouths stay closed';
  const speakerName = shot.speaker || 'the intended speaker';
  const spoken = type === 'narration' && line
    ? { voice: `An off-screen Mandarin narrator (${narrator}). ${noSpeech}`, subject: 'The narrator' }
    : type === 'telepathy' && line
      ? { voice: `An off-screen Mandarin telepathic voice with light reverb. ${noSpeech}`, subject: 'The voice' }
      : type === 'dialogue' && line
        ? /众人/u.test(shot.speaker)
          ? { voice: 'The indicated speakers take turns in Mandarin; only the current speaker\'s lips move, synchronized to their line, and everyone else stays silent', subject: 'They' }
          : { voice: `Only ${speakerName} speaks in Mandarin${speakerTraits ? ` (${speakerTraits})` : ''}, with synchronized lips. Every other character stays silent`, subject: speakerName }
        : null;
  const audio = !spoken
    ? `${noSpeech}. Ambient sound only.`
    : (() => {
      const tidied = spokenLineForFlow(line);
      // A line that already ends in terminal punctuation closes the sentence by itself.
      const close = /[。！？!?…]$/u.test(tidied) ? '' : '.';
      return `${spoken.voice}. ${spoken.subject} ${spoken.subject === 'They' ? 'say' : 'says'} only the following line, verbatim and exactly once, including every written repetition and hesitation, with no added words, at a clear natural pace, starting within the first 0.5 seconds: ${JSON.stringify(tidied)}${close} After the line there is no more speech until the shot ends.`;
    })();

  // Beats run end-to-end from the first frame; the tail is reserved for settling so the final image stays stable.
  const settle = seconds >= 6 ? 2 : seconds >= 4 ? 1 : 0;
  const actionEnd = seconds - settle;
  const timed = TIMED_BEAT.test(action);
  const beats = timed ? [] : splitMotionBeats(action, Math.max(1, Math.min(MAX_MOTION_BEATS, Math.floor(seconds / 2))));
  if (!timed && !beats.length) beats.push('Develop only the shot’s visible action and camera movement; keep visual continuity.');
  const timeline = timed ? [action] : beats.map((beat, index) => {
    const from = Math.round((actionEnd * index) / beats.length);
    const to = index === beats.length - 1 ? actionEnd : Math.round((actionEnd * (index + 1)) / beats.length);
    return `${from}–${to}s: ${beat}`;
  });
  if (!timed && settle) {
    timeline.push(`${actionEnd}–${seconds}s: ${cameraKey === '固定'
      ? 'The action comes to rest; no new action begins. Hold a stable final image on the locked frame.'
      : 'The camera eases to a stop and the action comes to rest; no new action begins. Hold a stable final image.'}`);
  }

  return [
    allowAxisChange ? 'Single continuous unbroken shot. No cuts or camera jumps.' : 'Single continuous unbroken shot, no cuts, no camera angle changes.',
    `Duration: ${seconds}s. Continue seamlessly from the provided first frame and preserve its framing, identities, wardrobe, lighting, color grade and positions. Camera: ${camera}.`,
    directing && `Directing: ${directing}`,
    continuity,
    visual && `Starting state (as in the first frame): ${visual}`,
    // 一次性事件只演一次 + 机位不换边：首帧是起始状态不是动作预告；没有写出来的事件不发生，机位不绕到主体另一侧。
    ['The first frame is the starting state, not a preview of the action: only the beats below happen, each exactly once.',
      !allowAxisChange && !allowReorientation
        ? 'For the whole shot the camera stays on the same side of the subject, and the subject keeps the same facing and travel direction as in the first frame.'
        : [allowAxisChange ? 'Follow the specified spatial re-establishment.' : 'Keep the camera on the planned side of the axis.',
          allowReorientation ? 'Show the planned turn on screen without mirroring or snapping.' : 'Preserve the subject’s facing and travel direction.'].join(' '),
    ].join(' '),
    ...timeline,
    `Audio: ${audio}${sfx ? ` Ambience: ${sfx}.` : ''} Keep sound effects subordinate to speech. No background music, subtitles or on-screen text.`,
  ].filter(Boolean).join('\n');
}

function estimateDurationSec(text, audioType) {
  if (audioType === 'silent') {
    return Math.round(Math.min(5.5, Math.max(3, 2.5 + [...String(text || '')].length * 0.04)) * 2) / 2;
  }
  return minimumShotSeconds(text, audioType);
}

export function parseChapterToStoryboard(markdownText, {
  chapterMeta = {},
  characters = [],
  scenes = [],
  glossary = {},
  project = {},
} = {}) {
  const { body } = stripYamlFrontmatter(markdownText);
  const lines = body.split(/\r?\n/);

  // Split into scenes by standalone `---` lines, stripping the chapter `# 第X章` heading
  const rawSceneBlocks = [[]];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^#\s+第.+章/.test(line) && rawSceneBlocks.length === 1 && rawSceneBlocks[0].length === 0) {
      continue;
    }
    if (/^---+$/.test(line)) {
      if (rawSceneBlocks[rawSceneBlocks.length - 1].length > 0) {
        rawSceneBlocks.push([]);
      }
      continue;
    }
    rawSceneBlocks[rawSceneBlocks.length - 1].push(line);
  }
  const nonEmptyBlocks = rawSceneBlocks.filter((b) => b.length > 0);
  if (nonEmptyBlocks.length === 0) {
    nonEmptyBlocks.push([chapterMeta.title || '开场']);
  }

  const chapterCharNames = Array.isArray(chapterMeta.characters_present) ? chapterMeta.characters_present : [];
  const prioritizedChars = [
    ...characters.filter((c) => chapterCharNames.includes(c.name)),
    ...characters.filter((c) => !chapterCharNames.includes(c.name)),
  ];
  const chapterLocNames = Array.isArray(chapterMeta.locations_present) ? chapterMeta.locations_present : [];
  const defaultSceneObj = scenes.find((s) => chapterLocNames.includes(s.name)) || scenes[0] || null;
  const cueMatchers = buildPowerCueMatchers(glossary);

  const parsedScenes = [];
  const shots = [];

  for (let sIdx = 0; sIdx < nonEmptyBlocks.length; sIdx++) {
    const blockLines = nonEmptyBlocks[sIdx];
    const sceneId = `SC${String(sIdx + 1).padStart(2, '0')}`;
    const blockJoined = blockLines.join('\n');
    const matchedScene = scenes.find((s) => blockJoined.includes(s.name)) || defaultSceneObj;
    const defaultState = matchedScene?.states?.[0];
    const sceneStateRef = matchedScene && defaultState ? `${matchedScene.id}:${defaultState.id}` : '';

    parsedScenes.push({
      id: sceneId,
      title: `第${sIdx + 1}场${matchedScene ? ` · ${matchedScene.name}` : ''}`,
      locationId: matchedScene?.id || '',
      sceneStateId: sceneStateRef,
      summary: blockLines.slice(0, 2).join(' ').slice(0, 80),
    });

    // Tokenize block into typed segments
    const segments = [];
    const tokenRe = /(「[^」]*」|『[^』]*』|‘[^’]*’)/g;
    for (const line of blockLines) {
      let lastIndex = 0;
      let match;
      while ((match = tokenRe.exec(line)) !== null) {
        const before = line.slice(lastIndex, match.index).trim();
        if (before) segments.push({ type: 'action', text: before });
        const token = match[0];
        const inner = token.slice(1, -1).trim();
        if (token.startsWith('「')) {
          segments.push({ type: 'dialogue', text: inner, context: line });
        } else if (token.startsWith('『')) {
          segments.push({ type: 'telepathy', text: inner, context: line });
        } else {
          segments.push({ type: 'narration', text: inner, context: line });
        }
        lastIndex = tokenRe.lastIndex;
      }
      const tail = line.slice(lastIndex).trim();
      if (tail) segments.push({ type: 'action', text: tail });
    }

    // Group consecutive short action lines (1-3 items or <= 110 chars) into shots
    const grouped = [];
    let actionBuf = [];
    let actionLen = 0;
    const flushActions = () => {
      if (!actionBuf.length) return;
      grouped.push({ type: 'silent', text: actionBuf.join(' '), context: actionBuf.join(' ') });
      actionBuf = [];
      actionLen = 0;
    };

    for (const seg of segments) {
      if (seg.type === 'action') {
        actionBuf.push(seg.text);
        actionLen += seg.text.length;
        if (actionBuf.length >= 3 || actionLen >= 100) {
          flushActions();
        }
      } else {
        // Attach a brief preceding action (<= 45 chars) as visual staging for the dialogue/monologue if available
        let staging = '';
        if (actionBuf.length === 1 && actionLen <= 45) {
          staging = actionBuf.pop();
          actionLen = 0;
        } else {
          flushActions();
        }
        grouped.push({ ...seg, staging });
      }
    }
    flushActions();

    let lastSpeaker = '';
    let shotSeq = 0;
    const narrationSplitFramings = [
      { shotType: '全景', camera: '缓推' },
      { shotType: '远景', camera: '固定' },
      { shotType: '中全景', camera: '固定' },
    ];
    const dialogueSplitFramings = [
      { shotType: '中景', camera: '固定' },
      { shotType: '近景', camera: '缓推' },
      { shotType: '特写', camera: '固定' },
    ];
    for (let j = 0; j < grouped.length; j++) {
      const item = grouped[j];
      const isSceneOpener = j === 0 && item.type === 'silent';

      let speaker = '';
      if (item.type === 'dialogue' || item.type === 'telepathy') {
        const searchCtx = `${item.staging || ''} ${item.context || ''}`;
        speaker = matchSpeakerFromText(searchCtx, prioritizedChars, lastSpeaker);
        if (speaker) lastSpeaker = speaker;
      } else if (item.type === 'narration') {
        speaker = prioritizedChars[0]?.name || '旁白';
      }

      const defaultShotType = isSceneOpener
        ? '全景'
        : item.type === 'dialogue'
          ? '近景'
          : item.type === 'telepathy'
            ? '近景'
            : item.type === 'narration'
              ? '全景'
              : '中全景';
      const defaultCamera = isSceneOpener ? '缓推' : '固定';

      const charObj = speaker ? characters.find((c) => c.name === speaker) : null;
      const charBindings = charObj
        ? [{
          characterId: charObj.id,
          variantId: resolveCharacterVariant(charObj, { chapterId: chapterMeta.chapter_id || 1 })?.id
            || (charObj.variants?.length ? '' : 'v_default'),
        }]
        : [];

      const baseVisualDesc = item.type === 'silent'
        ? item.text
        : item.staging
          ? `${item.staging}；${speaker ? `${speaker}` : '角色'}${item.type === 'telepathy' ? '神识传音' : item.type === 'narration' ? '神色微凝' : '开口'}`
          : `${speaker || '人物'}${item.type === 'telepathy' ? '神识传音画面' : item.type === 'narration' ? '内心特写（转第三人称旁白）' : '对话神态'}`;

      const speechParts = item.type === 'silent'
        ? ['']
        : splitSpeechToMaxDuration(item.text, item.type);

      const activeFramings = item.type === 'dialogue' || item.type === 'telepathy'
        ? dialogueSplitFramings
        : narrationSplitFramings;
      for (let p = 0; p < speechParts.length; p++) {
        shotSeq += 1;
        const shotNum = String(shotSeq).padStart(2, '0');
        const shotId = `S${String(sIdx + 1).padStart(2, '0')}-${shotNum}`;
        const rotated = speechParts.length > 1
          ? activeFramings[(p === 0 && isSceneOpener) ? 0 : (p % activeFramings.length)]
          : { shotType: defaultShotType, camera: defaultCamera };
        const shotType = p === 0 && !isSceneOpener && speechParts.length === 1 ? defaultShotType : rotated.shotType;
        const camera = p === 0 && !isSceneOpener && speechParts.length === 1 ? defaultCamera : rotated.camera;
        const partText = speechParts[p];
        const visualDesc = speechParts.length > 1 && p > 0
          ? `${baseVisualDesc}（接续镜头 ${p + 1}/${speechParts.length}）`
          : baseVisualDesc;

        const vfxCue = detectVfxCue(`${visualDesc} ${partText}`, cueMatchers);
        const baseShot = {
          id: shotId,
          sceneId,
          shotType,
          camera,
          durationSec: estimateDurationSec(item.type === 'silent' ? item.text : partText, item.type),
          sceneStateId: sceneStateRef,
          characterIds: charBindings,
          vfxCue,
          visual: visualDesc,
          audioType: item.type,
          speaker,
          dialogue: item.type === 'silent' ? '' : partText,
          reverb: item.type === 'telepathy',
          sfx: '',
          bgm: '',
          whiteModelUrl: '',
          keyframeUrl: '',
          videoUrl: '',
          status: 'draft',
        };
        baseShot.motionPrompt = buildFlowMotionPrompt(baseShot, { project, characters });
        baseShot.motionPromptAuto = true;
        baseShot.prompt = composeShotPrompt({ project, shot: baseShot, characters, scenes });
        shots.push(baseShot);
      }
    }
  }

  return {
    chapterId: Number(chapterMeta.chapter_id || 1),
    title: chapterMeta.title || '',
    scenes: parsedScenes,
    shots,
    updatedAt: new Date().toISOString(),
  };
}

const WHITE_MODEL_TEMPLATES = new Set([
  'humanoid', 'fox', 'quadruped', 'beast', 'golem', 'puppet', 'serpent', 'hydra', 'python', 'snake', 'flying', 'bird', 'dragon',
]);

/** Extract optional white-model body/template specs (template, height, build, color, size, tails, heads) if valid. */
function normalizeBodySpecs(src) {
  const out = {};
  const rawTemplate = typeof (src?.template ?? src?.shape) === 'string' ? String(src.template ?? src.shape).trim().toLowerCase() : '';
  if (rawTemplate && WHITE_MODEL_TEMPLATES.has(rawTemplate)) {
    out.template = rawTemplate;
  }
  const height = Number(src?.height);
  if (Number.isFinite(height) && height >= 0.3 && height <= 30.0) {
    out.height = Math.round(height * 100) / 100;
  }
  const build = typeof src?.build === 'string' ? src.build.trim().toLowerCase() : '';
  if (build) out.build = build;
  if (typeof src?.color === 'string' && src.color.trim()) {
    out.color = src.color.trim();
  } else if (Array.isArray(src?.color) && src.color.length >= 3 && src.color.slice(0, 3).every((v) => Number.isFinite(Number(v)))) {
    out.color = src.color.slice(0, 3).map(Number);
  }
  if (Array.isArray(src?.size) && src.size.length === 3) {
    const dims = src.size.map(Number);
    if (dims.every((v) => Number.isFinite(v) && v >= 0.2 && v <= 50.0)) {
      out.size = dims.map((v) => Math.round(v * 100) / 100);
    }
  }
  const tails = Number(src?.tails);
  if (Number.isInteger(tails) && tails >= 1 && tails <= 9) {
    out.tails = tails;
  }
  const heads = Number(src?.heads);
  if (Number.isInteger(heads) && heads >= 1 && heads <= 4) {
    out.heads = heads;
  }
  return out;
}

/** Normalize one character record including white-model specs and variants. */
function normalizeCharacterRecord(ch, idx = 0) {
  return {
    id: String(ch?.id || `CHAR_${String(idx + 1).padStart(2, '0')}`),
    name: String(ch?.name || '未命名角色').trim(),
    role: String(ch?.role || '角色').trim(),
    origin: String(ch?.origin || '').trim(),
    aliases: Array.isArray(ch?.aliases) ? ch.aliases.map((a) => String(a || '').trim()).filter(Boolean) : [],
    appearances: Number(ch?.appearances || 0),
    firstChapter: Number(ch?.firstChapter || 1),
    voiceId: String(ch?.voiceId || '').trim(),
    voiceStyle: String(ch?.voiceStyle || '').trim(),
    linkedAssetId: String(ch?.linkedAssetId || '').trim(),
    ...normalizeBodySpecs(ch),
    variants: Array.isArray(ch?.variants) && ch.variants.length > 0
      ? ch.variants.map((v, vi) => normalizeCharacterVariant(v, vi))
      : [normalizeCharacterVariant({ id: 'v_default', name: '基础造型', cycleRange: '全篇' }, 0)],
  };
}

function applySpecPatch(target, patch) {
  const next = { ...target };
  const keys = ['template', 'height', 'build', 'color', 'size', 'tails', 'heads'];
  for (const key of keys) {
    if (!(key in patch)) continue;
    const val = patch[key];
    if (val === null || val === '') delete next[key];
    else next[key] = val;
  }
  const tpl = String(next.template || 'humanoid').trim().toLowerCase();
  if ('template' in patch) {
    if (tpl === 'humanoid' && !('size' in patch)) delete next.size;
    if (!['fox', 'quadruped', 'beast'].includes(tpl) && !('tails' in patch)) delete next.tails;
    if (!['serpent', 'hydra', 'python', 'snake'].includes(tpl) && !('heads' in patch)) delete next.heads;
  }
  return next;
}

/** Normalize a character state/variant record while keeping sixViewUrl & refImageUrl in sync. */
function normalizeCharacterVariant(v, vi = 0) {
  const storyboardChapters = Array.isArray(v?.storyboardChapters)
    ? [...new Set(v.storyboardChapters.filter((chapter) => Number.isSafeInteger(chapter) && chapter > 0))]
    : [];
  const shotPrompt = String(v?.shotPrompt || '').trim();
  const sixViewUrl = String(v?.sixViewUrl || v?.refImageUrl || '').trim();
  const referenceImages = Array.isArray(v?.referenceImages)
    ? v.referenceImages.map((u) => String(u || '').trim()).filter(Boolean).slice(0, 4)
    : [];
  // viewLayout 仅在非人形视图时落盘；缺省/未知值按人形六视图处理（存量数据无此字段）。
  const viewLayout = resolveCharacterView(v?.viewLayout);
  return {
    id: String(v?.id || `v_${vi + 1}`),
    name: String(v?.name || '造型').trim(),
    cycleRange: String(v?.cycleRange || '').trim(),
    ...normalizeBodySpecs(v),
    prompt: String(v?.prompt || '').trim(),
    ...(shotPrompt ? { shotPrompt } : {}),
    ...(viewLayout.id !== DEFAULT_CHARACTER_VIEW_ID ? { viewLayout: viewLayout.id } : {}),
    ...(storyboardChapters.length ? { storyboardChapters } : {}),
    sixViewUrl,
    refImageUrl: sixViewUrl,
    referenceImages,
    generatedAt: String(v?.generatedAt || '').trim(),
  };
}

function normalizeSceneState(state, index) {
  const generationPrompt = String(state?.generationPrompt || '').trim();
  const generatedAt = String(state?.generatedAt || '').trim();
  const lighting = String(state?.lighting || '').trim();
  // 基础白模（空景）：总览图、.blend 源文件与空间说明。分镜阶段在它上面摆位、设机位，出逐镜透视图登记到 shot.whiteModelUrl。
  const whiteModelUrl = String(state?.whiteModelUrl || '').trim();
  const whiteModelFile = String(state?.whiteModelFile || '').trim();
  const whiteModelPrompt = String(state?.whiteModelPrompt || '').trim();
  return {
    id: String(state?.id || `s_${index + 1}`),
    name: String(state?.name || '常规').trim(),
    mood: String(state?.mood || '').trim(),
    prompt: String(state?.prompt || '').trim(),
    ...(generationPrompt ? { generationPrompt } : {}),
    ...(lighting ? { lighting } : {}),
    refImageUrl: String(state?.refImageUrl || '').trim(),
    ...(generatedAt ? { generatedAt } : {}),
    bgm: String(state?.bgm || '').trim(),
    sfx: String(state?.sfx || '').trim(),
    ...(whiteModelUrl ? { whiteModelUrl } : {}),
    ...(whiteModelFile ? { whiteModelFile } : {}),
    ...(whiteModelPrompt ? { whiteModelPrompt } : {}),
  };
}

export async function importDramaPackage({
  sourceDir,
  dramaRoot,
  slug = '',
  aspectRatio = '16:9',
} = {}) {
  const resolvedSource = path.resolve(String(sourceDir || ''));
  if (!existsSync(resolvedSource)) {
    throw new HttpError(400, '源素材目录不存在', 'SOURCE_NOT_FOUND');
  }
  const manifestPath = path.join(resolvedSource, 'manifest.json');
  const glossaryPath = path.join(resolvedSource, 'glossary.json');
  const chaptersSrcDir = path.join(resolvedSource, 'chapters');
  if (!existsSync(manifestPath)) {
    throw new HttpError(400, '源目录缺少 manifest.json', 'MISSING_MANIFEST');
  }

  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  const glossary = existsSync(glossaryPath) ? JSON.parse(await readFile(glossaryPath, 'utf8')) : {};
  const finalSlug = slug ? assertValidSlug(slug) : normalizeSlugCandidate(path.basename(resolvedSource), 'drama-project');
  const resolvedDramaRoot = path.resolve(dramaRoot);
  const projectDir = path.resolve(resolvedDramaRoot, finalSlug);
  if (!isInside(resolvedDramaRoot, projectDir) || projectDir === resolvedDramaRoot) {
    throw new HttpError(400, '无效的项目目录', 'INVALID_SLUG');
  }

  const ratio = resolveAspectRatio(aspectRatio);
  const now = new Date().toISOString();
  const rawChapters = Array.isArray(manifest.chapters) ? manifest.chapters : [];

  // Aggregate character appearances & first chapter from manifest
  const charStats = new Map();
  const locStats = new Map();
  for (const ch of rawChapters) {
    const cid = Number(ch.chapter_id);
    for (const name of ch.characters_present || []) {
      if (!charStats.has(name)) charStats.set(name, { appearances: 0, firstChapter: cid });
      const st = charStats.get(name);
      st.appearances += 1;
      if (cid < st.firstChapter) st.firstChapter = cid;
    }
    for (const name of ch.locations_present || []) {
      if (!locStats.has(name)) locStats.set(name, { appearances: 0, firstChapter: cid });
      const st = locStats.get(name);
      st.appearances += 1;
      if (cid < st.firstChapter) st.firstChapter = cid;
    }
  }

  // Merge glossary.key_characters + manifest characters
  const keyChars = Array.isArray(glossary.key_characters) ? glossary.key_characters : [];
  const characters = [];
  const charByName = new Map();
  for (const kc of keyChars) {
    const st = charStats.get(kc.name) || { appearances: 0, firstChapter: 1 };
    const record = {
      id: kc.id || `CHAR_${String(characters.length + 1).padStart(2, '0')}`,
      name: kc.name,
      role: kc.role || '角色',
      origin: kc.origin || '',
      appearances: st.appearances,
      firstChapter: st.firstChapter,
      voiceId: '',
      voiceStyle: '',
      linkedAssetId: '',
      variants: [
        normalizeCharacterVariant({ id: 'v_default', name: '基础造型', cycleRange: '全篇' }, 0),
      ],
    };
    characters.push(record);
    charByName.set(kc.name, record);
  }
  for (const [name, st] of charStats.entries()) {
    if (charByName.has(name)) continue;
    const record = {
      id: `CHAR_${String(characters.length + 1).padStart(2, '0')}`,
      name,
      role: '出场角色',
      origin: '',
      appearances: st.appearances,
      firstChapter: st.firstChapter,
      voiceId: '',
      voiceStyle: '',
      linkedAssetId: '',
      variants: [
        normalizeCharacterVariant({ id: 'v_default', name: '基础造型', cycleRange: '全篇' }, 0),
      ],
    };
    characters.push(record);
    charByName.set(name, record);
  }

  // Merge glossary.key_locations + manifest locations
  const keyLocs = Array.isArray(glossary.key_locations) ? glossary.key_locations : [];
  const scenes = [];
  const sceneByName = new Map();
  for (const kl of keyLocs) {
    const st = locStats.get(kl.name) || { appearances: 0, firstChapter: 1 };
    const record = {
      id: kl.id || `LOC_${String(scenes.length + 1).padStart(2, '0')}`,
      name: kl.name,
      desc: kl.desc || '',
      factions: [],
      appearances: st.appearances,
      firstChapter: st.firstChapter,
      states: [
        {
          id: 's_default',
          name: '常规',
          mood: '日间',
          prompt: '',
          refImageUrl: '',
          bgm: '',
          sfx: '',
        },
      ],
    };
    scenes.push(record);
    sceneByName.set(kl.name, record);
  }
  for (const [name, st] of locStats.entries()) {
    // Skip if already covered as substring of a compound key location (e.g. "徐京城" inside "燕国 / 徐京城")
    const compoundMatch = [...sceneByName.keys()].find((k) => k === name || k.split('/').map((p) => p.trim()).includes(name));
    if (compoundMatch) {
      const existing = sceneByName.get(compoundMatch);
      existing.appearances = Math.max(existing.appearances, st.appearances);
      existing.firstChapter = Math.min(existing.firstChapter, st.firstChapter);
      continue;
    }
    const record = {
      id: `LOC_${String(scenes.length + 1).padStart(2, '0')}`,
      name,
      desc: '',
      factions: [],
      appearances: st.appearances,
      firstChapter: st.firstChapter,
      states: [
        {
          id: 's_default',
          name: '常规',
          mood: '日间',
          prompt: '',
          refImageUrl: '',
          bgm: '',
          sfx: '',
        },
      ],
    };
    scenes.push(record);
    sceneByName.set(name, record);
  }

  // Build chapters list
  const chaptersDestDir = path.join(projectDir, 'chapters');
  await mkdir(chaptersDestDir, { recursive: true });
  await mkdir(path.join(projectDir, 'storyboards'), { recursive: true });
  await mkdir(path.join(projectDir, 'media'), { recursive: true });

  const chapters = [];
  for (const ch of rawChapters) {
    const chapterId = Number(ch.chapter_id);
    const relFile = ch.file || `chapters/${padChapterId(chapterId)}.md`;
    const srcFile = path.resolve(resolvedSource, relFile);
    const destName = `${padChapterId(chapterId)}.md`;
    const destFile = path.join(chaptersDestDir, destName);
    if (existsSync(srcFile) && isInside(resolvedSource, srcFile)) {
      await copyFile(srcFile, destFile);
    } else if (existsSync(path.join(chaptersSrcDir, destName))) {
      await copyFile(path.join(chaptersSrcDir, destName), destFile);
    }
    chapters.push({
      chapter_id: chapterId,
      file: `chapters/${destName}`,
      title: ch.title || `第${chapterId}章`,
      regression_cycle: Number(ch.regression_cycle ?? 0),
      arc: ch.arc || '',
      char_count: Number(ch.char_count ?? 0),
      scene_breaks: Number(ch.scene_breaks ?? 0),
      dialogue_lines: Number(ch.dialogue_lines ?? 0),
      telepathy_lines: Number(ch.telepathy_lines ?? 0),
      estimated_video_minutes: Number(ch.estimated_video_minutes ?? 0),
      characters_present: Array.isArray(ch.characters_present) ? ch.characters_present : [],
      locations_present: Array.isArray(ch.locations_present) ? ch.locations_present : [],
      factions_present: Array.isArray(ch.factions_present) ? ch.factions_present : [],
      status: 'unstarted',
      shotCount: 0,
      lockedShotCount: 0,
      notes: '',
    });
  }

  const project = {
    id: finalSlug,
    name: String(manifest.project || finalSlug).replace(/[（(][^）)]*[）)]\s*$/, '').trim() || finalSlug,
    version: manifest.version || '1.0',
    aspectRatio: ratio,
    resolution: resolveResolution(ratio),
    stylePrompt: 'dark xianxia ink-wash anime, crisp cel shading, dramatic rim light, high contrast cinematic frame',
    negativePrompt: 'modern watermark, text, blurry, deformed hands, extra limbs',
    defaultNarratorVoice: '',
    endingStatus: manifest.ending_status || '',
    syntaxContract: manifest.syntax_contract || {
      spoken_dialogue: '「...」',
      telepathy_or_spirit_voice: '『...』',
      inner_monologue: '‘...’',
      scene_divider: '---',
    },
    totalChapters: chapters.length,
    totalChars: Number(manifest.total_chars ?? 0),
    createdAt: now,
    updatedAt: now,
  };

  await writeJsonAtomic(path.join(projectDir, 'project.json'), project);
  await writeJsonAtomic(path.join(projectDir, 'glossary.json'), glossary);
  await writeJsonAtomic(path.join(projectDir, 'characters.json'), characters);
  await writeJsonAtomic(path.join(projectDir, 'scenes.json'), scenes);
  await writeJsonAtomic(path.join(projectDir, 'chapters.json'), chapters);

  return {
    slug: finalSlug,
    projectDir,
    project,
    counts: {
      chapters: chapters.length,
      characters: characters.length,
      scenes: scenes.length,
    },
  };
}

function summarizeProject(project, chapters, characters, scenes) {
  let outlinedCount = 0;
  let storyboardedCount = 0;
  let doneCount = 0;
  let totalShots = 0;
  for (const ch of chapters) {
    if (ch.status !== 'unstarted') outlinedCount += 1;
    if (['storyboarded', 'imaging', 'producing', 'done'].includes(ch.status)) storyboardedCount += 1;
    if (ch.status === 'done') doneCount += 1;
    totalShots += Number(ch.shotCount || 0);
  }
  return {
    id: project.id,
    name: project.name,
    aspectRatio: project.aspectRatio || '16:9',
    resolution: project.resolution || resolveResolution(project.aspectRatio),
    totalChapters: chapters.length,
    outlinedCount,
    storyboardedCount,
    doneCount,
    totalShots,
    characterCount: characters.length,
    sceneCount: scenes.length,
    updatedAt: project.updatedAt || project.createdAt || null,
  };
}

function sanitizeStoryboardPayload(payload, chapterMeta, project, characters, scenes, props = []) {
  const chapterId = Number(chapterMeta.chapter_id);
  const rawScenes = Array.isArray(payload?.scenes) ? payload.scenes : [];
  const rawShots = Array.isArray(payload?.shots) ? payload.shots : [];
  const cleanScenes = rawScenes.map((sc, idx) => ({
    id: String(sc?.id || `SC${String(idx + 1).padStart(2, '0')}`),
    title: String(sc?.title || `第${idx + 1}场`),
    locationId: String(sc?.locationId || ''),
    sceneStateId: String(sc?.sceneStateId || ''),
    summary: String(sc?.summary || ''),
    // 场景合并视频由 /scenes/:id/merge 写入，保存分镜时要保留；mergedAt 用于前端刷新缓存
    videoUrl: String(sc?.videoUrl || ''),
    videoMergedAt: String(sc?.videoMergedAt || ''),
  }));
  const cleanShots = rawShots.map((sh, idx) => {
    const lines = normalizeShotLines(sh?.lines, AUDIO_TYPES);
    const firstLine = lines?.[0];
    const audioType = AUDIO_TYPES.has(sh?.audioType) ? sh.audioType : (firstLine?.audioType || 'silent');
    const status = SHOT_STATUSES.has(sh?.status) ? sh.status : 'draft';
    const id = String(sh?.id || `S01-${String(idx + 1).padStart(2, '0')}`);
    const speech = String(sh?.dialogue ?? (lines ? lines.map((line) => line.dialogue).join(' ') : ''));
    const hasVideo = Boolean(String(sh?.videoUrl || '').trim());
    const minimum = lines && lines.length > 1
      ? lines.reduce((sum, line) => {
          const lineMin = line.audioType === 'silent' ? 0 : minimumShotSeconds(line.dialogue, line.audioType);
          if (hasVideo && lineMin > MAX_SHOT_SECONDS) {
            throw new HttpError(400, `分镜 ${id} 单句念白预计需要 ${lineMin} 秒，请拆分为多句或短句。`, 'SHOT_SPEECH_TOO_LONG');
          }
          return sum + lineMin;
        }, 0)
      : minimumShotSeconds(speech, audioType);
    const requested = Number(sh?.durationSec ?? 3);
    if (!Number.isFinite(requested) || requested <= 0 || (hasVideo && requested > MAX_SHOT_SECONDS)) {
      throw new HttpError(
        400,
        hasVideo ? `分镜 ${id} 的时长必须在 0–${MAX_SHOT_SECONDS} 秒内。` : `分镜 ${id} 的时长必须大于 0 秒。`,
        'SHOT_DURATION_INVALID',
      );
    }
    if (hasVideo && minimum > MAX_SHOT_SECONDS) {
      throw new HttpError(400, `分镜 ${id} 念白预计需要 ${minimum} 秒，请先按意群拆镜。`, 'SHOT_SPEECH_TOO_LONG');
    }
    const hasSpeech = audioType !== 'silent' && speech.trim();
    const speechCheck = normalizeSpeechCheck(sh?.speechCheck);
    const durationSec = hasSpeech ? Math.max(requested, hasVideo ? Math.min(MAX_SHOT_SECONDS, minimum) : minimum) : Math.max(1, requested);
    if (durationSec !== requested && hasVideo) {
      throw new HttpError(400, `分镜 ${id} 的现有视频短于念白预算，请先重做视频。`, 'SHOT_VIDEO_TOO_SHORT');
    }
    const shot = {
      id,
      sceneId: String(sh?.sceneId || cleanScenes[0]?.id || 'SC01'),
      ...(sh?.shotType ? { shotType: String(sh.shotType) } : {}),
      ...(sh?.camera ? { camera: String(sh.camera) } : {}),
      // 机位与空间约束（可选）：机位在主体哪一侧、看到哪一面、主体朝向与行进方向；拼进首帧与视频提示词
      ...(sh?.directing ? { directing: String(sh.directing) } : {}),
      durationSec,
      sceneStateId: String(sh?.sceneStateId || ''),
      characterIds: Array.isArray(sh?.characterIds) ? sh.characterIds : [],
      // 绑定的道具 ID（PROP_xx），保存分镜时保留，首帧提示词据此带入道具外观
      propIds: Array.isArray(sh?.propIds) ? sh.propIds.map((p) => String(p || '').trim()).filter((p) => PROP_ID_RE.test(p)) : [],
      // 语音核对结果（drama-ops check-speech / register-shot 写入）：人声首尾、转写比对、是否已裁剪
      ...(speechCheck ? { speechCheck } : {}),
      vfxCue: String(sh?.vfxCue || ''),
      visual: String(sh?.visual || ''),
      audioType,
      speaker: String(sh?.speaker ?? firstLine?.speaker ?? ''),
      dialogue: speech,
      ...(lines ? { lines } : {}),
      reverb: Boolean(sh?.reverb || audioType === 'telepathy'),
      sfx: String(sh?.sfx || ''),
      bgm: String(sh?.bgm || ''),
      prompt: String(sh?.prompt || ''),
      motionPrompt: String(sh?.motionPrompt || ''),
      ...(sh?.motionPromptAuto ? { motionPromptAuto: true } : {}),
      ...(sh?.motionAction ? { motionAction: String(sh.motionAction) } : {}),
      whiteModelUrl: String(sh?.whiteModelUrl || ''),
      keyframeUrl: String(sh?.keyframeUrl || ''),
      // endVisual 只是本镜结束状态的文字描述，供 check-events 判断「前一镜已完成的事件是否被重演」；不生成尾帧图。
      ...(sh?.endVisual ? { endVisual: String(sh.endVisual) } : {}),
      videoUrl: String(sh?.videoUrl || ''),
      status,
    };
    return shot;
  });
  const board = {
    chapterId,
    title: String(payload?.title || chapterMeta.title || ''),
    scenes: cleanScenes,
    shots: cleanShots,
    ...(payload?.continuityRuns !== undefined ? { continuityRuns: payload.continuityRuns } : {}),
    updatedAt: new Date().toISOString(),
  };
  const { runs, issues } = auditShotContinuity(board, scenes);
  if (issues.length) {
    const { code, from, to, message } = issues[0];
    throw new HttpError(400, `${from === to ? from : `${from}→${to}`} ${message}`.trim(), code);
  }
  for (const run of runs) {
    for (const shot of run.shots) {
      if (!shot.motionPrompt || isAutoMotionPrompt(shot)) {
        shot.motionPrompt = buildFlowMotionPrompt(shot, { project, characters, ...videoContinuityOptions(run, shot.id) });
        shot.motionPromptAuto = true;
      }
      if (!shot.prompt) {
        const locationId = cleanScenes.find((scene) => scene.id === shot.sceneId)?.locationId;
        shot.prompt = composeShotPrompt({
          project, shot: { ...shot, locationId }, characters, scenes, props, chapterId,
          continuity: shotContinuityText(run, shot.id, 'keyframes'),
        });
      }
    }
  }
  return board;
}

export function createDramaHandler({
  siteRoot,
  dramaRoot = path.join(siteRoot, 'data', 'drama'),
} = {}) {
  const resolvedDramaRoot = path.resolve(dramaRoot);
  mkdirSync(resolvedDramaRoot, { recursive: true });
  const handleMediaStatic = createStaticHandler(resolvedDramaRoot, { basePath: '/files/drama', allowDownloadQuery: true });
  const writeQueues = new Map();

  function enqueue(slug, task) {
    const prev = writeQueues.get(slug) || Promise.resolve();
    const next = prev.then(task);
    writeQueues.set(slug, next.catch(() => {}));
    return next;
  }

  async function loadProjectBundle(slug) {
    const { projectDir } = resolveProjectDir(resolvedDramaRoot, slug);
    const project = await readJsonSafe(path.join(projectDir, 'project.json'), null);
    if (!project) throw new HttpError(404, '漫剧项目不存在', 'PROJECT_NOT_FOUND');
    const [chapters, characters, scenes, glossary, props] = await Promise.all([
      readJsonSafe(path.join(projectDir, 'chapters.json'), []),
      readJsonSafe(path.join(projectDir, 'characters.json'), []),
      readJsonSafe(path.join(projectDir, 'scenes.json'), []),
      readJsonSafe(path.join(projectDir, 'glossary.json'), {}),
      readJsonSafe(path.join(projectDir, 'props.json'), []),
    ]);
    return { projectDir, project, chapters, characters, scenes, glossary, props: Array.isArray(props) ? props : [] };
  }

  return async (request, response) => {
    try {
      const reqUrl = new URL(request.url || '/', 'http://127.0.0.1');
      const pathname = reqUrl.pathname;

      if (pathname.startsWith('/files/drama/')) {
        // Retired voice assets can still exist on disk after an upgrade.
        let decodedPath;
        try {
          decodedPath = decodeURIComponent(pathname).replaceAll('\\', '/');
        } catch {
          throw new HttpError(400, '无效的媒体路径', 'INVALID_MEDIA_PATH');
        }
        const [, , , directory, collection] = decodedPath.split('/').filter(part => part && part !== '.');
        if (directory?.toLowerCase() === 'media' && /^(voice-preview|speech)$/i.test(collection ?? '')) {
          response.writeHead(404, { 'Cache-Control': 'no-store' });
          response.end();
          return;
        }
        await handleMediaStatic(request, response, () => {
          response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          response.end('Not Found');
        });
        return;
      }

      if (pathname === '/api/drama/projects' && request.method === 'GET') {
        const entries = await readdir(resolvedDramaRoot, { withFileTypes: true }).catch(() => []);
        const projects = [];
        for (const entry of entries) {
          if (!entry.isDirectory() || !SLUG_RE.test(entry.name)) continue;
          const projectDir = path.join(resolvedDramaRoot, entry.name);
          const project = await readJsonSafe(path.join(projectDir, 'project.json'), null);
          if (!project) continue;
          const [chapters, characters, scenes] = await Promise.all([
            readJsonSafe(path.join(projectDir, 'chapters.json'), []),
            readJsonSafe(path.join(projectDir, 'characters.json'), []),
            readJsonSafe(path.join(projectDir, 'scenes.json'), []),
          ]);
          projects.push(summarizeProject(project, chapters, characters, scenes));
        }
        projects.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
        sendJson(response, 200, { projects });
        return;
      }

      if (pathname === '/api/drama/projects/import' && request.method === 'POST') {
        const body = await readJsonBody(request);
        const imported = await importDramaPackage({
          sourceDir: body.sourceDir,
          dramaRoot: resolvedDramaRoot,
          slug: body.slug || '',
          aspectRatio: body.aspectRatio || '16:9',
        });
        sendJson(response, 201, imported);
        return;
      }

      // Match /api/drama/projects/:slug...
      const match = /^\/api\/drama\/projects\/([^/]+)(\/.*)?$/.exec(pathname);
      if (!match) {
        sendJson(response, 404, { error: 'NOT_FOUND', message: '接口不存在' });
        return;
      }

      const rawSlug = decodeURIComponent(match[1]);
      const rest = match[2] || '';

      if (rest === '' && request.method === 'GET') {
        const bundle = await loadProjectBundle(rawSlug);
        sendJson(response, 200, {
          project: bundle.project,
          chapters: bundle.chapters,
          characters: bundle.characters,
          scenes: bundle.scenes,
          props: bundle.props,
          glossary: bundle.glossary,
          viewStructures: listCharacterViews(),
        });
        return;
      }

      if (rest === '' && request.method === 'PATCH') {
        const body = await readJsonBody(request);
        const updated = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const next = { ...bundle.project };
          if (typeof body.name === 'string' && body.name.trim()) next.name = body.name.trim().slice(0, 120);
          next.aspectRatio = '16:9';
          next.resolution = '1280x720';
          if (typeof body.stylePrompt === 'string') next.stylePrompt = body.stylePrompt.trim();
          if (typeof body.negativePrompt === 'string') next.negativePrompt = body.negativePrompt.trim();
          if (typeof body.defaultNarratorVoice === 'string') next.defaultNarratorVoice = body.defaultNarratorVoice.trim();
          if (typeof body.narratorVoiceStyle === 'string') next.narratorVoiceStyle = body.narratorVoiceStyle.trim();
          next.updatedAt = new Date().toISOString();
          await writeJsonAtomic(path.join(bundle.projectDir, 'project.json'), next);
          return next;
        });
        sendJson(response, 200, { project: updated });
        return;
      }

      if (rest === '/characters' && request.method === 'PUT') {
        const body = await readJsonBody(request);
        if (!Array.isArray(body.characters)) {
          throw new HttpError(400, 'characters 必须为数组', 'INVALID_BODY');
        }
        const saved = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const clean = body.characters.map((ch, idx) => normalizeCharacterRecord(ch, idx));
          await writeJsonAtomic(path.join(bundle.projectDir, 'characters.json'), clean);
          return clean;
        });
        sendJson(response, 200, { characters: saved });
        return;
      }

      const charMatch = rest.match(/^\/characters\/([^/]+)$/);
      if (charMatch && request.method === 'PATCH') {
        const charId = decodeURIComponent(charMatch[1]);
        const body = await readJsonBody(request);
        const updated = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const idx = bundle.characters.findIndex((c) => c.id === charId);
          if (idx < 0) throw new HttpError(404, `未找到角色 ${charId}`, 'NOT_FOUND');
          const cur = bundle.characters[idx];
          let nextChar = cur;
          if (body.variantId) {
            const vid = String(body.variantId);
            const vIdx = (cur.variants || []).findIndex((v) => v.id === vid);
            if (vIdx < 0) throw new HttpError(404, `未找到造型 ${vid}`, 'NOT_FOUND');
            const variants = [...cur.variants];
            if (body.clearVariantSpecs) {
              const cleaned = { ...variants[vIdx] };
              for (const k of ['template', 'height', 'build', 'color', 'size', 'tails', 'heads']) delete cleaned[k];
              variants[vIdx] = cleaned;
            } else {
              variants[vIdx] = applySpecPatch(variants[vIdx], body);
            }
            nextChar = { ...cur, variants };
          } else {
            nextChar = applySpecPatch(cur, body);
          }
          const normalized = normalizeCharacterRecord(nextChar, idx);
          const nextChars = [...bundle.characters];
          nextChars[idx] = normalized;
          await writeJsonAtomic(path.join(bundle.projectDir, 'characters.json'), nextChars);
          return normalized;
        });
        sendJson(response, 200, { ok: true, character: updated });
        return;
      }

      if (rest === '/scenes' && request.method === 'PUT') {
        const body = await readJsonBody(request);
        if (!Array.isArray(body.scenes)) {
          throw new HttpError(400, 'scenes 必须为数组', 'INVALID_BODY');
        }
        const saved = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const clean = body.scenes.map((sc, idx) => ({
            id: String(sc?.id || `LOC_${String(idx + 1).padStart(2, '0')}`),
            name: String(sc?.name || '未命名场景').trim(),
            desc: String(sc?.desc || '').trim(),
            aliases: Array.isArray(sc?.aliases) ? sc.aliases.map((a) => String(a || '').trim()).filter(Boolean) : [],
            factions: Array.isArray(sc?.factions) ? sc.factions : [],
            appearances: Number(sc?.appearances || 0),
            firstChapter: Number(sc?.firstChapter || 1),
            states: Array.isArray(sc?.states) && sc.states.length > 0
              ? sc.states.map(normalizeSceneState)
              : [{ id: 's_default', name: '常规', mood: '日间', prompt: '', refImageUrl: '', bgm: '', sfx: '' }],
          }));
          await writeJsonAtomic(path.join(bundle.projectDir, 'scenes.json'), clean);
          return clean;
        });
        sendJson(response, 200, { scenes: saved });
        return;
      }

      // 道具 3D 白模规格规范化（支持 model(.glb) / shape / size / scale / attach / color，供分镜摆位直接复用）
      const VALID_PROP_SHAPES = new Set(['box', 'suv', 'vehicle', 'fox', 'quadruped', 'beast', 'golem', 'puppet', 'serpent', 'hydra', 'flying']);
      const normalizeProp3dSpecs = (raw = {}) => {
        const out = {};
        const col = normalizeBodySpecs({ color: raw?.color }).color;
        if (col !== undefined) out.color = col;
        const shape = String(raw?.shape || '').trim().toLowerCase();
        if (shape && VALID_PROP_SHAPES.has(shape)) out.shape = shape;
        const model = String(raw?.model || '').trim().replace(/\\/g, '/');
        if (model && !model.includes('..')) out.model = model;
        if (Array.isArray(raw?.size) && raw.size.length === 3) {
          const nums = raw.size.map((n) => Number(n));
          if (nums.every((n) => Number.isFinite(n) && n > 0 && n <= 100)) {
            out.size = nums.map((n) => Math.round(n * 1000) / 1000);
          }
        }
        if (Array.isArray(raw?.scale) && raw.scale.length === 3) {
          const nums = raw.scale.map((n) => Number(n));
          if (nums.every((n) => Number.isFinite(n) && n > 0 && n <= 100)) {
            out.scale = nums.map((n) => Math.round(n * 1000) / 1000);
          }
        } else if (raw?.scale !== undefined && raw?.scale !== null && raw?.scale !== '') {
          const sc = Number(raw.scale);
          if (Number.isFinite(sc) && sc > 0 && sc <= 100) out.scale = Math.round(sc * 1000) / 1000;
        }
        if (raw?.attach && typeof raw.attach === 'object') {
          const att = {};
          const bone = String(raw.attach.bone || '').trim();
          if (bone) att.bone = bone;
          if (Array.isArray(raw.attach.offset) && raw.attach.offset.length === 3 && raw.attach.offset.every((n) => Number.isFinite(Number(n)))) {
            att.offset = raw.attach.offset.map((n) => Math.round(Number(n) * 1000) / 1000);
          }
          if (raw.attach.grip !== undefined && raw.attach.grip !== null && raw.attach.grip !== '' && Number.isFinite(Number(raw.attach.grip))) {
            att.grip = Math.round(Number(raw.attach.grip) * 1000) / 1000;
          }
          if (Array.isArray(raw.attach.rot) && raw.attach.rot.length === 3 && raw.attach.rot.every((n) => Number.isFinite(Number(n)))) {
            att.rot = raw.attach.rot.map((n) => Math.round(Number(n) * 100) / 100);
          }
          if (Object.keys(att).length > 0) out.attach = att;
        }
        return out;
      };

      // 道具表：保存整张 props（ID 固定 PROP_xx，refImageUrl 指向 media/ 下的参考图，支持可复用 3D 白模规格）
      if (rest === '/props' && request.method === 'PUT') {
        const body = await readJsonBody(request);
        if (!Array.isArray(body.props)) {
          throw new HttpError(400, 'props 必须为数组', 'INVALID_BODY');
        }
        const saved = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const clean = body.props.map((p, idx) => {
            const id = String(p?.id || `PROP_${String(idx + 1).padStart(2, '0')}`);
            if (!PROP_ID_RE.test(id)) throw new HttpError(400, `道具 ID ${id} 不合法（须为 PROP_数字）`, 'PROP_ID_INVALID');
            const specs3d = normalizeProp3dSpecs(p);
            return {
              id,
              name: String(p?.name || '未知道具').trim(),
              category: String(p?.category || '').trim(),
              ...specs3d,
              desc: String(p?.desc || '').trim(),
              aliases: Array.isArray(p?.aliases) ? p.aliases.map((a) => String(a || '').trim()).filter(Boolean) : [],
              prompt: String(p?.prompt || '').trim(),
              refImageUrl: String(p?.refImageUrl || '').trim(),
              generatedAt: String(p?.generatedAt || '').trim(),
            };
          });
          if (new Set(clean.map((p) => p.id)).size !== clean.length) {
            throw new HttpError(400, '道具 ID 重复', 'PROP_ID_DUPLICATE');
          }
          await writeJsonAtomic(path.join(bundle.projectDir, 'props.json'), clean);
          return clean;
        });
        sendJson(response, 200, { props: saved });
        return;
      }

      // 单个道具增量更新（主要用于前端道具页保存可复用的 3D 白模规格）
      const propPatchMatch = /^\/props\/([^/]+)$/.exec(rest);
      if (propPatchMatch && request.method === 'PATCH') {
        const propId = decodeURIComponent(propPatchMatch[1]);
        const body = await readJsonBody(request);
        const updated = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const list = Array.isArray(bundle.props) ? bundle.props : [];
          const idx = list.findIndex((p) => p.id === propId);
          if (idx < 0) throw new HttpError(404, `道具 ${propId} 不存在`, 'PROP_NOT_FOUND');
          const prev = list[idx];
          const merged = { ...prev };
          for (const key of ['color', 'shape', 'model', 'size', 'scale', 'attach']) {
            if (Object.prototype.hasOwnProperty.call(body, key)) {
              if (body[key] === null || body[key] === '') delete merged[key];
              else merged[key] = body[key];
            }
          }
          const specs3d = normalizeProp3dSpecs(merged);
          const next = {
            id: prev.id,
            name: body.name !== undefined ? String(body.name || '未知道具').trim() : prev.name,
            category: body.category !== undefined ? String(body.category || '').trim() : (prev.category || ''),
            ...specs3d,
            desc: body.desc !== undefined ? String(body.desc || '').trim() : (prev.desc || ''),
            aliases: Array.isArray(prev.aliases) ? prev.aliases : [],
            prompt: prev.prompt || '',
            refImageUrl: prev.refImageUrl || '',
            generatedAt: prev.generatedAt || '',
          };
          list[idx] = next;
          await writeJsonAtomic(path.join(bundle.projectDir, 'props.json'), list);
          return next;
        });
        sendJson(response, 200, { ok: true, prop: updated });
        return;
      }

      if (rest === '/media' && request.method === 'POST') {
        const bundle = await loadProjectBundle(rawSlug);
        const contentType = String(request.headers['content-type'] || '').toLowerCase();
        let buffer;
        let ext = '.png';
        let prefix = 'media';

        if (contentType.includes('application/json')) {
          const body = await readJsonBody(request, MAX_MEDIA_BYTES);
          const dataUrl = String(body.dataUrl || '');
          const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
          if (!m) throw new HttpError(400, '无效的 dataUrl 格式', 'INVALID_MEDIA');
          const mime = m[1].toLowerCase();
          ext = MEDIA_EXT_BY_MIME[mime] || path.extname(String(body.filename || '')).toLowerCase();
          if (!ALLOWED_MEDIA_EXTS.has(ext)) {
            throw new HttpError(400, '不支持的媒体类型', 'UNSUPPORTED_MEDIA');
          }
          buffer = Buffer.from(m[2], 'base64');
          prefix = normalizeSlugCandidate(body.kind || 'media', 'media');
        } else {
          buffer = await readBufferBounded(request, MAX_MEDIA_BYTES);
          const rawName = String(reqUrl.searchParams.get('filename') || 'upload.png');
          ext = path.extname(rawName).toLowerCase();
          if (!ALLOWED_MEDIA_EXTS.has(ext)) {
            ext = MEDIA_EXT_BY_MIME[contentType.split(';')[0].trim()] || '';
          }
          if (!ALLOWED_MEDIA_EXTS.has(ext)) {
            throw new HttpError(400, '不支持的媒体类型', 'UNSUPPORTED_MEDIA');
          }
          prefix = normalizeSlugCandidate(reqUrl.searchParams.get('kind') || 'media', 'media');
        }

        if (!buffer || buffer.length === 0) {
          throw new HttpError(400, '媒体文件为空', 'EMPTY_MEDIA');
        }

        const mediaDir = path.join(bundle.projectDir, 'media');
        await mkdir(mediaDir, { recursive: true });
        const savedName = `${prefix}-${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
        const destPath = path.resolve(mediaDir, savedName);
        if (!isInside(mediaDir, destPath)) {
          throw new HttpError(403, '非法文件名', 'FORBIDDEN');
        }
        await writeFile(destPath, buffer);
        sendJson(response, 201, {
          url: `/files/drama/${bundle.project.id}/media/${savedName}`,
          filename: savedName,
          bytes: buffer.length,
        });
        return;
      }

      const chapterPatchMatch = /^\/chapters\/([^/]+)$/.exec(rest);
      if (chapterPatchMatch && request.method === 'PATCH') {
        const chapterId = parseChapterId(chapterPatchMatch[1]);
        const body = await readJsonBody(request);
        const updatedChapter = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const idx = bundle.chapters.findIndex((c) => Number(c.chapter_id) === chapterId);
          if (idx < 0) throw new HttpError(404, '章节不存在', 'CHAPTER_NOT_FOUND');
          const next = { ...bundle.chapters[idx] };
          if (body.status !== undefined) {
            if (!CHAPTER_STATUSES.has(body.status)) {
              throw new HttpError(400, '无效的章节状态', 'INVALID_STATUS');
            }
            next.status = body.status;
          }
          if (typeof body.notes === 'string') {
            next.notes = body.notes.slice(0, 2000);
          }
          bundle.chapters[idx] = next;
          await writeJsonAtomic(path.join(bundle.projectDir, 'chapters.json'), bundle.chapters);
          return next;
        });
        sendJson(response, 200, { chapter: updatedChapter });
        return;
      }

      const chapterSourceMatch = /^\/chapters\/([^/]+)\/source$/.exec(rest);
      if (chapterSourceMatch && request.method === 'GET') {
        const chapterId = parseChapterId(chapterSourceMatch[1]);
        const bundle = await loadProjectBundle(rawSlug);
        const chapterMeta = bundle.chapters.find((c) => Number(c.chapter_id) === chapterId);
        if (!chapterMeta) throw new HttpError(404, '章节不存在', 'CHAPTER_NOT_FOUND');
        const chapterPath = path.resolve(bundle.projectDir, chapterMeta.file || `chapters/${padChapterId(chapterId)}.md`);
        if (!isInside(bundle.projectDir, chapterPath)) {
          throw new HttpError(403, '非法章节路径', 'FORBIDDEN');
        }
        const raw = await readFile(chapterPath, 'utf8').catch((err) => {
          if (err.code === 'ENOENT') throw new HttpError(404, '章节原文文件不存在', 'SOURCE_MISSING');
          throw err;
        });
        const { body } = stripYamlFrontmatter(raw);
        sendJson(response, 200, {
          chapterId,
          title: chapterMeta.title,
          raw,
          text: body.trim(),
        });
        return;
      }

      // 单镜视频预览的字幕：本章每条已有成片各自时间轴上的字幕（剧本原文 + 识别到的人声时间），前端叠在播放器上。
      // 只读识别缓存，没识别过的成片列在 pending 里并在写队列之外补识别；前端看到 pending 会隔几秒再来取。
      const shotSubtitlesMatch = /^\/storyboards\/([^/]+)\/subtitles$/.exec(rest);
      if (shotSubtitlesMatch && request.method === 'GET') {
        const chapterId = parseChapterId(shotSubtitlesMatch[1]);
        const result = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const storyboard = await readJsonSafe(path.join(bundle.projectDir, 'storyboards', `${padChapterId(chapterId)}.json`), null);
          if (!storyboard) throw new HttpError(404, '分镜不存在', 'STORYBOARD_NOT_FOUND');
          return chapterShotSubtitles({ projectDir: bundle.projectDir, slug: rawSlug, storyboard, warm: true });
        });
        sendJson(response, 200, result);
        return;
      }

      const voicePreviewDownloadMatch = /^\/storyboards\/([^/]+)\/voice-preview\/download$/.exec(rest);
      if (voicePreviewDownloadMatch && (request.method === 'GET' || request.method === 'HEAD')) {
        const chapterId = parseChapterId(voicePreviewDownloadMatch[1]);
        const bundle = await loadProjectBundle(rawSlug);
        const chapterMeta = bundle.chapters.find((c) => Number(c.chapter_id) === chapterId);
        if (!chapterMeta) throw new HttpError(404, '章节不存在', 'CHAPTER_NOT_FOUND');
        const storyboard = await readJsonSafe(path.join(bundle.projectDir, 'storyboards', `${padChapterId(chapterId)}.json`), null);
        if (!storyboard) throw new HttpError(404, '分镜不存在', 'STORYBOARD_NOT_FOUND');
        const preview = await getVoicePreview({ ...bundle, slug: rawSlug, chapterId, storyboard });
        if (!preview?.videoUrl) throw new HttpError(404, '当前章节暂无可下载视频', 'VIDEO_NOT_FOUND');
        if (!preview.upToDate) throw new HttpError(409, '当前章节预览待更新', 'VIDEO_OUTDATED');
        const mediaPrefix = `/files/drama/${rawSlug}/`;
        if (!preview.videoUrl.startsWith(mediaPrefix)) throw new HttpError(404, '当前章节暂无可下载视频', 'VIDEO_NOT_FOUND');
        const relPath = decodeURIComponent(preview.videoUrl.slice(mediaPrefix.length).split(/[?#]/, 1)[0]);
        const filePath = path.resolve(bundle.projectDir, relPath);
        if (!isInside(bundle.projectDir, filePath)) throw new HttpError(403, '非法视频路径', 'INVALID_PATH');
        const canonicalProject = await realpath(bundle.projectDir);
        const canonicalFile = await realpath(filePath).catch(() => null);
        if (!canonicalFile || !isInside(canonicalProject, canonicalFile)) {
          throw new HttpError(404, '视频文件不存在', 'VIDEO_NOT_FOUND');
        }
        const filename = buildDramaVideoFilename({
          projectName: bundle.project?.name || rawSlug,
          chapterId,
          chapterTitle: chapterMeta.title || storyboard.title || '',
          url: preview.videoUrl,
        });
        const contentType = MIME[path.extname(canonicalFile).toLowerCase()] || 'video/mp4';
        await serveMediaFile(request, response, canonicalFile, contentType, {
          'Content-Disposition': buildAttachmentDisposition(filename, path.basename(canonicalFile)),
        });
        return;
      }

      // 章节预览是否需要更新：只比对输入清单与字幕摘要，不编码。前端每次点「章节预览」先问这里，需要更新再弹窗确认。
      const chapterPreviewStatusMatch = /^\/storyboards\/([^/]+)\/preview\/status$/.exec(rest);
      if (chapterPreviewStatusMatch && request.method === 'GET') {
        const chapterId = parseChapterId(chapterPreviewStatusMatch[1]);
        const result = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const storyboard = await readJsonSafe(path.join(bundle.projectDir, 'storyboards', `${padChapterId(chapterId)}.json`), null);
          if (!storyboard) throw new HttpError(404, '分镜不存在', 'STORYBOARD_NOT_FOUND');
          return chapterPreviewStatus({ projectDir: bundle.projectDir, slug: rawSlug, storyboard, chapterId });
        });
        sendJson(response, 200, result);
        return;
      }

      const chapterPreviewMatch = /^\/storyboards\/([^/]+)\/preview$/.exec(rest);
      if (chapterPreviewMatch && request.method === 'POST') {
        const chapterId = parseChapterId(chapterPreviewMatch[1]);
        const result = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          const storyboard = await readJsonSafe(path.join(bundle.projectDir, 'storyboards', `${padChapterId(chapterId)}.json`), null);
          if (!storyboard) throw new HttpError(404, '分镜不存在', 'STORYBOARD_NOT_FOUND');
          const merged = await mergeChapterShots({ projectDir: bundle.projectDir, slug: rawSlug, storyboard, chapterId });
          return { ...merged, file: undefined };
        });
        sendJson(response, 200, result);
        return;
      }

      // 分镜表预览按连续场景分组。旧入口仍支持按剧情段落合并和登记成片。
      const sceneMergeMatch = /^\/storyboards\/([^/]+)\/(scenes|scene-runs)\/([^/]+)\/merge$/.exec(rest);
      if (sceneMergeMatch && request.method === 'POST') {
        const chapterId = parseChapterId(sceneMergeMatch[1]);
        const [,, scope, id] = sceneMergeMatch;
        const target = decodeURIComponent(id);
        const byRun = scope === 'scene-runs';
        const result = await enqueue(rawSlug, async () => {
          const bundle = await loadProjectBundle(rawSlug);
          if (!bundle.chapters.some((c) => Number(c.chapter_id) === chapterId)) throw new HttpError(404, '章节不存在', 'CHAPTER_NOT_FOUND');
          const sbPath = path.join(bundle.projectDir, 'storyboards', `${padChapterId(chapterId)}.json`);
          const sb = await readJsonSafe(sbPath, null);
          if (!sb) throw new HttpError(404, '分镜不存在', 'STORYBOARD_NOT_FOUND');
          const slug = path.basename(bundle.projectDir);
          if (!byRun) {
            try {
              requireSceneContinuityApproval({ projectDir: bundle.projectDir, chapterId, storyboard: sb, scenes: bundle.scenes, sceneId: target });
            } catch (error) {
              throw new HttpError(409, error.message, 'CONTINUITY_REVIEW_REQUIRED');
            }
          }
          let merged;
          try {
            merged = await mergeSceneShots({
              projectDir: bundle.projectDir, slug, storyboard: sb, chapterId,
              ...(byRun ? { firstShotId: target, scenes: bundle.scenes } : { sceneId: target }),
            });
          } catch (error) {
            if (error instanceof SceneMergeError) throw new HttpError(error.status, error.message, error.code);
            throw error;
          }
          const scene = !byRun && (sb.scenes || []).find((s) => s.id === target);
          if (scene) {
            scene.videoUrl = merged.videoUrl;
            scene.videoMergedAt = merged.mergedAt;
          }
          if (!byRun) {
            sb.updatedAt = new Date().toISOString();
            await writeJsonAtomic(sbPath, sb);
          }
          return { ok: true, chapterId, ...(byRun ? { firstShotId: target } : { sceneId: target }), ...merged, file: undefined };
        });
        sendJson(response, 200, result);
        return;
      }

      const sbMatch = /^\/storyboards\/([^/]+)(\/auto-parse)?$/.exec(rest);
      if (sbMatch) {
        const chapterId = parseChapterId(sbMatch[1]);
        const isAutoParse = Boolean(sbMatch[2]);

        if (!isAutoParse && request.method === 'GET') {
          const bundle = await loadProjectBundle(rawSlug);
          const chapterMeta = bundle.chapters.find((c) => Number(c.chapter_id) === chapterId);
          if (!chapterMeta) throw new HttpError(404, '章节不存在', 'CHAPTER_NOT_FOUND');
          const sbPath = path.join(bundle.projectDir, 'storyboards', `${padChapterId(chapterId)}.json`);
          const sb = await readJsonSafe(sbPath, null);
          if (!sb) {
            sendJson(response, 200, {
              exists: false,
              chapterId,
              title: chapterMeta.title,
              scenes: [],
              shots: [],
            });
            return;
          }
          const shots = (sb.shots ?? []).map(({ audioUrl, ...shot }) => ({
            ...shot,
            videoStatus: getShotVideoStatus(shot),
          }));
          const voicePreview = await getVoicePreview({ ...bundle, slug: rawSlug, chapterId, storyboard: sb });
          sendJson(response, 200, { exists: true, ...sb, shots, ...(voicePreview && { voicePreview }) });
          return;
        }

        if (isAutoParse && request.method === 'POST') {
          const result = await enqueue(rawSlug, async () => {
            const bundle = await loadProjectBundle(rawSlug);
            const idx = bundle.chapters.findIndex((c) => Number(c.chapter_id) === chapterId);
            if (idx < 0) throw new HttpError(404, '章节不存在', 'CHAPTER_NOT_FOUND');
            const chapterMeta = bundle.chapters[idx];
            const sbPath = path.join(bundle.projectDir, 'storyboards', `${padChapterId(chapterId)}.json`);
            const current = await readJsonSafe(sbPath, null);
            if (current?.continuityRuns?.length) {
              throw new HttpError(409, '本章已有连续场计划。请逐镜编辑，或备份后清除计划再重新解析。', 'CONTINUITY_PLAN_EXISTS');
            }
            const chapterPath = path.resolve(bundle.projectDir, chapterMeta.file || `chapters/${padChapterId(chapterId)}.md`);
            if (!isInside(bundle.projectDir, chapterPath)) {
              throw new HttpError(403, '非法章节路径', 'FORBIDDEN');
            }
            const md = await readFile(chapterPath, 'utf8').catch((err) => {
              if (err.code === 'ENOENT') throw new HttpError(404, '章节原文文件不存在', 'SOURCE_MISSING');
              throw err;
            });
            const { body: sourceText } = stripYamlFrontmatter(md);
            const storyboard = parseChapterToStoryboard(md, {
              chapterMeta,
              characters: bundle.characters,
              scenes: bundle.scenes,
              glossary: bundle.glossary,
              project: bundle.project,
            });
            await writeJsonAtomic(sbPath, storyboard);

            // Supplement missing character/scene associations & any newly spotted speaker
            let charsDirty = false;
            const genericSpeakers = new Set(['', '旁白', '众人', '同事众人', '路人']);
            const nextCharsPresent = new Set(chapterMeta.characters_present || []);
            const nextLocsPresent = new Set(chapterMeta.locations_present || []);

            const matchesEntity = (item) => {
              const keys = [item.name, ...(Array.isArray(item.aliases) ? item.aliases : [])]
                .flatMap((k) => String(k || '').split('/').map((p) => p.trim()))
                .filter((k) => k.length >= 2);
              return keys.some((k) => sourceText.includes(k));
            };

            for (const c of bundle.characters) {
              if (matchesEntity(c) && !nextCharsPresent.has(c.name)) {
                nextCharsPresent.add(c.name);
                c.appearances = Number(c.appearances || 0) + 1;
                if (!c.firstChapter || chapterId < c.firstChapter) c.firstChapter = chapterId;
                charsDirty = true;
              }
            }

            for (const sh of storyboard.shots) {
              const sp = String(sh.speaker || '').trim();
              if (!sp || genericSpeakers.has(sp)) continue;
              const known = bundle.characters.find(
                (c) => c.name === sp || (Array.isArray(c.aliases) && c.aliases.includes(sp)),
              );
              if (!known) {
                const newChar = {
                  id: nextEntityId(bundle.characters, 'CHAR_'),
                  name: sp,
                  role: '配角',
                  origin: `第${chapterId}章分镜解析补充`,
                  aliases: [],
                  appearances: 1,
                  firstChapter: chapterId,
                  voiceId: '',
                  linkedAssetId: '',
                  variants: [{ id: 'v_default', name: '基础造型', cycleRange: '全篇', prompt: '', refImageUrl: '' }],
                };
                bundle.characters.push(newChar);
                nextCharsPresent.add(sp);
                charsDirty = true;
              } else if (!nextCharsPresent.has(known.name)) {
                nextCharsPresent.add(known.name);
              }
            }

            let scenesDirty = false;
            for (const s of bundle.scenes) {
              if (matchesEntity(s) && !nextLocsPresent.has(s.name)) {
                nextLocsPresent.add(s.name);
                s.appearances = Number(s.appearances || 0) + 1;
                if (!s.firstChapter || chapterId < s.firstChapter) s.firstChapter = chapterId;
                scenesDirty = true;
              }
            }

            if (charsDirty) {
              await writeJsonAtomic(path.join(bundle.projectDir, 'characters.json'), bundle.characters);
            }
            if (scenesDirty) {
              await writeJsonAtomic(path.join(bundle.projectDir, 'scenes.json'), bundle.scenes);
            }

            const nextChapter = {
              ...chapterMeta,
              characters_present: [...nextCharsPresent],
              locations_present: [...nextLocsPresent],
              shotCount: storyboard.shots.length,
              lockedShotCount: storyboard.shots.filter((s) => s.status === 'locked').length,
              status: chapterMeta.status === 'unstarted' ? 'outlined' : chapterMeta.status,
            };
            bundle.chapters[idx] = nextChapter;
            await writeJsonAtomic(path.join(bundle.projectDir, 'chapters.json'), bundle.chapters);
            return { storyboard, chapter: nextChapter, characters: bundle.characters, scenes: bundle.scenes };
          });
          sendJson(response, 200, {
            exists: true,
            ...result.storyboard,
            chapter: result.chapter,
            projectCharacters: result.characters,
            projectScenes: result.scenes,
          });
          return;
        }

        if (!isAutoParse && request.method === 'PUT') {
          const body = await readJsonBody(request);
          const result = await enqueue(rawSlug, async () => {
            const bundle = await loadProjectBundle(rawSlug);
            const idx = bundle.chapters.findIndex((c) => Number(c.chapter_id) === chapterId);
            if (idx < 0) throw new HttpError(404, '章节不存在', 'CHAPTER_NOT_FOUND');
            const chapterMeta = bundle.chapters[idx];
            const sbPath = path.join(bundle.projectDir, 'storyboards', `${padChapterId(chapterId)}.json`);
            const current = await readJsonSafe(sbPath, null);
            const storyboard = sanitizeStoryboardPayload(
              body?.continuityRuns === undefined && current?.continuityRuns
                ? { ...body, continuityRuns: current.continuityRuns } : body,
              chapterMeta,
              bundle.project,
              bundle.characters,
              bundle.scenes,
              bundle.props,
            );
            await writeJsonAtomic(sbPath, storyboard);

            const lockedCount = storyboard.shots.filter((s) => s.status === 'locked').length;
            let nextStatus = chapterMeta.status;
            if (storyboard.shots.length > 0 && nextStatus === 'unstarted') {
              nextStatus = 'outlined';
            }
            if (storyboard.shots.length > 0 && lockedCount === storyboard.shots.length && nextStatus === 'outlined') {
              nextStatus = 'storyboarded';
            }
            const nextChapter = {
              ...chapterMeta,
              shotCount: storyboard.shots.length,
              lockedShotCount: lockedCount,
              status: nextStatus,
            };
            bundle.chapters[idx] = nextChapter;
            await writeJsonAtomic(path.join(bundle.projectDir, 'chapters.json'), bundle.chapters);
            return { storyboard, chapter: nextChapter };
          });
          sendJson(response, 200, { exists: true, ...result.storyboard, chapter: result.chapter });
          return;
        }
      }

      sendJson(response, 404, { error: 'NOT_FOUND', message: '接口不存在' });
    } catch (error) {
      if (error instanceof HttpError || error instanceof SceneMergeError) {
        sendJson(response, error.status, { error: error.code, message: error.message });
        return;
      }
      sendJson(response, 500, { error: 'DRAMA_ERROR', message: error.message || '服务器错误' });
    }
  };
}
