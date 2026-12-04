// 纯漫画模式下的全章首帧审计：检查首帧缺失、白模新于首帧（过期）、无白模及空镜景别标注可疑项。
// 32×18 灰度相关（layout）仅作参考数值输出：第 1 章实测无法单靠灰度相关区分构图偏离
// （例如 12 号 S02-01B-C2 得 0.349 高于多个正常跟白模的镜头），因此不据此自动报警，构图核对请用 --sheet 对照图。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { extractGray, localMediaPath, pearson } from './drama-kf-match.mjs';

export const COMIC_LAYOUT_WIDTH = 32;
export const COMIC_LAYOUT_HEIGHT = 18;
const PAIR_CELL_W = 480;
const PAIR_CELL_H = 270;
const PAIRS_PER_PAGE = 8;

const CLOSE_SHOT_TYPES = new Set(['特写', '大特写', '近景']);

/**
 * 对单章分镜执行纯漫画首帧质量审计。
 * @param {{ projectDir: string, storyboard: { shots?: object[] } }} params
 */
export function checkChapterComic({ projectDir, storyboard }) {
  const shots = Array.isArray(storyboard?.shots) ? storyboard.shots : [];
  return shots.map((shot, idx) => {
    const index = idx + 1;
    const issues = [];
    const kfPath = localMediaPath(projectDir, shot.keyframeUrl);
    const kfExists = Boolean(kfPath && fs.existsSync(kfPath));
    const wmPath = localMediaPath(projectDir, shot.whiteModelUrl);
    const wmExists = Boolean(wmPath && fs.existsSync(wmPath));

    if (!kfExists) {
      issues.push({ code: 'MISSING', hard: true, message: '首帧缺失或文件不存在' });
    }
    if (!wmExists) {
      issues.push({ code: 'NOWM', hard: false, message: '缺少白模透视图' });
    }
    if (kfExists && wmExists) {
      const kfMtime = fs.statSync(kfPath).mtimeMs;
      const wmMtime = fs.statSync(wmPath).mtimeMs;
      if (wmMtime > kfMtime) {
        issues.push({ code: 'STALE', hard: true, message: '白模比首帧更新，首帧已过期' });
      }
    }

    let layout = null;
    if (kfExists && wmExists) {
      const kfGray = extractGray(kfPath, { width: COMIC_LAYOUT_WIDTH, height: COMIC_LAYOUT_HEIGHT });
      const wmGray = extractGray(wmPath, { width: COMIC_LAYOUT_WIDTH, height: COMIC_LAYOUT_HEIGHT });
      layout = pearson(kfGray, wmGray);
    }

    const charCount = Array.isArray(shot.characterIds) ? shot.characterIds.length : 0;
    const propCount = Array.isArray(shot.propIds) ? shot.propIds.length : 0;
    if (charCount === 0 && propCount === 0 && CLOSE_SHOT_TYPES.has(String(shot.shotType || '').trim())) {
      issues.push({ code: 'TYPE', hard: false, message: `空镜景别标注可疑（${shot.shotType}）` });
    }

    return {
      shotId: shot.id,
      index,
      issues,
      layout,
      hasKeyframe: kfExists,
      hasWhiteModel: wmExists,
    };
  });
}

function buildPairPage(items, outPath, withLabel) {
  const ffArgs = ['-v', 'error', '-y'];
  const filters = [];
  items.forEach((it, i) => {
    const wmIdx = i * 2;
    const kfIdx = i * 2 + 1;
    ffArgs.push('-i', it.wmPath, '-i', it.kfPath);
    const label = `#${String(it.index).padStart(2, '0')} ${it.shotId}`.replace(/[:'\\]/g, ' ');
    const wmText = withLabel
      ? `,drawbox=x=0:y=0:w=${PAIR_CELL_W}:h=26:color=black@0.65:t=fill,drawtext=text='${label} WM':x=8:y=6:fontsize=15:fontcolor=white`
      : '';
    const kfText = withLabel
      ? `,drawbox=x=0:y=0:w=${PAIR_CELL_W}:h=26:color=black@0.65:t=fill,drawtext=text='${label} KF':x=8:y=6:fontsize=15:fontcolor=white`
      : '';
    filters.push(`[${wmIdx}:v]scale=${PAIR_CELL_W}:${PAIR_CELL_H}:force_original_aspect_ratio=decrease,pad=${PAIR_CELL_W}:${PAIR_CELL_H}:(ow-iw)/2:(oh-ih)/2:color=#111111${wmText}[w${i}]`);
    filters.push(`[${kfIdx}:v]scale=${PAIR_CELL_W}:${PAIR_CELL_H}:force_original_aspect_ratio=decrease,pad=${PAIR_CELL_W}:${PAIR_CELL_H}:(ow-iw)/2:(oh-ih)/2:color=#111111${kfText}[k${i}]`);
    filters.push(`[w${i}][k${i}]hstack=inputs=2[r${i}]`);
  });
  if (items.length === 1) {
    filters.push('[r0]copy[out]');
  } else {
    const rowInputs = items.map((_, i) => `[r${i}]`).join('');
    filters.push(`${rowInputs}vstack=inputs=${items.length}[out]`);
  }
  ffArgs.push('-filter_complex', filters.join(';'), '-map', '[out]', '-frames:v', '1', '-q:v', '3', outPath);
  execFileSync('ffmpeg', ffArgs, { stdio: 'pipe' });
}

/**
 * 生成「白模 | 首帧」并排对照图（每行一对，超过 8 对自动分页）。
 * @param {{ projectDir: string, storyboard: { shots?: object[] }, out: string, shotIds?: string[] | Set<string> }} params
 * @returns {string[]} 生成的对照图文件路径列表
 */
export function renderComicPairSheet({ projectDir, storyboard, out, shotIds }) {
  const shots = Array.isArray(storyboard?.shots) ? storyboard.shots : [];
  const allow = shotIds ? new Set(shotIds) : null;
  const pairs = [];
  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i];
    if (allow && !allow.has(shot.id)) continue;
    const wmPath = localMediaPath(projectDir, shot.whiteModelUrl);
    const kfPath = localMediaPath(projectDir, shot.keyframeUrl);
    if (!wmPath || !kfPath || !fs.existsSync(wmPath) || !fs.existsSync(kfPath)) continue;
    pairs.push({ index: i + 1, shotId: shot.id, wmPath, kfPath });
  }
  if (!pairs.length) return [];

  const resolvedOut = path.resolve(out);
  fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
  const parsed = path.parse(resolvedOut);
  const ext = parsed.ext || '.jpg';
  const totalPages = Math.ceil(pairs.length / PAIRS_PER_PAGE);
  const files = [];

  for (let p = 0; p < totalPages; p++) {
    const chunk = pairs.slice(p * PAIRS_PER_PAGE, (p + 1) * PAIRS_PER_PAGE);
    const pagePath = totalPages === 1
      ? path.join(parsed.dir, `${parsed.name}${ext}`)
      : path.join(parsed.dir, `${parsed.name}-p${p + 1}${ext}`);
    try {
      buildPairPage(chunk, pagePath, true);
    } catch {
      buildPairPage(chunk, pagePath, false);
    }
    files.push(pagePath);
  }
  return files;
}
