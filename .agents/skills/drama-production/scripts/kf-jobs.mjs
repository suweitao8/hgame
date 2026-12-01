#!/usr/bin/env node
// 按场景批量出 16:9 首帧：为指定场景的每个分镜拼首帧提示词 + 参考图清单，产出 imagegen-batch.mjs 的 jobs.json。
// 提示词 = composeShotPrompt（风格/环境/角色/道具/景别/运镜/画面描述）+「镜头起始画面」补充 + 单幅画面约束；
// 参考图 = 场景状态空镜 + characterIds 各造型定妆图 + propIds 道具图（Codex image_gen 最多 5 张，超出直接报错）。
// 用法：node kf-jobs.mjs --slug <slug> --chapter <n> --scene <SCxx> --out <jobs.json> [--overrides <json>] [--work-dir <dir>]
//   overrides.json 按镜号覆盖：{ "S02-01": { chars: ["CHAR_01"] | "none", noEnv, noSceneRef, noVfx, extra: "…", refs: ["<abs path>"] | "none",
//                                 noContinuity: true, anchor: "<SHOT_ID>" | "none", anchorPath: "<abs path>" } }
//   延续参考（continuity）：默认把同场景、同场景状态的前一镜首帧作为第一张参考图，并在提示词末尾加「光照与人物延续」约束；
//   --work-dir 里已有 <镜号>-kf.png 时优先用它（链式重出：前一镜刚重出的首帧立即成为后一镜的参考）。
//   chars 覆盖只影响提示词与参考图（保留该镜原有的造型绑定），不改分镜数据。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { composeShotPrompt } from '../../../../webasset/lib/drama-server.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');

function fail(message) {
  console.error(JSON.stringify({ ok: false, error: message }, null, 2));
  process.exit(1);
}

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    slug: { type: 'string' },
    chapter: { type: 'string' },
    scene: { type: 'string' },
    out: { type: 'string' },
    overrides: { type: 'string' },
    'work-dir': { type: 'string' },
    shots: { type: 'string' },
    'no-continuity': { type: 'boolean', default: false },
  },
});
if (!values.slug || !values.chapter || !values.scene || !values.out) {
  fail('Usage: node kf-jobs.mjs --slug <slug> --chapter <n> --scene <SCxx> --out <jobs.json> [--overrides <json>] [--work-dir <dir>] [--shots S02-01,S02-02] [--no-continuity]');
}

const chapterId = Number(values.chapter);
const chPad = String(chapterId).padStart(3, '0');
const dir = path.join(REPO_ROOT, 'webasset', 'data', 'drama', values.slug);
const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const storyboard = readJson(path.join(dir, 'storyboards', `${chPad}.json`), null);
if (!storyboard) fail(`Storyboard not found: ${path.join(dir, 'storyboards', `${chPad}.json`)}`);
const project = readJson(path.join(dir, 'project.json'), {});
const characters = readJson(path.join(dir, 'characters.json'), []);
const scenes = readJson(path.join(dir, 'scenes.json'), []);
const props = readJson(path.join(dir, 'props.json'), []);
const overrides = values.overrides ? JSON.parse(fs.readFileSync(values.overrides, 'utf8')) : {};
const only = values.shots ? new Set(values.shots.split(',').map((s) => s.trim()).filter(Boolean)) : null;
const workDir = path.resolve(values['work-dir'] || path.join(osTmpDir(), `hgame-kf-${values.slug}-${chPad}-${values.scene}`));
fs.mkdirSync(workDir, { recursive: true });

function osTmpDir() {
  return process.env.TEMP || process.env.TMP || '.';
}

const mediaPrefix = `/files/drama/${values.slug}/`;
const toFile = (url) => (typeof url === 'string' && url.startsWith(mediaPrefix) ? path.join(dir, url.slice(mediaPrefix.length)) : '');
const variantRef = (charId, variantId) => {
  const ch = characters.find((c) => c.id === charId || c.name === charId);
  const v = (ch?.variants || []).find((x) => x.id === variantId) || ch?.variants?.[0];
  return v?.sixViewUrl || v?.refImageUrl || '';
};
const sceneStateRef = (shot) => {
  const [locId, stateId] = String(shot.sceneStateId || '').split(':');
  const scene = scenes.find((s) => s.id === locId || s.id === storyboard.scenes?.find((x) => x.id === shot.sceneId)?.locationId);
  const state = (scene?.states || []).find((st) => st.id === stateId) || scene?.states?.[0];
  return state?.refImageUrl || '';
};

const shotList = storyboard.shots.filter((s) => s.sceneId === values.scene);
const kfFile = (id) => {
  const staged = path.join(workDir, `${id}-kf.png`);
  if (fs.existsSync(staged)) return staged;
  const target = storyboard.shots.find((s) => s.id === id);
  return toFile(target?.keyframeUrl) || '';
};
// 延续参考：同场景、同场景状态里最近的「前一镜」（必须在本次 --shots 范围内或已登记首帧）。
const resolveAnchor = (shot, ov) => {
  if (ov.anchorPath) return { shot: null, file: path.resolve(ov.anchorPath), source: 'override' };
  if (ov.anchor === 'none' || ov.noContinuity || values['no-continuity']) return null;
  if (ov.anchor) {
    const target = storyboard.shots.find((s) => s.id === ov.anchor);
    if (!target) fail(`${shot.id}: anchor shot not found: ${ov.anchor}`);
    const file = kfFile(ov.anchor);
    if (file) return { shot: target, file, source: fs.existsSync(path.join(workDir, `${ov.anchor}-kf.png`)) ? 'staged' : 'registered' };
    fail(`${shot.id}: anchor ${ov.anchor} has no keyframe yet`);
  }
  const idx = shotList.indexOf(shot);
  for (let i = idx - 1; i >= 0; i--) {
    const prev = shotList[i];
    if (prev.sceneStateId !== shot.sceneStateId) continue;
    const file = kfFile(prev.id);
    if (file) return { shot: prev, file, source: fs.existsSync(path.join(workDir, `${prev.id}-kf.png`)) ? 'staged' : 'registered' };
  }
  return null;
};
// 人物延续参考：同场景状态里最近的一张「特写/近景/中景」且与本镜有共同角色，用来稳住面孔（全景里的人脸太小带不动）。
const castOf = (sh) => new Set((sh?.characterIds || []).map((b) => (typeof b === 'string' ? b : b?.characterId)));
// 造型也必须相同：同一角色的年轻/暮年等不同造型互不当面孔参考（否则前一造型的发型会被带进后一造型）。
const lookOf = (b) => (typeof b === 'string' ? `${b}:v_default` : b ? `${b.characterId}:${b.variantId || 'v_default'}` : '');
const looksOf = (sh) => new Set((sh?.characterIds || []).map(lookOf));
const resolveIdentityAnchor = (shot, bindings, anchor) => {
  if (values['no-continuity']) return null;
  const looks = new Set(bindings.map(lookOf));
  const idx = shotList.indexOf(shot);
  for (let i = idx - 1; i >= 0; i--) {
    const prev = shotList[i];
    if (prev.sceneStateId !== shot.sceneStateId || !/^(特写|近景|中景)$/u.test(prev.shotType || '')) continue;
    if (![...looksOf(prev)].some((look) => looks.has(look))) continue;
    const file = kfFile(prev.id);
    if (file) return file === anchor?.file ? null : { shot: prev, file };
  }
  return null;
};
const stateLighting = (shot) => {
  const [locId, stateId] = String(shot.sceneStateId || '').split(':');
  const scene = scenes.find((x) => x.id === locId || x.id === storyboard.scenes?.find((y) => y.id === shot.sceneId)?.locationId);
  const state = (scene?.states || []).find((st) => st.id === stateId) || scene?.states?.[0];
  return String(state?.lighting || '').trim();
};

const jobs = [];
const warnings = [];
for (const shot of shotList.filter((s) => !only || only.has(s.id))) {
  const ov = overrides[shot.id] || {};
  const bindings = ov.chars === 'none'
    ? []
    : Array.isArray(ov.chars)
      ? ov.chars.map((id) => ({ characterId: id, variantId: (shot.characterIds || []).find((b) => b.characterId === id)?.variantId || 'v_default' }))
      : shot.characterIds || [];
  const locationId = storyboard.scenes?.find((x) => x.id === shot.sceneId)?.locationId;
  let prompt = [
    composeShotPrompt({
      project,
      shot: { ...shot, characterIds: bindings, locationId, vfxCue: ov.noVfx ? '' : shot.vfxCue },
      characters,
      scenes: ov.noEnv ? [] : scenes,
      props,
      chapterId,
    }),
    ov.extra || '',
  ].filter(Boolean).join('；');
  const anchor = resolveAnchor(shot, ov);
  const identity = anchor ? resolveIdentityAnchor(shot, bindings, anchor) : null;
  if (anchor) {
    const prevCast = new Set((anchor.shot?.characterIds || []).map((b) => (typeof b === 'string' ? b : b?.characterId)));
    const shared = bindings.some((b) => prevCast.has(b.characterId));
    const lighting = stateLighting(shot);
    prompt += '；' + [
      `光照与色调严格延续参考图里的前一镜头${anchor.shot ? `「${anchor.shot.id}」` : ''}（同一时刻、同一地点、同一光位与色温${lighting ? `：${lighting}` : ''}），不要重新设计光位，不要美颜打光、不要改变曝光`,
      (shared
        ? '画面里与前一镜头相同的人物，面孔、发型、肤色和服装颜色与前一镜头保持一致，是同一个演员'
        : '人物面孔、发型和服装与各自的定妆参考图一致'),
    ].join('；');
  }
  prompt += '；只输出单幅完整电影画面，不要分格、拼贴或多画面排版';

  // 参考图优先级（上限 5 张）：延续参考 > 人物延续参考 > 角色定妆 > 场景参考 > 道具 > 额外 refs。
  const groups = { anchor: [], identity: [], char: [], scene: [], prop: [], extra: [] };
  if (anchor) groups.anchor.push(anchor.file);
  if (identity) groups.identity.push(identity.file);
  for (const b of bindings) {
    const file = toFile(variantRef(b.characterId, b.variantId));
    if (file) groups.char.push(file); else warnings.push(`${shot.id}: no ref for ${b.characterId}`);
  }
  if (!ov.noSceneRef) {
    const file = toFile(sceneStateRef(shot));
    if (file) groups.scene.push(file); else warnings.push(`${shot.id}: no scene ref image`);
  }
  for (const pid of shot.propIds || []) {
    const file = toFile(props.find((p) => p.id === pid)?.refImageUrl);
    if (file) groups.prop.push(file); else warnings.push(`${shot.id}: prop ${pid} has no ref image`);
  }
  for (const ref of ov.refs || []) groups.extra.push(path.resolve(ref));
  const refs = [];
  const seen = new Set();
  for (const key of ['anchor', 'identity', 'char', 'scene', 'prop', 'extra']) {
    for (const file of groups[key]) {
      if (seen.has(file)) continue;
      if (refs.length >= 5) { warnings.push(`${shot.id}: dropped ${key} ref (limit 5): ${path.basename(file)}`); continue; }
      seen.add(file);
      refs.push(file);
    }
  }

  const promptFile = path.join(workDir, `${shot.id}-kf-prompt.txt`);
  fs.writeFileSync(promptFile, prompt);
  jobs.push({ tag: shot.id, promptFile, out: path.join(workDir, `${shot.id}-kf.png`), refs, ...(anchor ? { anchor: { shotId: anchor.shot?.id || '', file: anchor.file, source: anchor.source } } : {}), ...(identity ? { identity: identity.shot.id } : {}) });
  console.log(`${shot.id}: refs=${refs.length} promptChars=${prompt.length}${anchor ? ` anchor=${anchor.shot?.id || path.basename(anchor.file)}(${anchor.source})` : ' anchor=none'}${identity ? ` identity=${identity.shot.id}` : ''}`);
}
fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
fs.writeFileSync(values.out, JSON.stringify(jobs, null, 2));
for (const warning of warnings) console.warn(`[warn] ${warning}`);
console.log(JSON.stringify({ ok: true, scene: values.scene, jobs: jobs.length, out: path.resolve(values.out), workDir }, null, 2));
