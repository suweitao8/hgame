export function designStage(file) {
  if (file.designStage === 'front') return 'selected';
  if (file.designStage === 'selected' && Number.isInteger(file.column)
      && file.column >= 1 && file.column <= 4) return 'selected';
  if (['casting', 'views'].includes(file.designStage)) return file.designStage;
  return 'gallery';
}

export function defaultDesign(available, saved) {
  if (['casting','selected','views'].includes(saved) || (saved === 'settings' && available.has(saved))) return saved;
  return ['settings','casting','selected','views'].find(key => available.has(key)) || 'casting';
}

// Presentation art never replaces production inputs in the asset manifest.
export function displayFiles(row) {
  const files = [...row.files, ...(row.production || [])];
  const front = row.display?.front;
  return front ? [front, ...files.filter(f => designStage(f) !== 'selected')] : files;
}
