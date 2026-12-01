import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { createDramaHandler } from '../lib/drama-server.mjs';

test('retired standalone voice previews cannot be loaded, while embedded video remains available', async (t) => {
  const dramaRoot = await mkdtemp(path.join(os.tmpdir(), 'hgame-retired-voice-'));
  t.after(() => rm(dramaRoot, { recursive: true, force: true }));
  const media = path.join(dramaRoot, 'sample', 'media');
  await mkdir(path.join(media, 'voice-preview'), { recursive: true });
  await mkdir(path.join(media, 'speech'));
  await writeFile(path.join(media, 'voice-preview', 'chapter.mp4'), 'retired video with synthetic speech');
  await writeFile(path.join(media, 'speech', 'voice.wav'), 'retired synthetic speech');
  await writeFile(path.join(media, 'shot.mp4'), 'video with its own audio');
  const server = createServer(createDramaHandler({ dramaRoot }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/files/drama/sample/media/';
  for (const file of ['voice-preview/chapter.mp4', '%76oice-preview/chapter.mp4', 'speech/voice.wav']) {
    const response = await fetch(base + file);
    assert.equal(response.status, 404, file);
  }
  const video = await fetch(base + 'shot.mp4');
  assert.equal(video.status, 200);
  assert.equal(await video.text(), 'video with its own audio');
});
