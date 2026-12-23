import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
test('one animation stage offers two preview modes and one clip picker', () => {
  const bar = html.split('class="production-bar"')[1].split('id="design-tabs"')[0];
  assert.doesNotMatch(bar, /data-step="bake"/);
  assert.deepEqual([...bar.matchAll(/data-preview="([^"]+)"[^>]*>([^<]+)/g)].map(m => m.slice(1)),
    [['motion','3D'], ['bake','序列帧']]);
  assert.deepEqual([...bar.matchAll(/<select id="([^"]+)"/g)].map(m => m[1]), ['stage-version', 'model-clip']);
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

test('preview tools include camera reset and the sequence toolbar stays outside zoomed media', () => {
  assert.match(html, /id="model-wire"[^]*id="model-reset"/);
  const player = readFileSync(new URL('../public/js/sequence-player.js', import.meta.url), 'utf8');
  assert.match(player, /container\.after\(tools\)/);
  assert.match(player, /abort\.signal\.addEventListener\('abort', \(\) => tools\.remove\(\)\)/);
});

test('game low models have a dedicated inspection step between refinement and animation', () => {
  const steps = [...html.matchAll(/data-step="([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(steps.slice(steps.indexOf('refine'),steps.indexOf('motion')+1), ['refine','low','motion']);
});
