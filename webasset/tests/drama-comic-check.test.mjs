import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, stat, utimes } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkChapterComic, renderComicPairSheet } from '../lib/drama-comic-check.mjs';

function makeGradientPng(file, expr) {
  execFileSync('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi',
    '-i', `nullsrc=s=64x36,format=gray,geq=lum='${expr}'`,
    '-frames:v', '1', file,
  ]);
}

test('checkChapterComic flags MISSING, STALE, NOWM, TYPE accurately and exposes layout reference score', async (t) => {
  const projectDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-comic-check-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const media = path.join(projectDir, 'media');
  await mkdir(media, { recursive: true });

  const baseGrad = path.join(media, 'grad-left.png');
  const flippedGrad = path.join(media, 'grad-right.png');
  const olderKf = path.join(media, 'kf-old.png');
  const newerWm = path.join(media, 'wm-new.png');
  makeGradientPng(baseGrad, 'clip(255*(1-X/W),0,255)');
  makeGradientPng(flippedGrad, 'clip(255*(X/W),0,255)');
  makeGradientPng(olderKf, 'clip(255*(1-X/W),0,255)');
  makeGradientPng(newerWm, 'clip(255*(1-X/W),0,255)');

  const past = new Date('2026-12-01T00:00:00Z');
  const future = new Date('2026-12-02T00:00:00Z');
  await utimes(baseGrad, past, past);
  await utimes(flippedGrad, past, past);
  await utimes(olderKf, past, past);
  await utimes(newerWm, future, future);

  const url = (name) => `/files/drama/sample/media/${name}`;
  const storyboard = {
    shots: [
      { id: 'S01-01', shotType: '中景', characterIds: ['CHAR_01'], keyframeUrl: url('grad-left.png'), whiteModelUrl: url('grad-left.png') },
      { id: 'S01-02', shotType: '特写', characterIds: [], keyframeUrl: url('grad-left.png') },
      { id: 'S01-03', shotType: '全景', characterIds: [], whiteModelUrl: url('grad-left.png') },
      { id: 'S01-04', shotType: '全景', characterIds: ['CHAR_01'], keyframeUrl: url('kf-old.png'), whiteModelUrl: url('wm-new.png') },
      { id: 'S01-05', shotType: '全景', characterIds: ['CHAR_01'], keyframeUrl: url('grad-right.png'), whiteModelUrl: url('grad-left.png') },
    ],
  };

  const rows = checkChapterComic({ projectDir, storyboard });
  const codes = (i) => rows[i].issues.map((issue) => issue.code);

  assert.deepEqual(codes(0), []);
  assert.ok(rows[0].layout > 0.95);
  assert.deepEqual(codes(1), ['NOWM', 'TYPE']);
  assert.deepEqual(codes(2), ['MISSING']);
  assert.deepEqual(codes(3), ['STALE']);
  assert.deepEqual(codes(4), []);
  assert.ok(rows[4].layout < 0);
});

test('renderComicPairSheet writes a non-empty side-by-side white-model/keyframe sheet', async (t) => {
  const projectDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-comic-sheet-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const media = path.join(projectDir, 'media');
  await mkdir(media, { recursive: true });

  const wm1 = path.join(media, 'wm1.png');
  const kf1 = path.join(media, 'kf1.png');
  const wm2 = path.join(media, 'wm2.png');
  const kf2 = path.join(media, 'kf2.png');
  makeGradientPng(wm1, 'clip(255*(1-X/W),0,255)');
  makeGradientPng(kf1, 'clip(255*(X/W),0,255)');
  makeGradientPng(wm2, 'clip(255*(Y/H),0,255)');
  makeGradientPng(kf2, 'clip(255*(1-Y/H),0,255)');

  const url = (name) => `/files/drama/sample/media/${name}`;
  const out = path.join(projectDir, 'out', 'pairs.jpg');
  const files = renderComicPairSheet({
    projectDir,
    storyboard: {
      shots: [
        { id: 'S01-01', whiteModelUrl: url('wm1.png'), keyframeUrl: url('kf1.png') },
        { id: 'S01-02', whiteModelUrl: url('wm2.png'), keyframeUrl: url('kf2.png') },
      ],
    },
    out,
  });

  assert.deepEqual(files, [out]);
  const info = await stat(out);
  assert.ok(info.size > 0);
});
