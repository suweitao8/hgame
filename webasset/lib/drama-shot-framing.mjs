// WebAsset 漫剧单源景别规范与审计器（8 档电影标准景别体系）
// 统一供 drama-server.mjs（提示词/自动拆镜）、drama-event-plan.mjs（细节粒度联动）、
// drama-comic-check.mjs、drama-ops.mjs（audit / check-framing）使用，并与 white-model.py 对齐。

export const SHOT_FRAMING_SPECS = Object.freeze([
  Object.freeze({
    tier: 0,
    name: '大远景',
    code: 'EWS',
    bucket: 'establish',
    en: 'extreme wide establishing shot',
    framingCue: 'environment dominates frame, figures tiny in distance (<15% frame height)',
    frameHeightM: 12.0,
    defaultLensMm: 21,
    lensRangeMm: Object.freeze([18, 24]),
    lookAnchor: 'mid',
    lookRatio: 0.50,
    detailMode: 'environment',
  }),
  Object.freeze({
    tier: 1,
    name: '远景',
    code: 'LS',
    bucket: 'establish',
    en: 'wide establishing shot',
    framingCue: 'wide environment showing full figures and spatial layout (15%-35% frame height)',
    frameHeightM: 5.0,
    defaultLensMm: 24,
    lensRangeMm: Object.freeze([24, 28]),
    lookAnchor: 'mid',
    lookRatio: 0.50,
    detailMode: 'environment',
  }),
  Object.freeze({
    tier: 2,
    name: '全景',
    code: 'FS',
    bucket: 'establish',
    en: 'full body shot',
    framingCue: 'head-to-toe full body with headroom and floor contact (55%-80% frame height)',
    frameHeightM: 2.35,
    defaultLensMm: 32,
    lensRangeMm: Object.freeze([28, 35]),
    lookAnchor: 'pelvis',
    lookRatio: 0.52,
    detailMode: 'full',
  }),
  Object.freeze({
    tier: 3,
    name: '中全景',
    code: 'MLS',
    bucket: 'narrative',
    en: 'medium wide three-quarter shot',
    framingCue: 'framed from knees up showing posture, props and immediate surroundings',
    frameHeightM: 1.55,
    defaultLensMm: 35,
    lensRangeMm: Object.freeze([35, 40]),
    lookAnchor: 'abdomen',
    lookRatio: 0.63,
    detailMode: 'full',
  }),
  Object.freeze({
    tier: 4,
    name: '中景',
    code: 'MS',
    bucket: 'narrative',
    en: 'medium waist-up shot',
    framingCue: 'framed from waist up showing hand gestures and clear facial expression',
    frameHeightM: 1.05,
    defaultLensMm: 45,
    lensRangeMm: Object.freeze([40, 50]),
    lookAnchor: 'chest',
    lookRatio: 0.73,
    detailMode: 'full',
  }),
  Object.freeze({
    tier: 5,
    name: '近景',
    code: 'MCU',
    bucket: 'narrative',
    en: 'medium close-up chest-up shot',
    framingCue: 'framed from chest and shoulders up focusing on expression and gaze',
    frameHeightM: 0.68,
    defaultLensMm: 65,
    lensRangeMm: Object.freeze([50, 85]),
    lookAnchor: 'collar',
    lookRatio: 0.84,
    detailMode: 'upper',
  }),
  Object.freeze({
    tier: 6,
    name: '特写',
    code: 'CU',
    bucket: 'accent',
    en: 'close-up shot',
    framingCue: 'tight head-and-shoulders or single-prop close-up filling the frame',
    frameHeightM: 0.42,
    defaultLensMm: 85,
    lensRangeMm: Object.freeze([75, 105]),
    lookAnchor: 'eyes',
    lookRatio: 0.91,
    detailMode: 'close',
  }),
  Object.freeze({
    tier: 7,
    name: '大特写',
    code: 'ECU',
    bucket: 'accent',
    en: 'extreme close-up detail shot',
    framingCue: 'isolated single facial feature or tiny key detail filling the frame',
    frameHeightM: 0.22,
    defaultLensMm: 100,
    lensRangeMm: Object.freeze([85, 135]),
    lookAnchor: 'eyes',
    lookRatio: 0.93,
    detailMode: 'close',
  }),
]);

export const STANDARD_SHOT_TYPES = Object.freeze(SHOT_FRAMING_SPECS.map((s) => s.name));
export const SHOT_FRAMING_BY_NAME = Object.freeze(Object.fromEntries(SHOT_FRAMING_SPECS.map((s) => [s.name, s])));
export const SHOT_FRAMING_BY_CODE = Object.freeze(Object.fromEntries(SHOT_FRAMING_SPECS.map((s) => [s.code, s])));

// 兼容旧分镜或口语写法的归一化映射（仅用于提示词兜底与修正建议，审计仍要求写标准 8 档名）
export const SHOT_TYPE_ALIASES = Object.freeze({
  极远景: '大远景',
  远全景: '远景',
  大景: '远景',
  小全景: '中全景',
  七分身: '中全景',
  牛仔景: '中全景',
  中近景: '近景',
  近中景: '近景',
  极特写: '大特写',
  WIDE: '远景',
  FULL: '全景',
  MEDIUM: '中景',
  CLOSE: '特写',
  INSERT: '大特写',
});

export const SHOT_TYPE_EN = Object.freeze(
  Object.fromEntries(SHOT_FRAMING_SPECS.map((s) => [s.name, s.en])),
);

export function getShotFramingSpec(raw) {
  const key = String(raw || '').trim();
  if (!key) return null;
  if (SHOT_FRAMING_BY_NAME[key]) return SHOT_FRAMING_BY_NAME[key];
  const upper = key.toUpperCase();
  if (SHOT_FRAMING_BY_CODE[upper]) return SHOT_FRAMING_BY_CODE[upper];
  const alias = SHOT_TYPE_ALIASES[key] || SHOT_TYPE_ALIASES[upper];
  return alias ? SHOT_FRAMING_BY_NAME[alias] : null;
}

export function normalizeShotType(raw) {
  const spec = getShotFramingSpec(raw);
  return spec ? spec.name : '';
}

export function isStandardShotType(raw) {
  return Boolean(SHOT_FRAMING_BY_NAME[String(raw || '').trim()]);
}

export function shotTypeToEnglish(raw) {
  const spec = getShotFramingSpec(raw);
  if (spec) return `${spec.en}, ${spec.framingCue}`;
  return String(raw || '').trim();
}

export function shotTypeTier(raw) {
  const spec = getShotFramingSpec(raw);
  return spec ? spec.tier : -1;
}

// 从 visual 开头构图导语中提取显式声明的景别词。
// 注意区分纵深层次词（「前景/中景左侧/后景」）与真正的镜头景别声明。
const VISUAL_SHOT_TYPE_RE = /(大远景|大特写|中全景|中近景|近中景|小全景|远景|全景|中景|近景|特写)/gu;
const DEPTH_LAYER_AFTER_MS_RE = /^(?:左侧|右侧|左中|右中|中央|偏左|偏右|正中|里|内|处|是|呈|焦点|人物|主体|两|三|四|五|六|七)/u;
const COMPOUND_AMBIGUOUS_RE = /(近景特写|特写近景|全景中景|中景全景|远景全景)/u;

export function extractVisualShotTypes(visual) {
  const text = String(visual || '').trim();
  if (!text) return { declared: [], ambiguous: [] };
  // 景别声明约定出现在 visual 首个冒号或首个句号前的导语段
  const leadEnd = text.search(/[：:。]/u);
  const lead = (leadEnd >= 0 ? text.slice(0, Math.min(leadEnd, 60)) : text.slice(0, 48)).trim();
  const ambiguous = [];
  const ambMatch = lead.match(COMPOUND_AMBIGUOUS_RE);
  if (ambMatch) ambiguous.push(ambMatch[1]);

  const declared = [];
  for (const m of lead.matchAll(VISUAL_SHOT_TYPE_RE)) {
    const token = m[1];
    const after = lead.slice(m.index + token.length);
    const before = lead.slice(Math.max(0, m.index - 2), m.index);
    // 跳过「中景左侧…」等纵深层次词，以及「近景特写」中已被捕获的拆分词
    if (token === '中景' && (DEPTH_LAYER_AFTER_MS_RE.test(after) || /[前远后]$/u.test(before))) {
      continue;
    }
    if (!declared.includes(token)) declared.push(token);
  }
  return { declared, ambiguous };
}

// 景别与可见身体部位/细节的越界检测词表
const LOWER_BODY_FOR_MCU_RE = /(?:双手搭膝|扶膝|按膝|盘腿|盘坐|单膝|双膝|膝盖|双腿|腿部|迈步|跨步|鞋履|双脚|脚下|脚底|赤脚|跪地|直立台沿)/u;
const FULL_BODY_FOR_CU_RE = /(?:全身|双脚|脚下|脚底|双腿|膝盖|搭膝|扶膝|盘腿|盘坐|单膝|迈步|跨步|矗立|伫立|并肩站立|立于)/u;
const MICRO_DETAIL_FOR_EWS_RE = /(?:瞳孔|睫毛|泪珠|泪水|眉头微蹙|嘴唇抿紧|嘴角抽动|指尖微颤|指尖扣着|眼眶微热)/u;
const OTS_OR_REVERSE_RE = /(?:反打|过肩|OTS|对称机位)/iu;

function isShotReverseShotPair(prev, cur) {
  if (!prev || !cur || prev.sceneId !== cur.sceneId) return false;
  const prevSpeaker = String(prev.speaker || '').trim();
  const curSpeaker = String(cur.speaker || '').trim();
  if (prevSpeaker && curSpeaker && prevSpeaker !== curSpeaker && prev.audioType === 'dialogue' && cur.audioType === 'dialogue') {
    return true;
  }
  return OTS_OR_REVERSE_RE.test(String(cur.visual || '')) || OTS_OR_REVERSE_RE.test(String(prev.visual || ''));
}

/**
 * 审计单章分镜的景别规范性、一致性与节奏健康度。
 * @param {{ shots?: object[] }} storyboard
 */
export function auditShotFraming(storyboard) {
  const shots = Array.isArray(storyboard?.shots) ? storyboard.shots : [];
  const invalidShotTypes = [];
  const visualMismatches = [];
  const bodyRangeConflicts = [];
  const crowdCloseUps = [];
  const emptyCloseUps = [];
  const monotonousRuns = [];
  const cliffJumps = [];
  const povMismatches = [];
  const povAdvisories = [];

  const counts = Object.fromEntries(STANDARD_SHOT_TYPES.map((name) => [name, 0]));
  const buckets = { establish: 0, narrative: 0, accent: 0, unknown: 0 };
  const povStats = {
    narration: { total: 0, objectiveWide: 0, medium: 0, closeUp: 0 },
    dialogue: { total: 0, interactive: 0, wide: 0 },
  };

  let runStart = 0;
  for (let i = 0; i < shots.length; i += 1) {
    const shot = shots[i] || {};
    const shotId = String(shot.id || `#${i + 1}`);
    const rawType = String(shot.shotType || '').trim();
    const spec = getShotFramingSpec(rawType);
    const visual = String(shot.visual || '');
    const charCount = Array.isArray(shot.characterIds) ? shot.characterIds.length : 0;
    const propCount = Array.isArray(shot.propIds) ? shot.propIds.length : 0;

    // 1. 合法标准景别检查
    if (!isStandardShotType(rawType)) {
      invalidShotTypes.push({
        shotId,
        shotType: rawType || '(空)',
        suggested: spec ? spec.name : null,
      });
    }
    if (spec) {
      counts[spec.name] += 1;
      buckets[spec.bucket] += 1;
    } else {
      buckets.unknown += 1;
    }

    // 2. shotType 与 visual 导语声明的一致性
    const { declared, ambiguous } = extractVisualShotTypes(visual);
    if (ambiguous.length) {
      visualMismatches.push({
        shotId,
        shotType: rawType,
        visualDeclared: ambiguous,
        reason: `visual 含混合模糊景别词（${ambiguous.join('、')}）`,
      });
    } else if (spec && declared.length) {
      const normalizedDeclared = declared.map((d) => normalizeShotType(d) || d);
      if (!normalizedDeclared.includes(spec.name)) {
        visualMismatches.push({
          shotId,
          shotType: rawType,
          visualDeclared: declared,
          reason: `shotType=${rawType} 与 visual 导语景别（${declared.join('、')}）冲突`,
        });
      }
    }

    // 3. 景别与可见身体部位/细节粒度越界
    if (spec) {
      if (spec.tier === 5 && LOWER_BODY_FOR_MCU_RE.test(visual)) {
        const match = visual.match(LOWER_BODY_FOR_MCU_RE);
        bodyRangeConflicts.push({
          shotId,
          shotType: spec.name,
          token: match[0],
          reason: `近景（胸口以上）不应出现下肢/落地动作「${match[0]}」，请改为中景/中全景或删去下肢描写`,
        });
      } else if (spec.tier >= 6 && FULL_BODY_FOR_CU_RE.test(visual)) {
        const match = visual.match(FULL_BODY_FOR_CU_RE);
        bodyRangeConflicts.push({
          shotId,
          shotType: spec.name,
          token: match[0],
          reason: `${spec.name}不应描写全身或下肢体态「${match[0]}」`,
        });
      } else if (spec.tier === 0 && MICRO_DETAIL_FOR_EWS_RE.test(visual)) {
        const match = visual.match(MICRO_DETAIL_FOR_EWS_RE);
        bodyRangeConflicts.push({
          shotId,
          shotType: spec.name,
          token: match[0],
          reason: `大远景中人物仅占极小比例，不可见微表情/指尖细节「${match[0]}」`,
        });
      }
    }

    // 4. 多人同框错标特写 / 大特写
    if (spec && spec.tier >= 6 && charCount >= 3) {
      crowdCloseUps.push({
        shotId,
        shotType: spec.name,
        charCount,
        reason: `同框 ${charCount} 名角色不宜标为${spec.name}`,
      });
    }

    // 5. 纯空镜（无角色且无道具）错标近景/特写/大特写
    if (spec && spec.tier >= 5 && charCount === 0 && propCount === 0) {
      emptyCloseUps.push({
        shotId,
        shotType: spec.name,
        reason: `无角色且无绑定道具的空镜标注为${spec.name}`,
      });
    }

    // 5b. 视点—景别匹配（旁白偏向全景/远景等客观宽景，对话偏向中景/近景/特写交互景）
    const audioType = String(shot.audioType || '').trim();
    if (spec && audioType === 'narration') {
      povStats.narration.total += 1;
      if (spec.tier <= 3) povStats.narration.objectiveWide += 1;
      else if (spec.tier === 4) povStats.narration.medium += 1;
      else povStats.narration.closeUp += 1;
      if (spec.tier === 5) {
        povAdvisories.push({
          shotId,
          audioType,
          shotType: spec.name,
          reason: '旁白镜标为「近景」（偏主观肖像视角），请确认是否确需贴脸；客观解说优先用全景/远景/中全景',
        });
      }
    } else if (spec && audioType === 'dialogue') {
      povStats.dialogue.total += 1;
      if (spec.tier >= 4 && spec.tier <= 6) povStats.dialogue.interactive += 1;
      else if (spec.tier <= 2) povStats.dialogue.wide += 1;
      if (spec.tier <= 1) {
        povMismatches.push({
          shotId,
          audioType,
          shotType: spec.name,
          reason: `对话镜不宜使用「${spec.name}」，距离过远难以看清发言者神态与交互，建议改为中景/近景（建立首镜可用全景）`,
        });
      }
    }

    // 6. 同场连续同景别（排除正反打）与悬崖跳切
    if (i > 0) {
      const prev = shots[i - 1] || {};
      const sameScene = prev.sceneId && shot.sceneId && prev.sceneId === shot.sceneId;
      const prevSpec = getShotFramingSpec(prev.shotType);
      if (sameScene && spec && prevSpec) {
        const jump = Math.abs(spec.tier - prevSpec.tier);
        if (jump >= 5) {
          cliffJumps.push({
            from: prev.id,
            to: shotId,
            fromType: prevSpec.name,
            toType: spec.name,
            jump,
          });
        }
      }
      const continuesMonotonous = sameScene
        && spec && prevSpec && spec.name === prevSpec.name
        && !isShotReverseShotPair(prev, shot);
      if (!continuesMonotonous) {
        const runLen = i - runStart;
        if (runLen >= 3) {
          const first = shots[runStart];
          const firstSpec = getShotFramingSpec(first?.shotType);
          if (firstSpec) {
            monotonousRuns.push({
              sceneId: first.sceneId,
              shotType: firstSpec.name,
              shotIds: shots.slice(runStart, i).map((s) => s.id),
            });
          }
        }
        runStart = i;
      }
    }
  }
  // 收尾检查最后一段连续同景别
  if (shots.length - runStart >= 3) {
    const first = shots[runStart];
    const firstSpec = getShotFramingSpec(first?.shotType);
    if (firstSpec) {
      monotonousRuns.push({
        sceneId: first.sceneId,
        shotType: firstSpec.name,
        shotIds: shots.slice(runStart).map((s) => s.id),
      });
    }
  }

  const total = shots.length || 1;
  const ratios = {
    establish: Number((buckets.establish / total).toFixed(3)),
    narrative: Number((buckets.narrative / total).toFixed(3)),
    accent: Number((buckets.accent / total).toFixed(3)),
  };
  const narrationObjectiveRatio = povStats.narration.total
    ? Number((povStats.narration.objectiveWide / povStats.narration.total).toFixed(3))
    : null;
  const dialogueInteractiveRatio = povStats.dialogue.total
    ? Number((povStats.dialogue.interactive / povStats.dialogue.total).toFixed(3))
    : null;
  const narrationHeavy = povStats.narration.total / total >= 0.6;
  const establishMax = narrationHeavy ? 0.6 : 0.5;

  const balanceWarnings = [];
  if (shots.length >= 8) {
    if (ratios.establish > establishMax) {
      balanceWarnings.push(`建立/空间类景别占比偏高（${Math.round(ratios.establish * 100)}%，建议 <= ${Math.round(establishMax * 100)}%）`);
    }
    if (ratios.narrative < 0.35 && !narrationHeavy) {
      balanceWarnings.push(`叙事主力类景别（中全景/中景/近景）占比偏低（${Math.round(ratios.narrative * 100)}%，建议 45%–60%）`);
    }
    if (ratios.accent > 0.3) {
      balanceWarnings.push(`特写/大特写占比偏高（${Math.round(ratios.accent * 100)}%，建议 10%–20% 以保冲击力）`);
    }
  }
  const povBalanceWarnings = [];
  if (povStats.narration.total >= 5 && narrationObjectiveRatio < 0.55) {
    povBalanceWarnings.push(`旁白镜客观宽景（大远景/远景/全景/中全景）占比偏低（${Math.round(narrationObjectiveRatio * 100)}%，建议 >= 55% 以保持客观视角）`);
  }
  if (povStats.dialogue.total >= 4 && dialogueInteractiveRatio < 0.6) {
    povBalanceWarnings.push(`对话镜交互景（中景/近景/特写）占比偏低（${Math.round(dialogueInteractiveRatio * 100)}%，建议 >= 60% 以突出对话表演）`);
  }

  const issueCount = invalidShotTypes.length
    + visualMismatches.length
    + bodyRangeConflicts.length
    + crowdCloseUps.length
    + emptyCloseUps.length
    + monotonousRuns.length
    + povMismatches.length;

  return {
    totalShots: shots.length,
    issueCount,
    invalidShotTypes,
    visualMismatches,
    bodyRangeConflicts,
    crowdCloseUps,
    emptyCloseUps,
    monotonousRuns,
    povMismatches,
    povAdvisories,
    cliffJumps,
    pov: {
      narration: { ...povStats.narration, objectiveWideRatio: narrationObjectiveRatio },
      dialogue: { ...povStats.dialogue, interactiveRatio: dialogueInteractiveRatio },
      warnings: povBalanceWarnings,
    },
    distribution: { counts, buckets, ratios, balanceWarnings },
  };
}
