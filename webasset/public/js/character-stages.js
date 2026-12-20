import { recall, remember } from './library-state.mjs';
const base = '/api/hgame/shared/';
const panel = document.querySelector('#stage-files');
const steps = [...document.querySelectorAll('[data-step]')];
const pathFor = (row, file) => base + (file.path || [row.type,row.id,file.name].join('/')).split('/').map(encodeURIComponent).join('/');
const stageByFormat = {mp4:'motion', webp:'bake', zip:'bake', glb:'rig', png:'design'};
export async function mergeLibrary(records) {
  const byId = new Map(records.map(r => [r.id, r]));
  const res = await fetch(base + 'index.json', {cache: 'no-cache'});
  if (!res.ok) return records;
  for (const row of await res.json()) {
    if (row.type !== 'character') continue;
    const id = row.characterId || row.id;
    const character = byId.get(id) || { id, name:row.name, readonly:true, assets:[], generatedAssets:[], models:{} };
    byId.set(id, character);
    character.packFiles ??= [];
    for (const f of [...row.files, ...(row.production || [])]) {
      const ext = f.name.split('.').pop().toLowerCase();
      const url = pathFor(row,f);
      character.packFiles.push({ ...f, url, ext, stage:f.stage || stageByFormat[ext] || 'delivery', version:f.version || row.id });
      if (f.avatar || (!character.avatarUrl && character.readonly && f.size)) character.avatarUrl = url;
    }
  }
  return [...byId.values()].sort((a,b) => Number(!!b.packFiles) - Number(!!a.packFiles));
}

export function showStep(character, step, showPane, showModel) {
  panel.querySelector('video')?.pause();
  panel.replaceChildren();
  remember('step.' + character.id, step);
  const versionKey = 'version.' + character.id + '.' + step;
  const files = character.packFiles || [];
  const hasDesign = character.assets?.length || character.generatedAssets?.length;
  const present = new Set(files.map(f => f.stage));
  if (hasDesign || !character.readonly) present.add('design');
  if (character.models?.high) present.add('high');
  if (character.models?.low) present.add('refine');
  for (const button of steps) {
    button.setAttribute('aria-pressed', String(step === button.dataset.step));
    button.classList.toggle('populated', present.has(button.dataset.step));
  }
  const tabs = document.querySelector('#design-tabs');
  tabs.hidden = step !== 'design' || character.readonly;
  const options = [];
  if (step === 'design' && !character.readonly) {
    options.push(['参考图', () => showPane('gallery')], ['角色资料', () => showPane('settings')]);
  }
  if (step === 'high' && character.models?.high) options.push(['原始高模', () => showModel('high')]);
  if (step === 'refine' && character.models?.low) options.push(['低模', () => showModel('low')], ['UV', () => showModel('uv')]);
  const priority = f => {
    if (step === 'motion' && f.ext === 'mp4') return 0;
    if (step === 'bake' && f.version.startsWith('旧版')) return 3;
    if (f.ext === 'zip') return 2;
    return 1;
  };
  const staged = files.filter(f => f.stage === step).sort((a,b) => priority(a) - priority(b));
  for (const f of staged) {
    const label = f.version + ' · ' + f.name;
    options.push([label, () => {
      if (f.ext === 'glb') return showModel('low', f);
      showPane('files');
      const content = document.createElement('div');
      content.className = 'stage-media';
      if (['png','webp','jpg','jpeg'].includes(f.ext)) {
        const img = new Image();
        img.alt = f.name;
        img.src = f.url;
        img.onclick = () => content.classList.toggle('native-size');
        content.append(img);
      } else if (f.ext === 'mp4') {
        const video = document.createElement('video');
        video.src = f.url;
        video.controls = true;
        video.loop = true;
        video.playsInline = true;
        video.preload = 'metadata';
        const poster = staged.find(x => x.name === f.name.replace(/\.mp4$/i, '.png'));
        if (poster) video.poster = poster.url;
        content.append(video);
      } else {
        const link = document.createElement('a');
        link.textContent = f.name;
        link.download = f.name;
        link.href = f.url;
        content.append(link);
      }
      panel.append(content);
    }]);
  }
  const picker = document.querySelector('#stage-version');
  picker.replaceChildren(...options.map(([name],i) => new Option(name,String(i))));
  picker.hidden = options.length < 2 || (step === 'design' && !staged.length);
  tabs.hidden ||= staged.length > 0;
  const saved = recall(versionKey);
  const index = options.findIndex(([name]) => name === saved);
  if (index >= 0) picker.selectedIndex = index;
  picker.onchange = () => {
    remember(versionKey, options[picker.selectedIndex]?.[0]);
    panel.querySelector('video')?.pause();
    panel.replaceChildren();
    options[picker.selectedIndex]?.[1]();
  };
  if (options.length) picker.onchange();
  else {
    showPane('files');
    panel.textContent = step === 'delivery' ? '暂无实机交付记录' : '暂无阶段产物';
  }
}
