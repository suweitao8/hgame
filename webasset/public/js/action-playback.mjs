// Match names by action ID without requiring sequence data or reordering GLB clips.
export function clipLabels(clips, definitions = [], actions = []) {
  const names = new Map(actions.map(a => [a.id, a.label]));
  return clips.map((clip,i) => {
    const id = definitions[i]?.extras?.clip || clip.name;
    const raw = names.get(id) || ({idle:'待机',run:'前跑'})[id] || clip.name || '';
    const name = raw.split(/[·|｜]|共\s*\d+\s*张|\d+\s*fps/i)[0].trim();
    return Array.from(name || '动作' + (i+1)).slice(0,5).join('');
  });
}
