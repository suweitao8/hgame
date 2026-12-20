import test from 'node:test';
import assert from 'node:assert/strict';
import { designStage, defaultDesign, displayFiles } from '../public/js/design-flow.mjs';

test('only explicitly identified designs count as candidates, selection or views', () => {
  assert.equal(designStage({name:'sheet.png'}), 'gallery');
  assert.equal(designStage({avatar:true}), 'gallery');
  assert.equal(designStage({designStage:'selected',column:5}), 'gallery');
  assert.equal(designStage({designStage:'selected',column:2}), 'selected');
  assert.equal(designStage({designStage:'casting'}), 'casting');
  assert.equal(designStage({designStage:'views'}), 'views');
});
test('keep the selected design tab, otherwise open the first documented step', () => {
  const stages = new Set(['views', 'gallery', 'casting']);
  assert.equal(defaultDesign(stages, 'gallery'), 'casting');
  assert.equal(defaultDesign(stages, ''), 'casting');
  assert.equal(defaultDesign(stages, 'views'), 'views');
  assert.equal(defaultDesign(new Set(['views']), 'legacy-label'), 'views');
  assert.equal(defaultDesign(new Set(['gallery']), ''), 'casting');
  assert.equal(defaultDesign(new Set(), ''), 'casting');
});

test('profile opens first while deliberate stage choices survive reload', () => {
  const available = new Set(['casting','selected','views','settings']);
  assert.equal(defaultDesign(available), 'settings');
  assert.equal(defaultDesign(available, 'selected'), 'selected');
});

test('standalone approved front views need no invented casting column', () => {
  assert.equal(designStage({designStage:'front'}), 'selected');
});

test('display art replaces only the public front while production inputs stay intact', () => {
  const old = {name:'old.png', designStage:'front'};
  const views = {name:'sheet.png',designStage:'views'};
  const model = {name:'raw.glb', stage:'high'};
  const row = {files:[model],production:[old,views]};
  assert.deepEqual(displayFiles(row),[model,old,views]);
  row.display = {front:{name:'full.png',designStage:'front'},avatar:{name:'avatar.png'}};
  assert.deepEqual(displayFiles(row),[row.display.front,model,views]);
  assert.equal(row.production[0],old);
});
