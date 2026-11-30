import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readDramaSelection,
  restoreDramaChapter,
  writeDramaSelection,
} from '../public/js/hgame-drama-selection.mjs';

test('drama remembers the last project and tab, and stores chapters separately by project', () => {
  let stored;
  const storage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };
  writeDramaSelection({
    projectId: 'project-b',
    tab: 'scenes',
    chapters: { 'project-a': 3, 'project-b': 7 },
  }, storage);
  const reopened = readDramaSelection(storage);
  assert.equal(reopened.projectId, 'project-b');
  assert.equal(reopened.tab, 'scenes');
  assert.equal(restoreDramaChapter([{ chapter_id: 1 }, { chapter_id: 7 }], reopened.chapters['project-b']), 7);
  assert.equal(restoreDramaChapter([{ chapter_id: 1 }, { chapter_id: 3 }], reopened.chapters['project-a']), 3);
});

test('drama falls back when local preferences cannot be read or a chapter was removed', () => {
  for (const storage of [
    { getItem: () => '{' },
    { getItem() { throw new Error('storage blocked'); } },
  ]) {
    const selection = readDramaSelection(storage);
    assert.equal(selection.projectId, '');
    assert.equal(selection.tab, 'storyboard');
    assert.equal(Object.keys(selection.chapters).length, 0);
  }
  const old = readDramaSelection({ getItem: () => '{"projectId":"demo","tab":"missing","chapters":{"demo":99,"bad":-1}}' });
  assert.equal(old.tab, 'storyboard');
  assert.equal(old.chapters.bad, undefined);
  assert.equal(restoreDramaChapter([{ chapter_id: 2 }, { chapter_id: 4 }], old.chapters.demo), 2);
  assert.equal(restoreDramaChapter([], 99), null);
  assert.doesNotThrow(() => writeDramaSelection(old, { setItem() { throw new Error('storage blocked'); } }));
});
