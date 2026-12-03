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
  const shot = { id: 'S01-01', sceneId: 'SC01', shotType: '中景', camera: '固定', dialogue: '原文。', audioType: 'narration',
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
  const matchingSource = { scenes: ['SC01'], shots: [['S01-01', 'SC01', '固定', '中景', 'narration', '旁白', '原文。', 'Charon', shot.keyframeUrl,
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
  const group = { startIndex: 0, shots: [shot] };
  const currentWithRange = (await board()).voicePreview;
  const probe = (url, options) => fetch(origin + url, options);
  assert.deepEqual(await sceneState.sceneVoicePlayback(currentWithRange, group, probe),
    { src: currentWithRange.videoUrl, range: { start: 0, end: 2 } });
  await writeFile(path.join(tts, 'aabbccdd', 'voice-run-001-1.mp4'), 'published scene clip');
  const clip = await sceneState.sceneVoicePlayback(currentWithRange, group, probe);
  assert.deepEqual(clip, { src: '/files/drama/sample/media/tts-preview/001/aabbccdd/voice-run-001-1.mp4' });
  assert.equal(await (await fetch(origin + clip.src)).text(), 'published scene clip');
  shot.dialogue = '改过的台词。';
  await saveStoryboard();
  assert.equal((await board()).voicePreview?.upToDate, false);
  shot.dialogue = '原文。';
  shot.shotType = '全景';
  await saveStoryboard();
  assert.equal((await board()).voicePreview?.upToDate, false, 'a wider shot changes the minimum hold');
});

test('scene row voice preview uses the exact contiguous group, including groups inside a narrative scene', () => {
  const preview = { upToDate: true, videoUrl: '/preview.mp4', shotEnds: [2, 5, 7, 9] };
  const middle = { startIndex: 1, shots: [{ id: 'B' }, { id: 'C' }] };
  assert.deepEqual(sceneState.sceneVoiceRange(preview, middle), { start: 2, end: 7 });
  assert.deepEqual(sceneState.sceneVoiceRange(preview, { startIndex: 0, shots: [{ id: 'A' }] }), { start: 0, end: 2 });
  assert.equal(sceneState.sceneVoiceRange({ ...preview, upToDate: false }, middle), null);
  assert.equal(sceneState.sceneVoiceRange({ ...preview, shotEnds: [2] }, middle), null);
});

test('scene row selects the clip for its exact shot range and falls back on a missing or regrouped clip', async () => {
  const preview = { upToDate: true, videoUrl: '/preview/chapter.mp4', shotEnds: [2, 5, 7, 9] };
  const middle = { startIndex: 1, shots: [{ id: 'B' }, { id: 'C' }] };
  const probe = (src, { method }) => {
    assert.equal(method, 'HEAD');
    return new Response(null, { status: src === '/preview/voice-run-002-2.mp4' ? 200 : 404,
      headers: { 'content-type': 'video/mp4' } });
  };
  assert.deepEqual(await sceneState.sceneVoicePlayback(preview, middle, probe), { src: '/preview/voice-run-002-2.mp4' });
  assert.deepEqual(await sceneState.sceneVoicePlayback(preview, { ...middle, shots: middle.shots.slice(0, 1) }, probe),
    { src: '/preview/chapter.mp4', range: { start: 2, end: 5 } });
  assert.equal(await sceneState.sceneVoicePlayback({ ...preview, upToDate: false }, middle, probe), null);
});

test('legacy scene range seeks into its final frame and preserves short ranges', () => {
  assert.equal(sceneState.voiceRangeSeekTime({ start: 0, end: 38 }, 1), 38 - 0.04);
  assert.equal(sceneState.voiceRangeSeekTime({ start: 4, end: 8 }, 0.5), 6);
  assert.equal(sceneState.voiceRangeSeekTime({ start: 0, end: 0.02 }, 1), 0.01);
});

test('multi-line shots preserve lines over 10s in comic mode and track line edits in voicePreviewSource', async (t) => {
  const dramaRoot = await mkdtemp(path.join(os.tmpdir(), 'hgame-multiline-shot-'));
  t.after(() => rm(dramaRoot, { recursive: true, force: true }));
  const sample = path.join(dramaRoot, 'sample');
  const media = path.join(sample, 'media');
  await mkdir(path.join(sample, 'storyboards'), { recursive: true });
  await mkdir(media, { recursive: true });
  await writeFile(path.join(sample, 'project.json'), JSON.stringify({ defaultNarratorVoice: 'Charon' }));
  await writeFile(path.join(sample, 'chapters.json'), JSON.stringify([{ chapter_id: 1 }]));
  await writeFile(path.join(media, 'frame.png'), 'test image');
  const server = createServer(createDramaHandler({ dramaRoot }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const line1 = '第一句旁白内容稍微长一点足够触发超过十秒。';
  const line2 = '第二句旁白紧接着切换字幕与音频。';
  const payload = {
    chapterId: 1,
    scenes: [{ id: 'SC01', title: '第1场' }],
    shots: [{
      id: 'S01-01',
      sceneId: 'SC01',
      shotType: '全景',
      camera: '缓推',
      durationSec: 16,
      audioType: 'narration',
      speaker: '旁白',
      dialogue: `${line1} ${line2}`,
      lines: [
        { audioType: 'narration', speaker: '旁白', dialogue: line1 },
        { audioType: 'narration', speaker: '旁白', dialogue: line2 },
      ],
      keyframeUrl: '/files/drama/sample/media/frame.png',
    }],
  };
  const putRes = await fetch(origin + '/api/drama/projects/sample/storyboards/1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.equal(putRes.status, 200);
  const saved = await putRes.json();
  assert.equal(saved.shots[0].lines.length, 2);
  assert.equal(saved.shots[0].durationSec, 16);

  const tts = path.join(media, 'tts-preview', '001');
  await mkdir(path.join(tts, '11223344'), { recursive: true });
  const image = await stat(path.join(media, 'frame.png'), { bigint: true });
  const source = {
    scenes: ['SC01'],
    shots: [[
      'S01-01', 'SC01', '缓推', '全景', 'narration', '旁白', `${line1} ${line2}`, 'Charon',
      '/files/drama/sample/media/frame.png', [Number(image.size), Number(image.mtimeNs / 1000000n)],
      [['narration', '旁白', line1, 'Charon'], ['narration', '旁白', line2, 'Charon']],
    ]],
  };
  await writeFile(path.join(tts, 'current.json'), JSON.stringify({ revision: '11223344', source, durationSec: 16 }));
  await writeFile(path.join(tts, '11223344', 'chapter-001-full.mp4'), 'video');
  const board1 = await (await fetch(origin + '/api/drama/projects/sample/storyboards/1')).json();
  assert.equal(board1.voicePreview?.upToDate, true);

  payload.shots[0].lines[1].dialogue = '第二句改词了。';
  await fetch(origin + '/api/drama/projects/sample/storyboards/1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const board2 = await (await fetch(origin + '/api/drama/projects/sample/storyboards/1')).json();
  assert.equal(board2.voicePreview?.upToDate, false);
});
