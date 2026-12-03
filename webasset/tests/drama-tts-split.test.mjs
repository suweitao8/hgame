import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { alignSegmentsToLines, findQuietCut } from '../../.agents/skills/aistudio-drama-tts/scripts/split-batch-wav.mjs';

test('alignSegmentsToLines merges intra-line VAD fragments accurately into expected shots', () => {
  const lines = [
    { id: 'S01-01', expected: '上班族徐知远穿进修仙界，苦熬了五十年。' },
    { id: 'S01-01B', expected: '如今他孤零零躺在病床上，每天只念叨一句话。' },
    { id: 'S01-06', expected: '小女孩一走，屋里又只剩下他一个人。' },
  ];
  const asrSegments = [
    { start: 0.2, end: 2.1, text: '上班族徐知远穿进修仙界' },
    { start: 2.3, end: 3.6, text: '苦熬了五十年' },
    { start: 4.9, end: 8.2, text: '如今他孤零零躺在病床上每天只念叨一句话' },
    { start: 9.6, end: 10.8, text: '小女孩一走' },
    { start: 11.0, end: 12.6, text: '屋里又只剩下他一个人' },
  ];

  const res = alignSegmentsToLines(asrSegments, lines);
  assert.equal(res.ok, true);
  assert.equal(res.items.length, 3);
  assert.equal(res.items[0].start, 0.2);
  assert.equal(res.items[0].end, 3.6);
  assert.equal(res.items[0].segmentCount, 2);
  assert.equal(res.items[1].start, 4.9);
  assert.equal(res.items[1].end, 8.2);
  assert.equal(res.items[1].segmentCount, 1);
  assert.equal(res.items[2].start, 9.6);
  assert.equal(res.items[2].end, 12.6);
  assert.equal(res.items[2].segmentCount, 2);
  assert.ok(res.items.every((it) => it.ok && it.matchRatio >= 0.95));
});

test('alignSegmentsToLines flags missing or severely mismatched lines as ok=false', () => {
  const lines = [
    { id: 'S01-01', expected: '上班族徐知远穿进修仙界，苦熬了五十年。' },
    { id: 'S01-01B', expected: '如今他孤零零躺在病床上，每天只念叨一句话。' },
  ];
  const asrSegments = [
    { start: 0.2, end: 3.5, text: '上班族徐知远穿进修仙界苦熬了五十年' },
    { start: 4.8, end: 5.2, text: '如今' },
  ];

  const res = alignSegmentsToLines(asrSegments, lines);
  assert.equal(res.ok, false);
  assert.equal(res.items[0].ok, true);
  assert.equal(res.items[1].ok, false);
  assert.ok(res.items[1].matchRatio < 0.65);

  const tooFew = alignSegmentsToLines([asrSegments[0]], lines);
  assert.equal(tooFew.ok, false);
});

test('findQuietCut lands inside the quietest valley between two lines', () => {
  const sr = 16000;
  const totalSec = 2.0;
  const samples = new Float32Array(sr * totalSec);
  // 0.0–0.5s 和 1.5–2.0s 模拟高能量说话区；0.5–1.5s 间隙中 0.95–1.05s 为近静音谷底，其余为底噪
  for (let i = 0; i < samples.length; i++) {
    const t = i / sr;
    if (t < 0.5 || t > 1.5) samples[i] = 0.6 * Math.sin(2 * Math.PI * 220 * t);
    else if (t >= 0.94 && t <= 1.06) samples[i] = 0.001;
    else samples[i] = 0.08 * Math.sin(2 * Math.PI * 60 * t);
  }

  const cut = findQuietCut(samples, sr, 0.5, 1.5);
  assert.ok(cut >= 0.94 && cut <= 1.06, `expected cut in quiet valley [0.94, 1.06], got ${cut}`);
});

test('ffmpeg post-input seek (-i before -ss -t) preserves exact tail clip duration on 24kHz WAV', async (t) => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'hgame-wav-seek-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const src = path.join(tmp, 'src.wav');
  const tail = path.join(tmp, 'tail.wav');
  execFileSync('ffmpeg', [
    '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=24000:duration=10.5',
    '-c:a', 'pcm_s16le', src,
  ]);
  execFileSync('ffmpeg', [
    '-v', 'error', '-y', '-i', src, '-ss', '4.900', '-t', '5.600', '-c:a', 'pcm_s16le', tail,
  ]);
  const dur = Number(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', tail,
  ]).toString().trim());
  assert.ok(Math.abs(dur - 5.6) < 0.05, `expected ~5.6s, got ${dur}`);
});

test('alignSegmentsToLines handles 46 shots across ~120 VAD segments quickly and accurately', () => {
  const lines = [];
  const asrSegments = [];
  let cursor = 0.2;
  const verbs = ['出发', '停下', '转身', '观察', '寻找', '记录', '前进', '休息'];
  for (let i = 0; i < 46; i++) {
    const id = `S${String(i + 1).padStart(2, '0')}`;
    const p1 = `第${i + 1}号角色${verbs[i % verbs.length]}`;
    const p2 = `在雨雾山路第${i + 10}段继续前行`;
    const p3 = `终于看见远处山巅微光`;
    const full = i % 2 === 0 ? `${p1}，${p2}，${p3}。` : `${p1}，${p2}。`;
    lines.push({ id, expected: full });
    const parts = i % 2 === 0 ? [p1, p2, p3] : [p1, p2];
    for (const part of parts) {
      asrSegments.push({ start: Number(cursor.toFixed(2)), end: Number((cursor + 1.2).toFixed(2)), text: part });
      cursor += 1.4;
    }
    cursor += 0.6;
  }
  const t0 = Date.now();
  const res = alignSegmentsToLines(asrSegments, lines);
  const elapsedMs = Date.now() - t0;
  assert.equal(res.ok, true);
  assert.equal(res.items.length, 46);
  assert.ok(res.items.every((it) => it.ok && it.matchRatio === 1));
  assert.ok(elapsedMs < 2000, `expected fast DP alignment, took ${elapsedMs}ms`);
});
