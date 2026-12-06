import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { VOICE_PREVIEW_DIRECTORY, voicePreviewSource } from '../../../../webasset/lib/drama-voice-preview.mjs';

import { groupDramaShotsByScene, voiceRunFilename } from '../../../../webasset/public/js/hgame-drama-scene-state.mjs';

const run = promisify(execFile);
const ffmpeg = process.env.HGAME_FFMPEG || 'ffmpeg';
const ffprobe = process.env.HGAME_FFPROBE || 'ffprobe';

async function cutVoiceRun(input, output, start, duration, frames) {
  // Accurate input seeking decodes from the preceding keyframe. The output has its own timeline.
  await run(ffmpeg, ['-nostdin', '-v', 'error', '-ss', start.toFixed(6), '-i', input, '-t', duration.toFixed(6),
    '-map', '0:v:0', '-map', '0:a:0', '-frames:v', String(frames), '-c:v', 'libx264', '-preset', 'veryfast',
    '-crf', '19', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output], { windowsHide: true });
  const { stdout } = await run(ffprobe, ['-v', 'error', '-select_streams', 'v:0',
    '-show_entries', 'stream=nb_frames,duration', '-of', 'json', output], { windowsHide: true });
  const [stream] = JSON.parse(stdout).streams;
  if (Number(stream?.nb_frames) !== frames || Math.abs(Number(stream?.duration) - duration) > 0.002) {
    throw new Error('Scene voice preview does not match its shot range: ' + path.basename(output));
  }
}

const { values } = parseArgs({ options: {
  project: { type: 'string' }, chapter: { type: 'string' }, input: { type: 'string' }, scene: { type: 'string' },
} });

async function publish({ project, chapter, input, scene }) {
  if (!project || !/^[1-9]\d{0,5}$/.test(chapter ?? '') || !input) {
    throw new Error('Usage: publish-preview.mjs --project <project dir> --chapter <n> --input <render output> [--scene <SC01>]');
  }
  const projectDir = path.resolve(project);
  const slug = path.basename(projectDir);
  const padded = chapter.padStart(3, '0');
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) throw new Error('Invalid local project slug');
  const read = async (directory, name) => JSON.parse(await readFile(path.join(directory, name), 'utf8'));
  const [meta, characters, storyboard, evidence, scenes] = await Promise.all([
    read(projectDir, 'project.json'), read(projectDir, 'characters.json'),
    read(projectDir, 'storyboards/' + padded + '.json'), read(input, 'mix-evidence.json'),
    read(projectDir, 'scenes.json').catch(error => { if (error.code === 'ENOENT') return []; throw error; }),
  ]);
  const source = await voicePreviewSource({ projectDir, slug, project: meta, characters, storyboard });

  if (scene) {
    const sceneId = String(scene).trim();
    const sceneSource = { scenes: [sceneId], shots: source.shots.filter(row => row[1] === sceneId) };
    if (!sceneSource.shots.length || sceneSource.shots.some(row => !row[9])
        || JSON.stringify(sceneSource) !== JSON.stringify(evidence.source)) {
      throw new Error('Scene preview is missing input evidence or its storyboard changed. Render ' + sceneId + ' first.');
    }
    const sceneEvidence = evidence.scenes?.[sceneId];
    if (!sceneEvidence?.file || !/^[a-zA-Z0-9._-]+\.mp4$/.test(sceneEvidence.file)
        || !Number.isFinite(sceneEvidence.seconds) || sceneEvidence.seconds <= 0
        || sceneEvidence.shots?.join() !== sceneSource.shots.map(shot => shot[0]).join()) {
      throw new Error('A verified scene render is required for ' + sceneId);
    }
    const info = await stat(path.join(input, sceneEvidence.file));
    if (!info.isFile() || !info.size) throw new Error('Missing preview file ' + sceneEvidence.file);
    const revision = randomBytes(8).toString('hex');
    const previewRoot = path.join(projectDir, 'media', VOICE_PREVIEW_DIRECTORY, padded);
    const directory = path.join(previewRoot, revision);
    await mkdir(directory, { recursive: true });
    await copyFile(path.join(input, sceneEvidence.file), path.join(directory, sceneEvidence.file));
    const currentPath = path.join(previewRoot, 'current.json');
    const existing = await readFile(currentPath, 'utf8').then(JSON.parse).catch(() => ({}));
    const nextManifest = {
      ...(existing && typeof existing === 'object' ? existing : {}),
      scenePreviews: {
        ...(existing?.scenePreviews && typeof existing.scenePreviews === 'object' ? existing.scenePreviews : {}),
        [sceneId]: {
          revision,
          file: sceneEvidence.file,
          durationSec: sceneEvidence.seconds,
          source: sceneSource,
        },
      },
    };
    const temp = path.join(directory, 'current.json');
    await writeFile(temp, JSON.stringify(nextManifest), { flag: 'wx' });
    await rename(temp, currentPath);
    return {
      revision,
      scene: sceneId,
      shots: sceneSource.shots.length,
      videoUrl: '/files/drama/' + slug + '/media/' + VOICE_PREVIEW_DIRECTORY + '/' + padded + '/' + revision + '/' + sceneEvidence.file,
    };
  }

  if (!source.shots.length || source.shots.some(row => !row[9])
      || JSON.stringify(source) !== JSON.stringify(evidence.source)) {
    throw new Error('Preview is missing input evidence or its storyboard changed. Render the current chapter first.');
  }
  const name = 'chapter-' + padded + '-full.mp4';
  if (evidence.chapter?.file !== name || !Number.isFinite(evidence.chapter.seconds) || evidence.chapter.seconds <= 0
      || evidence.chapter.shots?.join() !== source.shots.map(shot => shot[0]).join()) {
    throw new Error('A verified full chapter render is required.');
  }
  const tracks = evidence.tracks;
  if (!Array.isArray(tracks) || tracks.length !== source.shots.length
      || !tracks.every((track, index) => track.id === source.shots[index][0]
        && Number.isSafeInteger(track.frames) && track.frames > 0)
      || tracks.reduce((total, track) => total + track.frames, 0) !== evidence.chapter.frames) {
    throw new Error('The chapter render is missing verified shot durations.');
  }
  const secondsPerFrame = evidence.chapter.seconds / evidence.chapter.frames;
  let endFrame = 0;
  const shotEnds = tracks.map(track => (endFrame += track.frames) * secondsPerFrame);
  const sceneFiles = source.scenes.map((id, index) => {
    const file = 'scene-' + String(index + 1).padStart(2, '0') + '.mp4';
    if (evidence.scenes?.[id]?.file !== file) throw new Error('Missing verified preview for ' + id);
    return file;
  });
  const names = [name, ...sceneFiles];
  for (const file of names) {
    const info = await stat(path.join(input, file));
    if (!info.isFile() || !info.size) throw new Error('Missing preview file ' + file);
  }
  const revision = randomBytes(8).toString('hex');
  const directory = path.join(projectDir, 'media', VOICE_PREVIEW_DIRECTORY, padded, revision);
  await mkdir(directory, { recursive: true });
  await Promise.all(names.map(file => copyFile(path.join(input, file), path.join(directory, file))));
  const groups = groupDramaShotsByScene(storyboard, scenes);
  for (const { startIndex, shots } of groups) {
    const start = shotEnds[startIndex - 1] ?? 0;
    const duration = shotEnds[startIndex + shots.length - 1] - start;
    const frames = tracks.slice(startIndex, startIndex + shots.length).reduce((total, track) => total + track.frames, 0);
    await cutVoiceRun(path.join(input, name), path.join(directory, voiceRunFilename(startIndex, shots.length)), start, duration, frames);
  }
  const currentSource = await voicePreviewSource({ projectDir, slug, project: await read(projectDir, 'project.json'),
    characters: await read(projectDir, 'characters.json'), storyboard: await read(projectDir, 'storyboards/' + padded + '.json') });
  if (JSON.stringify(source) !== JSON.stringify(currentSource)) throw new Error('Storyboard changed during publication');
  const temp = path.join(directory, 'current.json');
  await writeFile(temp, JSON.stringify({ revision, source, durationSec: evidence.chapter.seconds, shotEnds }), { flag: 'wx' });
  await rename(temp, path.join(directory, '..', 'current.json'));
  return { revision, shots: source.shots.length, scenes: sceneFiles.length,
    videoUrl: '/files/drama/' + slug + '/media/' + VOICE_PREVIEW_DIRECTORY + '/' + padded + '/' + revision + '/' + name };
}

try {
  process.stdout.write(JSON.stringify(await publish(values)) + '\n');
} catch (error) {
  process.stderr.write(error.message + '\n');
  process.exitCode = 1;
}
