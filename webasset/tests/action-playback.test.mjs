import test from 'node:test';
import assert from 'node:assert/strict';
import {clipLabels} from '../public/js/action-playback.mjs';

test('GLB clips use short names in file order without a sequence table', () => {
  const clips = [{name:'run'}, {name:'A'}, {name:'B'}, {name:'idle'}];
  const definitions = [{}, {extras:{clip:'a'}}, {extras:{clip:'b'}}];
  assert.deepEqual(clipLabels(clips, definitions, [
    {id:'b',label:'连续攻击第三式'}, {id:'a',label:'待机 · 共 40 张'}
  ]), ['前跑','待机','连续攻击第','待机']);
  assert.deepEqual(clipLabels([{name:'格挡共 8 张'}]),['格挡']);
});
