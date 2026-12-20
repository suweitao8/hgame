import test from 'node:test';
import assert from 'node:assert/strict';
import { waveformPeaks } from '../public/js/waveform.mjs';

test('preview preserves quiet parts, transients and the final sample', () => {
  const pcm = new Float32Array([0, -.25, .5, 0, 0, 0, -1]);
  assert.deepEqual([...waveformPeaks(pcm, 2)], [-.25,.5,-1,0]);
  assert.deepEqual([...waveformPeaks(new Float32Array(0), 2)], [0,0,0,0]);
});
