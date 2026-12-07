import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebAssetServer } from '../server.mjs';
import {
  BIPEDAL_TAIL_LAYOUT,
  CHARACTER_VIEW_STRUCTURES,
  CREATURE_VIEW_STYLE,
  DEFAULT_CHARACTER_VIEW_ID,
  ENSEMBLE_COLUMNS_LAYOUT,
  ENSEMBLE_VIEW_STYLE,
  FLYING_MONSTER_LAYOUT,
  HUMANOID_SIX_VIEW_SPEC,
  QUADRUPED_MONSTER_LAYOUT,
  composeCharacterViewPrompt,
  listCharacterViews,
  resolveCharacterView,
} from '../lib/drama-character-views.mjs';

const WEBASSET_ROOT = fileURLToPath(new URL('../', import.meta.url));
const SPEC_SECTIONS = ['【画布与布局】', '【视图内容】', '【一致性】', '【构图约束】'];

function sectionOrder(spec) {
  return SPEC_SECTIONS.map((head) => spec.indexOf(head));
}

test('character view registry exposes the humanoid six-view, three cg58 creature layouts, and the ensemble sheet', () => {
  assert.deepEqual(CHARACTER_VIEW_STRUCTURES.map((v) => v.id), [
    'character-humanoid-sheet',
    'character-quadruped-grid',
    'character-bipedal-tail',
    'character-flying-monster',
    'character-ensemble-columns',
    'character-humanoid-3col',
  ]);
  assert.deepEqual(CHARACTER_VIEW_STRUCTURES.map((v) => v.label), ['人形', '四脚怪兽', '双足尾兽', '飞行怪兽', '群像', '人形·三列']);
  assert.deepEqual(CHARACTER_VIEW_STRUCTURES.map((v) => v.sheetLabel), ['六视图', '四脚怪兽四视图', '双足尾兽四视图', '飞行怪兽四视图', '群像四列图', '漫剧三视图']);
  assert.deepEqual(CHARACTER_VIEW_STRUCTURES.map((v) => v.viewCount), [6, 4, 4, 4, 4, 3]);
  assert.equal(new Set(CHARACTER_VIEW_STRUCTURES.map((v) => v.fileSuffix)).size, CHARACTER_VIEW_STRUCTURES.length);
  assert.equal(CHARACTER_VIEW_STRUCTURES[0].fileSuffix, 'sixview');
  assert.ok(CHARACTER_VIEW_STRUCTURES.every((v) => v.kind === 'character' && v.appliesText && v.proportion));
  // Only non-humanoid views carry a body-form note; humanoid sheets keep the "spec + subject" convention.
  assert.equal(CHARACTER_VIEW_STRUCTURES[0].formNote, undefined);
  assert.equal(CHARACTER_VIEW_STRUCTURES[5].formNote, undefined);
  assert.ok(CHARACTER_VIEW_STRUCTURES.slice(1, 5).every((v) => typeof v.formNote === 'string' && v.formNote.length > 0));
  // The ensemble sheet is the only multi-member view (exactly four members, one per column).
  assert.deepEqual(CHARACTER_VIEW_STRUCTURES.filter((v) => v.memberCount).map((v) => v.id), ['character-ensemble-columns']);
  assert.equal(CHARACTER_VIEW_STRUCTURES[4].memberCount, 4);
});

test('ensemble layout spec is a four-column sheet with one full-body member per column', () => {
  const spec = ENSEMBLE_COLUMNS_LAYOUT;
  const order = sectionOrder(spec);
  assert.ok(order.every((index) => index >= 0));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.match(spec, /横向16:9画布，水平等分为四列/);
  assert.match(spec, /25%、50%和75%/);
  assert.match(spec, /每列仅一人/);
  assert.match(spec, /从左至右四列依次为成员①、②、③、④/);
  assert.match(spec, /正面全身站姿/);
  assert.match(spec, /不是同一人的不同角度/);
  assert.match(spec, /每列恰好一人，人物不叠加、不遮挡、不跨越分割线/);
  assert.match(spec, /无文字、标注、编号、水印/);
  assert.doesNotMatch(spec, /CG|动漫|卡通|插画/);
});

test('composeCharacterViewPrompt builds the ensemble prompt with per-column members and a numbered roster shotPrompt', () => {
  const members = ['方长脸中年男，玄青道袍', '圆脸少年，月白道袍', '长脸老者，赭黄道袍', '窄瓜子脸女，黛蓝道袍'];
  const result = composeCharacterViewPrompt({ viewLayout: 'ensemble', members, name: '御剑修士' });
  const entry = CHARACTER_VIEW_STRUCTURES[4];
  assert.equal(result.viewLayout, 'character-ensemble-columns');
  assert.equal(result.sheetLabel, '群像四列图');
  assert.equal(result.fileSuffix, 'ensemble-view');
  assert.deepEqual(result.members, members);
  const body = ['第一列（成员①）：方长脸中年男，玄青道袍', '第二列（成员②）：圆脸少年，月白道袍', '第三列（成员③）：长脸老者，赭黄道袍', '第四列（成员④）：窄瓜子脸女，黛蓝道袍'].join('\n');
  assert.equal(result.prompt, [ENSEMBLE_VIEW_STYLE, entry.formNote, ENSEMBLE_COLUMNS_LAYOUT, body].join('\n'));
  assert.equal(
    result.shotPrompt,
    '御剑修士四人组（参考图从左至右①–④）：①方长脸中年男，玄青道袍；②圆脸少年，月白道袍；③长脸老者，赭黄道袍；④窄瓜子脸女，黛蓝道袍',
  );
  // Newline-separated text is accepted; the group name falls back to the registry label.
  const fromText = composeCharacterViewPrompt({ viewLayout: 'group', members: `${members.join('\n')}\n` });
  assert.deepEqual(fromText.members, members);
  assert.ok(fromText.shotPrompt.startsWith('群像四人组（参考图从左至右①–④）：①'));
});

test('composeCharacterViewPrompt rejects ensembles without exactly four non-empty members', () => {
  for (const bad of [undefined, '', ['甲', '乙', '丙'], ['甲', '乙', '丙', '丁', '戊'], ['甲', '乙', '丙', ''], '甲\n乙\n丙']) {
    assert.throws(
      () => composeCharacterViewPrompt({ viewLayout: 'ensemble', members: bad }),
      /requires exactly 4 non-empty member descriptions for character-ensemble-columns/,
      `expected rejection for ${JSON.stringify(bad)}`,
    );
  }
  assert.throws(
    () => composeCharacterViewPrompt({ viewLayout: 'ensemble', members: ['甲', '乙', '丙', '  '] }),
    /\(got 4, 1 empty\)/,
  );
  // --desc cannot stand in for members on the ensemble form.
  assert.throws(() => composeCharacterViewPrompt({ viewLayout: 'ensemble', subject: '只有一个人' }), /requires exactly 4/);
});

test('creature layout specs keep the cg58 four-section structure and fixed grid geometry', () => {
  const specs = {
    'character-quadruped-grid': QUADRUPED_MONSTER_LAYOUT,
    'character-bipedal-tail': BIPEDAL_TAIL_LAYOUT,
    'character-flying-monster': FLYING_MONSTER_LAYOUT,
  };
  for (const [id, spec] of Object.entries(specs)) {
    assert.equal(CHARACTER_VIEW_STRUCTURES.find((v) => v.id === id).spec, spec);
    const order = sectionOrder(spec);
    assert.ok(order.every((index) => index >= 0), `${id} must contain all four sections`);
    assert.deepEqual(order, [...order].sort((a, b) => a - b), `${id} sections must appear in order`);
    assert.match(spec, /横向16:9画布/);
    assert.match(spec, /恰好四个视图/);
    assert.doesNotMatch(spec, /CG|动漫|卡通|插画/);
  }
  assert.match(QUADRUPED_MONSTER_LAYOUT, /左列40%，右列60%；水平分割线贯穿左右，位于画布高度60%：上排60%，下排40%/);
  assert.match(QUADRUPED_MONSTER_LAYOUT, /右下：完整侧面全身视图，宽60%×高40%，严格90°侧面/);
  assert.match(QUADRUPED_MONSTER_LAYOUT, /禁止上下两排分别调整列宽/);
  assert.match(BIPEDAL_TAIL_LAYOUT, /列宽比例1:1:2，即左列25%、中列25%、右列50%/);
  assert.match(BIPEDAL_TAIL_LAYOUT, /右列：3\/4全身主视图，宽50%×高100%，45°斜侧取景，完整展示主体和完整尾巴/);
  assert.match(FLYING_MONSTER_LAYOUT, /列宽比例1:2:1，即左列25%、中列50%、右列25%/);
  assert.match(FLYING_MONSTER_LAYOUT, /中列：正面全身，完整呈现身体、翼展与翼尖/);
  assert.match(FLYING_MONSTER_LAYOUT, /右列：3\/4背面全身/);
  assert.match(FLYING_MONSTER_LAYOUT, /不默认双足或四足，不增加肢体/);
});

test('humanoid six-view spec matches the legacy prompt prefix shared by all existing character prompts', () => {
  assert.ok(HUMANOID_SIX_VIEW_SPEC.startsWith('16:9横屏写实真人影视定妆六视图，四栏工作室排版。'));
  assert.ok(HUMANOID_SIX_VIEW_SPEC.includes('左两栏按2×2排列平视正脸、90度侧脸、3/4脸和双手掌心及手背'));
  assert.ok(HUMANOID_SIX_VIEW_SPEC.endsWith('画面无字、无水印、无手持道具。'));
  assert.doesNotMatch(HUMANOID_SIX_VIEW_SPEC, /\n/);
});

test('resolveCharacterView falls back to humanoid for missing/unknown ids, resolves aliases, and rejects unknown values in strict mode', () => {
  const humanoid = CHARACTER_VIEW_STRUCTURES[0];
  for (const value of [undefined, null, '', '   ', 'character-unknown-grid', 42]) {
    assert.equal(resolveCharacterView(value), humanoid, `expected humanoid fallback for ${String(value)}`);
  }
  assert.equal(resolveCharacterView('character-quadruped-grid').id, 'character-quadruped-grid');
  assert.equal(resolveCharacterView(' quadruped ').id, 'character-quadruped-grid');
  assert.equal(resolveCharacterView('THEROPOD').id, 'character-bipedal-tail');
  assert.equal(resolveCharacterView('tail').id, 'character-bipedal-tail');
  assert.equal(resolveCharacterView('Winged').id, 'character-flying-monster');
  assert.equal(resolveCharacterView(' Crowd ').id, 'character-ensemble-columns');
  assert.equal(resolveCharacterView('sixview').id, DEFAULT_CHARACTER_VIEW_ID);
  assert.equal(resolveCharacterView('', { strict: true }), humanoid);
  assert.throws(() => resolveCharacterView('snake', { strict: true }), /Unknown character view layout "snake"/);
  assert.throws(() => resolveCharacterView('octopus', { strict: true }), /character-humanoid-sheet \| character-quadruped-grid/);
});

test('composeCharacterViewPrompt keeps the humanoid convention (spec + subject, no separator) and returns the subject as shotPrompt', () => {
  const subject = '徐恩贤，东亚男性，窄长椭圆脸，穿灰褐粗麻冬袍。';
  const result = composeCharacterViewPrompt({ viewLayout: undefined, subject: `  ${subject}\n` });
  assert.equal(result.viewLayout, DEFAULT_CHARACTER_VIEW_ID);
  assert.equal(result.label, '人形');
  assert.equal(result.sheetLabel, '六视图');
  assert.equal(result.fileSuffix, 'sixview');
  assert.equal(result.prompt, `${HUMANOID_SIX_VIEW_SPEC}${subject}`);
  assert.equal(result.shotPrompt, subject);
});

test('composeCharacterViewPrompt builds creature prompts as style + body-form note + layout spec + subject', () => {
  const subject = '玄鳞妖狼：四足狼形妖兽，肩高约1.4米，通体玄黑鳞甲，背脊一列暗青骨刺，琥珀色竖瞳。';
  const result = composeCharacterViewPrompt({ viewLayout: 'quadruped', subject, strict: true });
  const entry = CHARACTER_VIEW_STRUCTURES.find((v) => v.id === 'character-quadruped-grid');
  assert.equal(result.viewLayout, 'character-quadruped-grid');
  assert.equal(result.sheetLabel, '四脚怪兽四视图');
  assert.equal(result.fileSuffix, 'quadruped-view');
  assert.equal(result.prompt, [CREATURE_VIEW_STYLE, entry.formNote, QUADRUPED_MONSTER_LAYOUT, subject].join('\n'));
  assert.ok(result.prompt.startsWith('16:9横屏超写实真人影视定妆图，35mm电影实拍质感'));
  assert.ok(result.prompt.endsWith(subject));
  assert.equal(result.shotPrompt, subject);
  assert.doesNotMatch(CREATURE_VIEW_STYLE, /CG|动漫|卡通|插画/);

  const bipedal = composeCharacterViewPrompt({ viewLayout: 'theropod', subject: '赤焰巨蜥兽。' });
  assert.equal(bipedal.viewLayout, 'character-bipedal-tail');
  assert.ok(bipedal.prompt.includes(BIPEDAL_TAIL_LAYOUT));
  const flying = composeCharacterViewPrompt({ viewLayout: 'character-flying-monster', subject: '青羽鹤妖。' });
  assert.equal(flying.viewLayout, 'character-flying-monster');
  assert.ok(flying.prompt.includes(FLYING_MONSTER_LAYOUT));
});

test('composeCharacterViewPrompt rejects empty subjects and unknown explicit layouts', () => {
  assert.throws(() => composeCharacterViewPrompt({ viewLayout: 'quadruped', subject: '   ' }), /non-empty subject/);
  assert.throws(() => composeCharacterViewPrompt({ viewLayout: 'snake', subject: 'x', strict: true }), /Unknown character view layout "snake"/);
  // Lenient mode mirrors normalizeCharacterVariant: unknown layout degrades to humanoid instead of failing.
  assert.equal(composeCharacterViewPrompt({ viewLayout: 'snake', subject: 'x' }).viewLayout, DEFAULT_CHARACTER_VIEW_ID);
});

test('listCharacterViews omits spec text by default and includes it on request', () => {
  const lean = listCharacterViews();
  assert.equal(lean.length, 6);
  assert.ok(lean.every((v) => !('spec' in v) && !('aliases' in v) && v.sheetLabel && v.fileSuffix));
  assert.equal(lean[0].formNote, undefined);
  assert.equal(lean[5].formNote, undefined);
  assert.ok(lean.slice(1, 5).every((v) => typeof v.formNote === 'string'));
  assert.deepEqual(lean.map((v) => v.memberCount), [undefined, undefined, undefined, undefined, 4, undefined]);
  const full = listCharacterViews({ withSpec: true });
  assert.equal(full[1].spec, QUADRUPED_MONSTER_LAYOUT);
  assert.equal(full[2].spec, BIPEDAL_TAIL_LAYOUT);
  assert.equal(full[3].spec, FLYING_MONSTER_LAYOUT);
  assert.equal(full[4].spec, ENSEMBLE_COLUMNS_LAYOUT);
});

async function withDramaServer(fn) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-drama-views-'));
  const dramaRoot = path.join(tmpDir, 'drama');
  await mkdir(path.join(tmpDir, 'assets'), { recursive: true });
  await mkdir(dramaRoot, { recursive: true });
  const server = createWebAssetServer({
    siteRoot: WEBASSET_ROOT,
    imageRoot: path.join(tmpDir, 'assets'),
    dramaRoot,
    dbPath: path.join(tmpDir, 'assets.db'),
    htmlGamesRoot: path.join(tmpDir, 'html-games'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ baseUrl, dramaRoot });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function importSampleProject(tmpDir, baseUrl) {
  const sourceDir = path.join(tmpDir, 'views-novel-pack');
  await mkdir(path.join(sourceDir, 'chapters'), { recursive: true });
  await writeFile(path.join(sourceDir, 'manifest.json'), JSON.stringify({
    project: '视图测试漫剧',
    version: '1.0-AI-Normalized',
    total_chapters: 1,
    total_chars: 60,
    chapters: [{
      chapter_id: 1,
      file: 'chapters/001.md',
      title: '妖兽出没',
      regression_cycle: 1,
      arc: '第一卷',
      char_count: 60,
      scene_breaks: 1,
      dialogue_lines: 0,
      telepathy_lines: 0,
      estimated_video_minutes: 1,
      characters_present: ['徐恩贤', '玄鳞妖狼'],
      locations_present: ['登仙乡'],
      factions_present: [],
    }],
  }), 'utf8');
  await writeFile(path.join(sourceDir, 'glossary.json'), JSON.stringify({
    power_systems: { martial_arts: [], cultivation: [] },
    key_characters: [
      { id: 'CHAR_01', name: '徐恩贤', role: '主角', origin: '现代代理' },
      { id: 'CHAR_02', name: '玄鳞妖狼', role: '妖兽', origin: '黑色鬼骨谷' },
      { id: 'CHAR_03', name: '青羽鹤妖', role: '妖兽', origin: '登仙乡' },
    ],
    key_locations: [{ id: 'LOC_01', name: '登仙乡', desc: '七名穿越者初临之地' }],
    normalized_terms: {},
  }), 'utf8');
  await writeFile(path.join(sourceDir, 'chapters', '001.md'),
    '---\nchapter_id: 1\ntitle: "妖兽出没"\n---\n\n# 第1章 妖兽出没\n\n徐恩贤站在登仙乡的山林间。\n『速来升天门。』\n', 'utf8');
  const res = await fetch(`${baseUrl}/api/drama/projects/import`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceDir, slug: 'views-drama', aspectRatio: '16:9' }),
  });
  assert.equal(res.status, 201);
}

test('drama API exposes viewStructures in the bundle and persists non-humanoid viewLayout on character variants', async () => {
  await withDramaServer(async ({ baseUrl, dramaRoot }) => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-drama-views-src-'));
    try {
      await importSampleProject(tmpDir, baseUrl);

      const bundle = await (await fetch(`${baseUrl}/api/drama/projects/views-drama`)).json();
      assert.deepEqual(bundle.viewStructures.map((v) => v.id), CHARACTER_VIEW_STRUCTURES.map((v) => v.id));
      assert.ok(bundle.viewStructures.every((v) => !('spec' in v)));
      assert.equal(bundle.viewStructures[1].sheetLabel, '四脚怪兽四视图');
      // Legacy/imported variants carry no viewLayout field: they are implicitly humanoid.
      assert.ok(bundle.characters.every((ch) => !('viewLayout' in ch.variants[0])));

      // Alias is canonicalised, canonical id is kept, unknown id is dropped (humanoid fallback).
      bundle.characters[0].variants[0].viewLayout = 'humanoid';
      bundle.characters[1].variants[0].viewLayout = ' quadruped ';
      bundle.characters[2].variants[0].viewLayout = 'character-unknown-grid';
      const save = await fetch(`${baseUrl}/api/drama/projects/views-drama/characters`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ characters: bundle.characters }),
      });
      assert.equal(save.status, 200);
      const saved = (await save.json()).characters;
      assert.equal('viewLayout' in saved[0].variants[0], false);
      assert.equal(saved[1].variants[0].viewLayout, 'character-quadruped-grid');
      assert.equal('viewLayout' in saved[2].variants[0], false);

      const persisted = JSON.parse(await readFile(path.join(dramaRoot, 'views-drama', 'characters.json'), 'utf8'));
      assert.equal(persisted[1].variants[0].viewLayout, 'character-quadruped-grid');
      assert.equal('viewLayout' in persisted[0].variants[0], false);
      const reloaded = await (await fetch(`${baseUrl}/api/drama/projects/views-drama`)).json();
      assert.equal(reloaded.characters[1].variants[0].viewLayout, 'character-quadruped-grid');
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
