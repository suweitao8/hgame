import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyCastLocalization, createCastSeedReplacer, planCastLocalization, restoreCastLocalization } from '../lib/drama-cast-localization.mjs';

const rules = {
  characters: [{
    id: 'CHAR_05', from: '吴慧瑞', name: '吴宁',
    terms: { 吴慧瑞代理: '吴宁', 吴代理: '吴宁' },
  }],
  chapters: { '001.md': { '代理，过来。': '吴宁，过来。' } },
};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drama-cast-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const write = (file, value) => {
    const target = path.join(dir, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const read = (file) => fs.readFileSync(path.join(dir, file), 'utf8');
  write('characters.json', [
    { id: 'CHAR_05', name: '吴慧瑞', aliases: ['吴代理', '吴慧瑞代理'], variants: [{ id: 'v_default', name: '吴代理', refImageUrl: '/media/吴代理.jpg' }] },
    { id: 'CHAR_06', name: '姜敏熙', aliases: [] },
  ]);
  write('chapters.json', [{ title: '吴代理', file: 'chapters/001.md', characters_present: ['吴慧瑞'] }]);
  write('chapters/001.md', '吴慧瑞代理出门。\r\n「代理，过来。」\r\n');
  write('chapters/002.md', '代理，过来。');
  write('storyboards/001.json', { chapterId: 1, shots: [
    {
      id: 'S01', speaker: '吴代理', dialogue: '吴慧瑞代理来了。', motionPrompt: '吴慧瑞代理来了。',
      characterIds: [{ characterId: 'CHAR_05', variantId: 'v_default' }], videoUrl: '/media/吴代理.mp4',
      speechCheck: { transcript: '吴慧瑞代理来了', expected: '吴慧瑞代理来了', status: 'pass' },
    },
    { id: 'S02', dialogue: '吴代理。', speaker: '旁白' },
  ] });
  return { dir, read, write };
}

test('previews and applies simultaneous changes, preserving source references and recording stale speech', (t) => {
  const { dir, read } = fixture(t);
  const original = read('characters.json');
  const plan = planCastLocalization(dir, rules);
  assert.equal(read('characters.json'), original);
  assert.deepEqual(plan.speechChanges.map((item) => item.shotId), ['S01']);
  const backup = applyCastLocalization(plan);
  assert.match(backup, /cast-localization/u);
  assert.equal(read('chapters/001.md'), '吴宁出门。\r\n「吴宁，过来。」\r\n');
  assert.equal(read('chapters/002.md'), '代理，过来。');
  const [ch] = JSON.parse(read('characters.json'));
  assert.deepEqual(ch.aliases, []);
  assert.equal(ch.variants[0].refImageUrl, '/media/吴代理.jpg');
  const [shot, draft] = JSON.parse(read('storyboards/001.json')).shots;
  assert.equal(shot.speaker, '吴宁');
  assert.equal(shot.dialogue, '吴宁来了。');
  assert.equal(shot.videoUrl, '/media/吴代理.mp4');
  assert.deepEqual(shot.characterIds, [{ characterId: 'CHAR_05', variantId: 'v_default' }]);
  assert.equal(shot.speechCheck.status, 'review');
  assert.equal(shot.speechCheck.transcript, '吴慧瑞代理来了');
  assert.equal(draft.dialogue, '吴宁。');
  assert.equal(planCastLocalization(dir, rules).files.size, 0);
  restoreCastLocalization(dir, backup);
  assert.equal(read('characters.json'), original);
});

test('rejects ambiguous terms and leaves newer edits in place', (t) => {
  const { dir, read, write } = fixture(t);
  const plan = planCastLocalization(dir, rules);
  write('chapters/001.md', '作者后来补上的句子。');
  assert.throws(() => applyCastLocalization(plan), /changed since preview/u);
  assert.match(read('characters.json'), /吴慧瑞/u);

  const characters = JSON.parse(read('characters.json'));
  characters[1].aliases.push('吴代理');
  write('characters.json', characters);
  assert.throws(() => planCastLocalization(dir, rules), /吴代理.*CHAR_06/u);
});

test('rejects a restore when a renamed file has since been edited', (t) => {
  const { dir, read, write } = fixture(t);
  const backup = applyCastLocalization(planCastLocalization(dir, rules));
  write('chapters/001.md', '别覆盖这次改动。');
  assert.throws(() => restoreCastLocalization(dir, backup), /changed since localization/u);
  assert.match(read('characters.json'), /吴宁/u);
});

test('uses localized seeds only after their canonical names have been applied', (t) => {
  const { dir, read } = fixture(t);
  const before = createCastSeedReplacer(JSON.parse(read('characters.json')), rules);
  assert.equal(before('吴慧瑞代理'), '吴慧瑞代理');
  applyCastLocalization(planCastLocalization(dir, rules));
  const after = createCastSeedReplacer(JSON.parse(read('characters.json')), rules);
  assert.equal(after('吴慧瑞代理'), '吴宁');
});

test('restores a partially applied batch using the recorded before and after versions', (t) => {
  const { dir, read, write } = fixture(t);
  const original = read('characters.json');
  const backup = applyCastLocalization(planCastLocalization(dir, rules));
  write('characters.json', original);
  assert.equal(restoreCastLocalization(dir, backup), 3);
  assert.equal(read('characters.json'), original);
  assert.equal(restoreCastLocalization(dir, backup), 0);
});

test('applies context-specific wording in the chapter index and the matching storyboard', (t) => {
  const { dir, read, write } = fixture(t);
  write('chapters/intro.md', '代理，过来。');
  write('chapters.json', [
    { chapter_id: 1, title: '代理，过来。', file: 'chapters/intro.md' },
    { chapter_id: 2, title: '代理，过来。', file: 'chapters/002.md' },
  ]);
  const shot = { id: 'S01', dialogue: '代理，过来。', motionPrompt: '代理，过来。', videoUrl: '/clip.mp4' };
  write('storyboards/001.json', { chapterId: 1, shots: [shot] });
  write('storyboards/002.json', { chapterId: 2, shots: [shot] });
  const plan = planCastLocalization(dir, { ...rules, chapters: { 'intro.md': rules.chapters['001.md'] } });
  assert.deepEqual(plan.speechChanges.map((change) => change.file), ['storyboards/001.json']);
  applyCastLocalization(plan);
  assert.equal(JSON.parse(read('storyboards/001.json')).shots[0].motionPrompt, '吴宁，过来。');
  assert.equal(JSON.parse(read('storyboards/002.json')).shots[0].dialogue, '代理，过来。');
  assert.deepEqual(JSON.parse(read('chapters.json')).map((chapter) => chapter.title), ['吴宁，过来。', '代理，过来。']);
});

test('protects replacement names that contain the original term and rejects rule chains', (t) => {
  const { dir, read } = fixture(t);
  const extended = { characters: [{ id: 'CHAR_05', from: '吴慧瑞', name: '吴慧瑞宁' }] };
  applyCastLocalization(planCastLocalization(dir, extended));
  assert.match(read('chapters/001.md'), /吴慧瑞宁/u);
  assert.equal(planCastLocalization(dir, extended).files.size, 0);
  const chained = { characters: [{ ...extended.characters[0], terms: { 吴慧瑞宁: '吴宁' } }] };
  assert.throws(() => planCastLocalization(dir, chained), /replacement target/u);
});

test('detects a project edit made while staging the replacement file', (t) => {
  const { dir, write, read } = fixture(t);
  const plan = planCastLocalization(dir, rules);
  const originalWrite = fs.writeFileSync;
  const stagedFilePrefix = path.join(dir, 'characters.json.');
  t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    originalWrite(file, ...args);
    if (typeof file === 'string' && file.startsWith(stagedFilePrefix)) {
      write('characters.json', 'A newer simultaneous edit');
    }
  });
  assert.throws(() => applyCastLocalization(plan), /changed since preview/u);
  assert.equal(read('characters.json'), 'A newer simultaneous edit');
});
