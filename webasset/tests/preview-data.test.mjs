import test from 'node:test';
import assert from 'node:assert/strict';
import { meshStats, previewIndex } from '../public/js/preview-data.mjs';

test('use exported vertex counts and indexed or non-indexed triangles', () => {
  assert.deepEqual(meshStats([{geometry:{attributes:{position:{count:4}},index:{count:6}}},
    {geometry:{attributes:{position:{count:3}}}}]),{vertices:7, triangles:3});
});
test('prefer a remembered clip then run and walk, handle static models', () => {
  const clips=[{name:'Attack'},{name:'Walk'},{name:'Anim_Monster_Run'}];
  assert.equal(previewIndex(clips,'Attack'),0);
  assert.equal(previewIndex(clips,''),2);
  assert.equal(previewIndex(clips.slice(0,2),'removed'),1);
  assert.equal(previewIndex([],''),-1);
});
