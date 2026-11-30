#!/usr/bin/env node
// 并行跑多个 codex-imagegen 任务（每个任务是独立的 `codex exec --ephemeral`，实测并发 4–6 路稳定，单张约 1 分钟）。
// 用法：node imagegen-batch.mjs <jobs.json> [concurrency=3] [--dry-run]
//   jobs.json: [{ tag, promptFile | prompt, out, refs?: [...] }]
// 每个任务输出一行 JSON：{ tag, ok, out, width, height, bytes, seconds, error }；任一失败则退出码 1。
// 配合 kf-jobs.mjs：先用它按场景生成 jobs.json，看图质检后再 register-shot --keyframe 入库。
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');
const IMAGEGEN = path.join(SCRIPT_DIR, 'codex-imagegen.mjs');

const jobsFile = process.argv[2];
if (!jobsFile) {
  console.error('Usage: node imagegen-batch.mjs <jobs.json> [concurrency=3] [--dry-run]');
  process.exit(1);
}
const jobs = JSON.parse(fs.readFileSync(jobsFile, 'utf8'));
const dryRun = process.argv.includes('--dry-run');
const concurrency = Math.max(1, Number(process.argv[3]) || 3);

function runJob(job) {
  return new Promise((resolve) => {
    const started = Date.now();
    const args = [IMAGEGEN, '--prompt', job.promptFile ? `@${job.promptFile}` : String(job.prompt), '--out', job.out];
    for (const ref of job.refs || []) args.push('--ref', ref);
    if (dryRun) args.push('--dry-run');
    const child = spawn(process.execPath, args, { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('close', (code) => {
      let parsed = null;
      try { parsed = JSON.parse(out); } catch { /* not json */ }
      const ok = code === 0 && parsed?.ok && (dryRun || fs.existsSync(job.out));
      console.log(JSON.stringify({
        tag: job.tag,
        ok: Boolean(ok),
        out: ok ? job.out : undefined,
        width: parsed?.width,
        height: parsed?.height,
        bytes: parsed?.bytes,
        seconds: Math.round((Date.now() - started) / 1000),
        error: ok ? undefined : `exit ${code}: ${(err || out).slice(-600)}`,
      }));
      resolve(ok);
    });
  });
}

const queue = [...jobs];
const results = [];
async function worker() {
  while (queue.length) results.push(await runJob(queue.shift()));
}
await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
const failed = results.filter((r) => !r).length;
console.log(JSON.stringify({ summary: true, total: results.length, failed }));
process.exit(failed ? 1 : 0);
