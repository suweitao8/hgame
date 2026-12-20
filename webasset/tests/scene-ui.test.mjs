import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
test('project picker is the only header item after the tabs and has a spoken name', () => {
  const tail = html.split('</header>')[0].split('</nav>').at(-1).trim();
  assert.match(tail, /^<select\b[^>]*id="character-category"[^>]*aria-label="选择项目"[^>]*>\s*<option value="">全部项目<\/option>\s*<\/select>$/);
});
test('scene preview uses a keyboard control without visible instructions', () => {
  const scene = html.match(/<main id="shared-view"[^>]*>([\s\S]*?)<\/main>/)[1];
  assert.match(scene, /<button\b[^>]*id="shared-preview"[^>]*aria-label="放大场景"[^>]*><\/button>/);
  assert.equal(scene.replace(/<[^>]+>/g, '').trim(), '');
});
