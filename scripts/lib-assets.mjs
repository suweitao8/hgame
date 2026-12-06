#!/usr/bin/env node
// Zero-blind-scan WebAsset library search & one-command dependency-complete importer for HGame projects.
// Usage:
//   npm run lib -- stats [--json]
//   npm run lib -- search <query> [--type sfx|music|stream|vfx|model|material|character|all] [--limit 12] [--json]
//   npm run lib -- use <type> <id> [--game <dir>] [--max-variants 3] [--dry-run] [--json]
import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

export const ASSET_TYPES = Object.freeze(['sfx', 'music', 'stream', 'vfx', 'model', 'material', 'character']);
const BUILTIN_VFX_MESHES = new Set([
  'quad', 'cube', 'sphere', 'hemisphere', 'ring', 'disc', 'cone', 'cylinder', 'crystal', 'conesmall_tophat',
]);

function readJsonSync(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function isWebAssetRoot(dir) {
  if (!dir || !fs.existsSync(dir)) return false;
  return fs.existsSync(path.join(dir, 'hgame-assets-cn', 'built'))
    || fs.existsSync(path.join(dir, 'assets', 'vfx', 'packs'))
    || fs.existsSync(path.join(dir, 'assets', 'characters', 'index.json'));
}

/**
 * Resolves the local WebAsset directory from CLI flag, env vars, `.hgame.local.json`, or relative repo paths.
 * Never embeds user-specific hardcoded paths.
 * @param {{ webassetDir?: string, cwd?: string, rootDir?: string }} [opts]
 * @returns {string | null}
 */
export function resolveWebAssetRoot({ webassetDir = '', cwd = process.cwd(), rootDir = repoRoot } = {}) {
  if (webassetDir) {
    const abs = path.resolve(cwd, webassetDir);
    return isWebAssetRoot(abs) ? abs : null;
  }
  for (const envKey of ['HGAME_WEBASSET_DIR', 'WEBASSET_DIR']) {
    const envVal = process.env[envKey];
    if (envVal) {
      const abs = path.resolve(envVal);
      if (isWebAssetRoot(abs)) return abs;
    }
  }

  const checkLocalConfig = (dir) => {
    const cfg = readJsonSync(path.join(dir, '.hgame.local.json'));
    if (cfg?.webAssetDir) {
      const abs = path.resolve(dir, cfg.webAssetDir);
      if (isWebAssetRoot(abs)) return abs;
    }
    return null;
  };

  const probeDirs = [
    rootDir,
    cwd,
    path.resolve(cwd, '..'),
    path.resolve(cwd, '..', 'HGame'),
    path.resolve(cwd, '..', '..', 'HGame'),
  ];
  for (const dir of probeDirs) {
    const fromCfg = checkLocalConfig(dir);
    if (fromCfg) return fromCfg;
    const direct = path.join(dir, 'webasset');
    if (isWebAssetRoot(direct)) return direct;
  }
  return null;
}

function loadSfxItems(webassetDir) {
  const file = path.join(webassetDir, 'hgame-assets-cn', 'built', 'audio', 'cue_table.json');
  const data = readJsonSync(file);
  const cues = Array.isArray(data?.cues) ? data.cues : Object.values(data?.cues || {});
  return cues.map((c) => {
    const variants = Array.isArray(c.variants) ? c.variants : [];
    const firstDur = variants[0]?.duration ?? null;
    return {
      type: 'sfx',
      id: c.cueName || c.id || '',
      name: c.cueName || c.id || '',
      category: c.category || c.bus || 'sfx',
      bus: c.bus || 'sfx',
      surfaceType: c.surfaceType || null,
      variantCount: variants.length,
      durationSec: firstDur !== null ? +Number(firstDur).toFixed(2) : null,
      variants,
      searchText: `${c.cueName || ''} ${c.category || ''} ${c.surfaceType || ''} ${c.bus || ''} ${(variants[0]?.path || '')}`.toLowerCase(),
    };
  }).filter((item) => item.id);
}

function loadMusicItems(webassetDir) {
  const file = path.join(webassetDir, 'hgame-assets-cn', 'built', 'audio', 'music_table.json');
  const data = readJsonSync(file);
  const tracks = Array.isArray(data?.tracks) ? data.tracks
    : Array.isArray(data?.music) ? data.music
    : Array.isArray(data?.bgm) ? data.bgm
    : Object.values(data || {}).find(Array.isArray) || [];
  return tracks.map((t) => ({
    type: 'music',
    id: t.cueName || t.id || '',
    name: t.cueName || t.name || '',
    kind: t.kind || 'bgm',
    category: t.category || t.scope || 'universal',
    bpm: t.bpm ?? null,
    loop: Boolean(t.loop),
    durationSec: t.durationSec != null ? +Number(t.durationSec).toFixed(1) : null,
    relPath: t.path || '',
    searchText: `${t.cueName || ''} ${t.kind || ''} ${t.category || ''} ${t.scope || ''} ${t.path || ''}`.toLowerCase(),
  })).filter((item) => item.id && item.relPath);
}

function loadStreamItems(webassetDir) {
  const file = path.join(webassetDir, 'hgame-assets-cn', 'built', 'audio', 'streams_table.json');
  const data = readJsonSync(file);
  const streams = Array.isArray(data?.streams) ? data.streams : Object.values(data?.streams || {});
  return streams.map((s) => ({
    type: 'stream',
    id: s.id || s.name || '',
    name: s.name || s.id || '',
    pack: s.pack || '',
    category: s.bus || 'ambient',
    durationSec: s.duration != null ? +Number(s.duration).toFixed(1) : null,
    relPath: s.path || '',
    searchText: `${s.id || ''} ${s.name || ''} ${s.pack || ''} ${s.relDir || ''} ${s.bus || ''}`.toLowerCase(),
  })).filter((item) => item.id && item.relPath);
}

function loadVfxItems(webassetDir) {
  const vfxRoot = path.join(webassetDir, 'assets', 'vfx');
  const packsIdx = readJsonSync(path.join(vfxRoot, 'packs', 'packs_index.json'));
  const packs = Array.isArray(packsIdx?.packs) ? packsIdx.packs : [];
  const items = [];
  for (const p of packs) {
    const packId = p.id;
    const manifestRel = p.manifestFile || `packs/${packId}/pack_index.json`;
    const packMeta = readJsonSync(path.join(vfxRoot, manifestRel));
    if (!packMeta) continue;
    const effects = Array.isArray(packMeta.effects) ? packMeta.effects : [];
    for (const fx of effects) {
      const fxId = fx.id || fx.name || '';
      if (!fxId) continue;
      items.push({
        type: 'vfx',
        id: `${packId}/${fxId}`,
        effectId: fxId,
        packId,
        packName: p.name || packMeta.name || packId,
        name: fx.label || fx.name || fxId,
        loop: Boolean(fx.loop),
        durationSec: fx.duration != null ? +Number(fx.duration).toFixed(2) : null,
        layerCount: fx.layerCount ?? null,
        recipeFile: fx.file || `packs/${packId}/recipes/${fxId}.vfx.json`,
        atlasImage: packMeta.atlasImage || `packs/${packId}/atlas.png`,
        atlasMeta: packMeta.atlasMeta || `packs/${packId}/atlas.json`,
        meshAliases: packMeta.meshAliases || {},
        searchText: `${packId} ${p.name || ''} ${fxId} ${fx.name || ''} ${fx.label || ''}`.toLowerCase(),
      });
    }
  }
  return items;
}

function loadCatalogItems(webassetDir) {
  const file = path.join(webassetDir, 'hgame-assets-cn', 'built', 'catalog.json');
  const data = readJsonSync(file);
  const models = (Array.isArray(data?.models) ? data.models : []).map((m) => ({
    type: 'model',
    id: m.id || '',
    name: m.name || m.nameEn || m.id || '',
    nameEn: m.nameEn || '',
    group: m.group || m.kind || 'prop',
    tags: Array.isArray(m.tags) ? m.tags : [],
    relPath: m.path || '',
    fileKB: m.fileKB ?? null,
    tris: m.lods?.[0]?.tris ?? null,
    bounds: m.bounds || null,
    collider: m.collider || null,
    searchText: `${m.id || ''} ${m.name || ''} ${m.nameEn || ''} ${m.group || ''} ${m.kind || ''} ${(m.tags || []).join(' ')}`.toLowerCase(),
  })).filter((item) => item.id && item.relPath);

  const materials = (Array.isArray(data?.materials) ? data.materials : [])
    .filter((m) => m.id && m.id !== '__missing__')
    .map((m) => ({
      type: 'material',
      id: m.id,
      name: m.id,
      category: m.category || 'material',
      surfaceType: m.surfaceType || '',
      uvScale: m.uvScale ?? 1,
      scanSizeMeters: m.scanSizeMeters ?? 1,
      width: m.width ?? null,
      searchText: `${m.id} ${m.category || ''} ${m.surfaceType || ''} ${m.assetId || ''}`.toLowerCase(),
    }));

  return { models, materials };
}

function loadCharacterItems(webassetDir) {
  const file = path.join(webassetDir, 'assets', 'characters', 'index.json');
  const data = readJsonSync(file);
  const list = Array.isArray(data) ? data : (Array.isArray(data?.characters) ? data.characters : []);
  return list
    .filter((c) => c?.id && (c.models?.low?.path || c.models?.high?.path))
    .map((c) => ({
      type: 'character',
      id: c.id,
      name: c.name || c.id,
      aliases: Array.isArray(c.aliases) ? c.aliases : [],
      keywords: Array.isArray(c.keywords) ? c.keywords : [],
      hasLow: Boolean(c.models?.low?.path),
      hasHigh: Boolean(c.models?.high?.path),
      lowPath: c.models?.low?.path || null,
      lowBytes: c.models?.low?.bytes ?? null,
      highPath: c.models?.high?.path || null,
      searchText: `${c.id} ${c.name || ''} ${(c.aliases || []).join(' ')} ${(c.keywords || []).join(' ')} ${(c.props || []).join(' ')}`.toLowerCase(),
    }));
}

/**
 * Loads all available asset indexes from the given WebAsset root directory.
 * @param {string} webassetDir
 */
export function loadLibraryIndex(webassetDir) {
  const { models, materials } = loadCatalogItems(webassetDir);
  return {
    webassetDir,
    sfx: loadSfxItems(webassetDir),
    music: loadMusicItems(webassetDir),
    stream: loadStreamItems(webassetDir),
    vfx: loadVfxItems(webassetDir),
    model: models,
    material: materials,
    character: loadCharacterItems(webassetDir),
  };
}

/**
 * Computes compact summary counts & top groups/packs for quick orientation.
 * @param {ReturnType<typeof loadLibraryIndex>} lib
 */
export function summarizeLibrary(lib) {
  const vfxPacks = new Set(lib.vfx.map((x) => x.packId));
  const modelGroups = new Set(lib.model.map((x) => x.group));
  const musicCategories = new Set(lib.music.map((x) => x.category));
  const riggedChars = lib.character.filter((c) => c.hasLow).length;
  return {
    counts: {
      sfx: lib.sfx.length,
      music: lib.music.length,
      stream: lib.stream.length,
      vfx: lib.vfx.length,
      vfxPacks: vfxPacks.size,
      model: lib.model.length,
      modelGroups: modelGroups.size,
      material: lib.material.length,
      character: lib.character.length,
      characterRiggedLow: riggedChars,
    },
    vfxPacks: [...vfxPacks].sort(),
    modelGroups: [...modelGroups].sort(),
    musicCategories: [...musicCategories].sort(),
  };
}

/**
 * Ranks and filters library assets by space-separated tokens.
 * @param {ReturnType<typeof loadLibraryIndex>} lib
 * @param {string} query
 * @param {{ type?: string, limit?: number }} [options]
 */
export function searchLibrary(lib, query, { type = 'all', limit = 12 } = {}) {
  const tokens = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const selectedTypes = type === 'all' ? ASSET_TYPES : [type];
  const scored = [];
  for (const t of selectedTypes) {
    const list = lib[t];
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      let score = 0;
      if (tokens.length === 0) {
        score = t === 'character' && item.hasLow ? 10 : 1;
      } else {
        let matchedAll = true;
        const idLower = item.id.toLowerCase();
        const nameLower = String(item.name || '').toLowerCase();
        for (const tok of tokens) {
          if (!item.searchText.includes(tok)) {
            matchedAll = false;
            break;
          }
          if (idLower === tok || nameLower === tok) score += 20;
          else if (idLower.startsWith(tok) || nameLower.startsWith(tok)) score += 10;
          else if (idLower.includes(tok)) score += 6;
          else score += 3;
        }
        if (!matchedAll) continue;
        if (t === 'character' && item.hasLow) score += 4;
      }
      scored.push({ score, item });
    }
  }
  scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
  const capped = scored.slice(0, Math.max(1, limit)).map((s) => formatSearchHit(s.item));
  return { query, type, totalMatches: scored.length, results: capped };
}

function formatSearchHit(item) {
  switch (item.type) {
    case 'sfx':
      return { type: 'sfx', id: item.id, category: item.category, variants: item.variantCount, durationSec: item.durationSec };
    case 'music':
      return { type: 'music', id: item.id, kind: item.kind, category: item.category, bpm: item.bpm, durationSec: item.durationSec, loop: item.loop };
    case 'stream':
      return { type: 'stream', id: item.id, pack: item.pack, durationSec: item.durationSec };
    case 'vfx':
      return { type: 'vfx', id: item.id, pack: item.packId, name: item.name, layers: item.layerCount, durationSec: item.durationSec, loop: item.loop };
    case 'model':
      return { type: 'model', id: item.id, name: item.name, group: item.group, tris: item.tris, fileKB: item.fileKB };
    case 'material':
      return { type: 'material', id: item.id, category: item.category, surfaceType: item.surfaceType, uvScale: item.uvScale };
    case 'character':
      return { type: 'character', id: item.id, name: item.name, hasLow: item.hasLow, lowKB: item.lowBytes ? Math.round(item.lowBytes / 1024) : null };
    default:
      return { type: item.type, id: item.id };
  }
}

function collectVfxMeshKeys(recipe) {
  const keys = new Set();
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const el of node) walk(el);
      return;
    }
    if (typeof node.mesh === 'string' && node.mesh.trim()) keys.add(node.mesh.trim());
    if (typeof node.meshKey === 'string' && node.meshKey.trim()) keys.add(node.meshKey.trim());
    for (const v of Object.values(node)) {
      if (v && typeof v === 'object') walk(v);
    }
  };
  walk(recipe);
  return [...keys].filter((k) => !BUILTIN_VFX_MESHES.has(k.toLowerCase()));
}

async function copyIfPlanned(src, dest, gameDir, copied, dryRun) {
  if (!fs.existsSync(src)) {
    throw new Error(`Missing source asset file: ${path.basename(src)}`);
  }
  const rel = './' + path.relative(gameDir, dest).replace(/\\/g, '/');
  if (!dryRun) {
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(src, dest);
  }
  copied.push(rel);
  return rel;
}

function sanitizeSegment(raw) {
  return String(raw || '').replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '') || 'asset';
}

/**
 * Copies a curated asset and all of its runtime dependencies into `<gameDir>/assets/`.
 * @param {ReturnType<typeof loadLibraryIndex>} lib
 * @param {string} type
 * @param {string} id
 * @param {{ gameDir: string, maxVariants?: number, dryRun?: boolean }} options
 */
export async function importAssetToGame(lib, type, id, { gameDir, maxVariants = 3, dryRun = false } = {}) {
  if (!ASSET_TYPES.includes(type)) {
    throw new Error(`Unsupported asset type "${type}". Expected one of: ${ASSET_TYPES.join(', ')}`);
  }
  if (!gameDir) {
    throw new Error('Target game directory required (pass --game <dir> or run inside a game folder with game.config.json)');
  }
  const absGameDir = path.resolve(gameDir);
  if (!dryRun && !fs.existsSync(absGameDir)) {
    throw new Error(`Game directory does not exist: ${absGameDir}`);
  }

  const copied = [];
  const audioBuiltDir = path.join(lib.webassetDir, 'hgame-assets-cn', 'built', 'audio');
  const cnBuiltDir = path.join(lib.webassetDir, 'hgame-assets-cn', 'built');

  if (type === 'sfx') {
    const item = lib.sfx.find((x) => x.id === id) || lib.sfx.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!item) throw new Error(`SFX cue not found: "${id}". Run "npm run lib -- search <keyword> --type sfx" first.`);
    const takeCount = Math.max(1, Math.min(item.variants.length, Number(maxVariants) || 3));
    const safeCue = sanitizeSegment(item.id);
    const urls = [];
    for (let i = 0; i < takeCount; i++) {
      const v = item.variants[i];
      const src = path.join(audioBuiltDir, v.path);
      const ext = path.extname(v.path) || '.mp3';
      const dest = path.join(absGameDir, 'assets', 'audio', 'sfx', safeCue, `${safeCue}_${String(i + 1).padStart(2, '0')}${ext}`);
      urls.push(await copyIfPlanned(src, dest, absGameDir, copied, dryRun));
    }
    return {
      ok: true,
      type,
      id: item.id,
      dryRun,
      files: copied,
      snippet: `audio.registerCue('${item.id}', { urls: ${JSON.stringify(urls)}, bus: '${item.bus}' });`,
    };
  }

  if (type === 'music') {
    const item = lib.music.find((x) => x.id === id) || lib.music.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!item) throw new Error(`Music track not found: "${id}". Run "npm run lib -- search <keyword> --type music" first.`);
    const src = path.join(audioBuiltDir, item.relPath);
    const dest = path.join(absGameDir, 'assets', 'audio', 'music', path.basename(item.relPath));
    const rel = await copyIfPlanned(src, dest, absGameDir, copied, dryRun);
    return {
      ok: true,
      type,
      id: item.id,
      dryRun,
      bpm: item.bpm,
      loop: item.loop,
      files: copied,
      snippet: `audio.playMusic(new URL('${rel.replace(/^\.\//, '../')}', import.meta.url).href, { loop: ${item.loop} });`,
    };
  }

  if (type === 'stream') {
    const item = lib.stream.find((x) => x.id === id) || lib.stream.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!item) throw new Error(`Audio stream not found: "${id}". Run "npm run lib -- search <keyword> --type stream" first.`);
    const src = path.join(audioBuiltDir, item.relPath);
    const dest = path.join(absGameDir, 'assets', 'audio', 'streams', `${sanitizeSegment(item.id)}${path.extname(item.relPath) || '.mp3'}`);
    const rel = await copyIfPlanned(src, dest, absGameDir, copied, dryRun);
    return {
      ok: true,
      type,
      id: item.id,
      dryRun,
      files: copied,
      snippet: `// Stream URL: new URL('${rel.replace(/^\.\//, '../')}', import.meta.url).href`,
    };
  }

  if (type === 'vfx') {
    const matches = lib.vfx.filter((x) => x.id === id || x.effectId === id || x.id.toLowerCase() === id.toLowerCase() || x.effectId.toLowerCase() === id.toLowerCase());
    if (matches.length === 0) throw new Error(`VFX recipe not found: "${id}". Run "npm run lib -- search <keyword> --type vfx" first.`);
    if (matches.length > 1 && !id.includes('/')) {
      throw new Error(`Ambiguous VFX id "${id}"; specify pack prefix: ${matches.slice(0, 5).map((m) => m.id).join(', ')}`);
    }
    const item = matches[0];
    const vfxRoot = path.join(lib.webassetDir, 'assets', 'vfx');
    const packDirOut = path.join(absGameDir, 'assets', 'vfx', sanitizeSegment(item.packId));

    const recipeSrc = path.join(vfxRoot, item.recipeFile);
    const recipeData = readJsonSync(recipeSrc);
    if (!recipeData) throw new Error(`Unable to read VFX recipe JSON for "${item.id}"`);

    const recipeRel = await copyIfPlanned(recipeSrc, path.join(packDirOut, path.basename(recipeSrc)), absGameDir, copied, dryRun);
    const atlasPngSrc = path.join(vfxRoot, item.atlasImage);
    const atlasJsonSrc = path.join(vfxRoot, item.atlasMeta);
    const atlasPngRel = fs.existsSync(atlasPngSrc)
      ? await copyIfPlanned(atlasPngSrc, path.join(packDirOut, path.basename(atlasPngSrc)), absGameDir, copied, dryRun)
      : null;
    const atlasJsonRel = fs.existsSync(atlasJsonSrc)
      ? await copyIfPlanned(atlasJsonSrc, path.join(packDirOut, path.basename(atlasJsonSrc)), absGameDir, copied, dryRun)
      : null;

    // Resolve and copy any custom mesh dependencies referenced by layers/sub-emitters.
    const meshIndexRaw = readJsonSync(path.join(vfxRoot, 'meshes', 'mesh_index.json'));
    const meshMap = meshIndexRaw?.meshes || meshIndexRaw || {};
    const meshKeys = collectVfxMeshKeys(recipeData);
    const copiedMeshes = {};
    for (const key of meshKeys) {
      const aliased = item.meshAliases?.[key] || key;
      const entry = meshMap[key] || meshMap[aliased] || meshMap[key.toLowerCase()] || meshMap[aliased.toLowerCase()];
      const relMeshFile = typeof entry === 'string' ? entry : entry?.file;
      if (!relMeshFile) continue;
      const meshSrc = path.join(vfxRoot, relMeshFile);
      if (!fs.existsSync(meshSrc)) continue;
      const meshRel = await copyIfPlanned(meshSrc, path.join(packDirOut, 'meshes', path.basename(relMeshFile)), absGameDir, copied, dryRun);
      copiedMeshes[key] = meshRel;
    }

    return {
      ok: true,
      type,
      id: item.id,
      pack: item.packId,
      dryRun,
      recipe: recipeRel,
      atlasImage: atlasPngRel,
      atlasMeta: atlasJsonRel,
      meshes: copiedMeshes,
      files: copied,
      snippet: `const [recipe, atlasMeta] = await Promise.all([fetch(new URL('${recipeRel.replace(/^\.\//, '../')}', import.meta.url)).then(r => r.json()), fetch(new URL('${(atlasJsonRel || '').replace(/^\.\//, '../')}', import.meta.url)).then(r => r.json())]);`,
    };
  }

  if (type === 'model') {
    const item = lib.model.find((x) => x.id === id) || lib.model.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!item) throw new Error(`3D prop model not found: "${id}". Run "npm run lib -- search <keyword> --type model" first.`);
    const src = path.join(cnBuiltDir, item.relPath);
    const dest = path.join(absGameDir, 'assets', 'models', `${sanitizeSegment(item.id)}${path.extname(item.relPath) || '.glb'}`);
    const rel = await copyIfPlanned(src, dest, absGameDir, copied, dryRun);
    return {
      ok: true,
      type,
      id: item.id,
      dryRun,
      bounds: item.bounds,
      collider: item.collider,
      files: copied,
      snippet: `// 3D prop GLB: new URL('${rel.replace(/^\.\//, '../')}', import.meta.url).href`,
    };
  }

  if (type === 'material') {
    const item = lib.material.find((x) => x.id === id) || lib.material.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!item) throw new Error(`PBR material not found: "${id}". Run "npm run lib -- search <keyword> --type material" first.`);
    const matDir = path.join(cnBuiltDir, 'materials', item.id);
    if (!fs.existsSync(matDir)) throw new Error(`Material texture folder missing for "${item.id}"`);
    const entries = await readdir(matDir, { withFileTypes: true });
    const maps = {};
    for (const ent of entries) {
      if (!ent.isFile() || !/\.(?:png|webp|jpg|jpeg|ktx2)$/i.test(ent.name)) continue;
      const dest = path.join(absGameDir, 'assets', 'materials', sanitizeSegment(item.id), ent.name);
      const rel = await copyIfPlanned(path.join(matDir, ent.name), dest, absGameDir, copied, dryRun);
      maps[path.parse(ent.name).name] = rel;
    }
    return {
      ok: true,
      type,
      id: item.id,
      dryRun,
      surfaceType: item.surfaceType,
      uvScale: item.uvScale,
      maps,
      files: copied,
      snippet: `// PBR maps (${item.surfaceType}, uvScale=${item.uvScale}): ${JSON.stringify(maps)}`,
    };
  }

  if (type === 'character') {
    const item = lib.character.find((x) => x.id === id) || lib.character.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!item) throw new Error(`Character not found: "${id}". Run "npm run lib -- search <keyword> --type character" first.`);
    if (!item.lowPath) throw new Error(`Character "${item.id}" has no game-ready low-poly GLB yet.`);
    const charSrc = path.join(lib.webassetDir, 'assets', item.lowPath);
    const charOutDir = path.join(absGameDir, 'assets', 'characters', sanitizeSegment(item.id));
    const lowRel = await copyIfPlanned(charSrc, path.join(charOutDir, `${sanitizeSegment(item.id)}_low.glb`), absGameDir, copied, dryRun);

    // Also include sibling LOD1/LOD2/LOD3 files if present alongside low GLB.
    const srcDir = path.dirname(charSrc);
    if (fs.existsSync(srcDir)) {
      const siblings = await readdir(srcDir, { withFileTypes: true });
      for (const s of siblings) {
        if (!s.isFile()) continue;
        if (/lod[123].*\.(?:glb|png|webp|json)$/i.test(s.name)) {
          await copyIfPlanned(path.join(srcDir, s.name), path.join(charOutDir, s.name), absGameDir, copied, dryRun);
        }
      }
    }
    return {
      ok: true,
      type,
      id: item.id,
      name: item.name,
      dryRun,
      model: lowRel,
      files: copied,
      snippet: `// Rigged 3D character GLB: new URL('${lowRel.replace(/^\.\//, '../')}', import.meta.url).href`,
    };
  }

  throw new Error(`Unhandled asset type: ${type}`);
}

function parseCliArgs(argv) {
  const opts = {
    command: '',
    positionals: [],
    type: 'all',
    limit: 12,
    gameDir: '',
    webassetDir: '',
    maxVariants: 3,
    dryRun: false,
    json: false,
    help: false,
  };
  const take = (i, flag) => {
    const val = argv[i + 1];
    if (val === undefined || val.startsWith('--')) throw new Error(`${flag} requires a value`);
    return val;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--type' || a === '-t') opts.type = take(i++, a).toLowerCase();
    else if (a === '--limit' || a === '-n') opts.limit = Math.max(1, parseInt(take(i++, a), 10) || 12);
    else if (a === '--game' || a === '-g') opts.gameDir = take(i++, a);
    else if (a === '--webasset-dir') opts.webassetDir = take(i++, a);
    else if (a === '--max-variants') opts.maxVariants = Math.max(1, parseInt(take(i++, a), 10) || 3);
    else if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (!opts.command) opts.command = a.toLowerCase();
    else opts.positionals.push(a);
  }
  return opts;
}

function printHelp() {
  console.log([
    'HGame Shared Asset Library CLI (Zero-Blind-Scan Search & Import)',
    '',
    'Usage:',
    '  npm run lib -- stats [--json]',
    '  npm run lib -- search <query> [--type sfx|music|stream|vfx|model|material|character|all] [--limit 12] [--json]',
    '  npm run lib -- use <type> <id> [--game <dir>] [--max-variants 3] [--dry-run] [--json]',
    '',
    'Examples:',
    '  npm run lib -- search sword --type sfx',
    '  npm run lib -- search arcane --type vfx',
    '  npm run lib -- search potion --type model',
    '  npm run lib -- use vfx flagship_bench/arpg_arcane_aura --game "../HTML/my-game"',
    '  npm run lib -- use sfx step_asphalt --game .',
  ].join('\n'));
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help || !opts.command) {
    printHelp();
    return;
  }

  const webassetDir = resolveWebAssetRoot({ webassetDir: opts.webassetDir });
  if (!webassetDir) {
    throw new Error('Local WebAsset library not found. Set HGAME_WEBASSET_DIR, configure .hgame.local.json webAssetDir, or pass --webasset-dir <dir>.');
  }
  const lib = loadLibraryIndex(webassetDir);

  if (opts.command === 'stats') {
    const summary = summarizeLibrary(lib);
    if (opts.json) {
      console.log(JSON.stringify(summary, null, 2));
    } else {
      const c = summary.counts;
      console.log(`HGame Shared Asset Library (WebAsset)`);
      console.log(`  sfx:       ${c.sfx} cues`);
      console.log(`  music:     ${c.music} tracks (${summary.musicCategories.slice(0, 8).join(', ')})`);
      console.log(`  stream:    ${c.stream} loops`);
      console.log(`  vfx:       ${c.vfx} recipes across ${c.vfxPacks} packs`);
      console.log(`  model:     ${c.model} 3D props (${summary.modelGroups.join(', ')})`);
      console.log(`  material:  ${c.material} PBR materials`);
      console.log(`  character: ${c.character} characters (${c.characterRiggedLow} with game-ready low-poly GLB)`);
    }
    return;
  }

  if (opts.command === 'search' || opts.command === 'find') {
    if (opts.type !== 'all' && !ASSET_TYPES.includes(opts.type)) {
      throw new Error(`Unknown --type "${opts.type}". Expected all or one of: ${ASSET_TYPES.join(', ')}`);
    }
    const query = opts.positionals.join(' ');
    const res = searchLibrary(lib, query, { type: opts.type, limit: opts.limit });
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`Found ${res.totalMatches} match(es) for "${query}" (type=${opts.type}, showing ${res.results.length}):`);
      for (const hit of res.results) {
        const meta = Object.entries(hit)
          .filter(([k, v]) => k !== 'type' && k !== 'id' && v !== null && v !== undefined && v !== '')
          .map(([k, v]) => `${k}=${v}`)
          .join(' ');
        console.log(`  [${hit.type}] ${hit.id}${meta ? '  (' + meta + ')' : ''}`);
      }
      if (res.results.length > 0) {
        const first = res.results[0];
        console.log(`Tip: import with -> npm run lib -- use ${first.type} "${first.id}" --game "<game-dir>"`);
      }
    }
    return;
  }

  if (opts.command === 'use' || opts.command === 'import') {
    const [typeArg, idArg] = opts.positionals;
    if (!typeArg || !idArg) {
      throw new Error('Usage: npm run lib -- use <type> <id> [--game <dir>]');
    }
    let gameDir = opts.gameDir;
    if (!gameDir && fs.existsSync(path.join(process.cwd(), 'game.config.json'))) {
      gameDir = process.cwd();
    }
    const res = await importAssetToGame(lib, typeArg.toLowerCase(), idArg, {
      gameDir,
      maxVariants: opts.maxVariants,
      dryRun: opts.dryRun,
    });
    if (opts.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`[lib:use] ${res.dryRun ? '(dry-run) ' : ''}Imported ${res.type} "${res.id}" (${res.files.length} file(s)):`);
      for (const f of res.files) console.log(`  + ${f}`);
      if (res.snippet) console.log(`Snippet:\n  ${res.snippet}`);
    }
    return;
  }

  throw new Error(`Unknown command "${opts.command}". Expected: stats | search | use`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error('[lib] ' + err.message);
    process.exitCode = 1;
  });
}
