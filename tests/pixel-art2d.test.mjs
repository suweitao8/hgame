import test from 'node:test';
import assert from 'node:assert/strict';
import { createPixelRamp2D, createPixelLight2D, measurePixelRegion2D } from '../assets/runtime/animation/pixel-art2d.js';

test('luma stops interpolate in bytes, preserve alpha and leave hidden RGB intact', () => {
  const apply = createPixelRamp2D([[0, '#001020'], [100, '#647484'], [255, '#fffeef']]);
  const pixels = new Uint8ClampedArray([50,50,50,127, 100,100,100,255, 255,255,255,255, 3,2,1,0]);
  apply(pixels);
  assert.deepEqual([...pixels], [50,66,82,127, 100,116,132,255, 255,254,239,255, 3,2,1,0]);
  const red = new Uint8ClampedArray([255,0,0,255]);
  createPixelRamp2D([[0, '#000000'], [255, '#ffffff']], 0.5)(red);
  assert.deepEqual([...red], [155,27,27,255]);
});

test('bad stops, fractions and incomplete pixels fail before painting', () => {
  const stops = [[0, '#000000'], [255, '#ffffff']];
  for (const invalid of [[], stops.slice(1), [stops[0], ...stops], [[0, '#zzz'], stops[1]]]) {
    assert.throws(() => createPixelRamp2D(invalid));
  }
  assert.throws(() => createPixelRamp2D(stops, 1.1));
  assert.throws(() => createPixelRamp2D(stops)(new Uint8Array(3)));
});

test('integer light bands are symmetric with transparent corners and explicit falloff', () => {
  const { data, width, height } = createPixelLight2D(3, '#ff7f20', [90, 35, 8]);
  assert.equal(width, 6);
  assert.equal(height, 6);
  assert.deepEqual([...data.slice(4 * 14, 4 * 15)], [255,127,32,90]);
  const alpha = (x, y) => data[(y * width + x) * 4 + 3];
  assert.deepEqual([0,1,2,3,4,5].map(x => alpha(x, 2)), [8,35,90,90,35,8]);
  assert.equal(alpha(0, 0), 0);
  assert.throws(() => createPixelLight2D(0, '#ffffff', [112]));
  assert.throws(() => createPixelLight2D(4, '#ffffff', [12, 110]));
  assert.throws(() => createPixelLight2D(4, '#ffffff', []));
});

test('region audit uses row stride, ignores hidden RGB and detects changed alpha', () => {
  const image = { width: 2, height: 2, data: new Uint8Array([1,2,3,255, 100,100,100,255, 1,2,3,255, 5,6,7,0]) };
  const ref = { ...image, data: image.data.slice() };
  ref.data[12] = 21;
  const box = { x: 1, y: 0, width: 1, height: 2 };
  const stats = measurePixelRegion2D(image, box, ref);
  assert.equal(stats.colors, 1);
  assert.equal(stats.visible, 1);
  assert.equal(Math.round(stats.meanLuma), 100);
  assert.equal(stats.changed, 0);
  ref.data[15] = 255;
  assert.equal(measurePixelRegion2D(image, box, ref).changed, 1);
  assert.throws(() => measurePixelRegion2D(image, { ...box, x: 2 }));
  assert.throws(() => measurePixelRegion2D(image, box, { ...ref, width: 1 }));
});
