#!/usr/bin/env node
// 用 CDP 接管已登录 Google Flow 的 Chrome，按分镜逐镜上传首帧 + motionPrompt 生成视频并下载校验（只用首帧，不挂尾帧）。
// 先跑 --dry-run 核对载荷；--attach-check 只上传首帧并做芯片像素比对后清空（不计费）；--recover 不提交，只从画廊找回已生成的本镜成片；
// 去掉这些开关才会点击计费的「开始生成」（每镜只点一次，不重试）。
// 提交前把提示栏芯片与本地首帧逐像素比对，下载后把成片第 0 帧与本章全部首帧排序，两道门禁都过了才算数。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { MAX_SHOT_SECONDS, estimateSpeechSeconds, planFlowShot, spokenCharCount } from '../../../../webasset/lib/drama-shot-timing.mjs';
import { verifyShotVideo } from '../../../../webasset/lib/drama-video-media.mjs';
import { STALE_MATCH, checkShotStartFrame, extractGray, keyframeVectors, pearson } from '../../../../webasset/lib/drama-kf-match.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
// 本次运行上传到 Flow 选图器的首帧文件名（见 uploadFrame）。
const uploadedThisRun = new Set();
// 本章首帧灰度向量缓存（按文件 mtime 失效），供下载后的首帧对照复用。
const kfCache = new Map();
// 芯片缩略图与本地首帧的相关系数下限（128×72 灰度；同一张图实测 >0.9，不同镜头 <0.6）。
const CHIP_MIN_MATCH = 0.7;
// 每轮轮询悬停渲染的画廊卡片数（宽屏双列瀑布流下新片不一定排第一张）。
const GALLERY_SCAN_CARDS = 8;
// 首帧上传完成并出缩略图的最长等待（慢网下一张 1–2 MB 的 PNG 实测要传 30–60 秒）。
const UPLOAD_READY_MS = 120000;
// 选完文件这么久列表里连「正在上传」都没出现，说明这次上传没发出去，重传
const UPLOAD_APPEAR_MS = 20000;
// 点「添加到提示」后等弹层关闭的最长时间（右侧大图没加载完时点击没反应）。
const ADD_TO_PROMPT_MS = 60000;
// 等另一个 flow-gen 释放 Flow 标签页的最长时间。
const FLOW_LOCK_WAIT_MS = 90 * 60 * 1000;
// 并发中撞到 Flow 失败卡后，等其余在跑镜头出片的安全上限（每次提交只会多一张卡：成片或失败卡，凑齐就能提前结束）
const SURVIVOR_WAIT_MS = 5 * 60 * 1000;

function fail(msg) {
  console.error(JSON.stringify({ ok: false, error: msg }, null, 2));
  process.exit(1);
}

const T0 = Date.now();
// 事件流每行一个 JSON，t = 脚本启动以来的秒数，用来量提交 / 出片 / 下载各环节的耗时
const emit = (payload) => console.log(JSON.stringify({ t: Math.round((Date.now() - T0) / 1000), ...payload }));

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    slug: { type: 'string' },
    chapter: { type: 'string' },
    shots: { type: 'string' },
    'out-dir': { type: 'string' },
    'cdp-url': { type: 'string', default: 'http://127.0.0.1:9222' },
    'project-url': { type: 'string' },
    'timeout-sec': { type: 'string', default: '240' },
    inflight: { type: 'string', default: '1' },
    'dry-run': { type: 'boolean', default: false },
    'attach-check': { type: 'boolean', default: false },
    recover: { type: 'boolean', default: false },
  },
});

if (!values.slug || !values.chapter || !values.shots) {
  fail('Usage: node flow-gen.mjs --slug <slug> --chapter <n> --shots S01-01,S01-01B,S01-02 [--out-dir <dir>] [--cdp-url http://127.0.0.1:9222] [--project-url <url>] [--timeout-sec 240] [--inflight 1] [--dry-run | --attach-check | --recover]');
}

const chPad = String(values.chapter).padStart(3, '0');
const dramaDir = path.join(REPO_ROOT, 'webasset', 'data', 'drama', values.slug);
const sbPath = path.join(dramaDir, 'storyboards', `${chPad}.json`);
if (!fs.existsSync(sbPath)) fail(`Storyboard not found: ${sbPath}`);

const sb = JSON.parse(fs.readFileSync(sbPath, 'utf8'));
const shotIds = values.shots.split(',').map((s) => s.trim()).filter(Boolean);
const outDir = path.resolve(values['out-dir'] || path.join(dramaDir, 'media', 'flow-downloads'));

const jobs = [...new Set(shotIds)].map((id) => {
  const shot = (sb.shots || []).find((s) => s.id === id);
  if (!shot) fail(`Shot not found: ${id}`);
  if (!shot.keyframeUrl) fail(`Shot ${id} has no keyframeUrl`);
  const relKf = shot.keyframeUrl.replace(/^\/files\/drama\/[^/]+\//, '');
  const kfPath = path.join(dramaDir, relKf);
  if (!fs.existsSync(kfPath)) fail(`Keyframe file missing for ${id}: ${kfPath}`);
  let targetSec;
  try {
    targetSec = planFlowShot(shot);
  } catch (error) {
    fail(error.message);
  }
  return {
    id,
    shot,
    targetSec,
    kfPath,
    motionPrompt: String(shot.motionPrompt).trim(),
    outPath: path.join(outDir, `shot-${chPad}-${id}.mp4`),
  };
});

// 脚本锁死的 Flow 设置；真跑时胶囊文字不是这个组合就直接报错，不会提交。
const FLOW_SETTINGS = '视频 · 帧 · 16:9 · 360p · x1';
// 点数只有「360p · 6 秒 · x1 = 6 点」一个实测点，其余秒数按约 1 点/秒外推，以 Flow 设置面板为准。
const CREDITS_NOTE = 'estimatedCredits 按约 1 点/秒外推（仅 360p·6秒·x1=6 点为实测），以 Flow 设置面板「生成将消耗 N 个点数」为准。';

if (values['dry-run']) {
  // speech：字数 → 纯说话时长估算；targetSec 是向 Flow 申请的生成时长（含安全余量），入库时会裁到实际人声
  const round2 = (n) => Math.round(n * 100) / 100;
  console.log(JSON.stringify({ ok: true, settings: FLOW_SETTINGS, creditsNote: CREDITS_NOTE, inflight: Math.max(1, Math.min(4, Math.round(Number(values.inflight) || 1))), jobs: jobs.map(({ id, targetSec, kfPath, motionPrompt, shot }) => ({
    id, targetSec, estimatedCredits: targetSec, kfPath, motionPrompt,
    speech: { chars: spokenCharCount(shot.dialogue), estimatedSec: round2(estimateSpeechSeconds(shot.dialogue, shot.audioType)) },
  })) }, null, 2));
  process.exit(0);
}

const require = createRequire(path.join(REPO_ROOT, 'package.json'));
const { chromium } = require('playwright-core');
fs.mkdirSync(outDir, { recursive: true });

async function dismissOverlays(page) {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  const backdrop = page.locator('.cdk-overlay-backdrop').first();
  if (await backdrop.isVisible().catch(() => false)) {
    await backdrop.click({ force: true });
    await page.waitForTimeout(250);
  }
}

async function ensureFixedSettings(page, targetSec = 8) {
  await dismissOverlays(page);
  await page.locator('[role="textbox"]').click();
  await page.waitForTimeout(300);

  const settingsBtn = page.locator('button[aria-label="设置触发器"]');
  await settingsBtn.click();
  await page.waitForTimeout(450);

  // Strict fixed settings: 视频 -> 帧 -> 16:9 -> 360p -> 时长(sec) -> x1
  const clickToggle = async (regex) => {
    const btn = page.locator('.cdk-overlay-pane button').filter({ hasText: regex }).first();
    await btn.waitFor({ state: 'visible', timeout: 5000 });
    const checked = await btn.getAttribute('aria-checked');
    const selected = await btn.getAttribute('aria-selected');
    if (checked !== 'true' && selected !== 'true') {
      await btn.click();
      await page.waitForTimeout(250);
    }
  };

  await clickToggle(/videocam\s*视频|^视频$/);
  await clickToggle(/crop_free\s*帧|^帧$/);
  await clickToggle(/16:9/);
  await clickToggle(/^360p/);
  await clickToggle(/^x1$/);

  if (!Number.isInteger(targetSec) || targetSec < 3 || targetSec > MAX_SHOT_SECONDS) {
    throw new Error(`Invalid Flow shot duration: ${targetSec}`);
  }
  const sec = targetSec;
  const sliderVal = sec - 3;
  const slider = page.locator('.cdk-overlay-pane input[type="range"]').first();
  await slider.waitFor({ state: 'visible', timeout: 5000 });
  await slider.fill(String(sliderVal));
  await page.waitForTimeout(250);

  // Verify popover shows the exact target seconds; fallback to arrow keys if needed
  let popoverText = await page.locator('.cdk-overlay-pane').first().innerText();
  if (!popoverText.includes(`${sec} 秒`)) {
    await slider.focus();
    const cur = Number(await slider.inputValue());
    const diff = sliderVal - cur;
    const key = diff > 0 ? 'ArrowRight' : 'ArrowLeft';
    for (let i = 0; i < Math.abs(diff); i++) {
      await page.keyboard.press(key);
      await page.waitForTimeout(100);
    }
    await page.waitForTimeout(200);
  }

  const pillText = (await settingsBtn.innerText()).replace(/\s+/g, ' ').trim();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);

  if (!pillText.includes('视频') || !pillText.includes('360p') || !pillText.includes('x1') || !pillText.includes(`${sec} 秒`)) {
    throw new Error(`Failed to lock fixed Flow settings (want ${sec} 秒, 360p, x1), current pill: "${pillText}"`);
  }
  return pillText;
}

async function getStartFrameSlotInfo(page) {
  return await page.evaluate(() => {
    const tb = document.querySelector('[role="textbox"]');
    let bar = tb;
    for (let i = 0; i < 6 && bar?.parentElement; i++) bar = bar.parentElement;
    if (!bar) return { hasStartImg: false, hasCancelBtn: false };
    const imgs = [...bar.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 20 && (i.classList.contains('chip-image') || !i.closest('button')));
    const cancelBtns = [...bar.querySelectorAll('button')].filter((b) => (b.innerText || '').trim() === 'cancel');
    return { hasStartImg: imgs.length > 0, hasCancelBtn: cancelBtns.length > 0 };
  });
}

async function clearAttachedStartFrame(page) {
  const tb = page.locator('[role="textbox"]').first();
  await tb.click();
  await page.waitForTimeout(300);
  // 先用「清除提示」一键清空文字与附件；没有该按钮时再逐个点提示栏内的帧芯片 cancel。
  // 芯片按提示栏容器定位（输入框文本为多行时整条栏会上移，固定视口 y 范围会漏掉），
  // 且只认文本为 cancel 的按钮，不会误中输入框自己的 close。
  const clearBtn = page.locator('button[aria-label="清除提示"]').first();
  if (await clearBtn.isVisible().catch(() => false)) {
    await clearBtn.click({ force: true }).catch(() => {});
    await page.waitForTimeout(300);
  }
  for (let i = 0; i < 3; i++) {
    const coords = await page.evaluate(() => {
      const tb = document.querySelector('[role="textbox"]');
      let bar = tb;
      for (let k = 0; k < 6 && bar?.parentElement; k++) bar = bar.parentElement;
      if (!bar) return null;
      for (const b of bar.querySelectorAll('button')) {
        if ((b.innerText || '').trim() !== 'cancel') continue;
        const r = b.getBoundingClientRect();
        if (r.width > 0) return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }
      return null;
    });
    if (!coords) break;
    await page.mouse.click(coords.x, coords.y);
    await page.waitForTimeout(300);
  }
}

// 首帧挂「开始」帧槽（kfPath 是首帧文件）；只用首帧生成，不挂尾帧。
async function uploadFrame(page, kfPath) {
  await dismissOverlays(page);
  await page.locator('[role="textbox"]').click();
  await page.waitForTimeout(500);
  await clearAttachedStartFrame(page);
  // Fail closed: a leftover chip (e.g. the previous shot's keyframe) would silently become the start frame.
  const slotBefore = await getStartFrameSlotInfo(page);
  if (slotBefore.hasStartImg || slotBefore.hasCancelBtn) {
    throw new Error('Prompt bar still has an attached start frame after clearing; aborted before upload');
  }

  const fileName = path.basename(kfPath);
  const startBtn = page.locator('button').filter({ hasText: '开始' }).filter({ hasNotText: '生成' }).first();
  if (!(await startBtn.isVisible().catch(() => false))) {
    await page.locator('[role="textbox"]').click({ force: true });
    await page.waitForTimeout(600);
  }
  await startBtn.waitFor({ state: 'visible', timeout: 8000 });
  await startBtn.click({ force: true });
  await page.waitForTimeout(500);

  const picker = page.locator('.cdk-overlay-pane').filter({ hasText: '选择画面图像' }).first();
  await picker.waitFor({ state: 'visible', timeout: 8000 });

  // Always upload in this process unless the same file was already uploaded earlier in this run.
  // Never reuse a same-named item from earlier runs: a re-generated keyframe keeps its file name,
  // so the picker's old item may hold stale pixels (S03-02 on 2026-12-01 used the wrong frame this way).
  // 本次调用新上传的文件：传完也不出缩略图（实测 5/5），所以传完立刻重开一次，不用等够 stale 阈值
  const freshUpload = !uploadedThisRun.has(fileName);
  if (freshUpload) {
    const uploadBtn = picker.locator('button').filter({ hasText: /上传媒体/ }).first();
    await uploadBtn.waitFor({ state: 'visible', timeout: 8000 });
    const [fileChooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 10000 }),
      uploadBtn.click(),
    ]);
    await fileChooser.setFiles(kfPath);
  }

  // 素材列表是「最新在前」的虚拟滚动列表：同名条目可能还留着旧版（重出首帧后文件名不变），所以只认最前面那条。
  // 上传中的条目文字是「正在上传 <文件名>」、没有缩略图，传完才变成文件名 + 缩略图；文件名里可能被插入零宽字符，比对前去掉。
  const namedItem = () => page.evaluate((name) => {
    const pane = [...document.querySelectorAll('.cdk-overlay-pane')].find((p) => (p.innerText || '').includes('选择画面图像'));
    if (!pane) return null;
    const clean = (text) => String(text || '').replace(/[\u200b-\u200d\ufeff\u00ad]/g, '');
    const items = [...pane.querySelectorAll('button.asset-item')].filter((button) => clean(button.innerText).includes(name));
    const item = items[0];
    if (!item) return { found: false, sameName: 0 };
    const img = item.querySelector('img');
    const bigImg = [...pane.querySelectorAll('img')].find((candidate) => candidate.getBoundingClientRect().width > 120);
    const rect = item.getBoundingClientRect();
    return {
      found: true,
      sameName: items.length,
      uploading: /正在上传|uploading/i.test(clean(item.innerText)),
      selected: item.getAttribute('aria-selected') === 'true',
      thumbLoaded: Boolean(img && img.complete && img.naturalWidth > 0),
      thumb: img ? (img.currentSrc || img.src || '') : '',
      big: bigImg ? (bigImg.currentSrc || bigImg.src || '') : '',
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
    };
  }, fileName).catch(() => null);

  const openPicker = async () => {
    const slotBtn = page.locator('button').filter({ hasText: '开始' }).filter({ hasNotText: '生成' }).first();
    await slotBtn.waitFor({ state: 'visible', timeout: 8000 });
    await slotBtn.click({ force: true });
    await picker.waitFor({ state: 'visible', timeout: 8000 });
  };

  // 弹层一打开默认选中的就是最近一张、而且「添加到提示」已经可点；上传没完成就往下走会把那张默认图挂上去
  // （2026-12-01 S02-01B 因此挂上了 S04-02-C2，被芯片像素比对拦下）。慢网下一张图要传 30–60 秒，这里等到它传完并有缩略图。
  // 传完了却不出缩略图时，关掉弹层再打开才会刷新（实测新条目会一直停在「image <文件名>」没有缩略图）；
  // 刚选完文件弹层可能瞬间重绘，连续几秒看不到也按重开处理，上传在后台不受影响。
  const readyBy = () => Date.now() + UPLOAD_READY_MS;
  let deadline = readyBy();
  let item = null;
  let uploadedAt = 0;
  let closedAt = 0;
  let reopenedAt = 0;
  let uploadStartedAt = Date.now();
  let uploadRetries = 0;
  while (Date.now() < deadline) {
    item = await namedItem();
    if (item?.found && !item.uploading && item.thumbLoaded) break;
    const visible = await picker.isVisible().catch(() => false);
    if (!visible && !closedAt) closedAt = Date.now();
    if (visible) closedAt = 0;
    if (item?.found && !item.uploading && !uploadedAt) uploadedAt = Date.now();
    const stale = uploadedAt && (freshUpload || Date.now() - uploadedAt > 6000);
    const gone = closedAt && Date.now() - closedAt > 3000;
    if ((stale || gone) && Date.now() - reopenedAt > 10000) {
      await dismissOverlays(page);
      await openPicker();
      reopenedAt = Date.now();
      closedAt = 0;
      emit({ event: 'picker_reopened', fileName, reason: gone ? 'closed' : 'no-thumbnail' });
    }
    // 选完文件 20 秒列表里连「正在上传」都没出现：这次上传没发出去（2026-12-01 S03-03B-C2 有一帧等了 120 秒也没出现）。
    // 重传会让同名条目多一条，但内容相同，取最新那条即可；慢网下首次上传只是慢时也只多传一份同样的文件。
    if (!item?.found && Date.now() - uploadStartedAt > UPLOAD_APPEAR_MS && uploadRetries < 2) {
      if (!(await picker.isVisible().catch(() => false))) {
        await dismissOverlays(page);
        await openPicker();
        closedAt = 0;
      }
      const uploadBtn = picker.locator('button').filter({ hasText: /上传媒体/ }).first();
      await uploadBtn.waitFor({ state: 'visible', timeout: 8000 });
      const [fileChooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 10000 }),
        uploadBtn.click(),
      ]);
      await fileChooser.setFiles(kfPath);
      uploadStartedAt = Date.now();
      uploadRetries += 1;
      deadline = readyBy();
      emit({ event: 'upload_retried', fileName, attempt: uploadRetries + 1 });
    }
    await page.waitForTimeout(1000);
  }
  if (!item?.found) throw new Error(`Uploaded item for ${fileName} never appeared in the picker`);
  if (item.uploading || !item.thumbLoaded) throw new Error(`Upload of ${fileName} did not finish in time (uploading=${item.uploading}, thumbnail=${item.thumbLoaded})`);
  uploadedThisRun.add(fileName);
  emit({ event: 'start_frame_uploaded', fileName, sameName: item.sameName });

  // 点中这一条，并确认选中的是它：条目自己 aria-selected，或右侧大图就是它的缩略图（弹层一打开默认选中最近一张，
  // 刚上传的正好是它）。刚上传的条目有时点不中（资源还没登记完），点几次不行就关掉弹层重开再试。
  // 弹层刚重开的一瞬间可能还读不到（namedItem 返回 null），这时沿用上一次读到的坐标。
  let previewSrc = '';
  let ready = false;
  for (let attempt = 0; attempt < 12 && !ready; attempt++) {
    if (attempt === 4 || attempt === 8) {
      await dismissOverlays(page);
      await openPicker();
      emit({ event: 'picker_reopened', fileName, reason: 'not-selectable' });
      await page.waitForTimeout(800);
      item = null;
    }
    if (!item?.found) item = (await namedItem()) ?? item;
    if (!item?.found) { await page.waitForTimeout(800); continue; }
    await page.mouse.click(item.x, item.y);
    await page.waitForTimeout(800);
    item = (await namedItem()) ?? item;
    ready = Boolean(item.found && (item.selected || (item.thumb && item.big && sameMediaUrl(item.big, item.thumb))));
    if (ready) previewSrc = item.big || item.thumb;
  }
  if (!ready) throw new Error(`Could not select the uploaded item for ${fileName} in the picker`);
  // 点「添加到提示」：右侧大图没加载完时点了没反应（慢网下要等几秒到几十秒），所以每 1.5 秒重点一次，直到弹层关闭
  const addBy = Date.now() + ADD_TO_PROMPT_MS;
  while (Date.now() < addBy && await picker.isVisible().catch(() => false)) {
    const target = await page.evaluate(() => {
      const pane = [...document.querySelectorAll('.cdk-overlay-pane')].find((p) => (p.innerText || '').includes('选择画面图像'));
      const button = pane && [...pane.querySelectorAll('button')].find((b) => /添加到提示/.test(b.innerText || ''));
      if (!button || button.disabled) return null;
      const rect = button.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }).catch(() => null);
    if (target) await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(1500);
  }
  if (await picker.isVisible().catch(() => false)) throw new Error(`Timed out closing picker via 添加到提示 for ${fileName}`);
  await page.waitForTimeout(800);
  const slot = await page.evaluate(() => {
    const tb = document.querySelector('[role="textbox"]');
    let bar = tb;
    for (let i = 0; i < 6 && bar?.parentElement; i++) bar = bar.parentElement;
    if (!bar) return { ok: false, txt: '', chipSrcs: [] };
    const txt = (bar.innerText || '').replace(/\s+/g, ' ').trim();
    const imgs = [...bar.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 20 && (i.classList.contains('chip-image') || !i.closest('button')));
    const hasCancel = [...bar.querySelectorAll('button')].some((b) => (b.innerText || '').trim() === 'cancel');
    return { ok: imgs.length > 0 || hasCancel || !txt.startsWith('开始 '), txt, chipSrcs: imgs.map((i) => i.currentSrc || i.src || '') };
  });
  if (!slot.ok) {
    throw new Error(`Start frame did not attach to prompt bar for ${fileName} (bar: ${slot.txt})`);
  }
  // The attached chip must be the image just selected in the picker (same media URL), not some other chip.
  if (previewSrc && !slot.chipSrcs.some((src) => sameMediaUrl(src, previewSrc))) {
    throw new Error(`Attached start frame for ${fileName} does not match the picker selection (chip: ${slot.chipSrcs.join(' | ') || 'none'}; picker: ${previewSrc}); aborted before submit`);
  }
  // 强校验：弹层大图常不渲染，拿不到 previewSrc 时 URL 比对是空的；这里直接把芯片缩略图的像素与本地首帧文件比对。
  const chipScore = await chipMatchScore(page, kfPath);
  if (chipScore.score < CHIP_MIN_MATCH) {
    throw new Error(`Attached start frame for ${fileName} does not look like the local keyframe (pixel match ${chipScore.score.toFixed(3)} via ${chipScore.source}, min ${CHIP_MIN_MATCH}); aborted before submit`);
  }
  emit({ event: 'start_frame_attached', fileName, pixelMatch: Number(chipScore.score.toFixed(3)), chipSource: chipScore.source, urlVerified: Boolean(previewSrc), chipSrcs: slot.chipSrcs.length });
  await dismissOverlays(page);
}

// 提示栏里每个芯片 <img> 的 128×72 灰度向量：在页面内画到 canvas 读取；跨域图会污染 canvas（SecurityError），标记 tainted 交给下载兜底。
async function readChipGrays(page) {
  return await page.evaluate(() => {
    const tb = document.querySelector('[role="textbox"]');
    let bar = tb;
    for (let i = 0; i < 6 && bar?.parentElement; i++) bar = bar.parentElement;
    if (!bar) return [];
    const imgs = [...bar.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 20 && (i.classList.contains('chip-image') || !i.closest('button')));
    return imgs.map((img) => {
      const src = img.currentSrc || img.src || '';
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 128;
        canvas.height = 72;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 128, 72);
        const data = ctx.getImageData(0, 0, 128, 72).data;
        const gray = new Array(data.length / 4);
        for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
        return { src, gray, tainted: false };
      } catch {
        return { src, gray: null, tainted: true };
      }
    });
  });
}

// 芯片缩略图与本地首帧的最高相关系数（取提示栏所有芯片，防上一镜的芯片没清干净）。
async function chipMatchScore(page, kfPath) {
  const chips = await readChipGrays(page);
  if (!chips.length) throw new Error('No frame chip image found in the prompt bar after attach');
  const kfPx = extractGray(kfPath);
  let best = { score: -1, source: 'none' };
  for (const chip of chips) {
    let px = chip.gray;
    let source = 'canvas';
    if (!px) {
      // 用浏览器上下文（带登录态）直接下载该 URL，再走 ffmpeg 取灰度。
      const res = await page.context().request.get(chip.src);
      if (!res.ok()) continue;
      const tmp = path.join(os.tmpdir(), `flow-chip-${process.pid}-${Date.now()}.img`);
      fs.writeFileSync(tmp, await res.body());
      try {
        px = extractGray(tmp);
      } finally {
        fs.unlinkSync(tmp);
      }
      source = 'download';
    }
    const score = pearson(px, kfPx);
    if (score > best.score) best = { score, source };
  }
  return best;
}

// googleusercontent media URLs carry size params after '='; compare the media path only.
function sameMediaUrl(a, b) {
  const key = (u) => String(u || '').split('=')[0];
  return Boolean(key(a)) && key(a) === key(b);
}

async function getVideoSources(page) {
  return await page.evaluate(() => {
    return [...document.querySelectorAll('video')]
      .map((v) => ({
        src: v.currentSrc || v.src || '',
        rect: v.getBoundingClientRect(),
      }))
      .filter((x) => x.src);
  });
}

async function fillPromptAndSubmitOnce(page, promptText) {
  const tb = page.locator('[role="textbox"]').first();
  await tb.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.waitForTimeout(150);
  // Insert text quickly via fill or type
  await tb.fill(promptText);
  await page.waitForTimeout(400);

  const submitBtn = page.locator('button[aria-label="开始生成"]').first();
  await submitBtn.waitFor({ state: 'visible', timeout: 5000 });
  const isDisabled = await submitBtn.isDisabled();
  if (isDisabled) {
    throw new Error('Submit button (开始生成) is still disabled after attaching start frame and filling prompt');
  }
  // BILLING ACTION: Click strictly ONCE
  await submitBtn.click();
}

// 画廊卡片：未渲染时是 img[alt="生成的视频缩略图"]，渲染后 img 被替换成 <video>（img 从 DOM 消失），所以同时找 img 和 video。
// 宽屏（视口 ≥ 2 列）下画廊是双列瀑布流，新成片不一定排左上角（2026-12-01 一条 6 秒新片落在左列第 2 行），
// 所以按 DOM 顺序取前几张，不再假设「首位即最新」。返回 [{ x, y, w, h, src }]，src 仅在该卡片已渲染出 <video> 时非空。
async function galleryCards(page, limit = GALLERY_SCAN_CARDS) {
  return await page.evaluate((n) => {
    const cards = [];
    for (const el of document.querySelectorAll('img[alt="生成的视频缩略图"], video')) {
      const r = el.getBoundingClientRect();
      if (r.width < 50 || r.height < 50 || r.y < 0 || r.y > innerHeight * 0.75) continue;
      cards.push({ x: r.x, y: r.y, w: r.width, h: r.height, src: el.tagName === 'VIDEO' ? (el.currentSrc || el.src || '') : '' });
      if (cards.length >= n) break;
    }
    return cards;
  }, limit).catch(() => []);
}

// 窗口被遮挡时画廊不会自动懒加载 <video>：逐张悬停前几张卡片强制渲染，并来回抖动 4px 保证触发 mouseenter。
async function renderGalleryCards(page, jitter = 0) {
  for (const card of await galleryCards(page)) {
    if (card.src) continue;
    await page.mouse.move(card.x + card.w / 2 + jitter, card.y + card.h / 2 + jitter, { steps: 2 }).catch(() => {});
    await page.waitForTimeout(250);
  }
  return await galleryCards(page);
}

// 等本镜成片并返回 { src }。按内容认领：没见过的 src 先下载抽帧，首帧对得上本镜首帧才算（acceptCandidate 返回 true）；
// 对不上的（旧片这时才渲染出来、瀑布流里的别的卡片）记入 seen 继续等。
async function waitForNewVideoSrc(page, { seen, timeoutMs, baselineErrorCount = 0, acceptCandidate }) {
  const deadline = Date.now() + timeoutMs;
  let tick = 0;
  while (Date.now() < deadline) {
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    // 生成失败时 Flow 会在画廊里放一张错误卡（如「音频生成失败」），立刻中止而不是等到超时。
    // 同一镜重试失败的文案与上次完全相同，所以按错误卡总数是否增加来判断，不能按文案比对。
    const flowError = await page.evaluate(() => {
      const tiles = [...document.querySelectorAll('flow-error-tile')];
      const first = tiles.find((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 50 && r.y >= 0 && r.y < innerHeight;
      });
      return first ? { count: tiles.length, text: (first.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 120) } : null;
    }).catch(() => null);
    if (flowError && flowError.count > baselineErrorCount) throw new Error(`Flow 生成失败：${flowError.text}`);
    for (const card of await renderGalleryCards(page, tick % 2 ? 4 : 0)) {
      if (!card.src || seen.has(card.src)) continue;
      seen.add(card.src);
      if (await acceptCandidate(card.src)) {
        await page.waitForTimeout(2500);
        return { src: card.src };
      }
    }
    await page.waitForTimeout(3000);
    tick += 1;
  }
  throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s waiting for the generated video to appear in the gallery`);
}
// 提交前画廊里的错误卡数量（基线），用于判断"本次生成是否失败"
async function snapshotFlowErrors(page) {
  return await page.evaluate(() => document.querySelectorAll('flow-error-tile').length).catch(() => 0);
}

async function downloadVideoBySrc(page, videoSrc, outPath) {
  const res = await page.context().request.get(videoSrc);
  if (!res.ok()) {
    throw new Error(`HTTP ${res.status()} fetching video ${videoSrc}`);
  }
  const buf = await res.body();
  if (buf.length < 10000 || !buf.subarray(0, 64).toString('latin1').includes('ftyp')) {
    throw new Error(`Downloaded buffer invalid MP4 (${buf.length} bytes)`);
  }
  fs.writeFileSync(outPath, buf);
  return buf.length;
}

// 同一个 Flow 标签页同一时间只能有一个自动化在操作：两个会话同时跑会互相关弹层、抢提示栏
// （2026-12-01 两个会话各跑一个 flow-gen，上传被对方关掉、画廊混进对方的成片）。按 CDP 地址建锁文件，
// 后来者等持锁进程退出再开始；持锁进程已不在（崩溃 / 被杀）就把锁当过期接管。
const acquireFlowTabLock = async () => {
  const lockPath = path.join(os.tmpdir(), `hgame-flow-gen-${String(values['cdp-url']).replace(/\W+/g, '_')}.lock`);
  const alive = (pid) => {
    try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
  };
  const deadline = Date.now() + FLOW_LOCK_WAIT_MS;
  let announced = 0;
  while (Date.now() < deadline) {
    let holder = null;
    try {
      fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, since: new Date().toISOString() }), { encoding: 'utf8', flag: 'wx' });
      process.on('exit', () => {
        try {
          if (JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid === process.pid) fs.unlinkSync(lockPath);
        } catch { /* lock already removed */ }
      });
      return;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try { holder = JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid; } catch { holder = null; }
    }
    if (!holder || holder === process.pid || !alive(holder)) {
      // 没有持有者或持有者已退出：清掉过期锁再抢
      try { fs.unlinkSync(lockPath); } catch { /* someone else removed it first */ }
      continue;
    }
    if (Date.now() - announced > 30000) { emit({ event: 'waiting_for_lock', holderPid: holder }); announced = Date.now(); }
    await new Promise((resolve) => { setTimeout(resolve, 3000); });
  }
  fail(`Another flow-gen (pid ${holder}) has held the Flow tab for longer than ${Math.round(FLOW_LOCK_WAIT_MS / 60000)} minutes; not starting a second automation on the same tab.`);
};

const main = async () => {
  await acquireFlowTabLock();
  const browser = await chromium.connectOverCDP(values['cdp-url']);
  const pages = browser.contexts().flatMap((c) => c.pages());
  let flowPage = pages.find((p) => p.url().includes('flow.google.com/project/'));
  if (!flowPage) flowPage = pages.find((p) => p.url().includes('flow.google.com'));
  if (!flowPage) fail('No flow.google.com tab found in CDP Chrome');

  if (values['project-url'] && !flowPage.url().includes(values['project-url'])) {
    await flowPage.goto(values['project-url'], { waitUntil: 'domcontentloaded' });
    await flowPage.waitForTimeout(2000);
  }
  await flowPage.bringToFront();

  const timeoutMs = (Number(values['timeout-sec']) || 240) * 1000;
  const results = [];

  // --attach-check：只演练「上传首帧 → 芯片像素比对 → 清空提示栏」，不提交、不计费。
  if (values['attach-check']) {
    for (const job of jobs) {
      await uploadFrame(flowPage, job.kfPath);
      await clearAttachedStartFrame(flowPage);
      const after = await getStartFrameSlotInfo(flowPage);
      if (after.hasStartImg || after.hasCancelBtn) throw new Error(`Prompt bar still holds an attached frame after clearing ${job.id}`);
    }
    console.log(JSON.stringify({ ok: true, attachCheck: jobs.length }, null, 2));
    await browser.close();
    return;
  }

  // --inflight N：同时挂 N 条在 Flow 里生成。默认 1 就是原来的「提交 → 等出片 → 下载」严格串行；
  // 调到 2–3 时提交下一镜不用等上一镜出片（设时长 + 传首帧约半分钟，正好叠在生成等待里）。
  const inflight = Math.max(1, Math.min(4, Math.round(Number(values.inflight) || 1)));
  const pending = [];
  const failed = [];
  const round3 = (value) => Number(value.toFixed(3));

  // 某镜没出片（Flow 内容策略误判等，失败会退款；上传没发出去；超时）：记为失败并继续跑后面的镜头，不让一条拦住整批
  const giveUp = (entry, reason) => {
    const at = pending.indexOf(entry);
    if (at >= 0) pending.splice(at, 1);
    failed.push({ shotId: entry.job.id, error: reason });
    results.push({ shotId: entry.job.id, ok: false, error: reason });
    emit({ event: 'shot_failed', shotId: entry.job.id, reason: reason.slice(0, 160) });
  };

  // 认领成功：校验时长 / 音轨后换成正式文件名，记入结果并移出待收队列
  const settle = (entry, src, candPath, bytes, claimedDuring = '') => {
    let media;
    try {
      media = verifyShotVideo(candPath, entry.job.shot);
    } catch (error) {
      fs.unlinkSync(candPath);
      throw error;
    }
    fs.renameSync(candPath, entry.job.outPath);
    const summary = {
      shotId: entry.job.id, src, outPath: entry.job.outPath, bytes, ...media,
      startFrameMatch: round3(entry.frameCheck.own), startFrameRank: entry.frameCheck.rank,
      ...(claimedDuring ? { claimedDuring } : {}),
    };
    emit({ event: 'shot_downloaded', ...summary });
    const { src: _src, ...result } = summary;
    results.push(result);
    pending.splice(pending.indexOf(entry), 1);
  };

  // 候选成片先下到 .cand：首帧对得上本镜首帧才认领（换成正式文件名），对不上的删掉继续等；
  // 首帧对上了但时长/音轨不达标，说明本镜成片本身有问题，直接抛错。
  const acceptFor = (entry, candidates = pending) => async (src) => {
    const candPath = `${entry.job.outPath}.cand`;
    const candBytes = await downloadVideoBySrc(flowPage, src, candPath);
    // 认领条件是 check.ok：排序第一且相似度 ≥ 0.75。只看排序会把画廊里这一镜的旧版成片（旧首帧已不在本章）当成新片认领。
    const check = checkShotStartFrame({ projectDir: dramaDir, storyboard: sb, shotId: entry.job.id, videoPath: candPath, cache: kfCache });
    // 流水线下后提交的镜头可能先出片：首帧更像另一条待收镜头就记到它名下，别当废片丢掉再重下
    const other = !check.ok && candidates.find((item) => item !== entry && item.job.id === check.best.id);
    if (other) {
      const otherPath = `${other.job.outPath}.cand`;
      fs.renameSync(candPath, otherPath);
      const otherCheck = checkShotStartFrame({ projectDir: dramaDir, storyboard: sb, shotId: other.job.id, videoPath: otherPath, cache: kfCache });
      if (otherCheck.ok) {
        other.frameCheck = otherCheck;
        settle(other, src, otherPath, candBytes, entry.job.id);
        return false;
      }
      fs.renameSync(otherPath, candPath);
    }
    if (!check.ok) {
      fs.unlinkSync(candPath);
      emit({ event: 'candidate_skipped', shotId: entry.job.id, bytes: candBytes, best: check.best.id, bestScore: round3(check.best.score), own: round3(check.own) });
      return false;
    }
    entry.frameCheck = check;
    settle(entry, src, candPath, candBytes);
    return true;
  };

  const collect = async (entry) => {
    await waitForNewVideoSrc(flowPage, { seen: entry.seen, timeoutMs, baselineErrorCount: entry.baselineErrorCount, acceptCandidate: acceptFor(entry) });
  };

  // Flow 的失败卡（内容策略误判、音频生成失败等）不写是哪条提示的。每次提交只会在画廊里多一张卡——成片或失败卡——
  // 所以并发下按排除法：等「已认领的成片 + 新增的失败卡」凑齐在跑条数，认领到的是出片的，剩下的就是被拒的那几镜。
  const claimSurvivors = async (reason) => {
    const waiting = [...pending];
    const seen = new Set((await getVideoSources(flowPage)).map((video) => video.src));
    const errorsAtFailure = await snapshotFlowErrors(flowPage);
    const deadline = Date.now() + SURVIVOR_WAIT_MS;
    const open = () => waiting.filter((item) => pending.includes(item));
    for (let tick = 0; open().length && Date.now() < deadline; tick++) {
      for (const card of await renderGalleryCards(flowPage, tick % 2 ? 4 : 0)) {
        if (!card.src || seen.has(card.src)) continue;
        seen.add(card.src);
        const stillOpen = open();
        // 只下这一次：对不上第一条时，首帧更像其余哪条待收镜头就记到它名下
        if (stillOpen.length) await acceptFor(stillOpen[0], stillOpen)(card.src);
      }
      const settled = waiting.length - open().length;
      if (settled + (await snapshotFlowErrors(flowPage)) - errorsAtFailure >= waiting.length) break;
      await flowPage.waitForTimeout(3000);
    }
    for (const item of open()) giveUp(item, reason);
  };

  // 收最早提交的那条；出问题时（Flow 拒了某镜、超时、成片不达标）不整批中止，认领已出片的、记下没出片的，继续后面的镜头
  const collectOrClaim = async () => {
    try {
      await collect(pending[0]);
    } catch (error) {
      emit({ event: 'flow_failure', inFlight: pending.map((item) => item.job.id), reason: error.message.slice(0, 160) });
      await claimSurvivors(error.message);
    }
  };

  for (const job of jobs) {
    emit({ event: 'shot_start', shotId: job.id, targetSec: job.targetSec, kfPath: job.kfPath, recover: values.recover });
    if (values.recover) {
      emit({ event: 'recover_start', shotId: job.id });
      // --recover 时新片可能已经渲染在画廊里，所以不预置 seen，全靠内容认领。
      const entry = { job, seen: new Set(), baselineErrorCount: await snapshotFlowErrors(flowPage) };
      pending.push(entry);
      // 找不到（没出片 / 被拒）只记这一镜失败，继续找回后面的
      try {
        await collect(entry);
      } catch (error) {
        giveUp(entry, error.message);
      }
      continue;
    }
    // 两张首帧像到分不出（相关系数 ≥ STALE_MATCH，即成片第 0 帧能被认成任一镜的程度）时不能同时挂在生成里，
    // 否则下载后按首帧认领会认串；这种镜头退回串行，先把在跑的收掉再提交。
    if (inflight > 1 && pending.length) {
      const vectors = keyframeVectors(dramaDir, sb, kfCache);
      const mine = vectors.get(job.id);
      const lookAlike = mine && pending.some((item) => {
        const theirs = vectors.get(item.job.id);
        return theirs && pearson(mine, theirs) >= STALE_MATCH;
      });
      if (lookAlike) {
        emit({ event: 'inflight_reduced', shotId: job.id, reason: 'keyframe too similar to a shot still generating', waitFor: pending.map((item) => item.job.id) });
        while (pending.length) await collectOrClaim();
      }
    }
    let pill;
    try {
      pill = await ensureFixedSettings(flowPage, job.targetSec);
      await uploadFrame(flowPage, job.kfPath);
    } catch (error) {
      // 设时长 / 传帧没成（上传没发出去、弹层异常）只废这一镜：关掉弹层、清掉提示栏，继续下一镜
      await dismissOverlays(flowPage);
      await clearAttachedStartFrame(flowPage).catch(() => {});
      giveUp({ job }, `frame upload failed: ${error.message}`);
      continue;
    }
    emit({ event: 'shot_prompt_preview', shotId: job.id, pill, prompt: job.motionPrompt });
    // 已渲染的旧片记入 seen；错误卡数量作为「本次生成是否失败」的基线。
    const seen = new Set((await getVideoSources(flowPage)).map((video) => video.src));
    const baselineErrorCount = await snapshotFlowErrors(flowPage);
    const entry = { job, seen, baselineErrorCount };
    pending.push(entry);
    await fillPromptAndSubmitOnce(flowPage, job.motionPrompt);
    emit({ event: 'shot_submitted', shotId: job.id });
    // 挂到并发上限就开始收最早提交的那条；剩下的等全部提交完再依次收
    if (pending.length >= inflight) await collectOrClaim();
  }
  while (pending.length) await collectOrClaim();
  console.log(JSON.stringify({ ok: failed.length === 0, inflight, failed: failed.map((item) => item.shotId), results }, null, 2));
  await browser.close();
  if (failed.length) process.exitCode = 2;
};

main().catch((err) => {
  console.error(JSON.stringify({ ok: false, error: String(err?.stack || err) }, null, 2));
  process.exit(1);
});
