#!/usr/bin/env node
// ZCode 等没有内置生图模型的宿主：转调本机 Codex CLI，用它内置的 image_gen 出图。
// 用法：node codex-imagegen.mjs --prompt <文本|@提示词文件> [--ref <参考图>...] [--out <目标文件>] [--timeout-sec 720] [--dry-run]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  args: process.argv.slice(2),
  options: {
    prompt: { type: 'string' },
    ref: { type: 'string', multiple: true },
    out: { type: 'string' },
    'timeout-sec': { type: 'string', default: '720' },
    'dry-run': { type: 'boolean', default: false },
  },
});

function fail(error, code = 'IMAGEGEN_FAILED') {
  console.error(JSON.stringify({ ok: false, error, code }, null, 2));
  process.exit(1);
}

function readPrompt(raw) {
  const text = String(raw ?? '').trim();
  if (!text) fail('Missing required --prompt', 'IMAGEGEN_ARGS');
  if (!text.startsWith('@')) return text;
  const file = path.resolve(text.slice(1));
  if (!fs.existsSync(file)) fail(`Prompt file not found: ${file}`, 'IMAGEGEN_ARGS');
  return fs.readFileSync(file, 'utf8').trim();
}

// 与 webasset/lib/asset-server.mjs 的 resolveCodexInvocation 同一套解析：Windows 上找 codex.cmd
// 并改用 node 直跑同目录的 node_modules/@openai/codex/bin/codex.js，其余平台直接执行 codex。
async function resolveCodex() {
  const candidates = [];
  const configured = process.env.CODEX_CLI_PATH?.trim();
  if (configured) {
    if (path.isAbsolute(configured)) candidates.push(configured, `${configured}.cmd`, `${configured}.exe`);
    else for (const dir of (process.env.PATH || '').split(path.delimiter)) candidates.push(path.join(dir, configured, configured));
  }
  const exe = process.platform === 'win32' ? ['codex.cmd', 'codex.exe'] : ['codex'];
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    for (const name of exe) candidates.push(path.join(dir, name));
  }
  for (const candidate of new Set(candidates)) {
    if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) continue;
    if (candidate.toLowerCase().endsWith('.cmd')) {
      const script = path.join(path.dirname(candidate), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      if (fs.existsSync(script)) return { command: process.execPath, argsPrefix: [script] };
      continue;
    }
    if (candidate.toLowerCase().endsWith('.js')) return { command: process.execPath, argsPrefix: [candidate] };
    return { command: candidate, argsPrefix: [] };
  }
  fail('没有找到 Codex CLI。请确认 Codex 已安装并登录，或设置 CODEX_CLI_PATH。', 'CODEX_UNAVAILABLE');
}

function buildTask({ prompt, refs, jobId }) {
  const imageToolCall = [
    'const result = await tools.image_gen__imagegen({',
    `  prompt: ${JSON.stringify(prompt)},`,
    `  referenced_image_paths: ${JSON.stringify(refs)},`,
    '  transparent_background: false,',
    '});',
    'generatedImage(result);',
  ].join('\n');
  return [
    '这是一次经过用户明确授权的图片生成任务。请先读取当前 Codex 环境已安装的 imagegen Skill，并严格遵守它。',
    '必须使用 Codex 本会话内置 image_gen.imagegen 工具；在 functions.exec 代码中对应 tools.image_gen__imagegen。不要使用 scripts/image_gen.py、OpenAI API、API Key、ComfyUI 或任何其他生图后端。',
    '请在 functions.exec 中执行下面这段代码；代码载荷首行按 imagegen Skill 的格式添加 @exec 指令，将首次调用和后续等待均设为 120 秒。图像生成可能需要几分钟。',
    '```js',
    imageToolCall,
    '```',
    '输入图片路径已经通过 referenced_image_paths 提供，它们就是本次生成的全部且唯一视觉依据。不得另找旧图或自行重新设计。',
    'imagegen Skill 会将原始图片保存到 $CODEX_HOME/generated_images/。当前 Codex CLI 使用只读沙盒，不要尝试复制、移动、重命名或写入任何文件，也不要扫描目录猜测旧图片。',
    '工具返回后，从本次 imagegen 工具结果中读取刚生成图片的确切绝对路径。在最终回复中必须单独输出一行：GAMEHUB_GENERATED_IMAGE_PATH=<该图片的绝对路径>。不要只输出 Markdown 图片链接或文件名。',
    `本次任务 ID：${jobId}。只报告本次工具刚生成的原图路径；不要选择任何历史生成图片。`,
  ].join('\n\n');
}

function runCodex(command, args, task, timeoutMs) {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(value);
    };
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const append = (current, chunk) => (current + chunk.toString('utf8')).slice(-12000);
    const timer = setTimeout(() => {
      child.kill();
      finish(Object.assign(new Error(`Codex 生图超过 ${Math.round(timeoutMs / 1000)} 秒，已停止。`), { code: 'CODEX_TIMEOUT' }));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { stdout = append(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = append(stderr, chunk); });
    child.on('error', (error) => finish(Object.assign(new Error(error.message || '无法启动 Codex CLI。'), { code: 'CODEX_UNAVAILABLE' })));
    child.on('close', (code) => {
      const output = [stdout, stderr].join('\n');
      const match = output.match(/GAMEHUB_GENERATED_IMAGE_PATH\s*[:=]\s*([^\r\n]+)/);
      if (code === 0 && match?.[1]) return finish(null, match[1].trim());
      finish(Object.assign(new Error(`Codex 未返回图片路径（exit ${code}）。输出末尾：\n${output.slice(-1500)}`), { code: 'CODEX_FAILED' }));
    });
    child.stdin.end(task, 'utf8');
  });
}

function readPngSize(file) {
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(24);
  fs.readSync(fd, head, 0, 24, 0);
  fs.closeSync(fd);
  return head.toString('latin1', 1, 4) === 'PNG' ? { width: head.readUInt32BE(16), height: head.readUInt32BE(20) } : {};
}

async function main() {
  const prompt = readPrompt(values.prompt);
  const refs = (values.ref || []).map((item) => path.resolve(item));
  for (const ref of refs) if (!fs.existsSync(ref)) fail(`Reference image not found: ${ref}`, 'IMAGEGEN_ARGS');
  const out = values.out ? path.resolve(values.out) : null;
  const task = buildTask({ prompt, refs, jobId: `codex-imagegen-${Date.now()}` });
  const { command, argsPrefix } = await resolveCodex();
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-imagegen-'));
  // Codex 桌面端切换模型会改写全局 config.toml 的默认模型，命令行配 ChatGPT 登录不一定能用（model_not_found）；
  // HGAME_CODEX_MODEL 指定一个当前账号可用的模型，不设则沿用全局默认。
  const model = process.env.HGAME_CODEX_MODEL?.trim();
  const args = [
    ...argsPrefix,
    ...(model ? ['-m', model] : []),
    '--enable', 'image_generation',
    'exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only',
    '-C', workDir, '-',
  ];
  if (values['dry-run']) {
    console.log(JSON.stringify({ ok: true, dryRun: true, command: [command, ...args].join(' '), workDir, task }, null, 2));
    return;
  }

  const imagePath = await runCodex(command, args, task, (Number(values['timeout-sec']) || 720) * 1000);
  if (!fs.existsSync(imagePath)) fail(`Codex 报告的图片不存在：${imagePath}`);
  let saved = null;
  if (out) {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.copyFileSync(imagePath, out);
    saved = out;
  }
  const { width, height } = readPngSize(saved || imagePath);
  console.log(JSON.stringify({ ok: true, imagePath, out: saved, width, height, bytes: fs.statSync(saved || imagePath).size }, null, 2));
}

main().catch((error) => fail(error.message, error.code));
