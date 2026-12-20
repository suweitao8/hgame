export function designStage(file) {
  if (file.designStage === 'selected' && Number.isInteger(file.column)
      && file.column >= 1 && file.column <= 4) return 'selected';
  if (['casting', 'views'].includes(file.designStage)) return file.designStage;
  return 'gallery';
}

export function defaultDesign(available, saved) {
  if (['casting','selected','views'].includes(saved) || available.has(saved)) return saved;
  return ['casting','selected','views','gallery'].find(key => available.has(key)) || 'casting';
}
