#!/usr/bin/env node
// 等待一个后台 node 任务结束并打印日志尾部（长任务用 run-detached.ps1 拉起后配合本脚本轮询，绕开工具的单次 10 分钟上限）。
// 用法：node job-wait.mjs <pid> <logPrefixWithoutExt> [maxWaitSec=560] [tailChars=3000]
//   日志约定：<prefix>.log 为 stdout、<prefix>.err.log 为 stderr。
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const [pidRaw, prefix, maxRaw, tailRaw] = process.argv.slice(2);
const pid = Number(pidRaw);
if (!Number.isInteger(pid) || pid <= 0 || !prefix) {
  console.error('Usage: node job-wait.mjs <pid> <logPrefix> [maxWaitSec=560] [tailChars=3000]');
  process.exit(1);
}
const maxWait = Number(maxRaw) || 560;
const tailChars = Number(tailRaw) || 3000;
const log = `${prefix}.log`;
const err = `${prefix}.err.log`;

const alive = () => {
  const probe = process.platform === 'win32'
    ? spawnSync('powershell', ['-NoProfile', '-Command', `if (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }`], { stdio: 'ignore' })
    : spawnSync('kill', ['-0', String(pid)], { stdio: 'ignore' });
  return probe.status === 0;
};
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');

const started = Date.now();
while (Date.now() - started < maxWait * 1000) {
  if (!alive()) break;
  await new Promise((resolve) => setTimeout(resolve, 15000));
}
const state = alive() ? 'ALIVE' : 'EXITED';
const events = read(log).split(/\r?\n/).flatMap((line) => {
  try {
    const entry = JSON.parse(line);
    return entry.event ? [`${entry.event} ${entry.shotId || ''}${entry.event === 'shot_downloaded' ? ` bytes=${entry.bytes} dur=${entry.durationSec}` : ''}`] : [];
  } catch {
    return [];
  }
});
console.log(JSON.stringify({ pid, state, waitedSec: Math.round((Date.now() - started) / 1000), events }));
if (read(log)) console.log(`--- stdout tail ---\n${read(log).slice(-tailChars)}`);
if (read(err)) console.log(`--- stderr ---\n${read(err).slice(-1500)}`);
process.exit(state === 'EXITED' && read(err).trim() ? 1 : 0);
