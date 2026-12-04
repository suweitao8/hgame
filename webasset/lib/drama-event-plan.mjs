// 分镜规划审计：一次性事件（滑坡、白光吞没、闭眼、踹门……）只能分配给一个镜头，相邻镜头只呈现它发生前/后的状态。
// 这里只是词表启发式，产出「待人工复核」的候选，不改分镜、不阻断出片。
// 词表只收「动作/事件」词，不收会跨镜延续的名词（如「白光」「裂隙」本身），否则事后镜头会被误报。
import { getShotFramingSpec } from './drama-shot-framing.mjs';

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

// 画面描述粒度：有人物的镜头，visual 里体态、肢体、头部与视线、表情四类缺一不可。composeShotPrompt 把 visual 原样拼进首帧提示词，
// 写笼统了出图就只能靠模型自己脑补姿势和神态（用户 2026-12-02 指出）。只查「整段里一类词都没有」，不评判写得好不好。
// 四类对妖兽同样适用（盘绕 / 爪翅信子 / 双头朝向 / 竖瞳獠牙）。
export const VISUAL_DETAIL_TERMS = Object.freeze([
  // 「强撑神智」是精神状态不是体态；「推向」是运镜不是手。
  ['pose', /站|坐|卧|躺|蹲|跪|趴|伏|倚|蜷|缩|肩|盘|匍匐|翱翔|飞掠|俯冲|悬|游动|爬|奔|俯身|仰面|弯腰|伫立|直立|(?<![强硬])撑|探身|转身|背对|侧身|弓身|起身|单膝|抱膝|偎|拱|鞠躬|作揖|叉腰|抱胸|抱臂|垂手|拱手/u],
  ['hands', /手|臂|掌|拳|指|腕|肘|爪|翅|翼|尾巴|尾羽|尾鳍|长尾|蛇尾|尾尖|犄角|尖角|兽角|信子|吐信|抱|捧|握|扶|攥|托|递|按|搭|捏|拧|拽|举|挥|摩挲|搓|揉/u],
  // 「看见/看到」多半是在交代画面里有什么，不算角色的视线。
  ['gaze', /眼|目|视|望|看(?!见|到)|盯|瞥|眸|张望|环顾|俯瞰|端详|打量|对视|相视|扫视|低(?:着)?头|抬(?:着)?头|侧(?:着)?头|仰(?:着)?头|垂(?:着)?头|转(?:着|过)?头|回(?:着|过)?头|偏(?:着)?头|歪(?:着)?头|点头|摇头|俯首|昂首|面向|朝向|面朝|背对/u],
  ['face', /眉|皱|嘴|唇|下巴|下颌|脸颊|面颊|眯|瞪|睁|闭眼|闭着眼|合眼|合着眼|眨|泪|眼眶|眼角|瞳|张口|张嘴|闭嘴|噙|呜咽|抽泣|哽咽|啜泣|咬|舔|嘟|瘪|撇|努|抿|表情|神情|神色|神态|面色|脸色|面容|笑|愣|惊|慌|怒|颤|抖|汗|苍白|紧绷|松弛|喘|哭|泣|愁|忧|惧|怕|安详|慈|凶|狠|严峻|严肃|疲惫|倦|释然|涨红|铁青|煞白|冷淡|冷漠|冷冷|冷峻|出神|发怔|怔|呆|木然|漠然|茫然|狰狞|狞|凌厉|阴沉|嘶鸣|低吼|咆哮|怒吼|吼叫|长啸|嘶吼|獠牙|背对|背影|侧脸|剪影/u],
]);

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

// 人物镜的画面描述缺了哪几类细节。
// 按景别联动豁免：特写/大特写的体态多半在画外，不查 pose；大远景/远景中人物很小，不查 hands/face；空镜不查。
function findThinVisuals(shots) {
  const rows = [];
  for (const shot of shots) {
    if (!shot || !Array.isArray(shot.characterIds) || !shot.characterIds.length) continue;
    const visual = fieldText(shot, 'visual');
    const spec = getShotFramingSpec(shot.shotType);
    const closeUp = spec?.detailMode === 'close' || /特写/u.test(String(shot.shotType || '')) || /特写/u.test(visual);
    const wideEnv = spec?.detailMode === 'environment';
    const missing = VISUAL_DETAIL_TERMS
      .filter(([key]) => !(closeUp && key === 'pose'))
      .filter(([key]) => !(wideEnv && (key === 'hands' || key === 'face')))
      .filter(([, re]) => !re.test(visual))
      .map(([key]) => key);
    if (missing.length) rows.push({ shotId: shot.id, missing, chars: visual.replace(/\s+/gu, '').length });
  }
  return rows;
}

export function auditEventPlan(storyboard) {
  const shots = Array.isArray(storyboard?.shots) ? storyboard.shots : [];
  const repeats = findRepeats(shots);
  const eventSfx = findEventSfx(shots);
  const startEvents = findStartEvents(shots);
  const thinVisuals = findThinVisuals(shots);
  return {
    repeats,
    eventSfx,
    startEvents,
    thinVisuals,
    // 复核项：重演与事件声复制需要人看；起始状态写法与画面描述粒度只是提示。
    needsReview: repeats.length + eventSfx.length,
  };
}
