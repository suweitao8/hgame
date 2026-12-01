import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWebAssetServer } from '../server.mjs';
import {
  SUBTITLE_VERSION, buildAss, buildShotCues, buildSrt, collectShotCues, formatAssTime, formatSrtTime, resolveSubtitleStyle,
  speechSpanSegments, splitClauses, subtitleText, warmShotSegments,
} from '../lib/drama-subtitles.mjs';
import { chapterPreviewStatus, chapterShotSubtitles, mergeChapterShots, mergeSceneShots } from '../lib/drama-scene-merge.mjs';

// 漫剧字幕：剧本原文按成片里的人声定时间；场景 / 章节合并片烧字幕；章节预览先判断是否需要更新。
// 测试不跑识别模型：人声分段直接写进缓存；缓存没有的交给一个不存在的 Python，走兜底路径。
process.env.HGAME_SPEECH_PYTHON = 'hgame-no-speech-python';

const WEBASSET_ROOT = fileURLToPath(new URL('../', import.meta.url));
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
const ffmpegSkip = !hasFfmpeg && 'ffmpeg not available';
const makeVideo = (file, seconds) => execFileSync('ffmpeg', [
  '-v', 'error', '-y',
  '-f', 'lavfi', '-i', `testsrc2=s=320x180:d=${seconds}:r=8`,
  '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file,
], { stdio: ['ignore', 'ignore', 'pipe'] });

test('clauses follow the script punctuation, short pieces merge and long ones split by character count', () => {
  assert.equal(subtitleText('「不用谢。您快点好起来！」'), '不用谢。您快点好起来！');
  assert.equal(subtitleText('“哎呀，徐爷爷。” 我娘让我给您送来的。'), '“哎呀，徐爷爷。” 我娘让我给您送来的。');
  assert.deepEqual(splitClauses('上班族徐恩贤穿进修仙界，苦熬了五十年。'), ['上班族徐恩贤穿进修仙界，', '苦熬了五十年。']);
  // 「我是」太短，并给下一句；句尾的「咳咳咳！」自己一条
  assert.deepEqual(splitClauses('我是，文明社会，咳咳咳！'), ['我是，文明社会，', '咳咳咳！']);
  assert.deepEqual(splitClauses('嗯……谢谢你。'), ['嗯……谢谢你。']);
  // 没有标点的长句按字数均分，每条不超过上限
  assert.deepEqual(splitClauses('他十年跻身十大刀客三十年称雄天下创立武林盟', { maxChars: 10 }).map((p) => p.length), [7, 7, 7]);
  assert.deepEqual(splitClauses(''), []);
});

test('cues take their timing from the speech segments but always show the script text', () => {
  const style = { maxChars: 16 };
  // 识别把「咳咳咳」听成「可可可」：字幕仍是剧本原文，按各段字数对时间
  const cues = buildShotCues({
    dialogue: '我是，文明社会，咳咳咳！',
    segments: [{ start: 0, end: 0.81, chars: 2 }, { start: 0.9, end: 2.45, chars: 4 }, { start: 2.49, end: 3.87, chars: 3 }],
    duration: 4.18, style,
  });
  assert.deepEqual(cues, [
    { start: 0, end: 2.41, text: '我是，文明社会' },
    { start: 2.41, end: 4.12, text: '咳咳咳！' },
  ]);
  // 句中没有标点但说话有停顿：按段落交界切开，交界时刻就是两条字幕的分界
  const split = buildShotCues({
    dialogue: '抬头一看，天上还有脚踏飞剑的修仙者呼啸而过！',
    segments: [{ start: 0, end: 1.23, chars: 4 }, { start: 1.23, end: 3.87, chars: 12 }, { start: 3.87, end: 5.2, chars: 4 }],
    duration: 5.504, style,
  });
  assert.deepEqual(split.map((c) => [c.start, c.text]), [[0, '抬头一看'], [1.15, '天上还有脚踏飞剑的修仙者'], [3.79, '呼啸而过！']]);
  assert.ok(split.every((cue, i) => i === 0 || cue.start >= split[i - 1].end));
  // 识别不出字的段落按时长估：整句 4 个字不到最短字数，合成一条
  assert.deepEqual(buildShotCues({
    dialogue: '嗯……谢谢你。', segments: [{ start: 0.11, end: 0.96, chars: 0 }, { start: 0.96, end: 2.2, chars: 3 }], duration: 2.517, style,
  }).map((c) => c.text), ['嗯……谢谢你']);
  // 没有台词或没有人声时间：没有字幕
  assert.deepEqual(buildShotCues({ dialogue: '', segments: [{ start: 0, end: 1 }], duration: 2, style }), []);
  assert.deepEqual(buildShotCues({ dialogue: '你好。', segments: [], duration: 2, style }), []);
});

test('speechCheck keeps the pre-trim speech bounds; the span is moved onto the trimmed video timeline', () => {
  // 裁过首部：成片从 start - 0.12 开始，人声在成片 0.12 秒处开口
  assert.deepEqual(speechSpanSegments({ start: 0.73, end: 6.09, trimmed: true, transcript: '如今他孤零零' }, 5.782), [{ start: 0.12, end: 5.48, chars: 6 }]);
  // 没裁过首部（或只裁了尾部）：时间不变
  assert.deepEqual(speechSpanSegments({ start: 0, end: 4.79, trimmed: true, transcript: '' }, 5.108), [{ start: 0, end: 4.79, chars: 0 }]);
  assert.equal(speechSpanSegments({ start: 2, end: 1 }, 5), null);
  assert.equal(speechSpanSegments(null, 5), null);
  // 退回整段人声区间时按字数均分
  const cues = buildShotCues({ dialogue: '如今他孤零零躺在病床上，每天只念叨一句话。', segments: speechSpanSegments({ start: 0.73, end: 6.09, trimmed: true, transcript: '' }, 5.782), duration: 5.782 });
  assert.deepEqual(cues.map((c) => c.text), ['如今他孤零零躺在病床上', '每天只念叨一句话']);
  assert.ok(cues[1].start > 3 && cues[1].start < 3.3);
});

test('ASS and SRT files carry the cues with the video-relative style', () => {
  const style = resolveSubtitleStyle(640, 360);
  assert.equal(style.fontSize, 22);
  assert.equal(style.maxChars, 16);
  assert.equal(style.marginLR, 19);
  const cues = [{ start: 0, end: 2.78, text: '上班族{徐恩贤}穿进修仙界' }, { start: 3723.456, end: 3725, text: '第二句' }];
  const ass = buildAss({ cues, width: 640, height: 360 });
  assert.match(ass, /PlayResX: 640\nPlayResY: 360/u);
  assert.match(ass, /Style: Default,Microsoft YaHei,22,&H00FFFFFF/u);
  assert.match(ass, /Dialogue: 0,0:00:00.00,0:00:02.78,Default,,0,0,0,,上班族\\\{徐恩贤\\\}穿进修仙界\n/u);
  assert.match(ass, /Dialogue: 0,1:02:03.46,1:02:05.00,Default,,0,0,0,,第二句\n/u);
  assert.equal(formatAssTime(59.996), '0:01:00.00');
  assert.equal(formatAssTime(3723.456), '1:02:03.46');
  assert.equal(formatSrtTime(3723.456), '01:02:03,456');
  assert.equal(buildSrt(cues), '1\n00:00:00,000 --> 00:00:02,780\n上班族{徐恩贤}穿进修仙界\n\n2\n01:02:03,456 --> 01:02:05,000\n第二句\n');
});

// 模拟一次识别结果：缓存按成片文件的 mtime|size 认人，文件变了旧缓存就作废
async function seedSegments(cache, file, segments, extra = {}) {
  const info = await stat(file);
  await writeFile(path.join(cache, `${path.basename(file)}.json`),
    JSON.stringify({ version: SUBTITLE_VERSION, key: `${Math.round(info.mtimeMs)}|${info.size}`, duration: 2, width: 320, height: 180, ...extra, segments }) + '\n', 'utf8');
}

const parseSrt = (text) => [...text.matchAll(/\d+\n(\d\d):(\d\d):(\d\d),(\d{3}) --> (\d\d):(\d\d):(\d\d),(\d{3})\n([^\n]+)\n/gu)]
  .map((m) => ({ start: Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000, end: Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000, text: m[9] }));

// 一个有两成片分镜的项目：成片是 ffmpeg 现做的 2 秒小视频，人声分段直接写进缓存，测试不跑识别模型。
async function createProjectWithVideos(tmpDir, slug) {
  const dir = path.join(tmpDir, slug);
  const media = path.join(dir, 'media');
  const cache = path.join(media, '.subtitles');
  await mkdir(path.join(dir, 'storyboards'), { recursive: true });
  await mkdir(cache, { recursive: true });
  const shots = [];
  for (const [id, dialogue, segments] of [
    ['S01-01', '上班族徐恩贤穿进修仙界，苦熬了五十年。', [{ start: 0.1, end: 1.1, chars: 11 }, { start: 1.2, end: 1.8, chars: 6 }]],
    ['S01-02', '如今他孤零零躺在病床上。', [{ start: 0.2, end: 1.6, chars: 11 }]],
    // S01-03 还没有成片
    ['S01-03'],
  ]) {
    if (!segments) { shots.push({ id, sceneId: 'SC01', durationSec: 2, dialogue: '还没出片。', videoUrl: '', status: 'draft' }); continue; }
    const name = `shot-001-${id}-video.mp4`;
    makeVideo(path.join(media, name), 2);
    await seedSegments(cache, path.join(media, name), segments);
    shots.push({ id, sceneId: 'SC01', durationSec: 2, dialogue, videoUrl: `/files/drama/${slug}/media/${name}`, status: 'draft' });
  }
  const storyboard = { chapterId: 1, title: 't', scenes: [{ id: 'SC01', title: 's', locationId: 'LOC_01', sceneStateId: 'LOC_01:s_default' }], shots };
  const sbPath = path.join(dir, 'storyboards', '001.json');
  await writeFile(sbPath, JSON.stringify(storyboard, null, 2) + '\n', 'utf8');
  return { dir, media, cache, sbPath, storyboard };
}

test('without recognition the cues fall back to the whole speech span recorded by speechCheck', async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-drama-subs-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const projectDir = path.join(tmpDir, 'p');
  await mkdir(projectDir, { recursive: true });
  const file = path.join(projectDir, 'narration.mp4');
  makeVideo(file, 3);
  const items = [
    { shot: { id: 'S01-01', dialogue: '如今他孤零零躺在病床上，每天只念叨一句话。', speechCheck: { start: 0.73, end: 3.09, trimmed: true } }, file, duration: 3 },
    { shot: { id: 'S01-02', dialogue: '没有核对记录。' }, file, duration: 3 },
    { shot: { id: 'S01-03', dialogue: '', audioType: 'narration' }, file, duration: 3 },
  ];
  const { cuesByShot, sources, warnings } = await collectShotCues({ projectDir, items });
  assert.deepEqual(sources, { 'S01-01': 'speechCheck', 'S01-02': 'none' });
  assert.deepEqual(cuesByShot.get('S01-01').map((cue) => cue.text), ['如今他孤零零躺在病床上', '每天只念叨一句话']);
  assert.deepEqual(cuesByShot.get('S01-02'), []);
  assert.deepEqual(cuesByShot.get('S01-03'), []);
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /识别失败/u);
  assert.match(warnings[1], /S01-02 没有可用人声时间/u);
});

test('chapter preview: status flags a stale chapter video, merging burns subtitles and a current one is reused', { skip: ffmpegSkip }, async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-drama-subs-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const slug = 't-subs';
  const { dir, media, cache, storyboard } = await createProjectWithVideos(tmpDir, slug);
  const opts = { projectDir: dir, slug, storyboard, chapterId: 1 };

  // 还没有章节视频：需要更新，全部算新增，没成片的 S01-03 留空
  let status = await chapterPreviewStatus(opts);
  assert.equal(status.exists, false);
  assert.equal(status.upToDate, false);
  assert.equal(status.preview, null);
  assert.deepEqual([status.shotIds, status.missingShotIds, status.changes.added], [['S01-01', 'S01-02'], ['S01-03'], ['S01-01', 'S01-02']]);

  const merged = await mergeChapterShots(opts);
  assert.equal(merged.reused, false);
  assert.deepEqual(merged.shotIds, ['S01-01', 'S01-02']);
  assert.deepEqual(merged.missingShotIds, ['S01-03']);
  assert.deepEqual(merged.subtitles.bySource, { vad: 2 });
  assert.equal(merged.subtitles.cues, 3);
  let cues = parseSrt(await readFile(path.join(media, 'chapter-001.srt'), 'utf8'));
  assert.deepEqual(cues.map((c) => c.text), ['上班族徐恩贤穿进修仙界', '苦熬了五十年', '如今他孤零零躺在病床上']);
  // 成片自己时间轴上的字幕：0.1 秒开口的字幕提前 0.08 秒出现
  assert.ok(Math.abs(cues[0].start - 0.02) < 0.006 && cues[0].end <= cues[1].start, JSON.stringify(cues));
  // 第二条成片的字幕挪到合并片时间轴上：偏移 = 前面那条成片的实际时长
  const firstDuration = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(media, 'shot-001-S01-01-video.mp4')], { encoding: 'utf8' }).trim());
  assert.ok(Math.abs(cues[2].start - (firstDuration + 0.12)) < 0.02, JSON.stringify(cues));
  const ass = await readFile(path.join(media, 'chapter-001.ass'), 'utf8');
  assert.equal(ass.split('Dialogue:').length - 1, 3);
  // 合并片时长 = 两条成片之和，说明字幕偏移与拼接边界一致
  assert.ok(Math.abs(merged.durationSec - firstDuration * 2) < 0.1, `duration ${merged.durationSec}`);

  // 刚合并完：不需要更新
  status = await chapterPreviewStatus(opts);
  assert.equal(status.upToDate, true);
  assert.deepEqual(status.preview, {
    videoUrl: merged.videoUrl, mergedAt: merged.mergedAt,
    durationSec: merged.durationSec, shotCount: merged.shotCount,
    subtitles: merged.subtitles,
  });
  assert.deepEqual(status.changes, { added: [], replaced: [], removed: [], subtitles: false });
  const again = await mergeChapterShots(opts);
  assert.equal(again.reused, true);
  assert.equal(again.subtitles.enabled, true);
  assert.equal(again.subtitles.reused, true);

  // 换了一条成片（文件变了，重新识别过）：提示替换了哪条，再合并会重做
  const secondVideo = path.join(media, 'shot-001-S01-02-video.mp4');
  await utimes(secondVideo, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
  await seedSegments(cache, secondVideo, [{ start: 0.3, end: 1.6, chars: 11 }]);
  status = await chapterPreviewStatus(opts);
  assert.equal(status.upToDate, false);
  assert.equal(status.preview, null);
  assert.deepEqual(status.changes.replaced, ['S01-02']);
  assert.equal((await mergeChapterShots(opts)).reused, false);
  cues = parseSrt(await readFile(path.join(media, 'chapter-001.srt'), 'utf8'));
  assert.ok(Math.abs(cues[2].start - (firstDuration + 0.22)) < 0.02, JSON.stringify(cues));

  // 只改台词：成片没变，字幕要重做
  storyboard.shots[1].dialogue = '他孤零零躺在病床上。';
  const edited = { ...opts, storyboard };
  status = await chapterPreviewStatus(edited);
  assert.equal(status.upToDate, false);
  assert.equal(status.changes.subtitles, true);
  assert.deepEqual([status.changes.added, status.changes.replaced], [[], []]);
  const redone = await mergeChapterShots(edited);
  assert.equal(redone.reused, false);
  assert.match(await readFile(path.join(media, 'chapter-001.srt'), 'utf8'), /他孤零零躺在病床上/u);
});

test('scene preview gets subtitles too and keeps refusing scenes without videos', { skip: ffmpegSkip }, async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-drama-subs-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const slug = 't-subs-scene';
  const { dir, media, storyboard } = await createProjectWithVideos(tmpDir, slug);
  const merged = await mergeSceneShots({ projectDir: dir, slug, storyboard, sceneId: 'SC01', chapterId: 1 });
  assert.equal(merged.subtitles.enabled, true);
  assert.equal(merged.subtitles.cues, 3);
  assert.ok((await readFile(path.join(media, 'scene-001-SC01.ass'), 'utf8')).includes('苦熬了五十年'));
  await assert.rejects(mergeSceneShots({ projectDir: dir, slug, storyboard: { shots: [{ id: 'S09-01', sceneId: 'SC09' }] }, sceneId: 'SC09', chapterId: 1 }), /没有任何分镜视频/u);
});

test('clips whose sound outlasts the picture are padded to whole frames, so later subtitles stay on their own clip', { skip: ffmpegSkip }, async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-drama-subs-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const slug = 't-subs-overrun';
  const dir = path.join(tmpDir, slug);
  const media = path.join(dir, 'media');
  const cache = path.join(media, '.subtitles');
  await mkdir(path.join(dir, 'storyboards'), { recursive: true });
  await mkdir(cache, { recursive: true });
  const ids = ['S01-01', 'S01-02', 'S01-03', 'S01-04'];
  const shots = [];
  // 每条画面 2 秒、声音 2.05 秒：开头 0.25 秒静音，之后是 440Hz 测试音，合并片里靠静音结束点找到每条的起点
  for (const id of ids) {
    const name = `shot-001-${id}-video.mp4`;
    const file = path.join(media, name);
    execFileSync('ffmpeg', ['-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=2:r=8',
      '-f', 'lavfi', '-i', "aevalsrc='if(lt(t,0.25),0,sin(2*PI*440*t))':s=48000:d=2.05",
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    await seedSegments(cache, file, [{ start: 0.4, end: 1.6, chars: 11 }]);
    shots.push({ id, sceneId: 'SC01', durationSec: 2, dialogue: '如今他孤零零躺在病床上。', videoUrl: `/files/drama/${slug}/media/${name}`, status: 'draft' });
  }
  const storyboard = { chapterId: 1, title: 't', scenes: [{ id: 'SC01', title: 's' }], shots };
  await writeFile(path.join(dir, 'storyboards', '001.json'), JSON.stringify(storyboard, null, 2) + '\n', 'utf8');

  const merged = await mergeChapterShots({ projectDir: dir, slug, storyboard, chapterId: 1 });
  const segmentSec = 50 / 24;
  const manifest = JSON.parse(await readFile(path.join(media, 'chapter-001.json'), 'utf8'));
  assert.deepEqual(manifest.segments.map((segment) => Math.round(segment.durationSec * 24)), [50, 50, 50, 50]);
  assert.ok(Math.abs(merged.durationSec - segmentSec * 4) < 0.02, `duration ${merged.durationSec}`);
  const frames = Number(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames', '-of', 'csv=p=0', path.join(media, 'chapter-001.mp4')], { encoding: 'utf8' }).trim());
  assert.equal(frames, 200);

  // 合并片音频里 4 个测试音的真实起点；每条字幕提前 0.08 秒出现、人声比测试音晚 0.15 秒开口
  const detected = spawnSync('ffmpeg', ['-v', 'info', '-i', path.join(media, 'chapter-001.mp4'), '-af', 'silencedetect=noise=-50dB:d=0.1', '-f', 'null', '-'], { encoding: 'utf8' });
  const toneStarts = [...`${detected.stdout}\n${detected.stderr}`.matchAll(/silence_end: ([0-9.]+)/gu)].map((match) => Number(match[1]));
  assert.equal(toneStarts.length, 4, `${detected.stdout}\n${detected.stderr}`);
  const cues = parseSrt(await readFile(path.join(media, 'chapter-001.srt'), 'utf8'));
  assert.equal(cues.length, 4);
  for (const [index, cue] of cues.entries()) {
    assert.ok(Math.abs(cue.start + 0.08 - (toneStarts[index] + 0.15)) < 0.03, `cue ${index}: ${cue.start} vs tone ${toneStarts[index]}`);
    assert.ok(Math.abs(toneStarts[index] - (segmentSec * index + 0.25)) < 0.02, `tone ${index}: ${toneStarts[index]}`);
  }
});

test('the chapter preview dialog sits outside every view container so it can open from the drama page', () => {
  // 放在 <main> 里面时，切到漫剧页那个容器是 hidden，弹窗进了顶层也不显示
  const html = readFileSync(path.join(WEBASSET_ROOT, 'public', 'index.html'), 'utf8');
  const start = html.indexOf('<dialog id="drama-chapter-preview-dialog"');
  assert.ok(start > 0);
  const before = html.slice(0, start);
  assert.equal((before.match(/<main\b/gu) || []).length, (before.match(/<\/main>/gu) || []).length);
});

test('single-shot subtitles come from the recognition cache only; shots never recognised are pending and warmed apart from the request', { skip: ffmpegSkip }, async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-drama-subs-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const slug = 't-subs-shots';
  const { dir, media, cache, storyboard } = await createProjectWithVideos(tmpDir, slug);

  let result = await chapterShotSubtitles({ projectDir: dir, slug, storyboard });
  assert.deepEqual(Object.keys(result.shots), ['S01-01', 'S01-02']);
  assert.deepEqual(result.shots['S01-01'].cues.map((c) => c.text), ['上班族徐恩贤穿进修仙界', '苦熬了五十年']);
  assert.equal(result.shots['S01-01'].source, 'vad');
  assert.deepEqual(result.pending, []);
  assert.equal(result.style.fontSizeRatio, 0.062);

  // S01-02 的识别缓存没了：只读缓存不跑识别，先列进 pending（测试里识别不可用，后台补也补不上）
  await rm(path.join(cache, 'shot-001-S01-02-video.mp4.json'));
  result = await chapterShotSubtitles({ projectDir: dir, slug, storyboard, warm: true });
  assert.deepEqual([Object.keys(result.shots), result.pending], [['S01-01'], ['S01-02']]);
  const warmed = await warmShotSegments({ projectDir: dir, items: [{ shot: storyboard.shots[1], file: path.join(media, 'shot-001-S01-02-video.mp4') }] });
  assert.equal(warmed, 0);
  // 成片文件不在的镜头直接跳过
  storyboard.shots[2].videoUrl = `/files/drama/${slug}/media/shot-001-gone-video.mp4`;
  storyboard.shots[2].dialogue = '文件不在了。';
  result = await chapterShotSubtitles({ projectDir: dir, slug, storyboard });
  assert.deepEqual([Object.keys(result.shots), result.pending], [['S01-01'], ['S01-02']]);

  // 有 speechCheck 的镜头在识别补上之前先按整段人声区间出字幕
  storyboard.shots[1].speechCheck = { start: 0.2, end: 1.6, trimmed: false };
  result = await chapterShotSubtitles({ projectDir: dir, slug, storyboard });
  assert.equal(result.shots['S01-02'].source, 'speechCheck');
  assert.deepEqual(result.shots['S01-02'].cues.map((c) => c.text), ['如今他孤零零躺在病床上']);
  assert.deepEqual(result.pending, ['S01-02']);
});

test('the server answers whether the chapter video is current and merges with subtitles on preview', { skip: ffmpegSkip }, async (t) => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'hgame-drama-subs-api-'));
  t.after(() => rm(tmpDir, { recursive: true, force: true }));
  const dramaRoot = path.join(tmpDir, 'drama');
  const server = createWebAssetServer({
    siteRoot: WEBASSET_ROOT,
    imageRoot: path.join(tmpDir, 'assets'),
    dramaRoot,
    dbPath: path.join(tmpDir, 'assets.db'),
    htmlGamesRoot: path.join(tmpDir, 'html-games'),
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await createProjectWithVideos(dramaRoot, 't-subs-api');
    const statusUrl = `${base}/api/drama/projects/t-subs-api/storyboards/1/preview/status`;
    const previewUrl = `${base}/api/drama/projects/t-subs-api/storyboards/1/preview`;
    // loadProjectBundle 只要求有 project.json
    await writeFile(path.join(dramaRoot, 't-subs-api', 'project.json'), JSON.stringify({ title: 't' }), 'utf8');

    let res = await fetch(statusUrl);
    assert.equal(res.status, 200, await res.clone().text());
    let body = await res.json();
    assert.deepEqual([body.exists, body.upToDate, body.shotCount, body.totalShots], [false, false, 2, 3]);

    res = await fetch(previewUrl, { method: 'POST' });
    assert.equal(res.status, 200, await res.clone().text());
    body = await res.json();
    assert.equal(body.reused, false);
    assert.equal(body.subtitles.cues, 3);
    assert.equal(body.file, undefined);

    res = await fetch(statusUrl);
    body = await res.json();
    assert.deepEqual([body.exists, body.upToDate], [true, true]);

    // 单镜字幕：只读缓存；缺的列进 pending 并在后台补（测试里识别不可用，接口照常返回）
    const subtitlesUrl = `${base}/api/drama/projects/t-subs-api/storyboards/1/subtitles`;
    res = await fetch(subtitlesUrl);
    assert.equal(res.status, 200, await res.clone().text());
    body = await res.json();
    assert.deepEqual([Object.keys(body.shots), body.pending], [['S01-01', 'S01-02'], []]);
    assert.deepEqual(body.shots['S01-02'].cues.map((c) => c.text), ['如今他孤零零躺在病床上']);
    assert.equal(body.style.marginVRatio, 0.06);
    await rm(path.join(dramaRoot, 't-subs-api', 'media', '.subtitles', 'shot-001-S01-02-video.mp4.json'));
    res = await fetch(subtitlesUrl);
    body = await res.json();
    assert.deepEqual([Object.keys(body.shots), body.pending], [['S01-01'], ['S01-02']]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
