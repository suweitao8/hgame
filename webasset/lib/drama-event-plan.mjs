// 分镜规划审计：一次性事件（滑坡、白光吞没、闭眼、踹门……）只能分配给一个镜头，相邻镜头只呈现它发生前/后的状态。
// 这里只是词表启发式，产出「待人工复核」的候选，不改分镜、不阻断出片。
// 词表只收「动作/事件」词，不收会跨镜延续的名词（如「白光」「裂隙」本身），否则事后镜头会被误报。

// [事件类别, 词表]
export const EVENT_TERMS = Object.freeze([
  ['collapse', /滑坡|崩塌|塌方|坍塌|崩开|滑落|滚落|坠落|碎裂/u],
  ['engulf', /吞没|吞了|吞下|卷进|卷入/u],
  ['light-on', /微光[^，。；]{0,10}亮起|光[辉芒][^，。；]{0,8}亮起/u],
  ['eyes-close', /闭眼|闭上了眼|闭上眼|合上眼|合上的双眼|眼皮[^，。；]{0,8}合|双眼[^，。；]{0,6}合/u],
  ['eyes-open', /睁眼|睁开|睁了眼/u],
  ['sit-up', /坐起|弹坐|起身/u],
  ['door-burst', /踹开|踹斜|撞开|砸碎|砸开/u],
  ['appear', /现身|降临|降入|浮现/u],
  ['vanish', /消失|淡出/u],
  ['fall-back', /倒回|倒下|倒地/u],
  ['cough', /咳嗽|咳着/u],
  ['wake', /醒来|苏醒|醒了/u],
]);

// 事件声：只该出现在事件所在的那一镜，不能跟着整场音效复制到每一镜。
export const EVENT_SFX = /急刹|刹车|崩塌|砸|碎裂|爆炸|爆鸣|闪爆|轰鸣|踹|出鞘|落地|心跳停止|倒流|断裂|撞击|坠/u;

// 起始状态里出现这些「过程/时序」词，说明 visual 写成了正在发生的事件而不是首帧状态。
const PROCESS_MARKER = /正在|已开始|骤然|瞬间|猛然|猛地|突然|随后|最后|渐渐|缓缓|逐渐|已完全|已然/u;

const fieldText = (shot, field) => String(shot?.[field] ?? '');

function eventKeys(text) {
  const keys = new Set();
  if (!text) return keys;
  for (const [key, re] of EVENT_TERMS) if (re.test(text)) keys.add(key);
  return keys;
}

// 相邻两镜（同一场）演了同一个事件。
// - replay：前一镜的起始状态/动作里有这个事件，后一镜的起始状态或动作里又有（首帧就在演、下一镜再演一次）；
// - after-end：前一镜的 endVisual 里事件已经完成，后一镜只准在 visual 里承接这个结果，动作里再有就是重演。
function findRepeats(shots) {
  const rows = [];
  for (let index = 1; index < shots.length; index += 1) {
    const prev = shots[index - 1];
    const cur = shots[index];
    if (!prev || !cur || prev.sceneId !== cur.sceneId) continue;
    const prevActive = eventKeys(`${fieldText(prev, 'visual')}\n${fieldText(prev, 'motionAction')}`);
    const prevEnd = eventKeys(fieldText(prev, 'endVisual'));
    const curStart = eventKeys(fieldText(cur, 'visual'));
    const curActive = eventKeys(`${fieldText(cur, 'motionAction')}\n${fieldText(cur, 'endVisual')}`);
    for (const key of new Set([...prevActive, ...prevEnd])) {
      const ended = prevEnd.has(key);
      if (ended && curActive.has(key)) rows.push({ from: prev.id, to: cur.id, key, where: 'after-end' });
      else if (!ended && (curStart.has(key) || curActive.has(key))) rows.push({ from: prev.id, to: cur.id, key, where: 'replay' });
    }
  }
  return rows;
}

function findEventSfx(shots) {
  const rows = [];
  for (let index = 1; index < shots.length; index += 1) {
    const prev = shots[index - 1];
    const cur = shots[index];
    if (!prev || !cur || prev.sceneId !== cur.sceneId) continue;
    const sfx = fieldText(cur, 'sfx').trim();
    if (sfx && sfx === fieldText(prev, 'sfx').trim() && EVENT_SFX.test(sfx)) {
      rows.push({ from: prev.id, to: cur.id, sfx });
    }
  }
  return rows;
}

function findStartEvents(shots) {
  const rows = [];
  for (const shot of shots) {
    const visual = fieldText(shot, 'visual');
    const keys = eventKeys(visual);
    if (keys.size && PROCESS_MARKER.test(visual)) rows.push({ shotId: shot.id, keys: [...keys] });
  }
  return rows;
}

export function auditEventPlan(storyboard) {
  const shots = Array.isArray(storyboard?.shots) ? storyboard.shots : [];
  const repeats = findRepeats(shots);
  const eventSfx = findEventSfx(shots);
  const startEvents = findStartEvents(shots);
  return {
    repeats,
    eventSfx,
    startEvents,
    // 复核项：重演与事件声复制需要人看；起始状态写法只是提示。
    needsReview: repeats.length + eventSfx.length,
  };
}
