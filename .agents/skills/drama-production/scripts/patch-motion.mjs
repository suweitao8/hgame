#!/usr/bin/env node
// 手改某一镜的 motionPrompt（起幅描述 / 环境音 / 任意片段替换），并去掉 motionPromptAuto 标记，
// 这样 refresh-prompts 与 WebAsset 保存都不会把它刷回模板版。Flow 策略误判时用它改中性措辞。
// 用法：node patch-motion.mjs --slug <slug> --chapter <n> --shot <SHOT_ID> [--start "<起幅描述>"] [--ambience "<a/b>"] [--replace "<旧片段>=<新片段>"]... [--keep-auto]
//   起幅描述对应 motionPrompt 的 `Starting state (as in the first frame): …` 一行；环境音对应 `Ambience: ….`
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '../../../..');

function fail(message) {
  console.error(JSON.stringify({ ok: false, error: message }, null, 2));
  process.exit(1);
}

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    slug: { type: 'string' },
    chapter: { type: 'string' },
    shot: { type: 'string' },
    start: { type: 'string' },
    ambience: { type: 'string' },
    replace: { type: 'string', multiple: true },
    'keep-auto': { type: 'boolean', default: false },
  },
});
if (!values.slug || !values.chapter || !values.shot || (!values.start && !values.ambience && !values.replace?.length)) {
  fail('Usage: node patch-motion.mjs --slug <slug> --chapter <n> --shot <SHOT_ID> [--start "..."] [--ambience "a/b"] [--replace "<old>=<new>"] [--keep-auto]');
}
const sbPath = path.join(REPO_ROOT, 'webasset', 'data', 'drama', values.slug, 'storyboards', `${String(values.chapter).padStart(3, '0')}.json`);
const storyboard = JSON.parse(fs.readFileSync(sbPath, 'utf8'));
const shot = storyboard.shots.find((s) => s.id === values.shot);
if (!shot) fail(`Shot not found: ${values.shot}`);

let prompt = String(shot.motionPrompt || '');
if (values.start) {
  const re = /Starting state \(as in the first frame\): [^\n]*/;
  if (!re.test(prompt)) fail('motionPrompt has no "Starting state (as in the first frame)" line');
  prompt = prompt.replace(re, `Starting state (as in the first frame): ${values.start}`);
}
if (values.ambience) {
  const re = /Ambience: [^.\n]*(?:\.|$)/m;
  if (!re.test(prompt)) fail('motionPrompt has no "Ambience:" clause');
  prompt = prompt.replace(re, `Ambience: ${values.ambience}.`);
}
for (const pair of values.replace || []) {
  const idx = pair.indexOf('=');
  if (idx < 0) fail(`--replace expects "<old>=<new>", got: ${pair}`);
  const from = pair.slice(0, idx);
  const to = pair.slice(idx + 1);
  if (!prompt.includes(from)) fail(`replace source not found: ${from.slice(0, 40)}`);
  prompt = prompt.split(from).join(to);
}
shot.motionPrompt = prompt;
if (values['keep-auto']) shot.motionPromptAuto = true;
else delete shot.motionPromptAuto;
storyboard.updatedAt = new Date().toISOString();
fs.writeFileSync(sbPath, JSON.stringify(storyboard, null, 2) + '\n');
console.log(JSON.stringify({ ok: true, shot: shot.id, motionPromptAuto: Boolean(shot.motionPromptAuto) }, null, 2));
console.log(prompt);
