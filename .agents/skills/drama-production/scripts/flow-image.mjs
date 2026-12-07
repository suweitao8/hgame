#!/usr/bin/env node
// Flow「图片」模式（🍌 Nano Banana）出 16:9 静态首帧：jobs.json 与 imagegen-batch.mjs 同格式，可直接替换 Codex 出图后端。
// 用法：node flow-image.mjs <jobs.json> [--model "Nano Banana 2.1"] [--think 高] [--gap 20] [--timeout-sec 300] [--retry-wait 90] [--dry-run]
//   jobs.json: [{ tag, promptFile | prompt, out, refs?: [...] }]；refs 依次作为「素材」挂进提示栏（第 1 张通常是白模透视图）。
//   串行：每张提交后等画廊最前面插进新卡再下载；--gap 是两次提交的最小间隔（秒）。面板显示图片生成 0 点数。
//   同一份参考图（定妆图、场景图）只在首次上传，之后按内容地址复用弹层里的旧条目（缓存 %TEMP%/hgame-flow-image-uploads.json）。
//   结束把提示栏清空、设置恢复成开跑前的视频模式。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
const arg = (name, fallback = '') => { const at = process.argv.indexOf(`--${name}`); return at >= 0 ? process.argv[at + 1] : fallback; };
const jobsFile = process.argv[2];
if (!jobsFile || !fs.existsSync(jobsFile)) {
  console.error('Usage: node flow-image.mjs <jobs.json> [--model "Nano Banana 2.1"] [--think 高] [--gap 20] [--timeout-sec 300] [--retry-wait 90] [--dry-run]');
  process.exit(1);
}
const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));
const wantModel = arg('model', 'Nano Banana 2.1');
const wantThink = arg('think', '高');
const minGapSec = Number(arg('gap')) || 20;
const timeoutMs = (Number(arg('timeout-sec')) || 300) * 1000;
const retryWaitArg = arg('retry-wait');
const retryWaitSec = retryWaitArg === '' ? 90 : Number(retryWaitArg);
const dryRun = process.argv.includes('--dry-run');

// 与 flow-gen.mjs / flow-ref-gen.mjs 共用同一把 Flow 标签页锁；持有者已退出就接管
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
const browser = await chromium.connectOverCDP('http://127.0.0.1:9222', { timeout: 20000 });
const page = browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().includes('flow.google.com/project/'));
if (!page) { console.error('no flow.google.com/project tab; open one first'); process.exit(1); }
await page.bringToFront();
// 上次停在成片 / 图片的编辑视图时先退回项目页
if (/\/edit\//.test(page.url())) {
  await page.locator('button[aria-label="返回按钮，用于前往上一页"]').first().click().catch(() => {});
  await page.waitForTimeout(2500);
  if (/\/edit\//.test(page.url())) { await page.goto(page.url().split('/edit/')[0], { waitUntil: 'domcontentloaded' }); await page.waitForTimeout(3000); }
}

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
  // 芯片 = 提示栏里的 img.chip-image；图片模式下它包在按钮里，「点数不足警告」之类的图标按钮里也有 img，所以只认类名
  const imgs = [...bar.querySelectorAll('img.chip-image')].filter((i) => i.getBoundingClientRect().width > 20);
  const buttons = [...bar.querySelectorAll('button')].map((b) => `${clean(b.innerText) || b.getAttribute('aria-label') || '(icon)'}`).filter((t) => t !== '(icon)');
  return { chips: imgs.map((i) => i.currentSrc || i.src || ''), buttons, text: clean(bar.innerText).slice(0, 200) };
});
const lastChipSrc = () => page.evaluate(() => {
  const tb = document.querySelector('[role="textbox"]');
  let bar = tb;
  for (let k = 0; k < 6 && bar?.parentElement; k++) bar = bar.parentElement;
  const img = [...(bar?.querySelectorAll('img.chip-image') || [])].pop();
  return img ? (img.currentSrc || img.src || '') : '';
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
const openSettings = async () => {
  await dismissOverlays();
  await page.locator('[role="textbox"]').click().catch(() => {});
  await page.waitForTimeout(300);
  await page.locator('button[aria-label="设置触发器"]').first().click();
  await page.locator('.cdk-overlay-pane [role="radio"]').first().waitFor({ state: 'visible', timeout: 10000 });
  await page.waitForTimeout(500);
};
const toggle = async (regex) => {
  const btn = page.locator('.cdk-overlay-pane button[role="radio"]').filter({ hasText: regex }).first();
  await btn.waitFor({ state: 'visible', timeout: 6000 });
  if ((await btn.getAttribute('aria-checked')) !== 'true') { await btn.click(); await page.waitForTimeout(450); }
};
const paneText = async () => cleanText(await page.locator('.cdk-overlay-pane').first().innerText());
const selectModel = async (name) => {
  const modelBtn = page.locator('.cdk-overlay-pane button').filter({ hasText: /Nano Banana|Imagen|Veo/i }).first();
  const fallbackBtn = page.locator('.cdk-overlay-pane button').filter({ hasText: /arrow_drop_down/ }).last();
  const btn = (await modelBtn.isVisible().catch(() => false)) ? modelBtn : fallbackBtn;
  await btn.waitFor({ state: 'visible', timeout: 6000 });
  const current = cleanText(await btn.innerText()).replace(/\s*arrow_drop_down$/, '');
  if (current.includes(name)) return current;
  await btn.click();
  await page.waitForTimeout(900);
  await page.locator('.cdk-overlay-pane button, .cdk-overlay-pane [role="option"], .cdk-overlay-pane [role="menuitem"]').filter({ hasText: new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')) }).last().click();
  await page.waitForTimeout(1500);
  // 选完模型整个设置面板会收起，换模型后要重新点「设置触发器」
  if (!(await page.locator('.cdk-overlay-pane [role="radio"]').first().isVisible().catch(() => false))) await openSettings();
  return name;
};
const selectAspect = async (aspect) => {
  const wantAspect = String(aspect || '16:9').trim();
  const aspectRe = new RegExp(`^${wantAspect.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\b|\\s)`);
  // 新版 Flow 图片模式画幅是下拉按钮（如 "16:9 arrow_drop_down"）；旧版是 radio
  const dropBtn = page.locator('.cdk-overlay-pane button').filter({ hasText: /\d+:\d+/ }).filter({ hasText: /arrow_drop_down/ }).first();
  if (await dropBtn.isVisible().catch(() => false)) {
    const current = cleanText(await dropBtn.innerText()).replace(/\s*arrow_drop_down$/, '');
    if (current.includes(wantAspect)) return wantAspect;
    await dropBtn.click();
    await page.waitForTimeout(700);
    const opt = page.locator('.cdk-overlay-pane').last().locator('button, [role="option"], [role="menuitem"]').filter({ hasText: aspectRe }).first();
    await opt.waitFor({ state: 'visible', timeout: 6000 });
    await opt.click();
    await page.waitForTimeout(700);
    if (!(await page.locator('.cdk-overlay-pane [role="radio"]').first().isVisible().catch(() => false))) await openSettings();
    return wantAspect;
  }
  await toggle(new RegExp(wantAspect.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  return wantAspect;
};
const ensureVideoSettings = async ({ wantMode = '素材', wantResolution = '720p', seconds = 8 }) => {
  await openSettings();
  await toggle(/videocam\s*视频|^视频$/);
  await page.waitForTimeout(500);
  if (!(await page.locator('.cdk-overlay-pane [role="radio"]').first().isVisible().catch(() => false))) await openSettings();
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
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const bar = await barInfo();
  const inMode = wantMode === '素材' ? bar.buttons.includes('add') : bar.buttons.includes('开始');
  if (!inMode) throw new Error(`prompt bar is not in ${wantMode} mode after settings: ${JSON.stringify(bar.buttons)}`);
  return { resolution, duration };
};
// 图片模式：图片 → 模型 → 画幅（默认 16:9，可按 job.aspect 选 3:4 / 1:1 等）→ 思考等级 → x1；返回面板上的点数与提示栏胶囊文案
const ensureImageSettings = async (aspect = '16:9') => {
  const wantAspect = String(aspect || '16:9').trim();
  await openSettings();
  await toggle(/image\s*图片/);
  await page.waitForTimeout(600);
  if (!(await page.locator('.cdk-overlay-pane [role="radio"]').first().isVisible().catch(() => false))) await openSettings();
  const model = await selectModel(wantModel);
  await selectAspect(wantAspect);
  if (wantThink) await toggle(new RegExp(`^${wantThink}$`));
  await toggle(/^x1$/);
  const text = await paneText();
  const cost = Number(text.match(/生成将消耗\s*(\d+)\s*个点数/)?.[1] || 0);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const bar = await barInfo();
  const chip = bar.buttons.find((t) => /Nano Banana/.test(t)) || '';
  const aspectChipRe = new RegExp(wantAspect.replace(':', '[_:]'));
  if (!chip || !/x1$/.test(chip)) throw new Error(`prompt bar is not in image mode (${wantAspect}) after settings: ${JSON.stringify(bar.buttons)}`);
  if (/\d+[_:]\d+/.test(chip) && !aspectChipRe.test(chip)) throw new Error(`prompt bar aspect mismatch (want ${wantAspect}): ${JSON.stringify(bar.buttons)}`);
  return { cost, model, aspect: wantAspect, chip };
};

// 已上传素材缓存：文件内容哈希 → 芯片地址（内容寻址，同一张图地址不变）
const uploadCacheFile = path.join(os.tmpdir(), 'hgame-flow-image-uploads.json');
const uploadCache = (() => { try { return JSON.parse(fs.readFileSync(uploadCacheFile, 'utf8')); } catch { return {}; } })();
const saveUploadCache = () => { try { fs.writeFileSync(uploadCacheFile, JSON.stringify(uploadCache, null, 1)); } catch { /* ignore */ } };
const srcKey = (src) => String(src || '').split('=')[0];

// 素材：先在「添加素材」弹层里找已传过的同内容条目；没有就上传，等缩略图出来，点选后以提示栏多出一张芯片为准
const PICKER_TEXT = '添加到提示';
const picker = () => page.locator('.cdk-overlay-pane').filter({ hasText: new RegExp(PICKER_TEXT) }).first();
const pickerItem = (name) => page.evaluate((fileName) => {
  const clean = (t) => String(t || '').replace(/[\u200b-\u200d\ufeff\u00ad]/g, '').replace(/\s+/g, ' ').trim();
  const pane = [...document.querySelectorAll('.cdk-overlay-pane')].find((p) => (p.innerText || '').includes('添加到提示'));
  if (!pane) return null;
  const rows = [...pane.querySelectorAll('button.asset-item, button, [role="option"]')].filter((el) => clean(el.innerText).includes(fileName) && /图片/.test(clean(el.innerText)));
  const item = rows.find((el) => !/正在上传/.test(clean(el.innerText)));
  const uploading = rows.find((el) => /正在上传/.test(clean(el.innerText)));
  if (!item) return { found: false, uploading: Boolean(uploading) };
  const img = item.querySelector('img');
  const rect = item.getBoundingClientRect();
  return { found: true, uploading: Boolean(uploading), thumbLoaded: Boolean(img && img.complete && img.naturalWidth > 0), x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, text: clean(item.innerText).slice(0, 60) };
}, name).catch(() => null);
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
const openPicker = async () => {
  await dismissOverlays();
  await page.locator('button[aria-label="在提示框中添加素材"]').first().click();
  await picker().waitFor({ state: 'visible', timeout: 8000 });
  await page.waitForTimeout(1200);
};
// 点中条目即挂上芯片并关弹层；旧版界面要先选中再点「添加到提示」，所以弹层没关就再点一次
const pickItem = async (item) => {
  await page.mouse.click(item.x, item.y);
  await page.waitForTimeout(1000);
  const addBy = Date.now() + 60000;
  while (Date.now() < addBy && await picker().isVisible().catch(() => false)) {
    const target = await page.evaluate((text) => {
      const pane = [...document.querySelectorAll('.cdk-overlay-pane')].find((p) => (p.innerText || '').includes(text));
      const button = pane && [...pane.querySelectorAll('button')].find((b) => new RegExp(text).test(b.innerText || ''));
      if (!button || button.disabled) return null;
      const r = button.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, PICKER_TEXT).catch(() => null);
    if (target) await page.mouse.click(target.x, target.y);
    await page.waitForTimeout(1500);
  }
  if (await picker().isVisible().catch(() => false)) throw new Error('picker did not close after 添加到提示');
  await page.waitForTimeout(1200);
};
const addIngredient = async (file) => {
  const fileName = path.basename(file);
  const before = (await barInfo()).chips.length;
  const hash = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex');
  const cached = uploadCache[hash];
  if (cached?.src) {
    await openPicker();
    const found = await pickerItem(fileName);
    if (found?.found && found.thumbLoaded && !found.uploading) {
      await pickItem(found);
      const count = (await barInfo()).chips.length;
      const src = await lastChipSrc();
      if (count === before + 1 && srcKey(src) === srcKey(cached.src)) { log('reuse uploaded', fileName); return count; }
      if (count > before) await removeLastChip();
    }
    await dismissOverlays();
  }
  const upload = async () => {
    if (!(await picker().isVisible().catch(() => false))) await openPicker();
    const uploadBtn = picker().locator('button').filter({ hasText: /上传媒体/ }).first();
    await uploadBtn.waitFor({ state: 'visible', timeout: 8000 });
    const [fileChooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10000 }), uploadBtn.click()]);
    await fileChooser.setFiles(file);
    log('upload started', fileName);
  };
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
  let attached = false;
  for (let attempt = 0; attempt < 6 && !attached; attempt++) {
    if (attempt > 0 || !(await picker().isVisible().catch(() => false))) await openPicker();
    item = (await pickerItem(fileName)) ?? item;
    if (!item?.found || !item.thumbLoaded) { await page.waitForTimeout(1000); item = (await pickerItem(fileName)) ?? item; }
    if (!item?.found) continue;
    await pickItem(item);
    const count = (await barInfo()).chips.length;
    if (count > before) {
      // 多于一张就撤到只多一张
      for (let k = count; k > before + 1; k--) await removeLastChip();
      attached = true;
    } else {
      log('picker closed without adding a chip; retrying', fileName);
    }
  }
  if (!attached) throw new Error(`could not attach ${fileName} (chips ${(await barInfo()).chips.length}, expected ${before + 1})`);
  uploadCache[hash] = { src: await lastChipSrc(), name: fileName };
  saveUploadCache();
  log('ingredient', before + 1, item.text);
  return before + 1;
};

// 画廊最新的卡片排在最前：记下提交前前几张的标签，提交后序列整体后移一张，最前面那张就是本次生成的结果（失败卡或图片）
const TOP_TILE_LABEL = "((el) => `${el.getAttribute('aria-label') || ''}|${el.querySelector('flow-error-tile') ? 'error' : el.querySelector('flow-image-tile') ? 'image' : 'video'}`)";
const topLabels = () => page.evaluate(`[...document.querySelectorAll('flow-grid-tile-container')].slice(0, 5).map(${TOP_TILE_LABEL})`);
const topTile = (labelsBefore) => page.evaluate(`((before) => {
  const tiles = [...document.querySelectorAll('flow-grid-tile-container')];
  const label = ${TOP_TILE_LABEL};
  const now = tiles.slice(0, 5).map(label);
  const fresh = now.length > 0 && !(now[0] === before[0] && now[1] === before[1] && now[2] === before[2] && now[3] === before[3]);
  const top = tiles[0];
  const err = fresh ? top?.querySelector('flow-error-tile') : null;
  const img = fresh ? top?.querySelector('flow-image-tile img') : null;
  return { fresh, label: now[0] || '', error: err ? String(err.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 300) : '', src: img && img.naturalWidth > 0 ? (img.currentSrc || img.src || '') : '', width: img?.naturalWidth || 0, height: img?.naturalHeight || 0 };
})(${JSON.stringify(labelsBefore)})`);

const settingsBefore = await (async () => {
  const bar = await barInfo();
  const chip = bar.buttons.find((t) => /视频/.test(t)) || '';
  return { image: /Nano Banana/.test(chip), mode: bar.buttons.includes('add') ? '素材' : '帧', resolution: (chip.match(/(\d+p)/) || [])[1] || '720p', seconds: Number((chip.match(/(\d+)\s*秒/) || [])[1]) || 8 };
})();
log('settings before', JSON.stringify(settingsBefore));
const restore = async () => {
  try {
    if (/\/edit\//.test(page.url())) {
      await page.locator('button[aria-label="返回按钮，用于前往上一页"]').first().click().catch(() => {});
      await page.waitForTimeout(2500);
    }
    await clearBar();
    if (settingsBefore.image) { await ensureImageSettings(); log('RESTORED', 'image mode'); return; }
    const back = await ensureVideoSettings({ wantMode: settingsBefore.mode, wantResolution: settingsBefore.resolution, seconds: settingsBefore.seconds });
    log('RESTORED', JSON.stringify(back));
  } catch (error) {
    log('RESTORE FAILED', String(error?.message || error).slice(0, 200));
  }
};
if (process.argv.includes('--restore-only')) { await restore(); await browser.close(); process.exit(0); }

// 画廊给的原图是 WebP；统一转成 PNG 落盘（无损转码），命名沿用 <镜号>-kf.png
const saveImage = async (src, out) => {
  const res = await page.context().request.get(src);
  if (!res.ok()) throw new Error(`download failed ${res.status()}`);
  const buf = await res.body();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  if (buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') { fs.writeFileSync(out, buf); return; }
  const raw = `${out}.download`;
  fs.writeFileSync(raw, buf);
  try { execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', raw, out]); } finally { try { fs.unlinkSync(raw); } catch { /* removed */ } }
};
let lastSubmitAt = 0;

// 单张：清空 → 图片模式 → 挂素材 → 填提示词 → 提交 → 等画廊最前面出新图 → 下载转 PNG
const runJob = async (job) => {
  const started = Date.now();
  const refs = (job.refs || []).map((file) => path.resolve(file));
  for (const file of refs) if (!fs.existsSync(file)) throw new Error(`Reference image not found: ${file}`);
  const prompt = job.promptFile ? fs.readFileSync(job.promptFile, 'utf8').trim() : String(job.prompt || '').trim();
  if (!prompt) throw new Error(`job ${job.tag}: empty prompt`);
  await clearBar();
  const settings = await ensureImageSettings(job.aspect || '16:9');
  for (const file of refs) await addIngredient(file);
  await page.locator('[role="textbox"]').first().fill(prompt);
  await page.waitForTimeout(500);
  const info = await barInfo();
  if (info.chips.length !== refs.length) throw new Error(`expected ${refs.length} chips, prompt bar has ${info.chips.length}`);
  const prepMs = Date.now() - started;
  log(job.tag, 'settings', JSON.stringify(settings), '| chips', info.chips.length, '| prompt chars', prompt.length);
  if (dryRun) return { ok: true, dryRun: true, settings, refs };
  // 提交间隔：上一张提交后至少隔 minGap 秒（提交太密会被 Flow 以「异常活动」拦下）
  const gapMs = lastSubmitAt + minGapSec * 1000 - Date.now();
  if (gapMs > 0) { log(job.tag, `waiting ${Math.round(gapMs / 1000)}s before submit`); await page.waitForTimeout(gapMs); }
  // 参考图上传后也会作为「图片」卡插在画廊最前，所以基线要在挂完素材之后取
  const labelsBefore = await topLabels();
  const submit = page.locator('button[aria-label="开始生成"]').first();
  await submit.waitFor({ state: 'visible', timeout: 8000 });
  if (await submit.isDisabled()) throw new Error('submit button disabled');
  await submit.click();
  lastSubmitAt = Date.now();
  log(job.tag, 'SUBMITTED | cost', settings.cost);
  const deadline = Date.now() + timeoutMs;
  let top = null;
  while (Date.now() < deadline) {
    await page.waitForTimeout(3000);
    top = await topTile(labelsBefore);
    if (top.error) {
      const failure = new Error(`Flow generation failed: ${top.error}`);
      failure.blocked = /异常活动/.test(top.error);
      failure.policy = /违反|政策/.test(top.error);
      throw failure;
    }
    if (top.fresh && top.src) break;
  }
  if (!top?.fresh) throw new Error('timed out waiting for the image');
  if (!top.src) throw new Error(`top tile is not an image: ${top.label}`);
  await page.waitForTimeout(1500);
  top = await topTile(labelsBefore);
  await saveImage(top.src, job.out);
  return {
    ok: true, out: job.out, bytes: fs.statSync(job.out).size, prepSeconds: Math.round(prepMs / 1000),
    waitSeconds: Math.round((Date.now() - started - prepMs) / 1000), width: top.width, height: top.height, label: top.label,
  };
};

const results = [];
try {
  for (const job of jobs) {
    if (fs.existsSync(job.out)) { log(job.tag, 'exists, skipping', job.out); results.push({ tag: job.tag, ok: true, out: job.out, skipped: true }); continue; }
    let outcome = null;
    for (let attempt = 1; attempt <= 2 && !outcome; attempt++) {
      try {
        outcome = await runJob(job);
        log(job.tag, 'DOWNLOADED', path.basename(job.out), '| prep', outcome.prepSeconds + 's', '| wait', outcome.waitSeconds + 's');
      } catch (error) {
        // 被 Flow 以「异常活动」拦下：隔 retryWaitSec 重做一次，再拦就按失败停手
        if (error.blocked && attempt === 1 && retryWaitSec > 0) { log(job.tag, `BLOCKED (异常活动); retrying in ${retryWaitSec}s`); await page.waitForTimeout(retryWaitSec * 1000); continue; }
        outcome = { ok: false, blocked: Boolean(error.blocked), policy: Boolean(error.policy), error: String(error?.message || error).slice(0, 400) };
      }
    }
    results.push({ tag: job.tag, ...outcome });
    if (!outcome.ok) { log('FAILED', job.tag, outcome.error); break; }
  }
} finally {
  await restore();
  await browser.close();
}
console.log(JSON.stringify({ ok: results.every((item) => item.ok), mode: '图片', model: wantModel, results }, null, 2));
if (results.some((item) => !item.ok)) process.exitCode = 2;
