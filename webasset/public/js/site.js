import { addProjects, categoriesReady, projectReady, projectKey, setProject } from './projects.js';
import { recall, remember } from './library-state.mjs';
import { classify, counts, matching } from './character-filter.mjs';
import { clearStage, mergeLibrary, showStep, frontImage } from './character-stages.js';
import { CharacterModelViewer } from './model-viewer.js';
import { createSidebarSquareCard } from './hgame-shared.js';

const ASSET_API = '';
const assetsView = document.querySelector('#assets-view');
const characterList = document.querySelector('#character-list');
const categoryFilter = document.querySelector('#character-category');
const categoryLabel = document.querySelector('#character-category-label');
const characterSearchInput = document.querySelector('#character-search');
const characterCreateButton = document.querySelector('#character-create-button');
const characterCreateDialog = document.querySelector('#character-create-dialog');
const characterCreateForm = document.querySelector('#character-create-form');
const characterCreateError = document.querySelector('#character-create-error');
const characterNameInput = characterCreateForm.elements.name;
const assetSettings = document.querySelector('#asset-settings');
const assetEmpty = document.querySelector('#asset-empty');
const assetToast = document.querySelector('#asset-toast');
const assetStageTabs = [...document.querySelectorAll('#assets-view .asset-stage-tab')];
const assetStageBody = document.querySelector('#asset-stage-body');
const assetCharacterTitle = document.querySelector('#asset-character-title');
const assetCharacterVoiceBadge = document.querySelector('#asset-character-voice-badge');
const characterRenameButton = document.querySelector('#character-rename-button');
const characterRenameForm = document.querySelector('#character-rename-form');
const characterRenameInput = document.querySelector('#character-rename-input');
const characterRenameSaveButton = characterRenameForm?.querySelector('.character-rename-save');
const characterRenameCancelButton = characterRenameForm?.querySelector('.character-rename-cancel');
const assetModelSection = document.querySelector('#asset-model-section');
const assetSettingsPane = document.querySelector('#asset-settings-pane');
const assetModelTabs = [...document.querySelectorAll('.asset-model-tab')];
const assetModelEmpty = document.querySelector('#asset-model-empty');
const assetModelUvSource = document.querySelector('#asset-model-uv-source');
const assetModelUvSourceControls = document.querySelector('#asset-model-uv-source-controls');
const modelViewer = new CharacterModelViewer({
  stage: document.querySelector('#asset-model-stage'),
  uvCanvas: document.querySelector('#asset-model-uv-canvas'),
  uvSelect: document.querySelector('#asset-model-uv-mesh'),
  uvControls: document.querySelector('#asset-model-uv-controls'),
  runButton: document.querySelector('#asset-model-run'),
  status: document.querySelector('#asset-model-status'),
});

let characterLibraryLoaded = false;
let characterRequestVersion = 0;
let characters = [];
let flowVoices = [];
let activeCharacterId = recall('character.id', null);
characterSearchInput.value = recall('character.search');
let assetToastTimer = 0;
let selectedModelView = 'high';
let selectedUvSource = recall('character.uv', 'low');
let selectedAssetStage = 'models';

function selectAssetStage(tabName) {
  if (!['models', 'settings', 'files'].includes(tabName)) return;
  selectedAssetStage = tabName;
  document.querySelector('#stage-files').hidden = tabName !== 'files';
  if (tabName !== 'models') modelViewer.clear();
  assetEmpty.hidden = true;
  if (assetStageBody) assetStageBody.dataset.assetTab = tabName;
  if (assetModelSection) assetModelSection.hidden = tabName !== 'models';
  if (assetSettingsPane) assetSettingsPane.hidden = tabName !== 'settings';
  if (tabName === 'models') {
    modelViewer.resize?.();
  }
}

assetStageTabs.forEach(tab => {
  tab.onclick = () => openStep('design', tab.dataset.assetStage);
  tab.onkeydown = event => {
    const visible = assetStageTabs.filter(item => !item.hidden);
    const i = visible.indexOf(tab);
    const next = {ArrowLeft:i-1, ArrowRight:i+1, Home:0, End:visible.length-1}[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    const target = visible[(next + visible.length) % visible.length];
    target.focus();
    target.click();
  };
});
function openStep(step, design) {
  const actor = characters.find(item => item.id === activeCharacterId);
  if (!actor) return;
  remember(projectKey('character.step'), step);
  if (step === 'design') {
    design ||= recall(projectKey('character.design'), recall('design.' + actor.id, 'settings'));
    remember(projectKey('character.design'), design);
  }
  showStep(actor, step, selectAssetStage, (view, override) => {
    selectAssetStage('models');
    selectedModelView = view;
    renderCharacterModels(override ? {models:{[view]: override}} : actor);
  }, design);
}
document.querySelectorAll('[data-step]').forEach(btn => btn.onclick = () => openStep(btn.dataset.step));
window.addEventListener('webasset:workspace-change', e => {
  if (e.detail.workspace !== 'characters') document.querySelector('#stage-files video')?.pause();
  else if (selectedAssetStage === 'models') modelViewer.resize?.();
});

assetModelUvSource.addEventListener('change', () => {
  selectedUvSource = assetModelUvSource.value;
  remember('character.uv', selectedUvSource);
  const character = characters.find(item => item.id === activeCharacterId);
  if (character && selectedModelView === 'uv') renderCharacterModels(character);
});

function selectModelView(view) {
  if (!['high', 'low', 'uv'].includes(view)) return;
  selectedModelView = view;
  for (const tab of assetModelTabs) {
    const selected = tab.dataset.modelView === view;
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  const character = characters.find(item => item.id === activeCharacterId);
  if (character) renderCharacterModels(character);
}

assetModelTabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectModelView(tab.dataset.modelView));
  tab.addEventListener('keydown', event => {
    const count = assetModelTabs.length;
    const next = event.key === 'ArrowRight' ? (index + 1) % count
      : event.key === 'ArrowLeft' ? (index + count - 1) % count
        : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : -1;
    if (next < 0) return;
    event.preventDefault();
    assetModelTabs[next].focus();
    selectModelView(assetModelTabs[next].dataset.modelView);
  });
});

function renderCharacterModels(character) {
  const models = character.models || {};
  const mode = selectedModelView;
  const availableUvSources = ['low', 'high'].filter(key => models[key]);
  if (mode === 'uv' && !availableUvSources.includes(selectedUvSource)) {
    selectedUvSource = availableUvSources[0] || 'low';
  }
  assetModelUvSource.replaceChildren();
  for (const key of availableUvSources) {
    const option = document.createElement('option');
    option.value = key;
    option.textContent = key === 'low' ? '低模' : '高模';
    assetModelUvSource.append(option);
  }
  assetModelUvSource.value = selectedUvSource;
  assetModelUvSourceControls.hidden = mode !== 'uv' || availableUvSources.length < 2;
  const model = mode === 'uv' ? models[selectedUvSource] : models[mode];
  modelViewer.clear();
  assetModelEmpty.hidden = Boolean(model);
  if (!model) {
    assetModelEmpty.textContent = mode === 'uv'
      ? '暂无 UV'
      : `暂无${mode === 'high' ? '高模' : '低模'}`;
    return;
  }
  void modelViewer.open(model.url, mode, model.playback);
}

function sortCharactersForDisplay(list) {
  return [...list].sort((a, b) => {
    const aHasRef = Array.isArray(a?.assets) && a.assets.length > 0 ? 1 : 0;
    const bHasRef = Array.isArray(b?.assets) && b.assets.length > 0 ? 1 : 0;
    if (aHasRef !== bHasRef) return aHasRef - bHasRef;
    const aTime = a?.createdAt ? Date.parse(a.createdAt) : Number.NaN;
    const bTime = b?.createdAt ? Date.parse(b.createdAt) : Number.NaN;
    const aValid = Number.isFinite(aTime);
    const bValid = Number.isFinite(bTime);
    if (aValid && bValid && aTime !== bTime) return bTime - aTime;
    if (aValid !== bValid) return bValid ? 1 : -1;
    return 0;
  });
}

async function loadCharacters() {
  const requestVersion = ++characterRequestVersion;
  assetEmpty.hidden = true;

  try {
    const params = new URLSearchParams({ category: 'characters:all', limit: '120' });
    const [categories, response, voicesResponse] = await Promise.all([
      categoriesReady,
      fetch(ASSET_API + '/api/assets?' + params),
      flowVoices.length ? Promise.resolve(null) : fetch(ASSET_API + '/api/flow-voices').catch(() => null),
    ]);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const data = await response.json();
    if (voicesResponse?.ok) {
      const voicesData = await voicesResponse.json().catch(() => null);
      if (Array.isArray(voicesData?.voices)) flowVoices = voicesData.voices;
    }
    if (requestVersion !== characterRequestVersion) return;

    const rows = data.items || [];
    while (rows.length < data.total) {
      params.set('offset', String(rows.length));
      const page = await fetch(ASSET_API + '/api/assets?' + params);
      if (!page.ok) throw new Error('HTTP ' + page.status);
      const next = await page.json();
      if (!next.items?.length) break;
      rows.push(...next.items);
      if (requestVersion !== characterRequestVersion) return;
    }
    const sorted = sortCharactersForDisplay(rows);
    const merged = await mergeLibrary(sorted).catch(() => sorted);
    if (requestVersion !== characterRequestVersion) return;
    characters = classify(merged, categories);
    await projectReady;
    addProjects(counts(characters).keys());
    if (!characterLibraryLoaded) restoreProject();
    const visible = renderCharacterList();
    const initialCharacter = visible.find(character => character.id === activeCharacterId)
      || visible[0];
    if (initialCharacter) {
      selectCharacter(initialCharacter.id);
      characterList.querySelector('[aria-current="true"]')?.scrollIntoView({block: 'nearest'});
    } else {
      clearSelection();
    }
    characterLibraryLoaded = true;
  } catch (error) {
    if (requestVersion !== characterRequestVersion) return;
    characterList.replaceChildren();
    assetEmpty.textContent = '角色库暂时无法读取，请检查本地角色图片服务。';
    assetEmpty.hidden = false;
    console.error('Character library unavailable:', error);
  }
}

function renderProfileFront(character) {
  const panel = document.querySelector('#profile-front');
  const picture = panel.querySelector('img');
  const caption = panel.querySelector('figcaption');
  const url = frontImage(character);
  picture.hidden = !url;
  caption.hidden = !!url;
  picture.onerror = () => {
    picture.hidden = true;
    caption.hidden = false;
  };
  if (url) picture.src = url;
  else picture.removeAttribute('src');
}

document.querySelector('#stage-version').addEventListener('change', () => {
  if (!document.querySelector('[data-asset-stage="selected"][aria-selected="true"]') ||
      document.querySelector('#design-tabs').hidden) return;
  queueMicrotask(() => {
    const character = characters.find(item => item.id === activeCharacterId);
    if (!character) return;
    renderProfileFront(character);
    const scroll = characterList.scrollTop;
    renderCharacterList();
    characterList.scrollTop = scroll;
  });
});

function renderCharacterList() {
  remember(projectKey('character.search'), characterSearchInput.value);
  characterList.replaceChildren();
  const query = characterSearchInput.value.trim();
  const filteredCharacters = matching(characters, categoryFilter.value, query);

  if (!filteredCharacters.length) {
    const empty = document.createElement('p');
    empty.className = 'asset-character-list-empty';
    empty.textContent = query ? '没有找到匹配的角色' : '还没有角色，点击上方新增';
    characterList.append(empty);
    return [];
  }

  for (const character of filteredCharacters) {
    const front = frontImage(character);
    const thumbUrl = front || character.avatarUrl || character.assets?.[0]?.url || character.generatedAssets?.[0]?.url || '';
    const { button, imgEl } = createSidebarSquareCard({
      name: character.name,
      thumbUrl,
      badge: character.name.slice(0, 2),
      active: character.id === activeCharacterId,
      className: 'asset-character-item',
      onClick: () => selectCharacter(character.id),
    });
    if (front && imgEl) {
      imgEl.classList.add('upper-body');
      imgEl.addEventListener('load', () => {
        // Fit the top half of the full-length image into the square portrait.
        imgEl.style.transform = 'scale(' + Math.max(1, 2 * imgEl.naturalWidth / imgEl.naturalHeight) + ')';
      });
    }
    button.dataset.character = character.id;
    characterList.append(button);
  }
  return filteredCharacters;
}

function clearSelection() {
  activeCharacterId = null;
  closeCharacterRename();
  assetCharacterTitle.textContent = '角色';
  categoryLabel.textContent = '';
  characterRenameButton.hidden = true;
  assetCharacterVoiceBadge.hidden = true;
  document.querySelector('#design-tabs').hidden = true;
  document.querySelector('#design-note').hidden = true;
  document.querySelector('#stage-version').hidden = true;
  document.querySelector('#motion-preview').hidden = true;
  selectAssetStage('files');
  const panel = document.querySelector('#stage-files');
  clearStage();
  panel.textContent = '暂无匹配角色';
  assetEmpty.hidden = true;
}
function restoreProject() {
  activeCharacterId = recall(projectKey('character.id'), null);
  characterSearchInput.value = recall(projectKey('character.search'));
}
function filterCharacters() {
  const visible = renderCharacterList();
  characterList.scrollTop = 0;
  if (!visible.length) return clearSelection();
  const next = visible.find(row => row.id === activeCharacterId) || visible[0];
  if (next.id !== activeCharacterId) {
    selectCharacter(next.id);
  }
}
window.addEventListener('webasset:project-change', () => {
  if (!characterLibraryLoaded) return;
  restoreProject();
  const visible = renderCharacterList();
  if (!visible.length) return clearSelection();
  selectCharacter((visible.find(row => row.id === activeCharacterId) || visible[0]).id);
  characterList.querySelector('[aria-current="true"]')?.scrollIntoView({block:'nearest'});
});
characterSearchInput.addEventListener('input', filterCharacters);
characterCreateButton.addEventListener('click', () => {
  characterCreateForm.reset();
  characterCreateError.hidden = true;
  characterCreateError.textContent = '';
  characterCreateDialog.showModal();
  characterCreateForm.elements.name.focus();
});

characterCreateDialog.querySelector('[data-close-character-dialog]').addEventListener('click', () => {
  characterCreateDialog.close();
});
characterCreateDialog.addEventListener('click', event => {
  if (event.target === characterCreateDialog) characterCreateDialog.close();
});

characterCreateForm.addEventListener('submit', async event => {
  event.preventDefault();
  const formData = new FormData(characterCreateForm);
  const name = String(formData.get('name') || '').trim();

  characterCreateError.hidden = true;
  const submitButton = characterCreateForm.querySelector('[type="submit"]');
  submitButton.disabled = true;
  submitButton.textContent = '正在创建…';
  characterCreateButton.disabled = true;
  try {
    const response = await fetch(ASSET_API + '/api/characters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);

    setProject('');
    activeCharacterId = result.character.id;
    characterSearchInput.value = '';
    characterCreateDialog.close();
    await loadCharacters();
    showAssetToast(`已新增角色：${result.character.name}`);
  } catch (error) {
    characterCreateError.textContent = error.message || '创建角色失败，请稍后重试。';
    characterCreateError.hidden = false;
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = '创建角色';
    characterCreateButton.disabled = false;
  }
});

function closeCharacterRename() {
  if (characterRenameForm) characterRenameForm.hidden = true;
  if (assetCharacterTitle) assetCharacterTitle.hidden = false;
  if (characterRenameButton) characterRenameButton.hidden = !activeCharacterId;
}

function openCharacterRename() {
  const character = characters.find(item => item.id === activeCharacterId);
  if (!character || character.readonly || !characterRenameForm || !characterRenameInput) return;
  if (assetCharacterTitle) assetCharacterTitle.hidden = true;
  if (characterRenameButton) characterRenameButton.hidden = true;
  characterRenameForm.hidden = false;
  characterRenameInput.value = character.name || '';
  characterRenameInput.focus();
  characterRenameInput.select();
}

characterRenameButton?.addEventListener('click', openCharacterRename);
assetCharacterTitle?.addEventListener('dblclick', () => {
  if (activeCharacterId) openCharacterRename();
});
characterRenameCancelButton?.addEventListener('click', closeCharacterRename);
characterRenameInput?.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    closeCharacterRename();
  }
});

characterRenameForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const character = characters.find(item => item.id === activeCharacterId);
  if (!character || !characterRenameInput) return;

  const name = characterRenameInput.value.trim();
  if (!name) {
    characterRenameInput.focus();
    return;
  }
  if (name === character.name) {
    closeCharacterRename();
    return;
  }

  characterRenameInput.disabled = true;
  if (characterRenameSaveButton) characterRenameSaveButton.disabled = true;
  if (characterRenameCancelButton) characterRenameCancelButton.disabled = true;
  try {
    const response = await fetch(ASSET_API + '/api/characters', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ characterId: character.id, name }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);

    const updated = result.character;
    activeCharacterId = updated.id;
    const query = characterSearchInput.value.trim().toLocaleLowerCase();
    if (query && ![updated.id, updated.name, ...(updated.keywords || []), ...(updated.aliases || [])]
      .some(value => String(value).toLocaleLowerCase().includes(query))) {
      characterSearchInput.value = '';
    }
    closeCharacterRename();
    await loadCharacters();
    showAssetToast(`已改名为：${updated.name}`);
  } catch (error) {
    showAssetToast(error.message || '改名失败，请稍后重试。', 5000);
    characterRenameInput.disabled = false;
    if (characterRenameSaveButton) characterRenameSaveButton.disabled = false;
    if (characterRenameCancelButton) characterRenameCancelButton.disabled = false;
    characterRenameInput.focus();
    characterRenameInput.select();
    return;
  }
  characterRenameInput.disabled = false;
  if (characterRenameSaveButton) characterRenameSaveButton.disabled = false;
  if (characterRenameCancelButton) characterRenameCancelButton.disabled = false;
});

function updateCharacterVoiceBadge(character) {
  if (!assetCharacterVoiceBadge) return;
  const voiceId = character?.flowVoice || '';
  if (!voiceId) {
    assetCharacterVoiceBadge.hidden = true;
    assetCharacterVoiceBadge.textContent = '';
    return;
  }
  const meta = flowVoices.find(item => item.id === voiceId);
  assetCharacterVoiceBadge.textContent = meta ? `Flow · ${meta.id} (${meta.traitZh})` : `Flow · ${voiceId}`;
  assetCharacterVoiceBadge.title = character?.flowVoiceStyle || 'Google Flow 音色';
  assetCharacterVoiceBadge.hidden = false;
}

assetCharacterVoiceBadge?.addEventListener('click', () => {
  openStep('design', 'settings');
});

function selectCharacter(characterId) {
  const character = characters.find(item => item.id === characterId);
  if (!character) return;

  activeCharacterId = character.id;
  remember(projectKey('character.id'), character.id);
  const last = recall(projectKey('character.step'), recall('step.' + character.id));
  if (['bake','delivery'].includes(last)) remember(projectKey('character.preview'), 'bake');
  const saved = ['bake','delivery','rig'].includes(last) ? 'motion' : last;
  const step = [...document.querySelectorAll('[data-step]')].find(btn => btn.dataset.step === saved)?.dataset.step;
  categoryLabel.textContent = character.category;
  closeCharacterRename();
  if (assetCharacterTitle) assetCharacterTitle.textContent = character.name || character.id;
  updateCharacterVoiceBadge(character);
  if (characterRenameButton) characterRenameButton.hidden = !!character.readonly;
  for (const button of characterList.querySelectorAll('.asset-character-item')) {
    button.setAttribute('aria-current', String(button.dataset.character === character.id));
  }

  renderProfileFront(character);
  if (character.readonly) {
    assetSettings.replaceChildren();
    openStep(step || (character.packFiles.some(f => f.stage === 'design') ? 'design' : 'motion'));
    return;
  }
  renderCharacterSettings(character);
  openStep(step || 'design');

}

function showAssetToast(message, duration = 3000) {
  assetToast.textContent = message;
  assetToast.hidden = false;
  clearTimeout(assetToastTimer);
  assetToastTimer = setTimeout(() => { assetToast.hidden = true; }, duration);
}

async function saveCharacterProfile(characterId, patch) {
  const response = await fetch(ASSET_API + '/api/characters/' + encodeURIComponent(characterId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);
  const updated = result.character;
  if (!updated) throw new Error('未收到角色资料');
  const current = characters.find(item => item.id === characterId);
  if (current) {
    for (const field of Object.keys(patch)) current[field] = updated[field];
    if (activeCharacterId === characterId) updateCharacterVoiceBadge(current);
  }
  return updated;
}

function renderCharacterSettings(character) {
  assetSettings.replaceChildren();

  const voiceCard = document.createElement('article');
  voiceCard.className = 'asset-setting-card asset-setting-card--voice';

  const voiceHeading = document.createElement('div');
  voiceHeading.className = 'asset-setting-card-heading';
  const voiceTitle = document.createElement('h3');
  voiceTitle.textContent = 'Google Flow 音色';
  voiceHeading.append(voiceTitle);

  const voiceControls = document.createElement('div');
  voiceControls.className = 'asset-voice-controls';

  const voiceSelect = document.createElement('select');
  voiceSelect.className = 'asset-voice-select';
  voiceSelect.setAttribute('aria-label', 'Google Flow 音色');

  const unsetOpt = document.createElement('option');
  unsetOpt.value = '';
  unsetOpt.textContent = '未配置';
  voiceSelect.append(unsetOpt);

  const groups = [
    { label: '女声 (14)', items: flowVoices.filter(v => v.gender === 'female') },
    { label: '男声 (16)', items: flowVoices.filter(v => v.gender === 'male') },
  ];
  for (const group of groups) {
    if (!group.items.length) continue;
    const optgroup = document.createElement('optgroup');
    optgroup.label = group.label;
    for (const voice of group.items) {
      const option = document.createElement('option');
      option.value = voice.id;
      option.textContent = `${voice.id} · ${voice.traitZh}`;
      optgroup.append(option);
    }
    voiceSelect.append(optgroup);
  }
  if (character.flowVoice && !flowVoices.some(v => v.id === character.flowVoice)) {
    const customOpt = document.createElement('option');
    customOpt.value = character.flowVoice;
    customOpt.textContent = character.flowVoice;
    voiceSelect.append(customOpt);
  }
  voiceSelect.value = character.flowVoice || '';

  const styleInput = document.createElement('input');
  styleInput.type = 'text';
  styleInput.className = 'asset-voice-style-input';
  styleInput.maxLength = 240;
  styleInput.placeholder = '例如  语速偏慢，语气沉稳，句尾轻收';
  styleInput.setAttribute('aria-label', 'Flow 演出提示词');
  styleInput.value = character.flowVoiceStyle || '';

  function field(label, control) {
    const wrapper = document.createElement('label');
    wrapper.append(label, control);
    return wrapper;
  }

  function bind(control, key, parse, format) {
    control.addEventListener('change', async () => {
      const value = parse(control.value);
      control.disabled = true;
      try {
        const result = await saveCharacterProfile(character.id, { [key]: value });
        control.value = format(result[key]);
        showAssetToast(character.name + ' · 资料已保存', 1800);
      } catch (error) {
        showAssetToast('未保存 · ' + error.message, 5000);
        control.value = format(character[key]);
      } finally {
        control.disabled = false;
      }
    });
    if (control.tagName === 'INPUT') control.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) control.blur();
    };
  }

  const text = value => value || '';
  bind(voiceSelect, 'flowVoice', text, text);
  bind(styleInput, 'flowVoiceStyle', value => value.trim(), text);
  voiceControls.append(field('音色预设', voiceSelect), field('演出提示词', styleInput));
  voiceCard.append(voiceHeading, voiceControls);

  const profile = document.createElement('article');
  profile.className = 'asset-setting-card';
  const heading = document.createElement('h3');
  heading.textContent = '角色设定';
  profile.append(heading);
  for (const [key, title, example] of [
    ['personality', '性格', '沉稳、谨慎、重承诺'],
    ['props', '道具', '铜哨、旧背包'],
  ]) {
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = '例如  ' + example;
    const format = items => (items || []).join('、');
    input.value = format(character[key]);
    bind(input, key, value => value.split(/[、，,]/).map(item => item.trim()).filter(Boolean), format);
    profile.append(field(title, input));
  }
  assetSettings.append(profile, voiceCard);
}

window.addEventListener('webasset:open-asset', event => {
  const { workspace, id } = event.detail || {};
  if (workspace !== 'characters' || !id) return;
  activeCharacterId = id;
  if (characterLibraryLoaded) {
    setProject('');
    characterSearchInput.value = '';
    renderCharacterList();
    selectCharacter(id);
  }
});

void loadCharacters();
