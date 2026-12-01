import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { getVoicePreview, voicePreviewSource } from '../lib/drama-voice-preview.mjs';

test('voice preview is current only for the storyboard, voice bindings and images it used', async (t) => {
  const projectDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-voice-preview-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const media = path.join(projectDir, 'media');
  const parent = path.join(media, 'voice-preview', '001');
  await mkdir(path.join(parent, 'aabbccdd'), { recursive: true });
  const image = path.join(media, 'frame.png');
  await writeFile(image, 'first frame');
  const shot = { id: 'S01-01', sceneId: 'SC01', camera: '固定', dialogue: '台词。',
    audioType: 'narration', speaker: '旁白', keyframeUrl: '/files/drama/sample/media/frame.png' };
  const options = { projectDir, slug: 'sample', chapterId: 1, project: { defaultNarratorVoice: 'Charon' },
    characters: [], storyboard: { scenes: [{ id: 'SC01' }], shots: [shot] } };
  assert.equal(await getVoicePreview(options), null);

  const manifest = { revision: 'aabbccdd', source: await voicePreviewSource(options), durationSec: 2.3 };
  await writeFile(path.join(parent, 'current.json'), JSON.stringify(manifest));
  assert.equal(await getVoicePreview(options), null);
  await writeFile(path.join(parent, 'aabbccdd', 'chapter-001-full.mp4'), 'sample');
  const current = await getVoicePreview(options);
  assert.equal(current.upToDate, true);
  assert.equal(current.videoUrl, '/files/drama/sample/media/voice-preview/001/aabbccdd/chapter-001-full.mp4');
  shot.videoUrl = '/files/drama/sample/media/formal-video.mp4';
  assert.equal((await getVoicePreview(options)).upToDate, true);
  shot.dialogue = '新台词。';
  assert.equal((await getVoicePreview(options)).upToDate, false);
  shot.dialogue = '台词。';
  options.project.defaultNarratorVoice = 'Orus';
  assert.equal((await getVoicePreview(options)).upToDate, false);
  options.project.defaultNarratorVoice = 'Charon';
  await writeFile(image, 'new frame version');
  assert.equal((await getVoicePreview(options)).upToDate, false);
  await writeFile(path.join(parent, 'current.json'), JSON.stringify({ ...manifest, revision: '../../other' }));
  assert.equal(await getVoicePreview(options), null);
});
