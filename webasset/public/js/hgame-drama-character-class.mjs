/**
 * 漫剧角色分类（纯函数，前端侧栏与测试共用）。
 *
 * - human    人类：默认；人形个体角色（含人形出镜的妖族，如海龙王、蛇妖女修）。
 * - creature 妖兽：非人生物——任一造型使用非人形视图版式，或定位/名称含妖兽、机关、傀儡等字样
 *            （木石机关傀儡与妖兽同等对待）。
 * - ensemble 群像：背景板群体——任一造型使用群像四列图，或定位含「群像」。
 *
 * 列表排序：人类 → 妖兽 → 群像；同类内保持调用方原有次序。
 */

export const CHARACTER_CATEGORIES = Object.freeze(['human', 'creature', 'ensemble']);

export const CHARACTER_CATEGORY_LABELS = Object.freeze({
  human: '人类',
  creature: '妖兽',
  ensemble: '群像',
});

// 与 webasset/lib/drama-character-views.mjs 注册表的条目 id 对应（浏览器端不能直接 import lib，测试负责钉住一致）。
const CREATURE_VIEW_IDS = new Set(['character-quadruped-grid', 'character-bipedal-tail', 'character-flying-monster']);
const ENSEMBLE_VIEW_IDS = new Set(['character-ensemble-columns']);
const CREATURE_TEXT = /妖兽|魔兽|灵兽|怪兽|异兽|机关|傀儡|造物/;
const ENSEMBLE_TEXT = /群像/;

/** 返回 'human' | 'creature' | 'ensemble'。 */
export function characterCategory(ch) {
  if (!ch) return 'human';
  const text = `${ch.name || ''} ${ch.role || ''}`;
  const viewIds = (Array.isArray(ch.variants) ? ch.variants : [])
    .map((variant) => String(variant?.viewLayout || '').trim().toLowerCase());
  if (viewIds.some((id) => ENSEMBLE_VIEW_IDS.has(id)) || ENSEMBLE_TEXT.test(text)) return 'ensemble';
  if (viewIds.some((id) => CREATURE_VIEW_IDS.has(id)) || CREATURE_TEXT.test(text)) return 'creature';
  return 'human';
}

export function characterCategoryRank(ch) {
  return CHARACTER_CATEGORIES.indexOf(characterCategory(ch));
}

/** 列表标签文案：人类 / 妖兽 / 群像。 */
export function characterCategoryLabel(ch) {
  return CHARACTER_CATEGORY_LABELS[characterCategory(ch)];
}

/** 排序：人类 → 妖兽 → 群像；同类内按出场章数降序。 */
export function compareCharactersByCategory(a, b) {
  return (characterCategoryRank(a) - characterCategoryRank(b)) || ((b.appearances || 0) - (a.appearances || 0));
}

/** 章内排序：人类 → 妖兽 → 群像；同类内已进分镜者靠前，再按出场章数降序。 */
export function compareChapterCharacters(a, b, isStoryboard) {
  return (characterCategoryRank(a) - characterCategoryRank(b))
    || (Number(isStoryboard(b)) - Number(isStoryboard(a)))
    || ((b.appearances || 0) - (a.appearances || 0));
}
