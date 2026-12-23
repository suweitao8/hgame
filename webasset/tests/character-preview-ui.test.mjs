import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
test('3D viewport contains the vertex count and animation picker', () => {
  const panel = html.split('id="asset-model-panel"')[1].split('</section>')[0];
  assert.doesNotMatch(html,/motion-preview|data-preview=|序列帧/);
  assert.match(panel,/id="model-vertices"/);
  assert.match(panel,/id="model-clip"/);
  assert.match(panel,/id="model-clip-name"/);
});

test('character viewer has no file download', () => {
  assert.doesNotMatch(html.split('id="asset-model-section"')[1].split('</section>')[0], /download|asset-model-filename/);
});

test('the project remembers the current stage and design tab across characters', () => {
  const site = readFileSync(new URL('../public/js/site.js', import.meta.url), 'utf8');
  for (const key of ['character.step', 'character.design']) {
    assert.ok(site.includes(`remember(projectKey('${key}')`));
    assert.ok(site.includes(`recall(projectKey('${key}')`));
  }
});

test('camera reset stays available', () => {
  assert.match(html, /id="model-wire"[^]*id="model-reset"/);
});

test('low flows into binding and bend checks, ending at motion', () => {
  const steps = [...html.matchAll(/data-step="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(steps, ['design','high','refine','topology','uv','texture','low','binding','deform','motion']);
});
