#!/usr/bin/env node
// 通过本机已登录的 Chrome CDP (127.0.0.1:9222) 操作 https://chatgpt.com/ 对话生图。
// 用法：node chatgpt-image.mjs --prompt <文本|@提示词文件> [--ref <参考图>...] --out <目标文件> [--timeout-sec 300] [--cdp http://127.0.0.1:9222] [--reuse-chat] [--dry-run]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    prompt: { type: 'string' },
    ref: { type: 'string', multiple: true },
    out: { type: 'string' },
    cdp: { type: 'string', default: 'http://127.0.0.1:9222' },
    'timeout-sec': { type: 'string', default: '300' },
    'reuse-chat': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
  },
});

function fail(error, code = 'CHATGPT_IMAGE_FAILED') {
  console.error(JSON.stringify({ ok: false, error, code }, null, 2));
  process.exit(1);
}

function readPrompt(raw) {
  const text = String(raw ?? '').trim();
  if (!text) fail('Missing required --prompt', 'CHATGPT_ARGS');
  if (!text.startsWith('@')) return text;
  const file = path.resolve(text.slice(1));
  if (!fs.existsSync(file)) fail(`Prompt file not found: ${file}`, 'CHATGPT_ARGS');
  return fs.readFileSync(file, 'utf8').trim();
}

const rawPrompt = readPrompt(values.prompt);
const refs = (values.ref || []).map((item) => path.resolve(item));
for (const ref of refs) if (!fs.existsSync(ref)) fail(`Reference image not found: ${ref}`, 'CHATGPT_ARGS');
const outFile = values.out ? path.resolve(values.out) : '';
if (!outFile && !values['dry-run']) fail('Missing required --out', 'CHATGPT_ARGS');
const timeoutMs = (Number(values['timeout-sec']) || 300) * 1000;
const cdpUrl = String(values.cdp || 'http://127.0.0.1:9222').trim();

// 确保 ChatGPT 直接调用生图工具而不是仅做文字回复
const prompt = /^(请直接生成图片|直接生成图片|请生成图片)/.test(rawPrompt)
  ? rawPrompt
  : `请直接生成图片（不要只回复文字描述，严格按以下要求出图）：\n\n${rawPrompt}`;

if (values['dry-run']) {
  console.log(JSON.stringify({ ok: true, dryRun: true, cdpUrl, refs, out: outFile, promptChars: prompt.length }, null, 2));
  process.exit(0);
}

// 单标签页互斥锁，防止并发脚本互相覆盖输入框
const lockPath = path.join(os.tmpdir(), 'hgame-chatgpt-image-cdp.lock');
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
    if (Date.now() > deadline) fail(`ChatGPT tab locked by pid ${holder}`, 'CHATGPT_LOCKED');
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}
const releaseLock = () => { try { if (JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid === process.pid) fs.unlinkSync(lockPath); } catch { /* gone */ } };
process.on('exit', releaseLock);
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => { releaseLock(); process.exit(130); });

const T0 = Date.now();
const log = (...parts) => console.error(`${String(Math.round((Date.now() - T0) / 1000)).padStart(4)}s`, ...parts);

const require = createRequire(path.join(REPO_ROOT, 'package.json'));
const { chromium } = require('playwright-core');

let browser;
try {
  browser = await chromium.connectOverCDP(cdpUrl, { timeout: 20000 });
  const ctx = browser.contexts()[0];
  if (!ctx) fail('No browser context found on CDP', 'CHATGPT_NO_CONTEXT');

  const chatPages = ctx.pages().filter((p) => p.url().includes('chatgpt.com'));
  let page = null;
  for (const candidate of chatPages) {
    const hasComposer = await candidate.locator('[role="textbox"][contenteditable="true"], #prompt-textarea').first().isVisible().catch(() => false);
    if (hasComposer) { page = candidate; break; }
  }
  if (!page) {
    page = chatPages[0] || await ctx.newPage();
    if (!page.url().includes('chatgpt.com')) {
      await page.goto('https://chatgpt.com/', { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(3000);
    }
  }
  await page.bringToFront();

  // 开新聊天优先用 SPA 内「新聊天」按钮，避免 page.goto 硬刷新触发 Cloudflare 验证
  if (!values['reuse-chat'] && page.url() !== 'https://chatgpt.com/') {
    const newChatBtn = page.locator('a[data-testid="create-new-chat-button"], a[href="/"], button[aria-label*="新聊天"], button[aria-label*="New chat"]').first();
    if (await newChatBtn.isVisible().catch(() => false)) {
      await newChatBtn.click();
      await page.waitForTimeout(1800);
    }
  }

  const textbox = page.locator('[role="textbox"][contenteditable="true"], #prompt-textarea').first();
  const ready = await textbox.waitFor({ state: 'visible', timeout: 15000 }).then(() => true).catch(() => false);
  if (!ready) {
    const gate = await page.evaluate(() => {
      const title = document.title || '';
      const text = (document.body?.innerText || '').slice(0, 800);
      if (/Just a moment|请稍候|Verify you are human|确认您是真人|安全验证/i.test(`${title} ${text}`)) return 'CAPTCHA';
      return 'NO_COMPOSER';
    });
    if (gate === 'CAPTCHA') fail('ChatGPT 页面出现人机验证（请稍候），请在可见浏览器中手动完成后重试。', 'CHATGPT_CAPTCHA');
    fail(`ChatGPT 页面未找到输入框（可能未登录）：${page.url()}`, 'CHATGPT_NOT_READY');
  }

  // 上传参考图
  if (refs.length) {
    const fileInput = page.locator('input[type="file"]').filter({ has: page.locator(':scope') });
    const count = await fileInput.count();
    let targetIndex = -1;
    for (let i = 0; i < count; i++) {
      const attrs = await fileInput.nth(i).evaluate((el) => ({ accept: el.accept || '', multiple: el.multiple }));
      if (attrs.multiple && (!attrs.accept || attrs.accept.includes('image'))) { targetIndex = i; break; }
    }
    if (targetIndex < 0) targetIndex = 0;
    await fileInput.nth(targetIndex).setInputFiles(refs);
    log('uploaded refs:', refs.map((r) => path.basename(r)).join(', '));
    // 等待附件上传缩略图就绪（发送按钮可用或等待 3-6 秒）
    await page.waitForTimeout(3500);
    for (let wait = 0; wait < 20; wait++) {
      const uploading = await page.evaluate(() => Boolean(document.querySelector('form [role="progressbar"], form .animate-spin')));
      if (!uploading) break;
      await page.waitForTimeout(1000);
    }
  }

  // 记录发送前已有的图片 src，避免抓到旧图或用户上传的预览图
  const existingSrcs = new Set(await page.evaluate(() => [...document.querySelectorAll('img')].map((img) => img.currentSrc || img.src || '').filter(Boolean)));
  const assistantCountBefore = await page.locator('[data-message-author-role="assistant"]').count();

  // 填入提示词（通过 clipboard/insertText 一次性填入，避免多行换行触发提前发送）
  await textbox.click();
  await page.waitForTimeout(300);
  await page.evaluate((text) => {
    const el = document.querySelector('[role="textbox"][contenteditable="true"], #prompt-textarea');
    if (!el) throw new Error('textbox missing');
    el.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    if (!(el.innerText || '').trim()) {
      document.execCommand('insertText', false, text);
    }
  }, prompt);
  await page.waitForTimeout(600);

  // 点击发送按钮
  const sendBtn = page.locator('button[data-testid="send-button"], form button[aria-label*="发送"], form button[aria-label*="Send"]').first();
  await sendBtn.waitFor({ state: 'visible', timeout: 10000 });
  for (let i = 0; i < 15 && await sendBtn.isDisabled().catch(() => false); i++) {
    await page.waitForTimeout(500);
  }
  await sendBtn.click();
  log('SUBMITTED | prompt chars:', prompt.length, '| refs:', refs.length);

  // 轮询等待新 assistant 回复生成高清图片并结束流式输出
  const deadline = Date.now() + timeoutMs;
  let foundImg = null;
  let stableHits = 0;
  let lastSrc = '';

  while (Date.now() < deadline) {
    await page.waitForTimeout(3000);
    const state = await page.evaluate(({ beforeCount, knownSrcs }) => {
      const known = new Set(knownSrcs);
      const stopBtn = document.querySelector('button[data-testid="stop-button"], button[aria-label*="停止"], button[aria-label*="Stop"]');
      const streaming = Boolean(stopBtn && stopBtn.getBoundingClientRect().width > 0);
      const assistants = [...document.querySelectorAll('[data-message-author-role="assistant"]')];
      const latestTurn = assistants.length > beforeCount ? assistants[assistants.length - 1] : null;
      // 某些新版 UI 图片渲染在 article 内但不在 data-message-author-role="assistant" 子树里，取最后一个 assistant article
      const articles = [...document.querySelectorAll('article')];
      const scope = latestTurn?.closest('article') || (articles.length ? articles[articles.length - 1] : document.body);
      const imgs = [...(scope?.querySelectorAll('img') || [])]
        .map((img) => ({
          src: img.currentSrc || img.src || '',
          alt: img.alt || '',
          w: img.naturalWidth || 0,
          h: img.naturalHeight || 0,
          complete: img.complete,
        }))
        .filter((img) => img.src && !known.has(img.src) && img.w >= 400 && img.h >= 400 && !/avatar|icon|emoji/i.test(`${img.alt} ${img.src}`));
      const text = (latestTurn?.innerText || scope?.innerText || '').replace(/\s+/g, ' ').trim();
      return { streaming, assistantCount: assistants.length, imgs, text: text.slice(-400) };
    }, { beforeCount: assistantCountBefore, knownSrcs: [...existingSrcs] });

    if (state.imgs.length) {
      const best = state.imgs.sort((a, b) => (b.w * b.h) - (a.w * a.h))[0];
      if (!state.streaming) {
        if (best.src === lastSrc) stableHits += 1;
        else { lastSrc = best.src; stableHits = 1; }
        if (stableHits >= 2) {
          foundImg = best;
          break;
        }
      } else {
        log('image appeared (still generating):', `${best.w}x${best.h}`);
      }
    } else if (!state.streaming && state.assistantCount > assistantCountBefore && state.text.length > 10) {
      // 回复已结束但没图，多等一轮确认不是延迟渲染
      stableHits += 1;
      if (stableHits >= 3) {
        fail(`ChatGPT 回复已完成但未生成图片。回复摘要：${state.text}`, 'CHATGPT_NO_IMAGE');
      }
    }
  }

  if (!foundImg) fail(`等待 ChatGPT 生图超时（${Math.round(timeoutMs / 1000)}s）。`, 'CHATGPT_TIMEOUT');
  log('IMAGE READY:', `${foundImg.w}x${foundImg.h}`, foundImg.src.slice(0, 100));

  // 下载图片（优先带浏览器登录态 fetch 转 base64，稳过任何 Referer/Cookie 校验）
  let buf;
  try {
    const res = await page.context().request.get(foundImg.src);
    if (!res.ok()) throw new Error(`HTTP ${res.status()}`);
    buf = await res.body();
  } catch {
    const b64 = await page.evaluate(async (src) => {
      const r = await fetch(src, { credentials: 'include' });
      if (!r.ok) throw new Error(`fetch ${r.status}`);
      const ab = await r.arrayBuffer();
      const bytes = new Uint8Array(ab);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    }, foundImg.src);
    buf = Buffer.from(b64, 'base64');
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const wantPng = path.extname(outFile).toLowerCase() === '.png';
  const isPng = buf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (wantPng && !isPng) {
    const raw = `${outFile}.download`;
    fs.writeFileSync(raw, buf);
    try {
      execFileSync(process.env.HGAME_FFMPEG || 'ffmpeg', ['-v', 'error', '-y', '-i', raw, outFile], { stdio: 'pipe', windowsHide: true });
    } finally {
      try { fs.unlinkSync(raw); } catch { /* ignore */ }
    }
  } else {
    fs.writeFileSync(outFile, buf);
  }

  const finalBuf = fs.readFileSync(outFile);
  const size = finalBuf.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'
    ? { width: finalBuf.readUInt32BE(16), height: finalBuf.readUInt32BE(20) }
    : { width: foundImg.w, height: foundImg.h };
  console.log(JSON.stringify({
    ok: true,
    backend: 'chatgpt-web',
    out: outFile,
    ...size,
    bytes: finalBuf.length,
    seconds: Math.round((Date.now() - T0) / 1000),
    chatUrl: page.url(),
  }, null, 2));
} catch (error) {
  fail(error?.message || String(error), error?.code || 'CHATGPT_IMAGE_FAILED');
} finally {
  if (browser) await browser.close().catch(() => {});
}
