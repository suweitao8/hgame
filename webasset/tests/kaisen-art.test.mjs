import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('retired elites stay out of portrait imports and active profiles keep their art',()=>{
  const art=JSON.parse(readFileSync(new URL('../scripts/kaisen-art.json',import.meta.url)));
  const bios=JSON.parse(readFileSync(new URL('../scripts/kaisen-bios.json',import.meta.url)));
  assert.deepEqual(Object.keys(art).sort(),Object.keys(bios).sort());
  for(const id of ['elite-finger-bearer','elite-carapace']) assert.ok(!art[id]);
  for(const item of Object.values(art)) assert.match(item.sourceSha256,/^[a-f0-9]{64}$/);
});
