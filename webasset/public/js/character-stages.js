import { sharedReady, projectKey } from './projects.js';
import { checkedSteps, previewFiles, stageModels, embeddedMotion } from './character-filter.mjs';
import { createPlayback } from './action-playback.mjs';
import { showSequence } from './sequence-player.js';
import { designStage, defaultDesign, displayFiles } from './design-flow.mjs';
import { recall, remember } from './library-state.mjs';
import { decodeStraightRgba } from './hgame-shared.js';

// Show RGB beside metallic, without treating metallic as opacity.
async function previewSurface(url, img) {
  const {width,height,data} = await decodeStraightRgba(url);
  if (!img.isConnected) return;
  const canvas = document.createElement('canvas');
  canvas.width = 2*width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const pixels = new ImageData(new Uint8ClampedArray(data.buffer),width,height);
  const metal = ctx.createImageData(width,height);
  for(let i=0;i<data.length;i+=4) {
    metal.data[i] = metal.data[i+1] = metal.data[i+2] = data[i+3];
    metal.data[i+3] = data[i+3] = 255;
  }
  ctx.putImageData(pixels,0,0);
  ctx.putImageData(metal,width,0);
  img.src = canvas.toDataURL();
}

let stopSequence;
const base = '/api/hgame/shared/';
const panel = document.querySelector('#stage-files');
const steps = [...document.querySelectorAll('[data-step]')];
const pathFor = (row, file) => base + (file.path || [row.type,row.id,file.name].join('/')).split('/').map(encodeURIComponent).join('/');
const stageByFormat = {mp4:'motion', webp:'bake', zip:'bake', glb:'rig', png:'design'};
export async function mergeLibrary(records) {
  const byId = new Map(records.map(r => [r.id, r]));
  const [shared, lowModels] = await Promise.all([sharedReady,
    fetch('/local-games/KaisenPK/src/review/low-models.json', {cache:'no-store'})
      .then(r => r.ok ? r.json() : {}).catch(() => ({}))
  ]);
  for (const row of shared || []) {
    if (row.type !== 'character') continue;
    const id = row.characterId || row.id;
    const character = byId.get(id) || { id, name:row.name, readonly:true, assets:[], generatedAssets:[], models:{} };
    byId.set(id, character);
    if (row.kaisenId) {
      character.kaisenId = row.kaisenId;
      if (Object.hasOwn(lowModels || {}, row.kaisenId))
        character.gameLowUrl = '/low-model.html?actor=' + encodeURIComponent(row.kaisenId);
    }
    if (row.project === 'RiderZIO') {
      character.production = true;
      character.checks ??= [];
      character.checks.push(...checkedSteps(row));
    }
    if (row.custom === true) character.custom = true;
    if (row.role) character.role = row.role;
    character.packFiles ??= [];
    character.keywords = [...(character.keywords || []), row.kaisenId, row.display?.form,
      row.display?.origin, ...(row.display?.aliases || []),
      ...(row.actions || []).flatMap(action => [action.id, action.label])].filter(Boolean);
    const key = 'action.' + id;
    const playback = row.actions?.length ? createPlayback(row.actions, recall(key), v => remember(key,v)) : null;
    if (playback) playback.camera = row.actionCamera;
    if (row.display?.avatar) character.headshotUrl = pathFor(row, row.display.avatar);
    const edges = row.files?.find(f => f.stage === 'evidence' && f.name === 'edges.json');
    for (const f of displayFiles(row)) {
      const ext = f.name.split('.').pop().toLowerCase();
      const url = pathFor(row,f);
      const stage = f.stage || stageByFormat[ext];
      if (!stage || stage === 'delivery') continue;
      const sequenceUrl = f.sequence ? pathFor(row, {path:f.sequence}) : null;
      character.packFiles.push({ ...f, url, ext,
        edgeUrl: edges && (f.name === 'quad.glb' || ['low','rig','motion','binding','deform'].includes(stage)) && ext === 'glb' ? pathFor(row,edges) : null, packId:row.id, sequenceUrl, previewBounds:row.previewBounds,
        playback: f.actionId || f.actionModel ? playback : null,
        stage:stage === 'rig' ? 'motion' : stage, version:f.version || row.id });
      if (f.avatar || (!character.avatarUrl && character.readonly && f.size)) character.avatarUrl = url;
    }
  }
  for (const character of byId.values()) {
    if (character.packFiles) character.models = stageModels(character.models, character.packFiles);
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
  panel.replaceChildren();
}

export function showStep(character, step, showPane, showModel, requestedDesign) {
  clearStage();
  remember('step.' + character.id, step);
  const files = previewFiles(character.packFiles || []);
  const hasDesign = character.assets?.length || character.generatedAssets?.length;
  const present = new Set(files.map(f => f.stage));
  const embedded = embeddedMotion(character.models, files);
  const hasModel = !!embedded || present.has('motion');
  const hasSequence = present.has('bake');
  if (hasModel || hasSequence) present.add('motion');
  if (hasDesign || character.projectProfile || !character.readonly) present.add('design');
  if (character.models?.high) present.add('high');
  if (character.models?.low) present.add('refine');
  if (character.models?.low && !character.production && !character.models.low.stage) present.add('uv');
  const hasLowModel = files.some(f => f.stage === 'low' && f.ext === 'glb');
  if (!hasLowModel && !character.gameLowUrl) present.delete('low');
  if (character.gameLowUrl) present.add('low');
  for (const button of steps) {
    button.setAttribute('aria-pressed', String(step === button.dataset.step));
    const id = button.dataset.step;
    const checked = present.has(id) && !!character.checks?.includes(id);
    button.classList.toggle('verified', checked);
    button.title = !present.has(id) ? '暂无产物' : checked ? '已核验' : '已有产物';
    button.classList.toggle('populated', present.has(id));
  }
  const tabs = document.querySelector('#design-tabs');
  tabs.hidden = step !== 'design';
  const options = [];
  let picker = document.querySelector('#stage-version');
  const note = document.querySelector('#design-note');
  note.hidden = true;
  picker.hidden = true;
  picker.replaceChildren();
  picker.onchange = null;
  const preview = document.querySelector('#motion-preview');
  preview.hidden = step !== 'motion' || !hasModel || !hasSequence;
  if (step === 'motion') {
    const key = projectKey('character.preview');
    const mode = hasSequence && (!hasModel || recall(key) === 'bake') ? 'bake' : 'motion';
    for (const button of preview.children) {
      const selected = button.dataset.preview === mode;
      button.setAttribute('aria-pressed', String(selected));
      button.onclick = () => {
        if (selected) return;
        remember(key, button.dataset.preview);
        showStep(character, 'motion', showPane, showModel);
      };
    }
    // Keep the two storage formats internal to the single animation stage.
    step = mode;
    if (mode === 'bake') {
      showPane('files');
      picker = document.querySelector('#model-clip');
    }
  }
  const prefix = ['motion','bake'].includes(step) ? 'playback.' : 'version.';
  let versionKey = prefix + character.id + '.' + step;
  if (step === 'low' && !present.has('low')) {
    showPane('files');
    panel.textContent = '暂无游戏低模';
    return;
  }
  if (step === 'low' && character.gameLowUrl && !hasLowModel) {
    showPane('files');
    const frame = document.createElement('iframe');
    frame.title = character.name + ' · 游戏低模';
    frame.style.cssText = 'width:100%;height:100%;border:0;min-width:0;min-height:0';
    frame.src = character.gameLowUrl;
    panel.append(frame);
    return;
  }
  if (step === 'high') return showModel('high');
  if (step === 'motion' && embedded) return showModel('motion', embedded);
  let staged = files.filter(f => f.stage === step);
  const shared = staged.find(f => f.playback)?.playback;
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
  if (step === 'refine' && character.models?.low) options.push([character.models.low.caption || '精修模型', () => showModel('low')]);
  if (step === 'uv' && !staged.length && present.has('uv')) return showModel('uv');
  const priority = f => {
    if ((step === 'low' || step === 'binding') && f.ext === 'glb') return f.primary ? -4 : -3;
    if (f.primary || (f.sequenceUrl && !f.version.startsWith('旧版'))) return -2;
    if (f.sequenceUrl) return 0;
    if (step === 'bake' && f.version.startsWith('旧版')) return 3;
    return 1;
  };
  if (!shared) staged.sort((a,b) => priority(a) - priority(b));
  for (const f of staged) {
    const label = shared?.actions.find(a => a.id === f.actionId)?.label || fileLabel(f);
    options.push([label, () => {
      if (f.ext === 'glb') return showModel(['motion','deform','binding'].includes(step) ? 'motion' : 'low', f);
      if (step !== 'bake') showPane('files');
      if (step === 'low' || step === 'deform') {
        note.hidden = !f.metrics;
        note.textContent = f.metrics || '';
      }
      const content = document.createElement('div');
      content.className = 'stage-media';
      if (f.sequenceUrl) {
        f.playback?.select(f.actionId);
        stopSequence = showSequence(content, f, character.packFiles);
      } else {
        const img = new Image();
        img.alt = label;
        if (step === 'texture' && f.name === 'normal_rm.webp') {
          previewSurface(f.url, img).catch(() => { img.alt = '无法解码 Normal_RM'; });
        } else img.src = f.url;
        img.onclick = () => content.classList.toggle('native-size');
        content.append(img);
      }
      panel.append(content);
    }]);
  }
  picker.setAttribute('aria-label', step === 'refine' ? '精修视图' : step === 'bake' ? '动画片段' : '版本');
  picker.replaceChildren(...options.map(([name],i) => new Option(name,String(i))));
  picker.hidden = options.length < 2;
  const saved = recall(versionKey);
  const index = shared && step === 'bake' ? staged.findIndex(f => f.actionId === shared.current.id)
    : options.findIndex(([name]) => name === saved);
  if (index >= 0) picker.selectedIndex = index;
  picker.onchange = () => {
    remember(versionKey, options[picker.selectedIndex]?.[0]);
    clearStage();
    note.hidden = true;
    if (design && picker.hidden && staged[0]?.caption) {
      note.textContent = staged[0].caption;
      note.hidden = false;
    }
    options[picker.selectedIndex]?.[1]();
  };
  if (options.length) picker.onchange();
  else {
    showPane('files');
    const empty = {refine:'暂无精修模型', bake:'暂无序列帧', casting:'暂无四列正面全身稿', selected:'暂无正面全身图', views:'暂无三视图'};
    panel.textContent = step === 'motion' ? '暂无动画' : empty[design || step] || '暂无阶段产物';
  }
}
