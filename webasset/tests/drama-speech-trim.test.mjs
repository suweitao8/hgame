import test from 'node:test';
import assert from 'node:assert/strict';
import { planSpeechTrim, normalizeSpeechCheck } from '../lib/drama-speech-trim.mjs';
import { estimateSpeechSeconds, minimumShotSeconds, spokenCharCount, spokenText } from '../lib/drama-shot-timing.mjs';

test('planSpeechTrim cuts the silent head and tail around detected speech with small margins', () => {
  const check = { type: 'narration', duration: 9.009, speechStart: 0.89, speechEnd: 6.55 };
  assert.deepEqual(planSpeechTrim(check), { trim: true, start: 0.77, end: 6.85, reason: 'both' });
  // speech runs to the clip end: keep the end and only cut the head
  assert.deepEqual(planSpeechTrim({ ...check, duration: 9.01, speechEnd: 8.99 }), { trim: true, start: 0.77, end: 9.01, reason: 'head' });
  // speech starts at once: only the tail is cut
  assert.deepEqual(planSpeechTrim({ ...check, speechStart: 0 }), { trim: true, start: 0, end: 6.85, reason: 'tail' });
});

test('planSpeechTrim leaves clips alone when nothing can or should be cut', () => {
  const tight = { type: 'narration', duration: 6, speechStart: 0.02, speechEnd: 5.97 };
  const skipped = [
    tight,
    { type: 'silent', duration: 6 },
    { type: 'narration', duration: 6, speechStart: null, speechEnd: null },
    { type: 'narration', duration: 6, speechStart: 0.2, speechEnd: 0.25 },
  ].map((input) => planSpeechTrim(input));
  assert.deepEqual(skipped.map((plan) => plan.trim), [false, false, false, false]);
  assert.deepEqual(skipped.map((plan) => plan.reason), ['already-tight', 'silent', 'no-speech', 'too-short']);
});

test('planSpeechTrim honours custom margins and clamps to the clip', () => {
  const plan = planSpeechTrim({ type: 'dialogue', duration: 4, speechStart: 3.9, speechEnd: 3.95 }, { head: 1, tail: 5 });
  assert.deepEqual(plan, { trim: true, start: 2.9, end: 4, reason: 'head' });
});

test('normalizeSpeechCheck keeps known fields, coerces types and drops junk', () => {
  const value = normalizeSpeechCheck({
    start: '0.89', end: 6.55, duration: 9.009, status: 'pass', transcript: '一个普通上班族', expected: '一个普通上班族',
    substitutions: '2', deletions: -1, insertions: 1.6, repeat: 'x'.repeat(80),
    checkedAt: '2026-12-01T00:00:00.000Z', trimmed: 'yes', junk: 1,
  });
  assert.deepEqual(value, {
    start: 0.89, end: 6.55, duration: 9.009, status: 'pass', transcript: '一个普通上班族', expected: '一个普通上班族',
    substitutions: 2, deletions: 0, insertions: 2, repeat: 'x'.repeat(60),
    checkedAt: '2026-12-01T00:00:00.000Z', trimmed: false,
  });
  assert.equal(normalizeSpeechCheck(null), undefined);
  assert.equal(normalizeSpeechCheck('nope'), undefined);
  // raw checker output uses speechStart / speechEnd
  const raw = normalizeSpeechCheck({ speechStart: '0.89', speechEnd: 6.55, duration: 9.009, status: 'pass' });
  assert.deepEqual([raw.start, raw.end, raw.duration], [0.89, 6.55, 9.009]);
  const fallback = normalizeSpeechCheck({ status: 'bogus', checkedAt: 'yesterday' });
  assert.equal(fallback.status, 'review');
  assert.equal(fallback.checkedAt, '');
});

test('speech estimate is chars over rate plus pauses; the generation budget adds the safety pad', () => {
  const line = '一个普通上班族穿越到修仙界，苦熬了整整五十年，';
  assert.equal(spokenCharCount(line), 21);
  // one comma pause (trailing punctuation adds none)
  assert.equal(estimateSpeechSeconds(line, 'narration'), 21 / 3 + 0.18);
  assert.equal(estimateSpeechSeconds('再见。', 'dialogue'), 2 / 2.6);
  assert.equal(estimateSpeechSeconds('再见。', 'silent'), 0);
  // same budget as before the split: 21 chars + one comma pause -> 9s clip
  assert.equal(minimumShotSeconds(line, 'narration'), 9);
  assert.equal(minimumShotSeconds('再见。', 'dialogue'), 3);
});

test('spokenText matches the speech checker normalization so stale checks can be detected', () => {
  assert.equal(spokenText('咳啊！呼—啊！'), '咳啊呼啊');
  assert.equal(spokenText('「哎呀，头疼啊…。」「这、这是哪里啊…。」'), '哎呀头疼啊这这是哪里啊');
  assert.notEqual(spokenText('上班族徐恩贤穿进修仙界，苦熬了五十年。'), '一个普通上班族穿越到修仙界苦熬了整整五十年');
});
