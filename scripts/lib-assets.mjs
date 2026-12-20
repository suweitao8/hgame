#!/usr/bin/env node
// Zero-blind-scan WebAsset library search & one-command dependency-complete importer for HGame projects.
// Usage:
//   npm run lib -- stats [--json]
//   npm run lib -- search <query> [--type sfx|music|stream|character|scene|all] [--limit 12] [--json]
//   npm run lib -- use <type> <id> [--game <dir>] [--max-variants 3] [--dry-run] [--json]
import { copyFile, mkdir } from 'node:fs/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');

export const ASSET_TYPES = Object.freeze(['sfx', 'music', 'stream', 'character', 'scene']);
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
  return fs.existsSync(path.join(dir, 'hgame-assets-cn', 'built', 'audio'));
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
  const raw = path.join(webassetDir, 'hgame-assets-cn', 'raw', 'universal-sound-fx');
  for (const row of readJsonSync(path.join(raw, 'manifest.json')) || []) {
    if (!row.duration) continue;
    const name = path.basename(row.path, '.wav').replace(/[^a-z0-9_-]/gi, '_');
    cues.push({ cueName: 'usfx_' + row.sha256.slice(0, 12) + '_' + name, category: row.category,
      variants: [{ path: row.path, duration: row.duration, universal: true }] });
  }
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

export function loadLibraryIndex(webassetDir) {
  const shared = readJsonSync(path.join(webassetDir, 'hgame-assets-cn/raw/shared/index.json')) || [];
  return {
    webassetDir,
    ...Object.fromEntries(['character', 'scene'].map(type => [type, shared.filter(x => x.type === type)
      .map(x => ({ ...x, searchText: JSON.stringify(x).toLowerCase() }))])),
    sfx: loadSfxItems(webassetDir),
    music: loadMusicItems(webassetDir),
    stream: loadStreamItems(webassetDir),
  };
}

/**
 * Computes compact summary counts & top groups/packs for quick orientation.
 * @param {ReturnType<typeof loadLibraryIndex>} lib
 */
export function summarizeLibrary(lib) {
  const musicCategories = new Set(lib.music.map((x) => x.category));
  return {
    counts: {
      character: lib.character.length, scene: lib.scene.length,
      sfx: lib.sfx.length,
      music: lib.music.length,
      stream: lib.stream.length,
    },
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
        score = 1;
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
    case 'scene':
    case 'character':
      return { type: item.type, id: item.id, name: item.name, project: item.project, files: item.files.length };
    case 'sfx':
      return { type: 'sfx', id: item.id, category: item.category, variants: item.variantCount, durationSec: item.durationSec };
    case 'music':
      return { type: 'music', id: item.id, kind: item.kind, category: item.category, bpm: item.bpm, durationSec: item.durationSec, loop: item.loop };
    case 'stream':
      return { type: 'stream', id: item.id, pack: item.pack, durationSec: item.durationSec };
    default:
      return { type: item.type, id: item.id };
  }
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

  if (type === 'character' || type === 'scene') {
    const item = lib[type].find(x => x.id === id);
    if (!item || !/^[a-z0-9_-]+$/i.test(id)) throw new Error('Unknown shared asset');
    const root = path.join(lib.webassetDir, 'hgame-assets-cn/raw/shared', type, id);
    const output = path.join(absGameDir, 'assets', 'shared', type, id);
    for (const f of item.files) {
      if (!/^[a-z0-9_-][a-z0-9_.-]*$/i.test(f.name) || !fs.existsSync(path.join(root, f.name)) ||
          fs.existsSync(path.join(output, f.name))) throw new Error('Unsafe, missing or existing file: ' + f.name);
    }
    for (const f of item.files) await copyIfPlanned(path.join(root,f.name), path.join(output,f.name), absGameDir, copied, dryRun);
    return { ok: true, type, id, dryRun, files: copied, snippet: '' };
  }

  if (type === 'sfx') {
    const item = lib.sfx.find((x) => x.id === id) || lib.sfx.find((x) => x.id.toLowerCase() === id.toLowerCase());
    if (!item) throw new Error(`SFX cue not found: "${id}". Run "npm run lib -- search <keyword> --type sfx" first.`);
    const takeCount = Math.max(1, Math.min(item.variants.length, Number(maxVariants) || 3));
    const safeCue = sanitizeSegment(item.id);
    const urls = [];
    for (let i = 0; i < takeCount; i++) {
      const v = item.variants[i];
      const src = path.join(v.universal ? path.join(lib.webassetDir, 'hgame-assets-cn/raw/universal-sound-fx') : audioBuiltDir, v.path);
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
    '  npm run lib -- search <query> [--type sfx|music|stream|character|scene|all] [--limit 12] [--json]',
    '  npm run lib -- use <type> <id> [--game <dir>] [--max-variants 3] [--dry-run] [--json]',
    '',
    'Examples:',
    '  npm run lib -- search sword --type sfx',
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
      console.log(`  character: ${c.character}  scene: ${c.scene}`);
      console.log(`  sfx:       ${c.sfx} cues`);
      console.log(`  music:     ${c.music} tracks (${summary.musicCategories.slice(0, 8).join(', ')})`);
      console.log(`  stream:    ${c.stream} loops`);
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
