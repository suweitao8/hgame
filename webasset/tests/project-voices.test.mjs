import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeProfiles } from '../public/js/project-voices.mjs';
import { readFileSync } from 'node:fs';

test('project voices join catalog and shared profiles without cross-project name matches', () => {
  const rows = [{id:'old', name:'甲', category:'其他'}, {id:'local', name:'甲', category:'本作', models:{high:1}}];
  const data = {project:'本作', records:[{id:'one',name:'甲',voice:{seed:12}},{id:'two',name:'乙'}]};
  const out = mergeProfiles(mergeProfiles(rows,data),data);
  assert.equal(out.length,3);
  assert.equal(out[0].projectProfile,undefined);
  assert.equal(out[1].models.high,1);
  assert.equal(out[1].projectProfile.voice.seed,12);
  assert.equal(out[2].category,'本作');
  assert.equal(out[2].readonly,true);
  assert.deepEqual(mergeProfiles(rows,null),rows);
  assert.deepEqual(mergeProfiles([], {records:[{id:'retired',sharedOnly:true}]}), []);
  data.records[0].characterId = 'local';
  rows[1].name = '改名';
  assert.equal(mergeProfiles(rows,data)[1].projectProfile.voice.seed,12);
});
test('profile page does not request Flow presets or display legacy voice controls', () => {
  for (const name of ['js/site.js','index.html']) assert.doesNotMatch(readFileSync(new URL('../public/'+name,import.meta.url),'utf8'),/flow-voices|flowVoice|Google Flow/i);
});

test('the cast has distinct narrative profiles without combat stats or form fields', () => {
  const cast = JSON.parse(readFileSync(new URL('../scripts/kaisen-bios.json',import.meta.url),'utf8'));
  assert.equal(Object.keys(cast).length,18);
  assert.ok(cast.yuki);
  for (const id of ['elite-carapace','elite-finger-bearer','mob-droop','mob-reed','mob-trieye']) assert.equal(cast[id],undefined,id);
  assert.equal(new Set(Object.values(cast).map(b=>b.description)).size,Object.keys(cast).length);
  for (const {identity,description} of Object.values(cast)) {
    assert.ok(identity && description.length >= 55);
    assert.doesNotMatch(identity+description,/技能|咒力|伤害|冷却时间|倍率|%/);
  }
  const site = readFileSync(new URL('../public/js/site.js', import.meta.url),'utf8');
  assert.doesNotMatch(site.slice(site.indexOf('function renderCharacterSettings')),/personality|道具|性格/);
});
