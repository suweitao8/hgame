import test from 'node:test';
import assert from 'node:assert/strict';
import { checkedSteps, previewFiles, stageModels, embeddedMotion } from '../public/js/character-filter.mjs';

test('legacy evidence joins the model and binding stages and a static low does not imply motion', () => {
  const low = {stage:'low', ext:'glb'};
  const evidence = ['topology','uv','texture','inspection','skeleton','weights','deform','ingame']
    .map(stage => ({stage, ext:'png'}));
  const files = [low, ...evidence];
  assert.deepEqual(previewFiles([...files, {stage:'texture',ext:'blend'}, {...low,continuation:true}]).map(f=>f.stage),
    ['low','topology','uv','texture','low','binding','binding','deform']);
  assert.equal(evidence[3].stage,'inspection');
  assert.equal(embeddedMotion({low}, files), null);
  assert.deepEqual(previewFiles([...files,{stage:'motion',ext:'glb'}]).at(-1), {stage:'motion',ext:'glb'});
});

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
test('checks are separate from availability and cannot survive a changed UV file',()=>{
  const uv={name:'layout.png',stage:'uv',sha256:'a'.repeat(64)};
  const row={files:[uv]};
  assert.deepEqual(checkedSteps(row),[]);
  row.checks={uv:[{...uv}],refine:[{...uv}]};
  assert.deepEqual(checkedSteps(row),['uv']);
  uv.sha256='b'.repeat(64);
  assert.deepEqual(checkedSteps(row),[]);
});
