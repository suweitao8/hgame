#!/usr/bin/env node
// 链式重出首帧：按 --shots 顺序逐镜「kf-jobs（带延续参考）→ imagegen-batch（单张）」，
// 前一镜刚出的首帧立即成为后一镜的光照/人物参考，用来修复前后镜头光照与面孔不一致。
// 用法：node kf-chain.mjs --slug <slug> --chapter <n> --scene <SCxx> --shots S05-02,S05-03 --work-dir <dir> [--overrides <json>]
//   产物落在 <dir>/<镜号>-kf.png，质检后再 register-shot --keyframe 入库；任一镜出图失败立即停止。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    slug: { type: 'string' },
    chapter: { type: 'string' },
    scene: { type: 'string' },
    shots: { type: 'string' },
    'work-dir': { type: 'string' },
    overrides: { type: 'string' },
  },
});
if (!values.slug || !values.chapter || !values.scene || !values.shots || !values['work-dir']) {
  console.error(JSON.stringify({ ok: false, error: 'Usage: node kf-chain.mjs --slug <slug> --chapter <n> --scene <SCxx> --shots S05-02,S05-03 --work-dir <dir> [--overrides <json>]' }, null, 2));
  process.exit(1);
}
const workDir = path.resolve(values['work-dir']);
fs.mkdirSync(workDir, { recursive: true });
const shots = values.shots.split(',').map((s) => s.trim()).filter(Boolean);
const started = Date.now();
for (const shot of shots) {
  const jobsFile = path.join(workDir, `.${shot}-jobs.json`);
  const steps = [
    [path.join(SCRIPT_DIR, 'kf-jobs.mjs'), ['--slug', values.slug, '--chapter', values.chapter, '--scene', values.scene, '--shots', shot, '--work-dir', workDir, '--out', jobsFile, ...(values.overrides ? ['--overrides', values.overrides] : [])]],
    [path.join(SCRIPT_DIR, 'imagegen-batch.mjs'), [jobsFile, '1']],
  ];
  for (const [script, args] of steps) {
    const run = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit' });
    if (run.status !== 0) {
      console.error(JSON.stringify({ ok: false, error: `chain stopped at ${shot}: ${path.basename(script)} exited ${run.status}` }));
      process.exit(1);
    }
  }
  fs.unlinkSync(jobsFile);
}
console.log(JSON.stringify({ ok: true, shots, workDir, seconds: Math.round((Date.now() - started) / 1000) }, null, 2));
