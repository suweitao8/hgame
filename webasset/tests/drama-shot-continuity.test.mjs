import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildFlowMotionPrompt, composeShotPrompt } from '../lib/drama-server.mjs';
import { auditShotContinuity, sceneGenerationOrder, shotContinuityText, videoContinuityOptions } from '../lib/drama-shot-continuity.mjs';
import { continuityFileHash, requireSceneContinuityApproval, verifyFlowContinuitySource } from '../lib/drama-continuity-review.mjs';

const scenes = [{ id: 'LOC_01', states: [{ id: 'day', lighting: '阴天侧光' }, { id: 'night' }] }];

function board() {
  return {
    scenes: [{ id: 'SC01', locationId: 'LOC_01' }, { id: 'SC02', locationId: 'LOC_01' }],
    shots: [
      { id: 'S01-01', sceneId: 'SC01', sceneStateId: 'LOC_01:day' },
      { id: 'S01-02', sceneId: 'SC01', sceneStateId: 'LOC_01:day' },
      { id: 'S02-01', sceneId: 'SC02', sceneStateId: 'LOC_01:day' },
    ],
    continuityRuns: [{
      firstShotId: 'S01-01', anchorShotId: 'S02-01',
      layout: '岩壁在行驶方向右侧，护栏在左侧', axis: 'SUV 朝向前方弯道',
      sideA: '车尾左侧', sideB: '车尾右侧', lighting: '维持雾天柔光',
      shots: [
        { id: 'S01-01', side: 'a', framing: '车尾跟拍', motion: { subject: 'SUV', in: 'away', out: 'away' } },
        { id: 'S01-02', side: 'on', framing: '车尾正轴', match: 'SUV 继续朝弯道行驶', motion: { subject: 'SUV', in: 'away', out: 'away' } },
        { id: 'S02-01', side: 'a', framing: '贴近左尾灯', match: '车尾仍朝镜头', motion: { subject: 'SUV', in: 'away', out: 'still' } },
      ],
    }],
  };
}

test('one run crosses story section labels, anchors on a later shot and shares the physical cut', () => {
  const input = board();
  const { issues, runs } = auditShotContinuity(input, scenes, { requirePlans: true });
  assert.deepEqual(issues, []);
  assert.equal(runs.length, 1);
  assert.deepEqual(sceneGenerationOrder(runs[0]).map((shot) => shot.id), ['S02-01', 'S01-01', 'S01-02']);
  const firstVideo = shotContinuityText(runs[0], 'S01-01', 'video');
  const secondKeyframe = shotContinuityText(runs[0], 'S01-02', 'keyframes');
  assert.match(firstVideo, /收尾接点：SUV 继续朝弯道行驶/u);
  assert.match(secondKeyframe, /起幅接点：SUV 继续朝弯道行驶/u);
  assert.doesNotMatch(secondKeyframe, /收尾接点/u);
  assert.match(firstVideo, /岩壁在行驶方向右侧/u);
  assert.match(firstVideo, /维持雾天柔光/u);
});

test('prompts carry structured blocking and keep an intentional turn scoped to that shot', () => {
  const continuity = '空间连续性：车尾左侧。画面内完整展示转身。';
  const shot = { durationSec: 5, visual: '银色 SUV 停在弯道前。' };
  assert.match(composeShotPrompt({ shot, continuity }), /空间连续性：车尾左侧/u);
  const video = buildFlowMotionPrompt(shot, { continuity, allowReorientation: true });
  assert.match(video, /空间连续性：车尾左侧/u);
  assert.doesNotMatch(video, /subject keeps the same facing/u);
  assert.match(buildFlowMotionPrompt(shot), /subject keeps the same facing/u);
});

test('rejects a camera-side swap through an on-axis shot and detects forward/backward reversals', () => {
  const input = board();
  const [a, mid, b] = input.continuityRuns[0].shots;
  b.side = 'b';
  b.motion = { subject: 'SUV', in: 'toward', out: 'away' };
  assert.deepEqual(auditShotContinuity(input, scenes).issues.map((item) => [item.code, item.from, item.to]), [
    ['AXIS_CROSSING', a.id, b.id],
    ['DIRECTION_AT_CUT', mid.id, b.id],
    ['DIRECTION_WITHIN_SHOT', b.id, b.id],
  ]);
  b.reestablish = '从车尾连续横移至右侧，宽景重新交代车和护栏';
  b.motion.turn = '在画面内拍清车头掉转';
  assert.deepEqual(auditShotContinuity(input, scenes).issues, []);
});

test('a pause or an insert does not silently erase the established travel direction', () => {
  const input = board();
  const [a, mid, b] = input.continuityRuns[0].shots;
  a.motion.out = 'still';
  delete mid.motion;
  b.motion = { subject: 'SUV', in: 'still', out: 'toward' };
  assert.deepEqual(auditShotContinuity(input, scenes).issues.map(({ code, from, to }) => [code, from, to]), [
    ['DIRECTION_AT_CUT', a.id, b.id],
  ]);
  b.motion.turn = '拍清停车之后挂倒挡，尾灯亮起，车辆完整向镜头倒出';
  assert.deepEqual(auditShotContinuity(input, scenes).issues, []);
});

test('a visible within-shot crossing begins on the planned side and establishes the next shot', () => {
  const input = board();
  const [, moving, after] = input.continuityRuns[0].shots;
  moving.side = 'a';
  moving.exitSide = 'b';
  moving.reestablish = '连续横移至车尾右侧';
  after.side = 'b';
  const { issues, runs } = auditShotContinuity(input, scenes);
  assert.deepEqual(issues, []);
  const still = shotContinuityText(runs[0], moving.id, 'keyframes');
  const video = videoContinuityOptions(runs[0], moving.id);
  assert.match(still, /机位：车尾左侧/u);
  assert.doesNotMatch(still, /横移|车尾右侧/u);
  assert.match(video.continuity, /收尾机位：车尾右侧/u);
  assert.equal(video.allowAxisChange, true);
  input.shots[1].id = input.shots[0].id;
  assert.ok(auditShotContinuity(input, scenes).issues.some((item) => item.code === 'SHOT_ID'));
});

test('never takes continuity across a location-state boundary or an omitted shot', () => {
  const input = board();
  input.shots[1].sceneStateId = 'LOC_01:night';
  const separated = auditShotContinuity(input, scenes, { requirePlans: true });
  assert.equal(separated.runs.length, 3);
  assert.ok(separated.issues.some((issue) => issue.code === 'RUN_SHOTS'));
  assert.ok(separated.issues.some((issue) => issue.code === 'RUN_ANCHOR'));
  assert.equal(separated.issues.filter((issue) => issue.code === 'RUN_UNPLANNED').length, 2);
  delete input.continuityRuns;
  assert.deepEqual(auditShotContinuity(input, scenes).issues, []);
});

test('requires a match point and rejects malformed sides or motion instead of silently ignoring them', () => {
  const input = board();
  const [first, second] = input.continuityRuns[0].shots;
  delete second.match;
  first.side = 'left';
  first.motion.in = 'forward-ish';
  assert.deepEqual(auditShotContinuity(input, scenes).issues.map((issue) => issue.code), [
    'SHOT_SIDE', 'SHOT_MOTION', 'CUT_MATCH',
  ]);
});

test('keyframe entry points put the run master first and keep its reference ahead of an adjacent frame', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'drama-continuity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'dealer');
  const work = path.join(root, 'staged');
  mkdirSync(path.join(project, 'storyboards'), { recursive: true });
  mkdirSync(work);
  writeFileSync(path.join(project, 'scenes.json'), JSON.stringify(scenes));
  writeFileSync(path.join(project, 'storyboards', '001.json'), JSON.stringify(board()));
  const run = (name, args) => spawnSync(process.execPath, [
    fileURLToPath(new URL(`../../.agents/skills/drama-production/scripts/${name}.mjs`, import.meta.url)),
    '--slug', 'dealer', '--chapter', '1', '--run', 'S01-01', '--data-root', root, '--work-dir', work, ...args,
  ], { encoding: 'utf8' });
  const order = run('kf-chain', ['--dry-run']);
  assert.equal(order.status, 0, order.stderr);
  assert.deepEqual(JSON.parse(order.stdout).shots, ['S02-01', 'S01-01', 'S01-02']);
  const out = path.join(work, 'jobs.json');
  const blocked = run('kf-jobs', ['--shots', 'S01-02', '--out', out]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /S02-01.*基准镜|基准镜.*S02-01/u);
  const master = path.join(work, 'S02-01-kf.png');
  const adjacent = path.join(work, 'S01-01-kf.png');
  writeFileSync(master, 'master');
  writeFileSync(adjacent, 'adjacent');
  const jobs = run('kf-jobs', ['--shots', 'S01-02', '--out', out]);
  assert.equal(jobs.status, 0, jobs.stderr);
  const [shot] = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(shot.refs, [master, adjacent]);
  assert.match(readFileSync(shot.promptFile, 'utf8'), /起幅接点：SUV 继续朝弯道行驶/u);

  const planned = board();
  planned.shots[1].whiteModelUrl = '/files/drama/dealer/media/layout.png';
  mkdirSync(path.join(project, 'media'));
  writeFileSync(path.join(project, 'storyboards', '001.json'), JSON.stringify(planned));
  const missingWhiteModel = run('kf-jobs', ['--shots', 'S01-02', '--out', out]);
  assert.equal(missingWhiteModel.status, 1);
  assert.match(missingWhiteModel.stderr, /S01-02.*白模/u);

  const whiteModel = path.join(project, 'media', 'layout.png');
  writeFileSync(whiteModel, 'white model');
  const whiteModelJobs = run('kf-jobs', ['--shots', 'S01-02', '--out', out]);
  assert.equal(whiteModelJobs.status, 0, whiteModelJobs.stderr);
  const [plannedShot] = JSON.parse(readFileSync(out, 'utf8'));
  assert.deepEqual(plannedShot.refs, [whiteModel, master, adjacent]);
  const prompt = readFileSync(plannedShot.promptFile, 'utf8');
  assert.match(prompt, /第一张图是本镜白模.*机位/u);
  assert.match(prompt, /第二张图是本连续场的基准镜.*光/u);
  assert.match(prompt, /第三张图是紧邻前镜.*姿态/u);
});

test('scene review samples clip middles and actual cuts and invalidates approval when a frame is replaced', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'drama-review-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'demo');
  mkdirSync(path.join(project, 'storyboards'), { recursive: true });
  mkdirSync(path.join(project, 'media'));
  const input = board();
  const ffmpeg = (...args) => {
    const result = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  for (const [i, shot] of input.shots.entries()) {
    const color = i === 1 ? 'gray' : 'white';
    const key = `shot-${i}.png`;
    const video = `shot-${i}.mp4`;
    ffmpeg('-f', 'lavfi', '-i', `color=${color}:s=80x48:r=24`, '-frames:v', '1', '-threads', '1', path.join(project, 'media', key));
    ffmpeg('-f', 'lavfi', '-i', `color=${color}:s=80x48:r=24`, '-t', '0.5', '-c:v', 'libx264', path.join(project, 'media', video));
    shot.keyframeUrl = `/files/drama/demo/media/${key}`;
    shot.videoUrl = `/files/drama/demo/media/${video}`;
  }
  input.continuityRuns[0].shots[1].lightChange = '车间灯熄灭';
  input.continuityRuns[0].shots[2].lightChange = '在本镜收尾闪一下';
  input.continuityRuns[0].shots[2].lightChangeAt = 'shot';
  writeFileSync(path.join(project, 'scenes.json'), JSON.stringify(scenes));
  writeFileSync(path.join(project, 'storyboards', '001.json'), JSON.stringify(input));
  const run = (name, stage, extra = []) => spawnSync(process.execPath, [
    fileURLToPath(new URL('../../.agents/skills/drama-production/scripts/drama-ops.mjs', import.meta.url)),
    name, '--slug', 'demo', '--chapter', '1', '--run', 'S01-01', '--stage', stage, '--data-root', root, ...extra,
  ], { encoding: 'utf8' });
  assert.equal(run('review-continuity', 'keyframes', ['--approve']).status, 1);
  const preview = run('review-continuity', 'video');
  assert.equal(preview.status, 0, preview.stderr);
  const report = JSON.parse(preview.stdout).reports[0];
  assert.equal(report.shots[0].samples.length, 5);
  assert.equal(report.shots[0].samples.at(-1).final, true);
  assert.equal(report.cuts[0].lightChange, '车间灯熄灭');
  assert.equal(report.cuts[0].needsReview, false);
  assert.equal(report.cuts[1].needsReview, true);
  assert.ok(readFileSync(report.sheet).length > 100);
  const assembly = { projectDir: project, storyboard: input, scenes, sceneId: 'SC01', chapterId: 1 };
  assert.throws(() => requireSceneContinuityApproval(assembly), /成片整场审看尚未通过/u);
  assert.equal(run('review-continuity', 'video', ['--approve']).status, 0);
  assert.doesNotThrow(() => requireSceneContinuityApproval(assembly));
  assert.equal(run('review-continuity', 'keyframes').status, 0);
  const approved = run('review-continuity', 'keyframes', ['--approve']);
  assert.equal(approved.status, 0, approved.stderr);
  const videoPath = path.join(project, 'media', 'shot-0.mp4');
  const keyframePath = path.join(project, 'media', 'shot-0.png');
  writeFileSync(`${videoPath}.continuity.json`, JSON.stringify({
    shotId: input.shots[0].id,
    videoHash: continuityFileHash(videoPath),
    keyframeHash: continuityFileHash(keyframePath),
    fingerprint: JSON.parse(approved.stdout).reports[0].fingerprint,
  }));
  const source = { projectDir: project, storyboard: input, scenes, shot: input.shots[0], videoPath };
  assert.doesNotThrow(() => verifyFlowContinuitySource(source));
  input.shots[0].motionPrompt = '手工修改的运动方向';
  assert.throws(() => verifyFlowContinuitySource(source), /版本不匹配/u);
  delete input.shots[0].motionPrompt;
  assert.equal(run('check-continuity', 'keyframes').status, 0);
  ffmpeg('-f', 'lavfi', '-i', 'color=red:s=80x48', '-frames:v', '1', '-threads', '1', keyframePath);
  assert.equal(run('check-continuity', 'keyframes').status, 1);
  assert.throws(() => verifyFlowContinuitySource(source), /版本不匹配/u);
});
