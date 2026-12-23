import test from 'node:test';
import assert from 'node:assert/strict';
import { applyActorSurface } from '../public/js/actor-surface.mjs';

test('only tagged surfaces unpack roughness and metallic from BA', () => {
  const normal = {userData:{}};
  const packed = {userData:{packedSurface:'normal_rm'}, normalMap:{}, isMeshStandardMaterial:true};
  applyActorSurface({traverse(fn){ fn({material:[normal,packed]}); }});
  assert.equal(normal.onBeforeCompile,undefined);
  const shader = {fragmentShader:'#include <normal_fragment_maps>'};
  packed.onBeforeCompile(shader);
  assert.match(shader.fragmentShader,/roughnessFactor .*surfaceRM\.b/);
  assert.match(shader.fragmentShader,/metalnessFactor .*surfaceRM\.a/);
  assert.match(shader.fragmentShader,/surfaceRM\.rg/);
});
