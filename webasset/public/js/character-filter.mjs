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
  if (files.some(f => f.stage === 'motion') || models?.low?.stage === 'refine') return null;
  return models?.low || null;
}

export function previewFiles(files) {
  const action = files.find(f => f.stage === 'motion' && f.ext === 'glb' && f.actionModel && f.playback);
  const sequences = files.some(f => f.stage === 'bake' && f.sequenceUrl && !f.continuation);
  return files.filter(f => {
    if (f.continuation) return false;
    if (f.stage === 'motion' || f.stage === 'rig') return action ? f === action : f.ext === 'glb';
    if (f.stage === 'bake' && sequences) return !!f.sequenceUrl;
    return ['design','bake'].includes(f.stage) && ['webp','png','jpg','jpeg'].includes(f.ext);
  });
}

export function classify(rows, categories) {
  return rows.map(row => ({
    ...row,
    category: categories[row.id] || row.category || '未分类',
  }));
}

export function counts(rows) {
  const totals = new Map();
  for (const {category} of rows) totals.set(category, (totals.get(category) || 0) + 1);
  return totals;
}

export function matching(rows, category, input) {
  const query = input.trim().toLocaleLowerCase();
  return rows.filter(row => (!category || row.category === category) &&
    (!query || [row.id, row.name, row.category, ...row.keywords || [], ...row.aliases || []]
      .some(text => String(text).toLocaleLowerCase().includes(query))));
}

export function sceneProject(row, categories) {
  return categories['scene:' + row.id] || categories['project:' + row.project] || row.project || '未分类';
}
