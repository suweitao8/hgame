import { execFile } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { createStaticHandler } from './server-core.mjs';

const execFileAsync = promisify(execFile);

function sendJson(response, status, data) {
  const body = Buffer.from(JSON.stringify(data));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  response.end(body);
}

async function readJsonBody(request, maxBytes = 60 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Request body too large');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  return text ? JSON.parse(text) : {};
}

function normalizeComfyUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('无效的 ComfyUI URL');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('仅支持 http:// 或 https:// 地址');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

export function snapH3Frames(seconds) {
  const raw = Math.max(5, Math.round(Number(seconds || 3) * 24));
  return raw + ((5 - (raw % 17) + 17) % 17);
}

export function resolveStudioDimensions(resolution = '720p', aspectRatio = '1:1') {
  const tier = String(resolution || '').toLowerCase();
  const base = tier === '1080p' ? 1080 : tier === '480p' ? 480 : 720;
  const parts = String(aspectRatio || '1:1').split(':').map(Number);
  const rw = Number.isFinite(parts[0]) && parts[0] > 0 ? parts[0] : 1;
  const rh = Number.isFinite(parts[1]) && parts[1] > 0 ? parts[1] : 1;
  const snap32 = (n) => Math.max(64, Math.round(n / 32) * 32);
  if (rw >= rh) {
    return { width: snap32(base * (rw / rh)), height: snap32(base) };
  }
  return { width: snap32(base), height: snap32(base * (rh / rw)) };
}

export async function translatePromptToEnglish(text, fetchImpl = fetch) {
  const raw = String(text || '').trim();
  if (!raw || !/[\u4e00-\u9fff]/.test(raw)) return raw;
  const providers = [
    async (signal) => {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=en&dt=t&q=${encodeURIComponent(raw)}`;
      const res = await fetchImpl(url, { signal });
      if (!res.ok) throw new Error(`google HTTP ${res.status}`);
      const data = await res.json();
      return Array.isArray(data?.[0])
        ? data[0].map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : '')).join('').trim()
        : '';
    },
    async (signal) => {
      const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(raw)}&langpair=zh-CN|en`;
      const res = await fetchImpl(url, { signal });
      if (!res.ok) throw new Error(`mymemory HTTP ${res.status}`);
      const data = await res.json();
      return typeof data?.responseData?.translatedText === 'string'
        ? data.responseData.translatedText.trim()
        : '';
    },
  ];
  for (const queryProvider of providers) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
      const translated = await queryProvider(controller.signal);
      if (translated) return translated;
    } catch (error) {
      console.warn('[ComfyStudio] translate failed:', error?.message || error);
    } finally {
      clearTimeout(timer);
    }
  }
  return raw;
}

function applyImg2ImgLatent(graph, {
  emptyLatentNodeId,
  samplerNodeId,
  startNodeId,
  uploadedImageName,
  vaeRef,
  width,
  height,
  denoise,
}) {
  if (!uploadedImageName) return graph;
  const resolvedDenoise = Math.min(1, Math.max(0.1, Number.isFinite(Number(denoise)) ? Number(denoise) : 0.68));
  const loadId = String(startNodeId);
  const scaleId = String(startNodeId + 1);
  const encodeId = String(startNodeId + 2);
  delete graph[emptyLatentNodeId];
  graph[loadId] = {
    class_type: 'LoadImage',
    inputs: { image: uploadedImageName },
  };
  graph[scaleId] = {
    class_type: 'ImageScale',
    inputs: {
      image: [loadId, 0],
      upscale_method: 'lanczos',
      width: Math.max(64, Math.round(Number(width) || 1024)),
      height: Math.max(64, Math.round(Number(height) || 1024)),
      crop: 'center',
    },
  };
  graph[encodeId] = {
    class_type: 'VAEEncode',
    inputs: { pixels: [scaleId, 0], vae: vaeRef },
  };
  graph[samplerNodeId].inputs.latent_image = [encodeId, 0];
  graph[samplerNodeId].inputs.denoise = resolvedDenoise;
  return graph;
}

export function buildFluxImagePrompt({
  ckptName,
  prompt,
  width = 1024,
  height = 1024,
  steps = 4,
  seed,
  uploadedImageName = null,
  denoise = 0.68,
}) {
  const resolvedSeed = Number.isFinite(Number(seed)) ? Math.trunc(Number(seed)) : Math.floor(Math.random() * 2 ** 31);
  const w = Math.max(64, Math.round(Number(width) || 1024));
  const h = Math.max(64, Math.round(Number(height) || 1024));
  const graph = {
    '1': {
      class_type: 'CheckpointLoaderSimple',
      inputs: { ckpt_name: ckptName },
    },
    '2': {
      class_type: 'CLIPTextEncode',
      inputs: { clip: ['1', 1], text: String(prompt || '') },
    },
    '3': {
      class_type: 'ConditioningZeroOut',
      inputs: { conditioning: ['2', 0] },
    },
    '4': {
      class_type: 'EmptySD3LatentImage',
      inputs: {
        width: w,
        height: h,
        batch_size: 1,
      },
    },
    '5': {
      class_type: 'KSampler',
      inputs: {
        model: ['1', 0],
        positive: ['2', 0],
        negative: ['3', 0],
        latent_image: ['4', 0],
        seed: resolvedSeed,
        steps: Math.max(1, Math.round(Number(steps) || 4)),
        cfg: 1.0,
        sampler_name: 'euler',
        scheduler: 'simple',
        denoise: 1.0,
      },
    },
    '6': {
      class_type: 'VAEDecode',
      inputs: { samples: ['5', 0], vae: ['1', 2] },
    },
    '7': {
      class_type: 'SaveImage',
      inputs: { images: ['6', 0], filename_prefix: 'studio/flux' },
    },
  };
  return applyImg2ImgLatent(graph, {
    emptyLatentNodeId: '4',
    samplerNodeId: '5',
    startNodeId: 8,
    uploadedImageName,
    vaeRef: ['1', 2],
    width: w,
    height: h,
    denoise,
  });
}

export function buildQwenImage21Prompt({
  unetName,
  clipName,
  vaeName,
  prompt,
  width = 1024,
  height = 1024,
  steps = 8,
  seed,
  clipLoaderClass = 'CLIPLoader',
  uploadedImageName = null,
}) {
  const resolvedSeed = Number.isFinite(Number(seed)) ? Math.trunc(Number(seed)) : Math.floor(Math.random() * 2 ** 31);
  const w = Math.max(64, Math.round(Number(width) || 1024));
  const h = Math.max(64, Math.round(Number(height) || 1024));
  const resolution = Math.max(256, Math.min(2048, Math.round(Math.max(w, h) / 32) * 32));
  const graph = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: unetName, weight_dtype: 'default' },
    },
    '2': {
      class_type: 'QwenImage21Cache',
      inputs: { model: ['1', 0], device: 'auto', dtype: 'default' },
    },
    '3': {
      class_type: clipLoaderClass,
      inputs: { clip_name: clipName, type: 'qwen_image' },
    },
    '4': {
      class_type: 'VAELoader',
      inputs: { vae_name: vaeName },
    },
    '5': {
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: ['3', 0],
        prompt: String(prompt || ''),
        negative_prompt: '',
        resolution,
      },
    },
    '6': {
      class_type: 'EmptyLatentImage',
      inputs: { width: w, height: h, batch_size: 1 },
    },
    '7': {
      class_type: 'KSampler',
      inputs: {
        model: ['2', 0],
        positive: ['5', 0],
        negative: ['5', 1],
        latent_image: ['6', 0],
        seed: resolvedSeed,
        steps: Math.max(1, Math.round(Number(steps) || 8)),
        cfg: 1.0,
        sampler_name: 'euler',
        scheduler: 'simple',
        denoise: 1.0,
      },
    },
    '8': {
      class_type: 'VAEDecode',
      inputs: { samples: ['7', 0], vae: ['4', 0] },
    },
    '9': {
      class_type: 'SaveImage',
      inputs: { images: ['8', 0], filename_prefix: 'studio/qwen21' },
    },
  };
  if (uploadedImageName) {
    graph['10'] = {
      class_type: 'LoadImage',
      inputs: { image: uploadedImageName },
    };
    graph['5'].inputs.vae = ['4', 0];
    graph['5'].inputs['images.image_1'] = ['10', 0];
  }
  return graph;
}

export function buildMiniMaxH3VideoPrompt({
  unetName,
  clipName,
  videoVaeName,
  audioVaeName,
  prompt,
  width = 608,
  height = 352,
  duration = 3,
  steps,
  seed,
  uploadedImageName = null,
  loraName = null,
  loraStrength = 1.0,
}) {
  const resolvedSeed = Number.isFinite(Number(seed)) ? Math.trunc(Number(seed)) : Math.floor(Math.random() * 2 ** 31);
  const useLora = Boolean(loraName);
  const resolvedSteps = Math.max(1, Math.round(Number(steps ?? (useLora ? 4 : 20)) || (useLora ? 4 : 20)));
  const snappedWidth = Math.max(64, Math.round((Number(width) || 608) / 32) * 32);
  const snappedHeight = Math.max(64, Math.round((Number(height) || 352) / 32) * 32);
  const modelRef = useLora ? ['16', 0] : ['1', 0];
  const graph = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: unetName, weight_dtype: 'default' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: clipName, type: 'minimax' },
    },
    '3': {
      class_type: 'VAELoader',
      inputs: { vae_name: videoVaeName },
    },
    '4': {
      class_type: 'VAELoader',
      inputs: { vae_name: audioVaeName },
    },
    '5': {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: {
        clip: ['2', 0],
        vae: ['3', 0],
        prompt: String(prompt || ''),
        width: snappedWidth,
        height: snappedHeight,
        length: snapH3Frames(duration),
        ...(uploadedImageName ? { first_frame: ['17', 0] } : {}),
      },
    },
    '6': {
      class_type: 'RandomNoise',
      inputs: { noise_seed: resolvedSeed },
    },
    '7': {
      class_type: 'BasicGuider',
      inputs: { model: modelRef, conditioning: ['5', 0] },
    },
    '8': {
      class_type: 'KSamplerSelect',
      inputs: { sampler_name: useLora ? 'euler' : 'res_multistep' },
    },
    '9': {
      class_type: 'BasicScheduler',
      inputs: {
        model: modelRef,
        scheduler: useLora ? 'beta' : 'simple',
        steps: resolvedSteps,
        denoise: 1.0,
      },
    },
    '10': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['6', 0],
        guider: ['7', 0],
        sampler: ['8', 0],
        sigmas: ['9', 0],
        latent_image: ['5', 1],
      },
    },
    '11': {
      class_type: 'VAEDecode',
      inputs: { samples: ['10', 0], vae: ['3', 0] },
    },
    '12': {
      class_type: 'VAEDecodeAudio',
      inputs: { samples: ['10', 0], vae: ['4', 0] },
    },
    '13': {
      class_type: 'CreateVideo',
      inputs: { images: ['11', 0], audio: ['12', 0], fps: 24 },
    },
    '14': {
      class_type: 'SaveVideo',
      inputs: { video: ['13', 0], filename_prefix: 'video/MiniMax_H3', format: 'mp4', codec: 'auto' },
    },
  };
  if (uploadedImageName) {
    graph['15'] = {
      class_type: 'LoadImage',
      inputs: { image: uploadedImageName },
    };
    graph['17'] = {
      class_type: 'ImageScale',
      inputs: {
        image: ['15', 0],
        upscale_method: 'lanczos',
        width: snappedWidth,
        height: snappedHeight,
        crop: 'center',
      },
    };
  }
  if (useLora) {
    graph['16'] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: {
        model: ['1', 0],
        lora_name: loraName,
        strength_model: Number.isFinite(Number(loraStrength)) ? Number(loraStrength) : 1.0,
      },
    };
  }
  return graph;
}

export function buildMiniMaxH3RefVideoPrompt({
  unetName,
  clipName,
  videoVaeName,
  audioVaeName,
  prompt,
  width = 480,
  height = 480,
  duration = 3,
  steps,
  seed,
  uploadedVideoName,
  uploadedImageName = null,
  uploadedSceneImageName = null,
  loraName = null,
  loraStrength = 1.0,
}) {
  const resolvedSeed = Number.isFinite(Number(seed)) ? Math.trunc(Number(seed)) : Math.floor(Math.random() * 2 ** 31);
  const useLora = Boolean(loraName);
  const resolvedSteps = Math.max(1, Math.round(Number(steps ?? (useLora ? 4 : 20)) || (useLora ? 4 : 20)));
  const snappedWidth = Math.max(64, Math.round((Number(width) || 480) / 32) * 32);
  const snappedHeight = Math.max(64, Math.round((Number(height) || 480) / 32) * 32);
  const modelRef = useLora ? ['16', 0] : ['1', 0];

  const basePrompt = String(prompt || '').trim();
  let resolvedPrompt = basePrompt;
  if (uploadedVideoName && !basePrompt.includes('<Video 1>')) {
    const parts = ['严格参照 <Video 1> 的人物动作节奏、空间透视与运镜轨迹'];
    if (uploadedImageName) parts.push('将白模替换为 <Picture 1> 的角色外观');
    if (uploadedSceneImageName) parts.push('场景氛围与光影参考 <Picture 2>');
    parts.push('去除白模质感');
    resolvedPrompt = basePrompt ? `${parts.join('，')}，${basePrompt}` : parts.join('，');
  } else {
    const prefixes = [];
    if (uploadedVideoName && !basePrompt.includes('<Video 1>')) prefixes.push('<Video 1>');
    if (uploadedImageName && !basePrompt.includes('<Picture 1>')) prefixes.push('<Picture 1>');
    if (uploadedSceneImageName && !basePrompt.includes('<Picture 2>')) prefixes.push('<Picture 2>');
    resolvedPrompt = [...prefixes, basePrompt].filter(Boolean).join(' ');
  }

  const refNodeInputs = {
    clip: ['2', 0],
    vae: ['3', 0],
    audio_vae: ['4', 0],
    prompt: resolvedPrompt,
    width: snappedWidth,
    height: snappedHeight,
    length: snapH3Frames(duration),
    ref_image_size: 'match',
    ...(uploadedVideoName ? { 'ref_videos.ref_video_1': ['21', 0] } : {}),
    ...(uploadedImageName ? { 'ref_images.ref_image_1': ['15', 0] } : {}),
    ...(uploadedSceneImageName ? { 'ref_images.ref_image_2': ['18', 0] } : {}),
  };

  const graph = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: unetName, weight_dtype: 'default' },
    },
    '2': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: clipName, type: 'minimax' },
    },
    '3': {
      class_type: 'VAELoader',
      inputs: { vae_name: videoVaeName },
    },
    '4': {
      class_type: 'VAELoader',
      inputs: { vae_name: audioVaeName },
    },
    '5': {
      class_type: 'MiniMaxH3ReferenceToVideo',
      inputs: refNodeInputs,
    },
    '6': {
      class_type: 'RandomNoise',
      inputs: { noise_seed: resolvedSeed },
    },
    '7': {
      class_type: 'BasicGuider',
      inputs: { model: modelRef, conditioning: ['5', 0] },
    },
    '8': {
      class_type: 'KSamplerSelect',
      inputs: { sampler_name: useLora ? 'euler' : 'res_multistep' },
    },
    '9': {
      class_type: 'BasicScheduler',
      inputs: {
        model: modelRef,
        scheduler: useLora ? 'beta' : 'simple',
        steps: resolvedSteps,
        denoise: 1.0,
      },
    },
    '10': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['6', 0],
        guider: ['7', 0],
        sampler: ['8', 0],
        sigmas: ['9', 0],
        latent_image: ['5', 1],
      },
    },
    '11': {
      class_type: 'VAEDecode',
      inputs: { samples: ['10', 0], vae: ['3', 0] },
    },
    '12': {
      class_type: 'VAEDecodeAudio',
      inputs: { samples: ['10', 0], vae: ['4', 0] },
    },
    '13': {
      class_type: 'CreateVideo',
      inputs: { images: ['11', 0], audio: ['12', 0], fps: 24 },
    },
    '14': {
      class_type: 'SaveVideo',
      inputs: { video: ['13', 0], filename_prefix: 'video/MiniMax_H3_R2V', format: 'mp4', codec: 'auto' },
    },
  };
  if (uploadedImageName) {
    graph['15'] = {
      class_type: 'LoadImage',
      inputs: { image: uploadedImageName },
    };
  }
  if (uploadedSceneImageName) {
    graph['18'] = {
      class_type: 'LoadImage',
      inputs: { image: uploadedSceneImageName },
    };
  }
  if (uploadedVideoName) {
    graph['20'] = {
      class_type: 'LoadVideo',
      inputs: { file: uploadedVideoName },
    };
    graph['21'] = {
      class_type: 'GetVideoComponents',
      inputs: { video: ['20', 0] },
    };
  }
  if (useLora) {
    graph['16'] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: {
        model: ['1', 0],
        lora_name: loraName,
        strength_model: Number.isFinite(Number(loraStrength)) ? Number(loraStrength) : 1.0,
      },
    };
  }
  return graph;
}

function extractComboOptions(objectInfo, nodeName, fieldName) {
  const req = objectInfo?.[nodeName]?.input?.required?.[fieldName];
  if (!Array.isArray(req) || !Array.isArray(req[0])) return [];
  return req[0].filter((item) => typeof item === 'string');
}

function pickPreferred(options, patterns) {
  for (const pat of patterns) {
    const found = options.find((name) => name.toLowerCase().includes(pat.toLowerCase()));
    if (found) return found;
  }
  return options[0] || '';
}

export function extractComfyExecutionDurationMs(entry) {
  const messages = Array.isArray(entry?.status?.messages) ? entry.status.messages : [];
  let startTs = null;
  let successTs = null;
  for (const msg of messages) {
    if (!Array.isArray(msg) || msg.length < 2) continue;
    const [type, payload] = msg;
    const ts = Number(payload?.timestamp);
    if (!Number.isFinite(ts)) continue;
    if (type === 'execution_start' && startTs === null) {
      startTs = ts;
    } else if (type === 'execution_success') {
      successTs = ts;
    }
  }
  if (startTs !== null && successTs !== null) {
    return Math.max(0, Math.round(successTs - startTs));
  }
  return null;
}

function decodeDataUrl(dataUrl) {
  const match = /^data:([^;]+);base64,(.+)$/i.exec(String(dataUrl || '').trim());
  if (!match) throw new Error('无效的数据格式');
  const mime = match[1].toLowerCase();
  const ext = mime.includes('mp4') ? 'mp4'
    : mime.includes('webm') ? 'webm'
      : mime.includes('quicktime') ? 'mov'
        : mime.includes('jpeg') || mime.includes('jpg') ? 'jpg'
          : mime.includes('webp') ? 'webp'
            : 'png';
  return {
    buffer: Buffer.from(match[2], 'base64'),
    mime,
    ext,
  };
}

function flattenAnimKitSlots(node, prefix = '', out = []) {
  if (!node || typeof node !== 'object') return out;
  for (const [key, value] of Object.entries(node)) {
    const nextSlot = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string' && value.endsWith('.glb')) {
      out.push({ slot: nextSlot, relPath: value });
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      flattenAnimKitSlots(value, nextSlot, out);
    }
  }
  return out;
}

export function createComfyStudioHandler({
  siteRoot,
  cacheDir = path.join(siteRoot, '.cache', 'comfy-studio'),
  fetchImpl = fetch,
  repoRoot = path.resolve(siteRoot, '..'),
  renderWhiteModelImpl = null,
  llmBaseUrl = null,
} = {}) {
  const resolvedRepoRoot = path.resolve(repoRoot);
  const resolvedCacheDir = path.resolve(cacheDir);
  const outputsDir = path.join(resolvedCacheDir, 'outputs');
  const whiteModelsDir = path.join(resolvedCacheDir, 'white-models');
  const configPath = path.join(resolvedCacheDir, 'config.json');
  const historyPath = path.join(resolvedCacheDir, 'history.json');
  const pendingPath = path.join(resolvedCacheDir, 'pending.json');
  const chatsPath = path.join(resolvedCacheDir, 'chats.json');
  mkdirSync(outputsDir, { recursive: true });
  mkdirSync(whiteModelsDir, { recursive: true });

  const serveOutputs = createStaticHandler(outputsDir, { basePath: '/files/comfy-studio' });
  const serveWhiteModels = createStaticHandler(whiteModelsDir, { basePath: '/files/white-models' });
  const pendingJobs = new Map();
  let pendingLoaded = false;
  let modelsCache = { url: '', models: null, fetchedAtMs: 0 };

  async function ensurePendingLoaded() {
    if (pendingLoaded) return;
    pendingLoaded = true;
    try {
      const raw = JSON.parse(await readFile(pendingPath, 'utf8'));
      const list = Array.isArray(raw?.items) ? raw.items : [];
      for (const job of list) {
        if (job?.promptId && !pendingJobs.has(job.promptId)) {
          pendingJobs.set(job.promptId, job);
        }
      }
    } catch { /* no persisted pending file yet */ }
  }

  async function savePendingJobs() {
    mkdirSync(resolvedCacheDir, { recursive: true });
    await writeFile(pendingPath, JSON.stringify({ items: [...pendingJobs.values()] }, null, 2));
  }

  function hasAnyComfyModels(models) {
    if (!models || typeof models !== 'object') return false;
    return ['checkpoints', 'unets', 'clips', 'vaes', 'loras'].some(
      (k) => Array.isArray(models[k]) && models[k].length > 0,
    );
  }

  async function readConfig() {
    let raw = null;
    try {
      raw = JSON.parse(await readFile(configPath, 'utf8'));
    } catch { /* fall through */ }
    let savedLlmUrl = '';
    try {
      savedLlmUrl = normalizeComfyUrl(raw?.llmUrl || '');
    } catch { /* ignore invalid llmUrl */ }
    try {
      const saved = normalizeComfyUrl(raw?.url || '');
      if (saved) {
        return {
          url: saved,
          models: hasAnyComfyModels(raw?.models) ? raw.models : null,
          llmUrl: savedLlmUrl,
        };
      }
    } catch { /* fall through */ }
    if (process.env.WEBASSET_COMFY_URL?.trim()) {
      try {
        return { url: normalizeComfyUrl(process.env.WEBASSET_COMFY_URL), models: null, llmUrl: savedLlmUrl };
      } catch { /* fall through */ }
    }
    try {
      const localCfg = JSON.parse(await readFile(path.resolve(siteRoot, '..', '.hgame.local.json'), 'utf8'));
      if (typeof localCfg?.comfyUrl === 'string' && localCfg.comfyUrl.trim()) {
        return { url: normalizeComfyUrl(localCfg.comfyUrl), models: null, llmUrl: savedLlmUrl };
      }
    } catch { /* fall through */ }
    return { url: '', models: null, llmUrl: savedLlmUrl };
  }

  async function writeConfig({ url = undefined, models = null, llmUrl = undefined } = {}) {
    mkdirSync(resolvedCacheDir, { recursive: true });
    let existing = {};
    try {
      existing = JSON.parse(await readFile(configPath, 'utf8')) || {};
    } catch { /* ignore */ }
    const nextUrl = url !== undefined ? (url || '') : (existing?.url || '');
    const nextLlmUrl = llmUrl !== undefined ? (llmUrl || '') : (existing?.llmUrl || '');
    let nextPayload = {
      url: nextUrl,
      ...(nextLlmUrl ? { llmUrl: nextLlmUrl } : {}),
    };
    if (hasAnyComfyModels(models)) {
      nextPayload = { ...nextPayload, models, modelsUpdatedAt: new Date().toISOString() };
    } else if (existing?.url === nextUrl && hasAnyComfyModels(existing?.models)) {
      nextPayload = {
        ...nextPayload,
        models: existing.models,
        ...(existing.modelsUpdatedAt ? { modelsUpdatedAt: existing.modelsUpdatedAt } : {}),
      };
    }
    await writeFile(configPath, JSON.stringify(nextPayload, null, 2));
  }

  async function readHistory() {
    try {
      const raw = JSON.parse(await readFile(historyPath, 'utf8'));
      const items = Array.isArray(raw?.items) ? raw.items : [];
      return items.filter((item) => item?.filename && existsSync(path.join(outputsDir, item.filename)));
    } catch {
      return [];
    }
  }

  async function writeHistory(items) {
    mkdirSync(resolvedCacheDir, { recursive: true });
    await writeFile(historyPath, JSON.stringify({ items: items.slice(0, 60) }, null, 2));
  }

  async function readChats() {
    try {
      const raw = JSON.parse(await readFile(chatsPath, 'utf8'));
      const chats = Array.isArray(raw?.chats) ? raw.chats : [];
      return chats
        .filter((c) => c && typeof c.id === 'string' && Array.isArray(c.messages))
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .slice(0, 60);
    } catch {
      return [];
    }
  }

  async function writeChats(chats) {
    mkdirSync(resolvedCacheDir, { recursive: true });
    await writeFile(chatsPath, JSON.stringify({ chats: chats.slice(0, 60) }, null, 2));
  }

  async function fetchComfyJson(baseUrl, apiPath, options = {}, timeoutMs = 8000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(`${baseUrl}${apiPath}`, { ...options, signal: controller.signal });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data?.error?.message || data?.message || `ComfyUI HTTP ${res.status}`);
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  async function probeComfyModels(baseUrl) {
    const [ckptInfo, unetInfo, clipInfo, vaeInfo, ggufClipInfo, loraInfo] = await Promise.all([
      fetchComfyJson(baseUrl, '/object_info/CheckpointLoaderSimple', {}, 15000),
      fetchComfyJson(baseUrl, '/object_info/UNETLoader', {}, 15000),
      fetchComfyJson(baseUrl, '/object_info/CLIPLoader', {}, 15000),
      fetchComfyJson(baseUrl, '/object_info/VAELoader', {}, 15000),
      fetchComfyJson(baseUrl, '/object_info/CLIPLoaderGGUF', {}, 15000).catch(() => ({})),
      fetchComfyJson(baseUrl, '/object_info/LoraLoaderModelOnly', {}, 15000).catch(() => ({})),
    ]);
    return {
      checkpoints: extractComboOptions(ckptInfo, 'CheckpointLoaderSimple', 'ckpt_name'),
      unets: extractComboOptions(unetInfo, 'UNETLoader', 'unet_name'),
      clips: extractComboOptions(clipInfo, 'CLIPLoader', 'clip_name'),
      vaes: extractComboOptions(vaeInfo, 'VAELoader', 'vae_name'),
      ggufClips: extractComboOptions(ggufClipInfo, 'CLIPLoaderGGUF', 'clip_name'),
      loras: extractComboOptions(loraInfo, 'LoraLoaderModelOnly', 'lora_name'),
    };
  }

  async function getComfyModels(baseUrl, { force = false } = {}) {
    if (!force && hasAnyComfyModels(modelsCache.models) && modelsCache.url === baseUrl) {
      return modelsCache.models;
    }
    if (!force) {
      const savedCfg = await readConfig();
      if (savedCfg.url === baseUrl && hasAnyComfyModels(savedCfg.models)) {
        modelsCache = { url: baseUrl, models: savedCfg.models, fetchedAtMs: Date.now() };
        return savedCfg.models;
      }
    }
    try {
      const models = await probeComfyModels(baseUrl);
      modelsCache = { url: baseUrl, models, fetchedAtMs: Date.now() };
      if (hasAnyComfyModels(models)) {
        await writeConfig({ url: baseUrl, models }).catch(() => {});
      }
      return models;
    } catch (error) {
      if (!force && hasAnyComfyModels(modelsCache.models) && modelsCache.url === baseUrl) {
        return modelsCache.models;
      }
      throw error;
    }
  }

  async function submitComfyPrompt(baseUrl, graph) {
    const res = await fetchComfyJson(baseUrl, '/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: graph }),
    }, 15000);
    if (!res?.prompt_id) {
      throw new Error(res?.node_errors ? JSON.stringify(res.node_errors) : 'ComfyUI 未返回 prompt_id');
    }
    return res.prompt_id;
  }

  async function uploadReferenceImage(baseUrl, body) {
    if (body?.localAssetId) {
      const items = await readHistory();
      const matched = items.find((item) => item.id === body.localAssetId);
      if (!matched) {
        const err = new Error('未找到所选本地生成图');
        err.statusCode = 404;
        err.errorCode = 'ASSET_NOT_FOUND';
        throw err;
      }
      const imgBuf = await readFile(path.join(outputsDir, matched.filename));
      const form = new FormData();
      form.append('image', new Blob([imgBuf], { type: 'image/png' }), matched.filename);
      form.append('overwrite', 'true');
      const upRes = await fetchImpl(`${baseUrl}/upload/image`, { method: 'POST', body: form });
      const upJson = await upRes.json().catch(() => ({}));
      if (!upRes.ok || !upJson?.name) {
        throw new Error(upJson?.message || `上传参考图失败 (HTTP ${upRes.status})`);
      }
      return upJson.subfolder ? `${upJson.subfolder}/${upJson.name}` : upJson.name;
    }
    if (body?.imageDataUrl) {
      const { buffer, mime, ext } = decodeDataUrl(body.imageDataUrl);
      const form = new FormData();
      form.append('image', new Blob([buffer], { type: mime }), `ref-${Date.now()}.${ext}`);
      form.append('overwrite', 'true');
      const upRes = await fetchImpl(`${baseUrl}/upload/image`, { method: 'POST', body: form });
      const upJson = await upRes.json().catch(() => ({}));
      if (!upRes.ok || !upJson?.name) {
        throw new Error(upJson?.message || `上传参考图失败 (HTTP ${upRes.status})`);
      }
      return upJson.subfolder ? `${upJson.subfolder}/${upJson.name}` : upJson.name;
    }
    return null;
  }

  async function uploadReferenceVideo(baseUrl, body) {
    let vidBuf = null;
    let vidFilename = '';
    if (body?.localWhiteModelFile) {
      const safeName = path.basename(String(body.localWhiteModelFile || '').trim());
      const absPath = path.join(whiteModelsDir, safeName);
      if (!safeName || safeName !== String(body.localWhiteModelFile).trim() || !existsSync(absPath)) {
        const err = new Error('未找到所选白模视频');
        err.statusCode = 404;
        err.errorCode = 'WHITE_MODEL_NOT_FOUND';
        throw err;
      }
      vidBuf = await readFile(absPath);
      vidFilename = safeName;
    } else if (body?.localVideoAssetId) {
      const items = await readHistory();
      const matched = items.find((item) => item.id === body.localVideoAssetId);
      if (!matched) {
        const err = new Error('未找到所选本地参考视频');
        err.statusCode = 404;
        err.errorCode = 'VIDEO_ASSET_NOT_FOUND';
        throw err;
      }
      vidBuf = await readFile(path.join(outputsDir, matched.filename));
      vidFilename = matched.filename;
    }
    if (vidBuf && vidFilename) {
      const ext = path.extname(vidFilename).toLowerCase();
      const mime = ext === '.webm' ? 'video/webm' : ext === '.mov' ? 'video/quicktime' : 'video/mp4';
      const form = new FormData();
      form.append('image', new Blob([vidBuf], { type: mime }), vidFilename);
      form.append('overwrite', 'true');
      const upRes = await fetchImpl(`${baseUrl}/upload/image`, { method: 'POST', body: form });
      const upJson = await upRes.json().catch(() => ({}));
      if (!upRes.ok || !upJson?.name) {
        throw new Error(upJson?.message || `上传参考视频失败 (HTTP ${upRes.status})`);
      }
      return upJson.subfolder ? `${upJson.subfolder}/${upJson.name}` : upJson.name;
    }
    if (body?.videoDataUrl) {
      const { buffer, mime, ext } = decodeDataUrl(body.videoDataUrl);
      const form = new FormData();
      form.append('image', new Blob([buffer], { type: mime }), `ref-vid-${Date.now()}.${ext}`);
      form.append('overwrite', 'true');
      const upRes = await fetchImpl(`${baseUrl}/upload/image`, { method: 'POST', body: form });
      const upJson = await upRes.json().catch(() => ({}));
      if (!upRes.ok || !upJson?.name) {
        throw new Error(upJson?.message || `上传参考视频失败 (HTTP ${upRes.status})`);
      }
      return upJson.subfolder ? `${upJson.subfolder}/${upJson.name}` : upJson.name;
    }
    return null;
  }

  async function resolveLlmConfig() {
    let baseUrl = '';
    let modelName = 'Qwen3.8-27B-abliterated';
    let configured = false;
    if (typeof llmBaseUrl === 'string' && llmBaseUrl.trim()) {
      baseUrl = llmBaseUrl.trim().replace(/\/+$/, '');
      configured = true;
    } else {
      const cfg = await readConfig();
      if (cfg.llmUrl) {
        baseUrl = cfg.llmUrl;
        configured = true;
      } else if (process.env.WEBASSET_LLM_URL?.trim()) {
        baseUrl = process.env.WEBASSET_LLM_URL.trim().replace(/\/+$/, '');
        configured = true;
      }
    }
    try {
      const localCfg = JSON.parse(await readFile(path.join(resolvedRepoRoot, '.hgame.local.json'), 'utf8'));
      if (!baseUrl && typeof localCfg?.llm?.baseUrl === 'string' && localCfg.llm.baseUrl.trim()) {
        baseUrl = localCfg.llm.baseUrl.trim().replace(/\/+$/, '');
        configured = true;
      }
      if (typeof localCfg?.llm?.modelName === 'string' && localCfg.llm.modelName.trim()) {
        modelName = localCfg.llm.modelName.trim();
      }
    } catch { /* ignore */ }
    if (!baseUrl) baseUrl = 'http://127.0.0.1:8090';
    return { baseUrl, modelName, configured };
  }

  async function releaseLlmVramIfConfigured() {
    const { baseUrl, configured } = await resolveLlmConfig();
    if (!configured || !baseUrl) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      await fetchImpl(`${baseUrl}/admin/unload`, {
        method: 'POST',
        signal: controller.signal,
      });
    } catch { /* ignore when standalone llama-server or offline */ } finally {
      clearTimeout(timer);
    }
  }

  function splitThinkContent(rawText) {
    const text = String(rawText || '');
    const closed = /^\s*<think>([\s\S]*?)<\/think>\s*([\s\S]*)$/i.exec(text);
    if (closed) {
      return { thinking: closed[1].trim(), reply: closed[2].trim() };
    }
    const unclosed = /^\s*<think>([\s\S]*)$/i.exec(text);
    if (unclosed) {
      return { thinking: unclosed[1].trim(), reply: '' };
    }
    return { thinking: '', reply: text.trim() };
  }

  async function resolveWhiteModelTools() {
    let blenderPath = 'blender';
    let ffmpegPath = 'ffmpeg';
    try {
      const localCfg = JSON.parse(await readFile(path.join(resolvedRepoRoot, '.hgame.local.json'), 'utf8'));
      if (typeof localCfg?.model3d?.blenderPath === 'string' && localCfg.model3d.blenderPath.trim()) {
        blenderPath = localCfg.model3d.blenderPath.trim();
      }
    } catch { /* ignore */ }
    if (process.platform === 'win32' && existsSync('C:/ffmpeg/bin/ffmpeg.exe')) {
      ffmpegPath = 'C:/ffmpeg/bin/ffmpeg.exe';
    }
    return {
      blenderPath,
      ffmpegPath,
      blenderAvailable: blenderPath === 'blender' ? true : existsSync(blenderPath),
      ffmpegAvailable: ffmpegPath === 'ffmpeg' ? true : existsSync(ffmpegPath),
    };
  }

  async function readWhiteModelPresets() {
    const indexPath = path.join(resolvedRepoRoot, 'assets', 'runtime', 'animation', 'index', 'anim-kits.json');
    let raw = { kits: [] };
    try {
      raw = JSON.parse(await readFile(indexPath, 'utf8'));
    } catch { /* ignore */ }
    const kits = [];
    for (const kit of Array.isArray(raw?.kits) ? raw.kits : []) {
      const slots = [];
      for (const groupKey of ['locomotion', 'combat', 'reactions', 'upperBody', 'interact']) {
        if (kit?.[groupKey]) {
          flattenAnimKitSlots(kit[groupKey], groupKey, slots);
        }
      }
      const existingSlots = slots.filter((entry) => existsSync(path.join(resolvedRepoRoot, 'assets', entry.relPath)));
      if (existingSlots.length > 0) {
        kits.push({
          kitId: kit.kitId,
          style: kit.style || '',
          description: kit.description || kit.kitId,
          animations: existingSlots,
        });
      }
    }
    const tools = await resolveWhiteModelTools();
    return {
      available: {
        blender: tools.blenderAvailable,
        ffmpeg: tools.ffmpegAvailable,
      },
      cameras: [
        { id: 'front', label: '正面' },
        { id: 'push', label: '推镜' },
        { id: 'orbit', label: '环绕' },
        { id: 'low', label: '仰拍' },
        { id: 'side', label: '侧拍' },
      ],
      scenes: [
        { id: 'studio', label: '网格' },
        { id: 'corridor', label: '走廊' },
        { id: 'room', label: '室内' },
        { id: 'arena', label: '擂台' },
      ],
      kits,
    };
  }

  return async (request, response) => {
    const reqUrl = new URL(request.url || '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;

    if (pathname.startsWith('/files/comfy-studio/')) {
      await serveOutputs(request, response, () => {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not Found');
      });
      return;
    }

    if (pathname.startsWith('/files/white-models/')) {
      await serveWhiteModels(request, response, () => {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not Found');
      });
      return;
    }

    if (pathname === '/api/comfy/white-models' && request.method === 'GET') {
      try {
        mkdirSync(whiteModelsDir, { recursive: true });
        const entries = await readdir(whiteModelsDir, { withFileTypes: true });
        const videoExts = new Set(['.mp4', '.webm', '.mov']);
        const items = [];
        for (const entry of entries) {
          if (!entry.isFile()) continue;
          const ext = path.extname(entry.name).toLowerCase();
          if (!videoExts.has(ext)) continue;
          const info = await stat(path.join(whiteModelsDir, entry.name));
          items.push({
            id: entry.name,
            filename: entry.name,
            name: path.basename(entry.name, ext),
            url: `/files/white-models/${encodeURIComponent(entry.name)}`,
            size: info.size,
            updatedAt: new Date(info.mtimeMs).toISOString(),
            mtimeMs: info.mtimeMs,
          });
        }
        items.sort((a, b) => b.mtimeMs - a.mtimeMs);
        sendJson(response, 200, {
          ok: true,
          dir: whiteModelsDir,
          items: items.map(({ mtimeMs: _m, ...rest }) => rest),
        });
      } catch (error) {
        sendJson(response, 500, { ok: false, error: 'WHITE_MODELS_LIST_ERROR', message: error.message || String(error) });
      }
      return;
    }

    if (pathname.startsWith('/api/comfy/white-models/') && request.method === 'DELETE') {
      const filename = decodeURIComponent(pathname.slice('/api/comfy/white-models/'.length)).trim();
      if (!filename || path.basename(filename) !== filename) {
        sendJson(response, 400, { ok: false, error: 'INVALID_FILENAME', message: '无效的白模文件名' });
        return;
      }
      const absPath = path.join(whiteModelsDir, filename);
      if (!existsSync(absPath)) {
        sendJson(response, 404, { ok: false, error: 'NOT_FOUND', message: '未找到该白模视频' });
        return;
      }
      await rm(absPath, { force: true });
      sendJson(response, 200, { ok: true, filename });
      return;
    }

    if (pathname === '/api/comfy/config' && request.method === 'GET') {
      await ensurePendingLoaded();
      const [config, items] = await Promise.all([readConfig(), readHistory()]);
      const donePromptIds = new Set(items.map((item) => item.promptId).filter(Boolean));
      let pendingDirty = false;
      for (const pid of [...pendingJobs.keys()]) {
        if (donePromptIds.has(pid)) {
          pendingJobs.delete(pid);
          pendingDirty = true;
        }
      }
      if (config.url) {
        try {
          const queueData = await fetchComfyJson(config.url, '/queue', {}, 3500);
          const running = Array.isArray(queueData?.queue_running) ? queueData.queue_running : [];
          const queued = Array.isArray(queueData?.queue_pending) ? queueData.queue_pending : [];
          const inferKind = (entry) => {
            const graph = entry?.[2];
            if (!graph || typeof graph !== 'object') return { kind: 'image', model: undefined };
            const isVideo = Object.values(graph).some(
              (node) => node?.class_type === 'MiniMaxH3ImageToVideo' || node?.class_type === 'SaveVideo',
            );
            return isVideo ? { kind: 'video', model: 'MiniMax H3' } : { kind: 'image', model: undefined };
          };
          const runningById = new Map();
          for (const entry of running) {
            if (Array.isArray(entry) && entry[1]) runningById.set(entry[1], inferKind(entry));
          }
          const queuedById = new Map();
          for (const entry of queued) {
            if (Array.isArray(entry) && entry[1]) queuedById.set(entry[1], inferKind(entry));
          }
          for (const [pid, inferred] of runningById) {
            if (donePromptIds.has(pid)) continue;
            const job = pendingJobs.get(pid);
            if (job) {
              if (job.status !== 'running' || typeof job.runningAtMs !== 'number') {
                job.status = 'running';
                if (typeof job.runningAtMs !== 'number') job.runningAtMs = Date.now();
                pendingDirty = true;
              }
            } else {
              pendingJobs.set(pid, {
                promptId: pid,
                kind: inferred.kind,
                ...(inferred.model ? { model: inferred.model } : {}),
                prompt: inferred.kind === 'video' ? '生成中视频' : '生成中图片',
                status: 'running',
                submittedAtMs: Date.now(),
                runningAtMs: Date.now(),
                createdAt: new Date().toISOString(),
              });
              pendingDirty = true;
            }
          }
          for (const [pid, inferred] of queuedById) {
            if (donePromptIds.has(pid) || runningById.has(pid)) continue;
            const job = pendingJobs.get(pid);
            if (job) {
              if (job.status !== 'queued') {
                job.status = 'queued';
                pendingDirty = true;
              }
            } else {
              pendingJobs.set(pid, {
                promptId: pid,
                kind: inferred.kind,
                ...(inferred.model ? { model: inferred.model } : {}),
                prompt: inferred.kind === 'video' ? '排队中视频' : '排队中图片',
                status: 'queued',
                submittedAtMs: Date.now(),
                runningAtMs: null,
                createdAt: new Date().toISOString(),
              });
              pendingDirty = true;
            }
          }
        } catch { /* keep persisted pending jobs when ComfyUI queue is temporarily unreachable */ }
      }
      if (pendingDirty) {
        await savePendingJobs().catch(() => {});
      }
      const pending = [...pendingJobs.values()]
        .filter((job) => !donePromptIds.has(job.promptId))
        .sort((a, b) => (b.submittedAtMs || 0) - (a.submittedAtMs || 0))
        .map((job) => ({
          id: `job-${job.promptId}`,
          promptId: job.promptId,
          kind: job.kind,
          ...(job.model ? { model: job.model } : {}),
          prompt: job.prompt,
          ...(job.effectivePrompt ? { effectivePrompt: job.effectivePrompt } : {}),
          status: job.status || 'queued',
          ...(typeof job.runningAtMs === 'number' ? { runningAtMs: job.runningAtMs } : {}),
          createdAt: job.createdAt,
        }));
      sendJson(response, 200, { url: config.url, items, pending });
      return;
    }

    if (pathname === '/api/comfy/config' && request.method === 'POST') {
      try {
        const body = await readJsonBody(request);
        const url = normalizeComfyUrl(body?.url);
        if (!url) {
          sendJson(response, 400, { ok: false, error: 'INVALID_URL', message: '请输入有效的 ComfyUI 地址' });
          return;
        }
        await writeConfig({ url });
        try {
          const models = await getComfyModels(url, { force: true });
          sendJson(response, 200, { ok: true, url, connected: true, models });
        } catch (probeErr) {
          sendJson(response, 200, {
            ok: true,
            url,
            connected: false,
            models: { checkpoints: [], unets: [], clips: [], vaes: [], ggufClips: [], loras: [] },
            error: probeErr.message || String(probeErr),
          });
        }
      } catch (error) {
        sendJson(response, 400, { ok: false, error: 'BAD_REQUEST', message: error.message || String(error) });
      }
      return;
    }

    if (pathname === '/api/comfy/generate/image' && request.method === 'POST') {
      try {
        const { url } = await readConfig();
        if (!url) {
          sendJson(response, 400, { error: 'NO_COMFY_URL', message: '请先连接 ComfyUI 地址' });
          return;
        }
        const body = await readJsonBody(request);
        const prompt = String(body?.prompt || '').trim();
        if (!prompt && !body?.imageDataUrl && !body?.localAssetId) {
          sendJson(response, 400, { error: 'EMPTY_PROMPT', message: '请输入提示词或提供参考图' });
          return;
        }
        const uploadedImageName = await uploadReferenceImage(url, body);
        const models = await getComfyModels(url);
        const qwenUnet = pickPreferred(
          models.unets.filter((n) => n.toLowerCase().includes('qwen_image_2.1')),
          ['turbo_int8', 'turbo', 'qwen_image_2.1'],
        );
        const qwenClip = pickPreferred(
          models.clips.filter((n) => n.toLowerCase().includes('qwen3vl_8b')),
          ['w4a8', 'int8', 'bf16'],
        );
        const qwenVae = pickPreferred(
          models.vaes.filter((n) => n.toLowerCase().includes('qwen_image_2.1_vae')),
          ['bf16', 'fp16'],
        );

        const hasQwen = Boolean(qwenUnet && qwenClip && qwenVae);
        const resolvedDims = (!body?.width || !body?.height) && body?.resolution
          ? resolveStudioDimensions(body.resolution, body.aspectRatio)
          : { width: body?.width, height: body?.height };
        const modelLabel = hasQwen ? 'Qwen2.1' : 'FLUX';
        let effectivePrompt = prompt;
        let graph;
        if (hasQwen) {
          graph = buildQwenImage21Prompt({
            unetName: qwenUnet,
            clipName: qwenClip,
            clipLoaderClass: 'CLIPLoader',
            vaeName: qwenVae,
            prompt,
            width: resolvedDims.width,
            height: resolvedDims.height,
            steps: 8,
            seed: body?.seed,
            uploadedImageName,
          });
        } else {
          const ckptName = pickPreferred(models.checkpoints, ['flux', 'schnell']);
          if (!ckptName) {
            sendJson(response, 400, { error: 'NO_CHECKPOINT', message: 'ComfyUI 未检测到生图模型' });
            return;
          }
          effectivePrompt = await translatePromptToEnglish(prompt, fetchImpl);
          graph = buildFluxImagePrompt({
            ckptName,
            prompt: effectivePrompt,
            width: resolvedDims.width,
            height: resolvedDims.height,
            steps: body?.steps,
            seed: body?.seed,
            uploadedImageName,
            denoise: body?.denoise,
          });
        }
        await ensurePendingLoaded();
        await releaseLlmVramIfConfigured();
        const promptId = await submitComfyPrompt(url, graph);
        const displayPrompt = prompt || '图生图';
        pendingJobs.set(promptId, {
          promptId,
          kind: 'image',
          model: modelLabel,
          prompt: displayPrompt,
          ...(effectivePrompt && effectivePrompt !== prompt ? { effectivePrompt } : {}),
          status: 'queued',
          submittedAtMs: Date.now(),
          runningAtMs: null,
          createdAt: new Date().toISOString(),
        });
        await savePendingJobs();
        sendJson(response, 200, {
          ok: true,
          promptId,
          kind: 'image',
          model: modelLabel,
          ...(effectivePrompt && effectivePrompt !== prompt ? { effectivePrompt } : {}),
        });
      } catch (error) {
        sendJson(response, error?.statusCode || 502, {
          error: error?.errorCode || 'COMFY_ERROR',
          message: error.message || String(error),
        });
      }
      return;
    }

    if (pathname === '/api/comfy/white-model/presets' && request.method === 'GET') {
      try {
        const presets = await readWhiteModelPresets();
        sendJson(response, 200, presets);
      } catch (error) {
        sendJson(response, 500, { error: 'WHITE_MODEL_PRESETS_ERROR', message: error.message || String(error) });
      }
      return;
    }

    if (pathname === '/api/comfy/white-model/render' && request.method === 'POST') {
      const startedAtMs = Date.now();
      let tmpFramesDir = '';
      try {
        const body = await readJsonBody(request);
        const relPath = String(body?.relPath || '').trim();
        if (!relPath) {
          sendJson(response, 400, { error: 'MISSING_ANIM', message: '请选择动作片段' });
          return;
        }
        const animRoot = path.resolve(resolvedRepoRoot, 'assets', 'anim23');
        const absAnim = path.resolve(resolvedRepoRoot, 'assets', relPath);
        if (!absAnim.startsWith(animRoot + path.sep) || !existsSync(absAnim)) {
          sendJson(response, 404, { error: 'ANIM_NOT_FOUND', message: '未找到所选骨骼动画文件' });
          return;
        }
        const dims = (!body?.width || !body?.height) && body?.resolution
          ? resolveStudioDimensions(body.resolution, body.aspectRatio || '1:1')
          : {
            width: Math.max(64, Math.round((Number(body?.width) || 480) / 32) * 32),
            height: Math.max(64, Math.round((Number(body?.height) || 480) / 32) * 32),
          };
        const duration = Math.min(10, Math.max(2, Number(body?.duration) || 3));
        const frames = snapH3Frames(duration);
        const camera = ['front', 'push', 'orbit', 'low', 'side'].includes(body?.camera) ? body.camera : 'front';
        const sceneKind = ['studio', 'corridor', 'room', 'arena'].includes(body?.scene) ? body.scene : 'studio';
        const id = randomUUID();
        const outFilename = `${id}.mp4`;
        const outMp4Path = path.join(outputsDir, outFilename);

        if (typeof renderWhiteModelImpl === 'function') {
          await renderWhiteModelImpl({
            animPath: absAnim,
            relPath,
            outMp4Path,
            width: dims.width,
            height: dims.height,
            frames,
            fps: 24,
            camera,
            scene: sceneKind,
          });
        } else {
          const scriptPath = path.join(resolvedRepoRoot, 'scripts', 'blender-white-model.py');
          if (!existsSync(scriptPath)) {
            throw new Error('缺少 scripts/blender-white-model.py');
          }
          const tools = await resolveWhiteModelTools();
          tmpFramesDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-wm-'));
          await execFileAsync(tools.blenderPath, [
            '--background',
            '--python-exit-code', '1',
            '--python', scriptPath,
            '--',
            '--anim', absAnim,
            '--out-frames', tmpFramesDir,
            '--width', String(dims.width),
            '--height', String(dims.height),
            '--frames', String(frames),
            '--fps', '24',
            '--camera', camera,
            '--scene', sceneKind,
          ], { timeout: 180000, maxBuffer: 8 * 1024 * 1024 });
          await execFileAsync(tools.ffmpegPath, [
            '-y',
            '-loglevel', 'error',
            '-framerate', '24',
            '-i', path.join(tmpFramesDir, 'frame_%04d.png'),
            '-c:v', 'libx264',
            '-pix_fmt', 'yuv420p',
            '-movflags', '+faststart',
            outMp4Path,
          ], { timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
        }

        const slotLabel = String(body?.slot || path.basename(relPath, '.glb')).trim();
        const camLabels = { front: '正面', push: '推镜', orbit: '环绕', low: '仰拍', side: '侧拍' };
        const sceneLabels = { studio: '网格', corridor: '走廊', room: '室内', arena: '擂台' };
        const label = `白模 · ${slotLabel} · ${sceneLabels[sceneKind]} · ${camLabels[camera]}`;
        const item = {
          id,
          promptId: `wm-${id}`,
          kind: 'video',
          model: '白模',
          prompt: label,
          filename: outFilename,
          url: `/files/comfy-studio/${outFilename}`,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          createdAt: new Date().toISOString(),
        };
        const existingItems = await readHistory();
        await writeHistory([item, ...existingItems]);
        sendJson(response, 200, { ok: true, item });
      } catch (error) {
        sendJson(response, error?.statusCode || 500, {
          error: error?.errorCode || 'WHITE_MODEL_RENDER_FAILED',
          message: error.message || String(error),
        });
      } finally {
        if (tmpFramesDir) {
          await rm(tmpFramesDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      return;
    }

    if (pathname === '/api/comfy/generate/video' && request.method === 'POST') {
      try {
        const { url } = await readConfig();
        if (!url) {
          sendJson(response, 400, { error: 'NO_COMFY_URL', message: '请先连接 ComfyUI 地址' });
          return;
        }
        const body = await readJsonBody(request);
        const prompt = String(body?.prompt || '').trim();
        const hasImageRef = Boolean(body?.imageDataUrl || body?.localAssetId);
        const hasVideoRef = Boolean(body?.videoDataUrl || body?.localVideoAssetId);
        if (!prompt && !hasImageRef && !hasVideoRef) {
          sendJson(response, 400, { error: 'EMPTY_INPUT', message: '请输入提示词或提供参考图/参考视频' });
          return;
        }

        const uploadedImageName = await uploadReferenceImage(url, body);
        const uploadedVideoName = await uploadReferenceVideo(url, body);

        const models = await getComfyModels(url);
        const validClips = models.clips.filter((n) => !n.toLowerCase().includes('generation_tail'));
        const clipName = pickPreferred(validClips, ['ultra_uncensored_heretic', 'heretic', 'minimax_h3', 'qwen3', 'minimax']);
        const loras = models.loras || [];
        const videoVaeName = pickPreferred(
          models.vaes,
          ['video_vae_int8_convrot', 'video_vae_fp16', 'video_vae', 'minimax_h3_video'],
        );
        const audioVaeName = pickPreferred(models.vaes, ['audio_vae', 'minimax_h3_audio']);

        const resolvedVideoDims = (!body?.width || !body?.height) && body?.resolution
          ? resolveStudioDimensions(body.resolution, body.aspectRatio || '16:9')
          : { width: body?.width, height: body?.height };

        let graph;
        let modelLabel = 'MiniMax H3';
        const videoModel = String(body?.videoModel || 'sulphur3').toLowerCase();
        const s3RefUnet = pickPreferred(
          models.unets.filter((n) => {
            const lower = n.toLowerCase();
            return lower.includes('s3_ref2va') || lower.includes('sulphur3_ref2va');
          }),
          ['w6a8', 'fp8_scaled', 'int8', 'w4a8', 's3_ref2va'],
        );
        const useRefPipeline = Boolean(uploadedVideoName) || (Boolean(s3RefUnet) && videoModel !== 'h3');
        if (useRefPipeline) {
          const refQuantPruned = pickPreferred(
            models.unets.filter((n) => n.toLowerCase().includes('minimax_h3_ref2va') && n.toLowerCase().includes('pruned')),
            ['w6a8', 'fp8_scaled', 'int8_convrot'],
          );
          const refFallback = pickPreferred(
            models.unets.filter((n) => n.toLowerCase().includes('minimax_h3_ref2va')),
            ['w6a8', 'fp8_scaled', 'int8_convrot', 'bf16', 'minimax_h3_ref2va'],
          );
          const h3RefUnet = refQuantPruned || refFallback;
          let refUnetName = '';
          if (videoModel === 'h3') {
            refUnetName = h3RefUnet;
            modelLabel = 'MiniMax H3 R2V';
          } else if (s3RefUnet) {
            refUnetName = s3RefUnet;
            modelLabel = uploadedVideoName ? 'Sulphur-3 R2V' : 'Sulphur-3';
          } else if (videoModel === 'sulphur3' && !uploadedVideoName) {
            refUnetName = '';
          } else {
            refUnetName = h3RefUnet;
            modelLabel = 'MiniMax H3 R2V';
          }
          if (!refUnetName || !clipName || !videoVaeName || !audioVaeName) {
            sendJson(response, 400, {
              error: s3RefUnet ? 'MISSING_H3_MODELS' : 'MISSING_H3_REF2VA',
              message: !refUnetName ? 'ComfyUI 缺少 Sulphur-3 / Ref2VA 视频模型' : 'ComfyUI 缺少视频模型文件',
            });
            return;
          }
          const isQuantPrunedRef = refUnetName.toLowerCase().includes('pruned')
            || refUnetName.toLowerCase().includes('w6a8')
            || refUnetName.toLowerCase().includes('w4a8');
          const refTurboLora = pickPreferred(
            loras.filter((n) => n.toLowerCase().includes('minimax_h3_ref2v_turbo')),
            ['minimax_h3_ref2v_turbo_4step', 'minimax_h3_ref2v_turbo'],
          );
          const unprunedFallbackLora = !isQuantPrunedRef
            ? pickPreferred(loras.filter((n) => n.toLowerCase().includes('minimax_h3_turbo')), ['minimax_h3_turbo_v4', 'minimax_h3_turbo'])
            : null;
          const fixedSteps = refUnetName === s3RefUnet ? 4 : (body?.steps ?? 4);
          graph = buildMiniMaxH3RefVideoPrompt({
            unetName: refUnetName,
            clipName,
            videoVaeName,
            audioVaeName,
            prompt,
            width: resolvedVideoDims.width,
            height: resolvedVideoDims.height,
            duration: body?.duration,
            steps: fixedSteps,
            seed: body?.seed,
            uploadedVideoName,
            uploadedImageName,
            uploadedSceneImageName: null,
            loraName: refTurboLora || unprunedFallbackLora || null,
          });
        } else {
          const officialTurboLora = pickPreferred(
            loras.filter((n) => n.toLowerCase().includes('minimax_h3_fl2v_turbo')),
            ['minimax_h3_fl2v_turbo_4step', 'minimax_h3_fl2v_turbo_8step', 'minimax_h3_fl2v_turbo'],
          );
          const t8TurboLora = pickPreferred(
            loras.filter((n) => !n.toLowerCase().includes('fl2v_turbo') && n.toLowerCase().includes('minimax_h3_turbo')),
            ['minimax_h3_turbo_v4', 'minimax_h3_turbo'],
          );
          const quantPrunedUnet = pickPreferred(
            models.unets.filter((n) => n.toLowerCase().includes('minimax_h3_fl2va') && n.toLowerCase().includes('pruned')),
            ['w6a8', 'fp8_scaled', 'int8_convrot'],
          );
          const unprunedUnet = pickPreferred(
            models.unets.filter((n) => n.toLowerCase().includes('minimax_h3_fl2va') && !n.toLowerCase().includes('pruned')),
            ['int8_convrot', 'bf16', 'minimax_h3_fl2va'],
          );
          let unetName = '';
          let selectedLora = null;
          if (quantPrunedUnet && officialTurboLora) {
            unetName = quantPrunedUnet;
            selectedLora = officialTurboLora;
          } else if (unprunedUnet && t8TurboLora) {
            unetName = unprunedUnet;
            selectedLora = t8TurboLora;
          } else if (unprunedUnet && officialTurboLora) {
            unetName = unprunedUnet;
            selectedLora = officialTurboLora;
          } else {
            unetName = quantPrunedUnet
              || unprunedUnet
              || pickPreferred(models.unets, ['minimax_h3_fl2va', 'minimax_h3', 'fl2va']);
          }
          if (!unetName || !clipName || !videoVaeName || !audioVaeName) {
            sendJson(response, 400, { error: 'MISSING_H3_MODELS', message: 'ComfyUI 缺少 MiniMax H3 模型文件' });
            return;
          }
          graph = buildMiniMaxH3VideoPrompt({
            unetName,
            clipName,
            videoVaeName,
            audioVaeName,
            prompt,
            width: resolvedVideoDims.width,
            height: resolvedVideoDims.height,
            duration: body?.duration,
            steps: body?.steps,
            seed: body?.seed,
            uploadedImageName,
            loraName: selectedLora,
          });
        }
        await ensurePendingLoaded();
        await releaseLlmVramIfConfigured();
        const promptId = await submitComfyPrompt(url, graph);
        const displayPrompt = prompt || (uploadedVideoName ? (uploadedImageName ? '白模视频换角' : '视频参考') : '图生视频');
        pendingJobs.set(promptId, {
          promptId,
          kind: 'video',
          model: modelLabel,
          prompt: displayPrompt,
          status: 'queued',
          submittedAtMs: Date.now(),
          runningAtMs: null,
          createdAt: new Date().toISOString(),
        });
        await savePendingJobs();
        sendJson(response, 200, { ok: true, promptId, kind: 'video', model: modelLabel });
      } catch (error) {
        sendJson(response, error?.statusCode || 502, {
          error: error?.errorCode || 'COMFY_ERROR',
          message: error.message || String(error),
        });
      }
      return;
    }

    if (pathname.startsWith('/api/comfy/jobs/') && request.method === 'GET') {
      const promptId = decodeURIComponent(pathname.slice('/api/comfy/jobs/'.length)).trim();
      if (!promptId) {
        sendJson(response, 400, { status: 'error', message: '缺少 promptId' });
        return;
      }
      try {
        await ensurePendingLoaded();
        const existingItems = await readHistory();
        const existing = existingItems.find((item) => item.promptId === promptId);
        if (existing) {
          if (pendingJobs.delete(promptId)) await savePendingJobs().catch(() => {});
          sendJson(response, 200, { status: 'done', item: existing });
          return;
        }

        const { url } = await readConfig();
        if (!url) {
          sendJson(response, 400, { status: 'error', message: '未配置 ComfyUI 地址' });
          return;
        }

        const historyData = await fetchComfyJson(url, `/history/${encodeURIComponent(promptId)}`, {}, 20000);
        const entry = historyData?.[promptId];
        if (entry) {
          if (entry?.status?.status_str === 'error') {
            pendingJobs.delete(promptId);
            await savePendingJobs().catch(() => {});
            const errMsgs = entry.status?.messages || [];
            sendJson(response, 200, { status: 'error', retryable: false, message: JSON.stringify(errMsgs) || '生成失败' });
            return;
          }
          const outputs = entry?.outputs || {};
          const candidates = [];
          for (const nodeOut of Object.values(outputs)) {
            const files = [
              ...(Array.isArray(nodeOut?.videos) ? nodeOut.videos : []),
              ...(Array.isArray(nodeOut?.gifs) ? nodeOut.gifs : []),
              ...(Array.isArray(nodeOut?.images) ? nodeOut.images : []),
            ];
            for (const f of files) {
              if (f?.filename) candidates.push(f);
            }
          }
          const pickedFile = candidates.find((f) => (f?.type || 'output') !== 'input') || candidates[0] || null;
          if (pickedFile?.filename) {
            const viewParams = new URLSearchParams({
              filename: pickedFile.filename,
              subfolder: pickedFile.subfolder || '',
              type: pickedFile.type || 'output',
            });
            const fileRes = await fetchImpl(`${url}/view?${viewParams.toString()}`);
            if (!fileRes.ok) {
              throw new Error(`下载产物失败 (HTTP ${fileRes.status})`);
            }
            const fileBuf = Buffer.from(await fileRes.arrayBuffer());
            const jobMeta = pendingJobs.get(promptId);
            const ext = path.extname(pickedFile.filename).toLowerCase()
              || (jobMeta?.kind === 'video' ? '.mp4' : '.png');
            const kind = ['.mp4', '.webm', '.mov', '.mkv', '.gif'].includes(ext)
              ? 'video'
              : (jobMeta?.kind || 'image');
            const id = randomUUID();
            const localFilename = `${id}${ext}`;
            await writeFile(path.join(outputsDir, localFilename), fileBuf);
            const durationMs = extractComfyExecutionDurationMs(entry) ?? (
              typeof jobMeta?.runningAtMs === 'number'
                ? Math.max(0, Date.now() - jobMeta.runningAtMs)
                : (typeof jobMeta?.submittedAtMs === 'number'
                  ? Math.max(0, Date.now() - jobMeta.submittedAtMs)
                  : null)
            );
            const item = {
              id,
              promptId,
              kind,
              ...(jobMeta?.model ? { model: jobMeta.model } : {}),
              prompt: jobMeta?.prompt || '',
              ...(jobMeta?.effectivePrompt ? { effectivePrompt: jobMeta.effectivePrompt } : {}),
              filename: localFilename,
              url: `/files/comfy-studio/${localFilename}`,
              durationMs,
              createdAt: jobMeta?.createdAt || new Date().toISOString(),
            };
            await writeHistory([item, ...existingItems]);
            pendingJobs.delete(promptId);
            await savePendingJobs().catch(() => {});
            sendJson(response, 200, { status: 'done', item });
            return;
          }
        }

        const queueData = await fetchComfyJson(url, '/queue', {}, 20000);
        const running = Array.isArray(queueData?.queue_running) ? queueData.queue_running : [];
        const queued = Array.isArray(queueData?.queue_pending) ? queueData.queue_pending : [];
        const isRunning = running.some((item) => Array.isArray(item) && item[1] === promptId);
        const isQueued = queued.some((item) => Array.isArray(item) && item[1] === promptId);
        const jobMeta = pendingJobs.get(promptId);
        if (isRunning) {
          let dirty = false;
          if (jobMeta) {
            if (typeof jobMeta.runningAtMs !== 'number') {
              jobMeta.runningAtMs = Date.now();
              dirty = true;
            }
            if (jobMeta.status !== 'running') {
              jobMeta.status = 'running';
              dirty = true;
            }
          }
          if (dirty) await savePendingJobs().catch(() => {});
          const elapsedMs = typeof jobMeta?.runningAtMs === 'number'
            ? Math.max(0, Date.now() - jobMeta.runningAtMs)
            : 0;
          sendJson(response, 200, { status: 'running', elapsedMs });
        } else if (isQueued) {
          if (jobMeta && jobMeta.status !== 'queued') {
            jobMeta.status = 'queued';
            await savePendingJobs().catch(() => {});
          }
          sendJson(response, 200, { status: 'queued', elapsedMs: null });
        } else if (!jobMeta || Date.now() - (jobMeta.submittedAtMs || 0) > 15000) {
          if (pendingJobs.delete(promptId)) {
            await savePendingJobs().catch(() => {});
          }
          sendJson(response, 200, { status: 'error', retryable: false, message: '任务已中断（ComfyUI 队列中不存在）' });
        } else {
          sendJson(response, 200, { status: 'queued', elapsedMs: null });
        }
      } catch (error) {
        sendJson(response, 502, { status: 'error', retryable: true, message: error.message || String(error) });
      }
      return;
    }

    if (pathname === '/api/comfy/llm/config' && request.method === 'POST') {
      try {
        const body = await readJsonBody(request);
        const normalized = String(body?.url || '').trim() ? normalizeComfyUrl(body.url) : '';
        await writeConfig({ llmUrl: normalized });
        const { baseUrl, modelName } = await resolveLlmConfig();
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const [healthRes, modelsRes] = await Promise.all([
            fetchImpl(`${baseUrl}/health`, { signal: controller.signal }).catch(() => null),
            fetchImpl(`${baseUrl}/v1/models`, { signal: controller.signal }).catch(() => null),
          ]);
          const healthOk = Boolean(healthRes?.ok);
          const modelsJson = modelsRes?.ok ? await modelsRes.json().catch(() => ({})) : {};
          const listedId = modelsJson?.data?.[0]?.id || modelsJson?.models?.[0]?.model || '';
          sendJson(response, 200, {
            ok: true,
            connected: healthOk || Boolean(modelsRes?.ok),
            url: baseUrl,
            model: listedId || modelName,
          });
        } catch {
          sendJson(response, 200, { ok: true, connected: false, url: baseUrl, model: modelName });
        } finally {
          clearTimeout(timer);
        }
      } catch (error) {
        sendJson(response, 400, { error: 'INVALID_URL', message: error.message || String(error) });
      }
      return;
    }

    if (pathname === '/api/comfy/llm/status' && request.method === 'GET') {
      const { baseUrl, modelName } = await resolveLlmConfig();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const [healthRes, modelsRes] = await Promise.all([
          fetchImpl(`${baseUrl}/health`, { signal: controller.signal }).catch(() => null),
          fetchImpl(`${baseUrl}/v1/models`, { signal: controller.signal }).catch(() => null),
        ]);
        const healthOk = Boolean(healthRes?.ok);
        const modelsJson = modelsRes?.ok ? await modelsRes.json().catch(() => ({})) : {};
        const listedId = modelsJson?.data?.[0]?.id || modelsJson?.models?.[0]?.model || '';
        sendJson(response, 200, {
          ok: true,
          connected: healthOk || Boolean(modelsRes?.ok),
          url: baseUrl,
          model: listedId || modelName,
        });
      } catch {
        sendJson(response, 200, { ok: true, connected: false, url: baseUrl, model: modelName });
      } finally {
        clearTimeout(timer);
      }
      return;
    }

    if (pathname === '/api/comfy/llm/chats' && request.method === 'GET') {
      const chats = await readChats();
      sendJson(response, 200, { ok: true, chats });
      return;
    }

    if (pathname === '/api/comfy/llm/chats' && request.method === 'POST') {
      try {
        const body = await readJsonBody(request);
        const rawMsgs = Array.isArray(body?.messages) ? body.messages : [];
        const messages = rawMsgs
          .filter((m) => m && !m.pending && typeof m.content === 'string')
          .map((m) => ({
            role: ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'user',
            content: String(m.content),
            ...(typeof m.thinking === 'string' && m.thinking ? { thinking: m.thinking } : {}),
          }));
        if (!messages.length) {
          sendJson(response, 400, { error: 'EMPTY_MESSAGES', message: '对话不能为空' });
          return;
        }
        const chats = await readChats();
        const id = typeof body?.id === 'string' && body.id.trim() ? body.id.trim() : randomUUID();
        const existing = chats.find((c) => c.id === id);
        const firstUser = messages.find((m) => m.role === 'user')?.content || '';
        const derivedTitle = String(body?.title || existing?.title || firstUser || '新对话').replace(/\s+/g, ' ').trim().slice(0, 24) || '新对话';
        const updated = {
          id,
          title: derivedTitle,
          updatedAt: new Date().toISOString(),
          messages,
        };
        const nextChats = [updated, ...chats.filter((c) => c.id !== id)].slice(0, 60);
        await writeChats(nextChats);
        sendJson(response, 200, { ok: true, chat: updated });
      } catch (error) {
        sendJson(response, 400, { error: 'CHAT_SAVE_FAILED', message: error.message || String(error) });
      }
      return;
    }

    if (pathname.startsWith('/api/comfy/llm/chats/') && request.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/comfy/llm/chats/'.length)).trim();
      if (!id) {
        sendJson(response, 400, { ok: false, error: 'INVALID_ID', message: '缺少对话 ID' });
        return;
      }
      const chats = await readChats();
      const exists = chats.some((c) => c.id === id);
      if (!exists) {
        sendJson(response, 404, { ok: false, error: 'NOT_FOUND', message: '未找到该对话' });
        return;
      }
      await writeChats(chats.filter((c) => c.id !== id));
      sendJson(response, 200, { ok: true, id });
      return;
    }

    if (pathname === '/api/comfy/llm/chat' && request.method === 'POST') {
      const { baseUrl, modelName } = await resolveLlmConfig();
      const startedAtMs = Date.now();
      try {
        const body = await readJsonBody(request);
        const rawMessages = Array.isArray(body?.messages) ? body.messages : [];
        const sanitized = rawMessages
          .filter((m) => m && typeof m.content === 'string' && m.content.trim())
          .map((m) => ({
            role: ['system', 'user', 'assistant'].includes(m.role) ? m.role : 'user',
            content: m.content.trim(),
          }));
        if (!sanitized.length) {
          sendJson(response, 400, { error: 'EMPTY_MESSAGES', message: '请输入对话内容' });
          return;
        }
        const systemPrompt = typeof body?.systemPrompt === 'string' ? body.systemPrompt.trim() : '';
        const messages = systemPrompt ? [{ role: 'system', content: systemPrompt }, ...sanitized] : sanitized;
        const temperature = Number.isFinite(Number(body?.temperature)) ? Number(body.temperature) : 0.7;
        const maxTokens = Math.min(8192, Math.max(64, Math.round(Number(body?.maxTokens) || 4096)));
        const wantStream = body?.stream === true;

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), wantStream ? 300000 : 120000);
        const onReqClose = () => controller.abort();
        request.on('close', onReqClose);
        let chatRes;
        try {
          chatRes = await fetchImpl(`${baseUrl}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: modelName,
              messages,
              temperature,
              max_tokens: maxTokens,
              ...(wantStream ? { stream: true } : {}),
            }),
            signal: controller.signal,
          });
          if (!chatRes.ok) {
            const errData = await chatRes.json().catch(() => ({}));
            sendJson(response, chatRes.status >= 500 ? 503 : chatRes.status, {
              error: chatRes.status >= 500 ? 'LLM_UNAVAILABLE' : 'LLM_ERROR',
              message: errData?.error?.message || errData?.message || `文本模型返回 HTTP ${chatRes.status}`,
            });
            return;
          }
          if (wantStream && chatRes.body) {
            response.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache, no-transform',
              Connection: 'keep-alive',
              'X-Accel-Buffering': 'no',
            });
            const reader = chatRes.body.getReader();
            const decoder = new TextDecoder();
            let sseBuf = '';
            let streamModel = modelName;
            let inThinkTag = false;
            let tagCarry = '';
            const emitDelta = (reasoning, content) => {
              if (!reasoning && !content) return;
              response.write(`data: ${JSON.stringify({ type: 'delta', ...(reasoning ? { reasoning } : {}), ...(content ? { content } : {}) })}\n\n`);
            };
            const flushChunkText = (chunkText, isEnd = false) => {
              let buf = tagCarry + chunkText;
              tagCarry = '';
              while (buf.length) {
                if (!inThinkTag) {
                  const openIdx = buf.indexOf('<think>');
                  if (openIdx >= 0) {
                    const before = buf.slice(0, openIdx);
                    if (before) emitDelta('', before);
                    buf = buf.slice(openIdx + 7);
                    inThinkTag = true;
                  } else {
                    const partial = !isEnd && buf.lastIndexOf('<') >= Math.max(0, buf.length - 6) ? buf.lastIndexOf('<') : -1;
                    if (partial >= 0) {
                      tagCarry = buf.slice(partial);
                      buf = buf.slice(0, partial);
                    }
                    if (buf) emitDelta('', buf);
                    break;
                  }
                } else {
                  const closeIdx = buf.indexOf('</think>');
                  if (closeIdx >= 0) {
                    const inside = buf.slice(0, closeIdx);
                    if (inside) emitDelta(inside, '');
                    buf = buf.slice(closeIdx + 8);
                    inThinkTag = false;
                  } else {
                    const partial = !isEnd && buf.lastIndexOf('<') >= Math.max(0, buf.length - 7) ? buf.lastIndexOf('<') : -1;
                    if (partial >= 0) {
                      tagCarry = buf.slice(partial);
                      buf = buf.slice(0, partial);
                    }
                    if (buf) emitDelta(buf, '');
                    break;
                  }
                }
              }
            };
            const handleSseLine = (line) => {
              const trimmed = line.trim();
              if (!trimmed.startsWith('data:')) return;
              const payloadText = trimmed.slice(5).trim();
              if (!payloadText || payloadText === '[DONE]') return;
              try {
                const parsed = JSON.parse(payloadText);
                if (parsed?.model) streamModel = parsed.model;
                const delta = parsed?.choices?.[0]?.delta || {};
                const rText = typeof delta.reasoning_content === 'string'
                  ? delta.reasoning_content
                  : (typeof delta.reasoning === 'string' ? delta.reasoning : '');
                const cText = typeof delta.content === 'string' ? delta.content : '';
                if (rText) emitDelta(rText, '');
                if (cText) flushChunkText(cText, false);
              } catch { /* ignore malformed chunk */ }
            };
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              sseBuf += decoder.decode(value, { stream: true });
              const lines = sseBuf.split(/\r?\n/);
              sseBuf = lines.pop() || '';
              for (const line of lines) handleSseLine(line);
            }
            if (sseBuf.trim()) handleSseLine(sseBuf);
            flushChunkText('', true);
            response.write(`data: ${JSON.stringify({ type: 'done', model: streamModel, durationMs: Math.max(0, Date.now() - startedAtMs) })}\n\n`);
            response.end();
            return;
          }
          const chatJson = await chatRes.json();
          const msgObj = chatJson?.choices?.[0]?.message || {};
          const parsed = splitThinkContent(msgObj.content || '');
          const reasoning = typeof msgObj.reasoning_content === 'string' && msgObj.reasoning_content.trim()
            ? msgObj.reasoning_content.trim()
            : parsed.thinking;
          const reply = parsed.reply || (reasoning && !parsed.reply ? '' : String(msgObj.content || '').trim());
          sendJson(response, 200, {
            ok: true,
            model: chatJson?.model || modelName,
            reply,
            thinking: reasoning,
            usage: chatJson?.usage || null,
            durationMs: Math.max(0, Date.now() - startedAtMs),
          });
        } finally {
          clearTimeout(timer);
          request.off('close', onReqClose);
        }
      } catch (error) {
        if (!response.headersSent) {
          const msg = error?.name === 'AbortError' ? '文本模型响应超时' : '文本模型未连接或未启动';
          sendJson(response, 503, { error: 'LLM_UNAVAILABLE', message: msg });
        } else {
          try {
            response.write(`data: ${JSON.stringify({ type: 'error', message: error?.message || '连接中断' })}\n\n`);
            response.end();
          } catch { /* ignore */ }
        }
      }
      return;
    }

    if (pathname.startsWith('/api/comfy/history/') && request.method === 'DELETE') {
      const id = decodeURIComponent(pathname.slice('/api/comfy/history/'.length)).trim();
      if (!id) {
        sendJson(response, 400, { ok: false, error: 'INVALID_ID', message: '缺少记录 ID' });
        return;
      }
      try {
        await ensurePendingLoaded();
        if (id.startsWith('job-')) {
          const promptId = id.slice('job-'.length);
          const { url } = await readConfig();
          if (url && promptId) {
            try {
              const queueData = await fetchComfyJson(url, '/queue', {}, 5000);
              const running = Array.isArray(queueData?.queue_running) ? queueData.queue_running : [];
              const queued = Array.isArray(queueData?.queue_pending) ? queueData.queue_pending : [];
              const isRunning = running.some((entry) => Array.isArray(entry) && entry[1] === promptId);
              const isQueued = queued.some((entry) => Array.isArray(entry) && entry[1] === promptId);
              if (isRunning) {
                await fetchComfyJson(url, '/interrupt', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ prompt_id: promptId }),
                }, 5000).catch(() => {});
              } else if (isQueued) {
                await fetchComfyJson(url, '/queue', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ delete: [promptId] }),
                }, 5000).catch(() => {});
              }
            } catch {
              await fetchComfyJson(url, '/queue', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ delete: [promptId] }),
              }, 5000).catch(() => {});
            }
          }
          if (pendingJobs.delete(promptId)) {
            await savePendingJobs().catch(() => {});
          }
          sendJson(response, 200, { ok: true, id, cancelled: true });
          return;
        }
        const existingItems = await readHistory();
        const matched = existingItems.find((item) => item.id === id);
        if (!matched) {
          sendJson(response, 404, { ok: false, error: 'NOT_FOUND', message: '未找到该记录' });
          return;
        }
        const nextItems = existingItems.filter((item) => item.id !== id);
        await writeHistory(nextItems);
        if (matched.filename && path.basename(matched.filename) === matched.filename) {
          await rm(path.join(outputsDir, matched.filename), { force: true });
        }
        sendJson(response, 200, { ok: true, id });
      } catch (error) {
        sendJson(response, 500, { ok: false, error: 'DELETE_FAILED', message: error.message || String(error) });
      }
      return;
    }

    sendJson(response, 404, { error: 'NOT_FOUND', message: 'Not Found' });
  };
}
