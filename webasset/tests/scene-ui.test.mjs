import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
test('the header names only the current project and has no project menu', () => {
  const tail = html.split('</header>')[0].split('</nav>').at(-1).trim();
  assert.equal(tail, '<span id="current-project">咒术回战</span>');
  assert.doesNotMatch(html, /全部项目|全部分类|选择项目/);
});
test('scene preview uses a keyboard control without visible instructions', () => {
  const scene = html.match(/<main id="shared-view"[^>]*>([\s\S]*?)<\/main>/)[1];
  assert.match(scene, /<button\b[^>]*id="shared-preview"[^>]*aria-label="放大场景"[^>]*><\/button>/);
  assert.equal(scene.replace(/<[^>]+>/g, '').trim(), '');
});
