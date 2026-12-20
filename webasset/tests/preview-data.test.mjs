import test from 'node:test';
import assert from 'node:assert/strict';
import { frameTiming, frameLayout, meshStats, previewIndex } from '../public/js/preview-data.mjs';

test('frame layout keeps negative and fractional pivots, including root travel', () => {
  const data = {fps:12, frames:[
    {rect:[0,0,40,20], framePivot:[10.5,18]},
    {rect:[40,10,30,20], framePivot:[-2,15], travelX:5},
  ]};
  const layout = frameLayout(data, [{width:70,height:30}]);
  assert.deepEqual(layout.frames.map(f=>[f.x,f.y]), [[0,0],[18,3]]);
  assert.equal(layout.width,48);
  const shared = frameLayout(data, [{width:70,height:30}], [-30,-25,70,10]);
  assert.equal(shared.width,100);
  assert.deepEqual(shared.frames.map(f=>[f.x,f.y]), [[19,7],[37,10]]);
  assert.throws(()=>frameLayout(data,[{width:60,height:30}]));
  assert.throws(()=>frameLayout({...data,fps:0},[]));
});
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

test('variable frame holds preserve scrubbing and loop boundaries', () => {
  const t = frameTiming(3,[2,4,1]);
  assert.deepEqual([0,1.9,2,5,6,7].map(t.indexAt), [0,0,1,1,2,0]);
  assert.equal(t.starts[2],6);
  assert.equal(frameTiming(3).indexAt(4),1);
  assert.throws(() => frameTiming(3,[1,0,1]));
});
