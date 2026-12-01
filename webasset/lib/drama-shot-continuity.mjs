import { groupDramaShotsByScene } from '../public/js/hgame-drama-scene-state.mjs';

const SIDES = new Set(['a', 'b', 'on']);
const DIRECTIONS = { left: '向画面左', right: '向画面右', away: '向画面深处', toward: '朝镜头方向', still: '原地静止' };
const MOTIONS = new Set(Object.keys(DIRECTIONS));
const OPPOSITE = { left: 'right', right: 'left', away: 'toward', toward: 'away' };
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function checkRun(run, addIssue) {
  const { plan, shots } = run;
  const first = shots[0].id;
  const list = Array.isArray(plan.shots) ? plan.shots : [];
  if (!['axis', 'layout', 'sideA', 'sideB', 'lighting'].every((key) => hasText(plan[key])) || plan.sideA === plan.sideB) {
    addIssue('RUN_BLOCKING', first, first, '场次须明确空间、轴线、两侧机位和光照基准');
  }
  if (!shots.some((shot) => shot.id === plan.anchorShotId)) {
    addIssue('RUN_ANCHOR', first, first, '基准镜必须属于同一段连续场景');
  }
  if (list.length !== shots.length || list.some((item, index) => item?.id !== shots[index].id)) {
    addIssue('RUN_SHOTS', first, first, '镜头计划必须覆盖本段全部镜头并按剪辑顺序排列');
    return;
  }

  let previousSide;
  const lastTravel = new Map();
  for (const [index, current] of list.entries()) {
    const previous = list[index - 1];
    if (!SIDES.has(current.side)) addIssue('SHOT_SIDE', current.id, current.id, '机位必须标记为 A 侧、B 侧或轴上');
    if (!hasText(current.framing)) addIssue('SHOT_FRAMING', current.id, current.id, '须描述机位、主体朝向和可见地标');
    if (previous && !hasText(current.match)) addIssue('CUT_MATCH', previous.id, current.id, '须填写上一镜收尾与本镜起幅共用的接点');
    for (const key of ['reestablish', 'lightChange']) {
      if (current[key] !== undefined && !hasText(current[key])) addIssue('SHOT_NOTE', current.id, current.id, `${key} 须写明画面内发生的变化`);
    }
    if (current.lightChangeAt !== undefined && (!hasText(current.lightChange) || !['cut', 'shot'].includes(current.lightChangeAt))) {
      addIssue('SHOT_NOTE', current.id, current.id, '光线变化时点须标为 cut 或 shot');
    }

    if (current.side === 'a' || current.side === 'b') {
      if (previousSide && previousSide.side !== current.side && !hasText(current.reestablish)) {
        addIssue('AXIS_CROSSING', previousSide.id, current.id, '机位切到轴线另一侧，须先在画面内重新建立空间方向');
      }
      previousSide = current;
    }
    if (current.exitSide !== undefined) {
      if (!SIDES.has(current.exitSide) || current.exitSide === current.side || !hasText(current.reestablish)) {
        addIssue('EXIT_SIDE', current.id, current.id, '镜内换边须标记不同的结束机位，并说明如何在画面内过轴');
      } else if (current.exitSide !== 'on') {
        previousSide = { id: current.id, side: current.exitSide };
      }
    }

    const motion = current.motion;
    if (hasText(current.reestablish)) lastTravel.clear();
    if (motion === undefined) continue;
    if (!isRecord(motion) || !hasText(motion.subject) || !MOTIONS.has(motion.in) || !MOTIONS.has(motion.out)
      || (motion.turn !== undefined && !hasText(motion.turn))) {
      addIssue('SHOT_MOTION', current.id, current.id, '运动须标记主体和入镜、出镜方向，转向须写明可见动作');
      continue;
    }
    const last = lastTravel.get(motion.subject);
    const entering = motion.in === 'still' ? motion.out : motion.in;
    if (last && OPPOSITE[last.direction] === entering && !(motion.in === 'still' && hasText(motion.turn))) {
      addIssue('DIRECTION_AT_CUT', last.id, current.id, '同一主体在切点反向，须交代运动方向变化');
    }
    if (OPPOSITE[motion.in] === motion.out && !hasText(motion.turn)) {
      addIssue('DIRECTION_WITHIN_SHOT', current.id, current.id, '同一主体镜内反向，须拍清实际转向动作');
    }
    const exiting = motion.out === 'still' ? motion.in : motion.out;
    if (exiting !== 'still') lastTravel.set(motion.subject, { id: current.id, direction: exiting });
  }
}

export function auditShotContinuity(storyboard, scenes = [], { requirePlans = false } = {}) {
  const issues = [];
  const addIssue = (code, from, to, message) => issues.push({ code, from, to, message });
  const plans = new Map();
  const input = storyboard?.continuityRuns;
  if (requirePlans || input?.length) {
    const ids = new Set();
    for (const { id } of storyboard?.shots || []) {
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(id) || ids.has(id)) {
        addIssue('SHOT_ID', id || '', id || '', '已规划章节的镜号须有效且唯一');
      }
      ids.add(id);
    }
  }
  if (input !== undefined && !Array.isArray(input)) addIssue('RUN_FORMAT', '', '', 'continuityRuns 必须是数组');
  for (const plan of Array.isArray(input) ? input : []) {
    const id = plan?.firstShotId;
    if (!hasText(id) || plans.has(id)) {
      addIssue('RUN_ID', id || '', id || '', '连续场首镜 ID 缺失或重复');
      continue;
    }
    plans.set(id, plan);
  }
  const runs = groupDramaShotsByScene(storyboard, scenes).map((group) => {
    const firstShotId = group.shots[0].id;
    const plan = plans.get(firstShotId);
    plans.delete(firstShotId);
    const run = { ...group, firstShotId, plan };
    if (plan) checkRun(run, addIssue);
    else if (requirePlans) addIssue('RUN_UNPLANNED', firstShotId, firstShotId, '连续场缺少机位与光照计划');
    return run;
  });
  for (const id of plans.keys()) addIssue('RUN_NOT_FOUND', id, id, '计划首镜不是当前连续场的起点');
  return { runs, issues };
}

export function sceneGenerationOrder(run) {
  if (!run.plan) return run.shots;
  const anchor = run.shots.find((shot) => shot.id === run.plan.anchorShotId);
  return [anchor, ...run.shots.filter((shot) => shot !== anchor)];
}

export function shotContinuityText(run, shotId, stage) {
  if (!run?.plan) return '';
  const { plan, state } = run;
  const index = plan.shots.findIndex((shot) => shot.id === shotId);
  const shot = plan.shots[index];
  if (!shot) return '';
  const video = stage === 'video';
  const next = plan.shots[index + 1];
  const sideText = (side) => side === 'on' ? '位于轴线上' : side === 'a' ? plan.sideA : plan.sideB;
  const lighting = [...new Set([state?.lighting, plan.lighting].filter(hasText))].join('。');
  const motion = shot.motion;
  return [
    `空间连续性：${plan.layout}。轴线：${plan.axis}。机位：${sideText(shot.side)}，${shot.framing}`,
    `全场光照基准：${lighting}`,
    shot.match && `起幅接点：${shot.match}`,
    video && next?.match && `收尾接点：${next.match}`,
    motion && `主体${motion.subject}开场状态：${DIRECTIONS[motion.in]}`,
    video && motion && `主体${motion.subject}收尾状态：${DIRECTIONS[motion.out]}`,
    video && motion?.turn && `画面内完整展示转向：${motion.turn}`,
    shot.reestablish && (!shot.exitSide || video) && `重新建立空间：${shot.reestablish}`,
    video && shot.exitSide && `收尾机位：${sideText(shot.exitSide)}`,
    shot.lightChange && (video || shot.lightChangeAt !== 'shot') && `剧情光线变化：${shot.lightChange}`,
  ].filter(Boolean).join('。');
}

export function videoContinuityOptions(run, shotId) {
  const shot = run?.plan?.shots.find((item) => item.id === shotId);
  return {
    continuity: shotContinuityText(run, shotId, 'video'),
    allowReorientation: Boolean(shot?.motion?.turn),
    allowAxisChange: Boolean(shot?.exitSide),
  };
}
