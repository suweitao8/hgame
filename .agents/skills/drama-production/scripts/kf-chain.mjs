#!/usr/bin/env node
// 连续场先出计划内基准镜，再按剪辑顺序逐镜执行 kf-jobs → imagegen-batch。
// 用法：node kf-chain.mjs --slug <slug> --chapter <n> --run <首镜 ID> --work-dir <dir> [--shots <ids>] [--overrides <json>] [--dry-run]
//   产物落在 <dir>/<镜号>-kf.png，质检后再 register-shot --keyframe 入库；任一镜出图失败立即停止。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { auditShotContinuity, sceneGenerationOrder } from '../../../../webasset/lib/drama-shot-continuity.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    slug: { type: 'string' },
    chapter: { type: 'string' },
    scene: { type: 'string' },
    run: { type: 'string' },
    'data-root': { type: 'string' },
    'dry-run': { type: 'boolean' },
    shots: { type: 'string' },
    'work-dir': { type: 'string' },
    overrides: { type: 'string' },
  },
});
if (!values.slug || !values.chapter || !(values.run || values.scene && values.shots) || !values['work-dir']) {
  console.error(JSON.stringify({ ok: false, error: 'Usage: node kf-chain.mjs --slug <slug> --chapter <n> (--run <firstShotId> | --scene <SCxx> --shots <ids>) --work-dir <dir> [--overrides <json>] [--dry-run]' }, null, 2));
  process.exit(1);
}
const workDir = path.resolve(values['work-dir']);
let shots = (values.shots || '').split(',').map((s) => s.trim()).filter(Boolean);
if (values.run) {
  const root = values['data-root'] || path.resolve(SCRIPT_DIR, '../../../../webasset/data/drama');
  const dir = path.join(root, values.slug);
  const read = (...file) => JSON.parse(fs.readFileSync(path.join(dir, ...file), 'utf8'));
  const chapter = String(Number(values.chapter)).padStart(3, '0');
  const { runs, issues } = auditShotContinuity(read('storyboards', `${chapter}.json`), read('scenes.json'));
  const run = runs.find((item) => item.firstShotId === values.run);
  if (issues.length || !run?.plan || shots.some((id) => !run.shots.some((shot) => shot.id === id))) {
    console.error(JSON.stringify({ ok: false, error: '连续场计划无效或不包含所选分镜', issues }, null, 2));
    process.exit(1);
  }
  shots = sceneGenerationOrder(run).map((shot) => shot.id).filter((id) => !values.shots || shots.includes(id));
}
if (values['dry-run']) {
  console.log(JSON.stringify({ ok: true, shots, workDir }, null, 2));
  process.exit(0);
}
fs.mkdirSync(workDir, { recursive: true });
const started = Date.now();
for (const shot of shots) {
  const jobsFile = path.join(workDir, `.${shot}-jobs.json`);
  const steps = [
    [path.join(SCRIPT_DIR, 'kf-jobs.mjs'), ['--slug', values.slug, '--chapter', values.chapter,
      ...(values.run ? ['--run', values.run] : ['--scene', values.scene]),
      '--shots', shot, '--work-dir', workDir, '--out', jobsFile,
      ...(values['data-root'] ? ['--data-root', values['data-root']] : []),
      ...(values.overrides ? ['--overrides', values.overrides] : [])]],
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
