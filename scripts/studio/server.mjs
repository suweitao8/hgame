import { createServer } from 'node:http';
import { once } from 'node:events';
import { appendFileSync, createReadStream, existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const local = fileURLToPath(new URL('.', import.meta.url));
const mime = {
  html:'text/html; charset=utf-8', css:'text/css', js:'text/javascript', mjs:'text/javascript',
  json:'application/json', wasm:'application/wasm', png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg',
  webp:'image/webp', gif:'image/gif', avif:'image/avif', svg:'image/svg+xml', ico:'image/x-icon',
  mp3:'audio/mpeg', ogg:'audio/ogg', wav:'audio/wav', m4a:'audio/mp4', aac:'audio/aac', flac:'audio/flac',
  webm:'video/webm', mp4:'video/mp4', glb:'model/gltf-binary', gltf:'model/gltf+json',
  woff:'font/woff', woff2:'font/woff2', ttf:'font/ttf', otf:'font/otf', ktx2:'image/ktx2',
  bin:'application/octet-stream', atlas:'text/plain', txt:'text/plain', fbx:'application/octet-stream',
};
const typeOf = key => mime[extname(key).slice(1).toLowerCase()];
const valid = key => typeof key === 'string' && key.split('/').every(part =>
  part && !/^[.]|[\\:\x00-\x1f]|[. ]$/.test(part));
const read = file => readFileSync(file, 'utf8').replace(/^\uFEFF/, '');

// Even intermediate junctions could otherwise expose another project on Windows.
function locate(root, key) {
  if (!valid(key)) return;
  let file = root;
  for (const segment of key.split('/')) {
    file = join(file, segment);
    const stat = lstatSync(file, { throwIfNoEntry:false });
    if (!stat || stat.isSymbolicLink()) return;
  }
  return file;
}

function inventory(root, ledger) {
  const stat = lstatSync(ledger, {throwIfNoEntry:false});
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('工作台记录路径无效');
  const notes = new Map();
  if (existsSync(ledger)) {
    for (const line of read(ledger).split(/\r?\n/).filter(Boolean)) {
      const {path, note, status} = JSON.parse(line);
      notes.set(path, {note, status});
    }
  }
  const assets = [];
  function visit(dir) {
    for (const item of readdirSync(join(root, dir), {withFileTypes:true})) {
      const path = dir + '/' + item.name;
      if (!valid(path) || item.isSymbolicLink() || path === 'assets/vendor') continue;
      if (item.isDirectory()) visit(path);
      const type = typeOf(path);
      if (!item.isFile() || !type || /javascript|text\/(css|html)/.test(type)) continue;
      const size = lstatSync(join(root, path)).size;
      assets.push({path, size, type, status:'pending', note:'', ...notes.get(path)});
    }
  }
  if (locate(root,'assets')) visit('assets');
  return assets;
}

function sendFile(req, res, file, type) {
  const stat = file && lstatSync(file);
  if (!stat?.isFile() || !type) return res.writeHead(404).end();
  const size = stat.size;
  let start = 0, end = size - 1;
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
    }
    if (!match || start > end) return res.writeHead(416, {'Content-Range':'bytes */' + size}).end();
    res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  }
  res.writeHead(range ? 206 : 200, {'Content-Type':type, 'Content-Length':end-start+1, 'Accept-Ranges':'bytes'});
  if (req.method === 'HEAD' || !size) return res.end();
  const stream = createReadStream(file, {start,end});
  res.on('close', () => stream.destroy());
  stream.on('error', () => res.destroy()).pipe(res);
}

export async function startStudio(dir = '.', override) {
  const root = realpathSync(dir);
  const {id, name, entry = 'index.html'} = JSON.parse(read(locate(root,'game.config.json')));
  const cfg = locate(root,'studio.config.json');
  const fallback = 10000 + createHash('sha256').update(id).digest().readUInt16LE() % 30000;
  const port = Number(override ?? process.env.HGAME_STUDIO_PORT ?? (cfg && JSON.parse(read(cfg)).port) ?? fallback);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('无效工作台端口');
  const ledger = join(root,'studio.notes.jsonl');
  let origin;
  async function route(req, res) {
    const stop = code => res.writeHead(code).end();
    const json = data => res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify(data));
    if ('http://' + req.headers.host !== origin) return stop(403);
    res.setHeader('Cache-Control','no-cache');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cross-Origin-Resource-Policy','same-origin');
    res.setHeader('X-Frame-Options','SAMEORIGIN');
    let path;
    try { path = decodeURIComponent(req.url.split('?')[0]); } catch { return stop(400); }
    if (req.method === 'POST' && path === '/api/notes') {
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') return stop(403);
      const chunks = [];
      let bytes = 0;
      for await (const chunk of req) {
        if ((bytes += chunk.length) > 8192) return stop(413);
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString()); } catch { return stop(400); }
      const {path:key, note, status} = body ?? {};
      if (!['pending','approved','revise'].includes(status) || typeof note !== 'string' || note.length > 1000 ||
          !inventory(root,ledger).some(item => item.path === key)) return stop(400);
      appendFileSync(ledger, JSON.stringify({path:key, note, status, at:new Date().toISOString()}) + '\n');
      return json({ok:true});
    }
    if (!['GET','HEAD'].includes(req.method)) return stop(405);
    if (path === '/api/assets') return json({id,name,entry,assets:inventory(root,ledger)});
    if (path === '/' || path === '/studio/app.js' || path === '/studio/style.css') {
      const key = path === '/' ? 'index.html' : path.slice(8);
      return sendFile(req,res,join(local,key),typeOf(key));
    }
    const key = path.slice(1);
    if (key !== entry && !/^(assets|src|vendor)\//.test(key) &&
        !/^[\w.-]+\.(html|js|mjs|css|ico)$/.test(key) &&
        !['game.config.json','engine.config.json','hgame.project.json','assets.manifest.json'].includes(key)) return stop(404);
    return sendFile(req,res,locate(root,key),typeOf(key));
  }
  const server = createServer((req,res) => route(req,res).catch(error => {
    console.error(error);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }));
  server.listen(port, '127.0.0.1');
  await once(server,'listening');
  origin = 'http://127.0.0.1:' + server.address().port;
  return {origin,server};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {origin} = await startStudio(process.argv[2]);
  console.log('项目工作台 ' + origin + '/');
}
