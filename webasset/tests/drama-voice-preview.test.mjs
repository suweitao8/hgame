import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDramaHandler } from '../lib/drama-server.mjs';
import * as sceneState from '../public/js/hgame-drama-scene-state.mjs';

test('storyboard exposes the current published TTS preview while legacy speech files stay unavailable', async (t) => {
  const dramaRoot = await mkdtemp(path.join(os.tmpdir(), 'hgame-retired-voice-'));
  t.after(() => rm(dramaRoot, { recursive: true, force: true }));
  const media = path.join(dramaRoot, 'sample', 'media');
  const storyboardDir = path.join(dramaRoot, 'sample', 'storyboards');
  await mkdir(storyboardDir, { recursive: true });
  await writeFile(path.join(dramaRoot, 'sample', 'project.json'), JSON.stringify({ defaultNarratorVoice: 'Charon' }));
  await writeFile(path.join(dramaRoot, 'sample', 'chapters.json'), JSON.stringify([{ chapter_id: 1 }]));
  const shot = { id: 'S01-01', sceneId: 'SC01', camera: '固定', dialogue: '原文。', audioType: 'narration',
    speaker: '旁白', keyframeUrl: '/files/drama/sample/media/frame.png' };
  const storyboardFile = path.join(storyboardDir, '001.json');
  const saveStoryboard = () => writeFile(storyboardFile, JSON.stringify({ scenes: [{ id: 'SC01' }], shots: [shot] }));
  await saveStoryboard();
  await mkdir(path.join(media, 'voice-preview'), { recursive: true });
  await mkdir(path.join(media, 'speech'));
  await writeFile(path.join(media, 'voice-preview', 'chapter.mp4'), 'retired video with synthetic speech');
  await writeFile(path.join(media, 'speech', 'voice.wav'), 'retired synthetic speech');
  await writeFile(path.join(media, 'shot.mp4'), 'video with its own audio');
  const server = createServer(createDramaHandler({ dramaRoot }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const base = origin + '/files/drama/sample/media/';
  for (const file of ['voice-preview/chapter.mp4', '%76oice-preview/chapter.mp4', 'speech/voice.wav']) {
    const response = await fetch(base + file);
    assert.equal(response.status, 404, file);
  }
  const video = await fetch(base + 'shot.mp4');
  assert.equal(video.status, 200);
  assert.equal(await video.text(), 'video with its own audio');
  const board = async () => {
    const response = await fetch(origin + '/api/drama/projects/sample/storyboards/1');
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.equal((await board()).voicePreview, undefined);
  await writeFile(path.join(media, 'frame.png'), 'test image');
  const tts = path.join(media, 'tts-preview', '001');
  await mkdir(path.join(tts, 'aabbccdd'), { recursive: true });
  const image = await stat(path.join(media, 'frame.png'), { bigint: true });
  const matchingSource = { scenes: ['SC01'], shots: [['S01-01', 'SC01', '固定', 'narration', '旁白', '原文。', 'Charon', shot.keyframeUrl,
    [Number(image.size), Number(image.mtimeNs / 1000000n)]]] };
  await writeFile(path.join(tts, 'current.json'), JSON.stringify({ revision: 'aabbccdd', source: matchingSource, durationSec: 2 }));
  await writeFile(path.join(tts, 'aabbccdd', 'chapter-001-full.mp4'), 'published TTS render');
  const current = (await board()).voicePreview;
  assert.equal(current?.upToDate, true);
  assert.equal(await (await fetch(origin + current.videoUrl)).text(), 'published TTS render');
  const published = (shotEnds) => writeFile(path.join(tts, 'current.json'),
    JSON.stringify({ revision: 'aabbccdd', source: matchingSource, durationSec: 2, shotEnds }));
  await published([1]);
  assert.equal((await board()).voicePreview.shotEnds, undefined);
  await published([2]);
  assert.deepEqual((await board()).voicePreview.shotEnds, [2]);
  shot.dialogue = '改过的台词。';
  await saveStoryboard();
  assert.equal((await board()).voicePreview?.upToDate, false);
});

test('scene row voice preview uses the exact contiguous group, including groups inside a narrative scene', () => {
  const preview = { upToDate: true, videoUrl: '/preview.mp4', shotEnds: [2, 5, 7, 9] };
  const middle = { startIndex: 1, shots: [{ id: 'B' }, { id: 'C' }] };
  assert.deepEqual(sceneState.sceneVoiceRange(preview, middle), { start: 2, end: 7 });
  assert.deepEqual(sceneState.sceneVoiceRange(preview, { startIndex: 0, shots: [{ id: 'A' }] }), { start: 0, end: 2 });
  assert.equal(sceneState.sceneVoiceRange({ ...preview, upToDate: false }, middle), null);
  assert.equal(sceneState.sceneVoiceRange({ ...preview, shotEnds: [2] }, middle), null);
});
