import test from 'node:test';
import assert from 'node:assert/strict';
import { classify, matching, counts } from '../public/js/character-filter.mjs';

test('categories follow stable IDs and counts include archive-only characters', () => {
  const rows = classify([{id:'a',name:'改名',aliases:['A1']},{id:'b',name:'乙'},{id:'c',name:'丙',readonly:true}], {a:'系列甲',c:'系列甲'});
  assert.deepEqual([...counts(rows)], [['系列甲',2],['未分类',1]]);
  assert.deepEqual(matching(rows,'系列甲',' a1 ').map(c=>c.id),['a']);
  assert.equal(matching(rows,'系列甲','乙').length,0);
  assert.equal(matching(rows,'','系列甲').length,2);
  assert.equal(matching(rows,'','').length,3);
  assert.equal(matching(rows,'未分类','')[0].id,'b');
});
