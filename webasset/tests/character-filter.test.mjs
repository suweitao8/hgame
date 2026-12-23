import test from 'node:test';
import assert from 'node:assert/strict';
import { characterLabel, classify, matching, counts, previewFiles } from '../public/js/character-filter.mjs';

test('motion only offers 3D previews, even when a review video was primary', () => {
  const motion = {stage:'motion', ext:'glb'};
  const rig = {stage:'rig', ext:'glb'};
  const bake = {stage:'bake', ext:'webp'};
  const review = [{stage:'motion', ext:'mp4', primary:true}, {stage:'motion', ext:'png'},
    {stage:'rig', ext:'zip'}, {stage:'motion', ext:'webp'}];
  assert.deepEqual(previewFiles(review), []);
  assert.deepEqual(previewFiles([...review, motion, rig, bake]), [motion, rig, bake]);
});

test('categories follow stable IDs and counts include archive-only characters', () => {
  const rows = classify([{id:'a',name:'改名',aliases:['A1']},{id:'b',name:'乙'},{id:'c',name:'丙',readonly:true}], {a:'系列甲',c:'系列甲'});
  assert.deepEqual([...counts(rows)], [['系列甲',2],['未分类',1]]);
  assert.deepEqual(matching(rows,'系列甲',' a1 ').map(c=>c.id),['a']);
  assert.equal(matching(rows,'系列甲','乙').length,0);
  assert.equal(matching(rows,'','系列甲').length,2);
  assert.equal(matching(rows,'','').length,3);
  assert.equal(matching(rows,'未分类','')[0].id,'b');
});

test('scene project uses the same label as characters, explicit overrides win', async () => {
  const { sceneProject } = await import('../public/js/character-filter.mjs');
  const data = { 'project:demo':'作品甲', 'scene:custom':'作品乙' };
  assert.equal(sceneProject({id:'s',project:'demo'}, data), '作品甲');
  assert.equal(sceneProject({id:'custom',project:'demo'}, data), '作品乙');
  assert.equal(sceneProject({project:'Other'}, data), 'Other');
  assert.equal(sceneProject({}, data), '未分类');
});

test('combined lookup uses character, form and action terms within one project',()=>{
  const row={name:'陀艮',category:'咒术回战',keywords:['直立形态','奔跑']};
  assert.deepEqual(matching([row],'咒术回战','陀艮 直立 奔跑'),[row]);
  assert.deepEqual(matching([row],'咒术回战','陀艮 幼体'),[]);
  assert.deepEqual(matching([row],'其他','直立'),[]);
});

test('new characters keep their project until explicitly classified',()=>{
  const rows=classify([{id:'a',keywords:['项目:咒术回战']},{id:'b',keywords:['项目:咒术回战']},{id:'c',keywords:['咒术回战']}],{b:'其他'});
  assert.deepEqual(rows.map(row=>row.category),['咒术回战','其他','未分类']);
});

test('custom characters sort last within a project and remain searchable by role', () => {
  const rows = [
    {kaisenId:'inkhair'}, {kaisenId:'sukuna'}, {kaisenId:'exam'},
    {name:'铜哨'}, {projectProfile:{id:'mob-brass'}}, {custom:true, role:'首领'},
  ].map(row => ({category:'咒术回战', ...row}));
  const [hair, king, exam, namesake, brass, boss] = rows;
  const search = input => matching([...rows, {custom:true, category:'其他'}], '咒术回战', input);
  assert.deepEqual(search(''), [king, namesake, hair, exam, brass, boss]);
  assert.deepEqual(search('自定义角色'), [hair, exam, brass, boss]);
  assert.deepEqual(search('自定义 小兵'), [hair, exam, brass]);
  assert.equal(characterLabel(brass), '自定义 · 小兵');
  assert.equal(characterLabel(boss), '自定义 · 首领');
  assert.equal(characterLabel({custom:true}), '自定义角色');
});
