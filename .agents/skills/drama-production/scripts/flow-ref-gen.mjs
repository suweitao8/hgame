// 参考图模式出片：第 1 张素材是本镜首帧，后面依次挂角色定妆图（--props 再挂道具图），提示词写清每张图的用途，再接本镜 motionPrompt。
// 用法：node flow-ref-gen.mjs --slug <slug> --chapter <n> --shots S01-01,S01-01B [--out-dir <dir>] [--props] [--no-char-refs S02-01,S02-01B] [--only-chars S03-01B=CHAR_04;S03-01B-C2=CHAR_28,CHAR_29] [--gap <sec>] [--retry-wait <sec>] [--skip-blocked] [--restore-only] [--project-url <url>] [--dry-run]
//   --no-char-refs 列出的镜头不挂角色定妆图（画面里看不见人的车外镜 / 空镜），只挂首帧。
//   --gap 两次提交的最小间隔（默认 60 秒；提交太密会被 Flow 整段拦下，用户 2026-12-01 判断是频率太高，宁慢勿密）。
//   --retry-wait 被拦后隔多久重做一次（默认 90 秒，0 = 不重做）。--skip-blocked：连拦的镜头记为失败、继续后面的镜头；连着两镜都被拦就整批停手。
//   串行：一次只提交一镜，认领「提交后新出现的第一条成片」；每张素材上传后都与本地文件做像素比对，挂错就撤掉重试。
//   --dry-run 只走到「设好素材模式、挂好素材、填好提示词」为止，不点生成。出完把页面恢复成「帧 · Omni 1.2 Flash · 360p」。
//   素材只用普通图片：不要用 Flow「角色」库里的角色当素材。Flow 的「异常活动」拦截原因不明（有过整段连拦），连着几镜都拦就停手、把标签页还给用户，别硬闯。
//   --restore-only 中途停掉后只恢复页面、清空提示栏，不出片。认领成片前核对时长和第 0 帧，画廊里懒加载出来的旧片不算。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { planFlowShot } from '../../../../webasset/lib/drama-shot-timing.mjs';
import { extractGray, pearson } from '../../../../webasset/lib/drama-kf-match.mjs';
import { auditShotContinuity, videoContinuityOptions } from '../../../../webasset/lib/drama-shot-continuity.mjs';
import { continuityFileHash, requireContinuityApproval } from '../../../../webasset/lib/drama-continuity-review.mjs';
import { buildFlowMotionPrompt, isAutoMotionPrompt } from '../../../../webasset/lib/drama-server.mjs';

const CHIP_MIN_MATCH = 0.7; // 芯片缩略图与本地文件的相关系数下限（与 flow-gen 一致）
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
const arg = (name, fallback = '') => { const at = process.argv.indexOf(`--${name}`); return at >= 0 ? process.argv[at + 1] : fallback; };
const projectUrl = arg('project-url');
const slug = arg('slug');
const chapter = arg('chapter');
const shotIds = arg('shots').split(',').map((item) => item.trim()).filter(Boolean);
const withProps = process.argv.includes('--props');
// 画面里看不见人的镜头（车外镜、空镜、怪物镜）不挂角色定妆图：提示词里一提角色，模型就容易让人出现在画面里
const noCharRefs = new Set(arg('no-char-refs').split(',').map((item) => item.trim()).filter(Boolean));
// --only-chars S03-01B=CHAR_04,S03-01B-C2=CHAR_28,CHAR_29：镜头绑定了很多角色、画面里只看得见几个时，只挂看得见的定妆图（素材越多越容易被 Flow 丢掉）
const onlyChars = new Map(arg('only-chars').split(';').map((item) => item.trim()).filter(Boolean).map((item) => {
  const [shotId, ids] = item.split('=');
  return [shotId, new Set(String(ids || '').split(',').map((id) => id.trim()).filter(Boolean))];
}));
const dryRun = process.argv.includes('--dry-run');
const restoreOnly = process.argv.includes('--restore-only');
// 两次提交之间的最小间隔（秒，默认 60）。提交太密会被 Flow 以「异常活动」整段拦下（2026-12-01 上午出了 13 条后连拦 10 次），用户判断是频率太高
const minGapSec = Number(arg('gap')) || 60;
// 被拦后隔多久重做一次（秒，默认 90）；0 = 不重做，直接按失败处理
const retryWaitArg = arg('retry-wait');
const retryWaitSec = retryWaitArg === '' ? 90 : Number(retryWaitArg);
// 某镜连拦两次后记为失败、继续出后面的镜头
const skipBlocked = process.argv.includes('--skip-blocked');
let lastSubmitAt = 0;
const dir = path.join(REPO_ROOT, 'webasset', 'data', 'drama', slug);
const chPad = String(chapter).padStart(3, '0');
const outDir = path.resolve(arg('out-dir') || path.join(dir, 'media', 'flow-downloads'));
if (!slug || !chapter || !shotIds.length) {
  console.error('Usage: node flow-ref-gen.mjs --slug <slug> --chapter <n> --shots S01-01,S01-01B [--out-dir <dir>] [--props] [--project-url <url>] [--dry-run]');
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

const sb = JSON.parse(fs.readFileSync(`${dir}/storyboards/${chPad}.json`, 'utf8'));
const characters = JSON.parse(fs.readFileSync(`${dir}/characters.json`, 'utf8'));
const charList = Array.isArray(characters) ? characters : (characters.characters || characters.items || []);
const project = JSON.parse(fs.readFileSync(path.join(dir, 'project.json'), 'utf8'));
const sceneList = JSON.parse(fs.readFileSync(path.join(dir, 'scenes.json'), 'utf8'));
const { runs, issues } = auditShotContinuity(sb, sceneList);
const runByShot = new Map(runs.flatMap((run) => run.shots.map((shot) => [shot.id, run])));
const approvalOptions = (run) => ({ projectDir: dir, chapterId: Number(chapter), run, stage: 'keyframes' });
const approvedRuns = new Map();
if (!restoreOnly) {
  if (issues.length) throw new Error(issues.map((item) => `${item.from}→${item.to}: ${item.message}`).join('\n'));
  const selectedRuns = new Set(shotIds.map((id) => {
    const run = runByShot.get(id);
    if (!run) throw new Error(`shot ${id} not found`);
    return run;
  }));
  if (!dryRun) for (const run of selectedRuns) {
    if (run.plan) approvedRuns.set(run.firstShotId, requireContinuityApproval(approvalOptions(run)).fingerprint);
    else if (sb.continuityRuns?.length) throw new Error(`${run.firstShotId}: 缺少连续场计划`);
  }
}
const localFile = (url) => path.join(dir, String(url || '').replace(/^\/files\/drama\/[^/]+\//, ''));
const sheetOf = (binding) => {
  const ch = charList.find((item) => item.id === binding.characterId);
  const variant = (ch?.variants || []).find((item) => item.id === binding.variantId) || ch?.variants?.[0];
  const url = variant?.sixViewUrl || variant?.refImageUrl || '';
  return url ? { name: ch?.name || binding.characterId, file: localFile(url), url } : null;
};
const propOf = (propId) => {
  const file = path.join(dir, 'media', `prop-${propId}.png`);
  const props = JSON.parse(fs.readFileSync(`${dir}/props.json`, 'utf8'));
  const list = Array.isArray(props) ? props : (props.props || props.items || []);
  return fs.existsSync(file) ? { name: list.find((item) => item.id === propId)?.name || propId, file } : null;
};
const genderWord = (binding) => (/女儿|女孩|女子|妇人|妻|母|娘|姬|仙子|女/.test(sheetOf(binding)?.name || '') ? 'her' : 'his');

// 与 flow-gen.mjs 共用同一把 Flow 标签页锁；持有者已退出就接管
const lockPath = path.join(os.tmpdir(), 'hgame-flow-gen-http___127_0_0_1_9222.lock');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
for (const deadline = Date.now() + 10 * 60000; ; ) {
  try {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, since: new Date().toISOString() }), { flag: 'wx' });
    break;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let holder = null;
    try { holder = JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid; } catch { holder = null; }
    if (!holder || !alive(holder)) { try { fs.unlinkSync(lockPath); } catch { /* removed */ } continue; }
    if (Date.now() > deadline) throw new Error(`Flow tab locked by pid ${holder}`);
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}
const releaseLock = () => { try { if (JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid === process.pid) fs.unlinkSync(lockPath); } catch { /* gone */ } };
process.on('exit', releaseLock);
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { releaseLock(); process.exit(130); });

const T0 = Date.now();
const log = (...parts) => console.log(`${String(Math.round((Date.now() - T0) / 1000)).padStart(4)}s`, ...parts);
const cleanText = (text) => String(text || '').replace(/\s+/g, ' ').trim();

const require = createRequire(path.join(REPO_ROOT, 'package.json'));
const { chromium } = require('playwright-core');
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('flow.google.com/project/'));
if (!page) { console.error('no flow.google.com/project tab; open one first'); process.exit(1); }
if (projectUrl && !page.url().includes(projectUrl)) { await page.goto(projectUrl, { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(2500); }
await page.bringToFront();

const dismissOverlays = async () => {
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  const backdrop = page.locator('.cdk-overlay-backdrop').first();
  if (await backdrop.isVisible().catch(() => false)) { await backdrop.click({ force: true }); await page.waitForTimeout(250); }
};
const barInfo = () => page.evaluate(() => {
  const clean = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const tb = document.querySelector('[role="textbox"]');
  let bar = tb;
  for (let k = 0; k < 7 && bar?.parentElement; k++) { bar = bar.parentElement; if ([...bar.querySelectorAll('button')].length >= 3) break; }
  const imgs = [...bar.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 20 && (i.classList.contains('chip-image') || !i.closest('button')));
  const buttons = [...bar.querySelectorAll('button')].map((b) => `${clean(b.innerText) || b.getAttribute('aria-label') || '(icon)'}`).filter((t) => t !== '(icon)');
  return { chips: imgs.map((i) => i.currentSrc || i.src || ''), buttons, text: clean(bar.innerText).slice(0, 200) };
});
const clearBar = async () => {
  await dismissOverlays();
  const clearBtn = page.locator('button[aria-label="清除提示"]').first();
  if (await clearBtn.isVisible().catch(() => false)) { await clearBtn.click({ force: true }).catch(() => {}); await page.waitForTimeout(400); }
  const tb = page.locator('[role="textbox"]').first();
  await tb.click().catch(() => {});
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  for (let i = 0; i < 8; i++) {
    const target = await page.evaluate(() => {
      const tb = document.querySelector('[role="textbox"]');
      let bar = tb;
      for (let k = 0; k < 7 && bar?.parentElement; k++) { bar = bar.parentElement; if ([...bar.querySelectorAll('button')].length >= 3) break; }
      if (!bar) return null;
      // 只认提示栏里芯片上的小叉 / 「移除」按钮，别碰别的
      const b = [...bar.querySelectorAll('button')].find((x) => (x.innerText || '').trim() === 'cancel' || /^(移除|删除|close)$/.test(x.getAttribute('aria-label') || ''));
      if (!b || b.getBoundingClientRect().width === 0) return null;
      const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    if (!target) break;
    await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(300);
  }
  const info = await barInfo();
  if (info.chips.length) throw new Error(`prompt bar still holds ${info.chips.length} chip(s) after clearing`);
};

const settingsBtn = () => page.locator('button[aria-label="设置触发器"]').first();
const openSettings = async () => {
  await dismissOverlays();
  await page.locator('[role="textbox"]').click().catch(() => {});
  await page.waitForTimeout(300);
  await settingsBtn().click();
  await page.locator('.cdk-overlay-pane [role="radio"]').first().waitFor({ state: 'visible', timeout: 10000 });
};
const toggle = async (regex) => {
  const btn = page.locator('.cdk-overlay-pane button[role="radio"]').filter({ hasText: regex }).first();
  await btn.waitFor({ state: 'visible', timeout: 6000 });
  if ((await btn.getAttribute('aria-checked')) !== 'true') { await btn.click(); await page.waitForTimeout(450); }
};
// 设置：视频 → 模型 → 输入方式 → 画幅 → 分辨率 → 时长 → x1；返回面板上的点数与实际时长
const ensureVideoSettings = async ({ wantModel = 'Omni 1.2 Flash', wantMode = '素材', wantResolution = '360p', seconds = 8 }) => {
  await openSettings();
  await toggle(/videocam\s*视频|^视频$/);
  await page.waitForTimeout(500);
  if (!(await page.locator('.cdk-overlay-pane [role="radio"]').first().isVisible().catch(() => false))) await openSettings();
  const modelBtn = page.locator('.cdk-overlay-pane button').filter({ hasText: /Flash|Veo|Omni/i }).first();
  const currentModel = cleanText(await modelBtn.innerText()).replace(/\s*arrow_drop_down$/, '');
  if (!currentModel.startsWith(wantModel)) {
    await modelBtn.click();
    await page.waitForTimeout(900);
    await page.locator('.cdk-overlay-pane button').filter({ hasText: new RegExp(wantModel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).last().click();
    await page.waitForTimeout(1500);
    await openSettings();
    await toggle(/videocam\s*视频|^视频$/);
  }
  await toggle(wantMode === '素材' ? /素材/ : /crop_free\s*帧|^帧$/);
  await toggle(/16:9/);
  const available = await page.locator('.cdk-overlay-pane button[role="radio"]').filter({ hasText: /^\s*\d+p/ }).allInnerTexts();
  const resolution = available.some((text) => text.includes(wantResolution)) ? wantResolution : (available[0] || '').trim().split(/\s/)[0];
  if (resolution) await toggle(new RegExp(`^${resolution}`));
  await toggle(/^x1$/);
  const slider = page.locator('.cdk-overlay-pane input[type="range"]').first();
  await slider.waitFor({ state: 'visible', timeout: 6000 });
  const max = Number(await slider.getAttribute('max')) || 12;
  const duration = Math.min(seconds, max + 3);
  await slider.fill(String(duration - 3));
  await page.waitForTimeout(300);
  const paneText = cleanText(await page.locator('.cdk-overlay-pane').first().innerText());
  if (!paneText.includes(`${duration} 秒`)) throw new Error(`duration not applied: ${paneText.slice(0, 200)}`);
  const cost = Number(paneText.match(/生成将消耗\s*(\d+)\s*个点数/)?.[1] || 0);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const bar = await barInfo();
  const inMode = wantMode === '素材' ? bar.buttons.includes('add') : bar.buttons.includes('开始');
  if (!inMode) throw new Error(`prompt bar is not in ${wantMode} mode after settings: ${JSON.stringify(bar.buttons)}`);
  return { cost, resolution, duration, model: wantModel || currentModel };
};

// 素材：在「添加素材」弹层里按文件名找「图片」条目；没有就上传，等缩略图出来，点选后「添加到提示」
const PICKER_TEXT = '添加到提示';
const pickerItem = (name) => page.evaluate((fileName) => {
  const clean = (t) => String(t || '').replace(/[\u200b-\u200d\ufeff\u00ad]/g, '').replace(/\s+/g, ' ').trim();
  const pane = [...document.querySelectorAll('.cdk-overlay-pane')].find((p) => (p.innerText || '').includes('添加到提示'));
  if (!pane) return null;
  const rows = [...pane.querySelectorAll('button.asset-item, button, [role="option"]')].filter((el) => clean(el.innerText).includes(fileName) && /图片/.test(clean(el.innerText)));
  const item = rows.find((el) => !/正在上传/.test(clean(el.innerText)));
  const uploading = rows.find((el) => /正在上传/.test(clean(el.innerText)));
  if (!item) return { found: false, uploading: Boolean(uploading) };  const img = item.querySelector('img');
  const bigImg = [...pane.querySelectorAll('img')].find((candidate) => candidate.getBoundingClientRect().width > 120);
  const rect = item.getBoundingClientRect();
  return { found: true, uploading: Boolean(uploading), selected: item.getAttribute('aria-selected') === 'true', thumbLoaded: Boolean(img && img.complete && img.naturalWidth > 0), thumb: img ? (img.currentSrc || img.src || '') : '', big: bigImg ? (bigImg.currentSrc || bigImg.src || '') : '', x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, text: clean(item.innerText).slice(0, 60) };
}, name).catch(() => null);
const sameMediaUrl = (a, b) => { const key = (u) => String(u || '').split('=')[0]; return Boolean(key(a)) && key(a) === key(b); };
const addIngredient = async (file) => {
  const fileName = path.basename(file);
  const before = (await barInfo()).chips.length;
  await page.locator('button[aria-label="在提示框中添加素材"]').first().click();
  const picker = page.locator('.cdk-overlay-pane').filter({ hasText: new RegExp(PICKER_TEXT) }).first();
  await picker.waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(1500);
  const openPicker = async () => {
    await dismissOverlays();
    await page.locator('button[aria-label="在提示框中添加素材"]').first().click();
    await picker.waitFor({ state: 'visible', timeout: 8000 });
    await page.waitForTimeout(800);
  };
  const upload = async () => {
    if (!(await picker.isVisible().catch(() => false))) await openPicker();
    const uploadBtn = picker.locator('button').filter({ hasText: /上传媒体/ }).first();
    await uploadBtn.waitFor({ state: 'visible', timeout: 8000 });
    const [fileChooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10000 }), uploadBtn.click()]);
    await fileChooser.setFiles(file);
    log('upload started', fileName);
  };
  // 每次都重新上传：同名条目可能是旧版（重出首帧后文件名不变），只认最新那条
  await upload();
  const deadline = Date.now() + 3 * 60000;
  let item = null;
  let uploadedAt = 0;
  let lastUploadAt = Date.now();
  let sawUploading = false;
  while (Date.now() < deadline) {
    item = await pickerItem(fileName);
    if (item?.uploading) { sawUploading = true; uploadedAt = Date.now(); }
    // 必须先看到本次上传的「正在上传」条目、再等它传完出缩略图；否则拿到的可能是库里的旧同名图
    if (sawUploading && item?.found && item.thumbLoaded && !item.uploading) break;
    if (!sawUploading && Date.now() - lastUploadAt > 20000) { await upload(); lastUploadAt = Date.now(); }
    if (sawUploading && item?.found && !item.thumbLoaded && !item.uploading && Date.now() - uploadedAt > 8000) { await openPicker(); uploadedAt = Date.now(); }
    await page.waitForTimeout(1000);
  }
  if (!item?.found || !item.thumbLoaded) throw new Error(`ingredient ${fileName} did not finish uploading (found=${item?.found} thumb=${item?.thumbLoaded})`);
  // 芯片像素比对：提示栏最后一张芯片 vs 本地文件（128×72 灰度相关；同图 >0.9，不同图 <0.6）
  // 芯片刚挂上有进场动画、图可能还没解码完，所以最多等 10 秒取能画出来的那次
  const lastChipMatch = async (file) => {
    const drawLastChip = () => page.evaluate(() => {
      const tb = document.querySelector('[role="textbox"]');
      let bar = tb;
      for (let k = 0; k < 6 && bar?.parentElement; k++) bar = bar.parentElement;
      const img = [...bar.querySelectorAll('img')].filter((i) => i.getBoundingClientRect().width > 20 && (i.classList.contains('chip-image') || !i.closest('button'))).pop();
      if (!img || !img.complete || !img.naturalWidth) return null;
      try {
        const canvas = document.createElement('canvas'); canvas.width = 128; canvas.height = 72;
        const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0, 128, 72);
        const data = ctx.getImageData(0, 0, 128, 72).data; const gray = new Array(data.length / 4);
        let variance = 0;
        for (let i = 0; i < gray.length; i++) { gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]; variance += gray[i] * gray[i]; }
        if (variance === 0) return null; // 画出来是全黑，图还没就绪
        return { gray };
      } catch { return null; }
    });
    const local = extractGray(file);
    const by = Date.now() + 10000;
    let best = -1;
    while (Date.now() < by) {
      const chip = await drawLastChip();
      if (chip) {
        const score = pearson(chip.gray, local);
        if (Number.isFinite(score)) best = Math.max(best, score);
        if (best >= 0) break;
      }
      await page.waitForTimeout(500);
    }
    return best;
  };
  // 点中这一条，再点「添加到提示」直到弹层关闭；以提示栏里多出一张芯片为准（没选中时弹层也会关，但不会挂芯片）。
  const clickAddUntilClosed = async () => {
    const addBy = Date.now() + 60000;
    while (Date.now() < addBy && await picker.isVisible().catch(() => false)) {
      const target = await page.evaluate((text) => {
        const pane = [...document.querySelectorAll('.cdk-overlay-pane')].find((p) => (p.innerText || '').includes(text));
        const button = pane && [...pane.querySelectorAll('button')].find((b) => new RegExp(text).test(b.innerText || ''));
        if (!button || button.disabled) return null;
        const r = button.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }, PICKER_TEXT).catch(() => null);
      if (target) await page.mouse.click(target.x, target.y);
      await page.waitForTimeout(1500);
    }
  };
  const removeLastChip = async () => {
    const target = await page.evaluate(() => {
      const tb = document.querySelector('[role="textbox"]');
      let bar = tb;
      for (let k = 0; k < 7 && bar?.parentElement; k++) { bar = bar.parentElement; if ([...bar.querySelectorAll('button')].length >= 3) break; }
      const b = [...(bar?.querySelectorAll('button') || [])].find((x) => (x.innerText || '').trim() === 'cancel' || /^(移除|删除|close)$/.test(x.getAttribute('aria-label') || ''));
      if (!b || b.getBoundingClientRect().width === 0) return null;
      const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    if (target) { await page.mouse.click(target.x, target.y); await page.waitForTimeout(600); }
  };
  let attached = false;
  for (let attempt = 0; attempt < 6 && !attached; attempt++) {
    if (attempt > 0 || !(await picker.isVisible().catch(() => false))) await openPicker();
    item = (await pickerItem(fileName)) ?? item;
    if (!item?.found || !item.thumbLoaded) { await page.waitForTimeout(1000); item = (await pickerItem(fileName)) ?? item; }
    if (!item?.found) continue;
    await page.mouse.click(item.x, item.y);
    await page.waitForTimeout(1000);
    await clickAddUntilClosed();
    if (await picker.isVisible().catch(() => false)) throw new Error('picker did not close after 添加到提示');
    await page.waitForTimeout(1200);
    const count = (await barInfo()).chips.length;
    if (count > before) {
      // 多于一张就撤到只多一张
      for (let k = count; k > before + 1; k--) await removeLastChip();
      const score = await lastChipMatch(file);
      if (score >= CHIP_MIN_MATCH) attached = true;
      else { log('chip is not this file (match', score.toFixed(3), '), removing and retrying', fileName); await removeLastChip(); }
    } else {
      log('picker closed without adding a chip; retrying', fileName);
    }
  }
  if (!attached) throw new Error(`could not attach ${fileName} (chips ${(await barInfo()).chips.length}, expected ${before + 1})`);
  log('ingredient', before + 1, item.text, '| pixelMatch', (await lastChipMatch(file)).toFixed(3));
  return before + 1;
};

// 画廊里渲染出来的 video 元素（懒加载：先悬停卡片）；排除提示栏里的素材
const renderGalleryVideos = async () => {
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  for (const card of await page.evaluate(() => {
    const tb = document.querySelector('[role="textbox"]');
    let bar = tb;
    for (let k = 0; k < 7 && bar?.parentElement; k++) { bar = bar.parentElement; if ([...bar.querySelectorAll('button')].length >= 3) break; }
    return [...document.querySelectorAll('img[alt="生成的视频缩略图"], video')].map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, src: el.tagName === 'VIDEO' ? (el.currentSrc || el.src || '') : '', inBar: Boolean(bar && bar.contains(el)) };
    }).filter((c) => c.w > 50 && c.h > 50 && c.y >= 0 && c.y < innerHeight * 0.75 && !c.inBar).slice(0, 8);
  })) {
    if (card.src) continue;
    await page.mouse.move(card.x + card.w / 2, card.y + card.h / 2, { steps: 2 }).catch(() => {});
    await page.waitForTimeout(250);
  }
  return page.evaluate(() => [...document.querySelectorAll('video')].map((v) => v.currentSrc || v.src || '').filter(Boolean));
};
// 画廊只渲染最前面十几张卡片（虚拟列表），数失败卡的个数会漏掉新失败；所以改看「最前面一张是不是提交后新插进来的」。
// 卡片标签 = aria-label + 类型（error / image / video）。
const TOP_TILE_LABEL = "((el) => `${el.getAttribute('aria-label') || ''}|${el.querySelector('flow-error-tile') ? 'error' : el.querySelector('flow-image-tile') ? 'image' : 'video'}`)";
const topLabels = () => page.evaluate(`[...document.querySelectorAll('flow-grid-tile-container')].slice(0, 5).map(${TOP_TILE_LABEL})`);
// 提交前的标签序列整体后移一位，说明最前面插进了本次生成的那张卡；它是失败卡就带着文字报错。
const topTile = (labelsBefore) => page.evaluate(`((before) => {
  const tiles = [...document.querySelectorAll('flow-grid-tile-container')];
  const label = ${TOP_TILE_LABEL};
  const now = tiles.slice(0, 5).map(label);
  const fresh = now.length > 0 && !(now[0] === before[0] && now[1] === before[1] && now[2] === before[2] && now[3] === before[3]);
  const err = fresh ? tiles[0]?.querySelector('flow-error-tile') : null;
  return { fresh, label: now[0] || '', error: err ? String(err.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 300) : '' };
})(${JSON.stringify(labelsBefore)})`);
const restore = async () => {
  try {
    await clearBar();
    const back = await ensureVideoSettings({ wantMode: '帧', seconds: 8 });
    log('RESTORED', JSON.stringify(back));
  } catch (error) {
    log('RESTORE FAILED', String(error?.message || error).slice(0, 200));
  }
};
// --restore-only：中途停掉后把页面恢复成「帧」模式并清空提示栏，不出片
if (restoreOnly) {
  await restore();
  await browser.close();
  process.exit(0);
}

const results = [];
let blocked = '';
let consecutiveBlocked = 0;
try {
  shots: for (const shotId of shotIds) {
    const shot = sb.shots.find((item) => item.id === shotId);
    if (!shot) throw new Error(`shot ${shotId} not found`);
    const kfPath = localFile(shot.keyframeUrl);
    if (!fs.existsSync(kfPath)) throw new Error(`keyframe missing for ${shotId}: ${kfPath}`);
    const kfGray = extractGray(kfPath); // 认领成片时比对第 0 帧
    const keyframeHash = continuityFileHash(kfPath);
    const only = onlyChars.get(shotId);
    const bindings = only ? (shot.characterIds || []).filter((binding) => only.has(binding.characterId)) : (shot.characterIds || []);
    let sheetBindings = noCharRefs.has(shotId) ? [] : bindings.filter((binding) => sheetOf(binding));
    const sheetsOf = (list) => list.map(sheetOf);
    for (const sheet of sheetsOf(sheetBindings)) if (!fs.existsSync(sheet.file)) throw new Error(`character sheet missing: ${sheet.file}`);
    const props = withProps ? (shot.propIds || []).map(propOf).filter(Boolean) : [];
    const run = runByShot.get(shotId);
    const continuity = videoContinuityOptions(run, shotId);
    const motionPrompt = !run.plan
      ? String(shot.motionPrompt || '').trim()
      : !shot.motionPrompt || isAutoMotionPrompt(shot)
        ? buildFlowMotionPrompt(shot, { project, characters: charList, ...continuity })
        : [continuity.continuity, String(shot.motionPrompt).trim()].join('\n');
    const filesOf = (list) => [kfPath, ...sheetsOf(list).map((sheet) => sheet.file), ...props.map((prop) => prop.file)];
    // 提示词：先逐张说明用途，再接本镜 motionPrompt
    const buildPrompt = (list) => [
      'Reference image 1 is the first frame of this shot: the video must begin on exactly this image — same framing, characters, positions, lighting and color grade — and continue from it.',
      ...sheetsOf(list).map((sheet, index) => `Reference image ${index + 2} is the character reference sheet for ${sheet.name} (several views of the same person: face, hair, wardrobe). Keep this character's face, hairstyle, hairline, skin tone, body type and clothing identical to it in every frame and from every angle; ${genderWord(list[index])} age and features must not change.`),
      ...props.map((prop, index) => `Reference image ${sheetsOf(list).length + index + 2} is the prop reference for ${prop.name}: keep its shape, material and color consistent.`),
      'All reference images show the same production: match their art direction and do not blend the character sheet backgrounds into the scene.',
    ].join('\n') + `\n${motionPrompt}`;
    let files = filesOf(sheetBindings);
    let prompt = buildPrompt(sheetBindings);
    if (files.length > 3) log('WARN more than 3 references; Flow may reject or ignore extras:', files.map((f) => path.basename(f)).join(','));
    const targetSec = planFlowShot({ ...shot, motionPrompt });
    const outPath = path.join(outDir, `shot-${chPad}-${shotId}.mp4`);
    let done = false;
    let settings = {};
    let droppedSheets = false;
    // 每次尝试都从头挂素材：撞到 Flow「异常活动」后提示栏状态不可靠
    for (let attempt = 1; attempt <= 2 && !done; attempt++) {
    await clearBar();
    settings = await ensureVideoSettings({ wantMode: '素材', seconds: targetSec });
    log(shotId, 'settings', JSON.stringify(settings));
    for (const file of files) await addIngredient(file);
    await page.locator('[role="textbox"]').first().fill(prompt);
    await page.waitForTimeout(500);
    const info = await barInfo();
    if (info.chips.length !== files.length) throw new Error(`expected ${files.length} chips, prompt bar has ${info.chips.length}`);
    fs.writeFileSync(path.join(outDir, `shot-${chPad}-${shotId}.refmode.prompt.txt`), prompt, 'utf8');
    log(shotId, 'prompt chars', prompt.length, '| chips', info.chips.length, '| files', files.map((f) => path.basename(f)).join(','));
    if (dryRun) { results.push({ shotId, ok: true, dryRun: true, settings, files, promptChars: prompt.length }); continue shots; }

    // 提交间隔：上一镜提交后至少隔 minGap 秒再提交（素材模式连着快速提交会被 Flow 以「异常活动」拦下）
    const gapMs = lastSubmitAt + minGapSec * 1000 - Date.now();
    if (gapMs > 0) { log(shotId, `waiting ${Math.round(gapMs / 1000)}s before submit`); await page.waitForTimeout(gapMs); }
      if (run.plan) {
        const latest = JSON.parse(fs.readFileSync(`${dir}/storyboards/${chPad}.json`, 'utf8'));
        const latestScenes = JSON.parse(fs.readFileSync(path.join(dir, 'scenes.json'), 'utf8'));
        const current = auditShotContinuity(latest, latestScenes).runs.find((item) => item.firstShotId === run.firstShotId);
        if (!current?.plan || JSON.stringify(current.plan) !== JSON.stringify(run.plan)
          || JSON.stringify(current.shots) !== JSON.stringify(run.shots)
          || JSON.stringify(current.state) !== JSON.stringify(run.state)) {
          throw new Error(`${run.firstShotId}: 分镜在准备提交时变更，请重新读取本场`);
        }
        const approval = requireContinuityApproval(approvalOptions(current));
        if (approval.fingerprint !== approvedRuns.get(run.firstShotId) || continuityFileHash(kfPath) !== keyframeHash) {
          throw new Error(`${shotId}: 首帧或场次审看版本已经变更，请重新准备素材`);
        }
      }
      const seen = new Set(await renderGalleryVideos());
      // 画廊最新的卡片永远排在最前：记下提交前前几张的标签，提交后序列整体后移一张，最前面那张就是本次生成的结果（失败卡或成片）
      const labelsBefore = await topLabels();
      const submit = page.locator('button[aria-label="开始生成"]').first();
    await submit.waitFor({ state: 'visible', timeout: 8000 });
    if (await submit.isDisabled()) throw new Error('submit button disabled');
    try {
      await submit.click();
      lastSubmitAt = Date.now();
        log(shotId, 'SUBMITTED | cost', settings.cost, '| duration', settings.duration, 's | attempt', attempt);
        const deadline = Date.now() + 10 * 60000;
        while (Date.now() < deadline && !done) {
          await page.waitForTimeout(3000);
          const top = await topTile(labelsBefore);
          if (top.error) {
            const message = top.error;
            const failure = new Error(`Flow generation failed: ${message}`);
            failure.blocked = /异常活动/.test(message);
            failure.policy = /违反|政策/.test(message);
            throw failure;
          }
        for (const src of await renderGalleryVideos()) {
          if (seen.has(src)) continue;
          seen.add(src);
          await page.waitForTimeout(2500);
          const res = await page.context().request.get(src);
          if (!res.ok()) { log('download failed', res.status()); continue; }
          const buf = await res.body();
          if (buf.length < 10000 || !buf.subarray(0, 64).toString('latin1').includes('ftyp')) { log('invalid mp4', buf.length); continue; }
          // 画廊懒加载：提交后才渲染出来的旧片也会被当成「新出现的成片」，所以先核对时长和第 0 帧，不是本镜的就放过
          const candidate = `${outPath}.candidate.mp4`;
          fs.writeFileSync(candidate, buf);
          const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', candidate]).toString().trim());
          const frame0 = pearson(extractGray(candidate), kfGray);
          if (Math.abs(seconds - settings.duration) > 0.75 || frame0 < 0.6) {
            log(shotId, 'IGNORED unrelated gallery video | duration', seconds.toFixed(1), '| frame0 match', frame0.toFixed(2));
            continue;
          }
          fs.renameSync(candidate, outPath);
          if (run.plan) fs.writeFileSync(`${outPath}.continuity.json`, JSON.stringify({
            shotId, keyframeHash, videoHash: continuityFileHash(outPath), fingerprint: approvedRuns.get(run.firstShotId),
          }, null, 2));
          log(shotId, 'DOWNLOADED', path.basename(outPath), buf.length, 'bytes | frame0 match', frame0.toFixed(2));
          done = true;
          break;
        }
      }
      if (!done) throw new Error('timed out waiting for the clip');
      } catch (error) {
        // 内容策略误拒（知名人士 / 有害内容，已退款）：带着定妆图被拒就去掉定妆图、只挂首帧重做一次
        if (error.policy && attempt === 1 && sheetBindings.length > 0 && !droppedSheets) {
          droppedSheets = true;
          sheetBindings = [];
          files = filesOf(sheetBindings);
          prompt = buildPrompt(sheetBindings);
          log(shotId, 'POLICY refusal; retrying with the keyframe only (no character sheets):', String(error.message).slice(0, 200));
          continue;
        }
        if (error.policy && skipBlocked && attempt > 1) {
          results.push({ shotId, ok: false, policy: true, error: String(error.message).slice(0, 400) });
          log(shotId, 'POLICY refusal again; skipping (--skip-blocked)');
          continue shots;
        }
        // 被 Flow 以「异常活动」拦下（已退款）：隔 retryWaitSec 重做一次；再拦就按失败处理，不硬闯
      if (error.blocked && attempt === 1 && retryWaitSec > 0) {
        blocked = String(error.message);
        log(shotId, `BLOCKED by Flow (异常活动); waiting ${retryWaitSec}s, then one retry`);
        await page.waitForTimeout(retryWaitSec * 1000);
        continue;
      }
      if (error.blocked) blocked = String(error.message);
      // 连拦的镜头记为失败：--skip-blocked 时继续出后面的镜头；连着两镜都被拦说明整页被限流，整批停手
      if (error.blocked && skipBlocked) {
        consecutiveBlocked += 1;
        results.push({ shotId, ok: false, blocked: true, error: String(error.message).slice(0, 400) });
        log(shotId, 'BLOCKED; skipping (--skip-blocked)');
        if (consecutiveBlocked >= 2) throw new Error(`stopped: ${consecutiveBlocked} shots in a row blocked by Flow (异常活动); rest the account and retry later`);
        continue shots;
      }
      throw error;
    }
    }
    consecutiveBlocked = 0;
    results.push({ shotId, ok: true, mode: '素材', ...settings, files, ...(droppedSheets ? { sheetsDropped: true } : {}), out: outPath, bytes: fs.statSync(outPath).size });
  }
} catch (error) {
  const current = shotIds.find((id) => !results.some((item) => item.shotId === id)) || shotIds[0];
  results.push({ shotId: current, ok: false, error: String(error?.message || error).slice(0, 400) });
  log('FAILED', current, String(error?.message || error).slice(0, 300));
} finally {
  await restore();
  await browser.close();
}
console.log(JSON.stringify({ ok: results.every((item) => item.ok), mode: '素材', blocked, results }, null, 2));
if (results.some((item) => !item.ok)) process.exitCode = 2;
