import { sharedReady } from './projects.js';
import { previewFiles } from './character-filter.mjs';
import { createPlayback } from './action-playback.mjs';
import { showSequence } from './sequence-player.js';
import { designStage, defaultDesign } from './design-flow.mjs';
import { recall, remember } from './library-state.mjs';
let stopSequence;
const base = '/api/hgame/shared/';
const panel = document.querySelector('#stage-files');
const steps = [...document.querySelectorAll('[data-step]')];
const pathFor = (row, file) => base + (file.path || [row.type,row.id,file.name].join('/')).split('/').map(encodeURIComponent).join('/');
const stageByFormat = {mp4:'motion', webp:'bake', zip:'bake', glb:'rig', png:'design'};
export async function mergeLibrary(records) {
  const byId = new Map(records.map(r => [r.id, r]));
  const shared = await sharedReady;
  for (const row of shared || []) {
    if (row.type !== 'character') continue;
    const id = row.characterId || row.id;
    const character = byId.get(id) || { id, name:row.name, readonly:true, assets:[], generatedAssets:[], models:{} };
    byId.set(id, character);
    character.packFiles ??= [];
    const key = 'action.' + id;
    const playback = row.actions?.length ? createPlayback(row.actions, recall(key), v => remember(key,v)) : null;
    if (playback) playback.camera = row.actionCamera;
    for (const f of [...row.files, ...(row.production || [])]) {
      const ext = f.name.split('.').pop().toLowerCase();
      const url = pathFor(row,f);
      const stage = f.stage || stageByFormat[ext];
      if (!stage || stage === 'delivery') continue;
      const sequenceUrl = f.sequence ? pathFor(row, {path:f.sequence}) : null;
      character.packFiles.push({ ...f, url, ext, packId:row.id, sequenceUrl, previewBounds:row.previewBounds,
        playback: f.actionId || f.actionModel ? playback : null,
        stage:stage === 'rig' ? 'motion' : stage, version:f.version || row.id });
      if (f.avatar || (!character.avatarUrl && character.readonly && f.size)) character.avatarUrl = url;
    }
  }
  return [...byId.values()].sort((a,b) => Number(!!b.packFiles) - Number(!!a.packFiles));
}

const fileLabel = f => f.caption || f.version + ' · ' + f.name;

export function frontImage(character) {
  const images = (character.packFiles || []).filter(f => f.stage === 'design' && !f.continuation &&
    designStage(f) === 'selected' && ['webp','png','jpg','jpeg'].includes(f.ext));
  const saved = recall('version.' + character.id + '.design.selected');
  return (images.find(f => fileLabel(f) === saved) || images.find(f => f.primary) || images[0])?.url;
}

export function clearStage() {
  stopSequence?.();
  stopSequence = null;
  panel.querySelector('video')?.pause();
  panel.replaceChildren();
}

export function showStep(character, step, showPane, showModel, requestedDesign) {
  clearStage();
  remember('step.' + character.id, step);
  const prefix = ['motion','bake'].includes(step) ? 'playback.' : 'version.';
  let versionKey = prefix + character.id + '.' + step;
  const files = previewFiles(character.packFiles || []);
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
  tabs.hidden = step !== 'design';
  const options = [];
  let staged = files.filter(f => f.stage === step && !f.continuation);
  if (step === 'bake' && staged.some(f => f.sequenceUrl)) staged = staged.filter(f => f.sequenceUrl);
  const shared = staged.find(f => f.playback)?.playback;
  if (shared && step === 'motion') staged = staged.filter(f => f.actionModel);
  if (shared && step === 'bake') staged = shared.actions.map(a => staged.find(f => f.actionId === a.id)).filter(Boolean);
  let design;
  if (step === 'design') {
    const available = new Set(staged.map(designStage));
    available.add('settings');
    const key = 'design.' + character.id;
    design = defaultDesign(available, requestedDesign || recall(key));
    remember(key, design);
    versionKey += '.' + design;
    staged = staged.filter(f => designStage(f) === design);
    for (const tab of tabs.querySelectorAll('[data-asset-stage]')) {
      const id = tab.dataset.assetStage;
      tab.classList.toggle('populated', available.has(id));
      tab.setAttribute('aria-selected', String(id === design));
      tab.tabIndex = id === design ? 0 : -1;
    }
    if (design === 'settings') options.push(['资料', () => showPane('settings')]);
  }
  if (step === 'high' && character.models?.high) options.push(['原始高模', () => showModel('high')]);
  if (step === 'refine' && character.models?.low) options.push(['低模', () => showModel('low')], ['UV', () => showModel('uv')]);
  const priority = f => {
    if (f.primary || (f.sequenceUrl && !f.version.startsWith('旧版'))) return -2;
    if (f.sequenceUrl) return 0;
    if (step === 'bake' && f.version.startsWith('旧版')) return 3;
    if (f.ext === 'zip') return 2;
    return 1;
  };
  if (!shared) staged.sort((a,b) => priority(a) - priority(b));
  for (const f of staged) {
    const label = shared?.actions.find(a => a.id === f.actionId)?.label || fileLabel(f);
    options.push([label, () => {
      if (f.ext === 'glb') return showModel('low', f);
      showPane('files');
      const content = document.createElement('div');
      content.className = 'stage-media';
      if (f.sequenceUrl) {
        f.playback?.select(f.actionId);
        stopSequence = showSequence(content, f, files);
      } else if (['png','webp','jpg','jpeg'].includes(f.ext)) {
        const img = new Image();
        img.alt = label;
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
  picker.hidden = options.length < 2;
  const note = document.querySelector('#design-note');
  note.hidden = true;
  const saved = recall(versionKey);
  const index = shared && step === 'bake' ? staged.findIndex(f => f.actionId === shared.current.id)
    : options.findIndex(([name]) => name === saved);
  if (index >= 0) picker.selectedIndex = index;
  picker.onchange = () => {
    remember(versionKey, options[picker.selectedIndex]?.[0]);
    clearStage();
    if (design && picker.hidden && staged[0]?.caption) {
      note.textContent = staged[0].caption;
      note.hidden = false;
    }
    options[picker.selectedIndex]?.[1]();
  };
  if (options.length) picker.onchange();
  else {
    showPane('files');
    const empty = {casting:'暂无四列正面全身稿', selected:'暂无正面全身图', views:'暂无三视图'};
    panel.textContent = step === 'motion' ? '暂无骨骼动画' : empty[design] || '暂无阶段产物';
  }
}
