import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { alignSegmentsToLines, findQuietCut } from '../../.agents/skills/aistudio-drama-tts/scripts/split-batch-wav.mjs';
import { buildTasks, composeTtsStyle, resolveLineVoice } from '../../.agents/skills/aistudio-drama-tts/scripts/aistudio-tts.mjs';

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

test('buildTasks groups narration chapter-wide but keeps non-consecutive character dialogue separate', () => {
  const lines = [
    { id: 'S01-01', sceneId: 'SC01', type: 'narration', speaker: '旁白', voice: 'Charon', style: '沉稳', text: 'n1', dialogue: 'n1', out: 'S01-01.wav', skip: false },
    { id: 'S01-02', sceneId: 'SC01', type: 'dialogue', speaker: '徐知远', voice: 'Schedar', style: '垂暮虚弱', text: 'd1', dialogue: 'd1', out: 'S01-02.wav', skip: false },
    { id: 'S01-03', sceneId: 'SC01', type: 'dialogue', speaker: '朱家女儿', voice: 'Leda', style: '稚嫩关切', text: 'd2', dialogue: 'd2', out: 'S01-03.wav', skip: false },
    { id: 'S01-04', sceneId: 'SC01', type: 'dialogue', speaker: '徐知远', voice: 'Schedar', style: '垂暮温和', text: 'd3', dialogue: 'd3', out: 'S01-04.wav', skip: false },
    { id: 'S01-05', sceneId: 'SC01', type: 'dialogue', speaker: '朱家女儿', voice: 'Leda', style: '稚嫩鼓励', text: 'd4', dialogue: 'd4', out: 'S01-05.wav', skip: false },
    { id: 'S02-01', sceneId: 'SC02', type: 'narration', speaker: '旁白', voice: 'Charon', style: '沉稳', text: 'n2', dialogue: 'n2', out: 'S02-01.wav', skip: false },
    { id: 'S05-01', sceneId: 'SC05', type: 'dialogue', speaker: '徐知远', voice: 'Schedar', style: '惊醒呛咳', text: 'd5', dialogue: 'd5', out: 'S05-01.wav', skip: false },
    { id: 'S05-02', sceneId: 'SC05', type: 'dialogue', speaker: '徐知远', voice: 'Schedar', style: '惊疑低问', text: 'd6', dialogue: 'd6', out: 'S05-02.wav', skip: false },
    { id: 'S05-03', sceneId: 'SC05', type: 'dialogue', speaker: '金承岳', voice: 'Alnilam', style: '头痛呻吟', text: 'd7', dialogue: 'd7', out: 'S05-03.wav', skip: false },
    { id: 'S05-03B', sceneId: 'SC05', type: 'dialogue', speaker: '金承岳', voice: 'Alnilam', style: '头痛呻吟', text: 'd8', dialogue: 'd8', out: 'S05-03B.wav', skip: false },
  ];

  const tasks = buildTasks(lines, { grouped: true, byVoice: true, maxGroup: Infinity });
  const narrationGroup = tasks.find((t) => t.isGroup && t.type === 'narration');
  assert.ok(narrationGroup, 'narration should be grouped across scenes');
  assert.deepEqual(narrationGroup.children.map((c) => c.id), ['S01-01', 'S02-01']);

  const dialogueTasks = tasks.filter((t) => t.type !== 'narration');
  assert.deepEqual(
    dialogueTasks.map((t) => (t.isGroup ? t.children.map((c) => c.id) : [t.id])),
    [['S01-02'], ['S01-03'], ['S01-04'], ['S01-05'], ['S05-01'], ['S05-02'], ['S05-03', 'S05-03B']],
  );
});

test('resolveLineVoice and composeTtsStyle prefer shot/override emotional styles for dialogue', () => {
  const project = { defaultNarratorVoice: 'Charon', narratorVoiceStyle: '解说基线' };
  const characters = [{ id: 'CHAR_01', name: '徐知远', voiceId: 'Schedar', voiceStyle: '通用角色风格' }];
  const resolved = resolveLineVoice(
    { id: 'S01-02', audioType: 'dialogue', speaker: '徐知远' },
    { project, characters, styleOverrides: { 'S01-02': '垂暮极度虚弱沙哑' } },
  );
  assert.equal(resolved.voice, 'Schedar');
  assert.equal(resolved.style, '垂暮极度虚弱沙哑');
  const fullStyle = composeTtsStyle({ type: 'dialogue', style: resolved.style });
  assert.ok(!fullStyle.includes('不要加多余的语气词'));
  assert.ok(fullStyle.includes('垂暮极度虚弱沙哑'));
});

test('buildTasks merges consecutive lines within the same shot even when grouped=false', () => {
  const sameShotLines = [
    { id: 'S05-01#1', shotId: 'S05-01', sceneId: 'SC05', type: 'dialogue', speaker: '徐知远', voice: 'Schedar', style: '先呛咳后低语', text: '<cough>咳啊！<breath>呼——啊！<breath>', dialogue: '咳啊！呼—啊！', out: 'S05-01_L1.wav', skip: false },
    { id: 'S05-01#2', shotId: 'S05-01', sceneId: 'SC05', type: 'dialogue', speaker: '徐知远', voice: 'Schedar', style: '先呛咳后低语', text: '活着？', dialogue: '活…着？', out: 'S05-01_L2.wav', skip: false },
  ];
  const tasks = buildTasks(sameShotLines, { grouped: false });
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].isGroup, true);
  assert.equal(tasks[0].text, '<cough>咳啊！<breath>呼——啊！<breath>\n<long pause>\n活着？');
});

test('alignSegmentsToLines cuts at the <long pause> gap and anchors non-verbal cough/breath lines via spoken neighbors', () => {
  const lines = [
    { id: 'S05-01#1', expected: '咳啊！呼—啊！', ttsText: '<cough>咳啊！<breath>呼——啊！<breath>' },
    { id: 'S05-01#2', expected: '活…着？', ttsText: '活着？' },
  ];
  const asrSegments = [
    { start: 0.15, end: 2.30, text: '' },
    { start: 2.55, end: 5.90, text: '啊' },
    { start: 6.85, end: 8.10, text: '活着' },
  ];
  const res = alignSegmentsToLines(asrSegments, lines);
  assert.equal(res.ok, true);
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].start, 0.15);
  assert.equal(res.items[0].end, 5.90);
  assert.equal(res.items[0].nonVerbal, true);
  assert.equal(res.items[1].start, 6.85);
  assert.equal(res.items[1].end, 8.10);
  assert.equal(res.items[1].ok, true);
});
