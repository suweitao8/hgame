import { addProjects, categoriesReady, projectReady, projectKey, setProject } from './projects.js';
import { recall, remember } from './library-state.mjs';
import { classify, counts, matching } from './character-filter.mjs';
import { clearStage, mergeLibrary, showStep } from './character-stages.js';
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
const assetReferenceCount = document.querySelector('#asset-reference-count');
const assetResults = document.querySelector('#asset-results');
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
const assetGalleryPane = document.querySelector('#asset-gallery-pane');
const assetSettingsPane = document.querySelector('#asset-settings-pane');
const assetModelTabs = [...document.querySelectorAll('.asset-model-tab')];
const assetModelFilename = document.querySelector('#asset-model-filename');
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
  if (!['models', 'gallery', 'settings', 'files'].includes(tabName)) return;
  selectedAssetStage = tabName;
  document.querySelector('#stage-files').hidden = tabName !== 'files';
  if (tabName !== 'models') modelViewer.clear();
  if (tabName !== 'gallery') assetEmpty.hidden = true;
  if (assetStageBody) assetStageBody.dataset.assetTab = tabName;
  if (assetModelSection) assetModelSection.hidden = tabName !== 'models';
  if (assetGalleryPane) assetGalleryPane.hidden = tabName !== 'gallery';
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
  showStep(actor, step, selectAssetStage, (view, override) => {
    selectAssetStage('models');
    selectedModelView = view;
    renderCharacterModels(override ? {models:{low: override}} : actor);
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
  assetModelFilename.textContent = model?.name || '';
  assetModelFilename.hidden = !model;
  if (model) {
    assetModelFilename.href = model.url;
    assetModelFilename.download = model.name;
  } else {
    assetModelFilename.removeAttribute('href');
  }
  modelViewer.clear();
  assetModelEmpty.hidden = Boolean(model);
  if (!model) {
    assetModelEmpty.textContent = mode === 'uv'
      ? '暂无 UV'
      : `暂无${mode === 'high' ? '高模' : '低模'}`;
    return;
  }
  void modelViewer.open(model.url, mode);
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
  assetResults.replaceChildren();
  assetResults.classList.remove('asset-image-grid');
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
    const thumbUrl = character.avatarUrl || character.assets?.[0]?.url || character.generatedAssets?.[0]?.url || '';
    const { button } = createSidebarSquareCard({
      name: character.name,
      thumbUrl,
      badge: character.name.slice(0, 2),
      active: character.id === activeCharacterId,
      className: 'asset-character-item',
      onClick: () => selectCharacter(character.id),
    });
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
  if (!character || !characterRenameForm || !characterRenameInput) return;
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

function fitCharacterReferenceImage(image, frame) {
  const fit = () => {
    if (!image.naturalWidth || !image.naturalHeight) return;

    const frameStyle = window.getComputedStyle(frame);
    const availableWidth = frame.clientWidth
      - Number.parseFloat(frameStyle.paddingLeft || 0)
      - Number.parseFloat(frameStyle.paddingRight || 0);
    const availableHeight = frame.clientHeight
      - Number.parseFloat(frameStyle.paddingTop || 0)
      - Number.parseFloat(frameStyle.paddingBottom || 0);
    if (availableWidth <= 0 || availableHeight <= 0) return;

    const scale = Math.min(
      availableWidth / image.naturalWidth,
      availableHeight / image.naturalHeight,
    );
    image.style.width = `${Math.floor(image.naturalWidth * scale * 100) / 100}px`;
    image.style.height = `${Math.floor(image.naturalHeight * scale * 100) / 100}px`;
    image.dataset.fit = image.naturalHeight > image.naturalWidth ? 'portrait'
      : image.naturalWidth > image.naturalHeight ? 'landscape' : 'square';
  };

  image.addEventListener('load', fit);
  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver(fit);
    observer.observe(frame);
    image.addEventListener('error', () => observer.disconnect(), { once: true });
  } else {
    window.addEventListener('resize', fit);
  }
  if (image.complete && image.naturalWidth) fit();
}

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
  const last = recall('step.' + character.id);
  const saved = last === 'rig' ? 'motion' : last;
  const step = [...document.querySelectorAll('[data-step]')].find(btn => btn.dataset.step === saved)?.dataset.step;
  categoryLabel.textContent = character.category;
  closeCharacterRename();
  if (assetCharacterTitle) assetCharacterTitle.textContent = character.name || character.id;
  updateCharacterVoiceBadge(character);
  if (characterRenameButton) characterRenameButton.hidden = !!character.readonly;
  for (const button of characterList.querySelectorAll('.asset-character-item')) {
    button.setAttribute('aria-current', String(button.dataset.character === character.id));
  }

  if (character.readonly) {
    openStep(step || (character.packFiles.some(f => f.stage === 'design') ? 'design' : 'bake'));
    return;
  }
  const assets = (Array.isArray(character.assets) ? character.assets : []).slice(0, 4);
  assetReferenceCount.textContent = `${assets.length}/4 张`;
  assetResults.replaceChildren();
  assetSettings.replaceChildren();
  assetEmpty.hidden = true;

  for (const asset of assets) {
    const card = document.createElement('div');
    card.className = 'asset-character-card';

    const link = document.createElement('a');
    link.className = 'asset-character-image';
    link.href = ASSET_API + asset.url;
    link.target = '_blank';
    link.rel = 'noopener';
    link.title = asset.name;

    const image = document.createElement('img');
    image.alt = character.name + ' - ' + asset.name;
    image.loading = 'lazy';
    image.decoding = 'async';
    fitCharacterReferenceImage(image, link);
    image.addEventListener('error', () => {
      card.remove();
      if (selectedAssetStage === 'gallery' && !assetResults.querySelector('.asset-character-image')) {
        assetEmpty.textContent = '该角色的参考图片暂时无法读取。';
        assetEmpty.hidden = false;
      }
    }, { once: true });
    image.src = ASSET_API + asset.url;

    link.append(image);
    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'asset-character-delete';
    deleteButton.textContent = '×';
    deleteButton.title = `删除 ${asset.name}`;
    deleteButton.setAttribute('aria-label', `删除图片 ${asset.name}`);
    deleteButton.addEventListener('click', event => {
      event.stopPropagation();
      openAssetDeleteConfirmation(card, character, asset);
    });

    card.append(link, deleteButton);
    assetResults.append(card);
  }

  if (assets.length < 4) {
    const addButton = document.createElement('button');
    addButton.type = 'button';
    addButton.className = 'asset-character-add';
    addButton.textContent = '+';
    addButton.title = '粘贴参考图';
    addButton.setAttribute('aria-label', `为${character.name}粘贴参考图`);
    addButton.addEventListener('click', () => { void pasteCharacterImage(); });
    assetResults.append(addButton);
  }

  renderCharacterSettings(character);
  openStep(step || 'design');

  if (!assets.length && selectedAssetStage === 'gallery') {
    assetEmpty.textContent = '该角色还没有登记参考图片。';
    assetEmpty.hidden = false;
  }
}

function showAssetToast(message, duration = 3000) {
  assetToast.textContent = message;
  assetToast.hidden = false;
  clearTimeout(assetToastTimer);
  assetToastTimer = setTimeout(() => { assetToast.hidden = true; }, duration);
}

function openAssetDeleteConfirmation(card, character, asset) {
  assetResults.querySelectorAll('.asset-delete-confirmation').forEach(node => node.remove());
  const confirmation = document.createElement('div');
  confirmation.className = 'asset-delete-confirmation';
  const message = document.createElement('span');
  message.textContent = '删除角色库中的这张图片？旧项目原图不受影响。';
  const actions = document.createElement('div');
  actions.className = 'asset-delete-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'asset-delete-cancel';
  cancel.textContent = '取消';
  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.className = 'asset-delete-confirm';
  confirm.textContent = '删除';
  cancel.addEventListener('click', () => confirmation.remove());
  confirm.addEventListener('click', async () => {
    confirm.disabled = true;
    cancel.disabled = true;
    try {
      const params = new URLSearchParams({ characterId: character.id, name: asset.name });
      const response = await fetch(ASSET_API + '/api/assets?' + params, { method: 'DELETE' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);
      activeCharacterId = character.id;
      await loadCharacters();
      showAssetToast(`已删除：${asset.name}`);
    } catch (error) {
      confirm.disabled = false;
      cancel.disabled = false;
      showAssetToast(`删除失败：${error.message || error}`);
    }
  });
  actions.append(cancel, confirm);
  confirmation.append(message, actions);
  card.append(confirmation);
}

async function uploadCharacterImages(characterId, files) {
  const picked = Array.from(files || []).filter(file => file && file.size > 0);
  if (!picked.length) return;
  const character = characters.find(item => item.id === characterId);
  if (!character) return;

  const availableSlots = Math.max(0, 4 - (Array.isArray(character.assets) ? character.assets.length : 0));
  if (availableSlots === 0) {
    showAssetToast('参考图最多 4 张，请先删除一张再添加。');
    return;
  }
  const accepted = picked.slice(0, availableSlots);
  if (accepted.length < picked.length) {
    showAssetToast(`参考图最多 4 张，本次只添加前 ${accepted.length} 张。`);
  }

  const addButton = assetResults.querySelector('.asset-character-add');
  if (addButton) addButton.disabled = true;
  let uploaded = 0;
  try {
    for (const file of accepted) {
      const params = new URLSearchParams({ characterId, name: file.name });
      const response = await fetch(ASSET_API + '/api/assets?' + params, {
        method: 'POST',
        headers: { 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);
      uploaded += 1;
    }
    activeCharacterId = characterId;
    await loadCharacters();
    showAssetToast(`已添加 ${uploaded} 张图片`);
  } catch (error) {
    activeCharacterId = characterId;
    await loadCharacters();
    showAssetToast(`添加失败：${error.message || error}`);
  } finally {
    const selected = characters.find(item => item.id === activeCharacterId);
    const currentAddButton = assetResults.querySelector('.asset-character-add');
    if (currentAddButton) currentAddButton.disabled = !selected;
  }
}

async function readClipboardImageFiles(prefix) {
  if (!navigator.clipboard?.read) throw new Error('当前浏览器不支持读取图片剪贴板');
  const clipboardItems = await navigator.clipboard.read();
  const files = [];
  for (const item of clipboardItems) {
    const type = item.types.find(value => ['image/png', 'image/jpeg', 'image/webp'].includes(value));
    if (!type) continue;
    const blob = await item.getType(type);
    const extension = type === 'image/jpeg' ? 'jpg' : type === 'image/webp' ? 'webp' : 'png';
    files.push(new File([blob], `${prefix}-${Date.now()}-${files.length + 1}.${extension}`, { type }));
  }
  return files;
}

async function pasteCharacterImage() {
  if (!activeCharacterId) {
    showAssetToast('请先选择一个角色。');
    return;
  }
  try {
    const files = await readClipboardImageFiles('reference');
    if (!files.length) {
      showAssetToast('剪贴板里没有 PNG、JPG 或 WebP 图片。');
      return;
    }
    await uploadCharacterImages(activeCharacterId, files);
  } catch (error) {
    showAssetToast(`读取剪贴板失败：${error.message || error}。也可以直接 Ctrl+V。`, 5000);
  }
}

window.addEventListener('paste', event => {
  if (assetsView.hidden || !activeCharacterId) return;
  const target = event.target instanceof HTMLElement ? event.target : null;
  if (target?.closest('input, textarea, [contenteditable="true"]')) return;
  const files = Array.from(event.clipboardData?.items || [])
    .filter(item => ['image/png', 'image/jpeg', 'image/webp'].includes(item.type))
    .map(item => item.getAsFile())
    .filter(Boolean);
  if (!files.length) return;
  event.preventDefault();
  const stamp = Date.now();
  const namedFiles = files.map((file, index) => {
    const extension = file.type === 'image/jpeg' ? 'jpg' : file.type === 'image/webp' ? 'webp' : 'png';
    return new File([file], `clipboard-${stamp}-${index + 1}.${extension}`, { type: file.type });
  });
  void uploadCharacterImages(activeCharacterId, namedFiles);
});

async function saveCharacterVoice(characterId, flowVoice, flowVoiceStyle) {
  const response = await fetch(ASSET_API + '/api/characters/' + encodeURIComponent(characterId), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ flowVoice, flowVoiceStyle }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message || `HTTP ${response.status}`);
  const updated = result.character;
  const index = characters.findIndex(item => item.id === characterId);
  if (index >= 0 && updated) {
    characters[index] = {
      ...characters[index],
      flowVoice: updated.flowVoice || '',
      flowVoiceStyle: updated.flowVoiceStyle || '',
    };
    if (activeCharacterId === characterId) {
      updateCharacterVoiceBadge(characters[index]);
    }
  }
  showAssetToast(`已保存音色：${updated?.flowVoice || '未配置'}`);
  return updated;
}

function renderCharacterSettings(character) {
  const section = assetSettings.closest('.asset-settings-section');
  section.hidden = false;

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
  styleInput.placeholder = 'Flow 演出提示词（如 feisty energetic anime teen girl）';
  styleInput.setAttribute('aria-label', 'Flow 演出提示词');
  styleInput.value = character.flowVoiceStyle || '';

  let saving = false;
  const commitVoice = async () => {
    if (saving) return;
    const nextVoice = voiceSelect.value;
    const nextStyle = styleInput.value.trim();
    if (nextVoice === (character.flowVoice || '') && nextStyle === (character.flowVoiceStyle || '')) return;
    saving = true;
    voiceSelect.disabled = true;
    styleInput.disabled = true;
    try {
      const updated = await saveCharacterVoice(character.id, nextVoice, nextStyle);
      if (updated) {
        character.flowVoice = updated.flowVoice || '';
        character.flowVoiceStyle = updated.flowVoiceStyle || '';
      }
    } catch (error) {
      voiceSelect.value = character.flowVoice || '';
      styleInput.value = character.flowVoiceStyle || '';
      showAssetToast(`音色保存失败：${error.message || error}`, 5000);
    } finally {
      saving = false;
      voiceSelect.disabled = false;
      styleInput.disabled = false;
    }
  };

  voiceSelect.addEventListener('change', () => { void commitVoice(); });
  styleInput.addEventListener('change', () => { void commitVoice(); });
  styleInput.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      styleInput.blur();
      void commitVoice();
    }
  });

  voiceControls.append(voiceSelect, styleInput);
  voiceCard.append(voiceHeading, voiceControls);
  assetSettings.append(voiceCard);

  const settings = [
    { id: 'props', title: '道具', items: Array.isArray(character.props) ? character.props : [], empty: '暂无绑定道具' },
    { id: 'personality', title: '性格', items: Array.isArray(character.personality) ? character.personality : [], empty: '尚未设置性格' },
  ];

  for (const setting of settings) {
    const card = document.createElement('article');
    card.className = `asset-setting-card asset-setting-card--${setting.id}`;

    const heading = document.createElement('div');
    heading.className = 'asset-setting-card-heading';
    const title = document.createElement('h3');
    title.textContent = setting.title;
    heading.append(title);

    const items = document.createElement('div');
    items.className = 'asset-setting-items asset-setting-tags';
    const values = setting.items
      .filter(item => typeof item === 'string' && item.trim())
      .map(item => item.trim());
    if (values.length) {
      for (const value of values) {
        const tag = document.createElement('span');
        tag.className = 'asset-setting-tag';
        tag.textContent = value;
        items.append(tag);
      }
    } else {
      const empty = document.createElement('span');
      empty.className = 'asset-setting-empty';
      empty.textContent = setting.empty;
      items.append(empty);
    }

    card.append(heading, items);
    assetSettings.append(card);
  }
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
