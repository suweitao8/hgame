import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  importAssetToGame,
  loadLibraryIndex,
  resolveWebAssetRoot,
  searchLibrary,
  summarizeLibrary,
} from '../scripts/lib-assets.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliScript = path.join(repoRoot, 'scripts', 'lib-assets.mjs');

async function buildFixtureWebAsset(baseDir) {
  const wa = path.join(baseDir, 'webasset');
  const audioBuilt = path.join(wa, 'hgame-assets-cn', 'built', 'audio');
  const cnBuilt = path.join(wa, 'hgame-assets-cn', 'built');
  const vfxRoot = path.join(wa, 'assets', 'vfx');
  const charRoot = path.join(wa, 'assets', 'characters');

  await mkdir(path.join(audioBuilt, 'sfx', 'sword'), { recursive: true });
  await mkdir(path.join(audioBuilt, 'streams', 'bgm'), { recursive: true });
  await mkdir(path.join(audioBuilt, 'streams', 'env'), { recursive: true });
  await mkdir(path.join(cnBuilt, 'models', 'prop_weapon'), { recursive: true });
  await mkdir(path.join(cnBuilt, 'materials', 'stone_moss'), { recursive: true });
  await mkdir(path.join(vfxRoot, 'packs', 'fire_pack', 'recipes'), { recursive: true });
  await mkdir(path.join(vfxRoot, 'meshes'), { recursive: true });
  await mkdir(path.join(charRoot, 'knight', 'models'), { recursive: true });

  await writeFile(path.join(audioBuilt, 'sfx', 'sword', 'hit1.mp3'), 'mp3-1');
  await writeFile(path.join(audioBuilt, 'sfx', 'sword', 'hit2.mp3'), 'mp3-2');
  await writeFile(path.join(audioBuilt, 'streams', 'bgm', 'battle_boss.mp3'), 'bgm-mp3');
  await writeFile(path.join(audioBuilt, 'streams', 'env', 'rain_loop.mp3'), 'rain-mp3');
  await writeFile(path.join(cnBuilt, 'models', 'prop_weapon', 'crate_01.glb'), 'glb-crate');
  await writeFile(path.join(cnBuilt, 'materials', 'stone_moss', 'color.png'), 'png-col');
  await writeFile(path.join(cnBuilt, 'materials', 'stone_moss', 'normal_rm.png'), 'png-nrm');
  await writeFile(path.join(vfxRoot, 'packs', 'fire_pack', 'atlas.png'), 'vfx-atlas');
  await writeFile(path.join(vfxRoot, 'packs', 'fire_pack', 'atlas.json'), JSON.stringify({ regions: { spark: {} } }));
  await writeFile(path.join(vfxRoot, 'meshes', 'ring_wave.glb'), 'glb-vfx-mesh');
  await writeFile(path.join(vfxRoot, 'meshes', 'mesh_index.json'), JSON.stringify({
    meshes: { ring_wave: { file: 'meshes/ring_wave.glb' } },
  }));
  await writeFile(path.join(vfxRoot, 'packs', 'fire_pack', 'recipes', 'fire_burst.vfx.json'), JSON.stringify({
    name: 'fire_burst',
    layers: [
      { renderMode: 'billboard', mesh: 'quad' },
      { renderMode: 'mesh', meshKey: 'ring_wave_alias' },
    ],
  }));
  await writeFile(path.join(vfxRoot, 'packs', 'fire_pack', 'pack_index.json'), JSON.stringify({
    id: 'fire_pack',
    name: 'Fire Pack',
    atlasImage: 'packs/fire_pack/atlas.png',
    atlasMeta: 'packs/fire_pack/atlas.json',
    meshAliases: { ring_wave_alias: 'ring_wave' },
    effects: [{ id: 'fire_burst', name: 'Fire Burst', file: 'packs/fire_pack/recipes/fire_burst.vfx.json', duration: 1.2, loop: false, layerCount: 2 }],
  }));
  await writeFile(path.join(vfxRoot, 'packs', 'packs_index.json'), JSON.stringify({
    schemaVersion: 1,
    packs: [{ id: 'fire_pack', name: 'Fire Pack', manifestFile: 'packs/fire_pack/pack_index.json' }],
  }));

  await writeFile(path.join(audioBuilt, 'cue_table.json'), JSON.stringify({
    cues: [
      {
        cueName: 'sword_hit',
        category: 'combat',
        bus: 'sfx',
        variants: [
          { path: 'sfx/sword/hit1.mp3', duration: 0.35 },
          { path: 'sfx/sword/hit2.mp3', duration: 0.4 },
        ],
      },
    ],
  }));
  await writeFile(path.join(audioBuilt, 'music_table.json'), JSON.stringify({
    tracks: [
      { cueName: 'bgm.boss_battle', kind: 'bgm', category: 'boss', bpm: 140, loop: true, durationSec: 88.5, path: 'streams/bgm/battle_boss.mp3' },
    ],
  }));
  await writeFile(path.join(audioBuilt, 'streams_table.json'), JSON.stringify({
    streams: [
      { id: 'env_rain_loop', name: 'rain_loop', pack: 'weather', bus: 'ambient', duration: 4.2, path: 'streams/env/rain_loop.mp3' },
    ],
  }));
  await writeFile(path.join(cnBuilt, 'catalog.json'), JSON.stringify({
    models: [
      { id: 'prop_wooden_crate', name: '木箱', nameEn: 'Wooden Crate', group: 'prop_weapon', tags: ['crate'], path: 'models/prop_weapon/crate_01.glb', fileKB: 12.4, lods: [{ tris: 160 }] },
    ],
    materials: [
      { id: '__missing__', category: '0_builtin' },
      { id: 'stone_moss', category: 'ground', surfaceType: 'stone', uvScale: 0.5, width: 1024 },
    ],
  }));

  await writeFile(path.join(charRoot, 'knight', 'models', 'low-knight.glb'), 'glb-knight-low');
  await writeFile(path.join(charRoot, 'knight', 'models', 'low-knight_lod1.glb'), 'glb-knight-lod1');
  await writeFile(path.join(charRoot, 'index.json'), JSON.stringify([
    {
      id: 'knight',
      name: '猫骑士',
      aliases: ['Cat Knight'],
      models: {
        low: { path: 'characters/knight/models/low-knight.glb', bytes: 204800 },
      },
    },
  ]));

  return wa;
}

test('lib-assets indexes, searches, and dependency-imports all 7 WebAsset types cleanly', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'hgame-lib-assets-'));
  try {
    const wa = await buildFixtureWebAsset(tmp);
    const gameDir = path.join(tmp, 'my-game');
    await mkdir(gameDir, { recursive: true });
    await writeFile(path.join(gameDir, 'game.config.json'), JSON.stringify({ id: 'my-game' }));

    assert.equal(resolveWebAssetRoot({ webassetDir: wa }), wa);
    const lib = loadLibraryIndex(wa);
    const summary = summarizeLibrary(lib);
    assert.deepEqual(summary.counts, {
      sfx: 1,
      music: 1,
      stream: 1,
      vfx: 1,
      vfxPacks: 1,
      model: 1,
      modelGroups: 1,
      material: 1,
      character: 1,
      characterRiggedLow: 1,
    });

    // Search works across English, Chinese, and type filters.
    assert.equal(searchLibrary(lib, 'sword', { type: 'sfx' }).results[0].id, 'sword_hit');
    assert.equal(searchLibrary(lib, 'fire burst', { type: 'vfx' }).results[0].id, 'fire_pack/fire_burst');
    assert.equal(searchLibrary(lib, '木箱', { type: 'model' }).results[0].id, 'prop_wooden_crate');
    assert.equal(searchLibrary(lib, '猫骑士', { type: 'character' }).results[0].id, 'knight');

    // Import each of the 7 asset types and verify all runtime dependencies are copied.
    const sfxRes = await importAssetToGame(lib, 'sfx', 'sword_hit', { gameDir, maxVariants: 2 });
    assert.equal(sfxRes.files.length, 2);
    assert.match(sfxRes.snippet, /audio\.registerCue\('sword_hit'/);

    const musicRes = await importAssetToGame(lib, 'music', 'bgm.boss_battle', { gameDir });
    assert.equal(musicRes.files.length, 1);
    assert.equal(musicRes.bpm, 140);

    const streamRes = await importAssetToGame(lib, 'stream', 'env_rain_loop', { gameDir });
    assert.equal(streamRes.files.length, 1);

    const vfxRes = await importAssetToGame(lib, 'vfx', 'fire_burst', { gameDir });
    assert.equal(vfxRes.files.length, 4); // recipe + atlas.png + atlas.json + custom mesh ring_wave.glb
    assert.equal(existsSync(path.join(gameDir, 'assets', 'vfx', 'fire_pack', 'fire_burst.vfx.json')), true);
    assert.equal(existsSync(path.join(gameDir, 'assets', 'vfx', 'fire_pack', 'atlas.png')), true);
    assert.equal(existsSync(path.join(gameDir, 'assets', 'vfx', 'fire_pack', 'atlas.json')), true);
    assert.equal(existsSync(path.join(gameDir, 'assets', 'vfx', 'fire_pack', 'meshes', 'ring_wave.glb')), true);

    const modelRes = await importAssetToGame(lib, 'model', 'prop_wooden_crate', { gameDir });
    assert.equal(existsSync(path.join(gameDir, 'assets', 'models', 'prop_wooden_crate.glb')), true);
    assert.equal(modelRes.files.length, 1);

    const matRes = await importAssetToGame(lib, 'material', 'stone_moss', { gameDir });
    assert.equal(matRes.files.length, 2);
    assert.ok(matRes.maps.color && matRes.maps.normal_rm);

    const charRes = await importAssetToGame(lib, 'character', 'knight', { gameDir });
    assert.equal(charRes.files.length, 2); // low + sibling lod1
    assert.equal(existsSync(path.join(gameDir, 'assets', 'characters', 'knight', 'knight_low.glb')), true);
    assert.equal(existsSync(path.join(gameDir, 'assets', 'characters', 'knight', 'low-knight_lod1.glb')), true);

    // CLI invocation supports --webasset-dir, stats, search, and dry-run use --json.
    const cliStats = spawnSync(process.execPath, [cliScript, 'stats', '--webasset-dir', wa, '--json'], { encoding: 'utf8' });
    assert.equal(cliStats.status, 0, cliStats.stderr);
    assert.equal(JSON.parse(cliStats.stdout).counts.vfx, 1);

    const cliDry = spawnSync(
      process.execPath,
      [cliScript, 'use', 'vfx', 'fire_pack/fire_burst', '--webasset-dir', wa, '--game', path.join(tmp, 'dry-target'), '--dry-run', '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(cliDry.status, 0, cliDry.stderr);
    assert.equal(JSON.parse(cliDry.stdout).dryRun, true);
    assert.equal(existsSync(path.join(tmp, 'dry-target')), false);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
