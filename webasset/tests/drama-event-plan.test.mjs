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

test('a character shot whose visual skips pose, hands, gaze or face detail is listed for info only', () => {
  const cast = [{ characterId: 'CHAR_01' }];
  const rows = auditEventPlan({ shots: [
    // 只有体态和喘息：没写手在哪、眼睛是睁是闭。
    shot('S01-01', { characterIds: cast, visual: '寒夜，旧木格窗合严。年迈枯瘦的徐知远蜷卧在简陋木床上剧烈喘息。' }),
    // 「低着头」算头部与视线，不算身体体态。
    shot('S03-01B', { characterIds: cast, visual: '吴正衡低着头，胸口衣襟处刚泛起一点温润玉色圣体清辉。' }),
    // 妖兽镜同样查：盘绕、信子有了，缺两个头各自朝哪。
    shot('S02-03', { characterIds: cast, visual: '赤红鳞片、生有双头的参天巨蟒盘绕悬崖吐信嘶鸣。' }),
    // 「看见」只是在交代画面里有什么，不算视线。
    shot('S02-01', { characterIds: cast, visual: '窗边能看见远处的山。' }),
    shot('S03-01', { characterIds: cast, visual: '女孩站在门槛内侧，身体侧对镜头，双手把竹篮捧在腰前；眉头微蹙、嘴抿成一条线，目光落在老人脸上。' }),
    // 空镜不查；特写镜的体态在画外，只报缺手（shotType 或 visual 写明特写都识别）。
    shot('S04-01', { visual: '阴雨的盘山公路上，一辆银色 SUV 驶向远处弯道。' }),
    shot('S05-01', { shotType: '特写', characterIds: cast, visual: '老人沟壑纵横的脸占满画面，双眼半睁，眉头紧锁，嘴角向下撇。' }),
    shot('S05-02', { characterIds: cast, visual: '特写，老人沟壑纵横的脸占满画面，双眼半睁，眉头紧锁，嘴角向下撇。' }),
  ] });
  assert.deepEqual(rows.thinVisuals, [
    { shotId: 'S01-01', missing: ['hands', 'gaze'], chars: 31 },
    { shotId: 'S03-01B', missing: ['pose', 'hands', 'face'], chars: 26 },
    { shotId: 'S02-03', missing: ['gaze'], chars: 23 },
    { shotId: 'S02-01', missing: ['pose', 'hands', 'gaze', 'face'], chars: 10 },
    { shotId: 'S05-01', missing: ['hands'], chars: 29 },
    { shotId: 'S05-02', missing: ['hands'], chars: 32 },
  ]);
  assert.equal(rows.needsReview, 0);
});

test('missing shots or fields never throw', () => {
  assert.deepEqual(auditEventPlan({}).repeats, []);
  assert.deepEqual(auditEventPlan({}).thinVisuals, []);
  assert.deepEqual(auditEventPlan({ shots: [shot('A'), null, shot('B')] }).eventSfx, []);
});
