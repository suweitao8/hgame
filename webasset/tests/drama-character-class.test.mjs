import test from 'node:test';
import assert from 'node:assert/strict';
import { CHARACTER_VIEW_STRUCTURES } from '../lib/drama-character-views.mjs';
import {
  CHARACTER_CATEGORIES,
  CHARACTER_CATEGORY_LABELS,
  characterCategory,
  characterCategoryLabel,
  characterCategoryRank,
  compareChapterCharacters,
  compareCharactersByCategory,
} from '../public/js/hgame-drama-character-class.mjs';

function makeChar(id, { name = id, role = '同期同事', appearances = 3, viewLayout } = {}) {
  return {
    id,
    name,
    role,
    appearances,
    variants: [{ id: 'v_default', ...(viewLayout ? { viewLayout } : {}) }],
  };
}

test('character categories are ordered human -> creature -> ensemble with the user-facing labels', () => {
  assert.deepEqual([...CHARACTER_CATEGORIES], ['human', 'creature', 'ensemble']);
  assert.deepEqual({ ...CHARACTER_CATEGORY_LABELS }, { human: '人类', creature: '妖兽', ensemble: '群像' });
});

test('characterCategory classifies by view layout first, then role/name keywords, defaulting to human', () => {
  assert.equal(characterCategory(undefined), 'human');
  assert.equal(characterCategory(makeChar('A')), 'human');
  assert.equal(characterCategory(makeChar('A', { role: '' })), 'human');
  // Human-form demon-clan individuals keep human six-views and stay with the humans.
  assert.equal(characterCategory(makeChar('XH', { name: '徐烸', role: '妖族霸主' })), 'human');
  assert.equal(characterCategory(makeChar('XL', { name: '徐兰', role: '同行妖族' })), 'human');
  assert.equal(characterCategory(makeChar('QH', { name: '全横', role: '海龙族天文官（已故）' })), 'human');
  assert.equal(characterCategory(makeChar('ZT', { name: '许白', role: '斩妖堂堂主' })), 'human');

  // Non-human creatures: creature view layouts.
  for (const viewLayout of ['character-quadruped-grid', 'character-bipedal-tail', 'character-flying-monster']) {
    assert.equal(characterCategory(makeChar('C', { viewLayout })), 'creature', viewLayout);
  }
  // Non-human creatures: role/name keywords, including the wooden-stone puppet that is treated like a beast.
  assert.equal(characterCategory(makeChar('FOX', { name: '三尾妖狐', role: '妖兽仙师' })), 'creature');
  assert.equal(characterCategory(makeChar('SNAKE', { name: '赤鳞双头巨蟒', role: '妖兽·第1章奇观' })), 'creature');
  assert.equal(characterCategory(makeChar('PUPPET', { name: '木石机关傀儡', role: '机关造物·第1章奇观' })), 'creature');
  assert.equal(characterCategory(makeChar('P2', { name: '傀儡', role: '' })), 'creature');

  // Ensembles: ensemble sheet or a role marked 群像 (even before a sheet exists).
  assert.equal(characterCategory(makeChar('YJ', { name: '御剑修士', role: '群像·登仙乡御剑修士' })), 'ensemble');
  assert.equal(characterCategory(makeChar('E', { viewLayout: 'character-ensemble-columns' })), 'ensemble');
  assert.equal(characterCategory(makeChar('G', { name: '陈氏世家修士', role: '群像·陈氏世家修士' })), 'ensemble');
  // Any look using a non-human view classifies the whole character.
  assert.equal(characterCategory({
    id: 'M', name: 'M', role: '', variants: [{ id: 'v_default' }, { id: 'v_beast', viewLayout: 'character-quadruped-grid' }],
  }), 'creature');
});

test('every registry view maps to exactly one category', () => {
  const byCategory = { human: [], creature: [], ensemble: [] };
  for (const entry of CHARACTER_VIEW_STRUCTURES) {
    byCategory[characterCategory(makeChar(entry.id, { viewLayout: entry.id }))].push(entry.id);
  }
  assert.deepEqual(byCategory, {
    human: ['character-humanoid-sheet', 'character-humanoid-3col'],
    creature: ['character-quadruped-grid', 'character-bipedal-tail', 'character-flying-monster'],
    ensemble: ['character-ensemble-columns'],
  });
});

test('category labels and ranks follow the classification', () => {
  const human = makeChar('H');
  const creature = makeChar('C', { name: '三尾妖狐', role: '妖兽仙师' });
  const ensemble = makeChar('E', { name: '御剑修士', role: '群像·登仙乡御剑修士' });
  assert.deepEqual([human, creature, ensemble].map(characterCategoryLabel), ['人类', '妖兽', '群像']);
  assert.deepEqual([human, creature, ensemble].map(characterCategoryRank), [0, 1, 2]);
});

test('compareCharactersByCategory orders humans, then creatures, then ensembles; appearances descend within a category', () => {
  const shuffled = [
    makeChar('YJ', { name: '御剑修士', role: '群像·登仙乡御剑修士', appearances: 9 }),
    makeChar('H2', { appearances: 2 }),
    makeChar('PUPPET', { name: '木石机关傀儡', role: '机关造物·第1章奇观', appearances: 9 }),
    makeChar('H1', { appearances: 5 }),
    makeChar('FOX', { name: '三尾妖狐', role: '妖兽仙师', appearances: 4 }),
    makeChar('H3', { appearances: 2 }),
  ];
  const sorted = [...shuffled].sort(compareCharactersByCategory);
  assert.deepEqual(sorted.map((c) => c.id), ['H1', 'H2', 'H3', 'PUPPET', 'FOX', 'YJ']);
  // Equal category and appearances keep the caller's order (stable tie).
  assert.equal(compareCharactersByCategory(makeChar('A'), makeChar('B')), 0);
});

test('compareChapterCharacters keeps the category order and, within a category, storyboard members first', () => {
  const inStoryboard = new Set(['FOX_SB', 'H_SB']);
  const isStoryboard = (c) => inStoryboard.has(c.id);
  const shuffled = [
    makeChar('YJ', { name: '御剑修士', role: '群像·登仙乡御剑修士' }),
    makeChar('FOX', { name: '三尾妖狐', role: '妖兽仙师', appearances: 9 }),
    makeChar('H_PLAIN', { appearances: 9 }),
    makeChar('FOX_SB', { name: '赤鳞双头巨蟒', role: '妖兽·第1章奇观', appearances: 1 }),
    makeChar('H_SB', { appearances: 1 }),
  ];
  const sorted = [...shuffled].sort((a, b) => compareChapterCharacters(a, b, isStoryboard));
  assert.deepEqual(sorted.map((c) => c.id), ['H_SB', 'H_PLAIN', 'FOX_SB', 'FOX', 'YJ']);
});
