import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebAssetServer } from '../server.mjs';
import {
  buildFluxImagePrompt,
  buildMiniMaxH3RefVideoPrompt,
  buildMiniMaxH3VideoPrompt,
  buildQwenImage21Prompt,
  createComfyStudioHandler,
  extractComfyExecutionDurationMs,
  resolveStudioDimensions,
  snapH3Frames,
  translatePromptToEnglish,
} from '../lib/comfy-studio-server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl+6gAAAABJRU5ErkJggg==', 'base64');
const fakeMp4 = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');

test('snapH3Frames snaps durations to ComfyUI 17k+5 frame grid', () => {
  assert.equal(snapH3Frames(3), 73); // 72 -> 73 (17*4 + 5)
  assert.equal(snapH3Frames(5), 124); // 120 -> 124 (17*7 + 5)
  assert.equal(snapH3Frames(8), 192); // 192 = 17*11 + 5
  assert.equal(snapH3Frames(10), 243); // 240 -> 243 (17*14 + 5)
  assert.equal(snapH3Frames(15), 362); // 360 -> 362 (17*21 + 5)
  assert.equal(snapH3Frames(0.1), 5);
});

test('resolveStudioDimensions computes 32-aligned sizes from resolution tier and aspect ratio', () => {
  assert.deepEqual(resolveStudioDimensions('1080p', '16:9'), { width: 1920, height: 1088 });
  assert.deepEqual(resolveStudioDimensions('1080p', '4:3'), { width: 1440, height: 1088 });
  assert.deepEqual(resolveStudioDimensions('1080p', '1:1'), { width: 1088, height: 1088 });
  assert.deepEqual(resolveStudioDimensions('1080p', '3:4'), { width: 1088, height: 1440 });
  assert.deepEqual(resolveStudioDimensions('1080p', '9:16'), { width: 1088, height: 1920 });
  assert.deepEqual(resolveStudioDimensions('720p', '16:9'), { width: 1280, height: 736 });
  assert.deepEqual(resolveStudioDimensions('720p', '4:3'), { width: 960, height: 736 });
  assert.deepEqual(resolveStudioDimensions('480p', '16:9'), { width: 864, height: 480 });
});

test('translatePromptToEnglish falls back to secondary provider when Google fails', async () => {
  const translated = await translatePromptToEnglish('蓝色泳装美女', async (url) => {
    if (String(url).includes('translate.googleapis.com')) {
      throw new Error('timeout');
    }
    return new Response(JSON.stringify({ responseData: { translatedText: 'A beauty in blue swimsuit' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  assert.equal(translated, 'A beauty in blue swimsuit');
});

test('prompt builders match ComfyUI FLUX and MiniMax H3 schemas', () => {
  const flux = buildFluxImagePrompt({
    ckptName: 'flux1-schnell-fp8.safetensors',
    prompt: 'a lantern',
    width: 1024,
    height: 1024,
    steps: 4,
    seed: 42,
  });
  assert.equal(flux['1'].class_type, 'CheckpointLoaderSimple');
  assert.equal(flux['3'].class_type, 'ConditioningZeroOut');
  assert.deepEqual(flux['3'].inputs.conditioning, ['2', 0]);
  assert.equal(flux['5'].inputs.seed, 42);
  assert.equal(flux['5'].inputs.cfg, 1.0);

  const qwen21 = buildQwenImage21Prompt({
    unetName: 'qwen_image_2.1_turbo_int8_convrot.safetensors',
    clipName: 'qwen3vl_8b_w4a8.safetensors',
    vaeName: 'qwen_image_2.1_vae_bf16.safetensors',
    prompt: '一个蓝色泳装比基尼的美女',
    width: 1024,
    height: 1024,
    steps: 8,
    seed: 99,
  });
  assert.equal(qwen21['1'].class_type, 'UNETLoader');
  assert.equal(qwen21['2'].class_type, 'QwenImage21Cache');
  assert.equal(qwen21['3'].inputs.type, 'qwen_image');
  assert.equal(qwen21['5'].class_type, 'TextEncodeQwenImage21');
  assert.equal(qwen21['5'].inputs.prompt, '一个蓝色泳装比基尼的美女');
  assert.equal(qwen21['7'].inputs.steps, 8);
  assert.equal(qwen21['7'].inputs.cfg, 1.0);

  const t2v = buildMiniMaxH3VideoPrompt({
    unetName: 'minimax_h3_fl2va_pruned_fp8_scaled.safetensors',
    clipName: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    videoVaeName: 'minimax_h3_video_vae_fp16.safetensors',
    audioVaeName: 'minimax_h3_audio_vae_fp32.safetensors',
    prompt: 'wind blowing',
    duration: 3,
    seed: 7,
  });
  assert.equal(t2v['5'].class_type, 'MiniMaxH3ImageToVideo');
  assert.equal(t2v['5'].inputs.first_frame, undefined);
  assert.equal(t2v['15'], undefined);
  assert.equal(t2v['17'], undefined);
  assert.equal(t2v['5'].inputs.length, 73);

  const i2v = buildMiniMaxH3VideoPrompt({
    unetName: 'minimax_h3_fl2va_pruned_fp8_scaled.safetensors',
    clipName: 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
    videoVaeName: 'minimax_h3_video_vae_fp16.safetensors',
    audioVaeName: 'minimax_h3_audio_vae_fp32.safetensors',
    prompt: 'camera orbit',
    width: 854,
    height: 480,
    duration: 5,
    seed: 8,
    uploadedImageName: 'ref.png',
  });
  assert.deepEqual(i2v['5'].inputs.first_frame, ['17', 0]);
  assert.equal(i2v['5'].inputs.width, 864);
  assert.equal(i2v['5'].inputs.height, 480);
  assert.equal(i2v['15'].class_type, 'LoadImage');
  assert.equal(i2v['15'].inputs.image, 'ref.png');
  assert.equal(i2v['17'].class_type, 'ImageScale');
  assert.deepEqual(i2v['17'].inputs.image, ['15', 0]);
  assert.equal(i2v['17'].inputs.upscale_method, 'lanczos');
  assert.equal(i2v['17'].inputs.crop, 'center');
  assert.equal(i2v['17'].inputs.width, 864);
  assert.equal(i2v['17'].inputs.height, 480);
  assert.equal(i2v['5'].inputs.length, 124);

  const turbo = buildMiniMaxH3VideoPrompt({
    unetName: 'minimax_h3_fl2va_int8_convrot.safetensors',
    clipName: 'qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors',
    videoVaeName: 'minimax_h3_video_vae_fp16.safetensors',
    audioVaeName: 'minimax_h3_audio_vae_fp32.safetensors',
    prompt: 'neon street',
    duration: 3,
    seed: 9,
    loraName: 'minimax_h3_turbo_v4_step600_comfyui_T8-convert.safetensors',
  });
  assert.equal(turbo['16'].class_type, 'LoraLoaderModelOnly');
  assert.deepEqual(turbo['16'].inputs.model, ['1', 0]);
  assert.equal(turbo['16'].inputs.lora_name, 'minimax_h3_turbo_v4_step600_comfyui_T8-convert.safetensors');
  assert.deepEqual(turbo['7'].inputs.model, ['16', 0]);
  assert.deepEqual(turbo['9'].inputs.model, ['16', 0]);
  assert.equal(turbo['8'].inputs.sampler_name, 'euler');
  assert.equal(turbo['9'].inputs.scheduler, 'beta');
  assert.equal(turbo['9'].inputs.steps, 4);
});

test('WebAsset studio API connects to ComfyUI, generates image + video, and serves outputs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-comfy-studio-'));

  const submittedPrompts = [];
  let uploadedCount = 0;
  let promptCounter = 0;

  const mockComfy = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/object_info/CheckpointLoaderSimple') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        CheckpointLoaderSimple: { input: { required: { ckpt_name: [['flux1-schnell-fp8.safetensors']] } } },
      }));
      return;
    }
    if (u.pathname === '/object_info/UNETLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        UNETLoader: { input: { required: { unet_name: [['minimax_h3_fl2va_pruned_fp8_scaled.safetensors']] } } },
      }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        CLIPLoader: { input: { required: { clip_name: [['qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors']] } } },
      }));
      return;
    }
    if (u.pathname === '/object_info/VAELoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        VAELoader: { input: { required: { vae_name: [['minimax_h3_audio_vae_fp32.safetensors', 'minimax_h3_video_vae_fp16.safetensors']] } } },
      }));
      return;
    }
    if (u.pathname === '/upload/image' && req.method === 'POST') {
      for await (const _chunk of req) { /* drain */ }
      uploadedCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: `uploaded-${uploadedCount}.png`, subfolder: '', type: 'input' }));
      return;
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      promptCounter += 1;
      const promptId = `pid-${promptCounter}`;
      submittedPrompts.push({ promptId, graph: parsed.prompt });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: promptId }));
      return;
    }
    if (u.pathname.startsWith('/history/')) {
      const promptId = u.pathname.slice('/history/'.length);
      const isVideo = promptId !== 'pid-1';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        [promptId]: {
          status: { status_str: 'success' },
          outputs: isVideo
            ? { '14': { images: [{ filename: `${promptId}.mp4`, subfolder: 'video', type: 'output' }] } }
            : { '7': { images: [{ filename: `${promptId}.png`, subfolder: '', type: 'output' }] } },
        },
      }));
      return;
    }
    if (u.pathname === '/view') {
      const filename = u.searchParams.get('filename') || '';
      const isMp4 = filename.endsWith('.mp4');
      res.writeHead(200, { 'Content-Type': isMp4 ? 'video/mp4' : 'image/png' });
      res.end(isMp4 ? fakeMp4 : tinyPng);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;

  const server = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
    comfyFetch: async (targetUrl, init) => {
      if (String(targetUrl).startsWith('https://translate.googleapis.com/')) {
        return new Response(JSON.stringify([[['a glowing forest', '发光的森林']]]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return fetch(targetUrl, init);
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {

  // 1) HTML exposes studio tab without manual connect UI, and includes prompt detail container
  const html = await (await fetch(base)).text();
  assert.match(html, /id="nav-studio"/);
  assert.match(html, /data-workspace="studio"/);
  assert.match(html, /id="studio-view"/);
  assert.match(html, /id="studio-img-ratio"/);
  assert.match(html, /id="studio-vid-ratio"/);
  assert.match(html, /id="studio-vid-duration"/);
  assert.match(html, /id="studio-vid-size"/);
  assert.match(html, /data-studio-mode="whitemodel"/);
  assert.match(html, /id="studio-detail-prompt"/);
  assert.doesNotMatch(html, /id="studio-connect-btn"|id="studio-comfy-url"|id="studio-img-model"|id="studio-vid-model"|id="studio-vid-steps"|id="studio-scene-image"|id="studio-wm-bar"|id="studio-polish"/);

  // 2) Connect config
  const cfgRes = await fetch(`${base}/api/comfy/config`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: comfyUrl }),
  });
  const cfgJson = await cfgRes.json();
  assert.equal(cfgJson.connected, true);
  assert.deepEqual(cfgJson.models.checkpoints, ['flux1-schnell-fp8.safetensors']);

  // 3) Image generation (Chinese prompt auto-translated to English for FLUX, original preserved)
  const imgGen = await (await fetch(`${base}/api/comfy/generate/image`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: '发光的森林', width: 1024, height: 1024 }),
  })).json();
  assert.equal(imgGen.promptId, 'pid-1');
  assert.equal(submittedPrompts[0].graph['2'].inputs.text, 'a glowing forest');

  const midCfg = await (await fetch(`${base}/api/comfy/config`)).json();
  assert.equal(midCfg.pending.length, 1);
  assert.equal(midCfg.pending[0].promptId, 'pid-1');
  assert.equal(midCfg.pending[0].prompt, '发光的森林');

  const imgJob = await (await fetch(`${base}/api/comfy/jobs/pid-1`)).json();
  assert.equal(imgJob.status, 'done');
  assert.equal(imgJob.item.kind, 'image');
  assert.equal(imgJob.item.prompt, '发光的森林');
  assert.equal(imgJob.item.effectivePrompt, 'a glowing forest');
  assert.equal(typeof imgJob.item.durationMs, 'number');
  assert.ok(imgJob.item.durationMs >= 0);
  const imgFileRes = await fetch(`${base}${imgJob.item.url}`);
  assert.equal(imgFileRes.status, 200);
  assert.deepEqual(Buffer.from(await imgFileRes.arrayBuffer()), tinyPng);

  // 4) Video T2V
  const vidT2V = await (await fetch(`${base}/api/comfy/generate/video`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'ocean waves', duration: 3 }),
  })).json();
  assert.equal(vidT2V.promptId, 'pid-2');
  assert.equal(submittedPrompts[1].graph['5'].inputs.first_frame, undefined);

  const t2vJob = await (await fetch(`${base}/api/comfy/jobs/pid-2`)).json();
  assert.equal(t2vJob.status, 'done');
  assert.equal(t2vJob.item.kind, 'video');

  // 5) Video I2V reusing generated image via localAssetId
  const vidI2V = await (await fetch(`${base}/api/comfy/generate/video`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'camera zoom', duration: 5, localAssetId: imgJob.item.id }),
  })).json();
  assert.equal(vidI2V.promptId, 'pid-3');
  assert.equal(uploadedCount, 1);
  assert.deepEqual(submittedPrompts[2].graph['5'].inputs.first_frame, ['17', 0]);
  assert.equal(submittedPrompts[2].graph['17'].class_type, 'ImageScale');
  assert.deepEqual(submittedPrompts[2].graph['17'].inputs.image, ['15', 0]);
  assert.equal(submittedPrompts[2].graph['17'].inputs.crop, 'center');
  assert.equal(submittedPrompts[2].graph['17'].inputs.width, submittedPrompts[2].graph['5'].inputs.width);
  assert.equal(submittedPrompts[2].graph['17'].inputs.height, submittedPrompts[2].graph['5'].inputs.height);

  const i2vJob = await (await fetch(`${base}/api/comfy/jobs/pid-3`)).json();
  assert.equal(i2vJob.status, 'done');
  assert.equal(i2vJob.item.kind, 'video');

  // 6) Config GET returns persisted history
  const finalCfg = await (await fetch(`${base}/api/comfy/config`)).json();
  assert.equal(finalCfg.url, comfyUrl);
  assert.equal(finalCfg.items.length, 3);
  assert.equal(typeof finalCfg.items[0].durationMs, 'number');
  } finally {
    server.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('WebAsset studio prefers Qwen-Image-2.1-Turbo with raw Chinese prompt when available', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-comfy-qwen21-'));
  let capturedPrompt = null;

  const mockComfy = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/object_info/CheckpointLoaderSimple') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [['flux1-schnell-fp8.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/UNETLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ UNETLoader: { input: { required: { unet_name: [['minimax_h3_fl2va_pruned_fp8_scaled.safetensors', 'qwen_image_2.1_turbo_int8_convrot.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CLIPLoader: { input: { required: { clip_name: [['qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', 'qwen3vl_8b_w4a8.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/VAELoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ VAELoader: { input: { required: { vae_name: [['qwen_image_2.1_vae_bf16.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoaderGGUF') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CLIPLoaderGGUF: { input: { required: { clip_name: [['Qwen-Image-2.1-Turbo-Uncensored-AD-Q6_K.gguf']] } } } }));
      return;
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      capturedPrompt = JSON.parse(Buffer.concat(chunks).toString('utf8')).prompt;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: 'qwen-pid-1' }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;
  const server = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });
    const res = await (await fetch(`${base}/api/comfy/generate/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '海边夕阳下的蓝发少女', width: 1024, height: 1024 }),
    })).json();
    assert.equal(res.promptId, 'qwen-pid-1');
    assert.equal(res.effectivePrompt, undefined);
    assert.equal(capturedPrompt['5'].class_type, 'TextEncodeQwenImage21');
    assert.equal(capturedPrompt['5'].inputs.prompt, '海边夕阳下的蓝发少女');
    assert.equal(capturedPrompt['1'].inputs.unet_name, 'qwen_image_2.1_turbo_int8_convrot.safetensors');
    assert.equal(capturedPrompt['3'].class_type, 'CLIPLoader');
    assert.equal(capturedPrompt['3'].inputs.clip_name, 'qwen3vl_8b_w4a8.safetensors');
  } finally {
    server.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('WebAsset studio skips generation_tail, prefers Heretic encoder, and gates Turbo LoRA on unpruned UNet', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-comfy-heretic-'));
  const submitted = [];
  let unetsAvailable = ['minimax_h3_fl2va_pruned_fp8_scaled.safetensors', 'minimax_h3_fl2va_int8_convrot.safetensors'];

  const mockComfy = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/object_info/CheckpointLoaderSimple') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [[]] } } } }));
      return;
    }
    if (u.pathname === '/object_info/UNETLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ UNETLoader: { input: { required: { unet_name: [unetsAvailable] } } } }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        CLIPLoader: {
          input: {
            required: {
              clip_name: [[
                'qwen3vl_32b_h3_generation_tail_50_63_int8_convrot.safetensors',
                'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
                'qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors',
              ]],
            },
          },
        },
      }));
      return;
    }
    if (u.pathname === '/object_info/VAELoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        VAELoader: { input: { required: { vae_name: [['minimax_h3_video_vae_fp16.safetensors', 'minimax_h3_audio_vae_fp32.safetensors']] } } },
      }));
      return;
    }
    if (u.pathname === '/object_info/LoraLoaderModelOnly') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        LoraLoaderModelOnly: { input: { required: { lora_name: [['minimax_h3_turbo_v4_step600_comfyui_T8-convert.safetensors']] } } },
      }));
      return;
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      submitted.push(JSON.parse(Buffer.concat(chunks).toString('utf8')).prompt);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: `heretic-${submitted.length}` }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;
  const server = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });

    // 1) Unpruned UNet present -> selects Heretic clip (not generation_tail, not nvfp4_awq) + unpruned UNet + Turbo LoRA
    await fetch(`${base}/api/comfy/generate/video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'cyberpunk rain', duration: 3 }),
    });
    const g1 = submitted[0];
    assert.equal(g1['1'].inputs.unet_name, 'minimax_h3_fl2va_int8_convrot.safetensors');
    assert.equal(g1['2'].inputs.clip_name, 'qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors');
    assert.equal(g1['16'].class_type, 'LoraLoaderModelOnly');
    assert.equal(g1['16'].inputs.lora_name, 'minimax_h3_turbo_v4_step600_comfyui_T8-convert.safetensors');
    assert.equal(g1['8'].inputs.sampler_name, 'euler');
    assert.equal(g1['9'].inputs.scheduler, 'beta');
    assert.equal(g1['9'].inputs.steps, 4);

    // 2) Only pruned UNet present -> skips Turbo LoRA, keeps Heretic clip
    unetsAvailable = ['minimax_h3_fl2va_pruned_fp8_scaled.safetensors'];
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });
    await fetch(`${base}/api/comfy/generate/video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'calm ocean', duration: 3 }),
    });
    const g2 = submitted[1];
    assert.equal(g2['1'].inputs.unet_name, 'minimax_h3_fl2va_pruned_fp8_scaled.safetensors');
    assert.equal(g2['2'].inputs.clip_name, 'qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors');
    assert.equal(g2['16'], undefined);
    assert.equal(g2['8'].inputs.sampler_name, 'res_multistep');
    assert.equal(g2['9'].inputs.scheduler, 'simple');
    assert.equal(g2['9'].inputs.steps, 20);
  } finally {
    server.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('WebAsset studio prefers 24GB pruned_w6a8 H3 + int8 video VAE + official 4-step Turbo LoRA and respects steps override', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-comfy-w6a8-'));
  const submitted = [];

  const mockComfy = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/object_info/CheckpointLoaderSimple') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
      return;
    }
    if (u.pathname === '/object_info/UNETLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        UNETLoader: {
          input: {
            required: {
              unet_name: [[
                'minimax_h3_fl2va_int8_convrot.safetensors',
                'minimax_h3_fl2va_pruned_fp8_scaled.safetensors',
                'minimax_h3_fl2va_pruned_w6a8.safetensors',
              ]],
            },
          },
        },
      }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        CLIPLoader: { input: { required: { clip_name: [['qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors']] } } },
      }));
      return;
    }
    if (u.pathname === '/object_info/VAELoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        VAELoader: {
          input: {
            required: {
              vae_name: [[
                'minimax_h3_audio_vae_fp32.safetensors',
                'minimax_h3_video_vae_fp16.safetensors',
                'minimax_h3_video_vae_int8_convrot.safetensors',
              ]],
            },
          },
        },
      }));
      return;
    }
    if (u.pathname === '/object_info/LoraLoaderModelOnly') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        LoraLoaderModelOnly: {
          input: {
            required: {
              lora_name: [[
                'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors',
                'minimax_h3_turbo_v4_step600_comfyui_T8-convert.safetensors',
              ]],
            },
          },
        },
      }));
      return;
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      submitted.push(JSON.parse(Buffer.concat(chunks).toString('utf8')).prompt);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: `w6a8-${submitted.length}` }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;
  const server = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });

    await fetch(`${base}/api/comfy/generate/video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '海浪拍打沙滩', duration: 3 }),
    });
    const g1 = submitted[0];
    assert.equal(g1['1'].inputs.unet_name, 'minimax_h3_fl2va_pruned_w6a8.safetensors');
    assert.equal(g1['3'].inputs.vae_name, 'minimax_h3_video_vae_int8_convrot.safetensors');
    assert.equal(g1['16'].inputs.lora_name, 'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors');
    assert.equal(g1['9'].inputs.steps, 4);

    await fetch(`${base}/api/comfy/generate/video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '海浪拍打沙滩', duration: 3, steps: 8 }),
    });
    assert.equal(submitted[1]['9'].inputs.steps, 8);
  } finally {
    server.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('extractComfyExecutionDurationMs excludes queue time and DELETE removes history + output file', async () => {
  assert.equal(extractComfyExecutionDurationMs({
    status: {
      messages: [
        ['execution_start', { timestamp: 1795863012401 }],
        ['execution_cached', { timestamp: 1795863012402 }],
        ['execution_success', { timestamp: 1795863041452 }],
      ],
    },
  }), 29051);
  assert.equal(extractComfyExecutionDurationMs({ status: { messages: [] } }), null);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-comfy-del-'));
  let queuePhase = 'queued';
  const mockComfy = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/object_info/CheckpointLoaderSimple') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [[]] } } } }));
      return;
    }
    if (u.pathname === '/object_info/UNETLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ UNETLoader: { input: { required: { unet_name: [['qwen_image_2.1_turbo_int8_convrot.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CLIPLoader: { input: { required: { clip_name: [['qwen3vl_8b_w4a8.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/VAELoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ VAELoader: { input: { required: { vae_name: [['qwen_image_2.1_vae_bf16.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      for await (const _c of req) { /* drain */ }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: 'q-pid-1' }));
      return;
    }
    if (u.pathname === '/queue') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        queue_running: queuePhase === 'running' ? [[0, 'q-pid-1']] : [],
        queue_pending: queuePhase === 'queued' ? [[0, 'q-pid-1']] : [],
      }));
      return;
    }
    if (u.pathname === '/history/q-pid-1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (queuePhase !== 'done') {
        res.end(JSON.stringify({}));
        return;
      }
      res.end(JSON.stringify({
        'q-pid-1': {
          status: {
            status_str: 'success',
            messages: [
              ['execution_start', { timestamp: 2000000 }],
              ['execution_success', { timestamp: 2012345 }],
            ],
          },
          outputs: { '9': { images: [{ filename: 'q-pid-1.png', subfolder: '', type: 'output' }] } },
        },
      }));
      return;
    }
    if (u.pathname === '/view') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(tinyPng);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;
  const server = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });
    const genRes = await (await fetch(`${base}/api/comfy/generate/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '夕阳下的海边', width: 768, height: 768 }),
    })).json();
    assert.equal(genRes.model, 'Qwen2.1');

    const queuedPoll = await (await fetch(`${base}/api/comfy/jobs/q-pid-1`)).json();
    assert.equal(queuedPoll.status, 'queued');
    assert.equal(queuedPoll.elapsedMs, null);

    queuePhase = 'running';
    const runningPoll = await (await fetch(`${base}/api/comfy/jobs/q-pid-1`)).json();
    assert.equal(runningPoll.status, 'running');
    assert.equal(typeof runningPoll.elapsedMs, 'number');

    queuePhase = 'done';
    const donePoll = await (await fetch(`${base}/api/comfy/jobs/q-pid-1`)).json();
    assert.equal(donePoll.status, 'done');
    assert.equal(donePoll.item.model, 'Qwen2.1');
    assert.equal(donePoll.item.durationMs, 12345);

    const delRes = await fetch(`${base}/api/comfy/history/${encodeURIComponent(donePoll.item.id)}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    assert.equal((await fetch(`${base}${donePoll.item.url}`)).status, 404);
    assert.equal((await fetch(`${base}/api/comfy/history/${encodeURIComponent(donePoll.item.id)}`, { method: 'DELETE' })).status, 404);
  } finally {
    server.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('image prompt builders and API support reference images with Qwen2.1 and FLUX fallback', async () => {
  const qwenRef = buildQwenImage21Prompt({
    unetName: 'qwen_image_2.1_turbo_int8_convrot.safetensors',
    clipName: 'qwen3vl_8b_w4a8.safetensors',
    vaeName: 'qwen_image_2.1_vae_bf16.safetensors',
    prompt: '保持人物姿态，换为夕阳海边背景',
    uploadedImageName: 'ref.png',
    seed: 11,
  });
  assert.equal(qwenRef['10'].class_type, 'LoadImage');
  assert.equal(qwenRef['10'].inputs.image, 'ref.png');
  assert.deepEqual(qwenRef['5'].inputs.vae, ['4', 0]);
  assert.deepEqual(qwenRef['5'].inputs['images.image_1'], ['10', 0]);
  assert.equal(qwenRef['7'].inputs.denoise, 1.0);

  const fluxRef = buildFluxImagePrompt({
    ckptName: 'flux1-schnell-fp8.safetensors',
    prompt: 'sunset',
    uploadedImageName: 'ref.png',
    seed: 14,
  });
  assert.equal(fluxRef['8'].class_type, 'LoadImage');
  assert.equal(fluxRef['10'].class_type, 'VAEEncode');
  assert.deepEqual(fluxRef['5'].inputs.latent_image, ['10', 0]);
  assert.equal(fluxRef['5'].inputs.denoise, 0.68);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-comfy-imgref-'));
  const submitted = [];
  let uploadCount = 0;
  const mockComfy = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/object_info/CheckpointLoaderSimple') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [[]] } } } }));
      return;
    }
    if (u.pathname === '/object_info/UNETLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ UNETLoader: { input: { required: { unet_name: [['qwen_image_2.1_turbo_int8_convrot.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CLIPLoader: { input: { required: { clip_name: [['qwen3vl_8b_w4a8.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/VAELoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ VAELoader: { input: { required: { vae_name: [['qwen_image_2.1_vae_bf16.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/upload/image' && req.method === 'POST') {
      for await (const _c of req) { /* drain */ }
      uploadCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: `imgref-${uploadCount}.png`, subfolder: '', type: 'input' }));
      return;
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      submitted.push(JSON.parse(Buffer.concat(chunks).toString('utf8')).prompt);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: `imgref-pid-${submitted.length}` }));
      return;
    }
    if (u.pathname.startsWith('/history/')) {
      const pid = u.pathname.slice('/history/'.length);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        [pid]: {
          status: { status_str: 'success' },
          outputs: { '9': { images: [{ filename: `${pid}.png`, subfolder: '', type: 'output' }] } },
        },
      }));
      return;
    }
    if (u.pathname === '/view') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(tinyPng);
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;
  const server = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });
    const imageDataUrl = `data:image/png;base64,${tinyPng.toString('base64')}`;
    const qRes = await (await fetch(`${base}/api/comfy/generate/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '换装成红色连衣裙', imageDataUrl, width: 736, height: 736 }),
    })).json();
    assert.equal(qRes.promptId, 'imgref-pid-1');
    assert.equal(uploadCount, 1);
    assert.equal(submitted[0]['10'].inputs.image, 'imgref-1.png');
    assert.deepEqual(submitted[0]['5'].inputs['images.image_1'], ['10', 0]);

    const doneJob = await (await fetch(`${base}/api/comfy/jobs/imgref-pid-1`)).json();
    assert.equal(doneJob.status, 'done');

    const sRes = await (await fetch(`${base}/api/comfy/generate/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '', localAssetId: doneJob.item.id, width: 736, height: 736 }),
    })).json();
    assert.equal(sRes.promptId, 'imgref-pid-2');
    assert.equal(uploadCount, 2);
    assert.equal(submitted[1]['10'].inputs.image, 'imgref-2.png');
    assert.deepEqual(submitted[1]['5'].inputs['images.image_1'], ['10', 0]);
  } finally {
    server.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('job polling marks transient ComfyUI 502 errors retryable and execution errors non-retryable', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-comfy-retry-'));
  let mode = 'upstream-502';
  const mockComfy = createServer((req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname.startsWith('/object_info/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
      return;
    }
    if (u.pathname.startsWith('/history/')) {
      if (mode === 'upstream-502') {
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'tunnel busy' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        'err-pid': {
          status: { status_str: 'error', messages: [['execution_error', { exception_message: 'OOM' }]] },
        },
      }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;
  const server = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });
    const transientRes = await fetch(`${base}/api/comfy/jobs/err-pid`);
    assert.equal(transientRes.status, 502);
    const transientJson = await transientRes.json();
    assert.equal(transientJson.status, 'error');
    assert.equal(transientJson.retryable, true);

    mode = 'exec-error';
    const execRes = await fetch(`${base}/api/comfy/jobs/err-pid`);
    assert.equal(execRes.status, 200);
    const execJson = await execRes.json();
    assert.equal(execJson.status, 'error');
    assert.equal(execJson.retryable, false);
  } finally {
    server.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('consecutive queued image submissions reuse cached ComfyUI models without re-probing object_info', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-comfy-cache-'));
  let objectInfoHits = 0;
  let promptSeq = 0;
  const mockComfy = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname.startsWith('/object_info/')) {
      objectInfoHits += 1;
      if (u.pathname === '/object_info/UNETLoader') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ UNETLoader: { input: { required: { unet_name: [['qwen_image_2.1_turbo_int8_convrot.safetensors']] } } } }));
        return;
      }
      if (u.pathname === '/object_info/CLIPLoader') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ CLIPLoader: { input: { required: { clip_name: [['qwen3vl_8b_w4a8.safetensors']] } } } }));
        return;
      }
      if (u.pathname === '/object_info/VAELoader') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ VAELoader: { input: { required: { vae_name: [['qwen_image_2.1_vae_bf16.safetensors']] } } } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
      return;
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      for await (const _c of req) { /* drain */ }
      promptSeq += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: `queue-pid-${promptSeq}` }));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;
  const server = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });
    const hitsAfterConnect = objectInfoHits;
    assert.ok(hitsAfterConnect >= 4);

    const r1 = await (await fetch(`${base}/api/comfy/generate/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '宁静的山湖', width: 736, height: 736 }),
    })).json();
    const r2 = await (await fetch(`${base}/api/comfy/generate/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '宁静的山湖', width: 736, height: 736 }),
    })).json();
    assert.equal(r1.promptId, 'queue-pid-1');
    assert.equal(r2.promptId, 'queue-pid-2');
    assert.equal(objectInfoHits, hitsAfterConnect);

    // Simulate WebAsset server restart: a fresh handler sharing the same cacheDir still reuses persisted models
    const restartedServer = createWebAssetServer({
      siteRoot: root,
      imageRoot: path.join(dir, 'assets'),
      characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
      gamesRoot: path.join(dir, 'games'),
      comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
    });
    await new Promise((resolve) => restartedServer.listen(0, '127.0.0.1', resolve));
    const restartedBase = `http://127.0.0.1:${restartedServer.address().port}`;
    try {
      const r3 = await (await fetch(`${restartedBase}/api/comfy/generate/image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: '高山日出', width: 736, height: 736 }),
      })).json();
      assert.equal(r3.promptId, 'queue-pid-3');
      assert.equal(objectInfoHits, hitsAfterConnect);
    } finally {
      restartedServer.closeAllConnections?.();
      await new Promise((resolve) => restartedServer.close(resolve));
    }
  } finally {
    server.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('pending jobs persist across server restarts, sync with ComfyUI /queue, and clear stale missing jobs', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-comfy-pending-'));
  let runningIds = ['p-pid-1'];
  let pendingIds = ['p-pid-2'];
  const interruptedIds = [];
  const deletedQueueIds = [];
  let submitSeq = 0;

  const mockComfy = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/object_info/UNETLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ UNETLoader: { input: { required: { unet_name: [['qwen_image_2.1_turbo_int8_convrot.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CLIPLoader: { input: { required: { clip_name: [['qwen3vl_8b_w4a8.safetensors']] } } } }));
      return;
    }
    if (u.pathname === '/object_info/VAELoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ VAELoader: { input: { required: { vae_name: [['qwen_image_2.1_vae_bf16.safetensors']] } } } }));
      return;
    }
    if (u.pathname.startsWith('/object_info/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
      return;
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      for await (const _c of req) { /* drain */ }
      submitSeq += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: `p-pid-${submitSeq}` }));
      return;
    }
    if (u.pathname === '/interrupt' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (body.prompt_id) interruptedIds.push(body.prompt_id);
      runningIds = runningIds.filter((id) => id !== body.prompt_id);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (u.pathname === '/queue' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (Array.isArray(body.delete)) {
        deletedQueueIds.push(...body.delete);
        pendingIds = pendingIds.filter((id) => !body.delete.includes(id));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (u.pathname === '/queue') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        queue_running: runningIds.map((id) => [0, id]),
        queue_pending: pendingIds.map((id) => [1, id]),
      }));
      return;
    }
    if (u.pathname.startsWith('/history/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;
  const server1 = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
  });
  await new Promise((resolve) => server1.listen(0, '127.0.0.1', resolve));
  const base1 = `http://127.0.0.1:${server1.address().port}`;
  try {
    await fetch(`${base1}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });
    await fetch(`${base1}/api/comfy/generate/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '任务一', width: 736, height: 736 }),
    });
    await fetch(`${base1}/api/comfy/generate/image`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '任务二', width: 736, height: 736 }),
    });
  } finally {
    server1.closeAllConnections?.();
    await new Promise((resolve) => server1.close(resolve));
  }

  // Simulate server restart + refresh: pending jobs survive in pending.json and sync running/queued
  const server2 = createWebAssetServer({
    siteRoot: root,
    imageRoot: path.join(dir, 'assets'),
    characterCatalog: path.join(dir, 'assets', 'characters', 'index.json'),
    gamesRoot: path.join(dir, 'games'),
    comfyStudioCacheDir: path.join(dir, 'comfy-cache'),
  });
  await new Promise((resolve) => server2.listen(0, '127.0.0.1', resolve));
  const base2 = `http://127.0.0.1:${server2.address().port}`;
  try {
    const cfg = await (await fetch(`${base2}/api/comfy/config`)).json();
    assert.equal(cfg.pending.length, 2);
    const j1 = cfg.pending.find((x) => x.promptId === 'p-pid-1');
    const j2 = cfg.pending.find((x) => x.promptId === 'p-pid-2');
    assert.equal(j1.status, 'running');
    assert.equal(typeof j1.runningAtMs, 'number');
    assert.equal(j2.status, 'queued');

    // Deleting running job interrupts ComfyUI; deleting queued job removes from ComfyUI /queue
    const delRunning = await fetch(`${base2}/api/comfy/history/job-p-pid-1`, { method: 'DELETE' });
    assert.equal(delRunning.status, 200);
    assert.deepEqual(interruptedIds, ['p-pid-1']);

    const delPending = await fetch(`${base2}/api/comfy/history/job-p-pid-2`, { method: 'DELETE' });
    assert.equal(delPending.status, 200);
    assert.deepEqual(deletedQueueIds, ['p-pid-2']);
    const cfgAfterDel = await (await fetch(`${base2}/api/comfy/config`)).json();
    assert.equal(cfgAfterDel.pending.some((x) => x.promptId === 'p-pid-1' || x.promptId === 'p-pid-2'), false);

    // Missing job (>15s or unknown promptId) is automatically cleaned up as non-retryable error
    const missingRes = await (await fetch(`${base2}/api/comfy/jobs/unknown-lost-pid`)).json();
    assert.equal(missingRes.status, 'error');
    assert.equal(missingRes.retryable, false);
  } finally {
    server2.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => server2.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('buildMiniMaxH3RefVideoPrompt wires LoadVideo -> GetVideoComponents -> MiniMaxH3ReferenceToVideo and auto-tags prompt', () => {
  const r2v = buildMiniMaxH3RefVideoPrompt({
    unetName: 'minimax_h3_ref2va_pruned_w6a8.safetensors',
    clipName: 'qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors',
    videoVaeName: 'minimax_h3_video_vae_int8_convrot.safetensors',
    audioVaeName: 'minimax_h3_audio_vae_fp32.safetensors',
    prompt: '把动作迁移到角色身上',
    width: 470,
    height: 490,
    duration: 3,
    seed: 12,
    uploadedVideoName: 'wm.mp4',
    uploadedImageName: 'char.png',
    uploadedSceneImageName: 'scene.png',
    loraName: 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors',
  });
  assert.equal(r2v['5'].class_type, 'MiniMaxH3ReferenceToVideo');
  assert.equal(r2v['5'].inputs.width, 480);
  assert.equal(r2v['5'].inputs.height, 480);
  assert.equal(r2v['5'].inputs.length, 73);
  assert.equal(r2v['5'].inputs.ref_image_size, 'match');
  assert.ok(r2v['5'].inputs.prompt.includes('<Video 1>'));
  assert.ok(r2v['5'].inputs.prompt.includes('<Picture 1>'));
  assert.ok(r2v['5'].inputs.prompt.includes('<Picture 2>'));
  assert.ok(r2v['5'].inputs.prompt.includes('去除白模质感'));
  assert.deepEqual(r2v['5'].inputs['ref_videos.ref_video_1'], ['21', 0]);
  assert.deepEqual(r2v['5'].inputs['ref_images.ref_image_1'], ['15', 0]);
  assert.deepEqual(r2v['5'].inputs['ref_images.ref_image_2'], ['18', 0]);
  assert.equal(r2v['20'].class_type, 'LoadVideo');
  assert.equal(r2v['20'].inputs.file, 'wm.mp4');
  assert.equal(r2v['21'].class_type, 'GetVideoComponents');
  assert.deepEqual(r2v['21'].inputs.video, ['20', 0]);
  assert.equal(r2v['15'].class_type, 'LoadImage');
  assert.equal(r2v['18'].class_type, 'LoadImage');
  assert.equal(r2v['18'].inputs.image, 'scene.png');
  assert.equal(r2v['16'].inputs.lora_name, 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors');
  assert.equal(r2v['9'].inputs.steps, 4);
});

test('ref2va video routing, type=input filtering, and white-model preset/render endpoints work end-to-end', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-ref2va-wm-'));
  const fakeRepoRoot = path.join(dir, 'repo');
  const animRel = 'anim23/test/Idle.glb';
  await mkdir(path.join(fakeRepoRoot, 'assets', 'runtime', 'animation', 'index'), { recursive: true });
  await mkdir(path.join(fakeRepoRoot, 'assets', 'anim23', 'test'), { recursive: true });
  await writeFile(path.join(fakeRepoRoot, 'assets', animRel), Buffer.from('glTF'));
  await writeFile(
    path.join(fakeRepoRoot, 'assets', 'runtime', 'animation', 'index', 'anim-kits.json'),
    JSON.stringify({
      kits: [{ kitId: 'kit_demo', style: 'anime', description: '演示套件', locomotion: { idle: animRel } }],
    }),
  );

  const submitted = [];
  let hasRef2va = false;
  const mockComfy = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/object_info/CheckpointLoaderSimple') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [[]] } } } }));
      return;
    }
    if (u.pathname === '/object_info/UNETLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        UNETLoader: {
          input: {
            required: {
              unet_name: [hasRef2va
                ? ['minimax_h3_fl2va_pruned_w6a8.safetensors', 'minimax_h3_ref2va_pruned_w6a8.safetensors', 's3_ref2va_pruned_w6a8.safetensors']
                : ['minimax_h3_fl2va_pruned_w6a8.safetensors']],
            },
          },
        },
      }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        CLIPLoader: { input: { required: { clip_name: [['qwen3vl_32b_h3_ultra_uncensored_heretic_int8_convrot.safetensors']] } } },
      }));
      return;
    }
    if (u.pathname === '/object_info/VAELoader') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        VAELoader: { input: { required: { vae_name: [['minimax_h3_video_vae_int8_convrot.safetensors', 'minimax_h3_audio_vae_fp32.safetensors']] } } },
      }));
      return;
    }
    if (u.pathname === '/object_info/CLIPLoaderGGUF') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({}));
      return;
    }
    if (u.pathname === '/object_info/LoraLoaderModelOnly') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        LoraLoaderModelOnly: {
          input: {
            required: {
              lora_name: [['minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors', 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors']],
            },
          },
        },
      }));
      return;
    }
    if (u.pathname === '/upload/image' && req.method === 'POST') {
      for await (const _c of req) { /* drain */ }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'uploaded-wm.mp4', subfolder: '', type: 'input' }));
      return;
    }
    if (u.pathname === '/prompt' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      submitted.push(JSON.parse(Buffer.concat(chunks).toString('utf8')).prompt);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: 'r2v-pid-1' }));
      return;
    }
    if (u.pathname === '/history/r2v-pid-1') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        'r2v-pid-1': {
          outputs: {
            '20': { images: [{ filename: 'uploaded-wm.mp4', subfolder: '', type: 'input' }] },
            '14': { images: [{ filename: 'real-r2v-out.mp4', subfolder: 'video', type: 'output' }] },
          },
          status: {
            status_str: 'success',
            messages: [
              ['execution_start', { timestamp: 2000 }],
              ['execution_success', { timestamp: 25000 }],
            ],
          },
        },
      }));
      return;
    }
    if (u.pathname === '/view') {
      const filename = u.searchParams.get('filename');
      res.writeHead(200, { 'Content-Type': 'video/mp4' });
      res.end(filename === 'real-r2v-out.mp4' ? Buffer.from('REAL_R2V_OUTPUT') : Buffer.from('WRONG_INPUT'));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
  const comfyUrl = `http://127.0.0.1:${mockComfy.address().port}`;
  const renderedCalls = [];
  const handler = createComfyStudioHandler({
    siteRoot: root,
    cacheDir: path.join(dir, 'comfy-cache'),
    repoRoot: fakeRepoRoot,
    renderWhiteModelImpl: async (opts) => {
      renderedCalls.push(opts);
      await writeFile(opts.outMp4Path, fakeMp4);
    },
  });
  const studioServer = createServer(handler);
  await new Promise((resolve) => studioServer.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${studioServer.address().port}`;

  try {
    // Presets list includes flattened kit slots
    const presets = await (await fetch(`${base}/api/comfy/white-model/presets`)).json();
    assert.equal(presets.kits.length, 1);
    assert.equal(presets.kits[0].animations[0].relPath, animRel);
    assert.equal(presets.cameras.length, 5);
    assert.equal(presets.scenes.length, 4);

    // Path traversal is rejected
    const badWm = await fetch(`${base}/api/comfy/white-model/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath: '../secret.glb' }),
    });
    assert.equal(badWm.status, 404);

    // Render white model writes MP4 to outputs + history
    const wmRes = await (await fetch(`${base}/api/comfy/white-model/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relPath: animRel, slot: 'locomotion.idle', camera: 'low', scene: 'corridor', width: 480, height: 480, duration: 3 }),
    })).json();
    assert.equal(wmRes.ok, true);
    assert.equal(wmRes.item.model, '白模');
    assert.ok(wmRes.item.prompt.includes('走廊'));
    assert.ok(wmRes.item.prompt.includes('仰拍'));
    assert.equal(renderedCalls[0].frames, 73);
    assert.equal(renderedCalls[0].camera, 'low');
    assert.equal(renderedCalls[0].scene, 'corridor');

    // Missing ref2va UNet returns clear 400 error
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });
    const missingRef2va = await fetch(`${base}/api/comfy/generate/video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '换装动作', localVideoAssetId: wmRes.item.id }),
    });
    assert.equal(missingRef2va.status, 400);
    assert.equal((await missingRef2va.json()).error, 'MISSING_H3_REF2VA');

    // Once ref2va is present (force-refresh config), routes to MiniMaxH3ReferenceToVideo + filters out type=input output
    hasRef2va = true;
    await fetch(`${base}/api/comfy/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: comfyUrl }),
    });
    const r2vSub = await (await fetch(`${base}/api/comfy/generate/video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '换装动作',
        localVideoAssetId: wmRes.item.id,
        videoModel: 'h3',
        imageDataUrl: `data:image/png;base64,${tinyPng.toString('base64')}`,
        width: 480,
        height: 480,
        steps: 4,
      }),
    })).json();
    assert.equal(r2vSub.ok, true);
    assert.equal(r2vSub.model, 'MiniMax H3 R2V');
    assert.equal(submitted[0]['1'].inputs.unet_name, 'minimax_h3_ref2va_pruned_w6a8.safetensors');
    assert.equal(submitted[0]['16'].inputs.lora_name, 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors');
    assert.equal(submitted[0]['5'].class_type, 'MiniMaxH3ReferenceToVideo');
    assert.deepEqual(submitted[0]['5'].inputs['ref_images.ref_image_1'], ['15', 0]);

    const s3Sub = await (await fetch(`${base}/api/comfy/generate/video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '海风吹拂长发',
        width: 480,
        height: 480,
        duration: 5,
      }),
    })).json();
    assert.equal(s3Sub.ok, true);
    assert.equal(s3Sub.model, 'Sulphur-3');
    assert.equal(submitted[1]['1'].inputs.unet_name, 's3_ref2va_pruned_w6a8.safetensors');
    assert.equal(submitted[1]['9'].inputs.steps, 4);
    assert.equal(submitted[1]['16'].inputs.lora_name, 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors');
    assert.equal(submitted[1]['20'], undefined);

    // Standalone white-models folder listing, static serving, reference-video upload, and delete
    const wmDir = path.join(dir, 'comfy-cache', 'white-models');
    await mkdir(wmDir, { recursive: true });
    await writeFile(path.join(wmDir, 'standup_demo.mp4'), Buffer.from('WM_MP4_BYTES'));
    const wmList = await (await fetch(`${base}/api/comfy/white-models`)).json();
    assert.equal(wmList.ok, true);
    assert.equal(wmList.items.length, 1);
    assert.equal(wmList.items[0].filename, 'standup_demo.mp4');
    assert.equal(await (await fetch(`${base}${wmList.items[0].url}`)).text(), 'WM_MP4_BYTES');

    const wmRefSub = await (await fetch(`${base}/api/comfy/generate/video`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: '动作替换',
        localWhiteModelFile: 'standup_demo.mp4',
        width: 480,
        height: 480,
      }),
    })).json();
    assert.equal(wmRefSub.ok, true);
    assert.equal(wmRefSub.model, 'Sulphur-3 R2V');
    assert.equal(submitted[2]['1'].inputs.unet_name, 's3_ref2va_pruned_w6a8.safetensors');
    assert.equal(submitted[2]['9'].inputs.steps, 4);
    assert.equal(submitted[2]['20'].class_type, 'LoadVideo');

    const wmDel = await fetch(`${base}/api/comfy/white-models/standup_demo.mp4`, { method: 'DELETE' });
    assert.equal(wmDel.status, 200);
    assert.equal((await (await fetch(`${base}/api/comfy/white-models`)).json()).items.length, 0);

    const job = await (await fetch(`${base}/api/comfy/jobs/r2v-pid-1`)).json();
    assert.equal(job.status, 'done');
    assert.equal(job.item.durationMs, 23000);
    const mp4Body = await (await fetch(`${base}${job.item.url}`)).text();
    assert.equal(mp4Body, 'REAL_R2V_OUTPUT');
  } finally {
    studioServer.closeAllConnections?.();
    mockComfy.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => studioServer.close(resolve)),
      new Promise((resolve) => mockComfy.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});


test('WebAsset studio exposes local LLM status and chat endpoints with <think> parsing and offline 503', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'webasset-llm-'));
  const receivedPayloads = [];
  const mockLlm = createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1');
    if (u.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
      return;
    }
    if (u.pathname === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'Qwen3.8-27B-abliterated' }] }));
      return;
    }
    if (u.pathname === '/v1/chat/completions' && req.method === 'POST') {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const parsedPayload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      receivedPayloads.push(parsedPayload);
      if (parsedPayload.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        res.write('data: {"model":"Qwen3.8-27B-abliterated","choices":[{"delta":{"reasoning_content":"流式思考"}}]}\n\n');
        res.write('data: {"model":"Qwen3.8-27B-abliterated","choices":[{"delta":{"content":"流式"}}]}\n\n');
        res.write('data: {"model":"Qwen3.8-27B-abliterated","choices":[{"delta":{"content":"回复"}}]}\n\n');
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        model: 'Qwen3.8-27B-abliterated',
        choices: [{
          message: {
            content: '<think>分析问题中</think>\n这是清理后的中文回复。',
          },
        }],
        usage: { prompt_tokens: 12, completion_tokens: 8 },
      }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => mockLlm.listen(0, '127.0.0.1', resolve));
  const llmUrl = `http://127.0.0.1:${mockLlm.address().port}`;
  const onlineHandler = createComfyStudioHandler({
    siteRoot: root,
    cacheDir: path.join(dir, 'cache-on'),
    llmBaseUrl: llmUrl,
  });
  const onlineServer = createServer(onlineHandler);
  await new Promise((resolve) => onlineServer.listen(0, '127.0.0.1', resolve));
  const onlineBase = `http://127.0.0.1:${onlineServer.address().port}`;

  // Offline handler pointing to guaranteed-closed port
  const probeClosed = createServer();
  await new Promise((resolve) => probeClosed.listen(0, '127.0.0.1', resolve));
  const offlinePort = probeClosed.address().port;
  await new Promise((resolve) => probeClosed.close(resolve));
  const offlineHandler = createComfyStudioHandler({
    siteRoot: root,
    cacheDir: path.join(dir, 'cache-off'),
    llmBaseUrl: `http://127.0.0.1:${offlinePort}`,
  });
  const offlineServer = createServer(offlineHandler);
  await new Promise((resolve) => offlineServer.listen(0, '127.0.0.1', resolve));
  const offlineBase = `http://127.0.0.1:${offlineServer.address().port}`;

  try {
    const statusOk = await (await fetch(`${onlineBase}/api/comfy/llm/status`)).json();
    assert.equal(statusOk.ok, true);
    assert.equal(statusOk.connected, true);
    assert.equal(statusOk.model, 'Qwen3.8-27B-abliterated');

    const emptyChat = await fetch(`${onlineBase}/api/comfy/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [] }),
    });
    assert.equal(emptyChat.status, 400);

    const chatRes = await (await fetch(`${onlineBase}/api/comfy/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemPrompt: '你是提示词助手',
        messages: [{ role: 'user', content: '你好' }],
        maxTokens: 256,
      }),
    })).json();
    assert.equal(chatRes.ok, true);
    assert.equal(chatRes.thinking, '分析问题中');
    assert.equal(chatRes.reply, '这是清理后的中文回复。');
    assert.equal(receivedPayloads[0].messages[0].role, 'system');
    assert.equal(receivedPayloads[0].messages[1].content, '你好');

    // SSE streaming mode + persistent chat sessions CRUD
    const sseRes = await fetch(`${onlineBase}/api/comfy/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'user', content: '流式测试' }],
        stream: true,
      }),
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/);
    const sseText = await sseRes.text();
    assert.match(sseText, /"reasoning":"流式思考"/);
    assert.match(sseText, /"content":"流式"/);
    assert.match(sseText, /"content":"回复"/);
    assert.match(sseText, /"type":"done"/);

    const savedChat = await (await fetch(`${onlineBase}/api/comfy/llm/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { role: 'user', content: '第一轮问题标题' },
          { role: 'assistant', content: '流式回复', thinking: '流式思考' },
        ],
      }),
    })).json();
    assert.equal(savedChat.ok, true);
    assert.equal(savedChat.chat.title, '第一轮问题标题');
    const listedChats = await (await fetch(`${onlineBase}/api/comfy/llm/chats`)).json();
    assert.equal(listedChats.chats.length, 1);
    assert.equal(listedChats.chats[0].messages.length, 2);
    const delChat = await fetch(`${onlineBase}/api/comfy/llm/chats/${encodeURIComponent(savedChat.chat.id)}`, { method: 'DELETE' });
    assert.equal(delChat.status, 200);
    assert.equal((await (await fetch(`${onlineBase}/api/comfy/llm/chats`)).json()).chats.length, 0);

    const offChat = await fetch(`${offlineBase}/api/comfy/llm/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(offChat.status, 503);
      assert.equal((await offChat.json()).error, 'LLM_UNAVAILABLE');

    // Auto VRAM handoff: image/video generation calls POST /admin/unload before ComfyUI /prompt
    const callOrder = [];
    const mockHandoffComfy = createServer(async (req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/object_info/CheckpointLoaderSimple') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ CheckpointLoaderSimple: { input: { required: { ckpt_name: [['flux1-schnell-fp8.safetensors']] } } } }));
        return;
      }
      if (u.pathname.startsWith('/object_info/')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({}));
        return;
      }
      if (u.pathname === '/prompt' && req.method === 'POST') {
        for await (const _c of req) { /* drain */ }
        callOrder.push('comfy:/prompt');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ prompt_id: 'handoff-pid-1' }));
        return;
      }
      res.writeHead(404).end();
    });
    const mockHandoffLlm = createServer(async (req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/health' || u.pathname === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', data: [{ id: 'Qwen3.8-27B-abliterated' }] }));
        return;
      }
      if (u.pathname === '/admin/unload' && req.method === 'POST') {
        callOrder.push('llm:/admin/unload');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, unloaded: true }));
        return;
      }
      res.writeHead(404).end();
    });
    await Promise.all([
      new Promise((resolve) => mockHandoffComfy.listen(0, '127.0.0.1', resolve)),
      new Promise((resolve) => mockHandoffLlm.listen(0, '127.0.0.1', resolve)),
    ]);
    const handoffServer = createServer(createComfyStudioHandler({
      siteRoot: root,
      cacheDir: path.join(dir, 'cache-handoff'),
    }));
    await new Promise((resolve) => handoffServer.listen(0, '127.0.0.1', resolve));
    const handoffBase = `http://127.0.0.1:${handoffServer.address().port}`;
    try {
      await fetch(`${handoffBase}/api/comfy/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: `http://127.0.0.1:${mockHandoffComfy.address().port}` }),
      });
      await fetch(`${handoffBase}/api/comfy/llm/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: `http://127.0.0.1:${mockHandoffLlm.address().port}` }),
      });
      const genHandoffRes = await fetch(`${handoffBase}/api/comfy/generate/image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'a sunset over mountains', width: 768, height: 768 }),
      });
      assert.equal(genHandoffRes.status, 200);
      assert.deepEqual(callOrder, ['llm:/admin/unload', 'comfy:/prompt']);
    } finally {
      handoffServer.closeAllConnections?.();
      mockHandoffComfy.closeAllConnections?.();
      mockHandoffLlm.closeAllConnections?.();
      await Promise.all([
        new Promise((resolve) => handoffServer.close(resolve)),
        new Promise((resolve) => mockHandoffComfy.close(resolve)),
        new Promise((resolve) => mockHandoffLlm.close(resolve)),
      ]);
    }

    // Dynamic LLM config endpoint preserves ComfyUI URL and resolves saved llmUrl
    const dynCacheDir = path.join(dir, 'cache-dyn');
    const dynServer = createServer(createComfyStudioHandler({
      siteRoot: root,
      cacheDir: dynCacheDir,
    }));
    await new Promise((resolve) => dynServer.listen(0, '127.0.0.1', resolve));
    const dynBase = `http://127.0.0.1:${dynServer.address().port}`;
    try {
      await mkdir(dynCacheDir, { recursive: true });
      await writeFile(path.join(dynCacheDir, 'config.json'), JSON.stringify({ url: 'https://keep-comfy.example.com' }));
      const badCfg = await fetch(`${dynBase}/api/comfy/llm/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: 'ftp://invalid-scheme' }),
      });
      assert.equal(badCfg.status, 400);

      const savedCfg = await (await fetch(`${dynBase}/api/comfy/llm/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: llmUrl }),
      })).json();
      assert.equal(savedCfg.ok, true);
      assert.equal(savedCfg.connected, true);
      assert.equal(savedCfg.url, llmUrl);
      assert.equal(savedCfg.model, 'Qwen3.8-27B-abliterated');

      const cfgFile = JSON.parse(await readFile(path.join(dynCacheDir, 'config.json'), 'utf8'));
      assert.equal(cfgFile.url, 'https://keep-comfy.example.com');
      assert.equal(cfgFile.llmUrl, llmUrl);

      const dynStatus = await (await fetch(`${dynBase}/api/comfy/llm/status`)).json();
      assert.equal(dynStatus.connected, true);
      assert.equal(dynStatus.url, llmUrl);
    } finally {
      dynServer.closeAllConnections?.();
      await new Promise((resolve) => dynServer.close(resolve));
    }
  } finally {
    onlineServer.closeAllConnections?.();
    offlineServer.closeAllConnections?.();
    mockLlm.closeAllConnections?.();
    await Promise.all([
      new Promise((resolve) => onlineServer.close(resolve)),
      new Promise((resolve) => offlineServer.close(resolve)),
      new Promise((resolve) => mockLlm.close(resolve)),
    ]);
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});