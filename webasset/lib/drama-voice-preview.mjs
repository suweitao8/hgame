import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { normalizeShotLines } from './drama-shot-timing.mjs';

export const VOICE_PREVIEW_DIRECTORY = 'tts-preview';

const resolveLineVoice = (audioType, speakerRaw, shot, { project, characters, cast }) => {
  if (audioType === 'silent') return null;
  if (audioType === 'narration') return String(project.defaultNarratorVoice ?? '').trim() || null;
  const speaker = String(speakerRaw ?? '').trim();
  const first = shot.characterIds?.[0];
  const character = (speaker && characters.find(item => item.name === speaker || item.aliases?.includes(speaker)))
    || cast.get(typeof first === 'string' ? first : first?.characterId);
  return String(character?.voiceId ?? '').trim() || null;
};

async function optionalFile(file, read) {
  try {
    return await read(file);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code) || error instanceof SyntaxError) return null;
    throw error;
  }
}

export async function voicePreviewSource({ projectDir, slug, project, characters, storyboard }) {
  const cast = new Map(characters.map(character => [character.id, character]));
  const prefix = '/files/drama/' + slug + '/';
  const shots = await Promise.all(storyboard.shots.map(async (shot) => {
    const url = String(shot.keyframeUrl ?? '');
    let file = null;
    if (url.startsWith(prefix)) {
      try {
        file = path.resolve(projectDir, decodeURIComponent(url.slice(prefix.length).split(/[?#]/, 1)[0]));
      } catch (error) {
        if (!(error instanceof URIError)) throw error;
      }
    }
    const relative = file && path.relative(projectDir, file);
    const safePath = relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
    const image = safePath ? await optionalFile(file, item => stat(item, { bigint: true })) : null;
    const silent = shot.audioType === 'silent';
    const voice = resolveLineVoice(shot.audioType, shot.speaker, shot, { project, characters, cast });
    const lines = normalizeShotLines(shot.lines);
    const entry = [shot.id, shot.sceneId, shot.camera ?? null, shot.shotType ?? null, shot.audioType, shot.speaker ?? null,
      shot.dialogue, silent ? null : voice, url,
      image?.isFile() ? [Number(image.size), Number(image.mtimeNs / 1000000n)] : null];
    if (lines) {
      entry.push(lines.map(line => [
        line.audioType,
        line.speaker || null,
        line.dialogue,
        resolveLineVoice(line.audioType, line.speaker, shot, { project, characters, cast }),
      ]));
    }
    if (silent) entry.push(shot.durationSec);
    return entry;
  }));
  return { scenes: (storyboard.scenes ?? []).map(scene => scene.id), shots };
}

export async function getVoicePreview(options) {
  const { projectDir, slug, chapterId, storyboard } = options;
  const chapter = String(chapterId).padStart(3, '0');
  const directory = path.join(projectDir, 'media', VOICE_PREVIEW_DIRECTORY, chapter);
  const manifest = await optionalFile(path.join(directory, 'current.json'), async file => JSON.parse(await readFile(file, 'utf8')));
  if (!manifest || !Array.isArray(storyboard.shots)) return null;
  const source = await voicePreviewSource(options);

  let chapterPreview = null;
  if (/^[a-f0-9]{8,32}$/.test(manifest.revision) && Number.isFinite(manifest.durationSec) && manifest.durationSec > 0) {
    const name = 'chapter-' + chapter + '-full.mp4';
    const video = await optionalFile(path.join(directory, manifest.revision, name), stat);
    if (video?.isFile() && video.size) {
      const upToDate = JSON.stringify(source) === JSON.stringify(manifest.source);
      const { shotEnds, durationSec } = manifest;
      const hasShotEnds = upToDate && Array.isArray(shotEnds) && shotEnds.length === source.shots.length
        && shotEnds.every((end, index) => Number.isFinite(end) && end > (shotEnds[index - 1] ?? 0))
        && Math.abs(shotEnds.at(-1) - durationSec) < 0.002;
      chapterPreview = {
        videoUrl: '/files/drama/' + slug + '/media/' + VOICE_PREVIEW_DIRECTORY + '/' + chapter + '/' + manifest.revision + '/' + name,
        upToDate,
        durationSec,
        ...(hasShotEnds && { shotEnds }),
      };
    }
  }

  const scenePreviews = {};
  if (manifest.scenePreviews && typeof manifest.scenePreviews === 'object') {
    for (const [sceneId, entry] of Object.entries(manifest.scenePreviews)) {
      if (!entry || !/^[a-f0-9]{8,32}$/.test(entry.revision)
          || typeof entry.file !== 'string' || !/^[a-zA-Z0-9._-]+\.mp4$/.test(entry.file)
          || !Number.isFinite(entry.durationSec) || entry.durationSec <= 0) continue;
      const video = await optionalFile(path.join(directory, entry.revision, entry.file), stat);
      if (!video?.isFile() || !video.size) continue;
      const sceneSource = { scenes: [sceneId], shots: source.shots.filter(row => row[1] === sceneId) };
      scenePreviews[sceneId] = {
        videoUrl: '/files/drama/' + slug + '/media/' + VOICE_PREVIEW_DIRECTORY + '/' + chapter + '/' + entry.revision + '/' + entry.file,
        upToDate: sceneSource.shots.length > 0 && JSON.stringify(sceneSource) === JSON.stringify(entry.source),
        durationSec: entry.durationSec,
      };
    }
  }

  const hasScenes = Object.keys(scenePreviews).length > 0;
  if (!chapterPreview && !hasScenes) return null;
  if (!chapterPreview) {
    return { videoUrl: null, upToDate: false, durationSec: null, scenePreviews };
  }
  return hasScenes ? { ...chapterPreview, scenePreviews } : chapterPreview;
}
