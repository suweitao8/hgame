import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { startStudio } from '../scripts/studio/server.mjs';

test('project studio serves only public paths and stores validated review notes', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'studio-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'assets'));
  mkdirSync(path.join(root, 'private'));
  writeFileSync(path.join(root, 'game.config.json'), '{"id":"demo","entry":"index.html"}');
  writeFileSync(path.join(root, 'index.html'), 'game');
  writeFileSync(path.join(root, 'assets/卡 片.png'), 'image');
  writeFileSync(path.join(root, 'private/test.png'), 'not public');
  symlinkSync(path.join(root, 'private'), path.join(root, 'assets/link'), 'junction');
  const { origin, server } = await startStudio(root, 0);
  t.after(() => server.close());
  const get = (route, options) => fetch(origin + route, options);
  assert.equal(await (await get('/index.html')).text(), 'game');
  assert.match(await (await get('/')).text(), /工作台/);
  for (const route of ['/assets/link/test.png','/assets/..%2fprivate/test.png','/studio.notes.jsonl','/private/test.png']) {
    assert.equal((await get(route)).status, 404);
  }
  const inventory = async () => (await (await get('/api/assets')).json()).assets;
  const items = await inventory();
  assert.equal(items.length, 1);
  assert.equal(await (await get('/' + items[0].path, { headers:{ range:'bytes=1-2' } })).text(), 'ma');
  const save = (source, key) => get('/api/notes', {
    method:'POST', headers:{origin:source,'content-type':'application/json'},
    body:JSON.stringify({path:key, status:'approved', note:'测试'})
  });
  assert.equal((await save('https://other.example', items[0].path)).status, 403);
  assert.equal((await save(origin, 'private/test.png')).status, 400);
  assert.equal((await save(origin, items[0].path)).status, 200);
  assert.equal((await inventory())[0].note, '测试');
});
