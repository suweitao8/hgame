import test from 'node:test';
import assert from 'node:assert/strict';
import { prompts } from '../public/js/music-prompts.mjs';
test('instrumental cue sheet keeps existing IDs and separates proposed additions', () => {
  const current = prompts.filter(x => !x.proposed);
  assert.equal(current.filter(x=>x.kind==='bgm').length,53);
  assert.equal(current.filter(x=>x.kind==='stinger').length,10);
  assert.ok(prompts.filter(x=>x.proposed).length >= 20);
  assert.equal(new Set(prompts.map(x=>x.id)).size,prompts.length);
  assert.equal(new Set(prompts.map(x=>x.prompt)).size,prompts.length);
  for (const row of prompts) {
    assert.match(row.prompt,/instrumental only, no vocals/i);
    assert.ok(row.title && row.genre && row.key && row.bpm>=50 && row.bpm<=200,row.id);
    if(row.kind==='bgm') {
      assert.match(row.prompt,/loop/i);
      assert.ok(Math.abs(row.bars * 240 / row.bpm - row.seconds) < .06,row.id);
      assert.ok(row.seconds < 125,row.id);
    } else assert.match(row.prompt,/one-shot/i);
  }
});
