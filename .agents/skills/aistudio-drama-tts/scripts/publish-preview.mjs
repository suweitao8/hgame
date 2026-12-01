import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { VOICE_PREVIEW_DIRECTORY, voicePreviewSource } from '../../../../webasset/lib/drama-voice-preview.mjs';

const { values } = parseArgs({ options: {
  project: { type: 'string' }, chapter: { type: 'string' }, input: { type: 'string' },
} });

async function publish({ project, chapter, input }) {
  if (!project || !/^[1-9]\d{0,5}$/.test(chapter ?? '') || !input) {
    throw new Error('Usage: publish-preview.mjs --project <project dir> --chapter <n> --input <render output>');
  }
  const projectDir = path.resolve(project);
  const slug = path.basename(projectDir);
  const padded = chapter.padStart(3, '0');
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)) throw new Error('Invalid local project slug');
  const read = async (directory, name) => JSON.parse(await readFile(path.join(directory, name), 'utf8'));
  const [meta, characters, storyboard, evidence] = await Promise.all([
    read(projectDir, 'project.json'), read(projectDir, 'characters.json'),
    read(projectDir, 'storyboards/' + padded + '.json'), read(input, 'mix-evidence.json'),
  ]);
  const source = await voicePreviewSource({ projectDir, slug, project: meta, characters, storyboard });
  if (!source.shots.length || source.shots.some(row => !row[8])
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
