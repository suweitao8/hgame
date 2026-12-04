#!/usr/bin/env node
// 按场景批量出 16:9 首帧：为指定场景的每个分镜拼首帧提示词 + 参考图清单，产出 imagegen-batch.mjs 的 jobs.json。
// 提示词 = composeShotPrompt（风格/环境/角色/道具/景别/运镜/画面描述）+「镜头起始画面」补充 + 单幅画面约束；
// 参考图包括白模、场次基准镜、紧邻前镜、定妆、空镜与道具，按优先级保留最多五张。
// 用法：node kf-jobs.mjs --slug <slug> --chapter <n> (--run <首镜 ID> | --scene <SCxx>) --out <jobs.json>
//   overrides.json 按镜号覆盖：{ "S02-01": { chars: ["CHAR_01"] | "none", noEnv, noSceneRef, noVfx, extra: "…", refs: ["<abs path>"] | "none",
//                                 noContinuity: true, anchor: "<SHOT_ID>" | "none", anchorPath: "<abs path>" } }
//   已登记的白模优先固定本镜构图。场次基准镜与紧邻前镜用于延续材质、光线和动作。
//   --work-dir 里已有 <镜号>-kf.png 时优先用它（链式重出：前一镜刚重出的首帧立即成为后一镜的参考）。
//   chars 覆盖只影响提示词与参考图（保留该镜原有的造型绑定），不改分镜数据。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { composeShotPrompt } from '../../../../webasset/lib/drama-server.mjs';
import { auditShotContinuity, sceneGenerationOrder, shotContinuityText } from '../../../../webasset/lib/drama-shot-continuity.mjs';
import { resolveWhiteModelColorLabel } from '../../../../webasset/lib/drama-white-model-colors.mjs';

const FFMPEG_BIN = process.env.HGAME_FFMPEG || 'ffmpeg';

function packCharContactSheet(files, outFile) {
  if (files.length <= 1) return files[0] || '';
  const args = ['-y', '-v', 'error'];
  for (const f of files) args.push('-i', f);
  const filters = files.map((_, i) => `[${i}:v]scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2:color=#3a3a3a[s${i}]`);
  const inputs = files.map((_, i) => `[s${i}]`).join('');
  if (files.length <= 3) {
    filters.push(`${inputs}vstack=inputs=${files.length}[v]`);
  } else {
    const rows = Math.ceil(files.length / 2);
    const cellW = 960;
    const cellH = 540;
    const small = files.map((_, i) => `[${i}:v]scale=${cellW}:${cellH}:force_original_aspect_ratio=decrease,pad=${cellW}:${cellH}:(ow-iw)/2:(oh-ih)/2:color=#3a3a3a[g${i}]`);
    const layout = files.map((_, i) => `${(i % 2) * cellW}_${Math.floor(i / 2) * cellH}`).join('|');
    filters.length = 0;
    filters.push(...small, `${files.map((_, i) => `[g${i}]`).join('')}xstack=inputs=${files.length}:layout=${layout}:fill=#3a3a3a[v]`);
  }
  args.push('-filter_complex', filters.join(';'), '-map', '[v]', '-frames:v', '1', outFile);
  execFileSync(FFMPEG_BIN, args, { stdio: 'pipe', windowsHide: true });
  return outFile;
}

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
    run: { type: 'string' },
    'data-root': { type: 'string' },
    out: { type: 'string' },
    overrides: { type: 'string' },
    'work-dir': { type: 'string' },
    shots: { type: 'string' },
    'no-continuity': { type: 'boolean', default: false },
  },
});
if (!values.slug || !values.chapter || !(values.scene || values.run) || !values.out) {
  fail('Usage: node kf-jobs.mjs --slug <slug> --chapter <n> (--run <firstShotId> | --scene <SCxx>) --out <jobs.json> [--overrides <json>] [--work-dir <dir>] [--shots S02-01,S02-02] [--no-continuity]');
}

const chapterId = Number(values.chapter);
const chPad = String(chapterId).padStart(3, '0');
const dir = path.join(values['data-root'] || path.join(REPO_ROOT, 'webasset/data/drama'), values.slug);
const readJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback);
const storyboard = readJson(path.join(dir, 'storyboards', `${chPad}.json`), null);
if (!storyboard) fail(`Storyboard not found: ${path.join(dir, 'storyboards', `${chPad}.json`)}`);
const project = readJson(path.join(dir, 'project.json'), {});
const characters = readJson(path.join(dir, 'characters.json'), []);
const scenes = readJson(path.join(dir, 'scenes.json'), []);
const props = readJson(path.join(dir, 'props.json'), []);
const overrides = values.overrides ? JSON.parse(fs.readFileSync(values.overrides, 'utf8')) : {};
const only = values.shots ? new Set(values.shots.split(',').map((s) => s.trim()).filter(Boolean)) : null;
const workDir = path.resolve(values['work-dir'] || path.join(osTmpDir(), `hgame-kf-${values.slug}-${chPad}-${values.run || values.scene}`));
fs.mkdirSync(workDir, { recursive: true });

function osTmpDir() {
  return process.env.TEMP || process.env.TMP || '.';
}

const mediaPrefix = `/files/drama/${values.slug}/`;
const toFile = (url) => (typeof url === 'string' && url.startsWith(mediaPrefix) ? path.join(dir, url.slice(mediaPrefix.length)) : '');
const projectMedia = path.resolve(dir, 'media');
const within = (parent, file) => {
  const relative = path.relative(parent, file);
  return Boolean(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
};
const variantRef = (charId, variantId) => {
  const ch = characters.find((c) => c.id === charId || c.name === charId);
  const v = (ch?.variants || []).find((x) => x.id === variantId) || ch?.variants?.[0];
  return v?.sixViewUrl || v?.refImageUrl || '';
};
const { runs, issues } = auditShotContinuity(storyboard, scenes);
if (issues.length) fail(issues.map((item) => `${item.from} → ${item.to}: ${item.message}`).join('\n'));
const selectedRun = runs.find((run) => run.firstShotId === values.run);
if (values.run && !selectedRun?.plan) fail(`${values.run}: 缺少连续场计划`);
const shotList = selectedRun ? sceneGenerationOrder(selectedRun) : storyboard.shots.filter((s) => s.sceneId === values.scene);
if (!shotList.length || (only && [...only].some((id) => !shotList.some((shot) => shot.id === id)))) {
  fail('所选范围找不到指定分镜');
}
const runByShot = new Map(runs.flatMap((run) => run.shots.map((shot) => [shot.id, run])));
const stagedFile = (id) => path.join(workDir, `${id}-kf.png`);
const kfFile = (id) => {
  const staged = stagedFile(id);
  if (fs.existsSync(staged)) return staged;
  const target = storyboard.shots.find((s) => s.id === id);
  const registered = toFile(target?.keyframeUrl);
  return registered && fs.existsSync(registered) ? registered : '';
};
const anchorOf = (shot) => {
  if (!shot) return null;
  const file = kfFile(shot.id);
  return file ? { shot, file, source: file === stagedFile(shot.id) ? 'staged' : 'registered' } : null;
};
const resolveAnchor = (shot, ov, run) => {
  if (run.plan && (ov.anchorPath || ov.anchor && ov.anchor !== 'none')) {
    fail(`${shot.id}: 连续场使用场次基准和紧邻镜头，请在连续场计划中调整基准镜`);
  }
  if (ov.anchorPath) return { shot: null, file: path.resolve(ov.anchorPath), source: 'override' };
  if (ov.anchor === 'none' || ov.noContinuity || values['no-continuity']) return null;
  if (ov.anchor) {
    const target = storyboard.shots.find((s) => s.id === ov.anchor);
    if (!target) fail(`${shot.id}: anchor shot not found: ${ov.anchor}`);
    const anchor = anchorOf(target);
    if (anchor) return anchor;
    fail(`${shot.id}: anchor ${ov.anchor} has no keyframe yet`);
  }
  if (run.plan?.anchorShotId === shot.id) return null;
  return anchorOf(run.shots[run.shots.indexOf(shot) - 1]);
};
// 人物延续参考：同场景状态里最近的一张「特写/近景/中景」且与本镜有共同角色，用来稳住面孔（全景里的人脸太小带不动）。
// 造型也必须相同：同一角色的年轻/暮年等不同造型互不当面孔参考（否则前一造型的发型会被带进后一造型）。
const lookOf = (b) => (typeof b === 'string' ? `${b}:v_default` : b ? `${b.characterId}:${b.variantId || 'v_default'}` : '');
const looksOf = (sh) => new Set((sh?.characterIds || []).map(lookOf));
const resolveIdentityAnchor = (shot, bindings, anchor, run) => {
  if (values['no-continuity']) return null;
  const looks = new Set(bindings.map(lookOf));
  const idx = run.shots.indexOf(shot);
  for (let i = idx - 1; i >= 0; i--) {
    const prev = run.shots[i];
    if (!/^(特写|近景|中景)$/u.test(prev.shotType || '')) continue;
    if (![...looksOf(prev)].some((look) => looks.has(look))) continue;
    const file = kfFile(prev.id);
    if (file) return file === anchor?.file ? null : { shot: prev, file };
  }
  return null;
};

const jobs = [];
const warnings = [];
for (const shot of shotList.filter((s) => !only || only.has(s.id))) {
  const ov = overrides[shot.id] || {};
  const run = runByShot.get(shot.id);
  const masterShot = run.plan && run.shots.find((item) => item.id === run.plan.anchorShotId);
  const master = masterShot && masterShot !== shot ? anchorOf(masterShot) : null;
  if (masterShot && masterShot !== shot && !master) fail(`${shot.id}: 请先生成基准镜 ${masterShot.id}（kf-chain --run ${run.firstShotId}）`);
  let whiteModel = '';
  if (shot.whiteModelUrl) {
    const file = toFile(shot.whiteModelUrl);
    if (!file || !within(projectMedia, path.resolve(file)) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()
      || !within(fs.realpathSync(projectMedia), fs.realpathSync(file))) {
      fail(`${shot.id}: 白模须为本项目媒体目录内存在的图片文件`);
    }
    whiteModel = file;
  }
  const bindings = ov.chars === 'none'
    ? []
    : Array.isArray(ov.chars)
      ? ov.chars.map((id) => ({ characterId: id, variantId: (shot.characterIds || []).find((b) => b.characterId === id)?.variantId || 'v_default' }))
      : (shot.characterIds || []).map((binding) => typeof binding === 'string' ? { characterId: binding } : binding);
  const locationId = run.scene?.id || run.section?.locationId;
  const sceneStateId = run.state ? `${locationId}:${run.state.id}` : shot.sceneStateId;
  let prompt = [
    composeShotPrompt({
      project,
      shot: { ...shot, characterIds: bindings, locationId, sceneStateId, vfxCue: ov.noVfx ? '' : shot.vfxCue },
      characters,
      scenes: ov.noEnv ? [] : scenes,
      props,
      chapterId,
      continuity: shotContinuityText(run, shot.id, 'keyframes'),
    }),
    ov.extra || '',
  ].filter(Boolean).join('；');
  const anchor = resolveAnchor(shot, ov, run);
  const identity = anchor ? resolveIdentityAnchor(shot, bindings, anchor, run) : null;
  if (whiteModel) {
    const colorLegend = [];
    for (const b of bindings) {
      const ch = characters.find((c) => c.id === b.characterId);
      if (!ch) continue;
      const v = (ch.variants || []).find((item) => item.id === b.variantId) || ch.variants?.[0];
      const lbl = resolveWhiteModelColorLabel(b?.color ?? shot.whiteModelColors?.[b.characterId] ?? v?.color ?? ch.color);
      if (lbl) colorLegend.push(`${lbl}人形是「${ch.name}」`);
    }
    for (const pid of shot.propIds || []) {
      const pr = props.find((p) => p.id === pid);
      if (!pr) continue;
      const lbl = resolveWhiteModelColorLabel(pr.color);
      if (lbl) colorLegend.push(`${lbl}道具是「${pr.name}」`);
    }
    const legendText = colorLegend.length ? `（明确对应：${colorLegend.join('，')}；其余服装与外观细节完全按各自定妆图与道具图还原）` : '（白模中不同颜色仅用于区分角色与主体占位，服装与毛皮真实色彩完全按角色定妆图和文本描述）';
    prompt += `；第一张图是本镜白模，仅按其相机机位、焦距透视、构图层次、比例与遮挡位置关系生成 35mm 实拍画面；彻底丢弃白模的素模色块质感${legendText}、平直块面与低模几何折面，全部替换为真实自然的电影材质、岩层肌理、雨雾光影与实拍载具/人物细节。`;
    prompt += `【人体解剖与白模一致性硬约束】每位入画人物严格保持正常人体解剖结构，有且仅有两条手臂与两只手、每手五指自然清晰；四肢动作、手部位置与姿势必须严格遵照图1白模与画面描述，严禁凭空长出第三只手、额外手臂、多余手指或扭曲连指；若白模边缘无绑定该角色，不得强行在边缘拼出残肢或半截脚尖。图2/图3仅用于延续材质纹理与光影色温，凡图1白模构图视野之外的门窗、炉盆或家具均在画外，绝不可强行挤入本镜画面。`;
    if (master && master.file !== whiteModel) {
      prompt += `第二张图是本连续场的基准镜「${master.shot.id}」，只延续其材质、固定光源、色温与曝光，不要沿用它的机位和构图，空间和机位以第一张为准。`;
    }
    if (anchor && anchor.file !== master?.file && anchor.file !== whiteModel) {
      prompt += `${master && master.file !== whiteModel ? '第三' : '第二'}张图是紧邻前镜，仅用于衔接姿态、视线、色彩氛围与载具/人物外观，不要照抄它的背景构图和机位。`;
    }
  } else if (master) {
    prompt += `；第一张图是本连续场的基准镜「${master.shot.id}」，沿用其空间地标、实际光源位置、色温和曝光；人物与机位按本镜计划`;
    if (anchor && anchor.file !== master.file) prompt += `；第二张图是紧邻前镜「${anchor.shot.id}」，用于衔接姿态、视线和道具状态。灯位和空间结构以第一张图为准`;
  }
  if (anchor && !master && !whiteModel) {
    const prevCast = new Set((anchor.shot?.characterIds || []).map((b) => (typeof b === 'string' ? b : b?.characterId)));
    const shared = bindings.some((b) => prevCast.has(b.characterId));
    const lighting = String(run.state?.lighting || '').trim();
    prompt += '；' + [
      `光照与色调严格延续参考图里的前一镜头${anchor.shot ? `「${anchor.shot.id}」` : ''}（同一时刻、同一地点、同一光位与色温${lighting ? `：${lighting}` : ''}），不要重新设计光位，不要美颜打光、不要改变曝光`,
      (shared
        ? '画面里与前一镜头相同的人物，面孔、发型、肤色和服装颜色与前一镜头保持一致，是同一个演员'
        : '人物面孔、发型和服装与各自的定妆参考图一致'),
    ].join('；');
  }
  prompt += '；只输出单幅完整电影画面，不要分格、拼贴或多画面排版';

  // 白模固定本镜构图，基准镜和紧邻前镜接同场风格与动作。
  const groups = { geometry: whiteModel ? [whiteModel] : [], master: [], anchor: [], identity: [], char: [], scene: [], prop: [], extra: [] };
  if (master) groups.master.push(master.file);
  if (anchor) groups.anchor.push(anchor.file);
  if (identity) groups.identity.push(identity.file);
  const charEntries = [];
  const charSeen = new Set();
  for (const b of bindings) {
    const file = toFile(variantRef(b.characterId, b.variantId));
    if (!file) { warnings.push(`${shot.id}: no ref for ${b.characterId}`); continue; }
    if (charSeen.has(file)) continue;
    charSeen.add(file);
    const ch = characters.find((c) => c.id === b.characterId);
    charEntries.push({ file, name: ch?.name || b.characterId });
    groups.char.push(file);
  }
  if (!ov.noSceneRef) {
    const file = toFile(run.state?.refImageUrl);
    if (file) groups.scene.push(file); else warnings.push(`${shot.id}: no scene ref image`);
  }
  for (const pid of shot.propIds || []) {
    const file = toFile(props.find((p) => p.id === pid)?.refImageUrl);
    if (file) groups.prop.push(file); else warnings.push(`${shot.id}: prop ${pid} has no ref image`);
  }
  for (const ref of ov.refs || []) groups.extra.push(path.resolve(ref));

  // If bound characters would overflow the 5-image limit, pack secondary/group character six-views
  // into 1-2 composite sheets so every visible character retains pixel reference.
  const preCharKeys = run.plan ? ['geometry', 'master', 'anchor'] : ['geometry', 'anchor', 'identity'];
  const preCharUsed = new Set(preCharKeys.flatMap((k) => groups[k])).size;
  const charBudget = Math.max(1, 5 - preCharUsed);
  if (groups.char.length > charBudget && charEntries.length > 1) {
    try {
      const packed = [];
      const notes = [];
      if (charBudget >= 2) {
        packed.push(charEntries[0].file);
        const rest = charEntries.slice(1);
        const packs = charBudget >= 3 && rest.length > 3 ? 2 : 1;
        const perPack = Math.ceil(rest.length / packs);
        for (let p = 0; p < packs; p += 1) {
          const slice = rest.slice(p * perPack, (p + 1) * perPack);
          if (!slice.length) continue;
          const outPack = path.join(workDir, `${shot.id}-chars-pack-${p + 1}.png`);
          packCharContactSheet(slice.map((x) => x.file), outPack);
          packed.push(outPack);
          notes.push(`${slice.map((x) => x.name).join('、')}`);
        }
      } else {
        const outPack = path.join(workDir, `${shot.id}-chars-pack-1.png`);
        packCharContactSheet(charEntries.map((x) => x.file), outPack);
        packed.push(outPack);
        notes.push(charEntries.map((x) => x.name).join('、'));
      }
      groups.char = packed;
      prompt += `；角色定妆拼图包含：${notes.join('；')}，入画每位角色的脸型发型与服装均须严格对应拼图中的定妆六视图`;
    } catch (err) {
      warnings.push(`${shot.id}: failed to pack multi-char sheet (${err.message})`);
    }
  }

  const refs = [];
  const seen = new Set();
  const priority = run.plan
    ? ['geometry', 'master', 'anchor', 'char', 'scene', 'prop', 'identity', 'extra']
    : ['geometry', 'anchor', 'identity', 'char', 'scene', 'prop', 'extra'];
  for (const key of priority) {
    for (const file of groups[key]) {
      if (seen.has(file)) continue;
      if (refs.length >= 5) { warnings.push(`${shot.id}: dropped ${key} ref (limit 5): ${path.basename(file)}`); continue; }
      seen.add(file);
      refs.push(file);
    }
  }

  const promptFile = path.join(workDir, `${shot.id}-kf-prompt.txt`);
  fs.writeFileSync(promptFile, prompt);
  jobs.push({
    tag: shot.id, promptFile, out: stagedFile(shot.id), refs,
    ...(master ? { master: { shotId: master.shot.id, file: master.file, source: master.source } } : {}),
    ...(anchor ? { anchor: { shotId: anchor.shot?.id || '', file: anchor.file, source: anchor.source } } : {}),
    ...(identity ? { identity: identity.shot.id } : {}),
  });
  console.log(`${shot.id}: refs=${refs.length} promptChars=${prompt.length}${anchor ? ` anchor=${anchor.shot?.id || path.basename(anchor.file)}(${anchor.source})` : ' anchor=none'}${identity ? ` identity=${identity.shot.id}` : ''}`);
}
fs.mkdirSync(path.dirname(path.resolve(values.out)), { recursive: true });
fs.writeFileSync(values.out, JSON.stringify(jobs, null, 2));
for (const warning of warnings) console.warn(`[warn] ${warning}`);
console.log(JSON.stringify({ ok: true, scene: values.scene, run: values.run, jobs: jobs.length, out: path.resolve(values.out), workDir }, null, 2));
