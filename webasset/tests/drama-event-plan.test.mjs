import test from 'node:test';
import assert from 'node:assert/strict';
import { auditEventPlan } from '../lib/drama-event-plan.mjs';

// 事件规划审计：一次性事件只能演一次；相邻镜头重演、事件声跟着整场音效复制、起始状态写成过程，都要被点名。

const shot = (id, fields) => ({ id, sceneId: 'SC01', visual: '', motionAction: '', endVisual: '', sfx: '', ...fields });
const ids = (rows) => rows.map((row) => `${row.from || row.shotId}>${row.to || ''}`);

test('landslide replayed in consecutive shots is reported as replay', () => {
  const rows = auditEventPlan({ shots: [
    shot('S02-01', { visual: '银色 SUV 沿崖壁险道疾驰转弯，上方山石松动滑落。', motionAction: '镜头平稳跟随银色 SUV。' }),
    shot('S02-01-C2', { visual: '半坡已开始松动，SUV 驶向弯道。', motionAction: '半坡碎石与雨水沿岩壁滚落。' }),
  ] });
  assert.deepEqual(rows.repeats.map((r) => [r.from, r.to, r.key, r.where]), [['S02-01', 'S02-01-C2', 'collapse', 'replay']]);
  assert.equal(rows.needsReview, 1);
});

test('an event completed in endVisual may be carried by the next start state but not replayed', () => {
  const carried = auditEventPlan({ shots: [
    shot('A', { visual: '天空仍是铅灰色。', motionAction: '白光从车前漫到窗玻璃。', endVisual: '车身大半被白光吞没。' }),
    shot('B', { visual: '白光已经把车身吞没大半，只剩剪影。', motionAction: '车身剪影迅速淡出。' }),
  ] });
  assert.deepEqual(carried.repeats, []);

  const replayed = auditEventPlan({ shots: [
    shot('A', { visual: '天空仍是铅灰色。', motionAction: '白光从车前漫到窗玻璃。', endVisual: '车身大半被白光吞没。' }),
    shot('B', { visual: '白光已经吞没车身大半。', motionAction: '白光继续吞没车身。' }),
  ] });
  assert.deepEqual(replayed.repeats.map((r) => r.where), ['after-end']);
});

test('a light that persists across shots is not an event by itself', () => {
  const rows = auditEventPlan({ shots: [
    shot('A', { visual: '银色 SUV 急刹停在泥石流前。', motionAction: '天空骤然撕开刺目惨白的裂隙光辉。', endVisual: '车身大半被白光吞没。' }),
    shot('B', { visual: '白光已经把车身吞没大半。', motionAction: '白光里的车身剪影迅速淡出，白光随之收拢熄灭。', endVisual: '白光已完全熄灭。' }),
  ] });
  assert.deepEqual(rows.repeats, []);
});

test('eyes closing in two consecutive shots is reported once', () => {
  const rows = auditEventPlan({ shots: [
    shot('S04-04', { visual: '沉重苍老的眼皮缓缓合拢。', motionAction: '眼皮缓慢垂下。', endVisual: '眼皮已完全合拢。' }),
    shot('S04-04-C2', { visual: '逐渐合上的双眼。', motionAction: '逐渐合上的双眼。', endVisual: '双眼已完全合上。' }),
  ] });
  assert.deepEqual(rows.repeats.map((r) => r.key), ['eyes-close']);
  // 两镜的首帧都在「合眼」，两镜都该改成起始状态。
  assert.deepEqual(rows.startEvents.map((r) => r.shotId), ['S04-04', 'S04-04-C2']);
});

test('event sound copied to the next shot of the same scene is reported', () => {
  const rows = auditEventPlan({ shots: [
    shot('A', { sfx: '汽车急刹/山石崩塌/刺耳白光闪爆' }),
    shot('B', { sfx: '汽车急刹/山石崩塌/刺耳白光闪爆' }),
    shot('C', { sceneId: 'SC02', sfx: '汽车急刹/山石崩塌/刺耳白光闪爆' }),
    shot('D', { sfx: '震撼重低音余韵' }),
    shot('E', { sfx: '震撼重低音余韵' }),
  ] });
  assert.deepEqual(rows.eventSfx.map((r) => [r.from, r.to]), [['A', 'B']]);
});

test('a start state written as an in-progress event is listed for info only', () => {
  const rows = auditEventPlan({ shots: [
    shot('A', { visual: '天空骤然撕开刺目惨白裂隙光辉，瞬间将整辆车吞没。' }),
    shot('B', { visual: '青年带着骤然清醒的眼神看向同一方向。' }),
  ] });
  assert.deepEqual(rows.startEvents.map((r) => r.shotId), ['A']);
  assert.equal(rows.needsReview, 0);
});

test('missing shots or fields never throw', () => {
  assert.deepEqual(auditEventPlan({}).repeats, []);
  assert.deepEqual(auditEventPlan({ shots: [shot('A'), null, shot('B')] }).eventSfx, []);
});
