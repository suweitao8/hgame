import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { studioLink } from '../public/js/project-switch.mjs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
test('header keeps the current project label for independent studio proxies', () => {
  const tail = html.split('</header>')[0].split('</nav>').at(-1).trim();
  assert.equal(tail, '<span id="current-project">咒术回战</span>');
});
test('switch studios without carrying over game or asset IDs', () => {
  assert.equal(studioLink('RiderZIO', '#studio/bosses'), 'http://127.0.0.1:4188/#studio/arcade');
  assert.equal(studioLink('咒术回战', '#studio/arcade'), 'http://127.0.0.1:4174/#studio/arcade');
  for (const tab of ['characters', 'scenes', 'audio', 'music']) {
    assert.equal(studioLink('RiderZIO', '#'+tab+'/old'), 'http://127.0.0.1:4188/#'+tab);
  }
  assert.equal(studioLink('RiderZIO', ''), 'http://127.0.0.1:4188/#characters');
  assert.equal(studioLink('unknown', '#studio'), null);
});
test('scene preview uses a keyboard control without visible instructions', () => {
  const scene = html.match(/<main id="shared-view"[^>]*>([\s\S]*?)<\/main>/)[1];
  assert.match(scene, /<button\b[^>]*id="shared-preview"[^>]*aria-label="放大场景"[^>]*><\/button>/);
  assert.equal(scene.replace(/<[^>]+>/g, '').trim(), '');
});
