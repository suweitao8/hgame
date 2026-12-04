import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STANDARD_SHOT_TYPES,
  auditShotFraming,
  extractVisualShotTypes,
  isStandardShotType,
  normalizeShotType,
  shotTypeToEnglish,
} from '../lib/drama-shot-framing.mjs';
import { auditEventPlan } from '../lib/drama-event-plan.mjs';

test('8-tier shot framing registry maps Chinese, codes, and accurate English prompts', () => {
  assert.deepEqual(STANDARD_SHOT_TYPES, ['大远景', '远景', '全景', '中全景', '中景', '近景', '特写', '大特写']);
  assert.equal(isStandardShotType('中全景'), true);
  assert.equal(isStandardShotType('中近景'), false);
  assert.equal(normalizeShotType('中近景'), '近景');
  assert.equal(normalizeShotType('七分身'), '中全景');
  assert.equal(normalizeShotType('mcu'), '近景');
  assert.equal(normalizeShotType('ECU'), '大特写');

  assert.match(shotTypeToEnglish('特写'), /^close-up shot,/);
  assert.match(shotTypeToEnglish('大特写'), /^extreme close-up detail shot,/);
  assert.match(shotTypeToEnglish('近景'), /^medium close-up chest-up shot,/);
  assert.match(shotTypeToEnglish('中全景'), /^medium wide three-quarter shot,/);
});

test('extractVisualShotTypes distinguishes depth layer "中景左侧" from shot size declarations', () => {
  const depthOnly = extractVisualShotTypes('反打过肩近景：前景右侧虚焦带出肩廓；中景左侧徐知远仰卧在床。');
  assert.deepEqual(depthOnly.declared, ['近景']);
  assert.deepEqual(depthOnly.ambiguous, []);

  const ambiguous = extractVisualShotTypes('72mm收尾近景特写：徐知远独自置身前景中央。');
  assert.deepEqual(ambiguous.ambiguous, ['近景特写']);
});

test('auditShotFraming catches invalid types, mismatches, body-range conflicts, crowd/empty close-ups, and monotonous runs', () => {
  const storyboard = {
    shots: [
      { id: 'S01-01', sceneId: 'SC01', shotType: '中近景', characterIds: ['CHAR_01'], visual: '中近景：徐知远站在门前。' },
      { id: 'S01-02', sceneId: 'SC01', shotType: '中景', characterIds: ['CHAR_01'], visual: '黄昏集市逆光全景：徐知远站在街口。' },
      { id: 'S01-03', sceneId: 'SC01', shotType: '近景', characterIds: ['CHAR_01'], visual: '近景：徐知远双肩沉静松垂、双手搭膝看向画外。' },
      { id: 'S01-04', sceneId: 'SC01', shotType: '特写', characterIds: ['CHAR_01', 'CHAR_02', 'CHAR_03'], visual: '特写：三人面色凝重。' },
      { id: 'S01-05', sceneId: 'SC01', shotType: '特写', characterIds: [], propIds: [], visual: '特写：空荡荡的山谷。' },
      { id: 'S01-06', sceneId: 'SC01B', shotType: '特写', characterIds: [], propIds: ['PROP_01'], visual: '特写：桌上玉佩泛着微光。' },
      { id: 'S01-07', sceneId: 'SC01', shotType: '大远景', characterIds: ['CHAR_01'], visual: '大远景：雪原尽头人影微小，眉头微蹙、泪珠滑落。' },
      // 同场连续 3 镜同景别（非正反打）
      { id: 'S02-01', sceneId: 'SC02', shotType: '全景', characterIds: ['CHAR_01'], audioType: 'narration', visual: '全景：走在山路上。' },
      { id: 'S02-02', sceneId: 'SC02', shotType: '全景', characterIds: ['CHAR_01'], audioType: 'narration', visual: '全景：继续往前走。' },
      { id: 'S02-03', sceneId: 'SC02', shotType: '全景', characterIds: ['CHAR_01'], audioType: 'narration', visual: '全景：停在桥头。' },
      // 同场连续 3 镜近景，但属于对话正反打，应豁免单调告警
      { id: 'S03-01', sceneId: 'SC03', shotType: '近景', characterIds: ['CHAR_01'], audioType: 'dialogue', speaker: 'A', visual: '过肩近景：A 看向 B 开口。' },
      { id: 'S03-02', sceneId: 'SC03', shotType: '近景', characterIds: ['CHAR_02'], audioType: 'dialogue', speaker: 'B', visual: '反打过肩近景：B 看向 A 回应。' },
      { id: 'S03-03', sceneId: 'SC03', shotType: '近景', characterIds: ['CHAR_01'], audioType: 'dialogue', speaker: 'A', visual: '过肩近景：A 微微颔首。' },
    ],
  };

  const report = auditShotFraming(storyboard);
  assert.deepEqual(report.invalidShotTypes.map((r) => [r.shotId, r.suggested]), [['S01-01', '近景']]);
  assert.deepEqual(report.visualMismatches.map((r) => r.shotId), ['S01-02']);
  assert.deepEqual(report.bodyRangeConflicts.map((r) => r.shotId), ['S01-03', 'S01-07']);
  assert.deepEqual(report.crowdCloseUps.map((r) => r.shotId), ['S01-04']);
  // S01-06 绑定了道具，不应误报空镜特写
  assert.deepEqual(report.emptyCloseUps.map((r) => r.shotId), ['S01-05']);
  assert.deepEqual(report.monotonousRuns.map((r) => r.sceneId), ['SC02']);
  assert.ok(report.issueCount >= 7);
});

test('auditEventPlan exempts hands/face detail checks for 大远景 and 远景', () => {
  const { thinVisuals } = auditEventPlan({
    shots: [
      { id: 'S01-01', sceneId: 'SC01', shotType: '大远景', characterIds: ['CHAR_01'], visual: '大远景：雪山崖顶上一人背对镜头伫立，面向远方云海。' },
      { id: 'S01-02', sceneId: 'SC01', shotType: '远景', characterIds: ['CHAR_01'], visual: '远景：草甸中央一人站立，朝向东方山门。' },
    ],
  });
  assert.deepEqual(thinVisuals, []);
});

test('auditShotFraming enforces POV alignment: objective wide for narration, interactive medium/close for dialogue', () => {
  const report = auditShotFraming({
    shots: [
      { id: 'S01-01', sceneId: 'SC01', audioType: 'dialogue', shotType: '远景', characterIds: ['CHAR_01'], visual: '远景：两人隔着山谷对话。' },
      { id: 'S01-02', sceneId: 'SC01', audioType: 'narration', shotType: '近景', characterIds: ['CHAR_01'], visual: '近景：他沉默望向前方。' },
      { id: 'S01-03', sceneId: 'SC01', audioType: 'narration', shotType: '中景', characterIds: ['CHAR_01'], visual: '中景：他在桌前整理书卷。' },
      { id: 'S01-04', sceneId: 'SC01', audioType: 'narration', shotType: '中景', characterIds: ['CHAR_01'], visual: '中景：他转身推开木门。' },
      { id: 'S01-05', sceneId: 'SC01', audioType: 'narration', shotType: '近景', characterIds: ['CHAR_01'], visual: '近景：他眉头微蹙。' },
      { id: 'S01-06', sceneId: 'SC01', audioType: 'narration', shotType: '全景', characterIds: ['CHAR_01'], visual: '全景：他走入庭院。' },
    ],
  });
  assert.deepEqual(report.povMismatches.map((r) => r.shotId), ['S01-01']);
  assert.deepEqual(report.povAdvisories.map((r) => r.shotId), ['S01-02', 'S01-05']);
  assert.equal(report.pov.narration.objectiveWideRatio, 0.2);
  assert.ok(report.pov.warnings.some((w) => w.includes('旁白镜客观宽景')));
});
