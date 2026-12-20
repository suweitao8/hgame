import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openAssetDb, resolveDefaultDbPath } from './asset-db.mjs';
import { createStaticHandler } from './server-core.mjs';
import { isMediaType, serveMediaFile } from './media-file.mjs';

const MAX_AUDIO_BYTES = 50 * 1024 * 1024;

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.flac', '.opus']);
const AUDIO_CATEGORIES = new Set(['sfx', 'bgm']);
const MIME = {
  '.glb': 'model/gltf-binary',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.opus': 'audio/opus',
  '.json': 'application/json; charset=utf-8',
};

function isInside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function sendJson(response, status, data, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(data));
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  response.end(body);
}

function safeName(value, extensions) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 120 || trimmed.startsWith('.') || trimmed.includes('..')) return null;
  if (/[\\/:*?"<>|\x00-\x1f]/.test(trimmed)) return null;
  const ext = path.extname(trimmed).toLowerCase();
  if (!extensions.has(ext)) return null;
  return trimmed;
}

function safeRelativePath(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const normalized = value.replaceAll('\\', '/');
  const parts = normalized.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || p.startsWith('.') || /[\x00-\x1f]/.test(p))) return null;
  return parts.join('/');
}

async function readBounded(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error('TOO_LARGE');
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  if (!buffer.length) {
    const error = new Error('EMPTY');
    error.status = 400;
    throw error;
  }
  return buffer;
}

function toFileUrl(relPath) {
  return '/files/hgame/' + relPath.split('/').map(encodeURIComponent).join('/');
}

function resolveExportRoot(explicitRoot, envVar, defaultPath) {
  if (explicitRoot) {
    return existsSync(path.join(explicitRoot, 'catalog.json')) ? path.resolve(explicitRoot) : null;
  }
  if (process.env[envVar]) {
    const envPath = path.resolve(process.env[envVar]);
    return existsSync(path.join(envPath, 'catalog.json')) ? envPath : null;
  }
  return existsSync(path.join(defaultPath, 'catalog.json')) ? defaultPath : null;
}

export function createHGameAssetHandler({
  siteRoot,
  hgameAssetRoot = path.join(siteRoot, 'assets', 'hgame'),
  assetDb = null,
  dbPath = null,
  unrealExportRoot = null,
} = {}) {
  const root = path.resolve(hgameAssetRoot);
  const indexPath = path.join(root, 'index.json');
  let updateQueue = Promise.resolve();
  let ownedDb = null;

  function getDb() {
    if (assetDb) return assetDb;
    if (!ownedDb) {
      const defaultRoot = path.resolve(siteRoot, 'assets', 'hgame');
      const resolvedDb = dbPath || (root === defaultRoot ? resolveDefaultDbPath(siteRoot) : path.join(path.dirname(root), 'hgame-assets.db'));
      ownedDb = openAssetDb(resolvedDb);
    }
    return ownedDb;
  }

  async function ensureDbReady() {
    const db = getDb();
    if (db.countHGameAssets() === 0 && existsSync(indexPath)) {
      try {
        const parsed = JSON.parse(await readFile(indexPath, 'utf8'));
        db.importHGameIndexIfEmpty(parsed, root);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return db;
  }

  function getUnrealRoot() {
    return resolveExportRoot(unrealExportRoot, 'HGAME_UNREAL_EXPORT_ROOT', 'D:\\UnrealWorkspace\\Anim58\\Saved\\WebAssetExport');
  }

  async function loadIndex() {
    const db = await ensureDbReady();
    return db.listHGameAssets(toFileUrl);
  }

  async function saveIndex(data) {
    await mkdir(root, { recursive: true });
    const temp = path.join(root, `index-${randomUUID()}.tmp`);
    await writeFile(temp, JSON.stringify(data, null, 2));
    await rename(temp, indexPath);
  }

  function mutate(operation) {
    const pending = updateQueue.then(operation);
    updateQueue = pending.catch(() => {});
    return pending;
  }

  function registeredPaths(index) {
    const allowed = new Set();
    for (const item of index.audio) if (item?.path) allowed.add(item.path);
    return allowed;
  }

  async function writeStoredFile(folder, ext, buffer) {
    const dir = path.join(root, folder);
    await mkdir(dir, { recursive: true });
    const filename = `${randomUUID()}${ext}`;
    const relPath = `${folder}/${filename}`;
    const absPath = path.join(root, relPath);
    const [realRoot, realDir] = await Promise.all([realpath(root), realpath(dir)]);
    if (!isInside(realRoot, realDir)) throw new Error('ESCAPE');
    const tempPath = path.join(dir, `.upload-${randomUUID()}.tmp`);
    await writeFile(tempPath, buffer);
    await rename(tempPath, absPath);
    return relPath;
  }

  async function removeStoredFile(relPath) {
    if (!relPath) return;
    const target = path.resolve(root, relPath);
    if (!isInside(root, target)) return;
    await unlink(target).catch(() => {});
  }

  async function serveStream(request, response, absPath, contentType, extraHeaders = {}) {
    const info = await stat(absPath);
    if (!info.isFile()) {
      response.writeHead(404);
      response.end('Not Found');
      return;
    }
    if (isMediaType(contentType)) {
      await serveMediaFile(request, response, absPath, contentType, extraHeaders);
      return;
    }
    response.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': info.size,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    });
    if (request.method === 'HEAD') {
      response.end();
      return;
    }
    createReadStream(absPath).on('error', () => response.destroy()).pipe(response);
  }

  const mounts = new Map();
  const raw = path.join(siteRoot, 'hgame-assets-cn', 'raw');
  const handler = async (request, response) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname;

    try {
      for (const dir of ['universal-sound-fx', 'shared']) {
        const prefix = '/api/hgame/' + dir;
        if (!pathname.startsWith(prefix + '/')) continue;
        const folder = path.join(raw, dir);
        if (!existsSync(folder) || (dir === 'universal-sound-fx' && !/\.wav$/i.test(pathname) && pathname !== prefix + '/manifest.json')) {
          sendJson(response, 404, { error: 'NOT_FOUND' });
          return;
        }
        if (!mounts.has(dir)) mounts.set(dir, createStaticHandler(folder, { basePath: prefix }));
        await mounts.get(dir)(request, response, () => sendJson(response, 404, { error: 'NOT_FOUND' }));
        return;
      }
      if (pathname === '/api/hgame/assets' && request.method === 'GET') {
        const index = await loadIndex();
        sendJson(response, 200, {
          schemaVersion: index.schemaVersion,
          audio: index.audio,
          curatedMaterialsAvailable: false,
          proceduralAvailable: false,
          cnAssetsAvailable: false,
          pbrAtlasAvailable: false,
        });
        return;
      }

      if (pathname.startsWith('/api/hgame/procedural/')) {
        sendJson(response, 404, {
          error: 'PROCEDURAL_ASSETS_DISABLED',
          message: '程序化 .hmat/.hmesh 已按 Phase 0 彻底移除，请使用 hgame-assets-cn 静态母库。',
        });
        return;
      }

      if (/^\/api\/hgame\/(anim23|animations|spritesheets|vfx|materials|decals|cn)(?:\/|$)/.test(pathname)) {
        sendJson(response, 404, { error: 'NOT_FOUND' });
        return;
      }

      if (pathname === '/api/hgame/unreal/catalog' && request.method === 'GET') {
        const unrealRoot = getUnrealRoot();
        if (!unrealRoot) {
          sendJson(response, 200, { available: false, audio: [] });
          return;
        }
        const catalogPath = path.join(unrealRoot, 'catalog.json');
        if (!existsSync(catalogPath)) {
          sendJson(response, 200, { available: false, audio: [] });
          return;
        }
        try {
          const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
          sendJson(response, 200, {
            available: true,
            generatedAt: catalog.generatedAt || null,
            audio: Array.isArray(catalog.audio) ? catalog.audio : [],
          });
        } catch {
          sendJson(response, 200, { available: false, audio: [] });
        }
        return;
      }

      if (pathname === '/api/hgame/models' && request.method === 'POST') {
        sendJson(response, 404, { error: 'STATIC_MODELS_DISABLED', message: '静态 GLB 模型已迁移为程序化 .hmesh.json 配方。' });
        return;
      }

      if (pathname === '/api/hgame/audio' && request.method === 'POST') {
        const name = safeName(url.searchParams.get('name'), AUDIO_EXTENSIONS);
        if (!name) {
          sendJson(response, 400, { error: 'BAD_NAME', message: '只支持 MP3、WAV、OGG、FLAC、OPUS 音频文件。' });
          return;
        }
        const ext = path.extname(name).toLowerCase();
        const categoryParam = url.searchParams.get('category') || 'sfx';
        const category = AUDIO_CATEGORIES.has(categoryParam) ? categoryParam : 'sfx';
        const buffer = await readBounded(request, MAX_AUDIO_BYTES);
        const item = await mutate(async () => {
          const db = await ensureDbReady();
          const relPath = await writeStoredFile('audio', ext, buffer);
          const id = randomUUID();
          const createdAt = new Date().toISOString();
          const sha256 = createHash('sha256').update(buffer).digest('hex');
          db.insertHGameAsset({
            id,
            kind: 'audio',
            name,
            relPath,
            sha256,
            bytes: buffer.length,
            metadata: { category },
            createdAt,
          });
          await saveIndex(db.listHGameAssets(toFileUrl));
          return {
            id,
            name,
            category,
            bytes: buffer.length,
            path: relPath,
            url: toFileUrl(relPath),
            createdAt,
          };
        });
        sendJson(response, 201, { item });
        return;
      }

      const deleteMatch = /^\/api\/hgame\/(audio)\/([^/]+)$/.exec(pathname);
      if (deleteMatch && request.method === 'DELETE') {
        const [, kind, id] = deleteMatch;
        const removed = await mutate(async () => {
          const db = await ensureDbReady();
          const deleted = db.deleteHGameAsset(kind, id);
          if (!deleted) return null;
          await saveIndex(db.listHGameAssets(toFileUrl));
          if (deleted.rel_path) await removeStoredFile(deleted.rel_path);
          return deleted;
        });
        if (!removed) {
          sendJson(response, 404, { error: 'NOT_FOUND', message: '找不到该资产。' });
          return;
        }
        response.writeHead(204);
        response.end();
        return;
      }

      if (pathname.startsWith('/files/hgame/')) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { Allow: 'GET, HEAD' });
          response.end();
          return;
        }
        let relPath;
        try {
          relPath = safeRelativePath(decodeURIComponent(pathname.slice('/files/hgame/'.length)));
        } catch {
          relPath = null;
        }
        if (!relPath) {
          response.writeHead(404);
          response.end('Not Found');
          return;
        }
        const index = await loadIndex();
        if (!registeredPaths(index).has(relPath)) {
          response.writeHead(404);
          response.end('Not Found');
          return;
        }
        const abs = path.resolve(root, relPath);
        const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(abs)]);
        if (!isInside(realRoot, realTarget)) {
          response.writeHead(403);
          response.end('Forbidden');
          return;
        }
        const ext = path.extname(realTarget).toLowerCase();
        await serveStream(request, response, realTarget, MIME[ext] || 'application/octet-stream');
        return;
      }

      async function serveExportedFile(exportRoot, prefix, allowedPattern) {
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { Allow: 'GET, HEAD' });
          response.end();
          return;
        }
        if (!exportRoot) {
          response.writeHead(404);
          response.end('Not Found');
          return;
        }
        let rawRelPath = '';
        try {
          rawRelPath = decodeURIComponent(pathname.slice(prefix.length));
        } catch {
          rawRelPath = '';
        }
        const relPath = safeRelativePath(rawRelPath);
        if (!relPath || !allowedPattern.test(relPath)) {
          response.writeHead(404);
          response.end('Not Found');
          return;
        }
        const target = path.resolve(exportRoot, relPath);
        if (!isInside(exportRoot, target) || !existsSync(target)) {
          response.writeHead(404);
          response.end('Not Found');
          return;
        }
        let realRoot;
        let realTarget;
        try {
          realRoot = await realpath(exportRoot);
          realTarget = await realpath(target);
        } catch {
          response.writeHead(404);
          response.end('Not Found');
          return;
        }
        if (!isInside(realRoot, realTarget)) {
          response.writeHead(404);
          response.end('Not Found');
          return;
        }
        const ext = path.extname(realTarget).toLowerCase();
        await serveStream(request, response, realTarget, MIME[ext] || 'application/octet-stream');
      }

      if (pathname.startsWith('/files/procedural/')) {
        sendJson(response, 404, { error: 'PROCEDURAL_ASSETS_DISABLED', message: '程序化 .hmesh 已移除。' });
        return;
      }

      if (pathname.startsWith('/files/hgame-unreal/')) {
        await serveExportedFile(
          getUnrealRoot(),
          '/files/hgame-unreal/',
          /^(audio)\/[A-Za-z0-9_.\-]+\.(wav|mp3|ogg|flac|opus)$/i,
        );
        return;
      }


      response.writeHead(404);
      response.end('Not Found');
    } catch (error) {
      if (error?.code === 'ENOENT') {
        response.writeHead(404);
        response.end('Not Found');
        return;
      }
      if (error?.message === 'TOO_LARGE' || error?.status === 413) {
        sendJson(response, 413, { error: 'TOO_LARGE', message: '文件超出大小限制。' });
        return;
      }
      if (error?.message === 'EMPTY') {
        sendJson(response, 400, { error: 'EMPTY', message: '上传内容为空。' });
        return;
      }
      if (error?.message === 'INVALID_MODEL') {
        sendJson(response, 400, { error: 'INVALID_MODEL', message: '不是有效的 glTF 2.0 GLB 模型。' });
        return;
      }
      if (error?.message === 'EXTERNAL_MODEL_ASSETS') {
        sendJson(response, 400, { error: 'EXTERNAL_MODEL_ASSETS', message: 'GLB 必须自包含贴图和缓冲数据。' });
        return;
      }
      sendJson(response, 500, { error: 'HGAME_ASSET_ERROR', message: error?.message || '资产服务异常。' });
    }
  };

  handler.close = () => {
    if (ownedDb) {
      ownedDb.close();
      ownedDb = null;
    }
  };
  return handler;
}
