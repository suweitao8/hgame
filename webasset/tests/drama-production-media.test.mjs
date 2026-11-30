import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { getShotVideoStatus } from '../lib/drama-production-media.mjs';
import { mergeChapterShots } from '../lib/drama-scene-merge.mjs';

test('keeps the existing per-shot script status', () => {
  const shot = { id: 'S01-01', dialogue: '天亮了。', audioType: 'narration', videoUrl: '/files/drama/demo/media/a.mp4',
    speechCheck: { expected: '天亮了', status: 'pass' } };
  assert.equal(getShotVideoStatus(shot), 'pass');
  assert.equal(getShotVideoStatus({ ...shot, dialogue: '太阳升起来了。' }), 'stale');
});

test('chapter preview joins existing clips across scenes in board order and skips only missing shots', async (t) => {
  const projectDir = await mkdtemp(path.join(os.tmpdir(), 'drama-chapter-preview-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const media = path.join(projectDir, 'media');
  await mkdir(media);
  for (const [name, size] of [['a', '160x90'], ['b', '320x180']]) {
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', `color=red:s=${size}:r=24`,
      '-t', '1', '-c:v', 'libx264', path.join(media, name + '.mp4')]);
  }
  const params = { projectDir, slug: 'demo', chapterId: 1, storyboard: { shots: [
    { id: 'S02-01', sceneId: 'SC02', videoUrl: '/files/drama/demo/media/a.mp4' },
    { id: 'S02-02', sceneId: 'SC02' },
    { id: 'S01-01', sceneId: 'SC01', videoUrl: '/files/drama/demo/media/b.mp4' },
  ] } };
  const result = await mergeChapterShots(params);
  assert.deepEqual(result.shotIds, ['S02-01', 'S01-01']);
  assert.deepEqual(result.missingShotIds, ['S02-02']);
  assert.match(result.videoUrl, /\/chapter-001\.mp4$/u);
  assert.ok(Math.abs(result.durationSec - 2) < 0.1);
  assert.equal((await mergeChapterShots(params)).reused, true);
});
