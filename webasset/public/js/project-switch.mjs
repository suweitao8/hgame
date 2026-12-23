const studios = new Map([
  ['咒术回战', '4174'],
  ['RiderZIO', '4188'],
]);

export function studioLink(project, hash) {
  const port = studios.get(project);
  if (!port) return null;
  // Asset IDs and game page IDs belong to one project only.
  const tab = hash.slice(1).split('/')[0];
  const route = tab === 'studio' ? 'studio/arcade'
    : ['characters', 'scenes', 'audio', 'music'].includes(tab) ? tab : 'characters';
  return 'http://127.0.0.1:' + port + '/#' + route;
}

export function mountProjectSwitch(label, project) {
  if (studios.size < 2 || studios.get(project) !== location.port) return;
  const select = document.createElement('select');
  select.id = label.id;
  select.setAttribute('aria-label', '切换项目');
  for (const name of studios.keys()) {
    select.add(new Option(name, name, name === project, name === project));
  }
  select.addEventListener('change', () => {
    const target = studioLink(select.value, location.hash);
    if (target && select.value !== project) location.assign(target);
  });
  // History traversal may restore a form value from the page we left.
  window.addEventListener('pageshow', () => { select.value = project; });
  label.replaceWith(select);
}
