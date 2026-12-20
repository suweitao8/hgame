import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
test('animation and sequence pickers share the end of the stage bar', () => {
  const bar = html.split('class="production-bar"')[1].split('</div>')[0];
  assert.deepEqual([...bar.matchAll(/<select id="([^"]+)"/g)].map(m => m[1]), ['stage-version', 'model-clip']);
});
test('character viewer has no file download', () => {
  assert.doesNotMatch(html.split('id="asset-model-section"')[1].split('</section>')[0], /download|asset-model-filename/);
});
