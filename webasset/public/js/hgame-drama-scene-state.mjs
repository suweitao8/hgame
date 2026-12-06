function statesFor(scene) {
  return Array.isArray(scene?.states) ? scene.states : [];
}

export function resolveDramaSceneState(scenes, reference, locationId = '') {
  const ref = String(reference || '').trim();
  if (!ref) return null;

  const separator = ref.indexOf(':');
  if (separator !== -1) {
    const scene = scenes.find((item) => item.id === ref.slice(0, separator));
    const state = statesFor(scene).find((item) => item.id === ref.slice(separator + 1));
    return state ? { scene, state } : null;
  }

  const location = scenes.find((item) => item.id === ref);
  if (location) return { scene: location, state: statesFor(location)[0] };

  const matches = [];
  for (const scene of scenes) {
    if (locationId && scene.id !== locationId) continue;
    const state = statesFor(scene).find((item) => item.id === ref);
    if (state) matches.push({ scene, state });
  }
  return matches.length === 1 ? matches[0] : null;
}

export function groupDramaShotsByScene(storyboard, scenes) {
  const sections = new Map((storyboard?.scenes || []).map((section) => [section.id, section]));
  const groups = [];
  for (const [startIndex, shot] of (storyboard?.shots || []).entries()) {
    const section = sections.get(shot.sceneId);
    const locationId = shot.locationId || section?.locationId;
    const reference = shot.sceneStateId || section?.sceneStateId || locationId;
    const resolved = resolveDramaSceneState(scenes, reference, locationId);
    const key = resolved
      ? JSON.stringify([resolved.scene.id, resolved.state?.id])
      : JSON.stringify([null, shot.sceneId, reference]);
    let group = groups.at(-1);
    if (group?.key !== key) {
      group = { key, startIndex, section, scene: resolved?.scene, state: resolved?.state, shots: [], videoCount: 0, canPreview: false };
      groups.push(group);
    }
    group.shots.push(shot);
    if (shot.videoUrl) group.videoCount += 1;
    group.canPreview = Boolean(group.scene && group.videoCount >= 3);
  }
  return groups;
}

function scenePreviewEntry(preview, group) {
  const sceneId = group?.section?.id || group?.shots?.[0]?.sceneId;
  if (!sceneId || !group?.shots?.length) return null;
  const entry = preview?.scenePreviews?.[sceneId];
  if (!entry?.upToDate || !entry.videoUrl || !Number.isFinite(entry.durationSec) || entry.durationSec <= 0) return null;
  if (!group.shots.every((shot) => shot.sceneId === sceneId)) return null;
  return entry;
}

export function sceneVoiceRange(preview, group) {
  if (!group?.shots?.length) return null;
  if (preview?.upToDate && preview.videoUrl && Array.isArray(preview.shotEnds)) {
    const start = group.startIndex === 0 ? 0 : preview.shotEnds[group.startIndex - 1];
    const end = preview.shotEnds[group.startIndex + group.shots.length - 1];
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) return { start, end };
  }
  const entry = scenePreviewEntry(preview, group);
  return entry ? { start: 0, end: entry.durationSec, videoUrl: entry.videoUrl } : null;
}

export function voiceRunFilename(startIndex, shotCount) {
  return 'voice-run-' + String(startIndex + 1).padStart(3, '0') + '-' + shotCount + '.mp4';
}

export async function sceneVoicePlayback(preview, group, request = fetch) {
  const range = sceneVoiceRange(preview, group);
  if (!range) return null;
  if (range.videoUrl) return { src: range.videoUrl };
  const directory = preview.videoUrl.slice(0, preview.videoUrl.lastIndexOf('/') + 1);
  const src = directory + voiceRunFilename(group.startIndex, group.shots.length);
  try {
    const response = await request(src, { method: 'HEAD' });
    if (response.ok && response.headers.get('content-type') === 'video/mp4') return { src };
  } catch {
    // A legacy preview may only have its chapter file.
  }
  return { src: preview.videoUrl, range };
}

export function voiceRangeSeekTime({ start, end }, progress) {
  // Legacy chapter previews are 24 fps. Seek just inside the final frame.
  const duration = end - start;
  return Math.min(start + progress * duration, end - Math.min(0.04, duration / 2));
}

const INVALID_FILENAME_CHARS = /[<>:"/\\|?*\u0000-\u001f\u007f]+/g;

function sanitizeFilenameSegment(value) {
  return String(value ?? '')
    .replace(INVALID_FILENAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '');
}

function extractVideoExtension(url) {
  const clean = String(url ?? '').split(/[?#]/, 1)[0];
  const lastSlash = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  const basename = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
  const dot = basename.lastIndexOf('.');
  if (dot > 0) {
    const ext = basename.slice(dot).toLowerCase();
    if (/^\.[a-z0-9]{1,8}$/.test(ext)) return ext;
  }
  return '.mp4';
}

export function buildDramaVideoFilename({
  projectName = '',
  chapterId = null,
  chapterTitle = '',
  suffix = '',
  url = '',
} = {}) {
  const ext = extractVideoExtension(url);
  const projectPart = sanitizeFilenameSegment(projectName);
  const numericChapter = Number(chapterId);
  const hasChapterId = Number.isSafeInteger(numericChapter) && numericChapter > 0;
  const chapterPart = hasChapterId ? `第${String(numericChapter).padStart(3, '0')}章` : '';
  let titlePart = sanitizeFilenameSegment(chapterTitle);
  if (hasChapterId && titlePart) {
    const duplicatePrefix = new RegExp(`^第0*${numericChapter}章(?:[\\s\\-_:：·]+|$)`);
    if (duplicatePrefix.test(titlePart)) {
      titlePart = sanitizeFilenameSegment(titlePart.replace(duplicatePrefix, ''));
    }
  }
  const suffixPart = sanitizeFilenameSegment(suffix);
  const rawBase = [projectPart, chapterPart, titlePart, suffixPart].filter(Boolean).join('-');
  const trimmedBase = rawBase.length > 120
    ? rawBase.slice(0, 120).replace(/[.\-\s]+$/g, '')
    : rawBase;
  return `${trimmedBase || 'video'}${ext}`;
}

export function buildDramaDownloadUrl(src, filename = '') {
  const clean = String(src ?? '').split('#', 1)[0].trim();
  if (!clean) return '';
  if (!filename) return clean;
  const queryIndex = clean.indexOf('?');
  const pathPart = queryIndex >= 0 ? clean.slice(0, queryIndex) : clean;
  const params = new URLSearchParams(queryIndex >= 0 ? clean.slice(queryIndex + 1) : '');
  params.set('download', filename);
  return `${pathPart}?${params.toString()}`;
}
