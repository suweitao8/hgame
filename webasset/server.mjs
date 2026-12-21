import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAssetBackup, listBackups, resolveBackupDir } from './lib/asset-backup.mjs';
import { openAssetDb, resolveDefaultDbPath } from './lib/asset-db.mjs';
import { createAssetHandler } from './lib/asset-server.mjs';
import { createComfyStudioHandler } from './lib/comfy-studio-server.mjs';
import { createDramaHandler } from './lib/drama-server.mjs';
import { createGameApiHandler } from './lib/game-server.mjs';
import { createHGameAssetHandler } from './lib/hgame-asset-server.mjs';
import { createLocalHtmlGameLibrary } from './lib/local-html-games.mjs';
import { createStaticHandler } from './lib/server-core.mjs';

export const WEBASSET_PORT = 4174;
const PROJECT_ROOT = fileURLToPath(new URL('.', import.meta.url));
const HGAME_ROOT = path.resolve(PROJECT_ROOT, '..');

function resolveDefaultHtmlGamesRoot() {
  if (process.env.WEBASSET_HTML_GAMES_ROOT?.trim()) {
    return path.resolve(process.env.WEBASSET_HTML_GAMES_ROOT.trim());
  }
  if (process.env.HGAME_GAMES_ROOT?.trim()) {
    return path.resolve(process.env.HGAME_GAMES_ROOT.trim());
  }
  const localCfgPath = path.join(HGAME_ROOT, '.hgame.local.json');
  if (existsSync(localCfgPath)) {
    try {
      const cfg = JSON.parse(readFileSync(localCfgPath, 'utf8'));
      if (typeof cfg?.gamesRootDir === 'string' && cfg.gamesRootDir.trim()) {
        return path.resolve(HGAME_ROOT, cfg.gamesRootDir.trim());
      }
    } catch {
      // Fall back to sibling HTML directory.
    }
  }
  return path.resolve(HGAME_ROOT, '..', 'HTML');
}

function resolveHGameRuntimeRoot(siteRoot) {
  const repoRuntime = path.join(HGAME_ROOT, 'assets', 'runtime');
  if (existsSync(path.join(repoRuntime, 'index.js'))) return repoRuntime;
  const legacyRuntime = path.join(siteRoot, 'public', 'runtime', 'hgame');
  return existsSync(legacyRuntime) ? legacyRuntime : repoRuntime;
}

function resolveThreeRoot(siteRoot) {
  const candidates = [
    path.join(siteRoot, 'node_modules', 'three'),
    path.join(HGAME_ROOT, 'node_modules', 'three'),
  ];
  for (const candidate of candidates) {
    if (existsSync(path.join(candidate, 'package.json'))) return candidate;
  }
  return candidates[1];
}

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

const DEFAULT_HTML_GAMES_ROOT = resolveDefaultHtmlGamesRoot();

  studio = null,
export function createWebAssetServer({
  preview = true,
  siteRoot = PROJECT_ROOT,
  imageRoot = path.join(siteRoot, 'assets'),
  characterCatalog = path.join(imageRoot, 'characters', 'index.json'),
  gamesRoot = path.join(siteRoot, 'assets', 'games'),
  hgameAssetRoot = path.join(imageRoot, 'hgame'),
  proceduralRoot = path.join(imageRoot, 'procedural'),
  dbPath = null,
  backupDir = null,
  materialLibraryRoot = null,
  unrealExportRoot = null,
  anim23Root = null,
  htmlGamesRoot = DEFAULT_HTML_GAMES_ROOT,
  dramaRoot = null,
  comfyStudioCacheDir = null,
  comfyFetch = fetch,
  ...assetOptions
} = {}) {
  const resolvedSiteRoot = path.resolve(siteRoot);
  const resolvedImageRoot = path.resolve(imageRoot);
  const resolvedDramaRoot = dramaRoot ? path.resolve(dramaRoot) : path.join(resolvedSiteRoot, 'data', 'drama');
  const defaultImageRoot = path.join(resolvedSiteRoot, 'assets');
  const resolvedDbPath = dbPath
    || (resolvedImageRoot === defaultImageRoot
      ? resolveDefaultDbPath(resolvedSiteRoot)
      : path.join(path.dirname(resolvedImageRoot), 'assets.db'));
  const assetDb = openAssetDb(resolvedDbPath);

  const handleAssets = createAssetHandler({
    imageRoot: resolvedImageRoot,
    characterCatalog,
    assetDb,
    ...assetOptions,
  });
  const handleHGameAssets = createHGameAssetHandler({
    siteRoot: resolvedSiteRoot,
    hgameAssetRoot,
    proceduralRoot,
    assetDb,
    materialLibraryRoot,
    unrealExportRoot,
    anim23Root,
  });
  mkdirSync(path.join(gamesRoot, 'files'), { recursive: true });
  const localGames = createLocalHtmlGameLibrary(htmlGamesRoot);
  const handleGames = createGameApiHandler(gamesRoot, { listLocalGames: localGames.list });
  const handleComfyStudio = createComfyStudioHandler({
    siteRoot: resolvedSiteRoot,
    ...(comfyStudioCacheDir ? { cacheDir: comfyStudioCacheDir } : {}),
    if (request.url === '/api/project-studio') {
      return sendJson(response,200,studio ? {project:'咒术回战',path:'/studio/KaisenPK/'} : null);
    }
    if (studio?.(request,response)) return;
    fetchImpl: comfyFetch,
  });
  const handleDrama = createDramaHandler({
    siteRoot: resolvedSiteRoot,
    dramaRoot: resolvedDramaRoot,
  });
  const handlePublic = createStaticHandler(path.join(resolvedSiteRoot, 'public'));
  const handleRuntime = createStaticHandler(resolveHGameRuntimeRoot(resolvedSiteRoot), { basePath: '/runtime/hgame' });
  const cnBuiltRoot = path.join(resolvedSiteRoot, 'hgame-assets-cn', 'built');
  const handleCnAssets = existsSync(cnBuiltRoot)
    ? createStaticHandler(cnBuiltRoot, { basePath: '/assets/cn' })
    : (_req, _res, next) => next();
  const handleThree = createStaticHandler(resolveThreeRoot(resolvedSiteRoot), { basePath: '/vendor/three' });

  const server = createServer(async (request, response) => {
    const reqUrl = new URL(request.url || '/', 'http://127.0.0.1');
    const pathname = reqUrl.pathname;
    if (!preview && /^\/api\/games(?:\/|$)/.test(pathname)) {
      response.writeHead(404).end();
      return;
    }

    if (pathname === '/api/assets/db/summary' && request.method === 'GET') {
      try {
        await handleAssets.ensureDbReady?.();
        sendJson(response, 200, assetDb.getArtSummary());
      } catch (error) {
        sendJson(response, 500, { error: 'DB_ERROR', message: error.message });
      }
      return;
    }

    if (pathname === '/api/assets/db/search' && request.method === 'GET') {
      try {
        const result = assetDb.searchArtAssets({
          query: reqUrl.searchParams.get('q') || '',
          domain: reqUrl.searchParams.get('domain') || '',
          category: reqUrl.searchParams.get('category') || '',
          ext: reqUrl.searchParams.get('ext') || '',
          limit: reqUrl.searchParams.get('limit') || 100,
          offset: reqUrl.searchParams.get('offset') || 0,
        });
        sendJson(response, 200, result);
      } catch (error) {
        sendJson(response, 500, { error: 'DB_ERROR', message: error.message });
      }
      return;
    }

    if (pathname === '/api/assets/db/sync' && request.method === 'POST') {
      try {
        await handleAssets.ensureDbReady?.();
        const rehash = reqUrl.searchParams.get('rehash') === 'true';
        const result = await assetDb.syncArtCatalog({ webassetRoot: resolvedSiteRoot, rehash });
        sendJson(response, 200, { ok: true, ...result });
      } catch (error) {
        sendJson(response, 500, { error: 'DB_SYNC_ERROR', message: error.message });
      }
      return;
    }

    if (pathname === '/api/assets/db/backups' && request.method === 'GET') {
      try {
        const resolvedBackup = resolveBackupDir({ hgameRoot: HGAME_ROOT, overrideDir: backupDir });
        const diskBackups = await listBackups({ backupDir: resolvedBackup });
        const dbSnapshots = assetDb.listBackupSnapshots(30);
        sendJson(response, 200, { ...diskBackups, dbSnapshots });
      } catch (error) {
        sendJson(response, 500, { error: 'BACKUP_LIST_ERROR', message: error.message });
      }
      return;
    }

    if (pathname === '/api/assets/db/backup' && request.method === 'POST') {
      try {
        await handleAssets.ensureDbReady?.();
        const result = await createAssetBackup({
          webassetRoot: resolvedSiteRoot,
          hgameRoot: HGAME_ROOT,
          assetDb,
          backupDir,
          notes: reqUrl.searchParams.get('notes') || 'api-triggered',
        });
        sendJson(response, 201, result);
      } catch (error) {
        sendJson(response, 500, { error: 'BACKUP_ERROR', message: error.message });
      }
      return;
    }

    if (pathname === '/api/games' || pathname.startsWith('/api/games/')) {
      await handleGames(request, response);
    } else if (pathname.startsWith('/api/comfy/') || pathname.startsWith('/files/comfy-studio/')) {
      await handleComfyStudio(request, response);
    } else if (pathname.startsWith('/api/drama/') || pathname.startsWith('/files/drama/')) {
      await handleDrama(request, response);
    } else if (pathname.startsWith('/runtime/hgame/')) {
      await handleRuntime(request, response, () => {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not Found');
      });
    } else if (pathname.startsWith('/assets/cn/')) {
      await handleCnAssets(request, response, () => {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not Found');
      });
    } else if (
      pathname.startsWith('/api/hgame/') ||
      pathname.startsWith('/files/hgame/') ||
      pathname.startsWith('/files/procedural/') ||
      pathname.startsWith('/files/hgame-materials/') ||
      pathname.startsWith('/files/hgame-anim23/') ||
      pathname.startsWith('/files/hgame-unreal/') ||
      pathname.startsWith('/files/hgame-vfx/')
    ) {
      await handleHGameAssets(request, response);
    } else if (pathname.startsWith('/api/') || pathname.startsWith('/files/images/') || pathname.startsWith('/files/models/')) {
      await handleAssets(request, response);
    } else if (pathname.startsWith('/vendor/three/')) {
      await handleThree(request, response, () => {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Three.js dependency unavailable: run npm install');
      });
    } else {
      await handlePublic(request, response, () => {
        response.writeHead(404, {
          'Content-Type': 'text/plain; charset=utf-8',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end('Not Found');
      });
    }
  });

  server.on('close', () => {
    handleAssets.close?.();
    handleHGameAssets.close?.();
    try { assetDb.close(); } catch { /* already closed */ }
  });
  return server;
}

// Run uploaded games on a different origin with no editor/API routes.
// This allows relative assets, WASM fetches and localStorage without giving
// imported JavaScript access to character data or editor API endpoints.
export function createGamePreviewServer({
  siteRoot = PROJECT_ROOT,
  gamesRoot = path.join(PROJECT_ROOT, 'assets', 'games'),
  htmlGamesRoot = DEFAULT_HTML_GAMES_ROOT,
  localGame = null,
  allowPeer = null,
} = {}) {
  if (localGame !== null && !/^[a-z0-9][a-z0-9_-]*$/i.test(localGame)) {
    throw new TypeError('Invalid local game slug');
  }
  if (localGame === null) mkdirSync(path.join(gamesRoot, 'files'), { recursive: true });
  const handleGameFiles = localGame === null
    ? createStaticHandler(path.join(gamesRoot, 'files'), { basePath: '/games-files' })
    : null;
  const localGames = createLocalHtmlGameLibrary(htmlGamesRoot);
  const handleRuntime = createStaticHandler(resolveHGameRuntimeRoot(path.resolve(siteRoot)), { basePath: '/runtime/hgame' });
  return createServer(async (request, response) => {
    if (allowPeer && !allowPeer(request.socket.remoteAddress)) {
      response.writeHead(403).end();
      return;
    }
    const pathname = (request.url || '').split('?')[0];
    if (localGame !== null) {
      const selectedGame = pathname.startsWith('/local-games/' + localGame + '/');
      const runtime = pathname.startsWith('/runtime/hgame/');
      if (!selectedGame && !runtime) {
        response.writeHead(404).end();
        return;
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405, { Allow: 'GET, HEAD' }).end();
        return;
      }
    }
    if (pathname.startsWith('/runtime/hgame/')) {
      await handleRuntime(request, response, () => {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not Found');
      });
    } else if (pathname.startsWith('/local-games/')) {
      await localGames.serve(request, response);
    } else if (handleGameFiles && pathname.startsWith('/games-files/')) {
      await handleGameFiles(request, response, () => {
        response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        response.end('Not Found');
      });
    } else {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not Found');
    }
  });
}

function ipv4Number(address) {
  return address.split('.').reduce((number, part) => (number << 8) | Number(part), 0);
}

function lanPeerFilter(host) {
  if (!isIPv4(host) || !/^(?:10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(host)) {
    throw new Error('--lan-host requires an explicitly selected private IPv4 address');
  }
  const selected = Object.values(networkInterfaces()).flat().find(entry =>
    entry?.address === host && !entry.internal && isIPv4(entry.netmask));
  if (!selected) throw new Error('--lan-host is not configured on this computer');
  const mask = ipv4Number(selected.netmask);
  const subnet = ipv4Number(host) & mask;
  return address => isIPv4(address) && (ipv4Number(address) & mask) === subnet;
}

async function startLanPreview({ localGame, host, port }) {
  const allowPeer = lanPeerFilter(host);
  const library = createLocalHtmlGameLibrary(DEFAULT_HTML_GAMES_ROOT);
  const game = (await library.list()).find(entry => entry.id === 'local:' + localGame);
  if (!game) throw new Error('No registered local game matches --lan-game');
  const server = createGamePreviewServer({ localGame, allowPeer });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  console.log('WebAsset LAN preview ' + 'http://' + host + ':' + port + game.previewUrl);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number.parseInt(process.env.WEBASSET_PORT || '', 10) || WEBASSET_PORT;
  const gamePort = Number.parseInt(process.env.WEBASSET_GAME_PORT || '', 10) || 4175;
    if (port === WEBASSET_PORT) project?.startTransfer(server);
  const { values } = parseArgs({ options: { 'lan-game': { type: 'string' }, 'lan-host': { type: 'string' } } });
  if (values['lan-game'] || values['lan-host']) {
    if (!values['lan-game'] || !values['lan-host']) throw new Error('--lan-game and --lan-host are both required');
    await startLanPreview({ localGame: values['lan-game'], host: values['lan-host'], port: gamePort });
  } else {
    await startLoopback(port);
  }
}

export async function startLoopback(port) {
  // Only the trusted sibling project. Never load server code from a game upload or request path.
  const entry = new URL('../../HTML/KaisenPK/tools/studio/webasset.mjs',import.meta.url);
  let project;
  if (existsSync(entry)) {
    try { project = await import(entry.href); }
    catch (error) { console.error('KaisenPK 工作台加载失败',error); }
  }
  const server = createWebAssetServer({ preview: false, studio: project?.mountStudio() });
  server.listen(port, '127.0.0.1', () => {
    console.log(`WebAsset 素材库： http://127.0.0.1:${port}/`);
  });
  server.on('error', error => {
    console.error('WebAsset 启动失败：', error.message);
    process.exitCode = 1;
  });
}
