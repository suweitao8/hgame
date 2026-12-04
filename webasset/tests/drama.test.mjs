import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebAssetServer } from '../server.mjs';
import { buildFlowMotionPrompt, composeShotPrompt, isAutoMotionPrompt, parseChapterToStoryboard, spokenLineForFlow, splitSpeechToMaxDuration } from '../lib/drama-server.mjs';
import { findShotColorCollisions, resolveWhiteModelColorLabel } from '../lib/drama-white-model-colors.mjs';
import { mergeSceneShots } from '../lib/drama-scene-merge.mjs';
import * as sceneStateModule from '../public/js/hgame-drama-scene-state.mjs';
import { checkChapterStartFrames, checkShotStartFrame, pearson } from '../lib/drama-kf-match.mjs';
import { checkChapterLook, classifyLookJump, measureLook } from '../lib/drama-look-check.mjs';
import { spawnSync } from 'node:child_process';
import { minimumShotSeconds, planFlowShot, spokenText } from '../lib/drama-shot-timing.mjs';

const WEBASSET_ROOT = fileURLToPath(new URL('../', import.meta.url));
const tinyPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl+6gAAAABJRU5ErkJggg==',
  'base64',
);

async function createSampleSourcePackage(tmpDir) {
  const sourceDir = path.join(tmpDir, 'sample-novel-pack');
  await mkdir(path.join(sourceDir, 'chapters'), { recursive: true });

  await writeFile(path.join(sourceDir, 'manifest.json'), JSON.stringify({
    project: '测试仙途漫剧',
    version: '1.0-AI-Normalized',
    total_chapters: 1,
    total_chars: 180,
    chapters: [
      {
        chapter_id: 1,
        file: 'chapters/001.md',
        title: '初入仙乡',
        regression_cycle: 1,
        arc: '第一卷：初醒',
        char_count: 180,
        scene_breaks: 1,
        dialogue_lines: 1,
        telepathy_lines: 1,
        estimated_video_minutes: 3,
        characters_present: ['徐恩贤', '金永勋'],
        locations_present: ['登仙乡'],
        factions_present: [],
      },
    ],
  }, null, 2), 'utf8');

  await writeFile(path.join(sourceDir, 'glossary.json'), JSON.stringify({
    power_systems: {
      martial_arts: [
        { rank: 3, name: '三花聚顶', visual_cue: '红/蓝/紫意念线显现，进入极高武道直觉' },
      ],
      cultivation: [
        { rank: 2, name: '炼气期', note: '吸纳灵气入体，开启神识' },
      ],
    },
    key_characters: [
      { id: 'CHAR_01', name: '徐恩贤', role: '主角', origin: '现代代理' },
      { id: 'CHAR_02', name: '金永勋', role: '挚友', origin: '武道天才' },
    ],
    key_locations: [
      { id: 'LOC_01', name: '登仙乡', desc: '七名穿越者初临之地' },
    ],
    normalized_terms: {
      '决断期 → 结丹期': 12,
    },
  }, null, 2), 'utf8');

  await writeFile(path.join(sourceDir, 'chapters', '001.md'), `---
chapter_id: 1
title: "初入仙乡"
---

# 第1章 初入仙乡

雾气弥漫在登仙乡的山林之间，徐恩贤缓缓睁开双眼。
‘这是第1轮回的第一天。’
金永勋拔出长剑，三花聚顶的意念线在周身微亮。
「徐代理，跟紧我。」

---

山巅风起，远方传来低沉回响。
『速来升天门。』
`, 'utf8');

  return sourceDir;
}

async function withDramaServer(fn) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-drama-'));
  const imageRoot = path.join(tmpDir, 'assets');
  const dramaRoot = path.join(tmpDir, 'drama');
  await mkdir(imageRoot, { recursive: true });
  await mkdir(dramaRoot, { recursive: true });

  const server = createWebAssetServer({
    siteRoot: WEBASSET_ROOT,
    imageRoot,
    dramaRoot,
    dbPath: path.join(tmpDir, 'assets.db'),
    htmlGamesRoot: path.join(tmpDir, 'html-games'),
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    await fn({ baseUrl, tmpDir, dramaRoot });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(tmpDir, { recursive: true, force: true });
  }
}

test('parseChapterToStoryboard splits scenes and classifies dialogue/telepathy/narration', () => {
  const sb = parseChapterToStoryboard(`---
chapter_id: 1
---

# 第1章 测试

山林起雾。
‘这是独白。’
「你好。」
---
『神识传音。』
`, {
    chapterMeta: { chapter_id: 1, title: '测试', characters_present: ['徐恩贤'], locations_present: ['登仙乡'] },
    characters: [{ id: 'CHAR_01', name: '徐恩贤', variants: [{ id: 'v_default', prompt: 'blue robe' }] }],
    scenes: [{ id: 'LOC_01', name: '登仙乡', states: [{ id: 's_default', name: '常规', prompt: 'misty forest' }] }],
    glossary: { power_systems: { martial_arts: [], cultivation: [] } },
    project: { aspectRatio: '16:9', stylePrompt: 'dark anime' },
  });

  assert.equal(sb.scenes.length, 2);
  assert.ok(sb.shots.some((s) => s.audioType === 'narration' && s.dialogue === '这是独白。'));
  assert.ok(sb.shots.some((s) => s.audioType === 'dialogue' && s.dialogue === '你好。'));
  assert.ok(sb.shots.some((s) => s.audioType === 'telepathy' && s.dialogue === '神识传音。' && s.reverb === true));
  assert.ok(sb.shots[0].prompt.includes('widescreen 16:9'));
});

test('parseChapterToStoryboard splits long narration into <=10s Flow-ready unbroken shots', () => {
  const longNarration = '你能想象吗？一个普通上班族穿越到修仙世界，苦熬了整整五十年，最后竟然孤零零躺在病床上等死。眼前的白发老人叫徐恩贤，为了不让自己彻底发疯，每天都在心里默念同一句话。';
  const sb = parseChapterToStoryboard(`---\n‘${longNarration}’\n`, {
    chapterMeta: { chapter_id: 1, title: '长旁白拆分测试', characters_present: ['徐恩贤'], locations_present: ['木屋'] },
    characters: [{ id: 'CHAR_01', name: '徐恩贤', variants: [{ id: 'v_default', prompt: 'old man' }] }],
    scenes: [{ id: 'LOC_01', name: '木屋', states: [{ id: 's_default', name: '常规', prompt: 'wooden hut' }] }],
    glossary: { power_systems: { martial_arts: [], cultivation: [] } },
    project: { aspectRatio: '16:9', stylePrompt: 'photorealistic cinema' },
  });

  assert.ok(sb.shots.length >= 2, `expected >= 2 split shots, got ${sb.shots.length}`);
  for (const s of sb.shots) {
    assert.ok(s.durationSec <= 10, `shot ${s.id} durationSec ${s.durationSec} exceeds 10s`);
    assert.match(s.motionPrompt, /Single continuous unbroken shot, no cuts/);
    assert.match(s.motionPrompt, /Nobody on screen speaks/);
  }
});

test('speech split preserves sentence boundaries, wording, and pauses', () => {
  const first = '老人缓缓抬头，窗外的雪已经下了一整夜。';
  const second = '他听着远处的钟声，想起了五十年前的故乡。';
  const parts = splitSpeechToMaxDuration(first + second);
  assert.deepEqual(parts, [first, second]);
  const shot = {
    id: 'S01-01', durationSec: 8, audioType: 'narration', dialogue: first,
    visual: '老人靠在床头', motionAction: '他缓缓抬头，视线停在窗格上。',
  };
  const prompt = buildFlowMotionPrompt(shot);
  assert.match(prompt, /0–6s: 他缓缓抬头，视线停在窗格上。\n6–8s: .*Hold a stable final image/s);
  assert.ok(prompt.includes(shot.motionAction));
  // visual 是首帧状态而非动作预告：紧跟「事件只演一次 / 机位不换边」约束，避免相邻镜头重演同一事件、成片里车「倒着开」。
  assert.match(prompt, /Starting state \(as in the first frame\): 老人靠在床头\nThe first frame is the starting state, not a preview of the action: only the beats below happen, each exactly once\. For the whole shot the camera stays on the same side of the subject/s);
  // directing（机位与空间约束）紧跟 Camera 行，首帧提示词也拼进去，首帧构图先站对边。
  const directed = { ...shot, directing: '机位固定在车尾正后方偏左，只看到车尾和左侧车身。' };
  assert.match(buildFlowMotionPrompt(directed), /Camera: [^\n]*\nDirecting: 机位固定在车尾正后方偏左[^\n]*\nStarting state/s);
  assert.ok(composeShotPrompt({ shot: directed, chapterId: 1 }).includes(directed.directing));
  assert.ok(!composeShotPrompt({ shot, chapterId: 1 }).includes('Directing'));
  assert.match(prompt, /exactly once, including every written repetition and hesitation, with no added words/);
  assert.match(prompt, /Nobody on screen speaks/i);
  assert.match(buildFlowMotionPrompt({ ...shot, audioType: 'telepathy' }), /telepath.*voice/s);
});

test('Flow motion prompt lays motionAction beats end-to-end with a settle tail, voice timbre and ambience', () => {
  const shot = {
    id: 'S01-03', camera: '缓推', durationSec: 8, audioType: 'narration', speaker: '旁白',
    dialogue: '她推门进来。', visual: '女孩站在门口', sfx: '木门吱呀/风雪',
    motionAction: '女孩推门而入，带进一阵冷风。她走到床边，把箱子放下。',
  };
  const prompt = buildFlowMotionPrompt(shot, { project: { defaultNarratorVoice: 'Charon' } });
  assert.match(prompt, /^Single continuous unbroken shot, no cuts, no camera angle changes\.\nDuration: 8s\. Continue seamlessly from the provided first frame and preserve its framing, identities, wardrobe, lighting, color grade and positions\. Camera: slow dolly push-in\.\nStarting state \(as in the first frame\): 女孩站在门口\n/);
  assert.match(prompt, /0–3s: 女孩推门而入，带进一阵冷风。\n3–6s: 她走到床边，把箱子放下。\n6–8s: The camera eases to a stop and the action comes to rest; no new action begins\. Hold a stable final image\.\nAudio: An off-screen Mandarin narrator \(informative and calm male voice, Chinese movie-recap style\)\. Nobody on screen speaks; their mouths stay closed\. The narrator says only the following line, verbatim and exactly once, including every written repetition and hesitation, with no added words, at a clear natural pace, starting within the first 0\.5 seconds: "她推门进来。" After the line there is no more speech until the shot ends\./);
  assert.match(prompt, /Ambience: 木门吱呀\/风雪\. Keep sound effects subordinate to speech\. No background music, subtitles or on-screen text\.$/);
  // A single-sentence action starts on the first frame instead of a generic opening beat.
  assert.match(
    buildFlowMotionPrompt({ ...shot, camera: '固定', motionAction: '她放下箱子。' }),
    /0–6s: 她放下箱子。\n6–8s: The action comes to rest; no new action begins\. Hold a stable final image on the locked frame\./,
  );
  // Author-timed beats pass through untouched; too many sentences merge instead of becoming sub-second segments.
  assert.match(buildFlowMotionPrompt({ ...shot, motionAction: '0-2s: 门被推开。\n2-8s: 她走到床边。' }), /0-2s: 门被推开。\n2-8s: 她走到床边。\nAudio:/);
  assert.match(buildFlowMotionPrompt({ ...shot, durationSec: 4, motionAction: '一。二。三。四。五。' }), /0–2s: 一。二。三。\n2–3s: 四。五。\n3–4s: The camera eases to a stop/);
  assert.match(buildFlowMotionPrompt({ ...shot, durationSec: 4, motionAction: '一;二;三;四;五;' }), /0–2s: 一；二；三\n2–3s: 四；五\n/);
  assert.match(buildFlowMotionPrompt({ ...shot, durationSec: 3, motionAction: '她放下箱子。' }), /0–3s: 她放下箱子。\nAudio:/);
  // Dialogue speakers carry their bound Flow voice as a written timbre.
  const spoken = buildFlowMotionPrompt({ ...shot, audioType: 'dialogue', speaker: '徐恩贤', dialogue: '你来了。' }, {
    characters: [{ id: 'CHAR_01', name: '徐恩贤', voiceId: 'Schedar', voiceStyle: '沙哑虚弱' }],
  });
  assert.match(spoken, /Only 徐恩贤 speaks in Mandarin \(even and understated male voice; 沙哑虚弱\), with synchronized lips\. Every other character stays silent\. 徐恩贤 says only the following line, verbatim and exactly once, .*?: "你来了。" After the line there is no more speech until the shot ends\./);
});

test('the spoken line handed to Flow is tidied without changing a word', () => {
  assert.equal(spokenLineForFlow('一道诡异白光闪过，一整车七个人，'), '一道诡异白光闪过，一整车七个人。');
  assert.equal(spokenLineForFlow('「哎呀，头疼啊…。」'), '哎呀，头疼啊…。');
  assert.equal(spokenLineForFlow('这五十年他不是没拼过——硬着头皮学语言、盖茅屋，'), '这五十年他不是没拼过，硬着头皮学语言、盖茅屋。');
  assert.equal(spokenLineForFlow('上班族徐恩贤穿进修仙界，苦熬了五十年。'), '上班族徐恩贤穿进修仙界，苦熬了五十年。');
  assert.equal(spokenLineForFlow('…'), '…');
  const repeated = buildFlowMotionPrompt({ id: 'S04-03', durationSec: 4, audioType: 'dialogue', speaker: '徐恩贤', dialogue: '我是，地球，地球……。' });
  assert.match(repeated, /exactly once, including every written repetition and hesitation, with no added words[^:]*: "我是，地球，地球……。"/u);
  const fragment = '这五十年他不是没拼过——硬着头皮学语言、盖茅屋，';
  assert.equal(spokenText(spokenLineForFlow(fragment)), spokenText(fragment));
  // A comma-ended fragment is quoted as a finished sentence, so Veo does not repeat the last clause to finish it.
  const prompt = buildFlowMotionPrompt({ durationSec: 5, audioType: 'narration', dialogue: '结果呢？配方被偷走砸了饭碗，' });
  assert.match(prompt, /starting within the first 0\.5 seconds: "结果呢？配方被偷走砸了饭碗。" After the line there is no more speech until the shot ends\./);
  // Crowd lines take the plural; silent shots state it and carry no quoted line.
  assert.match(buildFlowMotionPrompt({ durationSec: 4, audioType: 'dialogue', speaker: '众人', dialogue: '杀！' }), /They say only the following line[^:]*: "杀！" After the line/);
  const silent = buildFlowMotionPrompt({ durationSec: 4 });
  assert.match(silent, /Audio: Nobody on screen speaks; their mouths stay closed\. Ambient sound only\./);
  assert.doesNotMatch(silent, /following line/);
  // The flow plan accepts the tidied wording, because that is what the template writes into the prompt.
  const dashed = { id: 'S05-01', durationSec: 4, audioType: 'dialogue', speaker: '徐恩贤', dialogue: '咳啊！呼—啊！' };
  assert.doesNotThrow(() => planFlowShot({ ...dashed, motionPrompt: buildFlowMotionPrompt(dashed) }));
  assert.throws(() => planFlowShot({ ...dashed, motionPrompt: 'no line here' }), /缺少完整台词/);
});

test('only machine-written Flow prompts are treated as regenerable', () => {
  const legacy = 'Single continuous unbroken shot, no cuts, no camera angle changes.\n0–2s: Continue smoothly from the provided first frame and establish the initial movement.';
  assert.equal(isAutoMotionPrompt({ motionPrompt: 'Single continuous unbroken shot, no cuts. 手写分镜提示。' }), false);
  assert.equal(isAutoMotionPrompt({ motionPrompt: legacy }), true);
  assert.equal(isAutoMotionPrompt({ motionPrompt: buildFlowMotionPrompt({ durationSec: 5 }), motionPromptAuto: true }), true);
  assert.equal(isAutoMotionPrompt({ motionPrompt: buildFlowMotionPrompt({ durationSec: 5 }) }), false);
});

test('Flow preflight requires complete speech and enough time without silently extending the shot', () => {
  const dialogue = '老人缓缓抬头，窗外的雪已经下了一整夜。';
  const shot = { id: 'S01-01', durationSec: 8, audioType: 'narration', dialogue };
  assert.equal(planFlowShot({ ...shot, motionPrompt: buildFlowMotionPrompt(shot) }), 8);
  assert.throws(() => planFlowShot({ ...shot, motionPrompt: dialogue.slice(0, 8) }), /完整台词/);
  assert.throws(() => planFlowShot({ ...shot, durationSec: 3, motionPrompt: dialogue }), /至少需要/);
  assert.throws(() => planFlowShot({ ...shot, durationSec: 11, motionPrompt: dialogue }), /10 秒内/);
  const long = dialogue.repeat(4);
  assert.throws(() => planFlowShot({ ...shot, dialogue: long, motionPrompt: long }), /拆成/);
  assert.ok(minimumShotSeconds('再见，他说。好吧。') > minimumShotSeconds('再见他说好吧') - 1);
});

test('composeShotPrompt merges project style, scene state, character variant, and vfxCue', () => {
  const prompt = composeShotPrompt({
    project: { aspectRatio: '16:9', stylePrompt: 'ink anime' },
    shot: { sceneStateId: 'LOC_01:s1', characterIds: [{ characterId: 'CHAR_01', variantId: 'v1' }], vfxCue: '三花聚顶', shotType: '特写', camera: '缓推', visual: '剑意凝聚' },
    characters: [{ id: 'CHAR_01', name: '徐恩贤', variants: [{ id: 'v1', prompt: 'young swordsman' }] }],
    scenes: [{ id: 'LOC_01', name: '登仙乡', states: [{ id: 's1', prompt: 'bamboo mist' }] }],
  });
  assert.match(prompt, /widescreen 16:9/);
  assert.match(prompt, /ink anime/);
  assert.match(prompt, /bamboo mist/);
  assert.match(prompt, /young swordsman/);
  assert.match(prompt, /三花聚顶/);
  assert.doesNotMatch(prompt, /slow dolly push-in/);
});

test('composeShotPrompt injects bound props between characters and camera, skipping unknown ids', () => {
  const base = { project: { aspectRatio: '16:9' }, characters: [], scenes: [] };
  const props = [
    { id: 'PROP_01', name: '银色公司SUV', prompt: '黑色车窗的银灰色七座SUV，车头有公司徽标' },
    { id: 'PROP_02', name: '线装秘籍', desc: '泛黄线装册子' },
    { id: 'PROP_03', name: '竹篮' },
  ];
  const prompt = composeShotPrompt({ ...base, props, shot: { propIds: ['PROP_01', 'PROP_02', 'PROP_03', 'PROP_99'], visual: '车停在泥泞中' } });
  assert.match(prompt, /道具「银色公司SUV」：黑色车窗的银灰色七座SUV/);
  assert.match(prompt, /道具「线装秘籍」：泛黄线装册子/);
  assert.match(prompt, /道具「竹篮」/);
  assert.doesNotMatch(prompt, /PROP_99/);
  assert.ok(prompt.indexOf('银色公司SUV') < prompt.indexOf('车停在泥泞中'), 'props come before the shot description');
  assert.equal(composeShotPrompt({ ...base, props, shot: { propIds: ['PROP_01', 'PROP_01'] } }).split('银色公司SUV').length - 1, 1);
});

test('composeShotPrompt emits white-model color legend and findShotColorCollisions catches same-family hues', () => {
  const prompt = composeShotPrompt({
    project: { aspectRatio: '16:9' },
    characters: [
      { id: 'CHAR_01', name: '徐知远', color: 'blue', variants: [{ id: 'v_default', prompt: '蓝衬衫青年' }] },
      { id: 'CHAR_02', name: '金承岳', color: 'red', variants: [{ id: 'v_default', prompt: '军绿夹克中年' }] },
    ],
    scenes: [],
    props: [{ id: 'PROP_04', name: '竹篮煮土豆', color: 'green', desc: '竹篮' }],
    shot: {
      characterIds: ['CHAR_01', 'CHAR_02'],
      propIds: ['PROP_04'],
      whiteModelUrl: '/files/drama/test/media/white-model/001/S01-03.png',
      visual: '徐知远与金承岳同框',
    },
  });
  assert.match(prompt, /白模颜色指定：蓝色角色=徐知远、红色角色=金承岳、翠绿色道具=竹篮煮土豆/);
  const perShotPrompt = composeShotPrompt({
    project: { aspectRatio: '16:9' },
    characters: [
      { id: 'CHAR_01', name: '徐知远', variants: [{ id: 'v_default', prompt: '蓝衬衫青年' }] },
      { id: 'CHAR_02', name: '金承岳', variants: [{ id: 'v_default', prompt: '军绿夹克中年' }] },
    ],
    scenes: [],
    props: [],
    shot: {
      characterIds: ['CHAR_01', 'CHAR_02'],
      whiteModelUrl: '/files/drama/test/media/white-model/001/S01-04.png',
      whiteModelColors: { CHAR_01: 'red', CHAR_02: 'cyan' },
      visual: '红衣徐知远对视天青色金承岳',
    },
  });
  assert.match(perShotPrompt, /白模颜色指定：红色角色=徐知远、天青色角色=金承岳/);
  assert.equal(resolveWhiteModelColorLabel('orange'), '橙色');
  assert.equal(findShotColorCollisions([
    { id: 'CHAR_01', color: 'blue' }, { id: 'CHAR_02', color: 'red' }, { id: 'CHAR_03', color: 'orange' },
    { id: 'CHAR_04', color: 'cyan' }, { id: 'CHAR_05', color: 'plum' }, { id: 'CHAR_06', color: 'green' },
    { id: 'CHAR_07', color: 'rose' }, { id: 'PROP_01', color: 'slate' },
  ]).length, 0);
  assert.equal(findShotColorCollisions([
    { id: 'CHAR_02', color: 'red' }, { id: 'CHAR_85', color: 'coral' },
  ]).length, 1);
});

test('drama API stores a props table and keeps shot propIds through storyboard saves', async () => {
  await withDramaServer(async ({ baseUrl, tmpDir }) => {
    const sourceDir = await createSampleSourcePackage(tmpDir);
    const importRes = await fetch(`${baseUrl}/api/drama/projects/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceDir, slug: 'prop-drama' }),
    });
    assert.equal(importRes.status, 201);
    const project = `${baseUrl}/api/drama/projects/prop-drama`;

    // Fresh project: no props yet
    const bundleRes = await fetch(project);
    assert.deepEqual((await bundleRes.json()).props, []);

    const putProps = (props) => fetch(`${project}/props`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ props }),
    });

    // Bad payload / bad id are rejected without touching disk
    assert.equal((await fetch(`${project}/props`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ props: 'x' }) })).status, 400);
    assert.equal((await putProps([{ id: 'ITEM_1', name: 'x' }])).status, 400);
    assert.equal((await putProps([{ id: 'PROP_05', name: 'a' }, { id: 'PROP_05', name: 'b' }])).status, 400, 'duplicate ids are rejected');

    const saved = await putProps([
      { id: 'PROP_01', name: '银色公司SUV', category: '载具', desc: '公司配车', prompt: '银灰色七座SUV', aliases: ['SUV', ' 公司车 '], refImageUrl: '/files/drama/prop-drama/media/prop-PROP_01.png', junk: 'dropped' },
      { name: '竹篮' },
    ]);
    assert.equal(saved.status, 200);
    const savedProps = (await saved.json()).props;
    assert.deepEqual(savedProps[0], {
      id: 'PROP_01', name: '银色公司SUV', category: '载具', desc: '公司配车', prompt: '银灰色七座SUV',
      aliases: ['SUV', '公司车'], refImageUrl: '/files/drama/prop-drama/media/prop-PROP_01.png', generatedAt: '',
    });
    assert.equal(savedProps[1].id, 'PROP_02');
    assert.equal(savedProps[1].name, '竹篮');
    assert.deepEqual(JSON.parse(await readFile(path.join(dramaRootOf(tmpDir), 'props.json'), 'utf8')), savedProps);

    const reloaded = await (await fetch(project)).json();
    assert.equal(reloaded.props.length, 2);

    // PATCH /props/:propId persists reusable 3D white-model specs (model, shape, size, scale, attach)
    const patchRes = await fetch(`${project}/props/PROP_01`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shape: 'suv',
        model: 'hgame-assets-cn/built/models/prop_vehicle/prop_polygonmilitary_sk_veh_suv_01.glb',
        size: [1.9, 4.7, 1.75],
        scale: 1,
        attach: { bone: 'hand_r', offset: [0.02, 0.05, 0], grip: 0.18, rot: [34, 0, -22] },
      }),
    });
    assert.equal(patchRes.status, 200);
    const patched = (await patchRes.json()).prop;
    assert.equal(patched.shape, 'suv');
    assert.equal(patched.model, 'hgame-assets-cn/built/models/prop_vehicle/prop_polygonmilitary_sk_veh_suv_01.glb');
    assert.deepEqual(patched.size, [1.9, 4.7, 1.75]);
    assert.equal(patched.scale, 1);
    assert.deepEqual(patched.attach, { bone: 'hand_r', offset: [0.02, 0.05, 0], grip: 0.18, rot: [34, 0, -22] });

    // Storyboard save keeps propIds, drops malformed ids, and composes the prop into an empty prompt
    const parse = await fetch(`${project}/storyboards/1/auto-parse`, { method: 'POST' });
    assert.equal(parse.status, 200);
    const sb = await parse.json();
    assert.ok(Array.isArray(sb.shots) && sb.shots.length >= 2);
    const save = await fetch(`${project}/storyboards/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...sb,
        shots: [
          { ...sb.shots[0], propIds: ['PROP_01', 'bad id', '', 'PROP_99'], prompt: '' },
          { ...sb.shots[1], prompt: '人工编写的镜头提示词' },
        ],
      }),
    });
    assert.equal(save.status, 200);
    const shots = (await save.json()).shots;
    assert.deepEqual(shots[0].propIds, ['PROP_01', 'PROP_99'], 'well-formed ids are kept even if unregistered');
    assert.match(shots[0].prompt, /道具「银色公司SUV」：银灰色七座SUV/);
    assert.deepEqual(shots[1].propIds, []);
  });
});

function dramaRootOf(tmpDir) {
  return path.join(tmpDir, 'drama', 'prop-drama');
}

test('shot environment uses the selected scene state and stays separate from scene art instructions', () => {
  const scenes = [
    { id: 'LOC_10', name: '山路', states: [{ id: 's_default', prompt: '湿岩山路' }] },
    {
      id: 'LOC_14',
      name: '普通集市',
      desc: '青石市街与木铺',
      states: [
        { id: 's_default', name: '白天', prompt: '白天摊位' },
        { id: 's_dusk', name: '黄昏', prompt: '街尾斜阳', generationPrompt: '16:9 普通直线透视空镜, no people' },
        { id: 's_old', name: '旧图', prompt: '2:1宽幅360度等距柱状全景图，严格空镜无任何人物' },
      ],
    },
  ];
  const promptFor = (sceneStateId, locationId) => composeShotPrompt({
    scenes,
    shot: { sceneStateId, locationId, shotType: '大远景', visual: '徐恩贤在街边停步' },
  });
  assert.match(promptFor('LOC_14:s_dusk'), /街尾斜阳.*徐恩贤在街边停步/);
  assert.doesNotMatch(promptFor('LOC_14:s_dusk'), /空镜|no people|panoramic|白天摊位/);
  assert.match(promptFor('s_default', 'LOC_14'), /白天摊位/);
  assert.doesNotMatch(promptFor('s_default', 'LOC_14'), /湿岩山路/);
  assert.match(promptFor('LOC_14:s_old'), /青石市街与木铺/);
  assert.doesNotMatch(promptFor('LOC_14:s_old'), /360度|无任何人物/);
  assert.doesNotMatch(promptFor('LOC_14:missing'), /白天摊位|湿岩山路/);
});

test('storyboard selects the chapter look and uses the shot description without the six-view layout', () => {
  const chapters = [1, 2, 8];
  const characters = [{
    id: 'CHAR_01',
    name: '徐恩贤',
    variants: [
      { id: 'elder', shotPrompt: '灰褐冬袍', storyboardChapters: [1] },
      { id: 'modern', prompt: '四栏六视图，深灰影棚', shotPrompt: '浅蓝纯棉衬衫', storyboardChapters: [2, 7] },
    ],
  }];
  const shots = chapters.map((chapter_id) => parseChapterToStoryboard('‘这是独白。’', {
    chapterMeta: { chapter_id },
    characters,
  }).shots[0]);

  assert.deepEqual(shots.map((shot) => shot.characterIds[0].variantId), ['elder', 'modern', '']);
  assert.match(shots[1].prompt, /浅蓝纯棉衬衫/);
  assert.doesNotMatch(shots[1].prompt, /六视图|影棚|灰褐冬袍/);
  assert.doesNotMatch(shots[2].prompt, /浅蓝纯棉衬衫|灰褐冬袍/);
  assert.match(composeShotPrompt({
    shot: { characterIds: [{ characterId: 'CHAR_01', variantId: 'modern' }] },
    characters,
  }), /浅蓝纯棉衬衫/);
});

test('shot prompts prefer an explicit look, then a unique chapter look', () => {
  const characters = [{
    id: 'CHAR_01',
    name: '徐恩贤',
    variants: [
      { id: 'elder', shotPrompt: '灰褐冬袍', storyboardChapters: [1, 3] },
      { id: 'modern', shotPrompt: '浅蓝纯棉衬衫', storyboardChapters: [2, 3] },
    ],
  }];
  const promptFor = (chapterId, binding) => composeShotPrompt({
    chapterId, shot: { characterIds: [binding] }, characters,
  });
  assert.match(promptFor(2, 'CHAR_01'), /浅蓝纯棉衬衫/);
  assert.match(promptFor(2, { characterId: 'CHAR_01', variantId: 'elder' }), /灰褐冬袍/);
  assert.doesNotMatch(promptFor(3, 'CHAR_01'), /灰褐冬袍|浅蓝纯棉衬衫/);

  for (const variant of characters[0].variants) delete variant.storyboardChapters;
  assert.doesNotMatch(promptFor(2, 'CHAR_01'), /灰褐冬袍|浅蓝纯棉衬衫/);

  characters[0].variants = [
    { id: 'elder', prompt: '灰褐冬袍' },
    { id: 'modern', prompt: '浅蓝纯棉衬衫' },
  ];
  assert.match(promptFor(2, 'CHAR_01'), /灰褐冬袍/);
});

test('drama API imports package, persists variants & storyboards, serves media, and blocks traversal', async () => {
  await withDramaServer(async ({ baseUrl, tmpDir }) => {
    const sourceDir = await createSampleSourcePackage(tmpDir);

    // 1. HTML exposes #drama workspace, header project/chapter pickers, and locks 16:9 without ratio selector
    const html = await (await fetch(`${baseUrl}/`)).text();
    assert.match(html, /id="nav-drama"/);
    assert.match(html, /data-workspace="drama"/);
    assert.match(html, /id="drama-view"/);
    assert.match(html, /id="drama-project-select"/);
    assert.match(html, /id="drama-chapter-search"/);
    assert.doesNotMatch(html, /id="drama-ratio-select"/);
    assert.doesNotMatch(html, /data-drama-tab="chapters"/);
    assert.doesNotMatch(html, /data-drama-tab="glossary"/);
    for (const sub of ['source', 'storyboard', 'characters', 'scenes']) {
      assert.match(html, new RegExp(`data-drama-tab="${sub}"`));
    }
    assert.match(html, /hgame-drama\.js/);

    // 2. Import package
    const importRes = await fetch(`${baseUrl}/api/drama/projects/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceDir, slug: 'test-drama', aspectRatio: '16:9' }),
    });
    assert.equal(importRes.status, 201);
    const imported = await importRes.json();
    assert.equal(imported.slug, 'test-drama');
    assert.equal(imported.project.aspectRatio, '16:9');
    assert.equal(imported.counts.chapters, 1);

    // 3. List & fetch bundle
    const listData = await (await fetch(`${baseUrl}/api/drama/projects`)).json();
    assert.equal(listData.projects.length, 1);
    assert.equal(listData.projects[0].id, 'test-drama');

    const bundle = await (await fetch(`${baseUrl}/api/drama/projects/test-drama`)).json();
    assert.equal(bundle.chapters.length, 1);
    assert.equal(bundle.characters.length, 2);
    assert.equal(bundle.scenes.length, 1);

    // 4. Update character variants & scene states (including six-view & reference images)
    bundle.characters[0].voiceId = 'Aoede';
    bundle.characters[0].voiceStyle = 'calm resolute young man';
    bundle.characters[0].height = 1.75;
    bundle.characters[0].build = 'male';
    bundle.characters[0].color = 'blue';
    bundle.characters[0].variants[0].sixViewUrl = '/files/drama/test-drama/media/default-sixview.png';
    bundle.characters[0].variants[0].referenceImages = ['/files/drama/test-drama/media/ref1.png'];
    bundle.characters[0].variants[0].generatedAt = '2026-11-30T12:00:00.000Z';
    bundle.characters[0].variants.push({
      id: 'v_martial',
      name: '武者造型',
      cycleRange: '第1-3轮',
      height: 1.82,
      build: 'broad',
      prompt: 'black martial robe',
      shotPrompt: 'a broad black sash over a charcoal robe',
      storyboardChapters: [1, 1, 2, 0, -4, 2.5, 'bad'],
      refImageUrl: '/files/drama/test-drama/media/martial-sixview.png',
      referenceImages: ['/files/drama/test-drama/media/ref2.png', '/files/drama/test-drama/media/ref3.png'],
    });
    bundle.characters[1].template = 'golem';
    bundle.characters[1].height = 8.8;
    bundle.characters[1].size = [4.4, 2.8, 8.8];
    bundle.characters[1].tails = 3;
    bundle.characters[1].heads = 2;
    const charSave = await fetch(`${baseUrl}/api/drama/projects/test-drama/characters`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ characters: bundle.characters }),
    });
    assert.equal(charSave.status, 200);
    const charData = await charSave.json();
    assert.equal(charData.characters[0].voiceId, 'Aoede');
    assert.equal(charData.characters[0].voiceStyle, 'calm resolute young man');
    assert.equal(charData.characters[0].height, 1.75);
    assert.equal(charData.characters[0].build, 'male');
    assert.equal(charData.characters[0].color, 'blue');
    assert.equal(charData.characters[0].variants[1].height, 1.82);
    assert.equal(charData.characters[0].variants[1].build, 'broad');
    assert.equal(charData.characters[1].template, 'golem');
    assert.equal(charData.characters[1].height, 8.8);
    assert.deepEqual(charData.characters[1].size, [4.4, 2.8, 8.8]);
    assert.equal(charData.characters[1].tails, 3);
    assert.equal(charData.characters[1].heads, 2);
    assert.equal(charData.characters[0].variants.length, 2);
    assert.equal(charData.characters[0].variants[0].sixViewUrl, '/files/drama/test-drama/media/default-sixview.png');
    assert.equal(charData.characters[0].variants[0].refImageUrl, '/files/drama/test-drama/media/default-sixview.png');
    assert.deepEqual(charData.characters[0].variants[0].referenceImages, ['/files/drama/test-drama/media/ref1.png']);
    assert.equal(charData.characters[0].variants[0].generatedAt, '2026-11-30T12:00:00.000Z');
    assert.equal(charData.characters[0].variants[1].sixViewUrl, '/files/drama/test-drama/media/martial-sixview.png');
    assert.deepEqual(charData.characters[0].variants[1].referenceImages, ['/files/drama/test-drama/media/ref2.png', '/files/drama/test-drama/media/ref3.png']);

    assert.equal(charData.characters[0].variants[1].shotPrompt, 'a broad black sash over a charcoal robe');
    assert.deepEqual(charData.characters[0].variants[1].storyboardChapters, [1, 2]);
    assert.equal((await (await fetch(`${baseUrl}/api/drama/projects/test-drama`)).json()).characters[0].variants[1].shotPrompt, 'a broad black sash over a charcoal robe');

    // 4b. PATCH single character white-model specs (character default, variant override, clearVariantSpecs, 404)
    const patchChar = await fetch(`${baseUrl}/api/drama/projects/test-drama/characters/${encodeURIComponent(charData.characters[1].id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ template: 'fox', height: 5.4, size: [4.6, 7.8, 5.4], tails: 3, color: 'coral' }),
    });
    assert.equal(patchChar.status, 200);
    const patchedChar = (await patchChar.json()).character;
    assert.equal(patchedChar.template, 'fox');
    assert.equal(patchedChar.height, 5.4);
    assert.deepEqual(patchedChar.size, [4.6, 7.8, 5.4]);
    assert.equal(patchedChar.tails, 3);
    assert.equal(patchedChar.heads, undefined);

    const patchVar = await fetch(`${baseUrl}/api/drama/projects/test-drama/characters/${encodeURIComponent(charData.characters[0].id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variantId: 'v_martial', height: 1.85, build: 'broad' }),
    });
    assert.equal(patchVar.status, 200);
    assert.equal((await patchVar.json()).character.variants[1].height, 1.85);

    const clearVar = await fetch(`${baseUrl}/api/drama/projects/test-drama/characters/${encodeURIComponent(charData.characters[0].id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ variantId: 'v_martial', clearVariantSpecs: true }),
    });
    assert.equal(clearVar.status, 200);
    assert.equal((await clearVar.json()).character.variants[1].height, undefined);

    const missingChar = await fetch(`${baseUrl}/api/drama/projects/test-drama/characters/NO_SUCH_CHAR`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ height: 1.7 }),
    });
    assert.equal(missingChar.status, 404);

    const sceneState = bundle.scenes[0].states[0];
    sceneState.prompt = '古松与薄雾';
    sceneState.generationPrompt = '16:9 普通直线透视空镜';
    sceneState.generatedAt = '2026-11-30T12:00:00.000Z';
    sceneState.refImageUrl = '/files/drama/test-drama/media/forest.png';
    // 光照锁定：同一场景状态的所有镜头共用一段光位/色温描述，随场景表保存
    sceneState.lighting = '低角度暖金逆光，面部比背景亮部暗一档';
    const sceneSave = await fetch(`${baseUrl}/api/drama/projects/test-drama/scenes`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenes: bundle.scenes }),
    });
    assert.equal(sceneSave.status, 200);
    const savedScene = (await sceneSave.json()).scenes[0].states[0];
    const persistedScene = (await (await fetch(`${baseUrl}/api/drama/projects/test-drama`)).json()).scenes[0].states[0];
    for (const state of [savedScene, persistedScene]) {
      assert.equal(state.generationPrompt, sceneState.generationPrompt);
      assert.equal(state.generatedAt, sceneState.generatedAt);
      assert.equal(state.prompt, sceneState.prompt);
      assert.equal(state.refImageUrl, sceneState.refImageUrl);
      assert.equal(state.lighting, sceneState.lighting);
    }

    // 5. Auto-parse chapter 1 storyboard
    const sbRes = await fetch(`${baseUrl}/api/drama/projects/test-drama/storyboards/1/auto-parse`, {
      method: 'POST',
    });
    assert.equal(sbRes.status, 200);
    const sb = await sbRes.json();
    assert.equal(sb.scenes.length, 2);
    assert.equal(sb.shots.length, 3);
    assert.deepEqual(sb.shots.map((s) => s.audioType), ['narration', 'dialogue', 'telepathy']);
    assert.equal(sb.chapter.status, 'outlined');
    assert.equal(sb.chapter.shotCount, sb.shots.length);
    assert.ok(Array.isArray(sb.projectCharacters));
    assert.ok(Array.isArray(sb.projectScenes));
    assert.ok(sb.shots.some((s) => s.vfxCue.includes('三花聚顶')));
    assert.ok(sb.shots.every((shot) => shot.prompt.includes('古松与薄雾')));
    assert.ok(sb.shots.every((shot) => !shot.prompt.includes('普通直线透视空镜')));
    assert.ok(sb.shots.every((shot) => shot.motionPromptAuto === true));
    assert.ok(sb.shots.every((shot) => /Continue seamlessly from the provided first frame/u.test(shot.motionPrompt)));

    const storyboardUrl = `${baseUrl}/api/drama/projects/test-drama/storyboards/1`;
    const retiredSpeech = await fetch(`${storyboardUrl}/production/speech`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{',
    });
    assert.equal(retiredSpeech.status, 404);
    const storedShots = (await (await fetch(storyboardUrl)).json()).shots;
    assert.ok(storedShots.every(shot => !('speechAvailable' in shot) && !('speechAudio' in shot) && !('audioUrl' in shot)));

    const manualBinding = [{ characterId: charData.characters[0].id, variantId: 'v_default' }];
    const savedStoryboard = await fetch(`${baseUrl}/api/drama/projects/test-drama/storyboards/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...sb,
        shots: [
          { ...sb.shots[0], characterIds: [charData.characters[0].id], prompt: '', audioUrl: '/files/drama/test-drama/media/old.wav' },
          { ...sb.shots[1], characterIds: manualBinding, prompt: '人工编写的镜头提示词', directing: '机位固定在车尾正后方偏左，只看到车尾和左侧车身。' },
        ],
      }),
    });
    assert.equal(savedStoryboard.status, 200);
    const savedShots = (await savedStoryboard.json()).shots;
    assert.ok(!('audioUrl' in savedShots[0]));
    assert.match(savedShots[0].prompt, /a broad black sash over a charcoal robe/);
    assert.deepEqual(savedShots[1].characterIds, manualBinding);
    assert.equal(savedShots[1].prompt, '人工编写的镜头提示词');
    // 机位与空间约束随分镜保存，并进入自动版视频提示词
    assert.equal(savedShots[1].directing, '机位固定在车尾正后方偏左，只看到车尾和左侧车身。');
    assert.match(savedShots[1].motionPrompt, /Camera: [^\n]*\nDirecting: 机位固定在车尾正后方偏左/);

    // Hand-written motion prompts survive saves; legacy template ones are upgraded and stamped as machine-written.
    const handWritten = 'Single continuous unbroken shot, no cuts. 手写：镜头缓缓推近，老人睁眼。';
    const legacy = 'Single continuous unbroken shot, no cuts, no camera angle changes.\n0–2s: Continue smoothly from the provided first frame and establish the initial movement.';
    const savedMotion = await fetch(`${baseUrl}/api/drama/projects/test-drama/storyboards/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...sb,
        shots: [
          { ...sb.shots[0], motionPrompt: handWritten, motionPromptAuto: false },
          { ...sb.shots[1], motionPrompt: legacy },
        ],
      }),
    });
    assert.equal(savedMotion.status, 200);
    const [keptMotion, upgradedMotion] = (await savedMotion.json()).shots;
    assert.equal(keptMotion.motionPrompt, handWritten);
    assert.equal(keptMotion.motionPromptAuto, undefined);
    assert.match(upgradedMotion.motionPrompt, /Continue seamlessly from the provided first frame/);
    assert.doesNotMatch(upgradedMotion.motionPrompt, /establish the initial movement/);
    assert.equal(upgradedMotion.motionPromptAuto, true);

    // Speech check results written by drama-ops survive saves; unknown fields are stripped
    const savedSpeech = await fetch(`${baseUrl}/api/drama/projects/test-drama/storyboards/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...sb,
        shots: [{ ...sb.shots[0], speechCheck: { start: 0.77, end: 6.85, duration: 9.009, status: 'fail', transcript: '多说了', insertions: 2, junk: 'x' } }],
      }),
    });
    assert.equal(savedSpeech.status, 200);
    const [checkedShot] = (await savedSpeech.json()).shots;
    assert.deepEqual(checkedShot.speechCheck, {
      start: 0.77, end: 6.85, duration: 9.009, status: 'fail', transcript: '多说了', expected: '',
      substitutions: 0, deletions: 0, insertions: 2, repeat: '', checkedAt: '', trimmed: false,
    });

    const saveSpeech = (shot) => fetch(`${baseUrl}/api/drama/projects/test-drama/storyboards/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...sb, shots: [shot] }),
    });
    const narration = '等到天色破晓时，老人终于慢慢睁开了眼睛。';
    // Comic mode (no videoUrl) does not cap shot duration or speech length at 10s
    const comicLong = await saveSpeech({ ...sb.shots[0], durationSec: 8, dialogue: narration.repeat(3), videoUrl: '' });
    assert.equal(comicLong.status, 200);
    const [comicLongShot] = (await comicLong.json()).shots;
    assert.equal(comicLongShot.durationSec, minimumShotSeconds(narration.repeat(3)));
    const comicBeyondCap = await saveSpeech({ ...sb.shots[0], durationSec: 12, dialogue: narration, videoUrl: '' });
    assert.equal(comicBeyondCap.status, 200);
    assert.equal((await comicBeyondCap.json()).shots[0].durationSec, 12);
    // Shots with videoUrl still enforce the 10s Flow video cap
    const videoTooLong = await saveSpeech({ ...sb.shots[0], durationSec: 8, dialogue: narration.repeat(3), videoUrl: '/files/drama/test-drama/media/clip.mp4' });
    assert.equal(videoTooLong.status, 400);
    const videoBeyondCap = await saveSpeech({ ...sb.shots[0], durationSec: 12, dialogue: narration, videoUrl: '/files/drama/test-drama/media/clip.mp4' });
    assert.equal(videoBeyondCap.status, 400);
    const retimed = await saveSpeech({ ...sb.shots[0], durationSec: 3, dialogue: narration, motionPrompt: '' });
    assert.equal(retimed.status, 200);
    const [timedShot] = (await retimed.json()).shots;
    assert.equal(timedShot.durationSec, minimumShotSeconds(narration));
    assert.equal(planFlowShot(timedShot), timedShot.durationSec);

    // 6. Upload PNG media and read via /files/drama/
    const uploadRes = await fetch(`${baseUrl}/api/drama/projects/test-drama/media?filename=kf.png&kind=kf`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: tinyPng,
    });
    assert.equal(uploadRes.status, 201);
    const uploaded = await uploadRes.json();
    assert.match(uploaded.url, /^\/files\/drama\/test-drama\/media\/.+\.png$/);
    const fetchedMedia = await fetch(`${baseUrl}${uploaded.url}`);
    assert.equal(fetchedMedia.status, 200);
    assert.deepEqual(Buffer.from(await fetchedMedia.arrayBuffer()), tinyPng);

    // 7. Path traversal / invalid slug blocked
    const badSlug = await fetch(`${baseUrl}/api/drama/projects/..%2Fetc`);
    assert.ok(badSlug.status === 400 || badSlug.status === 404);
    const badFile = await fetch(`${baseUrl}/files/drama/test-drama/../../package.json`);
    assert.ok(badFile.status === 403 || badFile.status === 404);

    // 8. Frontend script omits storyboard voice badges, uses name-only entity chips, no params column, and the bare media lightbox
    const dramaJs = await (await fetch(`${baseUrl}/js/hgame-drama.js`)).text();
    assert.doesNotMatch(dramaJs, /drama-voice-tag|resolveShotVoiceInfo/);
    assert.doesNotMatch(dramaJs, /drama-sb-params|col-params/);
    // 画面 column click only enlarges the keyframe image; 视频 column opens the clip with a progress bar and nothing else
    assert.match(dramaJs, /col-wm/);
    assert.match(dramaJs, /col-video/);
    assert.match(dramaJs, /const SHOW_STORYBOARD_VIDEO = false;/);
    assert.ok(dramaJs.includes('colspan="${SHOW_STORYBOARD_VIDEO ? 7 : 6}"'));
    assert.ok(dramaJs.includes('label: group.scene.name'));
    assert.ok(dramaJs.includes('label: ch.name'));
    assert.match(dramaJs, /openMediaLightbox/);
    assert.match(dramaJs, /drama-lightbox-bar/);
    assert.doesNotMatch(dramaJs, /openStoryboardPreviewModal|openVideoPopup|drama-preview-scrubber|drama-preview-pill/);
    // Preview opens only the contiguous location/state group shown below its summary row.
    assert.match(dramaJs, /data-scene-row/);
    assert.ok(dramaJs.includes('/scene-runs/${encodeURIComponent(group.shots[0].id)}/merge`') && dramaJs.includes("{ method: 'POST' }"));
    assert.doesNotMatch(dramaJs, /drama-sb-bar|drama-preview-all-btn/);
    // Scene state shows its lighting lock (the one lighting description every shot of that state must follow)
    assert.match(dramaJs, /activeState\.lighting/);
    assert.match(dramaJs, /光照锁定/);
    // Source reader renders a VS Code style line-number gutter
    assert.match(dramaJs, /drama-src-ln/);
    // Storyboard table uses fixed entity/media columns without redundant scene color bands and supports resizable long audio boxes
    assert.doesNotMatch(dramaJs, /drama-scene-band/);
    assert.match(dramaJs, /th class="col-entities"/);
    assert.match(dramaJs, /drama-sb-audio-box/);
  });
});

test('storyboard scene groups follow contiguous location and state across narrative sections', () => {
  const scenes = [
    { id: 'grass', states: [{ id: 'day' }, { id: 'night' }] },
    { id: 'sky', states: [{ id: 'day' }] },
  ];
  const storyboard = {
    scenes: [{ id: 'SC02', locationId: 'grass' }, { id: 'SC03', locationId: 'grass' }],
    shots: [
      { id: '1', sceneId: 'SC02', sceneStateId: 'grass:day', videoUrl: '/a.mp4' },
      { id: '2', sceneId: 'SC03', sceneStateId: 'day', videoUrl: '/b.mp4' },
      { id: '3', sceneId: 'SC03', sceneStateId: 'grass', videoUrl: '/c.mp4' },
      { id: '4', sceneId: 'SC03', sceneStateId: 'grass' },
      { id: '5', sceneId: 'SC03', sceneStateId: 'sky:day', videoUrl: '/e.mp4' },
      { id: '6', sceneId: 'SC03', sceneStateId: 'grass:day', videoUrl: '/f.mp4' },
      { id: '7', sceneId: 'SC03', sceneStateId: 'grass:night', videoUrl: '/g.mp4' },
      { id: '8', sceneId: 'SC03', sceneStateId: 'grass:night', videoUrl: '/h.mp4' },
    ],
  };
  const groups = sceneStateModule.groupDramaShotsByScene(storyboard, scenes);
  assert.deepEqual(groups.map((g) => [g.startIndex, g.shots.map((s) => s.id), g.videoCount, g.canPreview]), [
    [0, ['1', '2', '3', '4'], 3, true],
    [4, ['5'], 1, false],
    [5, ['6'], 1, false],
    [6, ['7', '8'], 2, false],
  ]);
});

test('mergeSceneShots concatenates mixed-sample-rate scene clips, reuses an unchanged manifest, and reports missing shots', async (t) => {
  if (spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status !== 0) return t.skip('ffmpeg not installed');
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drama-merge-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const projectDir = path.join(tmpDir, 'proj');
  const mediaDir = path.join(projectDir, 'media');
  await mkdir(mediaDir, { recursive: true });
  const clipA = path.join(mediaDir, 'a.mp4');
  const clipB = path.join(mediaDir, 'b.mp4');
  const makeClip = (file, seconds, sampleRate) => {
    const gen = spawnSync('ffmpeg', ['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=24',
      '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=${sampleRate}`,
      '-t', String(seconds), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file], { encoding: 'utf8' });
    assert.equal(gen.status, 0, gen.stderr);
  };
  // Flow 实测成片是 44.1k / 48k 混合音轨，concat demuxer 会拼出音画错位的短片，必须走 filter
  makeClip(clipA, 1, 44100);
  makeClip(clipB, 1, 48000);
  const storyboard = {
    shots: [
      { id: 'S01-01', sceneId: 'SC01', durationSec: 1, videoUrl: '/files/drama/proj/media/a.mp4' },
      { id: 'S01-02', sceneId: 'SC01', durationSec: 1, videoUrl: '/files/drama/proj/media/b.mp4' },
      { id: 'S01-03', sceneId: 'SC01', durationSec: 2 },
      { id: 'S02-01', sceneId: 'SC02', durationSec: 1 },
    ],
  };
  const params = { projectDir, slug: 'proj', storyboard, sceneId: 'SC01', chapterId: 1 };

  const first = await mergeSceneShots(params);
  assert.equal(first.videoUrl, '/files/drama/proj/media/scene-001-SC01.mp4');
  assert.equal(first.shotCount, 2);
  assert.equal(first.totalSec, 2);
  assert.deepEqual(first.missingShotIds, ['S01-03']);
  assert.ok(Math.abs(first.durationSec - 2) < 0.15, `merged duration ${first.durationSec}`);
  assert.ok(first.mergedAt, 'mergedAt stamps the output for cache busting');
  assert.equal(first.reused, false);

  // 输入未变：直接复用，不再编码
  const second = await mergeSceneShots(params);
  assert.equal(second.reused, true);
  assert.equal(second.mergedAt, first.mergedAt);
  const mergedStat = await stat(path.join(mediaDir, 'scene-001-SC01.mp4'));

  // 某镜重新出片（文件变化）：重合并并换版本号
  makeClip(clipB, 1.5, 48000);
  const third = await mergeSceneShots(params);
  assert.equal(third.reused, false);
  assert.ok(Math.abs(third.durationSec - 2.5) < 0.15, `re-merged duration ${third.durationSec}`);
  assert.notEqual(third.mergedAt, first.mergedAt);
  const mergedStatAfter = await stat(path.join(mediaDir, 'scene-001-SC01.mp4'));
  assert.ok(mergedStatAfter.mtimeMs > mergedStat.mtimeMs);

  await assert.rejects(() => mergeSceneShots({ ...params, sceneId: 'SC09' }), /没有分镜/);
  await assert.rejects(() => mergeSceneShots({ ...params, sceneId: 'SC02' }), /没有任何分镜视频/);
  const scenes = [{ id: 'grass', states: [{ id: 'day' }] }, { id: 'sky', states: [{ id: 'day' }] }];
  storyboard.shots.forEach((shot) => { shot.sceneStateId = 'grass:day'; });
  await assert.rejects(() => mergeSceneShots({ ...params, scenes, firstShotId: 'S01-01' }), { code: 'SCENE_TOO_FEW_VIDEOS' });
  storyboard.shots[2].videoUrl = storyboard.shots[0].videoUrl;
  storyboard.shots[2].sceneId = 'SC02';
  storyboard.shots[3].sceneStateId = 'sky:day';
  storyboard.shots.push({ ...storyboard.shots[0], id: 'S02-02' });
  await assert.rejects(() => mergeSceneShots({ ...params, scenes, firstShotId: 'S01-02' }), { code: 'SCENE_RUN_NOT_FOUND' });
  const run = await mergeSceneShots({ ...params, scenes, firstShotId: 'S01-01' });
  assert.deepEqual(run.shotIds, ['S01-01', 'S01-02', 'S01-03']);
  assert.notEqual(run.videoUrl, first.videoUrl);
  storyboard.shots[1].videoUrl = '/files/drama/proj/media/gone.mp4';
  await assert.rejects(() => mergeSceneShots(params), /不存在|不在本项目内/);
  storyboard.shots[1].videoUrl = 'C:/Windows/win.ini';
  await assert.rejects(() => mergeSceneShots(params), /不存在|不在本项目内/);
});

test('mergeSceneShots normalises clip loudness with a static gain capped by true peak', async (t) => {
  if (spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status !== 0) return t.skip('ffmpeg not installed');
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drama-loud-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const mediaDir = path.join(tmpDir, 'media');
  await mkdir(mediaDir, { recursive: true });
  const loud = path.join(mediaDir, 'loud.mp4');
  const quiet = path.join(mediaDir, 'quiet.mp4');
  const makeClip = (file, audioFilter) => {
    const gen = spawnSync('ffmpeg', ['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-af', audioFilter, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file], { encoding: 'utf8' });
    assert.equal(gen.status, 0, gen.stderr);
  };
  makeClip(loud, 'volume=1');
  // 低 6 dB 的片子：需要的增益应比满幅片高约 6 dB
  makeClip(quiet, 'volume=0.5');
  const storyboard = {
    shots: [
      { id: 'S01-01', sceneId: 'SC01', durationSec: 1, videoUrl: '/files/drama/proj/media/loud.mp4' },
      { id: 'S01-02', sceneId: 'SC01', durationSec: 1, videoUrl: '/files/drama/proj/media/quiet.mp4' },
    ],
  };
  const params = { projectDir: tmpDir, slug: 'proj', storyboard, sceneId: 'SC01', chapterId: 1 };
  const merged = await mergeSceneShots(params);
  assert.equal(merged.loudness.length, 2);
  for (const entry of merged.loudness) {
    assert.ok(Number.isFinite(entry.integratedLufs), `measured loudness for ${entry.shotId}`);
    // 增益 = 目标(-16) − 积分响度，且不超过真峰上限(-1 dBTP)留出的余量
    const expected = Math.min(-16 - entry.integratedLufs, -1 - entry.truePeakDbtp);
    assert.ok(Math.abs(merged.loudnessGains[entry.shotId] - expected) < 0.02, `gain ${merged.loudnessGains[entry.shotId]} vs ${expected} for ${entry.shotId}`);
  }
  assert.ok(Math.abs(merged.loudnessGains['S01-02'] - merged.loudnessGains['S01-01'] - 6) < 0.6,
    `quiet clip should get ~6 dB more gain: ${JSON.stringify(merged.loudnessGains)}`);
  // 复用时沿用清单里的增益；关闭归一则是另一份产物，不能复用
  assert.deepEqual((await mergeSceneShots(params)).loudnessGains, merged.loudnessGains);
  const off = await mergeSceneShots({ ...params, loudnessTarget: null });
  assert.equal(off.reused, false);
  assert.deepEqual(Object.values(off.loudnessGains), [0, 0]);
});

test('start-frame check ranks a clip frame 0 against every chapter keyframe and flags a wrong start frame', async (t) => {
  if (spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status !== 0) return t.skip('ffmpeg not installed');
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drama-kf-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const mediaDir = path.join(tmpDir, 'media');
  await mkdir(mediaDir, { recursive: true });
  const kfA = path.join(mediaDir, 'kfA.png');
  const kfB = path.join(mediaDir, 'kfB.png');
  const clipA = path.join(mediaDir, 'clipA.mp4');
  const clipB = path.join(mediaDir, 'clipB.mp4');
  const run = (args) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8' }).status, 0);
  run(['-f', 'lavfi', '-i', 'testsrc2=size=64x36', '-frames:v', '1', kfA]);
  run(['-f', 'lavfi', '-i', 'rgbtestsrc=size=64x36', '-frames:v', '1', kfB]);
  for (const [src, file] of [['testsrc2=size=64x36:rate=24', clipA], ['rgbtestsrc=size=64x36:rate=24', clipB]]) {
    run(['-f', 'lavfi', '-i', src, '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  }
  const storyboard = {
    shots: [
      { id: 'S01-01', keyframeUrl: '/files/drama/proj/media/kfA.png', videoUrl: '/files/drama/proj/media/clipA.mp4' },
      { id: 'S01-02', keyframeUrl: '/files/drama/proj/media/kfB.png', videoUrl: '/files/drama/proj/media/clipB.mp4' },
    ],
  };
  const good = checkShotStartFrame({ projectDir: tmpDir, storyboard, shotId: 'S01-01', videoPath: clipA });
  assert.equal(good.rank, 1);
  assert.equal(good.ok, true);
  assert.equal(good.stale, false);
  assert.equal(good.matched, true);
  assert.ok(good.own > 0.9, `own match ${good.own}`);
  // S01-02 的成片其实是从 S01-01 的首帧生成的：本镜首帧排不上第一
  const wrong = checkShotStartFrame({ projectDir: tmpDir, storyboard, shotId: 'S01-02', videoPath: clipA });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.best.id, 'S01-01');
  assert.deepEqual(checkChapterStartFrames({ projectDir: tmpDir, storyboard }).map((r) => [r.shotId, r.ok]), [['S01-01', true], ['S01-02', true]]);
  // 本章只剩一张首帧时排序必然第一，但成片其实来自另一版画面：按陈旧（stale）处理，不算通过
  const kfC = path.join(mediaDir, 'kfC.png');
  run(['-f', 'lavfi', '-i', 'testsrc=size=64x36', '-frames:v', '1', kfC]);
  const oldTake = checkShotStartFrame({ projectDir: tmpDir, storyboard: { shots: [{ id: 'S02-01', keyframeUrl: '/files/drama/proj/media/kfC.png' }] }, shotId: 'S02-01', videoPath: clipA });
  assert.equal(oldTake.rank, 1);
  assert.equal(oldTake.matched, true);
  assert.equal(oldTake.stale, true);
  assert.equal(oldTake.ok, false);
  // 首帧或成片文件缺失：跳过不炸；纯色图没有方差：相关系数按 0 算而不是 NaN
  const missing = { shots: [{ id: 'S02-01', keyframeUrl: '/files/drama/proj/media/nope.png', videoUrl: '/files/drama/proj/media/gone.mp4' }] };
  assert.deepEqual(checkChapterStartFrames({ projectDir: tmpDir, storyboard: missing }), []);
  assert.equal(pearson(new Uint8Array(16), new Uint8Array(16).fill(9)), 0);
});

test('chapter frame audit verifies a trimmed opening against the download and rejects a different registered clip', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0 || spawnSync('ffprobe', ['-version']).status !== 0) return t.skip('FFmpeg tools not installed');
  const projectDir = await mkdtemp(path.join(os.tmpdir(), 'drama-kf-trim-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  const media = path.join(projectDir, 'media');
  await mkdir(path.join(media, 'flow-downloads'), { recursive: true });
  const master = path.join(media, 'flow-downloads', 'shot-001-S01-01.mp4');
  const view = path.join(media, 'registered.mp4');
  const run = (args) => {
    const result = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  const encode = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'];
  run(['-f', 'lavfi', '-i', 'testsrc2=size=128x72:rate=24:duration=0.5',
    '-f', 'lavfi', '-i', 'rgbtestsrc=size=128x72:rate=24:duration=1.5',
    '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', ...encode, master]);
  run(['-i', master, '-frames:v', '1', path.join(media, 'keyframe.png')]);
  run(['-ss', '0.5', '-i', master, ...encode, view]);
  const storyboard = { shots: [{
    id: 'S01-01',
    keyframeUrl: '/files/drama/proj/media/keyframe.png',
    videoUrl: '/files/drama/proj/media/registered.mp4',
    speechCheck: { trimmed: true, start: 0.62, end: 1.9, duration: 2 },
  }] };
  const audit = () => checkChapterStartFrames({ projectDir, storyboard, chapterId: 1 })[0];
  assert.equal(audit().ok, true);
  assert.equal(audit().verifiedTrimStart, 0.5);

  run(['-f', 'lavfi', '-i', 'testsrc=size=128x72:rate=24:duration=1.5', ...encode, view]);
  assert.equal(audit().ok, false);
  assert.equal(audit().matchingDownload, true);
});

test('shot prompts carry the scene state lighting lock right after the environment', () => {
  const scenes = [{ id: 'LOC_1', name: '登仙乡草地', desc: '草甸', states: [{ id: 's_default', mood: '清晨', prompt: '林间草甸', lighting: '低角度暖金逆光，面部比背景暗一档' }] }];
  const shot = { sceneStateId: 'LOC_1:s_default', shotType: '特写', visual: '摊开双手' };
  const prompt = composeShotPrompt({ project: { stylePrompt: '写实' }, shot, scenes });
  assert.match(prompt, /林间草甸, 光照锁定：低角度暖金逆光，面部比背景暗一档, /u);
  const unlocked = composeShotPrompt({ project: { stylePrompt: '写实' }, shot, scenes: [{ id: 'LOC_1', states: [{ id: 's_default', prompt: '林间草甸' }] }] });
  assert.doesNotMatch(unlocked, /光照锁定/u);
});

test('look check flags a same-colour exposure jump that affects both the frame and the subject', () => {
  const first = { wholeLuma: 45, centreLuma: 60, centreWarm: 1.10 };
  const next = { wholeLuma: 38, centreLuma: 45, centreWarm: 1.20 };
  assert.equal(classifyLookJump(first, next).flagged, true);
  assert.equal(classifyLookJump(next, first).flagged, true);
  assert.equal(classifyLookJump(first, { ...next, wholeLuma: first.wholeLuma }).flagged, false);
  assert.equal(classifyLookJump(first, { ...next, wholeLuma: 53 }).flagged, false);
  assert.equal(classifyLookJump(first, { ...first, wholeLuma: next.wholeLuma }).flagged, false);
});

test('look check flags consecutive shots whose subject exposure and colour temperature both jump', async (t) => {
  if (spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status !== 0) return t.skip('ffmpeg not installed');
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drama-look-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const bright = path.join(tmpDir, 'bright.png');
  const dim = path.join(tmpDir, 'dim.png');
  const run = (args) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8' }).status, 0);
  run(['-f', 'lavfi', '-i', 'color=0xE0A070:s=64x36', '-frames:v', '1', bright]);
  run(['-f', 'lavfi', '-i', 'color=0x404860:s=64x36', '-frames:v', '1', dim]);
  const a = measureLook(bright);
  const b = measureLook(dim);
  assert.ok(a.centreLuma > 100 && b.centreLuma < 80, `lumas ${a.centreLuma} / ${b.centreLuma}`);
  // 又暗又偏冷：像从正面美颜光切到逆光，要告警
  const jump = classifyLookJump(a, b);
  assert.equal(jump.flagged, true);
  assert.ok(jump.centreRatio < 0.72 && jump.warmShift < -0.15);
  // 同一张图：不告警
  assert.equal(classifyLookJump(a, a).flagged, false);
  const storyboard = {
    shots: [
      { id: 'S01-01', sceneId: 'SC01', sceneStateId: 'LOC_1:s_default', keyframeUrl: '/files/drama/proj/bright.png' },
      { id: 'S01-02', sceneId: 'SC01', sceneStateId: 'LOC_1:s_default', keyframeUrl: '/files/drama/proj/dim.png' },
      // 换了场景状态的相邻镜头不比；缺首帧的也跳过
      { id: 'S01-03', sceneId: 'SC01', sceneStateId: 'LOC_2:s_default', keyframeUrl: '/files/drama/proj/bright.png' },
      { id: 'S01-04', sceneId: 'SC01', sceneStateId: 'LOC_2:s_default' },
    ],
  };
  const rows = checkChapterLook({ projectDir: tmpDir, storyboard });
  assert.deepEqual(rows.map((r) => [r.from, r.to, r.flagged]), [['S01-01', 'S01-02', true]]);
});
