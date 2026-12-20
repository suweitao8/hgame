import test from 'node:test';
import assert from 'node:assert/strict';
import { previewFiles, stageModels, embeddedMotion } from '../public/js/character-filter.mjs';

test('model stages resolve one GLB, never a file menu', () => {
  const old = {url:'old.glb'};
  const high = {stage:'high',ext:'glb',url:'raw.glb'};
  const low = {stage:'refine',ext:'glb',url:'final.glb',primary:true};
  const files = [high,{stage:'high',ext:'png'}, {stage:'refine',ext:'glb',url:'studio.glb'},low,
    {stage:'refine',ext:'png'}, {stage:'refine',ext:'zip'}, {stage:'bake',ext:'json'}];
  assert.deepEqual(stageModels({high:old,low:old}, files), {high,low});
  assert.deepEqual(previewFiles(files), []);
  assert.deepEqual(stageModels({high:old}, [{stage:'high',ext:'png'}]), {high:old});
  assert.deepEqual(stageModels({}, [{stage:'high',ext:'png'}]), {});
});
test('motion prefers the action model and bake keeps only playable entries when available', () => {
  const motion = {stage:'motion',ext:'glb',actionModel:true,playback:{}};
  const bake = {stage:'bake',ext:'webp',sequenceUrl:'frames.json'};
  const files = [{stage:'motion',ext:'glb',primary:true},motion,{stage:'bake',ext:'zip'},
    {stage:'bake',ext:'webp'},bake,{stage:'bake',ext:'webp',continuation:true}];
  assert.deepEqual(previewFiles(files), [motion,bake]);
});

test('embedded catalog clips remain accessible without competing with production actions', () => {
  const low = {url:'low.glb'};
  assert.equal(embeddedMotion({low}, []), low);
  assert.equal(embeddedMotion({low}, [{stage:'motion'}]), null);
  assert.equal(embeddedMotion({low:{stage:'refine'}}, []), null);
  assert.equal(embeddedMotion({}, []), null);
});
