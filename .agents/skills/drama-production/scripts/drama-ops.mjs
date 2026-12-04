#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import {
  MAX_SHOT_SECONDS, estimateSpeechSeconds, minimumShotSeconds, planFlowShot, spokenCharCount, spokenText,
} from '../../../../webasset/lib/drama-shot-timing.mjs';
import { normalizeSpeechCheck, planSpeechTrim } from '../../../../webasset/lib/drama-speech-trim.mjs';
import { verifyShotVideo } from '../../../../webasset/lib/drama-video-media.mjs';
import {
  DEFAULT_CHARACTER_VIEW_ID,
  composeCharacterViewPrompt,
  listCharacterViews,
  resolveCharacterView,
} from '../../../../webasset/lib/drama-character-views.mjs';
import { mergeSceneShots } from '../../../../webasset/lib/drama-scene-merge.mjs';
import { checkChapterStartFrames, checkShotStartFrame } from '../../../../webasset/lib/drama-kf-match.mjs';
import { checkChapterComic, renderComicPairSheet } from '../../../../webasset/lib/drama-comic-check.mjs';
import { checkChapterLook } from '../../../../webasset/lib/drama-look-check.mjs';
import { auditEventPlan } from '../../../../webasset/lib/drama-event-plan.mjs';
import { auditShotFraming } from '../../../../webasset/lib/drama-shot-framing.mjs';
import { auditShotContinuity, shotContinuityText, videoContinuityOptions } from '../../../../webasset/lib/drama-shot-continuity.mjs';
import { getVoicePreview } from '../../../../webasset/lib/drama-voice-preview.mjs';
import { findShotColorCollisions, isForbiddenWhiteModelColor, resolveWhiteModelColorLabel } from '../../../../webasset/lib/drama-white-model-colors.mjs';
import { requireContinuityApproval, requireSceneContinuityApproval, reviewSceneContinuity, verifyFlowContinuitySource } from '../../../../webasset/lib/drama-continuity-review.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');

const { composeShotPrompt, buildFlowMotionPrompt, isAutoMotionPrompt } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'webasset/lib/drama-server.mjs')).href
);
const { GOOGLE_FLOW_VOICE_MAP } = await import(
  pathToFileURL(path.join(REPO_ROOT, 'webasset/lib/google-flow-voices.mjs')).href
);

function padChapter(n) {
  return String(Number(n) || 1).padStart(3, '0');
}

function getDramaDir(slug) {
  const clean = String(slug || '').trim();
  if (!clean) fail('Missing required --slug');
  const dir = path.join(values['data-root'] ? path.resolve(values['data-root']) : path.join(REPO_ROOT, 'webasset/data/drama'), clean);
  if (!fs.existsSync(dir)) fail(`Drama project directory not found: ${dir}`);
  return dir;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

// 先写临时文件再改名：分镜 JSON 会被多个会话同时读写，直接覆盖会让读的一方拿到半截文件
function writeJson(filePath, data) {
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, filePath);
}

function fail(message) {
  console.error(JSON.stringify({ ok: false, error: message }, null, 2));
  process.exit(1);
}

const SPEECH_CHECK_PY = path.join(SCRIPT_DIR, 'speech-check.py').split(path.sep).join('/');
const FFMPEG = process.env.HGAME_FFMPEG || 'ffmpeg';

const lastLines = (text, count = 6) => String(text || '').trim().split(/\r?\n/).filter(Boolean).slice(-count).join('\n');

// 语音识别使用含 FunASR 和 torch 的 Python，优先采用 HGAME_SPEECH_PYTHON。
function resolveSpeechPython() {
  if (process.env.HGAME_SPEECH_PYTHON) return process.env.HGAME_SPEECH_PYTHON;
  try {
    const localCfg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.hgame.local.json'), 'utf8'));
    const exe = localCfg?.speech?.pythonExe;
    if (exe && fs.existsSync(exe)) return exe;
  } catch {
    // 没有本地配置时回退到 PATH 上的 python
  }
  return 'python';
}

// 调 speech-check.py：files = [{ id, path, text, type }] → 每条成片的人声首尾、转写与剧本比对结果
function runSpeechCheck(files) {
  if (!files.length) return [];
  const python = resolveSpeechPython();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hgame-speech-'));
  const jobPath = path.join(tmpDir, 'job.json').split(path.sep).join('/');
  let stdout = '';
  try {
    fs.writeFileSync(jobPath, JSON.stringify({ files }), 'utf8');
    stdout = execFileSync(python, [SPEECH_CHECK_PY, jobPath], {
      encoding: 'utf8',
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: tmpDir,
    });
  } catch (error) {
    fail(`Speech check failed (python: ${python}).\n${lastLines(error.stderr || error.message)}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
  const line = stdout.split(/\r?\n/).find((text) => text.startsWith('__RESULT__'));
  if (!line) fail('Speech check returned no result.');
  return JSON.parse(line.slice('__RESULT__'.length)).results;
}

// 按 [start, end] 重编码裁剪成片；被切到的开头 / 结尾加淡入淡出避免爆音。先写临时文件再覆盖，失败不留半成品。
function trimVideo({ src, dst, start, end, duration }) {
  const tmp = `${dst}.${process.pid}.trim.mp4`;
  const filters = [];
  if (start > 0.001) filters.push('afade=t=in:st=0:d=0.05');
  if (duration - end > 0.05) filters.push(`afade=t=out:st=${Math.max(0, end - start - 0.08).toFixed(3)}:d=0.08`);
  try {
    execFileSync(FFMPEG, [
      '-hide_banner', '-loglevel', 'error', '-y', '-ss', String(start), '-i', src, '-t', String(Number((end - start).toFixed(3))),
      '-c:v', 'libx264', '-preset', 'slow', '-crf', '17', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k', ...(filters.length ? ['-af', filters.join(',')] : []),
      '-movflags', '+faststart', tmp,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    fs.renameSync(tmp, dst);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    fail(`Trim failed for ${path.basename(dst)}: ${lastLines(error.stderr || error.message, 3)}`);
  }
}

// 识别一条成片并按需裁掉首尾无人声，返回写入分镜的 speechCheck
function checkAndTrimShot({ shot, src, dst, trim }) {
  const [check] = runSpeechCheck([{ id: shot.id, path: src.split(path.sep).join('/'), text: shot.dialogue, type: shot.audioType }]);
  const plan = trim ? planSpeechTrim(check) : { trim: false, reason: 'report-only' };
  if (plan.trim) trimVideo({ src, dst, start: plan.start, end: plan.end, duration: check.duration });
  return normalizeSpeechCheck({ ...check, trimmed: Boolean(plan.trim), checkedAt: new Date().toISOString() });
}

async function verifyLocalHttp(relUrl) {
  const baseUrl = process.env.WEBASSET_URL || 'http://127.0.0.1:4174';
  try {
    const res = await fetch(`${baseUrl}${relUrl}`);
    const ct = res.headers.get('content-type') || '';
    const buf = await res.arrayBuffer();
    return {
      serverOnline: true,
      url: `${baseUrl}${relUrl}`,
      status: res.status,
      contentType: ct,
      bytes: buf.byteLength,
      ok: res.ok && buf.byteLength > 0,
    };
  } catch {
    return { serverOnline: false, url: `${baseUrl}${relUrl}`, ok: false };
  }
}

function resolveChapterStoryboardIds(sb, projectScenes) {
  const sceneIds = new Set();
  for (const sc of sb.scenes || []) {
    if (sc.locationId) sceneIds.add(sc.locationId);
    if (sc.sceneStateId) sceneIds.add(String(sc.sceneStateId).split(':')[0]);
  }
  const charVariantKeys = new Set();
  const charIds = new Set();
  for (const sh of sb.shots || []) {
    if (sh.sceneStateId) sceneIds.add(String(sh.sceneStateId).split(':')[0]);
    for (const b of sh.characterIds || []) {
      const cid = typeof b === 'string' ? b : b?.characterId;
      const vid = typeof b === 'object' ? b?.variantId : '';
      if (cid) {
        charIds.add(cid);
        if (vid) charVariantKeys.add(`${cid}:${vid}`);
      }
    }
  }
  return { sceneIds, charIds, charVariantKeys, projectScenes };
}

async function cmdAudit(args) {
  const dir = getDramaDir(args.slug);
  const proj = readJson(path.join(dir, 'project.json'));
  const chars = readJson(path.join(dir, 'characters.json'));
  const scenes = readJson(path.join(dir, 'scenes.json'));
  const propsPath = path.join(dir, 'props.json');
  const propsList = fs.existsSync(propsPath) ? readJson(propsPath) : [];
  const charById = new Map(chars.map((c) => [c.id, c]));
  const propById = new Map(propsList.map((p) => [p.id, p]));
  const sceneById = new Map(scenes.map((s) => [s.id, s]));

  const validVoiceChars = chars.filter((c) => GOOGLE_FLOW_VOICE_MAP.has(c.voiceId));
  const missingVoiceChars = chars.filter((c) => !GOOGLE_FLOW_VOICE_MAP.has(c.voiceId)).map((c) => c.id);

  const report = {
    ok: true,
    slug: args.slug,
    project: {
      name: proj.name,
      aspectRatio: proj.aspectRatio,
      resolution: proj.resolution,
      defaultNarratorVoice: proj.defaultNarratorVoice || '',
      narratorVoiceValid: GOOGLE_FLOW_VOICE_MAP.has(proj.defaultNarratorVoice),
    },
    allCharacters: {
      total: chars.length,
      validVoices: validVoiceChars.length,
      missingVoices: missingVoiceChars,
    },
    // 全项目场景状态的基础白模覆盖（空景白模先于分镜：每个场景都要有）
    allScenes: (() => {
      const rows = scenes.flatMap((s) => (s.states || [{ id: 's_default' }]).map((st) => ({
        key: `${s.id}:${st.id}`,
        ok: Boolean(st.whiteModelUrl && st.whiteModelFile),
      })));
      return { total: rows.length, withWhiteModel: rows.filter((r) => r.ok).length, missing: rows.filter((r) => !r.ok).map((r) => r.key) };
    })(),
  };

  if (args.chapter) {
    const chFile = path.join(dir, 'storyboards', `${padChapter(args.chapter)}.json`);
    if (!fs.existsSync(chFile)) fail(`Storyboard file not found: ${chFile}`);
    const sb = readJson(chFile);
    const shots = Array.isArray(sb.shots) ? sb.shots : [];
    const { sceneIds, charIds, charVariantKeys } = resolveChapterStoryboardIds(sb, scenes);

    const chChars = [];
    for (const c of chars) {
      if (!charIds.has(c.id)) continue;
      for (const v of c.variants || []) {
        const key = `${c.id}:${v.id}`;
        if (!charVariantKeys.has(key) && c.variants.length > 1) continue;
        chChars.push({
          key,
          name: `${c.name}/${v.name}`,
          hasImage: Boolean(v.sixViewUrl || v.refImageUrl),
          viewLayout: resolveCharacterView(v.viewLayout).id,
          voiceId: c.voiceId || '',
          voiceValid: GOOGLE_FLOW_VOICE_MAP.has(c.voiceId),
        });
      }
    }

    const chScenes = [];
    // 只看本章实际用到的状态（时间 / 天气变体各算各的）
    const stateIds = new Set(shots.map((s) => s.sceneStateId).filter(Boolean));
    for (const s of scenes) {
      if (!sceneIds.has(s.id)) continue;
      const used = (s.states || []).filter((st) => stateIds.has(`${s.id}:${st.id}`));
      const list = used.length ? used : (s.states || []).slice(0, 1);
      chScenes.push({
        id: s.id,
        name: s.name,
        states: list.map((st) => st.id),
        hasImage: list.every((st) => Boolean(st.refImageUrl)),
        hasWhiteModel: list.every((st) => Boolean(st.whiteModelUrl && st.whiteModelFile)),
      });
    }

    const totalSec = shots.reduce((sum, s) => sum + (Number(s.durationSec) || 0), 0);
    const videoShots = shots.filter((s) => Boolean(s.videoUrl));
    const over10Shots = videoShots.filter((s) => Number(s.durationSec) > MAX_SHOT_SECONDS).map((s) => s.id);
    const speechTimingIssues = videoShots.flatMap((shot) => {
      const minimumSec = minimumShotSeconds(shot.dialogue, shot.audioType);
      return minimumSec > Math.max(3, Math.ceil(Number(shot.durationSec))) || minimumSec > MAX_SHOT_SECONDS
        ? [{ shotId: shot.id, durationSec: shot.durationSec, minimumSec }]
        : [];
    });
    const legacyPromptShots = shots
      .filter((s) => /vertical 9:16|ink-wash anime/i.test(s.prompt || ''))
      .map((s) => s.id);
    const missingMotionRule = shots
      .filter((s) => !/Single continuous unbroken shot/i.test(s.motionPrompt || ''))
      .map((s) => s.id);
    // 时长估算：字数 → 纯说话时长（字数÷语速+停顿）→ 生成时长（+安全余量，Flow 取整秒）
    const round2 = (n) => Math.round(Number(n) * 100) / 100;
    const speechBudget = shots.map((s) => ({
      id: s.id,
      type: s.audioType,
      chars: spokenCharCount(s.dialogue),
      speechSec: round2(estimateSpeechSeconds(s.dialogue, s.audioType)),
      budgetSec: Number(s.durationSec) || 0,
      ...(s.speechCheck ? { measuredSpeechSec: s.speechCheck.end - s.speechCheck.start } : {}),
    }));
    const speechChecked = shots.filter((s) => s.speechCheck);
    // 核对之后台词又改过：成片念的还是旧文本，旧结论不作数，单独列出按重出处理
    const scriptChanged = speechChecked.filter((s) => spokenText(s.dialogue) !== s.speechCheck.expected);
    const scriptCurrent = speechChecked.filter((s) => !scriptChanged.includes(s));
    const speechCheck = speechChecked.length ? {
      checked: speechChecked.length,
      trimmed: speechChecked.filter((s) => s.speechCheck.trimmed).length,
      pass: scriptCurrent.filter((s) => s.speechCheck.status === 'pass').length,
      reviewShots: scriptCurrent.filter((s) => s.speechCheck.status === 'review').map((s) => s.id),
      // fail = 漏说 / 重复 / 多说 / 没识别到人声，需要重出
      failShots: scriptCurrent.filter((s) => s.speechCheck.status === 'fail').map((s) => s.id),
      scriptChangedShots: scriptChanged.map((s) => s.id),
    } : null;
    // 剧本层面的风险，只提示不改剧本：实测以逗号 / 破折号结尾的半句最容易把最后一截再说一遍，
    // 超过 20 字的单镜台词容易结巴 / 抢说（提示词会把半句补成整句兜底，根治靠改剧本）
    const speechScriptRisk = {
      fragmentLineShots: shots.filter((s) => s.audioType !== 'silent' && /[，,、；;：:—]$/u.test(String(s.dialogue || '').trim())).map((s) => s.id),
      longLineShots: shots.filter((s) => s.audioType !== 'silent' && spokenCharCount(s.dialogue) > 20).map((s) => s.id),
    };
    const ensembleIds = new Set(chars.filter((c) => /^群像[·:：]/.test(String(c.role || c.name || ''))).map((c) => c.id));
    const sectionMap = new Map((sb.scenes || []).map((sec) => [sec.id, sec]));
    const missingColorActors = chars.filter((c) => !c.color).map((c) => c.id);
    const missingColorProps = propsList.filter((p) => !p.color).map((p) => p.id);
    const forbiddenColorActors = chars.filter((c) => isForbiddenWhiteModelColor(c.color)).map((c) => `${c.id}:${c.color}`);
    const forbiddenColorProps = propsList.filter((p) => isForbiddenWhiteModelColor(p.color)).map((p) => `${p.id}:${p.color}`);
    const vagueGroupShots = [];
    const unboundCharMentions = [];
    const missingBoundInVisual = [];
    const missingColorMapInVisual = [];
    const whiteModelColorCollisions = [];
    const visualHygieneIssues = [];
    for (const s of shots) {
      const visualText = String(s.visual || '');
      const boundCharList = (s.characterIds || []).map((b) => (typeof b === 'string' ? { characterId: b } : b)).filter((b) => b?.characterId);
      const boundIds = new Set(boundCharList.map((b) => b.characterId));
      const boundPropIds = [...new Set((s.propIds || []).filter(Boolean))];
      const hasEnsemble = [...boundIds].some((id) => ensembleIds.has(id));
      const cleanVisualNoTag = visualText.replace(/【(?:场景：[^｜】]*｜)?白模(?:颜色)?指定：[^】]*】/gu, '');
      const sec = sectionMap.get(s.sceneId);
      const stateLocId = String(s.sceneStateId || '').includes(':') ? String(s.sceneStateId).split(':')[0] : '';
      const locId = s.locationId || stateLocId || sec?.locationId || String(s.sceneStateId || '').split(':')[0];
      const sc = sceneById.get(locId);
      const visibleText = cleanVisualNoTag
        .replace(/(?:[^，。；;！!]*(?:已离开|已走)|(?:画外|不在画内|未入画|画外音)[^，。；;！!]*)/gu, '')
        .replace(sc?.name ? new RegExp(sc.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gu') : /$^/, '');
      if (!hasEnsemble && /[两三四五六七八九十几数\d]+[位名个]\s*(?:现代)?(?:男女)?(?:同事|武人|混混|弟子|修士|长老|人|路人)|同事们|众人/u.test(visibleText)) {
        vagueGroupShots.push(s.id);
      }
      const hygieneReasons = [];
      if (/角色定妆|(?:蓝色|红色|橙色|亮黄色|翠绿色|天青色|紫色|粉色|橘红色|金黄色|青色|草绿色|深紫色|靛蓝色|暗红色|银灰色)(?:角色|道具)/u.test(cleanVisualNoTag)) {
        hygieneReasons.push('正文重复白模颜色/定妆标注');
      }
      if (/约[一二三四五六七八九十两\d]+岁|幼女身形|东亚青年|(?<!\S)paper(?!\S)/iu.test(cleanVisualNoTag)) {
        hygieneReasons.push('正文含冗余身形/年龄或中英混杂');
      }
      if (/(.{6,})\1/u.test(cleanVisualNoTag)) {
        hygieneReasons.push('正文存在连续重复片段');
      }
      if (hygieneReasons.length) visualHygieneIssues.push({ shotId: s.id, reasons: hygieneReasons });
      const missingChars = [];
      for (const c of chars) {
        if (!c.name || boundIds.has(c.id)) continue;
        if (visibleText.includes(c.name)) missingChars.push(c.id);
      }
      if (missingChars.length) unboundCharMentions.push({ shotId: s.id, missingChars });

      const unmentionedChars = [];
      const missingColorItems = [];
      const wmColorItems = [];
      for (const b of boundCharList) {
        const c = charById.get(b.characterId);
        if (!c) continue;
        if (c.name && !visualText.includes(c.name)) unmentionedChars.push(`${c.id}(${c.name})`);
        const variant = (c.variants || []).find((v) => v.id === b.variantId) || c.variants?.[0];
        const rawCol = b.color ?? s.whiteModelColors?.[b.characterId] ?? variant?.color ?? c.color;
        const lbl = resolveWhiteModelColorLabel(rawCol);
        if (rawCol) wmColorItems.push({ id: c.id, name: c.name, color: rawCol });
        if (s.whiteModelUrl && lbl && !visualText.includes(lbl.replace(/色$/, ''))) {
          missingColorItems.push(`${lbl}角色=${c.name}`);
        }
      }
      const unmentionedProps = [];
      for (const pid of boundPropIds) {
        const p = propById.get(pid);
        if (!p) continue;
        if (p.name && !visualText.includes(p.name)) unmentionedProps.push(`${p.id}(${p.name})`);
        const lbl = resolveWhiteModelColorLabel(p.color);
        if (p.color) wmColorItems.push({ id: p.id, name: p.name, color: p.color });
        if (s.whiteModelUrl && lbl && !visualText.includes(lbl.replace(/色$/, ''))) {
          missingColorItems.push(`${lbl}道具=${p.name}`);
        }
      }
      if (unmentionedChars.length || unmentionedProps.length) {
        missingBoundInVisual.push({ shotId: s.id, unmentionedChars, unmentionedProps });
      }
      if (s.whiteModelUrl && missingColorItems.length) {
        missingColorMapInVisual.push({ shotId: s.id, missing: missingColorItems });
      }
      const collisions = findShotColorCollisions(wmColorItems);
      if (collisions.length) whiteModelColorCollisions.push({ shotId: s.id, collisions });
    }

    const vp = await getVoicePreview({ projectDir: dir, slug: args.slug, chapterId: Number(args.chapter), project: proj, characters: chars, storyboard: sb });
    report.chapter = {
      chapterId: Number(args.chapter),
      title: sb.title || '',
      shotCount: shots.length,
      totalSec: Math.round(totalSec * 10) / 10,
      maxDurationSec: shots.length ? Math.max(...shots.map((s) => Number(s.durationSec) || 0)) : 0,
      over10SecShots: over10Shots,
      speechTimingIssues,
      keyframesReady: shots.filter((s) => Boolean(s.keyframeUrl)).length,
      videosReady: shots.filter((s) => Boolean(s.videoUrl)).length,
      legacyPromptShots,
      missingMotionRule,
      speechCheck,
      speechScriptRisk,
      missingColorActors,
      missingColorProps,
      forbiddenColorActors,
      forbiddenColorProps,
      whiteModelColorCollisions,
      vagueGroupShots,
      unboundCharMentions,
      missingBoundInVisual,
      missingColorMapInVisual,
      visualHygieneIssues,
      framing: auditShotFraming(sb),
      speechBudget,
      voicePreview: {
        exists: Boolean(vp),
        upToDate: Boolean(vp?.upToDate),
        videoUrl: vp?.videoUrl || '',
      },
      previewSyncRequired: !vp?.upToDate,
      characters: {
        ready: chChars.filter((x) => x.hasImage).length,
        total: chChars.length,
        missing: chChars.filter((x) => !x.hasImage).map((x) => x.key),
      },
      scenes: {
        ready: chScenes.filter((x) => x.hasImage).length,
        total: chScenes.length,
        missing: chScenes.filter((x) => !x.hasImage).map((x) => x.id),
        whiteModelReady: chScenes.filter((x) => x.hasWhiteModel).length,
        missingWhiteModel: chScenes.filter((x) => !x.hasWhiteModel).map((x) => x.id),
      },
      // 本镜白模透视图（分镜阶段在基础白模上摆位出图后登记到 whiteModelUrl）
      whiteModelShots: {
        ready: shots.filter((s) => Boolean(s.whiteModelUrl)).length,
        missing: shots.filter((s) => !s.whiteModelUrl).map((s) => s.id),
      },
    };
  }

  console.log(JSON.stringify(report, null, 2));
}

async function cmdCheckVoices(args) {
  const dir = getDramaDir(args.slug);
  const proj = readJson(path.join(dir, 'project.json'));
  const chars = readJson(path.join(dir, 'characters.json'));
  const invalid = chars
    .filter((c) => !GOOGLE_FLOW_VOICE_MAP.has(c.voiceId))
    .map((c) => ({ id: c.id, name: c.name, voiceId: c.voiceId || '' }));
  const narratorValid = GOOGLE_FLOW_VOICE_MAP.has(proj.defaultNarratorVoice);

  console.log(JSON.stringify({
    ok: narratorValid && invalid.length === 0,
    slug: args.slug,
    narratorVoice: proj.defaultNarratorVoice || '',
    narratorValid,
    narratorVoiceStyle: proj.narratorVoiceStyle || '',
    totalCharacters: chars.length,
    validCharacters: chars.length - invalid.length,
    invalidCharacters: invalid,
  }, null, 2));

  if (!narratorValid || invalid.length > 0) process.exit(1);
}

async function cmdRegisterChar(args) {
  if (!args.char || !args.variant || !args.file) {
    fail('Usage: register-char --slug <slug> --char <CHAR_ID> --variant <VARIANT_ID> --file <srcPath> [--ref <url>] [--voice <voiceId>] [--voice-style <text>] [--view <humanoid|quadruped|bipedal|flying>]');
  }
  if (!fs.existsSync(args.file)) fail(`Source image not found: ${args.file}`);

  const dir = getDramaDir(args.slug);
  const charsPath = path.join(dir, 'characters.json');
  const chars = readJson(charsPath);
  const ch = chars.find((c) => c.id === args.char);
  if (!ch) fail(`Character not found: ${args.char}`);
  const variant = (ch.variants || []).find((v) => v.id === args.variant);
  if (!variant) fail(`Variant not found: ${args.char}:${args.variant}`);

  if (args.voice) {
    if (!GOOGLE_FLOW_VOICE_MAP.has(args.voice)) fail(`Invalid Google Flow voiceId: ${args.voice}`);
    ch.voiceId = args.voice;
  }
  if (args['voice-style'] !== undefined) {
    ch.voiceStyle = String(args['voice-style']).trim();
  }

  // 显式 --view 严格解析（未知值直接报错，避免静默落错版式）；未传时沿用造型已登记的视图。
  let view;
  try {
    view = resolveCharacterView(args.view ?? variant.viewLayout, { strict: args.view !== undefined });
  } catch (err) {
    fail(err.message);
  }
  if (args.view !== undefined) {
    if (view.id === DEFAULT_CHARACTER_VIEW_ID) delete variant.viewLayout;
    else variant.viewLayout = view.id;
  }

  const ext = path.extname(args.file).toLowerCase() || '.jpg';
  const destName = `char-${args.char}-${args.variant}-${view.fileSuffix}${ext}`;
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.copyFileSync(args.file, path.join(mediaDir, destName));

  const url = `/files/drama/${args.slug}/media/${destName}`;
  variant.sixViewUrl = url;
  variant.refImageUrl = url;
  variant.generatedAt = new Date().toISOString();
  if (args.ref) {
    const refs = new Set(Array.isArray(variant.referenceImages) ? variant.referenceImages : []);
    refs.add(args.ref);
    variant.referenceImages = [...refs];
  }

  writeJson(charsPath, chars);
  const http = await verifyLocalHttp(url);
  console.log(JSON.stringify({ ok: true, charId: args.char, variantId: args.variant, viewLayout: view.id, viewLabel: view.sheetLabel, url, http }, null, 2));
}

// 角色视图：--list 列出注册表；按体态组装定妆图提示词（非人形生物用 quadruped / bipedal / flying；
// 群像用 ensemble + 四个 --member，按从左到右顺序）。--write 时把 viewLayout / prompt / shotPrompt 写回
// 指定造型（shotPrompt 为体貌描述，群像则是四人编号名册；均供分镜 composeShotPrompt 复用）。
async function cmdViewPrompt(args) {
  if (args.list) {
    console.log(JSON.stringify(listCharacterViews({ withSpec: true }), null, 2));
    return;
  }
  const members = (Array.isArray(args.member) ? args.member : args.member ? [args.member] : [])
    .map((member) => String(member ?? '').trim());
  if (!args.form || (!members.length && !args.desc)) {
    fail('Usage: view-prompt --list | view-prompt --form <humanoid|quadruped|bipedal|flying> --desc "<subject>" | view-prompt --form ensemble --member "<①>" --member "<②>" --member "<③>" --member "<④>" [--name <群体名>] [--slug <slug> --char <CHAR_ID> --variant <VARIANT_ID> --write]');
  }

  let charsPath;
  let chars;
  let ch;
  let variant;
  if (args.write) {
    if (!args.slug || !args.char || !args.variant) fail('--write requires --slug, --char and --variant');
    charsPath = path.join(getDramaDir(args.slug), 'characters.json');
    chars = readJson(charsPath);
    ch = chars.find((c) => c.id === args.char);
    if (!ch) fail(`Character not found: ${args.char}`);
    variant = (ch.variants || []).find((v) => v.id === args.variant);
    if (!variant) fail(`Variant not found: ${args.char}:${args.variant}`);
  }

  let composed;
  try {
    composed = composeCharacterViewPrompt({
      viewLayout: args.form,
      subject: args.desc,
      members,
      // 群像名册前缀：未显式给 --name 时用角色名。
      name: args.name ?? ch?.name,
      strict: true,
    });
  } catch (err) {
    fail(err.message);
  }
  const result = { ok: true, ...composed, written: false };

  if (args.write) {
    if (composed.viewLayout === DEFAULT_CHARACTER_VIEW_ID) delete variant.viewLayout;
    else variant.viewLayout = composed.viewLayout;
    variant.prompt = composed.prompt;
    variant.shotPrompt = composed.shotPrompt;
    writeJson(charsPath, chars);
    Object.assign(result, { written: true, key: `${args.char}:${args.variant}` });
  }
  console.log(JSON.stringify(result, null, 2));
}

async function cmdRegisterScene(args) {
  if (!args.scene || !args.file) {
    fail('Usage: register-scene --slug <slug> --scene <SCENE_ID> [--state <s_default>] --file <srcPath>');
  }
  if (!fs.existsSync(args.file)) fail(`Source image not found: ${args.file}`);

  const dir = getDramaDir(args.slug);
  const scenesPath = path.join(dir, 'scenes.json');
  const scenes = readJson(scenesPath);
  const sc = scenes.find((s) => s.id === args.scene);
  if (!sc) fail(`Scene not found: ${args.scene}`);

  const stateId = args.state || 's_default';
  const st = (sc.states || []).find((x) => x.id === stateId) || sc.states?.[0];
  if (!st) fail(`Scene state not found: ${args.scene}:${stateId}`);

  const ext = path.extname(args.file).toLowerCase() || '.jpg';
  const destName = `scene-${args.scene}-${st.id}${ext}`;
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.copyFileSync(args.file, path.join(mediaDir, destName));

  const url = `/files/drama/${args.slug}/media/${destName}`;
  st.refImageUrl = url;
  st.generatedAt = new Date().toISOString();

  writeJson(scenesPath, scenes);
  const http = await verifyLocalHttp(url);
  console.log(JSON.stringify({ ok: true, sceneId: args.scene, stateId: st.id, url, http }, null, 2));
}

// 成片入库前的门禁：时长 / 音轨达标，且第 0 帧与本镜首帧最像且足够像。Flow 弹层会保留全部历史上传，
// 一旦挂错首帧，成片内容就是别的镜头（2026-12-01 S04-02-C2），只看时长 / 音轨发现不了；
// 首帧重出后旧成片还会排在第一但相似度很低（陈旧），也要拒绝。--force 只放过首帧对照这一项。
function gateVideoRegistration({ dir, sb, shot, videoPath, force }) {
  try {
    planFlowShot(shot);
    verifyShotVideo(videoPath, shot);
    if (fs.existsSync(`${videoPath}.continuity.json`)) {
      verifyFlowContinuitySource({ projectDir: dir, storyboard: sb, scenes: readJson(path.join(dir, 'scenes.json')), shot, videoPath });
    }
  } catch (error) {
    fail(error.message);
  }
  if (!shot.keyframeUrl) {
    if (!force) fail(`Shot ${shot.id} has no keyframeUrl; cannot verify the video start frame (use --force to skip)`);
    return null;
  }
  const frameCheck = checkShotStartFrame({ projectDir: dir, storyboard: sb, shotId: shot.id, videoPath });
  if (frameCheck.ok) return frameCheck;
  const reason = frameCheck.stale
    ? `video frame 0 is only loosely similar to the current keyframe of ${shot.id} (${frameCheck.own.toFixed(3)} < 0.75): it was likely generated from an older version of this keyframe`
    : `video frame 0 matches ${frameCheck.best.id} (${frameCheck.best.score.toFixed(3)}) better than ${shot.id} (${frameCheck.own.toFixed(3)}): it was likely generated from another keyframe`;
  if (!force) fail(`${reason}. Refused to register (use --force to override)`);
  console.error(`WARNING: ${reason}; registered anyway because of --force`);
  return frameCheck;
}

async function cmdRegisterShot(args) {
  if (!args.chapter || !args.shot || (!args.keyframe && !args.video)) {
    fail('Usage: register-shot --slug <slug> --chapter <n> --shot <SHOT_ID> [--keyframe <path>] [--video <path>] [--force]');
  }
  const dir = getDramaDir(args.slug);
  const chPad = padChapter(args.chapter);
  const sbPath = path.join(dir, 'storyboards', `${chPad}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);

  const sb = readJson(sbPath);
  const shot = (sb.shots || []).find((s) => s.id === args.shot);
  if (!shot) fail(`Shot not found in chapter ${args.chapter}: ${args.shot}`);
  let frameCheck = null;

  for (const flag of ['keyframe', 'video']) {
    if (args[flag] && !fs.existsSync(args[flag])) fail(`Source ${flag} file not found: ${args[flag]}`);
  }
  if (args.keyframe && args.video && fs.existsSync(`${args.video}.continuity.json`)) {
    fail('请先登记新首帧并审看整场，再登记与该首帧版本绑定的成片');
  }
  if (args.video) frameCheck = gateVideoRegistration({ dir, sb, shot, videoPath: args.video, force: args.force });

  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  const registered = {};
  const checkUrls = [];
  let speechCheck = null;

  for (const [flag, suffix, field, defaultExt] of [
    ['keyframe', 'kf', 'keyframeUrl', '.jpg'],
    ['video', 'video', 'videoUrl', '.mp4'],
  ]) {
    const src = args[flag];
    if (!src) continue;
    const ext = path.extname(src).toLowerCase() || defaultExt;
    const destName = `shot-${chPad}-${args.shot}-${suffix}${ext}`;
    const destPath = path.join(mediaDir, destName);
    fs.copyFileSync(src, destPath);
    // 成片入库：核对说的内容是否与剧本一致，并裁掉首尾没人说话的部分（原件仍留在 --video 指向的位置）
    if (flag === 'video' && shot.audioType !== 'silent' && !args['no-speech-check']) {
      speechCheck = checkAndTrimShot({ shot, src: destPath, dst: destPath, trim: !args['no-trim'] });
      shot.speechCheck = speechCheck;
      if (speechCheck.status !== 'pass') {
        console.error(`WARNING: ${shot.id} speech ${speechCheck.status}: 说出的内容与剧本不一致，建议重出。`);
      }
    }
    const url = `/files/drama/${args.slug}/media/${destName}`;
    shot[field] = url;
    registered[field] = url;
    checkUrls.push(url);
  }

  sb.updatedAt = new Date().toISOString();
  writeJson(sbPath, sb);

  const httpChecks = [];
  for (const url of checkUrls) {
    httpChecks.push(await verifyLocalHttp(url));
  }
  const proj = readJson(path.join(dir, 'project.json'));
  const chars = readJson(path.join(dir, 'characters.json'));
  const vp = await getVoicePreview({ projectDir: dir, slug: args.slug, chapterId: Number(args.chapter), project: proj, characters: chars, storyboard: sb });
  console.log(JSON.stringify({
    ok: true,
    chapterId: Number(args.chapter),
    shotId: args.shot,
    registered,
    frameCheck: frameCheck || null,
    speechCheck,
    httpChecks,
    previewSyncRequired: !vp?.upToDate,
  }, null, 2));
}

// 批量入库成片：把 flow-gen 下载到 media/flow-downloads/ 的原件（shot-<章>-<镜号>.mp4）一次入库。
// 逐镜跑 register-shot 时每条都要重新加载一次识别模型（实测约 16 秒/条），这里整批只加载一次；
// 所有门禁和识别都过了才动 media/ 和分镜，中途失败不留半截状态。
async function cmdRegisterVideos(args) {
  if (!args.chapter || !args.shots) {
    fail('Usage: register-videos --slug <slug> --chapter <n> --shots <S01-01,S01-02 | all> [--src-dir <dir>] [--no-trim] [--no-speech-check] [--force]');
  }
  const dir = getDramaDir(args.slug);
  const chPad = padChapter(args.chapter);
  const sbPath = path.join(dir, 'storyboards', `${chPad}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const sb = readJson(sbPath);
  const srcDir = path.resolve(args['src-dir'] || path.join(dir, 'media', 'flow-downloads'));
  const ids = args.shots === 'all'
    ? (sb.shots || []).filter((shot) => shot.keyframeUrl).map((shot) => shot.id)
    : [...new Set(args.shots.split(',').map((id) => id.trim()).filter(Boolean))];
  if (!ids.length) fail('No shots to register.');

  const items = ids.map((id) => {
    const shot = (sb.shots || []).find((item) => item.id === id);
    if (!shot) fail(`Shot not found in chapter ${args.chapter}: ${id}`);
    const source = path.join(srcDir, `shot-${chPad}-${id}.mp4`);
    if (!fs.existsSync(source)) fail(`Downloaded video not found for ${id}: ${source}`);
    return { shot, source, destPath: path.join(dir, 'media', `shot-${chPad}-${id}-video.mp4`), frameCheck: gateVideoRegistration({ dir, sb, shot, videoPath: source, force: args.force }) };
  });

  // 语音核对只读原件，整批一次跑完；按识别到的人声首尾决定每条的裁剪区间
  const speechItems = args['no-speech-check'] ? [] : items.filter((item) => item.shot.audioType !== 'silent');
  const results = speechItems.length
    ? runSpeechCheck(speechItems.map(({ shot, source }) => ({ id: shot.id, path: source.split(path.sep).join('/'), text: shot.dialogue, type: shot.audioType })))
    : [];
  const checkedAt = new Date().toISOString();
  speechItems.forEach((item, index) => {
    const check = results[index];
    const plan = args['no-trim'] ? { trim: false } : planSpeechTrim(check);
    item.check = check;
    item.plan = plan;
    item.shot.speechCheck = normalizeSpeechCheck({ ...check, trimmed: Boolean(plan.trim), checkedAt });
  });

  const rows = [];
  for (const item of items) {
    // 换了成片，旧的核对结论作废
    if (!speechItems.includes(item)) delete item.shot.speechCheck;
    const destName = path.basename(item.destPath);
    if (item.plan?.trim) {
      trimVideo({ src: item.source, dst: item.destPath, start: item.plan.start, end: item.plan.end, duration: item.check.duration });
    } else {
      fs.copyFileSync(item.source, item.destPath);
    }
    item.shot.videoUrl = `/files/drama/${args.slug}/media/${destName}`;
    const row = { shotId: item.shot.id, videoUrl: item.shot.videoUrl, frameCheck: item.frameCheck };
    if (speechItems.includes(item)) {
      row.speechCheck = item.shot.speechCheck;
      if (item.shot.speechCheck.status !== 'pass') {
        console.error(`WARNING: ${item.shot.id} speech ${item.shot.speechCheck.status}: 说出的内容与剧本不一致，建议重出。`);
      }
    }
    rows.push(row);
  }
  // 识别要跑一两分钟，期间分镜可能被别的会话改过：写之前重读，只把本批镜头的 videoUrl / speechCheck 合并进最新副本，不拿旧副本盖掉别人的改动
  const latest = readJson(sbPath);
  for (const item of items) {
    const target = (latest.shots || []).find((shot) => shot.id === item.shot.id);
    if (!target) fail(`Shot ${item.shot.id} is no longer in ${path.basename(sbPath)}; media files were written but the storyboard was left untouched.`);
    target.videoUrl = item.shot.videoUrl;
    if (speechItems.includes(item)) target.speechCheck = item.shot.speechCheck;
    else delete target.speechCheck;
  }
  latest.updatedAt = checkedAt;
  sb.updatedAt = checkedAt;
  if (JSON.stringify(latest) !== JSON.stringify(sb)) console.error(`NOTE: storyboard changed on disk during registration (now ${(latest.shots || []).length} shots); merged ${items.length} shots into the latest copy.`);
  writeJson(sbPath, latest);
  const httpChecks = [];
  for (const row of rows) httpChecks.push(await verifyLocalHttp(row.videoUrl));
  console.log(JSON.stringify({ ok: true, chapterId: Number(args.chapter), registered: rows.length, speechChecked: speechItems.length, rows, httpChecks }, null, 2));
}

// 语音核对：识别成片人声首尾与转写，和剧本逐字比对。默认只报告；--trim 从下载原件重新裁掉首尾无人声（可重复执行）。
async function cmdCheckSpeech(args) {
  if (!args.chapter) fail('Usage: check-speech --slug <slug> --chapter <n> [--shots S01-01,S01-02] [--trim]');
  const dir = getDramaDir(args.slug);
  const chPad = padChapter(args.chapter);
  const sbPath = path.join(dir, 'storyboards', `${chPad}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const sb = readJson(sbPath);
  const only = args.shots ? new Set(args.shots.split(',').map((s) => s.trim()).filter(Boolean)) : null;

  const items = [];
  for (const shot of sb.shots || []) {
    if (!shot.videoUrl || shot.audioType === 'silent' || (only && !only.has(shot.id))) continue;
    const registered = path.join(dir, String(shot.videoUrl).replace(/^\/files\/drama\/[^/]+\//, ''));
    if (!fs.existsSync(registered)) continue;
    // 有下载原件就从原件裁，原件不动、结果可重复；外部导入的成片没有原件，裁前先备份
    const master = path.join(dir, 'media', 'flow-downloads', `shot-${chPad}-${shot.id}.mp4`);
    const src = args.trim && fs.existsSync(master) ? master : registered;
    if (args.trim && src === registered) {
      fs.mkdirSync(path.join(dir, 'media', '.backups'), { recursive: true });
      fs.copyFileSync(registered, path.join(dir, 'media', '.backups', `shot-${chPad}-${shot.id}-video.${Date.now()}.mp4`));
    }
    items.push({ shot, src, registered });
  }
  if (!items.length) fail('No shot videos to check.');

  const results = runSpeechCheck(items.map(({ shot, src }) => ({
    id: shot.id, path: src.split(path.sep).join('/'), text: shot.dialogue, type: shot.audioType,
  })));
  const checkedAt = new Date().toISOString();
  const round = (n) => Math.round(Number(n) * 100) / 100;
  const rows = [];
  for (const [index, item] of items.entries()) {
    const check = results[index];
    const plan = args.trim ? planSpeechTrim(check) : { trim: false, reason: 'report-only' };
    if (plan.trim) trimVideo({ src: item.src, dst: item.registered, start: plan.start, end: plan.end, duration: check.duration });
    item.shot.speechCheck = normalizeSpeechCheck({ ...check, trimmed: Boolean(plan.trim), checkedAt });
    rows.push({
      id: item.shot.id,
      status: check.status,
      chars: check.expected.length,
      clipSec: round(check.duration),
      head: check.headSilence,
      speechSec: check.speechSec,
      tail: check.tailSilence,
      keptSec: plan.trim ? round(plan.end - plan.start) : round(check.duration),
      cer: check.cer,
      substitutions: check.substitutions,
      insertions: check.insertions,
      deletions: check.deletions,
      repeat: check.repeat,
      expected: check.expected,
      transcript: check.transcript,
    });
  }
  if (args.trim) {
    sb.updatedAt = checkedAt;
    writeJson(sbPath, sb);
  }

  const needsRegeneration = rows.filter((row) => row.status === 'fail').map((row) => row.id);
  const needsReview = rows.filter((row) => row.status === 'review').map((row) => row.id);
  console.log(JSON.stringify({
    ok: true,
    chapterId: Number(args.chapter),
    trim: Boolean(args.trim),
    checked: rows.length,
    totalClipSec: round(rows.reduce((sum, row) => sum + row.clipSec, 0)),
    totalKeptSec: round(rows.reduce((sum, row) => sum + row.keptSec, 0)),
    needsRegeneration,
    needsReview,
    rows,
  }, null, 2));
}

async function cmdRefreshPrompts(args) {
  if (!args.chapter) fail('Missing required --chapter');
  const dir = getDramaDir(args.slug);
  const chPad = padChapter(args.chapter);
  const sbPath = path.join(dir, 'storyboards', `${chPad}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);

  const proj = readJson(path.join(dir, 'project.json'));
  const chars = readJson(path.join(dir, 'characters.json'));
  const scenes = readJson(path.join(dir, 'scenes.json'));
  const propsPath = path.join(dir, 'props.json');
  const props = fs.existsSync(propsPath) ? readJson(propsPath) : [];
  const sb = readJson(sbPath);

  let backup = '';
  if (args['force-motion']) {
    // Forced rewrites have erased hand-written prompts before; keep the previous storyboard reachable.
    const backupDir = path.join(dir, '.backups');
    fs.mkdirSync(backupDir, { recursive: true });
    backup = path.join(backupDir, `storyboard-${chPad}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.copyFileSync(sbPath, backup);
  }

  let motionUpdated = 0;
  const over10 = [];
  const { runs, issues } = auditShotContinuity(sb, scenes);
  if (issues.length) fail(JSON.stringify(issues));
  const byShot = new Map(runs.flatMap((run) => run.shots.map((shot) => [shot.id, run])));

  for (const shot of sb.shots || []) {
    // Only machine-written prompts are refreshed; hand-authored ones survive unless --force-motion was given.
    if (args['force-motion'] || !shot.motionPrompt || isAutoMotionPrompt(shot)) {
      shot.motionPrompt = buildFlowMotionPrompt(shot, { project: proj, characters: chars, ...videoContinuityOptions(byShot.get(shot.id), shot.id) });
      shot.motionPromptAuto = true;
      motionUpdated += 1;
    }
    shot.prompt = composeShotPrompt({
      project: proj, shot, characters: chars, scenes, props, chapterId: Number(args.chapter),
      continuity: shotContinuityText(byShot.get(shot.id), shot.id, 'keyframes'),
    });
    if (shot.videoUrl && Number(shot.durationSec) > 10) over10.push(shot.id);
  }

  sb.updatedAt = new Date().toISOString();
  writeJson(sbPath, sb);
  console.log(JSON.stringify({
    ok: true,
    chapterId: Number(args.chapter),
    shotsTotal: (sb.shots || []).length,
    motionUpdated,
    over10SecShots: over10,
    ...(backup ? { backup } : {}),
  }, null, 2));
}

async function cmdContactSheet(args) {
  if (!args.chapter) fail('Missing required --chapter');
  const dir = getDramaDir(args.slug);
  const chPad = padChapter(args.chapter);
  const sbPath = path.join(dir, 'storyboards', `${chPad}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const sb = readJson(sbPath);

  const items = [];
  for (let i = 0; i < (sb.shots || []).length; i++) {
    const sh = sb.shots[i];
    if (!sh.keyframeUrl) continue;
    const rel = String(sh.keyframeUrl).replace(/^\/files\/drama\/[^/]+\//, '');
    const abs = path.join(dir, rel);
    if (!fs.existsSync(abs)) continue;
    items.push({
      idx: i + 1,
      id: sh.id,
      sceneStateId: sh.sceneStateId || '',
      abs,
    });
  }
  if (items.length === 0) fail('No generated keyframes found in this chapter to build contact sheet');

  const cols = Math.min(4, items.length);
  const rows = Math.ceil(items.length / cols);
  const cellW = 480;
  const cellH = 270;
  const outPath = args.out
    ? path.resolve(args.out)
    : path.join(dir, 'media', `contact-sheet-ch${chPad}.jpg`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });

  const ffArgs = ['-y'];
  for (const it of items) {
    ffArgs.push('-i', it.abs);
  }
  const filterParts = items.map((it, i) => {
    const label = `#${it.idx} ${it.id} (${it.sceneStateId})`.replace(/[:'\\]/g, ' ');
    return `[${i}:v]scale=${cellW}:${cellH}:force_original_aspect_ratio=decrease,pad=${cellW}:${cellH}:(ow-iw)/2:(oh-ih)/2:color=#111111,drawbox=x=0:y=0:w=${cellW}:h=28:color=black@0.65:t=fill,drawtext=text='${label}':x=10:y=7:fontsize=16:fontcolor=white[v${i}]`;
  });
  const inputsConcat = items.map((_, i) => `[v${i}]`).join('');
  filterParts.push(`${inputsConcat}xstack=inputs=${items.length}:layout=${items.map((_, i) => `${(i % cols) * cellW}_${Math.floor(i / cols) * cellH}`).join('|')}:fill=#0d0d0d[out]`);

  ffArgs.push('-filter_complex', filterParts.join(';'), '-map', '[out]', '-frames:v', '1', '-q:v', '3', outPath);
  execFileSync('ffmpeg', ffArgs, { stdio: 'pipe' });

  const url = outPath.startsWith(path.join(dir, 'media'))
    ? `/files/drama/${args.slug}/media/${path.basename(outPath)}`
    : '';
  console.log(JSON.stringify({
    ok: true,
    chapterId: Number(args.chapter),
    keyframesIncluded: items.length,
    cols,
    rows,
    outPath,
    url,
    shots: items.map((x) => ({ idx: x.idx, id: x.id, sceneStateId: x.sceneStateId })),
  }, null, 2));
}

const subcommand = process.argv[2] || '';
const { values } = parseArgs({
  args: process.argv.slice(3),
  options: {
    slug: { type: 'string' },
    chapter: { type: 'string' },
    char: { type: 'string' },
    variant: { type: 'string' },
    scene: { type: 'string' },
    state: { type: 'string' },
    shot: { type: 'string' },
    file: { type: 'string' },
    ref: { type: 'string' },
    voice: { type: 'string' },
    'voice-style': { type: 'string' },
    keyframe: { type: 'string' },
    video: { type: 'string' },
    'src-dir': { type: 'string' },
    out: { type: 'string' },
    sheet: { type: 'string' },
    'force-motion': { type: 'boolean', default: false },
    'no-trim': { type: 'boolean', default: false },
    'no-speech-check': { type: 'boolean', default: false },
    trim: { type: 'boolean', default: false },
    view: { type: 'string' },
    form: { type: 'string' },
    desc: { type: 'string' },
    prop: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    prompt: { type: 'string' },
    alias: { type: 'string' },
    shots: { type: 'string' },
    run: { type: 'string' },
    stage: { type: 'string' },
    'work-dir': { type: 'string' },
    approve: { type: 'boolean' },
    vision: { type: 'boolean', default: false },
    'timeout-sec': { type: 'string', default: '120' },
    jobs: { type: 'string' },
    remove: { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    write: { type: 'boolean', default: false },
    member: { type: 'string', multiple: true },
    name: { type: 'string' },
    // --data-root 只给测试用：指向临时的 drama 数据目录，默认是仓库的 webasset/data/drama
    'data-root': { type: 'string' },
  },
});

// 合并同一场景内已有成片的分镜为一条 mp4（media/scene-<章>-<场景>.mp4），并回写 scenes[].videoUrl
async function cmdMergeScene(args) {
  if (!args.chapter || !args.scene) fail('Usage: merge-scene --slug <slug> --chapter <n> --scene <sceneId>');
  const dir = getDramaDir(args.slug);
  const sbPath = path.join(dir, 'storyboards', `${padChapter(args.chapter)}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const sb = readJson(sbPath);
  const scene = (sb.scenes || []).find((s) => s.id === args.scene);
  if (!scene) fail(`Scene not found in chapter ${args.chapter}: ${args.scene}`);
  try {
    if (sb.continuityRuns?.length) requireSceneContinuityApproval({
      projectDir: dir, chapterId: Number(args.chapter), storyboard: sb, scenes: readJson(path.join(dir, 'scenes.json')), sceneId: args.scene,
    });
    const merged = await mergeSceneShots({ projectDir: dir, slug: args.slug, storyboard: sb, sceneId: args.scene, chapterId: Number(args.chapter) });
    scene.videoUrl = merged.videoUrl;
    scene.videoMergedAt = merged.mergedAt || '';
    sb.updatedAt = new Date().toISOString();
    writeJson(sbPath, sb);
    console.log(JSON.stringify({ ok: true, chapterId: Number(args.chapter), sceneTitle: scene.title, ...merged, file: undefined }, null, 2));
  } catch (error) {
    fail(error.message);
  }
}

// 道具登记：--prop <PROP_xx> 更新已有道具；不带 --prop 则新建（ID 取最大 PROP_nn + 1）。
// --file 复制进 media/prop-<ID>.<ext> 并写 refImageUrl；其余字段按传入覆盖。
async function cmdRegisterProp(args) {
  if (!args.name && !args.prop) {
    fail('Usage: register-prop --slug <slug> --name "<名称>" [--prop <PROP_ID>] [--category <类别>] [--desc "<说明>"] [--prompt "<出图外观>"] [--alias <a,b>] [--file <srcPath>]');
  }
  const dir = getDramaDir(args.slug);
  const propsPath = path.join(dir, 'props.json');
  const props = fs.existsSync(propsPath) ? readJson(propsPath) : [];
  let prop = args.prop ? props.find((p) => p.id === args.prop) : null;
  if (args.prop && !prop) fail(`Prop not found: ${args.prop}`);
  if (!prop) {
    let max = 0;
    for (const p of props) {
      const m = /^PROP_(\d+)$/.exec(String(p?.id || ''));
      if (m) max = Math.max(max, Number(m[1]));
    }
    prop = { id: `PROP_${String(max + 1).padStart(2, '0')}`, name: '', category: '', desc: '', aliases: [], prompt: '', refImageUrl: '', generatedAt: '' };
    props.push(prop);
  }
  if (args.name !== undefined) prop.name = String(args.name).trim();
  if (args.category !== undefined) prop.category = String(args.category).trim();
  if (args.desc !== undefined) prop.desc = String(args.desc).trim();
  if (args.prompt !== undefined) prop.prompt = String(args.prompt).trim();
  if (args.alias !== undefined) prop.aliases = String(args.alias).split(/[,，]/).map((a) => a.trim()).filter(Boolean);
  if (!prop.name) fail('Prop name is required (--name)');

  if (args.file) {
    if (!fs.existsSync(args.file)) fail(`Source image not found: ${args.file}`);
    const ext = path.extname(args.file).toLowerCase() || '.png';
    const destName = `prop-${prop.id}${ext}`;
    const mediaDir = path.join(dir, 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.copyFileSync(args.file, path.join(mediaDir, destName));
    prop.refImageUrl = `/files/drama/${args.slug}/media/${destName}`;
    prop.generatedAt = new Date().toISOString();
  }
  writeJson(propsPath, props);
  const http = prop.refImageUrl ? await verifyLocalHttp(prop.refImageUrl) : null;
  console.log(JSON.stringify({ ok: true, prop, http }, null, 2));
}

// 把道具绑到分镜（propIds），并给尚未出首帧的镜头重拼 prompt（已出首帧的保留原提示词）
async function cmdBindProp(args) {
  if (!args.chapter || !args.prop || !args.shots) fail('Usage: bind-prop --slug <slug> --chapter <n> --prop <PROP_ID> --shots <S02-01,S02-01-C2 | all> [--remove]');
  const dir = getDramaDir(args.slug);
  const sbPath = path.join(dir, 'storyboards', `${padChapter(args.chapter)}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const propsPath = path.join(dir, 'props.json');
  const props = fs.existsSync(propsPath) ? readJson(propsPath) : [];
  const prop = props.find((p) => p.id === args.prop);
  if (!prop) fail(`Prop not found: ${args.prop}`);
  const sb = readJson(sbPath);
  const targets = args.shots === 'all'
    ? sb.shots || []
    : String(args.shots).split(',').map((s) => s.trim()).filter(Boolean).map((id) => {
      const sh = (sb.shots || []).find((s) => s.id === id);
      if (!sh) fail(`Shot not found in chapter ${args.chapter}: ${id}`);
      return sh;
    });

  const proj = readJson(path.join(dir, 'project.json'));
  const chars = readJson(path.join(dir, 'characters.json'));
  const scenes = readJson(path.join(dir, 'scenes.json'));
  let bound = 0;
  let reprompted = 0;
  for (const shot of targets) {
    const ids = Array.isArray(shot.propIds) ? shot.propIds.map(String) : [];
    const idx = ids.indexOf(prop.id);
    if (args.remove) {
      if (idx >= 0) ids.splice(idx, 1);
    } else if (idx < 0) {
      ids.push(prop.id);
    }
    shot.propIds = ids;
    bound += 1;
    if (!shot.keyframeUrl) {
      shot.prompt = composeShotPrompt({ project: proj, shot, characters: chars, scenes, props, chapterId: Number(args.chapter) });
      reprompted += 1;
    }
  }
  sb.updatedAt = new Date().toISOString();
  writeJson(sbPath, sb);
  console.log(JSON.stringify({ ok: true, chapterId: Number(args.chapter), propId: prop.id, bound, reprompted, shots: targets.map((s) => s.id) }, null, 2));
}

// 纯漫画首帧审计：检查首帧缺失、白模比首帧新（STALE）、缺白模、空镜景别标注可疑；layout 仅作参考，可用 --sheet 输出并排对照图。
function cmdCheckComic(args) {
  if (!args.chapter) fail('Usage: check-comic --slug <slug> --chapter <n> [--sheet <out.jpg>] [--shots a,b]');
  const dir = getDramaDir(args.slug);
  const sbPath = path.join(dir, 'storyboards', `${padChapter(args.chapter)}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const storyboard = readJson(sbPath);
  const rows = checkChapterComic({ projectDir: dir, storyboard });
  const hasCode = (row, code) => row.issues.some((i) => i.code === code);
  for (const r of rows) {
    const codes = r.issues.map((i) => i.code);
    const label = (codes[0] || 'ok').padEnd(7);
    const score = r.layout === null ? 'n/a' : r.layout.toFixed(3);
    const detail = r.issues.length ? `  ${r.issues.map((i) => `${i.code}:${i.message}`).join('; ')}` : '';
    console.log(`${label} #${String(r.index).padStart(2, '0')} ${r.shotId.padEnd(10)} layout=${score}${detail}`);
  }
  const missing = rows.filter((r) => hasCode(r, 'MISSING')).map((r) => ({ index: r.index, shotId: r.shotId }));
  const stale = rows.filter((r) => hasCode(r, 'STALE')).map((r) => ({ index: r.index, shotId: r.shotId }));
  const type = rows.filter((r) => hasCode(r, 'TYPE')).map((r) => ({ index: r.index, shotId: r.shotId }));
  const noWhiteModel = rows.filter((r) => hasCode(r, 'NOWM')).map((r) => ({ index: r.index, shotId: r.shotId }));
  const layoutScores = rows.filter((r) => r.layout !== null).map((r) => ({
    index: r.index,
    shotId: r.shotId,
    score: Number(r.layout.toFixed(3)),
  }));
  let pairSheets;
  if (args.sheet) {
    const shotIds = args.shots ? args.shots.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
    pairSheets = renderComicPairSheet({ projectDir: dir, storyboard, out: args.sheet, shotIds });
    for (const file of pairSheets) console.log(`SHEET   ${file}`);
  }
  console.log(JSON.stringify({
    ok: missing.length === 0 && stale.length === 0,
    chapterId: Number(args.chapter),
    checked: rows.length,
    missing,
    stale,
    type,
    noWhiteModel,
    layoutScores,
    ...(pairSheets ? { pairSheets } : {}),
  }, null, 2));
  if (missing.length || stale.length) process.exit(1);
}

// 全章首帧对照：允许用通过首帧检查的原件核实成片头部裁剪。
async function cmdCheckFrames(args) {
  if (!args.chapter) fail('Usage: check-frames --slug <slug> --chapter <n>');
  const dir = getDramaDir(args.slug);
  const sbPath = path.join(dir, 'storyboards', `${padChapter(args.chapter)}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const rows = checkChapterStartFrames({ projectDir: dir, storyboard: readJson(sbPath), chapterId: Number(args.chapter) });
  const wrong = rows.filter((r) => !r.matched);
  const stale = rows.filter((r) => r.stale);
  for (const r of rows) {
    const label = !r.matched ? 'WRONG  ' : r.stale ? 'STALE  ' : r.verifiedTrimStart ? 'TRIMMED' : 'ok     ';
    const rank = r.matched ? '' : `  <- ${r.rank === 0 ? 'no keyframe' : `rank ${r.rank}`}`;
    const source = r.matchingDownload ? '  (download matches, review before registering)' : '';
    const trim = r.verifiedTrimStart ? `  (download verified at +${r.verifiedTrimStart}s)` : '';
    console.log(`${label} ${r.shotId.padEnd(10)} own=${r.own.toFixed(3)} best=${r.best.id}:${r.best.score.toFixed(3)}${rank}${source}${trim}`);
  }
  // 观感告警（LOOK）：相邻同场景状态镜头的中心区域曝光/色温跳变，只是提示人工看一眼，不影响退出码。
  const look = checkChapterLook({ projectDir: dir, storyboard: readJson(sbPath) }).filter((r) => r.flagged);
  for (const r of look) {
    console.log(`LOOK ${r.from} -> ${r.to}  centre x${r.centreRatio.toFixed(2)}  warm ${r.warmShift >= 0 ? '+' : ''}${r.warmShift.toFixed(2)}  (lighting/look jump, review)`);
  }
  // WRONG 和 STALE 是图像对照告警，旧版首帧和真正挂错图都需要回看素材。
  console.log(JSON.stringify({
    ok: wrong.length === 0 && stale.length === 0,
    chapterId: Number(args.chapter),
    checked: rows.length,
    wrong: wrong.map((r) => ({ shotId: r.shotId, best: r.best.id, own: Number(r.own.toFixed(3)) })),
    stale: stale.map((r) => ({ shotId: r.shotId, own: Number(r.own.toFixed(3)) })),
    verifiedTrims: rows.filter((r) => r.verifiedTrimStart).map((r) => ({ shotId: r.shotId, start: r.verifiedTrimStart })),
    matchingDownloads: rows.filter((r) => r.matchingDownload).map((r) => r.shotId),
    lookJumps: look.map((r) => ({ from: r.from, to: r.to, centreRatio: Number(r.centreRatio.toFixed(2)), warmShift: Number(r.warmShift.toFixed(2)) })),
  }, null, 2));
  if (wrong.length || stale.length) process.exit(1);
}

// 事件规划审计：一次性事件被相邻镜头重演（REPEAT）、事件声跟着整场音效复制（SFX）、起始状态写成了正在发生的事件（START）、
// 人物镜的画面描述缺体态 / 手 / 视线 / 表情（THIN）。只是词表候选，给人复核用，不影响退出码。
function cmdCheckEvents(args) {
  if (!args.chapter) fail('Usage: check-events --slug <slug> --chapter <n>');
  const dir = getDramaDir(args.slug);
  const sbPath = path.join(dir, 'storyboards', `${padChapter(args.chapter)}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const { repeats, eventSfx, startEvents, thinVisuals, needsReview } = auditEventPlan(readJson(sbPath));
  for (const r of repeats) {
    console.log(`REPEAT ${r.from} -> ${r.to}  ${r.key}  (${r.where === 'after-end' ? 'event already finished, played again' : 'event active in both shots'})`);
  }
  for (const r of eventSfx) console.log(`SFX    ${r.from} -> ${r.to}  "${r.sfx}"  (event sound copied to consecutive shot)`);
  for (const r of startEvents) console.log(`START  ${r.shotId.padEnd(10)} ${r.keys.join(',')}  (visual describes an in-progress event, review)`);
  for (const r of thinVisuals) console.log(`THIN   ${r.shotId.padEnd(10)} ${r.missing.join(',')}  (visual missing pose/hands/gaze/face detail, ${r.chars} chars)`);
  console.log(JSON.stringify({ ok: true, chapterId: Number(args.chapter), repeats, eventSfx, startEvents, thinVisuals, needsReview }, null, 2));
}

// 景别规则审计：检查标准 8 档景别合法性、shotType 与 visual 冲突、景别与身体部位越界、多人特写、空镜特写、连续同景别单调与整章配比。
function cmdCheckFraming(args) {
  if (!args.chapter) fail('Usage: check-framing --slug <slug> --chapter <n>');
  const dir = getDramaDir(args.slug);
  const sbPath = path.join(dir, 'storyboards', `${padChapter(args.chapter)}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const result = auditShotFraming(readJson(sbPath));
  for (const r of result.invalidShotTypes) {
    console.log(`INVALID ${r.shotId.padEnd(10)} shotType=${r.shotType}${r.suggested ? ` -> 建议改为「${r.suggested}」` : ''}`);
  }
  for (const r of result.visualMismatches) {
    console.log(`MISMATCH ${r.shotId.padEnd(9)} ${r.reason}`);
  }
  for (const r of result.bodyRangeConflicts) {
    console.log(`RANGE   ${r.shotId.padEnd(10)} ${r.reason}`);
  }
  for (const r of result.crowdCloseUps) {
    console.log(`CROWD   ${r.shotId.padEnd(10)} ${r.reason}`);
  }
  for (const r of result.emptyCloseUps) {
    console.log(`EMPTY   ${r.shotId.padEnd(10)} ${r.reason}`);
  }
  for (const r of result.monotonousRuns) {
    console.log(`MONO    ${r.sceneId.padEnd(10)} 连续 ${r.shotIds.length} 镜同为「${r.shotType}」: ${r.shotIds.join(', ')}`);
  }
  for (const r of result.povMismatches) {
    console.log(`POV     ${r.shotId.padEnd(10)} ${r.reason}`);
  }
  for (const r of result.povAdvisories) {
    console.log(`POV-TIP ${r.shotId.padEnd(10)} ${r.reason}`);
  }
  for (const w of result.pov.warnings) {
    console.log(`POV-BAL ${w}`);
  }
  for (const r of result.cliffJumps) {
    console.log(`JUMP    ${r.from} -> ${r.to}  ${r.fromType} -> ${r.toType} (跨 ${r.jump} 档，复核是否有反转/冲击意图)`);
  }
  for (const w of result.distribution.balanceWarnings) {
    console.log(`BALANCE ${w}`);
  }
  console.log(JSON.stringify({ ok: result.issueCount === 0, chapterId: Number(args.chapter), ...result }, null, 2));
}

function cmdContinuity(args, review) {
  if (!args.chapter) fail('Missing required --chapter');
  if (args.stage && !['keyframes', 'video'].includes(args.stage)) fail('--stage 必须是 keyframes 或 video');
  if ((review && !args.stage) || (args.approve && (!review || !args.run))) fail('审看须指定 --stage，确认通过时还须指定 --run');
  if (args['work-dir'] && args.stage !== 'keyframes') fail('--work-dir 仅用于审看暂存首帧');
  const projectDir = getDramaDir(args.slug);
  const storyboard = readJson(path.join(projectDir, 'storyboards', `${padChapter(args.chapter)}.json`));
  const scenes = readJson(path.join(projectDir, 'scenes.json'));
  const { runs, issues } = auditShotContinuity(storyboard, scenes, { requirePlans: !args.run });
  const selected = runs.filter((run) => !args.run || run.firstShotId === args.run);
  if (!selected.length || selected.some((run) => !run.plan)) fail('所选连续场缺少计划，请先完成分镜规划');
  if (issues.length) {
    console.log(JSON.stringify({ ok: false, issues }, null, 2));
    process.exitCode = 1;
    return;
  }
  try {
    const reports = args.stage ? selected.map((run) => (review ? reviewSceneContinuity : requireContinuityApproval)({
      projectDir, chapterId: Number(args.chapter), run, stage: args.stage, approve: args.approve,
      workDir: args['work-dir'] ? path.resolve(args['work-dir']) : undefined,
    })) : [];
    console.log(JSON.stringify({ ok: true, runs: selected.length, shots: selected.reduce((sum, run) => sum + run.shots.length, 0), reports }, null, 2));
  } catch (error) {
    fail(error.message);
  }
}

async function resolveCodexCli() {
  const exe = process.platform === 'win32' ? ['codex.cmd', 'codex.exe'] : ['codex'];
  const candidates = [];
  if (process.env.CODEX_CLI_PATH?.trim()) candidates.push(process.env.CODEX_CLI_PATH.trim());
  for (const d of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const name of exe) candidates.push(path.join(d, name));
  }
  for (const c of new Set(candidates)) {
    if (!fs.existsSync(c) || !fs.statSync(c).isFile()) continue;
    if (c.toLowerCase().endsWith('.cmd')) {
      const js = path.join(path.dirname(c), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (fs.existsSync(js)) return { command: process.execPath, prefix: [js] };
      continue;
    }
    return { command: c, prefix: [] };
  }
  fail('Codex CLI unavailable for --vision keyframe review.');
}

// 做好图之后的逐镜质量审查：白模/首帧对比图 + layout 构图吻合度 + 邻镜曝光色温跳变 + 可选 --vision 多模态解剖/多手/错物自动审查
async function cmdReviewKeyframes(args) {
  if (!args.chapter) fail('Usage: review-keyframes --slug <slug> --chapter <n> [--shots S01-01,S01-06] [--sheet <out.jpg>] [--vision]');
  const dir = getDramaDir(args.slug);
  const sbPath = path.join(dir, 'storyboards', `${padChapter(args.chapter)}.json`);
  if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);
  const storyboard = readJson(sbPath);
  const only = args.shots ? new Set(args.shots.split(',').map((s) => s.trim()).filter(Boolean)) : null;
  const comicRows = checkChapterComic({ projectDir: dir, storyboard }).filter((r) => !only || only.has(r.shotId));
  const lookRows = checkChapterLook({ projectDir: dir, storyboard }).filter((r) => r.flagged && (!only || only.has(r.from) || only.has(r.to)));
  const pairSheets = args.sheet
    ? renderComicPairSheet({ projectDir: dir, storyboard, out: args.sheet, shotIds: only ? [...only] : undefined })
    : [];

  const toFile = (u) => (typeof u === 'string' && u.startsWith(`/files/drama/${args.slug}/`) ? path.join(dir, u.slice(`/files/drama/${args.slug}/`.length)) : '');
  const visionResults = [];
  if (args.vision) {
    const { command, prefix } = await resolveCodexCli();
    const timeoutMs = Math.max(30, Number(args['timeout-sec'] || 120)) * 1000;
    for (const r of comicRows) {
      const sh = (storyboard.shots || []).find((s) => s.id === r.shotId);
      const kf = toFile(sh?.keyframeUrl);
      const wm = toFile(sh?.whiteModelUrl);
      if (!kf || !fs.existsSync(kf)) continue;
      const imgs = [wm, kf].filter((f) => f && fs.existsSync(f));
      const prompt = [
        `你是影视漫剧质检员，只负责只读审核图片。共传入${imgs.length}张图：${wm ? '第1张是3D白模，第2张是对应生成的电影首帧' : '第1张是生成的电影首帧'}。`,
        `本镜画面要求：${sh.visual || ''}`,
        `请严格逐项检查最终首帧是否存在以下缺陷：`,
        `1) extraLimbs: 任何角色是否长出多于2条手臂、多于2只手（例如出现第3只手）、或明显畸形多余肢体？`,
        `2) strayObjects: 是否出现剧本禁止或未提及的多余物品（如多余油灯/蜡烛/文字水印）？`,
        `3) edgeStub: 画面边缘是否有莫名其妙的半截残肢或无头脚尖？`,
        `4) poseMismatch: 人物站卧/手部动作/道具摆放/相机机位是否与白模及要求明显冲突？`,
        `只输出一行合法 JSON（不要 markdown 代码块）：{"pass":true|false,"extraLimbs":false,"strayObjects":false,"edgeStub":false,"poseMismatch":false,"issue":"若pass为false一句话指出问题"}`,
      ].join('\n');
      try {
        const out = execFileSync(command, [
          ...prefix, 'exec', '-s', 'read-only', '--skip-git-repo-check',
          ...imgs.flatMap((f) => ['-i', f]),
          '-',
        ], { encoding: 'utf8', input: prompt, timeout: timeoutMs, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 8 * 1024 * 1024 });
        const jsonLine = out.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{') && l.trim().endsWith('}'));
        const parsed = jsonLine ? JSON.parse(jsonLine.trim()) : { pass: false, issue: 'Codex vision returned unparseable output' };
        visionResults.push({ shotId: r.shotId, ...parsed });
      } catch (err) {
        visionResults.push({ shotId: r.shotId, pass: false, issue: lastLines(err.stderr || err.message, 2) });
      }
    }
  }

  const flagged = visionResults.filter((v) => !v.pass);
  const stale = comicRows.filter((r) => r.issues.some((i) => i.code === 'STALE' || i.code === 'MISSING'));
  const report = {
    ok: flagged.length === 0 && stale.length === 0,
    chapterId: Number(args.chapter),
    checked: comicRows.length,
    staleOrMissing: stale.map((r) => ({ shotId: r.shotId, issues: r.issues })),
    lookJumps: lookRows.map((r) => ({ from: r.from, to: r.to, centreRatio: Number(r.centreRatio.toFixed(2)), warmShift: Number(r.warmShift.toFixed(2)) })),
    ...(args.vision ? { visionReviewed: visionResults.length, visionFlagged: flagged, visionResults } : {}),
    ...(pairSheets.length ? { pairSheets } : {}),
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}

if (subcommand === 'audit') await cmdAudit(values);
else if (subcommand === 'check-voices') await cmdCheckVoices(values);
else if (subcommand === 'view-prompt') await cmdViewPrompt(values);
else if (subcommand === 'register-char') await cmdRegisterChar(values);
else if (subcommand === 'register-scene') await cmdRegisterScene(values);
else if (subcommand === 'register-shot') await cmdRegisterShot(values);
else if (subcommand === 'register-videos') await cmdRegisterVideos(values);
else if (subcommand === 'register-prop') await cmdRegisterProp(values);
else if (subcommand === 'bind-prop') await cmdBindProp(values);
else if (subcommand === 'merge-scene') await cmdMergeScene(values);
else if (subcommand === 'check-speech') await cmdCheckSpeech(values);
else if (subcommand === 'refresh-prompts') await cmdRefreshPrompts(values);
else if (subcommand === 'contact-sheet') await cmdContactSheet(values);
else if (subcommand === 'check-frames') await cmdCheckFrames(values);
else if (subcommand === 'check-comic') cmdCheckComic(values);
else if (subcommand === 'review-keyframes') await cmdReviewKeyframes(values);
else if (subcommand === 'check-events') cmdCheckEvents(values);
else if (subcommand === 'check-framing') cmdCheckFraming(values);
else if (subcommand === 'check-continuity') cmdContinuity(values, false);
else if (subcommand === 'review-continuity') cmdContinuity(values, true);
else fail(`Unknown subcommand "${subcommand}". Expected: audit | check-voices | check-frames | check-comic | check-events | check-framing | check-continuity | review-continuity | view-prompt | register-char | register-scene | register-shot | register-videos | register-prop | bind-prop | merge-scene | check-speech | refresh-prompts | contact-sheet`);
