export const WHITE_MODEL_COLORS = [
  { id: 'blue', label: '蓝色', hex: '#2563eb', rgb: [0.145, 0.388, 0.922], family: 'blue' },
  { id: 'red', label: '红色', hex: '#dc2626', rgb: [0.863, 0.149, 0.149], family: 'red' },
  { id: 'orange', label: '橙色', hex: '#f97316', rgb: [0.976, 0.451, 0.086], family: 'orange' },
  { id: 'yellow', label: '亮黄色', hex: '#eab308', rgb: [0.918, 0.702, 0.031], family: 'yellow' },
  { id: 'green', label: '翠绿色', hex: '#16a34a', rgb: [0.086, 0.639, 0.290], family: 'green' },
  { id: 'cyan', label: '天青色', hex: '#22d3ee', rgb: [0.133, 0.827, 0.933], family: 'cyan' },
  { id: 'plum', label: '紫色', hex: '#9333ea', rgb: [0.576, 0.200, 0.918], family: 'purple' },
  { id: 'rose', label: '粉色', hex: '#ec4899', rgb: [0.925, 0.282, 0.600], family: 'pink' },
  { id: 'coral', label: '橘红色', hex: '#f04e37', rgb: [0.941, 0.306, 0.216], family: 'red' },
  { id: 'amber', label: '金黄色', hex: '#f59e0b', rgb: [0.961, 0.620, 0.043], family: 'yellow' },
  { id: 'teal', label: '青色', hex: '#06b6d4', rgb: [0.024, 0.714, 0.831], family: 'cyan' },
  { id: 'olive', label: '草绿色', hex: '#84cc16', rgb: [0.518, 0.800, 0.086], family: 'green' },
  { id: 'purple', label: '深紫色', hex: '#7e22ce', rgb: [0.494, 0.133, 0.808], family: 'purple' },
  { id: 'indigo', label: '靛蓝色', hex: '#4f46e5', rgb: [0.310, 0.275, 0.898], family: 'blue' },
  { id: 'crimson', label: '暗红色', hex: '#be123c', rgb: [0.745, 0.071, 0.235], family: 'red' },
];

// 白模场景本身为灰阶，角色与道具严禁使用银灰/灰/白/黑色，以免与场景混色失去区分意义。
export const FORBIDDEN_WHITE_MODEL_COLORS = new Set(['slate', 'gray', 'grey', 'silver', 'white', 'black']);

export function isForbiddenWhiteModelColor(raw) {
  return typeof raw === 'string' && FORBIDDEN_WHITE_MODEL_COLORS.has(raw.trim().toLowerCase());
}

export const WHITE_MODEL_COLOR_MAP = new Map(WHITE_MODEL_COLORS.map((c) => [c.id, c]));

export function resolveWhiteModelColorMeta(raw) {
  if (typeof raw !== 'string') return null;
  return WHITE_MODEL_COLOR_MAP.get(raw.trim().toLowerCase()) || null;
}

export function resolveWhiteModelColorLabel(raw) {
  const meta = resolveWhiteModelColorMeta(raw);
  if (meta) return meta.label;
  if (typeof raw === 'string' && raw.trim()) return raw.trim();
  if (Array.isArray(raw) && raw.length >= 3) return `RGB(${raw.slice(0, 3).join(',')})`;
  return '';
}

export function resolveWhiteModelColorFamily(raw) {
  const meta = resolveWhiteModelColorMeta(raw);
  if (meta) return meta.family;
  if (typeof raw === 'string' && raw.trim()) return raw.trim().toLowerCase();
  if (Array.isArray(raw) && raw.length >= 3) return raw.slice(0, 3).join(',');
  return '';
}

/** Check whether two or more bound items in the same shot share the same color family. */
export function findShotColorCollisions(items = []) {
  const byFamily = new Map();
  for (const item of items) {
    const family = resolveWhiteModelColorFamily(item?.color);
    if (!family) continue;
    if (!byFamily.has(family)) byFamily.set(family, []);
    byFamily.get(family).push(item);
  }
  const collisions = [];
  for (const [family, group] of byFamily.entries()) {
    if (group.length > 1) {
      collisions.push({
        family,
        items: group.map((g) => ({ id: g.id, name: g.name, color: g.color, label: resolveWhiteModelColorLabel(g.color) })),
      });
    }
  }
  return collisions;
}
