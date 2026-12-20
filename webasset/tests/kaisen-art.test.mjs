import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('original elite portraits come from the same project drawing as the body',()=>{
  const records=JSON.parse(readFileSync(new URL('../scripts/kaisen-art.json',import.meta.url)));
  for(const id of ['elite-finger-bearer','elite-carapace']){
    const art=records[id];
    assert.match(art.source,/reference\.jpg$/);
    assert.ok(Array.isArray(art.head));
    assert.match(art.sourceSha256,/^[a-f0-9]{64}$/);
  }
});
