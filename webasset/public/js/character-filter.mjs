// Keep review media archived, but never offer it in the skeletal viewer.
export function previewFiles(files) {
  return files.filter(f => !['rig', 'motion'].includes(f.stage) || f.ext === 'glb');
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
