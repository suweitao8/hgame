// Resolve production models once. Catalog entries are fallbacks, not extra versions.
export function stageModels(catalog, files) {
  const models = {...catalog};
  for (const [stage, slot] of [['high','high'], ['refine','low']]) {
    const candidates = files.filter(f => f.stage === stage && f.ext === 'glb' && !f.continuation);
    const model = candidates.find(f => f.primary) || candidates[0];
    if (model) models[slot] = model;
  }
  return models;
}

// Older catalog characters store the clip inside the low model.
export function embeddedMotion(models, files) {
  if (files.some(f => f.stage === 'low' && f.ext === 'glb')) return null;
  if (files.some(f => f.stage === 'motion') || models?.low?.stage === 'refine') return null;
  return models?.low || null;
}

export function productionStep(stage) {
  if (stage === 'inspection') return 'low';
  if (stage === 'weights' || stage === 'skeleton') return 'binding';
  return stage;
}

export function previewFiles(files) {
  const action = files.find(f => f.stage === 'motion' && f.ext === 'glb' && f.actionModel);
  return files.map(f => {
    const stage = productionStep(f.stage);
    return stage === f.stage ? f : {...f, stage};
  }).filter(f => {
    if (f.continuation) return false;
    if (['topology','uv','texture','low','binding','deform'].includes(f.stage))
      return ['glb','webp','png','jpg','jpeg'].includes(f.ext);
    if (f.stage === 'motion' || f.stage === 'rig') return action ? f === action : f.ext === 'glb';
    return f.stage === 'design' && ['webp','png','jpg','jpeg'].includes(f.ext);
  });
}

// Evidence stays in the pack. Only usable assets get a viewer tab.
export function deliverySteps(row, files) {
  const stages = [];
  if (row.projectProfile || row.assets?.length || row.generatedAssets?.length ||
      files.some(f => f.stage === 'design')) stages.push('design');
  if (row.models?.high) stages.push('high');
  if (row.models?.low) stages.push('refine');
  if (row.gameLowUrl || files.some(f => f.stage === 'low' && f.ext === 'glb')) stages.push('low');
  if (embeddedMotion(row.models, files) || files.some(f => f.stage === 'motion' && f.ext === 'glb'))
    stages.push('motion');
  return stages;
}

export function resolveStep(saved, stages) {
  let key = productionStep(saved);
  if (['topology','uv','texture'].includes(key)) key = 'low';
  if (['binding','deform','bake','delivery','rig'].includes(key)) key = 'motion';
  if (stages.includes(key)) return key;
  return key && key !== 'design' ? stages.at(-1) : stages[0];
}

export function classify(rows, categories) {
  return rows.map(row => ({
    ...row,
    category: categories[row.id] || row.category || row.keywords?.find(k => k.startsWith('项目:'))?.slice(3) || '未分类',
  }));
}

export function counts(rows) {
  const totals = new Map();
  for (const {category} of rows) totals.set(category, (totals.get(category) || 0) + 1);
  return totals;
}

// Legacy shared entries predate explicit custom and role fields.
const customMobs = new Set(['mob-brass', 'inkhair', 'exam']);

export function characterLabel(row) {
  const mob = customMobs.has(row.kaisenId || row.projectProfile?.id);
  if (!mob && !row.custom && !row.projectProfile?.custom) return '';
  const role = row.role || row.projectProfile?.role || (mob ? '小兵' : '');
  return role ? '自定义 · ' + role : '自定义角色';
}

export function matching(rows, category, input) {
  const terms = input.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const regular = [], custom = [];
  for (const row of rows) {
    if (category && row.category !== category) continue;
    const label = characterLabel(row);
    if (terms.length) {
      const fields = [row.id, row.name, row.category, ...row.keywords || [], ...row.aliases || []];
      if (label) fields.push('自定义角色', label.replace(' · ', ''));
      const values = fields.map(value => String(value ?? '').toLocaleLowerCase());
      if (!terms.every(term => values.some(field => field.includes(term)))) continue;
    }
    (label ? custom : regular).push(row);
  }
  return regular.concat(custom);
}

export function sceneProject(row, categories) {
  return categories['scene:' + row.id] || categories['project:' + row.project] || row.project || '未分类';
}

// Checks must refer to the current version's files, not a prior pack.
export function checkedSteps(row) {
  return Object.entries(row.checks || {}).filter(([stage, records]) =>
    Array.isArray(records) && records.length && row.files.some(f=>f.stage===stage) &&
    records.every(({name,sha256})=>/^[0-9a-f]{64}$/.test(sha256) &&
      row.files.some(f=>f.name===name && f.sha256===sha256)) &&
    row.files.filter(f=>f.stage===stage).every(f=>records.some(r=>r.name===f.name && r.sha256===f.sha256))
  ).map(([stage])=>stage);
}
