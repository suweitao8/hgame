#!/usr/bin/env node
// 漫剧白模工具（Node 端）：调 Blender 无头运行 white-model.py，把产物落到项目媒体目录并登记到场景 / 分镜。
//   build  --slug <slug> --scene <LOC> [--state <id>] [--states a,b] [--layout <json>] [--no-register]
//          基础白模（空景）-> media/white-model/<LOC>/<首个状态>/（base.blend、base.glb、objects.json、overview / plan / view-*.png），
//          并写回各状态的 whiteModelUrl / whiteModelFile / whiteModelPrompt
//   register --slug <slug> --scene <LOC> [--state <id>] [--states a,b]
//          把已建好的白模目录登记到场景状态（批量建白模时只建不登记，最后统一登记）
//   export  --slug <slug> [--scene <LOC>] [--states a,b]
//          给已建好的白模补导出 base.glb（场景页 3D 预览用）；不带 --scene 时补齐全部
//   stage  --slug <slug> --chapter <n> (--run <首镜 ID> | --staging <json> | --all) [--out <dir>] [--register] [--shots a,b] [--video] [--force]
//          在基础白模上按分镜摆替身 / 道具 / 机位、查轴线与入画遮挡、出逐镜透视图（加 --video 顺带出稳定比例的白模预览视频）；摆位文件约定在 <项目>/staging/<章三位>/<首镜 ID>.json。
//          角色模板 / 身高 / 体型以 characters.json 为唯一真值源，staging.actors 不得与之冲突（除非显式 --allow-actor-override）。
//   audit-cast --slug <slug> [--chapter <n>] [--strict] [--json]
//          核对角色身高体型标准（characters.json）与全章/全项目 staging 摆位跨分镜身高比例一致性
//   status --slug <slug> [--chapter <n>] [--json]
//          列出各场景状态的基础白模、本章各镜的透视图是否齐全 / 是否过期（基础白模重建后）
//   sheet   --slug <slug> [--scenes a,b] [--cols 5] [--out <png>]
//          把所有白模的 overview.png 拼成一张联络表，逐个检查主体布景是否占满画面
//   reframe --slug <slug> --scene <LOC> [--exclude "id,前缀"] [--target "x y z"] [--size "w d"] [--no-register]
//          总览里布景缩成一角时，按人工布景（排除地形 / 水面 / 树石 / 总览隐藏的构件）的包围盒收紧取景并重建
// Blender 路径：--blender > 环境变量 HGAME_BLENDER > .hgame.local.json 的 model3d.blenderPath > PATH 上的 blender
// 通用参数：--data-root <dir> 指定项目数据根目录（默认 webasset/data/drama）
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { WHITE_MODEL_COLORS, findShotColorCollisions, resolveWhiteModelColorFamily, resolveWhiteModelColorLabel } from '../../../../webasset/lib/drama-white-model-colors.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
const BLENDER_SCRIPT = path.join(SCRIPT_DIR, 'white-model.py');
const ANNY_SCRIPT = path.join(SCRIPT_DIR, 'anny-rig.py');
const VERIFIED_POSES_FILE = path.join(REPO_ROOT, 'webasset/public/models/drama-rigs/verified-poses.json');
const POSE_LAYER_MASKS = {
  lower: ['pelvis', 'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r'],
  upper: ['spine_01', 'spine_02', 'neck_01', 'head', 'upperarm_l', 'lowerarm_l', 'hand_l', 'upperarm_r', 'lowerarm_r', 'hand_r'],
};
const WEBASSET_URL = process.env.WEBASSET_URL || 'http://127.0.0.1:4174';
const FPS = 24;

function fail(message) {
  console.error(JSON.stringify({ ok: false, error: message }, null, 2));
  process.exit(1);
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// 先写临时文件再改名：场景表与分镜会被多个会话同时读写
function writeJson(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

function projectDir(slug) {
  const clean = String(slug || '').trim();
  if (!clean) fail('Missing required --slug');
  const dir = path.join(values['data-root'] ? path.resolve(values['data-root']) : path.join(REPO_ROOT, 'webasset/data/drama'), clean);
  if (!fs.existsSync(dir)) fail(`Drama project directory not found: ${dir}`);
  return dir;
}

function resolveBlender(flags) {
  const candidates = [flags.blender, process.env.HGAME_BLENDER];
  try {
    candidates.push(readJson(path.join(REPO_ROOT, '.hgame.local.json'))?.model3d?.blenderPath);
  } catch {
    // 没有本地配置时回退到 PATH
  }
  const found = candidates.find((p) => typeof p === 'string' && p.trim() && fs.existsSync(p.trim()));
  return found ? found.trim() : 'blender';
}

function runBlender(blender, mode, args, { blend } = {}) {
  // Blender 脚本抛异常时默认仍返回 0，所以要加 --python-exit-code，并以 WHITE_MODEL_OK 标记为准。
  // --blender 给的是 .mjs/.js 时改用 Node 跑它（测试里冒充 Blender）。
  const script = /\.[cm]?js$/i.test(blender);
  const [command, prefix] = script ? [process.execPath, [blender]] : [blender, []];
  const argv = [...prefix, '--background', '--factory-startup', '--python-exit-code', '2', ...(blend ? [blend] : []), '-P', BLENDER_SCRIPT, '--', mode, ...args];
  const res = spawnSync(command, argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const output = `${res.stdout || ''}\n${res.stderr || ''}`;
  const lines = output.trim().split(/\r?\n/);
  const errorLine = lines.find((line) => line.includes('WHITE_MODEL_ERROR'));
  const okLine = lines.find((line) => line.startsWith('WHITE_MODEL_OK '));
  if (res.error) fail(`Blender 启动失败：${res.error.message}`);
  if (errorLine) fail(errorLine.replace(/^.*WHITE_MODEL_ERROR\s*/, ''));
  if (!okLine) fail(`Blender 没有正常完成（退出码 ${res.status}）：\n${lines.slice(-14).join('\n')}`);
  return JSON.parse(okLine.slice('WHITE_MODEL_OK '.length));
}

async function verifyHttp(urlPath) {
  try {
    const res = await fetch(`${WEBASSET_URL}${urlPath}`);
    if (res.body) await res.body.cancel();
    return res.ok ? res.status : 0;
  } catch {
    return 0;
  }
}

const mediaUrl = (slug, dir, file) => `/files/drama/${slug}/media/${path.relative(path.join(dir, 'media'), file).split(path.sep).join('/')}`;

function findState(scenes, sceneId, stateId) {
  const scene = scenes.find((s) => s.id === sceneId);
  if (!scene) fail(`Scene not found: ${sceneId}`);
  const state = (scene.states || []).find((s) => s.id === stateId) || scene.states?.[0];
  if (!state) fail(`Scene state not found: ${sceneId}:${stateId}`);
  return { scene, state };
}

// 把 media/white-model/<LOC>/<首个状态>/ 里的白模登记到各场景状态。批量建白模时各任务只建不登记（--no-register），
// 最后由 register 统一写入，避免多个任务并发改写场景表。
async function registerWhiteModel({ slug, dir, sceneId, states }) {
  const target = path.join(dir, 'media', 'white-model', sceneId, states[0]);
  const layoutPath = path.join(target, 'layout.json');
  if (!fs.existsSync(layoutPath)) fail(`缺少布局文件 ${layoutPath}`);
  const layout = readJson(layoutPath);
  if (layout.sceneId !== sceneId || layout.stateId !== states[0]) {
    fail(`layout.json 的 sceneId/stateId（${layout.sceneId}/${layout.stateId}）须与 --scene/--states 的首个状态一致（${sceneId}/${states[0]}）`);
  }
  for (const name of ['base.blend', 'objects.json', 'overview.png', 'plan.png']) {
    if (!fs.existsSync(path.join(target, name))) fail(`缺少 ${name}，先用 build 生成`);
  }
  const scenesPath = path.join(dir, 'scenes.json');
  const scenes = readJson(scenesPath);
  const previewFile = fs.existsSync(path.join(target, 'view-ref.png')) ? 'view-ref.png' : 'overview.png';
  const url = mediaUrl(slug, dir, path.join(target, previewFile));
  for (const stateId of states) {
    const { state } = findState(scenes, sceneId, stateId);
    if (state.id !== stateId) fail(`Scene state not found: ${sceneId}:${stateId}`);
    state.whiteModelUrl = url;
    state.whiteModelFile = mediaUrl(slug, dir, path.join(target, 'base.blend'));
    if (layout.note) state.whiteModelPrompt = String(layout.note).trim();
  }
  writeJson(scenesPath, scenes);
  return { url, http: await verifyHttp(url) };
}

async function cmdBuild(flags, { quiet = false } = {}) {
  if (!flags.scene) fail('Usage: build --slug <slug> --scene <LOC> [--state <id>] [--states a,b] [--layout <layout.json>]');
  const dir = projectDir(flags.slug);
  const sceneId = String(flags.scene);
  const states = String(flags.states || flags.state || 's_default').split(',').map((s) => s.trim()).filter(Boolean);
  // 同一空间的时间 / 天气变体共用一份白模：文件落在首个状态的目录，其余状态指向同一组文件
  const target = path.join(dir, 'media', 'white-model', sceneId, states[0]);
  const layoutPath = path.join(target, 'layout.json');
  if (flags.layout) {
    if (!fs.existsSync(flags.layout)) fail(`Layout not found: ${flags.layout}`);
    fs.mkdirSync(target, { recursive: true });
    fs.copyFileSync(flags.layout, layoutPath);
  }
  if (!fs.existsSync(layoutPath)) fail(`缺少布局文件 ${layoutPath}（用 --layout <json> 指定，或先写好）`);
  const layout = readJson(layoutPath);
  if (layout.sceneId !== sceneId || layout.stateId !== states[0]) {
    fail(`layout.json 的 sceneId/stateId（${layout.sceneId}/${layout.stateId}）须与 --scene/--states 的首个状态一致（${sceneId}/${states[0]}）`);
  }
  const result = runBlender(resolveBlender(flags), 'build', ['--layout', layoutPath, '--out', target]);
  for (const name of ['base.blend', 'base.glb', 'objects.json', 'overview.png', 'plan.png']) {
    if (!fs.existsSync(path.join(target, name))) fail(`Blender 没有产出 ${name}`);
  }
  const out = { ok: true, sceneId, states, dir: target, ...result };
  if (flags['no-register']) {
    if (!quiet) console.log(JSON.stringify(out, null, 2));
    return out;
  }
  const registered = { ...out, ...(await registerWhiteModel({ slug: flags.slug, dir, sceneId, states })) };
  if (!quiet) console.log(JSON.stringify(registered, null, 2));
  return registered;
}

async function cmdRegister(flags) {
  if (!flags.scene) fail('Usage: register --slug <slug> --scene <LOC> [--state <id>] [--states a,b]');
  const sceneId = String(flags.scene);
  const states = String(flags.states || flags.state || 's_default').split(',').map((s) => s.trim()).filter(Boolean);
  console.log(JSON.stringify({ ok: true, sceneId, states, ...(await registerWhiteModel({ slug: flags.slug, dir: projectDir(flags.slug), sceneId, states })) }, null, 2));
}

// 给已建好的 base.blend 补导出 base.glb（场景页 3D 预览用）。不带 --scene 时补齐项目里全部白模；
// 早期目录的 objects.json 没有 views，顺手从 layout.json 补上，预览的验证机位靠它。
function cmdExport(flags) {
  const dir = projectDir(flags.slug);
  const targets = [];
  if (flags.scene) {
    const states = String(flags.states || flags.state || 's_default').split(',').map((s) => s.trim()).filter(Boolean);
    targets.push({ sceneId: String(flags.scene), dir: path.join(dir, 'media', 'white-model', flags.scene, states[0]) });
  } else {
    for (const item of builtWhiteModels(flags)) targets.push({ sceneId: item.sceneId, dir: item.dir });
  }
  if (!targets.length) fail('没有已建成的白模');
  const blender = resolveBlender(flags);
  const exported = [];
  for (const { sceneId, dir: target } of targets) {
    const blend = path.join(target, 'base.blend');
    if (!fs.existsSync(blend)) { fail(`缺少 ${blend}，先用 build 生成`); }
    const result = runBlender(blender, 'export', ['--blend', blend, '--out', path.join(target, 'base.glb')]);
    const objectsPath = path.join(target, 'objects.json');
    const objects = readJson(objectsPath);
    if (!Array.isArray(objects.views)) {
      objects.views = (readJson(path.join(target, 'layout.json')).views || []).map((v) => ({ id: v.id, at: v.at, look: v.look, lens: v.lens }));
      writeJson(objectsPath, objects);
    }
    exported.push({ sceneId, dir: target, ...result });
  }
  console.log(JSON.stringify({ ok: true, exported: exported.length, items: exported }, null, 2));
}

function padChapter(n) {
  return String(Number(n) || 1).padStart(3, '0');
}

// 摆位文件约定放在 <项目>/staging/<章三位>/<首镜 ID>.json；--staging 可以另指文件，--all 跑本章全部摆位
function stagingFiles(flags) {
  if (flags.staging) return [path.resolve(flags.staging)];
  if (!flags.chapter) fail('Usage: stage --slug <slug> --chapter <n> (--run <首镜 ID> | --staging <json> | --all) [--register] [--shots a,b] [--force]');
  const folder = path.join(projectDir(flags.slug), 'staging', padChapter(flags.chapter));
  if (!flags.all) {
    if (!flags.run) fail('Usage: stage --slug <slug> --chapter <n> (--run <首镜 ID> | --staging <json> | --all) [--register] [--shots a,b] [--force]');
    return [path.join(folder, `${flags.run}.json`)];
  }
  const list = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(folder, f)) : [];
  if (!list.length) fail(`本章没有摆位文件：${folder}`);
  return list;
}

const SPEC_KEYS = ['template', 'height', 'build', 'color', 'size', 'tails', 'heads'];

function specMismatchReason(key, baseVal, ovVal) {
  if (baseVal === undefined || ovVal === undefined) return '';
  if (key === 'height') {
    if (Math.abs(Number(ovVal) - Number(baseVal)) > 0.01) return `height ${ovVal} 与标准 ${baseVal} 不一致`;
    return '';
  }
  if (key === 'size') {
    if (!Array.isArray(baseVal) || !Array.isArray(ovVal) || baseVal.length !== 3 || ovVal.length !== 3) return `size ${JSON.stringify(ovVal)} 与标准 ${JSON.stringify(baseVal)} 不一致`;
    if (baseVal.some((v, i) => Math.abs(Number(v) - Number(ovVal[i])) > 0.01)) return `size ${JSON.stringify(ovVal)} 与标准 ${JSON.stringify(baseVal)} 不一致`;
    return '';
  }
  if (key === 'tails' || key === 'heads') {
    if (Number(ovVal) !== Number(baseVal)) return `${key} ${ovVal} 与标准 ${baseVal} 不一致`;
    return '';
  }
  if (key === 'template' || key === 'build') {
    if (String(ovVal).trim().toLowerCase() !== String(baseVal).trim().toLowerCase()) return `${key} ${ovVal} 与标准 ${baseVal} 不一致`;
  }
  return '';
}

function mergeActorsFromCharacters(dir, staging, shots, board, { allowActorOverride = false } = {}) {
  const charsPath = path.join(dir, 'characters.json');
  const characters = fs.existsSync(charsPath) ? readJson(charsPath) : [];
  const charById = new Map(characters.map((c) => [c.id, c]));
  const actors = {};
  for (const [id, spec] of Object.entries(staging.actors || {})) {
    actors[id] = { ...spec };
  }
  const variantByActor = new Map();
  for (const shot of shots) {
    const boardShot = board?.shots?.find((s) => s.id === shot.id);
    for (const ref of boardShot?.characterIds || []) {
      if (typeof ref === 'object' && ref?.characterId && ref?.variantId && !variantByActor.has(ref.characterId)) {
        variantByActor.set(ref.characterId, ref.variantId);
      }
    }
  }
  const usedIds = new Set([
    ...Object.keys(actors),
    ...(staging.cast || []).map((c) => c.actor),
    ...shots.flatMap((s) => (s.cast || []).map((c) => c.actor)),
  ].filter(Boolean));
  const conflicts = [];
  for (const id of usedIds) {
    const ch = charById.get(id);
    if (!ch) continue;
    const vid = variantByActor.get(id);
    const variant = (vid && (ch.variants || []).find((v) => v.id === vid)) || null;
    const base = {};
    for (const key of SPEC_KEYS) {
      if (variant?.[key] !== undefined) base[key] = variant[key];
      else if (ch[key] !== undefined) base[key] = ch[key];
    }
    if (base.template === undefined && (variant?.shape || ch.shape)) base.template = variant?.shape || ch.shape;
    const ov = actors[id] || {};
    for (const key of ['template', 'height', 'build', 'size', 'tails', 'heads']) {
      const reason = specMismatchReason(key, base[key], ov[key]);
      if (reason) conflicts.push(`${id}${vid ? `(${vid})` : ''}: staging.actors ${reason}`);
    }
    if (vid && !ov.variantId) base.variantId = vid;
    actors[id] = { ...base, ...ov };
  }
  if (conflicts.length && !allowActorOverride) {
    fail(`角色身高/体型与 characters.json 标准冲突（请删去 staging.actors 覆写或更新 characters.json）：\n${conflicts.join('\n')}`);
  }
  return { actors, conflicts };
}

let _glbIoPromise = null;
async function getGlbIo() {
  if (!_glbIoPromise) {
    _glbIoPromise = (async () => {
      const [{ NodeIO }, { KHRONOS_EXTENSIONS, EXTMeshoptCompression }, { MeshoptDecoder }] = await Promise.all([
        import('@gltf-transform/core'),
        import('@gltf-transform/extensions'),
        import('meshoptimizer'),
      ]);
      await MeshoptDecoder.ready;
      return new NodeIO()
        .registerExtensions([...KHRONOS_EXTENSIONS, EXTMeshoptCompression])
        .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
    })();
  }
  return _glbIoPromise;
}

function resolvePropModelFile(projectPath, rawModel) {
  const s = String(rawModel || '').trim();
  if (!s) return null;
  const candidates = path.isAbsolute(s)
    ? [s]
    : [path.join(projectPath, s), path.join(REPO_ROOT, 'webasset', s), path.join(REPO_ROOT, s)];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

// Blender 5.0 glTF 导入器不支持 EXT_meshopt_compression：发现时解码并缓存为临时非压缩 GLB，供 staging copy 使用
async function prepareStagePropsModels(projectPath, stagingData) {
  const allProps = [
    ...(Array.isArray(stagingData.props) ? stagingData.props : []),
    ...(Array.isArray(stagingData.shots) ? stagingData.shots.flatMap((s) => (Array.isArray(s.props) ? s.props : [])) : []),
  ].filter((p) => p && p.model);
  if (!allProps.length) return stagingData;

  const cacheDir = path.join(os.tmpdir(), 'hgame-wm-props');
  const nextRootProps = Array.isArray(stagingData.props) ? stagingData.props.map((p) => ({ ...p })) : stagingData.props;
  const nextShots = Array.isArray(stagingData.shots)
    ? stagingData.shots.map((s) => (Array.isArray(s.props) ? { ...s, props: s.props.map((p) => ({ ...p })) } : s))
    : stagingData.shots;

  const rewriteList = [
    ...(Array.isArray(nextRootProps) ? nextRootProps : []),
    ...(Array.isArray(nextShots) ? nextShots.flatMap((s) => (Array.isArray(s.props) ? s.props : [])) : []),
  ];

  for (const prop of rewriteList) {
    if (!prop?.model) continue;
    const resolved = resolvePropModelFile(projectPath, prop.model);
    if (!resolved || !resolved.toLowerCase().endsWith('.glb')) continue;
    const rawBuf = fs.readFileSync(resolved);
    if (!rawBuf.includes('EXT_meshopt_compression')) {
      prop.model = resolved;
      continue;
    }
    const st = fs.statSync(resolved);
    const key = crypto.createHash('sha1').update(`${resolved}|${st.mtimeMs}|${st.size}`).digest('hex').slice(0, 16);
    const cachedGlb = path.join(cacheDir, `${key}.glb`);
    if (!fs.existsSync(cachedGlb)) {
      fs.mkdirSync(cacheDir, { recursive: true });
      const io = await getGlbIo();
      const doc = await io.read(resolved);
      for (const ext of doc.getRoot().listExtensionsUsed()) {
        if (ext.extensionName === 'EXT_meshopt_compression') ext.dispose();
      }
      await io.write(cachedGlb, doc);
    }
    prop.model = cachedGlb;
  }

  return { ...stagingData, props: nextRootProps, shots: nextShots };
}

function resolveAnnyPython() {
  const candidates = [process.env.HGAME_ANNY_PYTHON];
  const localCfgPath = path.join(REPO_ROOT, '.hgame.local.json');
  if (fs.existsSync(localCfgPath)) {
    try {
      const cfg = readJson(localCfgPath);
      candidates.push(cfg?.model3d?.annyPythonExe, cfg?.speech?.pythonExe);
    } catch { /* ignore */ }
  }
  for (const cand of candidates) {
    if (cand && fs.existsSync(cand)) return cand;
  }
  return null;
}

function inferAnnyPhenotype(charDef, variantDef, actorSpec = {}) {
  const explicit = actorSpec?.anny || variantDef?.anny || charDef?.anny || {};
  const build = String(actorSpec?.build || variantDef?.build || charDef?.build || '').toLowerCase();
  const desc = [
    actorSpec?.label, charDef?.name, charDef?.role, charDef?.prompt,
    variantDef?.shotPrompt, variantDef?.prompt,
  ].filter(Boolean).join(' ');

  const H = Number(actorSpec?.height || variantDef?.height || charDef?.height || 1.7);
  const isFemale = build === 'female' || build === 'female_slim'
    || (!['male', 'broad', 'heavy'].includes(build) && /女性|女孩|女童|少女|姑娘|女人|夫人|少妇|母亲|娘亲|阿姨|奶奶|姐妹|female|woman|girl/i.test(desc));
  const isChild = build === 'child'
    || (!['male', 'broad', 'heavy', 'elder', 'female', 'female_slim'].includes(build) && H < 1.5 && /幼童|小女孩|女童|孩童|(?<!\d)[5-9]岁|(?<!\d)1[0-2]岁|儿童/.test(desc));
  const isElder = build === 'elder' || (!isChild && /老年|老人|暮年|风烛残年|老者|爷爷|奶奶|(?<!\d)[6-8]\d岁/.test(desc));

  let age = 0.72;
  if (isChild) age = 0.28;
  else if (isElder) age = 0.95;
  else if (/(?<!\d)1[3-7]岁|少年|少女|初中|高中/.test(desc)) age = 0.48;
  else if (/(?<!\d)2\d岁|青年|现代/.test(desc)) age = 0.68;
  else if (/(?<!\d)[3-5]\d岁|中年/.test(desc)) age = 0.80;

  let muscle = isFemale ? 0.32 : 0.54;
  let weight = isFemale ? 0.36 : 0.48;
  if (isChild) {
    muscle = 0.22; weight = 0.34;
  } else if (build === 'broad' || build === 'muscular') {
    muscle = 0.88; weight = 0.76;
  } else if (build === 'heavy' || build === 'fat') {
    muscle = 0.42; weight = 0.92;
  } else if (isElder || /枯瘦|瘦削|消瘦|风烛残年/.test(desc)) {
    muscle = 0.16; weight = 0.22;
  } else if (build === 'thin' || build === 'slim' || build === 'female_slim') {
    muscle = 0.28; weight = 0.24;
  } else if (/壮硕|阔肩|宽肩|结实|魁梧|武道/.test(desc)) {
    muscle = 0.85; weight = 0.72;
  } else if (/胖|肥胖|圆腹|富态/.test(desc)) {
    muscle = 0.40; weight = 0.85;
  } else if (/清瘦|苗条|纤细/.test(desc)) {
    muscle = 0.30; weight = 0.28;
  }

  const proportions = explicit.proportions ?? (build === 'broad' ? 0.64 : build === 'heavy' ? 0.62 : isFemale ? 0.56 : 0.52);
  return {
    gender: explicit.gender ?? (isFemale ? (isChild ? 0.90 : 0.96) : 0.0),
    age: explicit.age ?? age,
    muscle: explicit.muscle ?? muscle,
    weight: explicit.weight ?? weight,
    proportions,
  };
}

// 为所有人形角色生成无胡须、年龄/性别/体型与 characters.json 一致的 naver/anny 素体绑定 GLB（按特征哈希缓存）
function prepareStageAnnyActors(projectPath, actors) {
  if (!fs.existsSync(ANNY_SCRIPT)) return actors;
  const pythonExe = resolveAnnyPython();
  if (!pythonExe) return actors;
  const charsPath = path.join(projectPath, 'characters.json');
  const characters = fs.existsSync(charsPath) ? readJson(charsPath) : [];
  const charById = new Map(characters.map((c) => [c.id, c]));
  const scriptStat = fs.statSync(ANNY_SCRIPT);
  const cacheDir = path.join(os.tmpdir(), 'hgame-wm-anny');
  const outActors = {};
  const jobs = [];

  for (const [id, spec] of Object.entries(actors || {})) {
    const next = { ...spec };
    const tmpl = String(next.template || next.shape || 'humanoid').toLowerCase();
    if (tmpl !== 'humanoid' || next.model) {
      outActors[id] = next;
      continue;
    }
    const ch = charById.get(id);
    const variant = (next.variantId && (ch?.variants || []).find((v) => v.id === next.variantId)) || ch?.variants?.[0];
    const phen = inferAnnyPhenotype(ch, variant, next);
    const hash = crypto.createHash('sha1')
      .update(`${scriptStat.mtimeMs}|${scriptStat.size}|${JSON.stringify(phen)}`)
      .digest('hex')
      .slice(0, 16);
    const glbFile = path.join(cacheDir, `${hash}.glb`);
    if (!fs.existsSync(glbFile)) {
      jobs.push({ out: glbFile, ...phen });
    }
    next.model = glbFile;
    outActors[id] = next;
  }

  if (jobs.length) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const batchFile = path.join(cacheDir, `batch-${Date.now()}.json`);
    fs.writeFileSync(batchFile, JSON.stringify(jobs, null, 2), 'utf8');
    try {
      execFileSync(pythonExe, [ANNY_SCRIPT, '--batch', batchFile], { stdio: 'pipe', windowsHide: true });
    } finally {
      try { fs.unlinkSync(batchFile); } catch { /* ignore */ }
    }
  }
  return outActors;
}

// 一份摆位：在基础白模上摆替身 / 道具 / 机位、查轴线与入画遮挡、出逐镜透视图；--register 把每镜 whiteModelUrl 写回分镜
async function stageOne(flags, stagingPath) {
  const started = Date.now();
  const dir = projectDir(flags.slug);
  if (!fs.existsSync(stagingPath)) fail(`Staging not found: ${stagingPath}`);
  const staging = readJson(stagingPath);
  const scenes = readJson(path.join(dir, 'scenes.json'));
  const { scene, state } = findState(scenes, staging.sceneId, staging.stateId);
  if (!state.whiteModelFile) fail(`${scene.id}:${state.id} 还没有基础白模，先跑 build`);
  const baseBlend = path.join(dir, 'media', state.whiteModelFile.split('/media/')[1]);
  if (!fs.existsSync(baseBlend)) fail(`基础白模文件不存在：${baseBlend}`);

  const chapter = padChapter(flags.chapter);
  const boardPath = path.join(dir, 'storyboards', `${chapter}.json`);
  const board = readJson(boardPath);
  const only = flags.shots ? new Set(String(flags.shots).split(',').map((s) => s.trim())) : null;
  const shots = (staging.shots || []).filter((s) => !only || only.has(s.id));
  if (!shots.length) fail('staging 里没有可出的镜头');
  for (const shot of shots) {
    const boardShot = board.shots.find((s) => s.id === shot.id);
    if (!boardShot) fail(`分镜里没有镜头 ${shot.id}`);
    const expected = `${staging.sceneId}:${staging.stateId}`;
    if (boardShot.sceneStateId && boardShot.sceneStateId !== expected) {
      fail(`${shot.id} 绑定的是 ${boardShot.sceneStateId}，与 staging 的 ${expected} 不一致`);
    }
    // 镜长跟分镜一致：没写 frames 时按时长 × 帧率
    shot.frames = shot.frames || Math.max(1, Math.round(Number(boardShot.durationSec || 2) * FPS));
  }
  const name = String(staging.name || shots[0].id).toLowerCase();
  let outDir = flags.out ? path.resolve(flags.out) : path.join(dir, 'media', 'white-model', chapter, name);
  for (let v = 2; !flags.out && fs.existsSync(outDir); v += 1) outDir = path.join(dir, 'media', 'white-model', chapter, `${name}-v${v}`);
  fs.mkdirSync(outDir, { recursive: true });
  const { actors, conflicts } = mergeActorsFromCharacters(dir, staging, shots, board, { allowActorOverride: Boolean(flags['allow-actor-override']) });
  const propsPath = path.join(dir, 'props.json');
  const projectProps = fs.existsSync(propsPath) ? readJson(propsPath) : [];
  const propDefById = new Map(projectProps.filter((p) => p?.id).map((p) => [p.id, p]));
  // 从 props.json 强制单源继承正式 3D 道具模型（def.model 绝对优先于占位 shape 与旧第三方路径），
  // 除非单镜显式声明 modelOverride: true；避免已建好的自建 .glb 被 staging 里的方块占位架空。
  const mergePropSpecs = (list) => (Array.isArray(list) ? list.map((p) => {
    if (!p?.id || !propDefById.has(p.id)) return p;
    const def = propDefById.get(p.id);
    const next = { ...p };
    if (!next.color && def.color !== undefined) next.color = def.color;
    if (def.model && !next.modelOverride) {
      const replacedLegacyModel = Boolean(next.model && next.model !== def.model);
      next.model = def.model;
      delete next.shape;
      if (replacedLegacyModel && def.scale !== undefined) next.scale = def.scale;
    } else if (!next.shape && !next.model && def.shape) {
      next.shape = def.shape;
    }
    if (!next.size && Array.isArray(def.size) && def.size.length === 3) next.size = [...def.size];
    if (next.scale === undefined && def.scale !== undefined) next.scale = def.scale;
    if (next.attach && typeof next.attach === 'object' && def.attach && typeof def.attach === 'object') {
      next.attach = { ...def.attach, ...next.attach };
    }
    return next;
  }) : list);
  const stagingPropsWithColor = mergePropSpecs(staging.props);
  const shotColorsById = {};
  const autoPalette = WHITE_MODEL_COLORS.filter((c) => c.id !== 'slate');
  const shotsWithColor = shots.map((s) => {
    const boardShot = board.shots.find((b) => b.id === s.id);
    const propsList = Array.isArray(s.props) ? mergePropSpecs(s.props) : stagingPropsWithColor;
    const rawCast = Array.isArray(s.cast) ? s.cast : (Array.isArray(staging.cast) ? staging.cast : []);
    const usedFamilies = new Set((propsList || []).map((p) => resolveWhiteModelColorFamily(p?.color)).filter(Boolean));
    const colorMap = {};
    for (const m of rawCast) {
      if (!m?.actor) continue;
      const preset = m.color || s.actorColors?.[m.actor] || staging.actorColors?.[m.actor] || boardShot?.whiteModelColors?.[m.actor] || actors[m.actor]?.color;
      if (preset) {
        colorMap[m.actor] = preset;
        const fam = resolveWhiteModelColorFamily(preset);
        if (fam) usedFamilies.add(fam);
      }
    }
    const resolvedCast = rawCast.map((m) => {
      if (!m?.actor) return m;
      let col = colorMap[m.actor];
      if (!col) {
        const picked = autoPalette.find((c) => !usedFamilies.has(c.family)) || autoPalette[Object.keys(colorMap).length % autoPalette.length];
        col = picked.id;
        usedFamilies.add(picked.family);
        colorMap[m.actor] = col;
      }
      return { ...m, color: col };
    });
    shotColorsById[s.id] = colorMap;
    return {
      ...s,
      ...(Array.isArray(s.props) ? { props: propsList } : {}),
      ...(resolvedCast.length ? { cast: resolvedCast } : {}),
    };
  });
  for (const s of shotsWithColor) {
    const boardShot = board.shots.find((b) => b.id === s.id);
    const hidden = new Set(s.without || []);
    const sColors = shotColorsById[s.id] || {};
    const activeActors = (boardShot?.characterIds || [])
      .map((ref) => (typeof ref === 'string' ? ref : ref?.characterId))
      .filter((id) => id && !hidden.has(id))
      .map((id) => ({ id, name: id, color: sColors[id] ?? actors[id]?.color }));
    const activeProps = (s.props || stagingPropsWithColor || [])
      .filter((p) => p?.id && p?.color !== undefined)
      .map((p) => ({ id: p.id, name: p.id, color: p.color }));
    const collisions = findShotColorCollisions([...activeActors, ...activeProps]);
    if (collisions.length && !flags.force) {
      const msg = collisions.map((c) => `${c.family}: ${c.items.map((x) => `${x.id}(${x.label})`).join(' & ')}`).join('；');
      console.warn(`[warn] ${s.id} 白模同镜颜色冲突（请调整本镜 staging 角色/道具 color）: ${msg}`);
    }
  }
  const baseObjectsPath = path.join(path.dirname(baseBlend), 'objects.json');
  const baseStateId = fs.existsSync(baseObjectsPath) ? (readJson(baseObjectsPath).stateId || staging.stateId) : staging.stateId;
  const stagingCopy = path.join(outDir, 'staging.json');
  const preparedAnnyActors = prepareStageAnnyActors(dir, actors);
  const preparedStaging = await prepareStagePropsModels(dir, { ...staging, stateId: baseStateId, actors: preparedAnnyActors, props: stagingPropsWithColor, shots: shotsWithColor });
  writeJson(stagingCopy, preparedStaging);

  const blenderArgs = ['--base', baseBlend, '--staging', stagingCopy, '--out', outDir];
  if (flags.video) blenderArgs.push('--video');
  if (flags['overlay-ref']) blenderArgs.push('--overlay-ref', path.resolve(flags['overlay-ref']));
  const result = runBlender(resolveBlender(flags), 'stage', blenderArgs, { blend: baseBlend });
  const check = readJson(path.join(outDir, 'camera-check.json'));
  const videos = [];
  if (flags.video) {
    const framesRoot = path.join(outDir, '_frames');
    const concatList = [];
    for (const s of check.shots) {
      const shotFramesDir = path.join(framesRoot, s.id);
      if (!fs.existsSync(shotFramesDir)) continue;
      const clipPath = path.join(outDir, `${s.id}.mp4`);
      execFileSync('ffmpeg', [
        '-y', '-framerate', String(FPS), '-start_number', String(s.start),
        '-i', path.join(shotFramesDir, 'frame_%04d.png'),
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', clipPath,
      ], { stdio: 'pipe' });
      videos.push(clipPath);
      concatList.push(`file '${clipPath.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
    }
    if (concatList.length) {
      const listPath = path.join(framesRoot, 'concat.txt');
      fs.writeFileSync(listPath, concatList.join('\n') + '\n', 'utf8');
      const previewMp4 = path.join(outDir, 'preview.mp4');
      execFileSync('ffmpeg', ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', previewMp4], { stdio: 'pipe' });
    }
    fs.rmSync(framesRoot, { recursive: true, force: true });
  }
  const allWarnings = [...conflicts, ...(check.warnings || [])];
  const guideFiles = [];
  if (flags.guides) {
    for (const s of check.shots) {
      const srcPng = path.join(outDir, `${s.id}.png`);
      if (!fs.existsSync(srcPng)) continue;
      const dstPng = path.join(outDir, `${s.id}_guides.png`);
      const tag = `${s.id}${s.composition ? ` [${s.composition}]` : ''}`;
      // 三分线（金黄）+ 中心十字线（青色微透）+ 构图标签，不污染正式白模图
      const vf = [
        'drawbox=x=iw/3:y=0:w=2:h=ih:color=yellow@0.55:t=fill',
        'drawbox=x=2*iw/3:y=0:w=2:h=ih:color=yellow@0.55:t=fill',
        'drawbox=x=0:y=ih/3:w=iw:h=2:color=yellow@0.55:t=fill',
        'drawbox=x=0:y=2*ih/3:w=iw:h=2:color=yellow@0.55:t=fill',
        'drawbox=x=iw/2:y=0:w=1:h=ih:color=cyan@0.35:t=fill',
        'drawbox=x=0:y=ih/2:w=iw:h=1:color=cyan@0.35:t=fill',
        `drawbox=x=0:y=0:w=300:h=30:color=black@0.65:t=fill`,
        `drawtext=text='${tag}':x=10:y=6:fontsize=18:fontcolor=white`,
      ].join(',');
      execFileSync('ffmpeg', ['-y', '-i', srcPng, '-vf', vf, '-frames:v', '1', dstPng], { stdio: 'pipe' });
      guideFiles.push(dstPng);
    }
  }
  const summary = {
    ok: true, ...result, sceneId: scene.id, stateId: state.id, chapter, dir: outDir, staging: path.relative(dir, stagingPath).split(path.sep).join('/'),
    seconds: Math.round((Date.now() - started) / 1000),
    ...(flags.video ? { videos: videos.length, previewVideo: fs.existsSync(path.join(outDir, 'preview.mp4')) ? path.join(outDir, 'preview.mp4') : null } : {}),
    ...(guideFiles.length ? { guides: guideFiles } : {}),
    shots: check.shots.map((s) => ({
      id: s.id, frames: s.frames, lens: s.lens, side: s.side ?? 'n/a', sight: s.minSightlineDistance ?? null, action: s.minActionLineDistance ?? null,
      crossesAxis: s.crossesAxis || false, size: s.size ?? null, ...(s.composition ? { composition: s.composition } : {}), at: s.at, look: s.look,
      actorHeights: (s.actorMetrics || []).map((m) => `${m.actor}:${m.worldHeight}m(${m.pose})`),
      cast: (s.subjects || []).map((x) => `${x.id}${x.inFrame ? '' : '(画外)'}${x.occludedBy ? `(被${x.occludedBy}挡)` : ''}@${x.x}`),
    })),
    warnings: allWarnings,
  };
  if (!flags.register) {
    console.log(JSON.stringify(summary, null, 2));
    return summary;
  }
  // 有告警（跳轴 / 主体画外 / 被挡）默认不登记，人工看过图确认无误再 --force
  if (check.warnings?.length && !flags.force) {
    fail(`${stagingPath} 有告警，未登记（确认机位无误后加 --force）：\n${check.warnings.join('\n')}`);
  }

  // 写回分镜：先备份，只改这些镜头的 whiteModelUrl，其余字段原样保留
  fs.mkdirSync(path.join(dir, '.backups'), { recursive: true });
  const backup = path.join(dir, '.backups', `storyboard-${chapter}-${new Date().toISOString().replace(/[:.]/g, '-')}-white-model.json`);
  fs.copyFileSync(boardPath, backup);
  const fresh = readJson(boardPath);
  const fieldCount = (data) => JSON.stringify(data).split('"whiteModelUrl"').length - 1;
  const before = fieldCount(fresh);
  let added = 0;
  const changed = [];
  for (const s of check.shots) {
    if (!fs.existsSync(path.join(outDir, `${s.id}.png`))) continue;
    const target = fresh.shots.find((x) => x.id === s.id);
    if (!target) continue;
    const url = mediaUrl(flags.slug, dir, path.join(outDir, `${s.id}.png`));
    if (target.whiteModelUrl === undefined) added += 1;
    if (target.whiteModelUrl !== url) changed.push(s.id);
    target.whiteModelUrl = url;
    const sc = shotColorsById[s.id];
    if (sc && Object.keys(sc).length > 0) target.whiteModelColors = sc;
  }
  if (fieldCount(fresh) !== before + added) fail('写回分镜时 whiteModelUrl 字段数不对，已中止（分镜可能被别的会话改写）');
  writeJson(boardPath, fresh);
  // 白模换了，挂在旧白模上的首帧 / 成片就不再对应：只列清单，不自动重出
  const stale = fresh.shots.filter((s) => changed.includes(s.id) && s.keyframeUrl).map((s) => s.id);
  const http = await verifyHttp(readJson(boardPath).shots.find((s) => s.id === check.shots[0].id).whiteModelUrl);
  const registered = { ...summary, registered: check.shots.map((s) => s.id), changed, staleKeyframes: stale, backup, http };
  console.log(JSON.stringify(registered, null, 2));
  return registered;
}

async function cmdStage(flags) {
  const list = stagingFiles(flags);
  const results = [];
  for (const file of list) results.push(await stageOne(flags, file));
  if (list.length > 1) console.log(JSON.stringify({ ok: true, staged: results.length, results }, null, 2));
}

function cmdStatus(flags) {
  const dir = projectDir(flags.slug);
  const scenes = readJson(path.join(dir, 'scenes.json'));
  const rows = [];
  for (const scene of scenes) {
    for (const state of scene.states || [{ id: 's_default' }]) {
      const file = state.whiteModelFile ? path.join(dir, 'media', state.whiteModelFile.split('/media/')[1]) : '';
      const objects = file && fs.existsSync(path.join(path.dirname(file), 'objects.json')) ? readJson(path.join(path.dirname(file), 'objects.json')) : null;
      rows.push({ sceneId: scene.id, stateId: state.id, name: `${scene.name}/${state.name}`, registered: Boolean(state.whiteModelUrl), fileOk: Boolean(file && fs.existsSync(file)),
        overviewOk: Boolean(state.whiteModelUrl && fs.existsSync(path.join(dir, 'media', state.whiteModelUrl.split('/media/')[1]))), baseHash: objects?.layoutHash || '' });
    }
  }
  const out = { ok: true, slug: flags.slug, scenes: { total: rows.length, withWhiteModel: rows.filter((r) => r.registered && r.fileOk && r.overviewOk).length },
    missingWhiteModels: rows.filter((r) => !(r.registered && r.fileOk)).map((r) => `${r.sceneId}:${r.stateId}`), rows };
  if (flags.chapter) {
    const chapter = padChapter(flags.chapter);
    const boardPath = path.join(dir, 'storyboards', `${chapter}.json`);
    if (!fs.existsSync(boardPath)) fail(`Storyboard file not found: ${boardPath}`);
    const hashOf = (sceneStateId) => rows.find((r) => `${r.sceneId}:${r.stateId}` === sceneStateId)?.baseHash || '';
    const shots = readJson(boardPath).shots || [];
    const info = shots.map((shot) => {
      const file = shot.whiteModelUrl ? path.join(dir, 'media', shot.whiteModelUrl.split('/media/')[1]) : '';
      const check = file ? path.join(path.dirname(file), 'camera-check.json') : '';
      const stale = Boolean(check && fs.existsSync(check) && readJson(check).baseHash !== hashOf(shot.sceneStateId));
      return { id: shot.id, sceneStateId: shot.sceneStateId, registered: Boolean(shot.whiteModelUrl), fileOk: Boolean(file && fs.existsSync(file)), stale };
    });
    out.chapter = { id: chapter, shots: info.length, withWhiteModel: info.filter((s) => s.registered && s.fileOk).length,
      missingWhiteModelShots: info.filter((s) => !(s.registered && s.fileOk)).map((s) => s.id), staleShots: info.filter((s) => s.stale).map((s) => s.id) };
  }
  if (flags.json) {
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  for (const row of rows) console.log(`${row.registered && row.fileOk ? 'OK  ' : 'MISS'} ${row.sceneId}:${row.stateId}  ${row.name}`);
  console.log(JSON.stringify({ scenes: out.scenes, chapter: out.chapter }, null, 2));
  if (out.missingWhiteModels.length) process.exitCode = 1;
}

// ---------- 总览联络表与取景收紧 ----------
// 背景类构件（地形、水面、树、石、雾团）：算「布景范围」时排除，大地形上的建筑群才不会被缩成一角
const BACKDROP_TYPES = new Set(['plane', 'terrain', 'forest', 'tree', 'rock', 'sphere']);

function builtWhiteModels(flags) {
  const root = path.join(projectDir(flags.slug), 'media', 'white-model');
  const only = new Set(String(flags.scenes || '').split(',').map((s) => s.trim()).filter(Boolean));
  const items = [];
  for (const sceneId of fs.existsSync(root) ? fs.readdirSync(root).sort() : []) {
    if (only.size && !only.has(sceneId)) continue;
    for (const stateId of fs.readdirSync(path.join(root, sceneId)).sort()) {
      const dir = path.join(root, sceneId, stateId);
      if (fs.existsSync(path.join(dir, 'overview.png'))) items.push({ sceneId, stateId, dir });
    }
  }
  return items;
}

// 总览联络表：所有白模的 overview.png 拼成一张，逐个看主体布景是否占满画面
function cmdSheet(flags) {
  const items = builtWhiteModels(flags);
  if (!items.length) fail('没有已建成的白模');
  const cols = Math.min(Number(flags.cols) || 5, items.length);
  const cellW = 320;
  const cellH = 180;
  const outPath = path.resolve(flags.out || path.join(os.tmpdir(), `white-model-sheet-${flags.slug}.png`));
  const ffArgs = ['-y'];
  for (const it of items) ffArgs.push('-i', path.join(it.dir, 'overview.png'));
  const filters = items.map((it, i) =>
    `[${i}:v]scale=${cellW}:${cellH},drawbox=x=0:y=0:w=${cellW}:h=22:color=black@0.65:t=fill,drawtext=text='${it.sceneId} ${it.stateId}':x=6:y=3:fontsize=15:fontcolor=white[v${i}]`);
  filters.push(`${items.map((_, i) => `[v${i}]`).join('')}xstack=inputs=${items.length}:layout=${items.map((_, i) => `${(i % cols) * cellW}_${Math.floor(i / cols) * cellH}`).join('|')}:fill=#222222[out]`);
  ffArgs.push('-filter_complex', filters.join(';'), '-map', '[out]', '-frames:v', '1', outPath);
  execFileSync('ffmpeg', ffArgs, { stdio: 'pipe' });
  console.log(JSON.stringify({ ok: true, items: items.length, cols, outPath }, null, 2));
}

// 取景收紧：按人工布景（排除背景类构件，--exclude 再排除远景烟囱之类）的包围盒写 overview.target/size，再按原参数重建
async function cmdReframe(flags) {
  if (!flags.scene) fail('Usage: reframe --slug <slug> --scene <LOC> [--states a,b] [--exclude "id,前缀"] [--pad 0.15] [--target "x y z"] [--size "w d"] [--el 52] [--no-register]');
  const states = String(flags.states || flags.state || 's_default').split(',').map((s) => s.trim()).filter(Boolean);
  const layoutPath = path.join(projectDir(flags.slug), 'media', 'white-model', flags.scene, states[0], 'layout.json');
  if (!fs.existsSync(layoutPath)) fail(`缺少布局文件 ${layoutPath}`);
  const numbers = (text) => String(text).trim().split(/[\s,]+/).map(Number);
  const exclude = String(flags.exclude || '').split(',').map((s) => s.trim()).filter(Boolean);
  // 总览里本来就隐藏的构件（洞顶、钟乳）与 --exclude 的 id / id 前缀（远景剪影）不参与取景
  const set = (readJson(path.join(path.dirname(layoutPath), 'objects.json')).objects || [])
    .filter((ob) => ob.bounds && !BACKDROP_TYPES.has(ob.type) && !(ob.hide || []).includes('overview')
      && !exclude.some((id) => ob.id === id || ob.id.startsWith(`${id} `)));
  const bounds = set.length ? set.reduce((b, ob) => ({
    min: b.min.map((v, i) => Math.min(v, ob.bounds.min[i])), max: b.max.map((v, i) => Math.max(v, ob.bounds.max[i])),
  }), { min: [...set[0].bounds.min], max: [...set[0].bounds.max] }) : null;
  if (!bounds && !(flags.target && flags.size)) fail('没有可用来取景的布景构件，请用 --target 与 --size 指定范围');
  const pad = flags.pad === undefined ? 0.15 : Number(flags.pad);
  const round = (v, digits) => Math.round(v * 10 ** digits) / 10 ** digits;
  const overview = { ...(flags.el ? { el: Number(flags.el) } : {}) };
  overview.target = flags.target ? numbers(flags.target)
    : [round((bounds.min[0] + bounds.max[0]) / 2, 2), round((bounds.min[1] + bounds.max[1]) / 2, 2), round(bounds.min[2], 2)];
  overview.size = flags.size ? numbers(flags.size)
    : [round((bounds.max[0] - bounds.min[0]) * (1 + pad), 1), round((bounds.max[1] - bounds.min[1]) * (1 + pad), 1)];
  overview.height = bounds ? Math.max(12, Math.ceil(bounds.max[2] - bounds.min[2] + 6)) : 30;
  if (overview.target.length !== 3 || overview.size.length !== 2 || [...overview.target, ...overview.size].some(Number.isNaN)) {
    fail('--target 需要 3 个数（x y z），--size 需要 2 个数（宽 深）');
  }
  const layout = readJson(layoutPath);
  layout.overview = overview;
  writeJson(layoutPath, layout);
  const { layout: _layout, ...rest } = flags;
  const result = await cmdBuild({ ...rest, states: states.join(',') }, { quiet: true });
  console.log(JSON.stringify({ ...result, reframed: { setObjects: set.map((ob) => ob.id), overview } }, null, 2));
}

function cmdAuditCast(flags) {
  const dir = projectDir(flags.slug);
  const charsPath = path.join(dir, 'characters.json');
  const characters = fs.existsSync(charsPath) ? readJson(charsPath) : [];
  const charById = new Map(characters.map((c) => [c.id, c]));
  const nonHumanHint = /妖狐|妖兽|巨蟒|傀儡|机关造物|巨兽|神兽|魔兽|quadruped/i;
  const issues = [];
  const missingSpecs = [];

  for (const ch of characters) {
    const v0 = ch.variants?.[0] || {};
    const template = String(ch.template || ch.shape || 'humanoid').toLowerCase();
    const isNonHuman = (v0.viewLayout && v0.viewLayout.includes('quadruped')) || nonHumanHint.test(`${ch.name} ${ch.role || ''}`);
    if (ch.height === undefined) missingSpecs.push(`${ch.id} (${ch.name}): 缺少 height`);
    if (template === 'humanoid' && !ch.build) missingSpecs.push(`${ch.id} (${ch.name}): 缺少 build`);
    if (isNonHuman && template === 'humanoid') {
      issues.push(`${ch.id} (${ch.name}): 非人形角色必须指定非人形 template（fox / quadruped / golem / serpent / hydra / flying）`);
    }
    if (template !== 'humanoid' && !Array.isArray(ch.size)) {
      issues.push(`${ch.id} (${ch.name}): 非人形角色建议显式锁定 size [w, l, h]`);
    }
  }

  const chapters = flags.chapter
    ? [padChapter(flags.chapter)]
    : (fs.existsSync(path.join(dir, 'staging')) ? fs.readdirSync(path.join(dir, 'staging')).filter((n) => /^\d+$/.test(n)).sort() : []);

  const seenSpecs = new Map();
  const stagedFiles = [];
  for (const ch of chapters) {
    const boardPath = path.join(dir, 'storyboards', `${ch}.json`);
    const board = fs.existsSync(boardPath) ? readJson(boardPath) : { shots: [] };
    const folder = path.join(dir, 'staging', ch);
    const files = fs.existsSync(folder) ? fs.readdirSync(folder).filter((f) => f.endsWith('.json')).sort() : [];
    for (const file of files) {
      const fullPath = path.join(folder, file);
      const rel = path.relative(dir, fullPath).split(path.sep).join('/');
      stagedFiles.push(rel);
      const staging = readJson(fullPath);
      const shots = staging.shots || [];

      const usedIds = new Set([
        ...Object.keys(staging.actors || {}),
        ...(staging.cast || []).map((c) => c.actor),
        ...shots.flatMap((s) => (s.cast || []).map((c) => c.actor)),
      ].filter(Boolean));
      for (const id of usedIds) {
        const baseEnsembleId = /_[1-9]$/.test(id) ? id.replace(/_[1-9]$/, '') : '';
        const chRec = charById.get(id) || (baseEnsembleId && String(charById.get(baseEnsembleId)?.role || '').startsWith('群像') ? charById.get(baseEnsembleId) : null);
        if (!chRec) {
          issues.push(`${rel}: cast 引用了 characters.json 不存在的角色 ${id}`);
          continue;
        }
        if (baseEnsembleId && chRec.id === baseEnsembleId) continue;
        const ov = staging.actors?.[id] || {};
        const vid = (() => {
          for (const s of shots) {
            const bs = board.shots.find((x) => x.id === s.id);
            const r = bs?.characterIds?.find((c) => (typeof c === 'object' ? c.characterId === id : c === id));
            if (typeof r === 'object' && r.variantId) return r.variantId;
          }
          return '';
        })();
        const variant = (vid && (chRec.variants || []).find((v) => v.id === vid)) || null;
        const base = {};
        for (const key of SPEC_KEYS) {
          if (variant?.[key] !== undefined) base[key] = variant[key];
          else if (chRec[key] !== undefined) base[key] = chRec[key];
        }
        for (const key of ['template', 'height', 'build', 'size', 'tails', 'heads']) {
          const reason = specMismatchReason(key, base[key], ov[key]);
          if (reason) issues.push(`${rel}: ${id}${vid ? `(${vid})` : ''} ${reason}`);
        }
        const resolvedHeight = ov.height ?? base.height ?? 1.7;
        const resolvedTemplate = String(ov.template || base.template || 'humanoid').toLowerCase();
        const resolvedBuild = String(ov.build || base.build || '').toLowerCase();
        const key = `${id}::${vid || 'default'}`;
        const prev = seenSpecs.get(key);
        if (!prev) {
          seenSpecs.set(key, { height: resolvedHeight, template: resolvedTemplate, build: resolvedBuild, file: rel });
        } else if (Math.abs(prev.height - resolvedHeight) > 0.01 || prev.template !== resolvedTemplate || (resolvedBuild && prev.build && prev.build !== resolvedBuild)) {
          issues.push(`${rel}: ${key} 与 ${prev.file} 身高/体型不一致（${resolvedTemplate}/${resolvedHeight}m/${resolvedBuild} vs ${prev.template}/${prev.height}m/${prev.build}）`);
        }
      }

      const allProps = [...(staging.props || []), ...shots.flatMap((s) => s.props || [])];
      for (const prop of allProps) {
        const pid = String(prop.id || '').toUpperCase();
        const sh = String(prop.shape || '').toLowerCase();
        if (['fox', 'quadruped', 'beast', 'golem', 'puppet', 'serpent', 'hydra', 'python', 'snake'].includes(sh) || /FOX|PYTHON|HYDRA|GOLEM|PUPPET/.test(pid)) {
          issues.push(`${rel}: 道具 ${prop.id} 冒充非人形角色（请改用 cast[].actor 绑定 characters.json 角色，保证跨分镜身高一致）`);
        }
      }
    }
  }

  const strictErrors = flags.strict ? [...issues, ...missingSpecs] : issues;
  const out = {
    ok: strictErrors.length === 0,
    slug: flags.slug,
    characters: characters.length,
    stagedFiles: stagedFiles.length,
    missingSpecsCount: missingSpecs.length,
    missingSpecs,
    issues,
    actorsAudited: Object.fromEntries([...seenSpecs.entries()].map(([k, v]) => [k, { height: v.height, template: v.template, build: v.build }])),
  };
  if (flags.json || true) console.log(JSON.stringify(out, null, 2));
  if (strictErrors.length) process.exit(1);
}

// ---------- 姿态四视图验尸与已验收姿态库（pose-list / pose-check / pose-save） ----------
function readVerifiedPoses() {
  if (!fs.existsSync(VERIFIED_POSES_FILE)) {
    return { schemaVersion: 1, rig: 'anny-humanoid-20', description: '4-view pose-check verified humanoid bone library.', poses: {} };
  }
  return readJson(VERIFIED_POSES_FILE);
}

function cmdPoseList(flags) {
  const lib = readVerifiedPoses();
  const filterLayer = String(flags.layer || '').trim().toLowerCase();
  const entries = Object.entries(lib.poses || {})
    .filter(([, v]) => !filterLayer || String(v.layer || 'full').toLowerCase() === filterLayer)
    .map(([name, v]) => ({ name, layer: v.layer || 'full', label: v.label || '', verified: Boolean(v.verified), boneCount: Object.keys(v.bones || {}).length }));
  console.log(JSON.stringify({ ok: true, file: VERIFIED_POSES_FILE, count: entries.length, poses: entries }, null, 2));
}

function extractStagingMember(stagingFile, shotId, actorId) {
  const data = readJson(path.resolve(stagingFile));
  let member = null;
  if (shotId) {
    const shot = (data.shots || []).find((s) => s.id === shotId);
    if (!shot) fail(`Shot ${shotId} not found in ${stagingFile}`);
    const castList = [...(shot.cast || []), ...(data.cast || [])];
    member = actorId ? castList.find((c) => c.actor === actorId) : castList[0];
  } else {
    const castList = [...(data.cast || []), ...((data.shots || [])[0]?.cast || [])];
    member = actorId ? castList.find((c) => c.actor === actorId) : castList[0];
  }
  if (!member) fail(`Actor ${actorId || '(first)'} not found in ${stagingFile}`);
  const actorSpec = (data.actors && data.actors[member.actor]) || {};
  return { member, actorSpec };
}

function cmdPoseSave(flags) {
  if (!flags.staging || !flags.name) fail('pose-save requires --staging <json> and --name <pose_name>');
  const layer = String(flags.layer || 'full').trim().toLowerCase();
  if (!['full', 'lower', 'upper'].includes(layer)) fail('Invalid --layer (expected full | lower | upper)');
  const { member } = extractStagingMember(flags.staging, flags.shot, flags.actor);
  if (!member.bones || typeof member.bones !== 'object' || !Object.keys(member.bones).length) {
    fail(`Member ${member.actor} has no custom bones to save`);
  }
  const mask = POSE_LAYER_MASKS[layer] || null;
  const bones = {};
  for (const [k, v] of Object.entries(member.bones)) {
    if (mask && !mask.includes(k)) continue;
    bones[k] = v;
  }
  if (!Object.keys(bones).length) fail(`No bones matched layer ${layer} for ${member.actor}`);
  const lib = readVerifiedPoses();
  lib.poses = lib.poses || {};
  const key = String(flags.name).trim().toLowerCase();
  lib.poses[key] = {
    layer,
    label: String(flags.label || key),
    verified: true,
    source: `${path.basename(flags.staging)}:${flags.shot || 'base'}:${member.actor}`,
    bones,
  };
  writeJson(VERIFIED_POSES_FILE, lib);
  console.log(JSON.stringify({ ok: true, saved: key, layer, boneCount: Object.keys(bones).length, file: VERIFIED_POSES_FILE }, null, 2));
}

function cmdPoseCheck(flags) {
  let member = { actor: 'POSE_ACTOR', pose: 'custom' };
  let actorSpec = { template: 'humanoid', height: Number(flags.height) || 1.75, build: String(flags.build || 'average'), color: 'blue' };
  let label = String(flags.pose || flags.lower || 'custom');

  if (flags.staging) {
    const extracted = extractStagingMember(flags.staging, flags.shot, flags.actor);
    member = { ...extracted.member };
    actorSpec = { template: 'humanoid', height: 1.75, build: 'average', color: 'blue', ...extracted.actorSpec };
    label = `${flags.shot || path.basename(flags.staging, '.json')}_${member.actor}`;
  } else {
    if (flags.pose) member.poseBase = String(flags.pose).trim().toLowerCase();
    if (flags.lower) member.lowerPose = String(flags.lower).trim().toLowerCase();
    if (flags.upper) member.upperPose = String(flags.upper).trim().toLowerCase();
    if (flags.hand) {
      member.handLPose = String(flags.hand).trim().toLowerCase();
      member.handRPose = String(flags.hand).trim().toLowerCase();
    }
    if (!member.poseBase && !member.lowerPose && !member.upperPose) {
      fail('pose-check requires --pose <name>, --lower/--upper, or --staging <file>');
    }
  }

  const outDir = path.resolve(flags.out || path.join(os.tmpdir(), `wm-pose-check-${label.replace(/[^a-zA-Z0-9_-]/g, '_')}-${Date.now()}`));
  fs.mkdirSync(outDir, { recursive: true });
  const specPath = path.join(outDir, 'pose-spec.json');
  writeJson(specPath, { actor: member.actor || 'POSE_ACTOR', actorSpec, member });

  const report = runBlender(resolveBlender(flags), 'pose-check', ['--spec', specPath, '--out', outDir]);
  const gridPath = path.join(outDir, 'pose-check-grid.png');
  const panels = [
    ['front', 'FRONT'],
    ['right', 'RIGHT SIDE'],
    ['three_quarter', '3/4 VIEW'],
    ['top', 'TOP'],
  ];
  const ffArgs = ['-y'];
  for (const [k] of panels) ffArgs.push('-i', path.join(outDir, `${k}.png`));
  const filters = panels.map(([, title], i) =>
    `[${i}:v]drawbox=x=0:y=0:w=220:h=28:color=black@0.65:t=fill,drawtext=text='${title}':x=10:y=6:fontsize=18:fontcolor=white[v${i}]`);
  filters.push('[v0][v1][v2][v3]xstack=inputs=4:layout=0_0|640_0|0_480|640_480:fill=#222222[out]');
  ffArgs.push('-filter_complex', filters.join(';'), '-map', '[out]', '-frames:v', '1', gridPath);
  execFileSync('ffmpeg', ffArgs, { stdio: 'pipe' });

  const out = { ...report, gridPath, outDir };
  console.log(JSON.stringify(out, null, 2));
  if (flags.strict && (report.warnings || []).length) process.exit(1);
}

// ---------- 全章白模一站式五维门禁审计（audit-chapter） ----------
function cmdAuditChapter(flags) {
  const dir = projectDir(flags.slug);
  if (!flags.chapter) fail('audit-chapter requires --chapter <n>');
  const chapter = padChapter(flags.chapter);
  const boardPath = path.join(dir, 'storyboards', `${chapter}.json`);
  if (!fs.existsSync(boardPath)) fail(`Storyboard file not found: ${boardPath}`);
  const scenes = readJson(path.join(dir, 'scenes.json'));
  const hashByState = new Map();
  for (const sc of scenes) {
    for (const st of sc.states || [{ id: 's_default' }]) {
      const file = st.whiteModelFile ? path.join(dir, 'media', st.whiteModelFile.split('/media/')[1]) : '';
      const objPath = file ? path.join(path.dirname(file), 'objects.json') : '';
      if (objPath && fs.existsSync(objPath)) {
        hashByState.set(`${sc.id}:${st.id}`, readJson(objPath).layoutHash || '');
      }
    }
  }
  const board = readJson(boardPath);
  const shots = board.shots || [];
  const issuesByShot = {};
  const checkCache = new Map();
  for (const s of shots) {
    const shotIssues = [];
    if (!s.whiteModelUrl) {
      shotIssues.push('MISSING_WHITE_MODEL: 未登记白模图');
    } else {
      const rel = s.whiteModelUrl.split('/media/')[1];
      const pngPath = rel ? path.join(dir, 'media', rel) : '';
      if (!pngPath || !fs.existsSync(pngPath)) {
        shotIssues.push(`MISSING_FILE: ${s.whiteModelUrl}`);
      } else {
        const chkPath = path.join(path.dirname(pngPath), 'camera-check.json');
        if (!fs.existsSync(chkPath)) {
          shotIssues.push('MISSING_CAMERA_CHECK: 缺少 camera-check.json');
        } else {
          if (!checkCache.has(chkPath)) checkCache.set(chkPath, readJson(chkPath));
          const chk = checkCache.get(chkPath);
          const expectedHash = hashByState.get(s.sceneStateId);
          if (expectedHash && chk.baseHash && chk.baseHash !== expectedHash) {
            shotIssues.push('STALE_SCENE_BASE: 所属场景基础白模已更新，需重渲本镜');
          }
          const entry = (chk.shots || []).find((x) => x.id === s.id);
          if (!entry) {
            shotIssues.push('MISSING_SHOT_ENTRY: camera-check.json 中缺少本镜记录');
          } else {
            for (const iss of (entry.issues || [])) shotIssues.push(iss);
          }
        }
      }
    }
    if (shotIssues.length) issuesByShot[s.id] = shotIssues;
  }
  const flaggedCount = Object.keys(issuesByShot).length;
  const out = {
    ok: flaggedCount === 0,
    slug: flags.slug,
    chapter,
    totalShots: shots.length,
    cleanShots: shots.length - flaggedCount,
    flaggedShots: flaggedCount,
    issuesByShot,
  };
  console.log(JSON.stringify(out, null, 2));
  if (flags.strict && flaggedCount > 0) process.exit(1);
}

const { values, positionals } = parseArgs({
  options: {
    slug: { type: 'string' }, scene: { type: 'string' }, state: { type: 'string' }, states: { type: 'string' }, layout: { type: 'string' },
    'no-register': { type: 'boolean' }, chapter: { type: 'string' }, staging: { type: 'string' }, out: { type: 'string' }, register: { type: 'boolean' },
    shots: { type: 'string' }, json: { type: 'boolean' }, blender: { type: 'string' }, 'data-root': { type: 'string' },
    run: { type: 'string' }, all: { type: 'boolean' }, force: { type: 'boolean' }, video: { type: 'boolean' }, 'overlay-ref': { type: 'string' },
    'allow-actor-override': { type: 'boolean' }, strict: { type: 'boolean' }, guides: { type: 'boolean' },
    scenes: { type: 'string' }, cols: { type: 'string' }, exclude: { type: 'string' }, pad: { type: 'string' }, target: { type: 'string' }, size: { type: 'string' }, el: { type: 'string' },
    pose: { type: 'string' }, lower: { type: 'string' }, upper: { type: 'string' }, hand: { type: 'string' },
    shot: { type: 'string' }, actor: { type: 'string' }, name: { type: 'string' }, layer: { type: 'string' }, label: { type: 'string' },
    build: { type: 'string' }, height: { type: 'string' },
  },
  allowPositionals: true,
});
const [subcommand] = positionals || [];
if (subcommand === 'build') await cmdBuild(values);
else if (subcommand === 'register') await cmdRegister(values);
else if (subcommand === 'stage') await cmdStage(values);
else if (subcommand === 'status') cmdStatus(values);
else if (subcommand === 'sheet') cmdSheet(values);
else if (subcommand === 'export') cmdExport(values);
else if (subcommand === 'reframe') await cmdReframe(values);
else if (subcommand === 'audit-cast') cmdAuditCast(values);
else if (subcommand === 'audit-chapter') cmdAuditChapter(values);
else if (subcommand === 'pose-list') cmdPoseList(values);
else if (subcommand === 'pose-check') cmdPoseCheck(values);
else if (subcommand === 'pose-save') cmdPoseSave(values);
else fail('Unknown subcommand. Expected: build | register | export | stage | status | sheet | reframe | audit-cast | audit-chapter | pose-list | pose-check | pose-save');
