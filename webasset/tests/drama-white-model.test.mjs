import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebAssetServer } from '../server.mjs';

const WEBASSET_ROOT = fileURLToPath(new URL('../', import.meta.url));
const TOOL = path.resolve(WEBASSET_ROOT, '../.agents/skills/drama-production/scripts/white-model.mjs');

// 冒充 Blender：按 white-model.py 的产物约定写文件，并打出 WHITE_MODEL_OK 标记
const FAKE_BLENDER = `
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const argv = process.argv.slice(2);
const args = argv.slice(argv.indexOf('--') + 1);
const opt = {};
for (let k = 1; k < args.length; k += 2) opt[args[k].replace(/^--/, '')] = args[k + 1];
if (args[0] === 'build') {
  const raw = fs.readFileSync(opt.layout);
  const layout = JSON.parse(raw.toString('utf8'));
  for (const name of ['base.blend', 'base.glb', 'overview.png', 'plan.png']) fs.writeFileSync(path.join(opt.out, name), 'fake');
  fs.writeFileSync(path.join(opt.out, 'objects.json'), JSON.stringify({
    sceneId: layout.sceneId, stateId: layout.stateId,
    layoutHash: crypto.createHash('sha1').update(raw).digest('hex').slice(0, 12),
    bounds: { min: [0, 0, 0], max: [1, 1, 1] }, doors: {}, lights: [],
    // 构件清单：按 at/size 估包围盒（reframe 靠它取景）
    objects: layout.objects.map((it) => {
      const ax = (it.at || [0, 0, 0])[0], ay = (it.at || [0, 0, 0])[1], az = (it.at || [0, 0, 0])[2];
      const sx = it.size ? it.size[0] : 1, sy = it.size ? it.size[1] : 1, sz = it.size && it.size.length === 3 ? it.size[2] : 1;
      return { id: it.id, type: it.type, hide: it.hide || [], bounds: { min: [ax - sx / 2, ay - sy / 2, az], max: [ax + sx / 2, ay + sy / 2, az + sz] } };
    }),
  }));
  console.log('WHITE_MODEL_OK ' + JSON.stringify({ mode: 'build', objects: layout.objects.length }));
} else if (args[0] === 'stage') {
  const staging = JSON.parse(fs.readFileSync(opt.staging, 'utf8'));
  const base = JSON.parse(fs.readFileSync(path.join(path.dirname(opt.base), 'objects.json'), 'utf8'));
  // frame 语义化取景由真 Blender 解算；冒充版给一个固定机位，并把 staging 里写的 issues 当成核对告警
  const cameraOf = (s) => s.camera || { at: [1, 2, 1.5], look: [0, 0, 1], lens: 40 };
  const shots = staging.shots.map((s) => ({ id: s.id, frames: s.frames, start: 1, end: s.frames, lens: cameraOf(s).lens, position: cameraOf(s).at, at: cameraOf(s).at, look: cameraOf(s).look,
    size: (s.frame || {}).size || null, subjects: [], issues: s.issues || [], side: null, crossesAxis: false }));
  const warnings = shots.flatMap((s) => s.issues.map((issue) => s.id + ': ' + issue));
  for (const s of shots) fs.writeFileSync(path.join(opt.out, s.id + '.png'), 'fake');
  fs.writeFileSync(path.join(opt.out, 'camera-check.json'), JSON.stringify({ baseHash: base.layoutHash, shots, warnings }));
  console.log('WHITE_MODEL_OK ' + JSON.stringify({ mode: 'stage', shots: shots.length, warnings }));
} else if (args[0] === 'export') {
  fs.writeFileSync(opt.out, 'fake-glb');
  console.log('WHITE_MODEL_OK ' + JSON.stringify({ mode: 'export', bytes: 8 }));
} else {
  console.error('WHITE_MODEL_ERROR unknown mode ' + args[0]);
  process.exit(2);
}
`;

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

test('scene white models build, register, feed staging and survive the scenes API round trip', async (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hgame-drama-wm-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'drama');
  const project = path.join(root, 'dealer');
  const scenesPath = path.join(project, 'scenes.json');
  const boardPath = path.join(project, 'storyboards', '001.json');
  mkdirSync(path.join(project, 'storyboards'), { recursive: true });
  writeFileSync(path.join(project, 'project.json'), JSON.stringify({ id: 'dealer', name: '货场' }));
  writeFileSync(scenesPath, JSON.stringify([{ id: 'LOC_01', name: '货场', states: [
    { id: 's_default', name: '白天', refImageUrl: '' },
    { id: 's_dusk', name: '黄昏', refImageUrl: '' },
  ] }]));
  writeFileSync(boardPath, JSON.stringify({ scenes: [], shots: [
    { id: 'S01-01', sceneStateId: 'LOC_01:s_default', durationSec: 4, dialogue: '' },
    { id: 'S01-02', sceneStateId: 'LOC_01:s_default', durationSec: 6, dialogue: '' },
  ] }));
  const fakeBlender = path.join(tmp, 'fake-blender.mjs');
  writeFileSync(fakeBlender, FAKE_BLENDER);
  const layout = path.join(tmp, 'layout.json');
  writeFileSync(layout, JSON.stringify({
    sceneId: 'LOC_01', stateId: 's_default', name: '货场', note: '空场',
    objects: [{ id: 'crate', type: 'box', at: [0, 0, 0], size: [1, 1, 1] }],
  }));
  const run = (sub, args) => {
    const res = spawnSync(process.execPath, [TOOL, sub, '--slug', 'dealer', '--data-root', root, '--blender', fakeBlender, ...args], { encoding: 'utf8' });
    return { status: res.status, stderr: res.stderr, json: res.status === 0 ? JSON.parse(res.stdout) : null };
  };

  // 布局的状态必须与 --states 的首个状态一致，否则连 Blender 都不调
  const mismatch = run('build', ['--scene', 'LOC_01', '--states', 's_dusk', '--layout', layout]);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /须与 --scene\/--states/u);

  // --no-register 只落文件，不动场景表；同一空间的两个状态共用一份白模
  const built = run('build', ['--scene', 'LOC_01', '--states', 's_default,s_dusk', '--layout', layout, '--no-register']);
  assert.equal(built.status, 0, built.stderr);
  const target = path.join(project, 'media', 'white-model', 'LOC_01', 's_default');
  // 场景页 3D 预览用的 GLB 随 build 一起产出
  assert.deepEqual(readdirSync(target).sort(), ['base.blend', 'base.glb', 'layout.json', 'objects.json', 'overview.png', 'plan.png']);
  assert.equal(readJson(scenesPath)[0].states[0].whiteModelUrl, undefined);

  // 早期目录缺 GLB 时用 export 补导出，并把 layout 的验证机位补进 objects.json（预览的机位预设靠它）
  rmSync(path.join(target, 'base.glb'));
  const exported = run('export', ['--scene', 'LOC_01']);
  assert.equal(exported.status, 0, exported.stderr);
  assert.equal(exported.json.exported, 1);
  assert.equal(readFileSync(path.join(target, 'base.glb'), 'utf8'), 'fake-glb');
  assert.deepEqual(readJson(path.join(target, 'objects.json')).views, []);

  const registered = run('register', ['--scene', 'LOC_01', '--states', 's_default,s_dusk']);
  assert.equal(registered.status, 0, registered.stderr);
  const states = readJson(scenesPath)[0].states;
  assert.deepEqual(states.map((s) => s.whiteModelUrl), [
    '/files/drama/dealer/media/white-model/LOC_01/s_default/overview.png',
    '/files/drama/dealer/media/white-model/LOC_01/s_default/overview.png',
  ]);
  assert.equal(states[1].whiteModelFile, '/files/drama/dealer/media/white-model/LOC_01/s_default/base.blend');
  assert.equal(states[0].whiteModelPrompt, '空场');

  // 摆位出图：镜长跟分镜走，登记前先备份分镜，只改这些镜头的 whiteModelUrl
  const staging = path.join(tmp, 'staging.json');
  writeFileSync(staging, JSON.stringify({ sceneId: 'LOC_01', stateId: 's_default', shots: [
    { id: 'S01-01', camera: { at: [3, -3, 1.5], look: [0, 0, 1], lens: 35 }, cast: [{ actor: 'CHAR_01', at: [0, 0, 0] }] },
    { id: 'S01-02', camera: { at: [2, -2, 1.5], look: [0, 0, 1], lens: 50 }, cast: [] },
  ] }));
  const staged = run('stage', ['--chapter', '1', '--staging', staging, '--out', path.join(project, 'media', 'white-model', '001', 'staged'), '--register']);
  assert.equal(staged.status, 0, staged.stderr);
  assert.deepEqual(staged.json.shots.map((s) => [s.id, s.frames]), [['S01-01', 96], ['S01-02', 144]]);
  assert.deepEqual(staged.json.changed, ['S01-01', 'S01-02']);
  assert.deepEqual(readJson(boardPath).shots.map((s) => s.whiteModelUrl), [
    '/files/drama/dealer/media/white-model/001/staged/S01-01.png',
    '/files/drama/dealer/media/white-model/001/staged/S01-02.png',
  ]);
  assert.ok(readdirSync(path.join(project, '.backups')).some((name) => name.includes('-white-model.json')));

  // 摆位文件按约定放在 <项目>/staging/<章三位>/<首镜 ID>.json，--run 直接找到；frame 语义化取景由 Blender 解算出机位
  const stagingDir = path.join(project, 'staging', '001');
  mkdirSync(stagingDir, { recursive: true });
  writeFileSync(path.join(stagingDir, 'S01-02.json'), JSON.stringify({ sceneId: 'LOC_01', stateId: 's_default', shots: [
    { id: 'S01-02', frame: { subjects: ['CHAR_01'], size: 'close' }, cast: [{ actor: 'CHAR_01', at: [0, 0, 0] }] },
  ] }));
  const byRun = run('stage', ['--chapter', '1', '--run', 'S01-02', '--register']);
  assert.equal(byRun.status, 0, byRun.stderr);
  assert.equal(byRun.json.staging, 'staging/001/S01-02.json');
  assert.deepEqual([byRun.json.shots[0].size, byRun.json.shots[0].at, typeof byRun.json.seconds], ['close', [1, 2, 1.5], 'number']);
  assert.equal(readJson(boardPath).shots[1].whiteModelUrl, '/files/drama/dealer/media/white-model/001/s01-02/S01-02.png');

  // 核对有告警（主体画外 / 被挡 / 跳轴）时不登记，确认机位无误后 --force 才写回
  writeFileSync(path.join(stagingDir, 'S01-01.json'), JSON.stringify({ sceneId: 'LOC_01', stateId: 's_default', shots: [
    { id: 'S01-01', camera: { at: [3, -3, 1.5], look: [0, 0, 1], lens: 35 }, cast: [], issues: ['CHAR_01 不在画内'] },
  ] }));
  const blocked = run('stage', ['--chapter', '1', '--run', 'S01-01', '--register']);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /有告警，未登记/u);
  assert.equal(readJson(boardPath).shots[0].whiteModelUrl, '/files/drama/dealer/media/white-model/001/staged/S01-01.png');
  const forced = run('stage', ['--chapter', '1', '--run', 'S01-01', '--register', '--force']);
  assert.equal(forced.status, 0, forced.stderr);
  assert.deepEqual(forced.json.warnings, ['S01-01: CHAR_01 不在画内']);
  // 被拦下的那次也会出图供人核对（落在 s01-01/），--force 重出一份再登记
  assert.equal(readJson(boardPath).shots[0].whiteModelUrl, '/files/drama/dealer/media/white-model/001/s01-01-v2/S01-01.png');

  const status = run('status', ['--chapter', '1', '--json']);
  assert.equal(status.status, 0, status.stderr);
  assert.deepEqual([status.json.scenes.withWhiteModel, status.json.missingWhiteModels], [2, []]);
  assert.deepEqual([status.json.chapter.withWhiteModel, status.json.chapter.missingWhiteModelShots, status.json.chapter.staleShots], [2, [], []]);

  // 取景收紧：只按人工布景（地形、总览隐藏的构件不参与）写 overview.target/size 并重建；基础白模一变，已登记的透视图判为过期
  const wide = path.join(tmp, 'layout-wide.json');
  writeFileSync(wide, JSON.stringify({ sceneId: 'LOC_01', stateId: 's_default', name: '货场', note: '空场', objects: [
    { id: 'ground', type: 'plane', at: [0, 0, 0], size: [400, 400] },
    { id: 'crate', type: 'box', at: [10, 4, 0], size: [2, 2, 2] },
    { id: 'beam', type: 'box', at: [0, 0, 0], size: [60, 60, 1], hide: ['overview'] },
  ] }));
  assert.equal(run('build', ['--scene', 'LOC_01', '--layout', wide, '--no-register']).status, 0);
  const reframed = run('reframe', ['--scene', 'LOC_01', '--states', 's_default,s_dusk']);
  assert.equal(reframed.status, 0, reframed.stderr);
  assert.deepEqual(reframed.json.reframed, { setObjects: ['crate'], overview: { target: [10, 4, 0], size: [2.3, 2.3], height: 12 } });
  assert.deepEqual(readJson(path.join(target, 'layout.json')).overview, reframed.json.reframed.overview);
  assert.deepEqual(reframed.json.states, ['s_default', 's_dusk']);
  assert.deepEqual(run('status', ['--chapter', '1', '--json']).json.chapter.staleShots, ['S01-01', 'S01-02']);

  // 场景接口往返不丢白模字段，总览图能经 WebAsset 访问
  mkdirSync(path.join(tmp, 'assets'), { recursive: true });
  const server = createWebAssetServer({
    siteRoot: WEBASSET_ROOT,
    imageRoot: path.join(tmp, 'assets'),
    dramaRoot: root,
    dbPath: path.join(tmp, 'assets.db'),
    htmlGamesRoot: path.join(tmp, 'html-games'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/files/drama/dealer/media/white-model/LOC_01/s_default/overview.png`)).status, 200);
    const bundle = await (await fetch(`${base}/api/drama/projects/dealer`)).json();
    assert.equal(bundle.scenes[0].states[1].whiteModelPrompt, '空场');
    const put = await fetch(`${base}/api/drama/projects/dealer/scenes`, {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scenes: bundle.scenes }),
    });
    assert.equal(put.status, 200);
    const saved = readJson(scenesPath)[0].states[0];
    assert.deepEqual([saved.whiteModelUrl, saved.whiteModelFile, saved.whiteModelPrompt], [
      '/files/drama/dealer/media/white-model/LOC_01/s_default/overview.png',
      '/files/drama/dealer/media/white-model/LOC_01/s_default/base.blend',
      '空场',
    ]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

// 总览联络表走 ffmpeg xstack，没装则跳过
const ffmpegSkip = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 ? false : '需要 ffmpeg';

test('the overview contact sheet tiles every built white model once', { skip: ffmpegSkip }, (t) => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hgame-drama-wm-sheet-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'drama');
  const project = path.join(root, 'dealer');
  mkdirSync(path.join(project, 'storyboards'), { recursive: true });
  writeFileSync(path.join(project, 'scenes.json'), '[]');
  const fakeBlender = path.join(tmp, 'fake-blender.mjs');
  writeFileSync(fakeBlender, FAKE_BLENDER);
  for (const [sceneId, stateId] of [['LOC_01', 's_default'], ['LOC_02', 's_default'], ['LOC_02', 's_night']]) {
    const layout = path.join(tmp, `${sceneId}-${stateId}.json`);
    writeFileSync(layout, JSON.stringify({ sceneId, stateId, name: '货场', note: '空场', objects: [{ id: 'crate', type: 'box', at: [0, 0, 0], size: [1, 1, 1] }] }));
    const built = spawnSync(process.execPath, [TOOL, 'build', '--slug', 'dealer', '--data-root', root, '--blender', fakeBlender, '--scene', sceneId, '--state', stateId,
      '--layout', layout, '--no-register'], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
    // 假 Blender 只写占位文件；联络表要真图，用 ffmpeg 生成一张灰图顶上
    execFileSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'color=gray:s=64x36', '-frames:v', '1', path.join(project, 'media', 'white-model', sceneId, stateId, 'overview.png')], { stdio: 'pipe' });
  }
  const sheetPath = path.join(tmp, 'sheet.png');
  const sheet = spawnSync(process.execPath, [TOOL, 'sheet', '--slug', 'dealer', '--data-root', root, '--scenes', 'LOC_01,LOC_02', '--out', sheetPath], { encoding: 'utf8' });
  assert.equal(sheet.status, 0, sheet.stderr);
  assert.deepEqual([JSON.parse(sheet.stdout).items, JSON.parse(sheet.stdout).cols], [3, 3]);
  assert.ok(statSync(sheetPath).size > 0);
});

// 真 Blender 冒烟：只冒充 Blender 测不到的 Python 路径（构件面索引、总览取景）。解析顺序同 CLI：HGAME_BLENDER > .hgame.local.json；没装则跳过。
const localConfig = path.resolve(WEBASSET_ROOT, '../.hgame.local.json');
const REAL_BLENDER = process.env.HGAME_BLENDER || (() => {
  try { return JSON.parse(readFileSync(localConfig, 'utf8')).model3d?.blenderPath || ''; } catch { return ''; }
})();

test('real Blender builds every roof ridge and frames the overview on the declared set', { skip: !REAL_BLENDER || !existsSync(REAL_BLENDER) ? '需要 Blender' : false }, (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'hgame-wm-real-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const layout = path.join(dir, 'layout.json');
  const out = path.join(dir, 'out');
  writeFileSync(layout, JSON.stringify({
    schemaVersion: 1, sceneId: 'LOC_T', stateId: 's_default', name: '屋顶与取景', kind: 'exterior', note: '冒烟',
    overview: { target: [0, 0, 0], size: [20, 12] },
    objects: [
      { id: 'ground', type: 'plane', at: [0, 0, 0], size: [400, 400], mat: 'ground' },
      { id: 'hall-x', type: 'box', at: [-3, 0, 0], size: [6, 4, 3], mat: 'plaster' },
      { id: 'roof-x', type: 'roof', at: [-6, -2, 3], size: [6, 4], z: 3, h: 1.6, ridge: 'x' },
      { id: 'hall-y', type: 'box', at: [4, 0, 0], size: [4, 6, 3], mat: 'plaster' },
      { id: 'roof-y', type: 'roof', at: [2, -3, 3], size: [4, 6], z: 3, h: 1.4, ridge: 'y' },
    ],
    lights: [], views: [],
  }));
  const run = spawnSync(REAL_BLENDER, ['--background', '--factory-startup', '--python-exit-code', '2', '-P',
    path.resolve(WEBASSET_ROOT, '../.agents/skills/drama-production/scripts/white-model.py'), '--', 'build', '--layout', layout, '--out', out], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout + run.stderr, /WHITE_MODEL_OK/);
  for (const name of ['base.blend', 'overview.png', 'plan.png']) assert.ok(statSync(path.join(out, name)).size > 0, name);
  // 场景页 3D 预览用的 GLB：灰阶材质要真的导出成 baseColorFactor（节点材质默认全是 0.8 灰），构件 id 随 extras 带出，比例网格不进文件
  const glb = readFileSync(path.join(out, 'base.glb'));
  assert.equal(glb.readUInt32LE(0), 0x46546c67);
  const doc = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8'));
  const colors = new Set(doc.materials.map((m) => m.pbrMetallicRoughness.baseColorFactor.slice(0, 3).map((v) => v.toFixed(2)).join(',')));
  assert.ok(colors.size >= 2, `materials ${[...colors].join(' ')}`);
  assert.ok(doc.nodes.some((n) => n.extras?.wm_id), 'node extras carry wm_id');
  assert.ok(!doc.nodes.some((n) => String(n.name).startsWith('_grid')), 'guides stay out of the glb');
  const { cameras, bounds, views } = readJson(path.join(out, 'objects.json'));
  assert.deepEqual(views, []);
  // 400 m 的地面只按 20×12 的布景取景：机位看向布景盒中心，且离它远小于包住整块地面所需的距离
  assert.ok(Math.abs(bounds.max[0] - bounds.min[0]) > 390);
  assert.ok(Math.abs(cameras.overview.look[2] - 15) < 0.01);
  const distance = Math.hypot(...cameras.overview.at.map((v, i) => v - cameras.overview.look[i]));
  assert.ok(distance > 20 && distance < 150, `overview camera distance ${distance}`);
});
