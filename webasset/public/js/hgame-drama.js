import { apiRequestJson } from './hgame-shared.js';
import {
  buildDramaDownloadUrl,
  buildDramaVideoFilename,
  groupDramaShotsByScene,
  sceneVoicePlayback,
  sceneVoiceRange,
  voiceRangeSeekTime,
} from './hgame-drama-scene-state.mjs';
import { readDramaSelection, restoreDramaChapter, writeDramaSelection } from './hgame-drama-selection.mjs';
import { characterCategory, characterCategoryLabel, compareChapterCharacters, compareCharactersByCategory } from './hgame-drama-character-class.mjs';

const dramaView = document.querySelector('#drama-view');
const bodyGrid = document.querySelector('#drama-body-grid');
const projectSelect = document.querySelector('#drama-project-select');
const prevChapterBtn = document.querySelector('#drama-ch-prev');
const nextChapterBtn = document.querySelector('#drama-ch-next');
const chapterSearchInput = document.querySelector('#drama-chapter-search');
const chapterDropdown = document.querySelector('#drama-chapter-dropdown');
const statusEl = document.querySelector('#drama-status');
const sidebarContent = document.querySelector('#drama-sidebar-content');
const stageBody = document.querySelector('#drama-stage-body');
const chapterPreviewBtn = document.querySelector('#drama-chapter-preview');
const voicePreviewBtn = document.querySelector('#drama-voice-preview');
const voiceDownloadLink = document.querySelector('#drama-voice-download');
const chapterPreviewDialog = document.querySelector('#drama-chapter-preview-dialog');
const chapterPreviewText = document.querySelector('#drama-chapter-preview-text');
const chapterPreviewConfirm = document.querySelector('#drama-chapter-preview-confirm');
const subtabBtns = [...document.querySelectorAll('#drama-view .drama-subtab')];
const selection = readDramaSelection();
let projectRequestId = 0;
let chapterRequestId = 0;
let previewingStoryboard = null;
// 单镜视频的字幕：打开分镜表时整章取一次 { shots: { <镜号>: { cues } }, pending }，放大层按播放进度叠上去
let shotSubtitles = { shots: {}, pending: [] };

const CHAPTER_STATUS_LABELS = {
  unstarted: '未开始',
  outlined: '已拆场',
  storyboarded: '分镜定稿',
  imaging: '出图中',
  producing: '首帧/配音',
  done: '成片',
};

const state = {
  initialized: false,
  projects: [],
  activeSlug: '',
  bundle: null, // { project, chapters, characters, scenes, props, glossary }
  subtab: selection.tab,
  charFilter: '',
  charTableMode: false,
  charSpecScope: 'auto',
  selectedCharId: '',
  selectedVariantId: '',
  flowVoices: [],
  flowVoicesLoaded: false,
  sceneFilter: '',
  selectedSceneId: '',
  selectedSceneStateId: '',
  propFilter: '',
  selectedPropId: '',
  sbChapterId: null,
  chapterLoading: false,
  chapterLoaded: false,
  storyboard: null, // { exists, chapterId, title, scenes, shots }
  sbSourceText: '',
  sbCurrentLine: null, // 正文页点击钉住的行号（按显示段落顺序编号）
};

function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function setStatus(msg, isError = false) {
  if (!statusEl) return;
  statusEl.textContent = msg || '';
  statusEl.style.color = isError ? '#f29b9b' : '';
}

function rememberSelection() {
  if (state.activeSlug) {
    selection.projectId = state.activeSlug;
    if (state.sbChapterId !== null) selection.chapters[state.activeSlug] = state.sbChapterId;
  }
  selection.tab = state.subtab;
  writeDramaSelection(selection);
}

async function loadProjects() {
  setStatus('加载项目中…');
  try {
    const data = await apiRequestJson('/api/drama/projects');
    state.projects = Array.isArray(data.projects) ? data.projects : [];
    renderProjectSelector();
    if (state.projects.length === 0) {
      state.activeSlug = '';
      state.bundle = null;
      setStatus('暂无漫剧项目');
      render();
      return;
    }
    const target = state.projects.find((project) => project.id === selection.projectId)?.id
      ?? state.projects[0].id;
    await loadProjectBundle(target);
  } catch (err) {
    setStatus(err.message, true);
  }
}

async function loadProjectBundle(slug) {
  if (!slug) return;
  const requestId = ++projectRequestId;
  setStatus(`加载 ${slug}…`);
  try {
    const data = await apiRequestJson(`/api/drama/projects/${encodeURIComponent(slug)}`);
    if (requestId !== projectRequestId) return;
    ++chapterRequestId;
    state.activeSlug = slug;
    state.bundle = data;
    state.storyboard = null;
    state.sbSourceText = '';
    state.sbCurrentLine = null;
    state.chapterLoading = false;
    state.chapterLoaded = false;
    state.selectedCharId = data.characters?.[0]?.id || '';
    state.selectedVariantId = '';
    state.selectedSceneId = data.scenes?.[0]?.id || '';
    state.selectedSceneStateId = '';
    state.sbChapterId = restoreDramaChapter(data.chapters || [], selection.chapters[slug]);
    if (projectSelect) projectSelect.value = slug;
    if (state.sbChapterId !== null) {
      await loadStoryboard(state.sbChapterId);
    } else {
      rememberSelection();
      syncChapterPickerInput();
      setStatus('');
      render();
    }
  } catch (err) {
    if (requestId !== projectRequestId) return;
    if (projectSelect) projectSelect.value = state.activeSlug;
    setStatus(err.message, true);
  }
}

function formatChapterLabel(ch) {
  if (!ch) return '';
  return `#${String(ch.chapter_id).padStart(3, '0')} ${ch.title}`;
}

function syncChapterPickerInput() {
  const chapters = state.bundle?.chapters || [];
  const idx = chapters.findIndex((c) => Number(c.chapter_id) === Number(state.sbChapterId));
  const cur = idx >= 0 ? chapters[idx] : chapters[0];
  if (chapterSearchInput) {
    chapterSearchInput.value = cur ? formatChapterLabel(cur) : '';
  }
  if (prevChapterBtn) prevChapterBtn.disabled = idx <= 0;
  if (nextChapterBtn) nextChapterBtn.disabled = idx < 0 || idx >= chapters.length - 1;
}

function getMatchedChapters(query) {
  const chapters = state.bundle?.chapters || [];
  const q = String(query || '').trim().toLowerCase();
  if (!q) return chapters;
  return chapters.filter((c) => {
    const hay = `${c.chapter_id} ${String(c.chapter_id).padStart(3, '0')} ${c.title}`.toLowerCase();
    return hay.includes(q);
  });
}

function closeChapterDropdown({ restore = true } = {}) {
  if (chapterDropdown) chapterDropdown.hidden = true;
  if (restore) syncChapterPickerInput();
}

function selectChapterFromPicker(chapterId) {
  void loadStoryboard(chapterId);
  closeChapterDropdown({ restore: true });
}

function renderChapterDropdown(query = '') {
  if (!chapterDropdown || !state.bundle) return;
  const matched = getMatchedChapters(query);
  if (matched.length === 0) {
    chapterDropdown.innerHTML = '<div class="drama-chapter-empty">无匹配章节</div>';
    chapterDropdown.hidden = false;
    return;
  }
  chapterDropdown.innerHTML = matched
    .map((c) => {
      const active = Number(c.chapter_id) === Number(state.sbChapterId);
      const badge = c.shotCount ? `${c.shotCount}镜` : (CHAPTER_STATUS_LABELS[c.status] || '未开始');
      return `<button type="button" class="drama-chapter-option ${active ? 'is-active' : ''}" data-pick-ch="${c.chapter_id}">
        <span class="drama-chapter-option-title">#${String(c.chapter_id).padStart(3, '0')} ${esc(c.title)}</span>
        <span class="drama-badge">${esc(badge)}</span>
      </button>`;
    })
    .join('');
  chapterDropdown.hidden = false;
  chapterDropdown.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  chapterDropdown.querySelectorAll('[data-pick-ch]').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      selectChapterFromPicker(Number(btn.dataset.pickCh));
    });
  });
}

function renderProjectSelector() {
  if (!projectSelect) return;
  if (state.projects.length === 0) {
    projectSelect.innerHTML = '<option value="">无项目</option>';
    return;
  }
  projectSelect.innerHTML = state.projects
    .map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)
    .join('');
  if (state.activeSlug) projectSelect.value = state.activeSlug;
}

function syncSubtabButtons() {
  for (const btn of subtabBtns) {
    const active = btn.dataset.dramaTab === state.subtab;
    btn.setAttribute('aria-selected', String(active));
    btn.tabIndex = active ? 0 : -1;
  }
}

function setSubtab(tab, { preserveSelection = false } = {}) {
  state.subtab = tab;
  syncSubtabButtons();
  rememberSelection();
  if (!preserveSelection && state.bundle) {
    const { isCurrentChar, isCurrentScene, isCurrentProp, isStoryboardChar, isStoryboardScene, isStoryboardProp } = getCurrentChapterMatchSets();
    if (tab === 'characters') {
      const curChars = (state.bundle.characters || [])
        .filter(isCurrentChar)
        .sort((a, b) => compareChapterCharacters(a, b, isStoryboardChar));
      if (curChars.length && !curChars.some((c) => c.id === state.selectedCharId)) {
        state.selectedCharId = curChars[0].id;
        state.selectedVariantId = '';
        state.charRenaming = false;
      }
    } else if (tab === 'scenes') {
      const curScenes = (state.bundle.scenes || [])
        .filter(isCurrentScene)
        .sort((a, b) => (Number(isStoryboardScene(b)) - Number(isStoryboardScene(a))) || ((b.appearances || 0) - (a.appearances || 0)));
      if (curScenes.length && !curScenes.some((s) => s.id === state.selectedSceneId)) {
        state.selectedSceneId = curScenes[0].id;
        state.selectedSceneStateId = '';
      }
    } else if (tab === 'props') {
      const curProps = (state.bundle.props || [])
        .filter(isCurrentProp)
        .sort((a, b) => Number(isStoryboardProp(b)) - Number(isStoryboardProp(a)));
      if (curProps.length && !curProps.some((p) => p.id === state.selectedPropId)) {
        state.selectedPropId = curProps[0].id;
      }
    }
  }
  if ((tab === 'storyboard' || tab === 'source') && state.sbChapterId !== null && !state.chapterLoaded && !state.chapterLoading) {
    void loadStoryboard(state.sbChapterId);
    return;
  }
  render();
}

async function loadStoryboard(chapterId) {
  const slug = state.activeSlug;
  const id = Number(chapterId);
  if (!slug || !Number.isSafeInteger(id) || id < 1) return;
  if (id === state.sbChapterId && (state.chapterLoading || state.chapterLoaded)) return;
  const requestId = ++chapterRequestId;
  state.sbChapterId = id;
  state.storyboard = null;
  shotSubtitles = { shots: {}, pending: [] };
  state.sbSourceText = '';
  state.sbCurrentLine = null;
  state.chapterLoading = true;
  state.chapterLoaded = false;
  state.sbDirty = false;
  rememberSelection();
  syncChapterPickerInput();
  setStatus(`读取第 ${id} 章分镜与正文…`);
  render();
  try {
    const project = `/api/drama/projects/${encodeURIComponent(slug)}`;
    const [sb, src] = await Promise.all([
      apiRequestJson(`${project}/storyboards/${id}`),
      apiRequestJson(`${project}/chapters/${id}/source`).catch(() => ({ text: '' })),
    ]);
    if (requestId !== chapterRequestId) return;
    state.storyboard = sb;
    state.sbSourceText = src?.text || '';
    state.chapterLoading = false;
    state.chapterLoaded = true;
    setStatus('');
    render();
    void loadShotSubtitles(slug, id, requestId);
  } catch (err) {
    if (requestId !== chapterRequestId) return;
    state.chapterLoading = false;
    setStatus(err.message, true);
    render();
  }
}

// 单镜视频的字幕：整章取一次。还没识别过的成片服务端在后台补（要加载模型），看到 pending 就隔几秒再取，换章或关页就停
async function loadShotSubtitles(slug, chapterId, requestId) {
  const url = `/api/drama/projects/${encodeURIComponent(slug)}/storyboards/${chapterId}/subtitles`;
  for (let attempt = 0; attempt < 30; attempt += 1) {
    let result;
    try {
      result = await apiRequestJson(url);
    } catch {
      return;
    }
    if (requestId !== chapterRequestId) return;
    shotSubtitles = result;
    if (!result.pending?.length) return;
    await new Promise((resolve) => setTimeout(resolve, 4000));
    if (requestId !== chapterRequestId) return;
  }
}

function getCurrentChapterMatchSets() {
  const chMeta = state.bundle?.chapters?.find((c) => Number(c.chapter_id) === Number(state.sbChapterId));
  const charNames = new Set(chMeta?.characters_present || []);
  const locNames = new Set(chMeta?.locations_present || []);
  const srcText = state.sbSourceText || '';

  const sbCharIds = new Set();
  const sbSceneIds = new Set();
  const sbPropIds = new Set();
  for (const sc of state.storyboard?.scenes || []) {
    if (sc?.locationId) sbSceneIds.add(sc.locationId);
    const sid = String(sc?.sceneStateId || '').split(':')[0];
    if (sid) sbSceneIds.add(sid);
  }
  for (const sh of state.storyboard?.shots || []) {
    const sid = String(sh?.sceneStateId || '').split(':')[0];
    if (sid) sbSceneIds.add(sid);
    for (const b of sh?.characterIds || []) {
      const cid = typeof b === 'string' ? b : b?.characterId;
      if (cid) sbCharIds.add(cid);
    }
    for (const pid of sh?.propIds || []) {
      if (pid) sbPropIds.add(String(pid));
    }
  }

  const matchEntity = (item, set) => {
    if (set.has(item.name)) return true;
    const aliases = Array.isArray(item.aliases) ? item.aliases : [];
    for (const a of aliases) {
      if (set.has(a)) return true;
    }
    if (srcText) {
      if (item.name && srcText.includes(item.name)) return true;
      for (const a of aliases) {
        if (a && srcText.includes(a)) return true;
      }
    }
    return false;
  };

  return {
    isStoryboardChar: (c) => sbCharIds.has(c.id),
    isStoryboardScene: (s) => sbSceneIds.has(s.id),
    isStoryboardProp: (p) => sbPropIds.has(p.id),
    isCurrentChar: (c) => sbCharIds.has(c.id) || matchEntity(c, charNames),
    isCurrentScene: (s) => sbSceneIds.has(s.id) || matchEntity(s, locNames),
    isCurrentProp: (p) => sbPropIds.has(p.id) || matchEntity(p, new Set()),
  };
}

function render() {
  syncChapterPreview();
  const needsSidebar = state.subtab === 'characters' || state.subtab === 'scenes' || state.subtab === 'props';
  const sidebarEl = dramaView?.querySelector('.drama-sidebar');
  if (sidebarEl) sidebarEl.hidden = !needsSidebar;
  bodyGrid?.classList.toggle('no-sidebar', !needsSidebar);
  stageBody?.classList.toggle('is-source', state.subtab === 'source');

  if (!state.bundle) {
    if (sidebarContent) sidebarContent.innerHTML = '';
    if (stageBody) {
      stageBody.innerHTML = '<div class="hgame-empty">暂无漫剧项目，请使用导入接口或脚本导入小说素材包。</div>';
    }
    return;
  }
  if (needsSidebar) {
    renderSidebar();
  } else if (sidebarContent) {
    sidebarContent.innerHTML = '';
  }

  if (state.chapterLoading && !needsSidebar) {
    stageBody.innerHTML = '';
    return;
  }
  if (state.subtab === 'characters') renderCharactersStage();
  else if (state.subtab === 'scenes') renderScenesStage();
  else if (state.subtab === 'props') renderPropsStage();
  else if (state.subtab === 'source') renderSourceStage();
  else renderStoryboardStage();
}

function renderSidebar() {
  if (!sidebarContent || !state.bundle) return;
  const { characters, scenes, props } = state.bundle;
  const { isCurrentChar, isCurrentScene, isCurrentProp, isStoryboardChar, isStoryboardScene, isStoryboardProp } = getCurrentChapterMatchSets();

  if (state.subtab === 'characters') {
    const q = state.charFilter.trim().toLowerCase();
    const list = characters.filter((c) => {
      if (!q) return true;
      const aliases = (c.aliases || []).join(' ').toLowerCase();
      return c.name.toLowerCase().includes(q) || (c.role || '').toLowerCase().includes(q) || aliases.includes(q);
    });
    const inChapter = list
      .filter(isCurrentChar)
      .sort((a, b) => compareChapterCharacters(a, b, isStoryboardChar));
    const others = list.filter((c) => !isCurrentChar(c)).sort(compareCharactersByCategory);
    // 右侧只放身高与分类标签（人类 / 妖兽 / 群像），不再显示定位、分镜或章数角标。
    const renderCharBtn = (c) => `
      <button type="button" class="drama-side-btn ${!state.charTableMode && c.id === state.selectedCharId ? 'is-active' : ''}" data-char-id="${esc(c.id)}">
        <span>${esc(c.name)}</span>
        <span class="drama-side-badges">
          <span class="drama-badge num" data-char-height-badge="${esc(c.id)}"${Number.isFinite(Number(c.height)) ? '' : ' hidden'}>${Number.isFinite(Number(c.height)) ? `${Number(c.height)}m` : ''}</span>
          <span class="drama-badge is-category" data-category="${characterCategory(c)}">${characterCategoryLabel(c)}</span>
        </span>
      </button>
    `;
    sidebarContent.innerHTML = `
      <div class="drama-side-tools">
        <input id="drama-char-search" class="drama-input" type="search" placeholder="搜角色…" value="${esc(state.charFilter)}">
        <button type="button" id="drama-char-table-toggle" class="drama-btn-mini ${state.charTableMode ? 'is-active' : ''}" aria-pressed="${state.charTableMode}">总表</button>
      </div>
      ${inChapter.length ? `
        <div class="drama-side-section">
          <div class="drama-side-label">第 ${state.sbChapterId} 章涉及 (${inChapter.length})</div>
          <div class="drama-side-list">${inChapter.map(renderCharBtn).join('')}</div>
        </div>
      ` : ''}
      <div class="drama-side-section">
        <div class="drama-side-label">${inChapter.length ? `其他角色 (${others.length})` : `全部角色 (${others.length})`}</div>
        <div class="drama-side-list">${others.map(renderCharBtn).join('')}</div>
      </div>
    `;
    sidebarContent.querySelector('#drama-char-search')?.addEventListener('input', (e) => {
      state.charFilter = e.target.value;
      renderSidebar();
      if (state.charTableMode) renderCharactersStage();
    });
    sidebarContent.querySelector('#drama-char-table-toggle')?.addEventListener('click', () => {
      state.charTableMode = !state.charTableMode;
      renderSidebar();
      renderCharactersStage();
    });
    sidebarContent.querySelectorAll('[data-char-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedCharId = btn.dataset.charId;
        state.selectedVariantId = '';
        state.charSpecScope = 'auto';
        state.charTableMode = false;
        render();
      });
    });
    return;
  }

  if (state.subtab === 'scenes') {
    const q = state.sceneFilter.trim().toLowerCase();
    const list = scenes.filter((s) => {
      if (!q) return true;
      const aliases = (s.aliases || []).join(' ').toLowerCase();
      return s.name.toLowerCase().includes(q) || (s.desc || '').toLowerCase().includes(q) || aliases.includes(q);
    });
    const inChapter = list
      .filter(isCurrentScene)
      .sort((a, b) => (Number(isStoryboardScene(b)) - Number(isStoryboardScene(a))) || ((b.appearances || 0) - (a.appearances || 0)));
    const others = list.filter((s) => !isCurrentScene(s)).sort((a, b) => (b.appearances || 0) - (a.appearances || 0));
    const renderSceneBtn = (s, current) => {
      const badgeText = current ? (isStoryboardScene(s) ? '分镜' : '本章') : `${s.appearances || 0}章`;
      return `
      <button type="button" class="drama-side-btn ${s.id === state.selectedSceneId ? 'is-active' : ''}" data-scene-id="${esc(s.id)}">
        <span>${esc(s.name)}</span>
        <span class="drama-badge ${current ? 'is-current' : ''}">${badgeText}</span>
      </button>
    `;
    };
    sidebarContent.innerHTML = `
      <div class="drama-side-tools">
        <input id="drama-scene-search" class="drama-input" type="search" placeholder="搜场景…" value="${esc(state.sceneFilter)}">
      </div>
      ${inChapter.length ? `
        <div class="drama-side-section">
          <div class="drama-side-label">第 ${state.sbChapterId} 章涉及 (${inChapter.length})</div>
          <div class="drama-side-list">${inChapter.map((s) => renderSceneBtn(s, true)).join('')}</div>
        </div>
      ` : ''}
      <div class="drama-side-section">
        <div class="drama-side-label">${inChapter.length ? `其他场景 (${others.length})` : `全部场景 (${others.length})`}</div>
        <div class="drama-side-list">${others.map((s) => renderSceneBtn(s, false)).join('')}</div>
      </div>
    `;
    sidebarContent.querySelector('#drama-scene-search')?.addEventListener('input', (e) => {
      state.sceneFilter = e.target.value;
      renderSidebar();
    });
    sidebarContent.querySelectorAll('[data-scene-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedSceneId = btn.dataset.sceneId;
        state.selectedSceneStateId = '';
        render();
      });
    });
    return;
  }

  if (state.subtab === 'props') {
    const propList = Array.isArray(props) ? props : [];
    const q = state.propFilter.trim().toLowerCase();
    const list = propList.filter((p) => {
      if (!q) return true;
      const aliases = (p.aliases || []).join(' ').toLowerCase();
      return p.name.toLowerCase().includes(q) || (p.category || '').toLowerCase().includes(q) || (p.desc || '').toLowerCase().includes(q) || aliases.includes(q);
    });
    const inChapter = list.filter(isCurrentProp).sort((a, b) => Number(isStoryboardProp(b)) - Number(isStoryboardProp(a)));
    const others = list.filter((p) => !isCurrentProp(p));
    const renderPropBtn = (p, current) => {
      const hasImg = Boolean(String(p.refImageUrl || '').trim());
      const badgeText = current ? (isStoryboardProp(p) ? '分镜' : '本章') : (hasImg ? '' : '缺图');
      return `
      <button type="button" class="drama-side-btn ${p.id === state.selectedPropId ? 'is-active' : ''}" data-prop-id="${esc(p.id)}">
        <span>${esc(p.name)} <small class="drama-muted">${esc(p.category || '')}</small></span>
        <span class="drama-badge ${current ? 'is-current' : ''}">${badgeText}</span>
      </button>
    `;
    };
    sidebarContent.innerHTML = `
      <div class="drama-side-tools">
        <input id="drama-prop-search" class="drama-input" type="search" placeholder="搜道具…" value="${esc(state.propFilter)}">
      </div>
      ${inChapter.length ? `
        <div class="drama-side-section">
          <div class="drama-side-label">第 ${state.sbChapterId} 章涉及 (${inChapter.length})</div>
          <div class="drama-side-list">${inChapter.map((p) => renderPropBtn(p, true)).join('')}</div>
        </div>
      ` : ''}
      <div class="drama-side-section">
        <div class="drama-side-label">${inChapter.length ? `其他道具 (${others.length})` : `全部道具 (${others.length})`}</div>
        <div class="drama-side-list">${others.map((p) => renderPropBtn(p, false)).join('')}</div>
      </div>
    `;
    sidebarContent.querySelector('#drama-prop-search')?.addEventListener('input', (e) => {
      state.propFilter = e.target.value;
      renderSidebar();
    });
    sidebarContent.querySelectorAll('[data-prop-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedPropId = btn.dataset.propId;
        render();
      });
    });
    return;
  }

  if (sidebarContent) sidebarContent.innerHTML = '';
}

async function ensureFlowVoices() {
  if (state.flowVoicesLoaded) return;
  state.flowVoicesLoaded = true;
  try {
    const data = await apiRequestJson('/api/flow-voices');
    if (Array.isArray(data?.voices)) {
      state.flowVoices = data.voices;
      if (state.subtab === 'characters' && state.bundle) renderCharactersStage();
    }
  } catch {
    // Ignore optional voice list fetch failure
  }
}

function getVariantSixViewUrl(v) {
  return String(v?.sixViewUrl || v?.refImageUrl || '').trim();
}

// 视图标签取自 bundle.viewStructures（服务端 drama-character-views.mjs 单源）；人形/缺省回落「六视图」。
function getVariantViewLabel(v) {
  const views = state.bundle?.viewStructures;
  const entry = Array.isArray(views) ? views.find((item) => item.id === v?.viewLayout) : null;
  return entry?.sheetLabel || '六视图';
}

function formatVoiceReadout(voiceId, voiceStyle) {
  if (!voiceId && !voiceStyle) return '';
  const meta = voiceId ? state.flowVoices.find((item) => item.id === voiceId) : null;
  const label = voiceId ? (meta ? `${meta.id} · ${meta.traitZh}` : voiceId) : '';
  return [label, voiceStyle].filter(Boolean).join(' — ');
}

const WHITE_MODEL_TEMPLATES = [
  { id: 'humanoid', label: '人形', defaultHeight: 1.75 },
  { id: 'fox', label: '三尾妖狐', defaultHeight: 5.2, aspect: [0.865, 1.442], defaultTails: 3 },
  { id: 'quadruped', label: '四足兽', defaultHeight: 2.2, aspect: [0.75, 1.40], defaultTails: 1 },
  { id: 'golem', label: '机关傀儡', defaultHeight: 8.8, aspect: [0.50, 0.32] },
  { id: 'hydra', label: '双头巨蟒', defaultHeight: 7.0, aspect: [0.786, 1.143], defaultHeads: 2 },
  { id: 'serpent', label: '巨蟒', defaultHeight: 4.5, aspect: [0.786, 1.143], defaultHeads: 1 },
  { id: 'flying', label: '飞禽', defaultHeight: 3.2, aspect: [1.45, 1.10] },
];

const WHITE_MODEL_TEMPLATE_LABELS = Object.fromEntries([
  ...WHITE_MODEL_TEMPLATES.map((t) => [t.id, t.label]),
  ['beast', '四足兽'],
  ['puppet', '机关傀儡'],
  ['python', '巨蟒'],
  ['snake', '蛇'],
  ['bird', '飞禽'],
  ['dragon', '飞龙'],
]);

const WHITE_MODEL_BUILDS = [
  { id: 'average', label: '标准' },
  { id: 'male', label: '男性' },
  { id: 'female', label: '女性' },
  { id: 'slim', label: '清瘦' },
  { id: 'child', label: '幼态' },
  { id: 'elder', label: '老年' },
  { id: 'broad', label: '魁梧' },
];

const BODY_SPEC_KEYS = ['template', 'height', 'build', 'color', 'size', 'tails', 'heads'];

function canonicalTemplateId(raw) {
  const key = String(raw || 'humanoid').trim().toLowerCase();
  if (key === 'beast') return 'quadruped';
  if (key === 'puppet') return 'golem';
  if (key === 'python' || key === 'snake') return 'serpent';
  if (key === 'bird' || key === 'dragon') return 'flying';
  return WHITE_MODEL_TEMPLATES.some((t) => t.id === key) ? key : 'humanoid';
}

function defaultSizeForTemplate(templateId, height) {
  const meta = WHITE_MODEL_TEMPLATES.find((t) => t.id === templateId);
  if (!meta?.aspect) return null;
  const h = Number.isFinite(Number(height)) && Number(height) >= 0.3 ? Number(height) : meta.defaultHeight;
  return [
    Math.round(meta.aspect[0] * h * 100) / 100,
    Math.round(meta.aspect[1] * h * 100) / 100,
    Math.round(h * 100) / 100,
  ];
}

function hasVariantBodyOverrides(variant) {
  return Boolean(variant && BODY_SPEC_KEYS.some((k) => k !== 'color' && variant[k] !== undefined));
}

function resolveEffectiveBodySpec(ch, variant) {
  const template = canonicalTemplateId(variant?.template || ch?.template || 'humanoid');
  const rawHeight = variant?.height ?? ch?.height;
  const height = Number.isFinite(Number(rawHeight)) ? Number(rawHeight) : null;
  const build = String(variant?.build ?? ch?.build ?? '').trim().toLowerCase();
  const color = typeof (variant?.color ?? ch?.color) === 'string' ? String(variant?.color ?? ch?.color).trim().toLowerCase() : '';
  const rawSize = Array.isArray(variant?.size) ? variant.size : (Array.isArray(ch?.size) ? ch.size : null);
  const size = rawSize && rawSize.length === 3 ? rawSize.map(Number) : (template !== 'humanoid' ? defaultSizeForTemplate(template, height) : null);
  const tails = variant?.tails ?? ch?.tails ?? (template === 'fox' ? 3 : template === 'quadruped' ? 1 : undefined);
  const heads = variant?.heads ?? ch?.heads ?? (template === 'hydra' ? 2 : template === 'serpent' ? 1 : undefined);
  return { template, height, build, color, size, tails, heads };
}

function formatBodySpecReadout(ch, variant) {
  const spec = resolveEffectiveBodySpec(ch, variant);
  const parts = [];
  if (spec.template !== 'humanoid') parts.push(WHITE_MODEL_TEMPLATE_LABELS[spec.template] || spec.template);
  if (spec.height !== null) parts.push(`${spec.height}m`);
  if (spec.size && spec.template !== 'humanoid') parts.push(`${spec.size.join('×')}m`);
  else if (spec.build) parts.push(WHITE_MODEL_BUILDS.find((b) => b.id === spec.build)?.label || spec.build);
  return parts.length ? `白模 ${parts.join(' · ')}` : '';
}

function renderTemplateOptions(selected) {
  return WHITE_MODEL_TEMPLATES
    .map((t) => `<option value="${t.id}"${t.id === selected ? ' selected' : ''}>${t.label}</option>`)
    .join('');
}

function renderBuildOptions(selected, includeEmpty = false) {
  const head = includeEmpty ? `<option value=""${!selected ? ' selected' : ''}>未设</option>` : '';
  return head + WHITE_MODEL_BUILDS
    .map((b) => `<option value="${b.id}"${b.id === selected ? ' selected' : ''}>${b.label}</option>`)
    .join('');
}

async function saveCharacterBodySpecs(charId, patch) {
  if (!state.activeSlug) return null;
  const slug = encodeURIComponent(state.activeSlug);
  const url = `/api/drama/projects/${slug}/characters/${encodeURIComponent(charId)}`;
  const response = await fetch(url, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const data = await response.json().catch(() => ({}));
  let updated = data?.character;
  if (response.status === 404 && data?.error === 'NOT_FOUND' && data?.message === '接口不存在') {
    // 兼容尚未重启的旧进程：回退整表 PUT
    const nextChars = (state.bundle?.characters || []).map((c) => {
      if (c.id !== charId) return c;
      const apply = (obj) => {
        const next = { ...obj };
        for (const k of BODY_SPEC_KEYS) {
          if (!(k in patch)) continue;
          if (patch[k] === null || patch[k] === '') delete next[k];
          else next[k] = patch[k];
        }
        return next;
      };
      if (patch.variantId) {
        return {
          ...c,
          variants: (c.variants || []).map((v) => {
            if (v.id !== patch.variantId) return v;
            if (!patch.clearVariantSpecs) return apply(v);
            const cleaned = { ...v };
            for (const k of BODY_SPEC_KEYS) delete cleaned[k];
            return cleaned;
          }),
        };
      }
      return apply(c);
    });
    const putRes = await apiRequestJson(`/api/drama/projects/${slug}/characters`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ characters: nextChars }),
    });
    if (Array.isArray(putRes?.characters)) {
      state.bundle.characters = putRes.characters;
      updated = putRes.characters.find((c) => c.id === charId);
    }
  } else if (!response.ok) {
    throw new Error(data.message || `保存失败（HTTP ${response.status}）`);
  }
  if (updated && Array.isArray(state.bundle?.characters)) {
    const idx = state.bundle.characters.findIndex((c) => c.id === charId);
    if (idx >= 0) state.bundle.characters[idx] = updated;
    const badge = sidebarContent?.querySelector(`[data-char-height-badge="${CSS.escape(charId)}"]`);
    if (badge) {
      const hasH = Number.isFinite(Number(updated.height));
      badge.hidden = !hasH;
      badge.textContent = hasH ? `${Number(updated.height)}m` : '';
    }
  }
  return updated;
}

function buildSpecPatchFromInputs({ template, heightRaw, build, sizeWRaw, sizeLRaw, sizeHRaw, tailsRaw, headsRaw }) {
  const tpl = canonicalTemplateId(template);
  const hNum = Number(heightRaw);
  const patch = { template: tpl };
  if (Number.isFinite(hNum) && hNum >= 0.3 && hNum <= 30) {
    patch.height = Math.round(hNum * 100) / 100;
  }
  if (tpl === 'humanoid' || tpl === 'golem') {
    patch.build = String(build || '').trim() || (tpl === 'golem' ? 'broad' : 'average');
  } else {
    patch.build = null;
  }
  if (tpl !== 'humanoid') {
    const w = Number(sizeWRaw);
    const l = Number(sizeLRaw);
    const h = Number(sizeHRaw);
    if (Number.isFinite(w) && w >= 0.2 && Number.isFinite(l) && l >= 0.2 && Number.isFinite(h) && h >= 0.2) {
      patch.size = [Math.round(w * 100) / 100, Math.round(l * 100) / 100, Math.round(h * 100) / 100];
      patch.height = patch.size[2];
    } else if (patch.height) {
      patch.size = defaultSizeForTemplate(tpl, patch.height);
    }
    if (tpl === 'fox' || tpl === 'quadruped') {
      const t = Math.round(Number(tailsRaw));
      patch.tails = Number.isInteger(t) && t >= 1 && t <= 9 ? t : (tpl === 'fox' ? 3 : 1);
      patch.heads = null;
    } else if (tpl === 'serpent' || tpl === 'hydra') {
      const hd = Math.round(Number(headsRaw));
      patch.heads = Number.isInteger(hd) && hd >= 1 && hd <= 4 ? hd : (tpl === 'hydra' ? 2 : 1);
      patch.tails = null;
    } else {
      patch.tails = null;
      patch.heads = null;
    }
  } else {
    patch.size = null;
    patch.tails = null;
    patch.heads = null;
  }
  return patch;
}

function renderCharactersTableStage() {
  const { characters } = state.bundle;
  const { isCurrentChar, isStoryboardChar } = getCurrentChapterMatchSets();
  const q = state.charFilter.trim().toLowerCase();
  const filtered = characters.filter((c) => {
    if (!q) return true;
    const aliases = (c.aliases || []).join(' ').toLowerCase();
    return c.name.toLowerCase().includes(q) || (c.role || '').toLowerCase().includes(q) || aliases.includes(q);
  });
  const inChapter = filtered.filter(isCurrentChar).sort((a, b) => compareChapterCharacters(a, b, isStoryboardChar));
  const others = filtered.filter((c) => !isCurrentChar(c)).sort(compareCharactersByCategory);
  const rowsList = [...inChapter, ...others];

  const renderNonHumanCells = (c, spec) => {
    const isNonHuman = spec.template !== 'humanoid';
    if (!isNonHuman) return '<span class="drama-muted">—</span>';
    const [w, l, h] = spec.size || defaultSizeForTemplate(spec.template, spec.height) || [1, 1, 1];
    const extraCount = (spec.template === 'fox' || spec.template === 'quadruped')
      ? `<label class="drama-inline-num"><span>尾</span><input type="number" class="drama-input drama-spec-num is-tiny" min="1" max="9" step="1" data-row-field="tails" value="${esc(spec.tails ?? (spec.template === 'fox' ? 3 : 1))}"></label>`
      : (spec.template === 'serpent' || spec.template === 'hydra')
        ? `<label class="drama-inline-num"><span>头</span><input type="number" class="drama-input drama-spec-num is-tiny" min="1" max="4" step="1" data-row-field="heads" value="${esc(spec.heads ?? (spec.template === 'hydra' ? 2 : 1))}"></label>`
        : '';
    return `
      <div class="drama-nonhuman-inputs">
        <label class="drama-inline-num"><span>宽</span><input type="number" class="drama-input drama-spec-num" min="0.2" max="50" step="0.1" data-row-field="sizeW" value="${esc(w)}"></label>
        <label class="drama-inline-num"><span>长</span><input type="number" class="drama-input drama-spec-num" min="0.2" max="50" step="0.1" data-row-field="sizeL" value="${esc(l)}"></label>
        <label class="drama-inline-num"><span>高</span><input type="number" class="drama-input drama-spec-num" min="0.2" max="30" step="0.1" data-row-field="sizeH" value="${esc(h)}"></label>
        ${extraCount}
      </div>
    `;
  };

  const rowsHtml = rowsList.map((c) => {
    const spec = resolveEffectiveBodySpec(c, null);
    const varOverrides = (c.variants || []).filter(hasVariantBodyOverrides);
    const inCh = isCurrentChar(c);
    const buildDisabled = spec.template !== 'humanoid' && spec.template !== 'golem';
    return `
      <tr data-char-row="${esc(c.id)}">
        <td class="col-char-name">
          <div class="drama-char-row-title">
            <button type="button" class="drama-chip-link drama-char-jump" data-jump-detail="${esc(c.id)}">${esc(c.name)}</button>
            <span class="drama-badge is-category" data-category="${characterCategory(c)}">${characterCategoryLabel(c)}</span>
            ${inCh ? '<span class="drama-badge is-current">本章</span>' : ''}
          </div>
          ${varOverrides.length ? `<div class="drama-char-row-variants">${varOverrides.map((v) => `${esc(v.name)} ${v.height ?? spec.height ?? ''}m`).join(' · ')}</div>` : ''}
        </td>
        <td>
          <select class="drama-select drama-spec-select" data-row-field="template" aria-label="${esc(c.name)} 形态">${renderTemplateOptions(spec.template)}</select>
        </td>
        <td>
          <input type="number" class="drama-input drama-spec-num" data-row-field="height" min="0.3" max="30" step="0.05" value="${spec.height ?? ''}" placeholder="1.75" aria-label="${esc(c.name)} 身高">
        </td>
        <td>
          <select class="drama-select drama-spec-select" data-row-field="build" aria-label="${esc(c.name)} 体型"${buildDisabled ? ' disabled' : ''}>${renderBuildOptions(spec.build, true)}</select>
        </td>
        <td class="col-nonhuman">${renderNonHumanCells(c, spec)}</td>
        <td>
          <button type="button" class="drama-btn-mini" data-row-3d="${esc(c.id)}">3D</button>
        </td>
      </tr>
    `;
  }).join('');

  stageBody.innerHTML = `
    <div class="drama-char-table-head">
      <div class="drama-char-table-title">
        <h2>角色白模规格总表</h2>
        <span class="drama-badge num">${rowsList.length} 名</span>
      </div>
      <button type="button" class="drama-btn-mini" id="drama-char-detail-back">返回详情</button>
    </div>
    <div class="drama-table-wrap">
      <table class="drama-table drama-char-table">
        <thead>
          <tr>
            <th>角色</th>
            <th>形态模板</th>
            <th>身高 (m)</th>
            <th>体型</th>
            <th>非人定制（宽 × 长 × 高 / 尾·头）</th>
            <th>对照</th>
          </tr>
        </thead>
        <tbody>${rowsHtml || '<tr><td colspan="6" class="drama-muted">无匹配角色</td></tr>'}</tbody>
      </table>
    </div>
  `;

  stageBody.querySelector('#drama-char-detail-back')?.addEventListener('click', () => {
    state.charTableMode = false;
    renderSidebar();
    renderCharactersStage();
  });

  stageBody.querySelectorAll('[data-jump-detail]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedCharId = btn.dataset.jumpDetail;
      state.selectedVariantId = '';
      state.charSpecScope = 'auto';
      state.charTableMode = false;
      renderSidebar();
      renderCharactersStage();
    });
  });

  const bindRowInputs = (row) => {
    const charId = row.dataset.charRow;
    const ch = state.bundle.characters.find((x) => x.id === charId);
    if (!ch) return;
    const get = (field) => row.querySelector(`[data-row-field="${field}"]`);
    const saveRow = async (sourceField) => {
      const tplEl = get('template');
      const hEl = get('height');
      const buildEl = get('build');
      const tpl = canonicalTemplateId(tplEl?.value);
      const meta = WHITE_MODEL_TEMPLATES.find((t) => t.id === tpl);
      let heightVal = Number(hEl?.value);

      if (sourceField === 'template') {
        if (tpl !== 'humanoid' && (!Number.isFinite(heightVal) || heightVal < 2.2)) {
          heightVal = meta?.defaultHeight || 5.0;
          if (hEl) hEl.value = String(heightVal);
        } else if (tpl === 'humanoid' && Number.isFinite(heightVal) && heightVal > 2.6) {
          heightVal = 1.75;
          if (hEl) hEl.value = String(heightVal);
        }
        const defSize = tpl !== 'humanoid' ? defaultSizeForTemplate(tpl, heightVal) : null;
        const specNext = {
          template: tpl,
          height: heightVal,
          build: tpl === 'golem' ? 'broad' : (buildEl?.value || 'average'),
          size: defSize,
          tails: meta?.defaultTails,
          heads: meta?.defaultHeads,
        };
        if (buildEl) {
          buildEl.disabled = tpl !== 'humanoid' && tpl !== 'golem';
          if (tpl === 'golem' && !buildEl.value) buildEl.value = 'broad';
        }
        const nonHumanCell = row.querySelector('.col-nonhuman');
        if (nonHumanCell) nonHumanCell.innerHTML = renderNonHumanCells(ch, specNext);
        bindNonHumanListeners();
      } else if (sourceField === 'height' && tpl !== 'humanoid') {
        const curH = Number(get('sizeH')?.value);
        const curW = Number(get('sizeW')?.value);
        const curL = Number(get('sizeL')?.value);
        if (Number.isFinite(heightVal) && heightVal >= 0.3) {
          const scaled = (curH > 0.2 && curW > 0.2 && curL > 0.2)
            ? [curW * (heightVal / curH), curL * (heightVal / curH), heightVal]
            : defaultSizeForTemplate(tpl, heightVal);
          if (scaled) {
            if (get('sizeW')) get('sizeW').value = String(Math.round(scaled[0] * 100) / 100);
            if (get('sizeL')) get('sizeL').value = String(Math.round(scaled[1] * 100) / 100);
            if (get('sizeH')) get('sizeH').value = String(Math.round(scaled[2] * 100) / 100);
          }
        }
      } else if (sourceField === 'sizeH' && tpl !== 'humanoid') {
        const sh = Number(get('sizeH')?.value);
        if (Number.isFinite(sh) && sh >= 0.3 && hEl) hEl.value = String(sh);
      }

      const patch = buildSpecPatchFromInputs({
        template: tpl,
        heightRaw: hEl?.value,
        build: buildEl?.value,
        sizeWRaw: get('sizeW')?.value,
        sizeLRaw: get('sizeL')?.value,
        sizeHRaw: get('sizeH')?.value,
        tailsRaw: get('tails')?.value,
        headsRaw: get('heads')?.value,
      });
      try {
        await saveCharacterBodySpecs(charId, patch);
        setStatus(`已保存 ${ch.name}`);
      } catch (err) {
        setStatus(err.message, true);
      }
    };

    const bindNonHumanListeners = () => {
      for (const field of ['sizeW', 'sizeL', 'sizeH', 'tails', 'heads']) {
        get(field)?.addEventListener('change', () => void saveRow(field));
      }
    };

    for (const field of ['template', 'height', 'build']) {
      get(field)?.addEventListener('change', () => void saveRow(field));
    }
    bindNonHumanListeners();
    row.querySelector('[data-row-3d]')?.addEventListener('click', async (e) => {
      const patch = buildSpecPatchFromInputs({
        template: get('template')?.value,
        heightRaw: get('height')?.value,
        build: get('build')?.value,
        sizeWRaw: get('sizeW')?.value,
        sizeLRaw: get('sizeL')?.value,
        sizeHRaw: get('sizeH')?.value,
        tailsRaw: get('tails')?.value,
        headsRaw: get('heads')?.value,
      });
      await openCharSpecPreview3D({ ...ch, ...patch }, e.currentTarget);
    });
  };

  stageBody.querySelectorAll('[data-char-row]').forEach(bindRowInputs);
}

async function openCharSpecPreview3D(primarySpec, opener) {
  if (activeLightboxCleanup) activeLightboxCleanup();
  const { openCharacterWhiteModelViewer } = await import('./hgame-drama-char-3d.js');
  const all = (state.bundle?.characters || []).map((c) => ({ ...c, ...resolveEffectiveBodySpec(c, null) }));
  activeLightboxCleanup = openCharacterWhiteModelViewer({
    primary: primarySpec,
    allCharacters: all,
    opener,
  });
}

function renderCharactersStage() {
  void ensureFlowVoices();
  if (state.charTableMode) {
    renderCharactersTableStage();
    return;
  }
  const ch = state.bundle.characters.find((c) => c.id === state.selectedCharId) || state.bundle.characters[0];
  if (!ch) {
    stageBody.innerHTML = '<div class="hgame-empty">暂无角色</div>';
    return;
  }
  state.selectedCharId = ch.id;
  const variants = Array.isArray(ch.variants) && ch.variants.length > 0
    ? ch.variants
    : [{ id: 'v_default', name: '基础造型', prompt: '', sixViewUrl: '', refImageUrl: '' }];
  const activeVariant = variants.find((v) => v.id === state.selectedVariantId) || variants[0];
  state.selectedVariantId = activeVariant.id;

  const variantOverrides = hasVariantBodyOverrides(activeVariant);
  const scope = state.charSpecScope === 'variant' || (state.charSpecScope === 'auto' && variantOverrides) ? 'variant' : 'char';
  const spec = scope === 'variant' ? resolveEffectiveBodySpec(ch, activeVariant) : resolveEffectiveBodySpec(ch, null);
  const isNonHuman = spec.template !== 'humanoid';
  const [szW, szL, szH] = spec.size || defaultSizeForTemplate(spec.template, spec.height) || [1, 1, 1];

  const sixViewUrl = getVariantSixViewUrl(activeVariant);
  const viewLabel = getVariantViewLabel(activeVariant);
  const aliases = Array.isArray(ch.aliases) ? ch.aliases.map((a) => String(a || '').trim()).filter(Boolean) : [];
  const voiceText = formatVoiceReadout(ch.voiceId, ch.voiceStyle);
  const bodyText = formatBodySpecReadout(ch, activeVariant);
  const promptText = String(activeVariant.prompt || '').trim();

  stageBody.innerHTML = `
    <div class="drama-char-workbench">
      <header class="drama-char-profile">
        <div class="drama-char-profile-head">
          <h2 id="dc-title">${esc(ch.name)}</h2>
          <span class="drama-char-meta-pill is-category" data-category="${characterCategory(ch)}">${characterCategoryLabel(ch)}</span>
          ${bodyText ? `<span class="drama-char-meta-pill" id="dc-body-pill">${esc(bodyText)}</span>` : ''}
          ${voiceText ? `<span class="drama-char-meta-pill drama-char-voice-pill">${esc(voiceText)}</span>` : ''}
          <button type="button" class="drama-btn-mini" id="dc-open-table">身高总表</button>
        </div>
        ${ch.origin ? `<div class="drama-char-origin">${esc(ch.origin)}</div>` : ''}
        ${aliases.length ? `<div class="drama-char-aliases">别名：${esc(aliases.join('、'))}</div>` : ''}
        <form class="drama-char-spec-bar" id="dc-spec-form">
          ${variants.length > 1 || variantOverrides ? `
            <select class="drama-select drama-spec-select" id="dc-spec-scope" aria-label="设定范围">
              <option value="char"${scope === 'char' ? ' selected' : ''}>角色默认</option>
              <option value="variant"${scope === 'variant' ? ' selected' : ''}>仅「${esc(activeVariant.name)}」</option>
            </select>
          ` : ''}
          <label class="drama-spec-field"><span>形态</span><select class="drama-select drama-spec-select" data-spec-field="template">${renderTemplateOptions(spec.template)}</select></label>
          <label class="drama-spec-field"><span>身高(m)</span><input type="number" class="drama-input drama-spec-num" data-spec-field="height" min="0.3" max="30" step="0.05" value="${spec.height ?? ''}" placeholder="1.75"></label>
          <label class="drama-spec-field" data-spec-build-wrap${spec.template === 'humanoid' || spec.template === 'golem' ? '' : ' hidden'}><span>体型</span><select class="drama-select drama-spec-select" data-spec-field="build">${renderBuildOptions(spec.build, true)}</select></label>
          <div class="drama-nonhuman-inputs" data-spec-nonhuman-wrap${isNonHuman ? '' : ' hidden'}>
            <label class="drama-inline-num"><span>宽</span><input type="number" class="drama-input drama-spec-num" data-spec-field="sizeW" min="0.2" max="50" step="0.1" value="${esc(szW)}"></label>
            <label class="drama-inline-num"><span>长</span><input type="number" class="drama-input drama-spec-num" data-spec-field="sizeL" min="0.2" max="50" step="0.1" value="${esc(szL)}"></label>
            <label class="drama-inline-num"><span>高</span><input type="number" class="drama-input drama-spec-num" data-spec-field="sizeH" min="0.2" max="30" step="0.1" value="${esc(szH)}"></label>
            <label class="drama-inline-num" data-spec-tails-wrap${spec.template === 'fox' || spec.template === 'quadruped' ? '' : ' hidden'}><span>尾数</span><input type="number" class="drama-input drama-spec-num is-tiny" data-spec-field="tails" min="1" max="9" step="1" value="${esc(spec.tails ?? (spec.template === 'fox' ? 3 : 1))}"></label>
            <label class="drama-inline-num" data-spec-heads-wrap${spec.template === 'serpent' || spec.template === 'hydra' ? '' : ' hidden'}><span>头数</span><input type="number" class="drama-input drama-spec-num is-tiny" min="1" max="4" step="1" data-spec-field="heads" value="${esc(spec.heads ?? (spec.template === 'hydra' ? 2 : 1))}"></label>
          </div>
          <button type="submit" class="drama-btn-mini is-primary" id="dc-spec-save">保存规格</button>
          <button type="button" class="drama-btn-mini" id="dc-preview-3d">3D对照</button>
          ${scope === 'variant' && variantOverrides ? '<button type="button" class="drama-btn-mini" id="dc-spec-clear">恢复默认</button>' : ''}
        </form>
      </header>

      <section class="drama-char-states" aria-label="角色状态展示">
        <div class="character-mode-tabs drama-char-state-tabs" role="tablist" aria-label="角色状态">
          ${variants.map((v) => {
            const active = v.id === activeVariant.id;
            const hasImg = Boolean(getVariantSixViewUrl(v));
            return `<button type="button" class="character-mode-tab drama-char-state-pill ${hasImg ? 'has-image' : ''}" role="tab" data-dc-variant="${esc(v.id)}" aria-selected="${active}" tabindex="${active ? 0 : -1}">${esc(v.name || '未命名状态')}</button>`;
          }).join('')}
        </div>

        <div class="drama-prompt-readonly ${promptText ? '' : 'is-empty'}">${promptText ? esc(promptText) : '暂无提示词'}</div>

        <div class="asset-ai-results">
          ${sixViewUrl ? `
            <article class="asset-ai-card">
              <a class="asset-ai-image-link" href="${esc(sixViewUrl)}" target="_blank" rel="noopener" title="${esc(`${ch.name} · ${activeVariant.name} ${viewLabel}`)}">
                <img src="${esc(sixViewUrl)}" alt="${esc(`${ch.name} · ${activeVariant.name} 影视${viewLabel}`)}" loading="lazy" decoding="async">
              </a>
            </article>
          ` : `<div class="asset-ai-form-empty">暂无「${esc(activeVariant.name || '当前状态')}」${viewLabel}</div>`}
        </div>
      </section>
    </div>
  `;

  stageBody.querySelector('#dc-open-table')?.addEventListener('click', () => {
    state.charTableMode = true;
    renderSidebar();
    renderCharactersStage();
  });

  stageBody.querySelector('#dc-spec-scope')?.addEventListener('change', (e) => {
    state.charSpecScope = e.target.value;
    renderCharactersStage();
  });

  const form = stageBody.querySelector('#dc-spec-form');
  const getF = (name) => form?.querySelector(`[data-spec-field="${name}"]`);
  getF('template')?.addEventListener('change', () => {
    const tpl = canonicalTemplateId(getF('template')?.value);
    const meta = WHITE_MODEL_TEMPLATES.find((t) => t.id === tpl);
    let h = Number(getF('height')?.value);
    if (tpl !== 'humanoid' && (!Number.isFinite(h) || h < 2.2)) {
      h = meta?.defaultHeight || 5.0;
      if (getF('height')) getF('height').value = String(h);
    } else if (tpl === 'humanoid' && Number.isFinite(h) && h > 2.6) {
      h = 1.75;
      if (getF('height')) getF('height').value = String(h);
    }
    const buildWrap = form.querySelector('[data-spec-build-wrap]');
    const nhWrap = form.querySelector('[data-spec-nonhuman-wrap]');
    const tailsWrap = form.querySelector('[data-spec-tails-wrap]');
    const headsWrap = form.querySelector('[data-spec-heads-wrap]');
    if (buildWrap) buildWrap.hidden = tpl !== 'humanoid' && tpl !== 'golem';
    if (nhWrap) nhWrap.hidden = tpl === 'humanoid';
    if (tailsWrap) tailsWrap.hidden = tpl !== 'fox' && tpl !== 'quadruped';
    if (headsWrap) headsWrap.hidden = tpl !== 'serpent' && tpl !== 'hydra';
    if (tpl !== 'humanoid') {
      const defSize = defaultSizeForTemplate(tpl, h);
      if (defSize) {
        if (getF('sizeW')) getF('sizeW').value = String(defSize[0]);
        if (getF('sizeL')) getF('sizeL').value = String(defSize[1]);
        if (getF('sizeH')) getF('sizeH').value = String(defSize[2]);
      }
      if (meta?.defaultTails && getF('tails')) getF('tails').value = String(meta.defaultTails);
      if (meta?.defaultHeads && getF('heads')) getF('heads').value = String(meta.defaultHeads);
    }
  });

  getF('height')?.addEventListener('change', () => {
    const tpl = canonicalTemplateId(getF('template')?.value);
    const h = Number(getF('height')?.value);
    if (tpl === 'humanoid' || !Number.isFinite(h) || h < 0.3) return;
    const curW = Number(getF('sizeW')?.value);
    const curL = Number(getF('sizeL')?.value);
    const curH = Number(getF('sizeH')?.value);
    const scaled = (curH > 0.2 && curW > 0.2 && curL > 0.2)
      ? [curW * (h / curH), curL * (h / curH), h]
      : defaultSizeForTemplate(tpl, h);
    if (scaled) {
      if (getF('sizeW')) getF('sizeW').value = String(Math.round(scaled[0] * 100) / 100);
      if (getF('sizeL')) getF('sizeL').value = String(Math.round(scaled[1] * 100) / 100);
      if (getF('sizeH')) getF('sizeH').value = String(Math.round(scaled[2] * 100) / 100);
    }
  });

  getF('sizeH')?.addEventListener('change', () => {
    const sh = Number(getF('sizeH')?.value);
    if (Number.isFinite(sh) && sh >= 0.3 && getF('height')) getF('height').value = String(sh);
  });

  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = form.querySelector('#dc-spec-save');
    if (saveBtn) saveBtn.disabled = true;
    try {
      const patch = buildSpecPatchFromInputs({
        template: getF('template')?.value,
        heightRaw: getF('height')?.value,
        build: getF('build')?.value,
        sizeWRaw: getF('sizeW')?.value,
        sizeLRaw: getF('sizeL')?.value,
        sizeHRaw: getF('sizeH')?.value,
        tailsRaw: getF('tails')?.value,
        headsRaw: getF('heads')?.value,
      });
      if (scope === 'variant') patch.variantId = activeVariant.id;
      await saveCharacterBodySpecs(ch.id, patch);
      setStatus(`已保存 ${ch.name}${scope === 'variant' ? `（${activeVariant.name}）` : ''} 白模规格`);
      renderCharactersStage();
    } catch (err) {
      setStatus(err.message, true);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  });

  form?.querySelector('#dc-preview-3d')?.addEventListener('click', async (e) => {
    const patch = buildSpecPatchFromInputs({
      template: getF('template')?.value,
      heightRaw: getF('height')?.value,
      build: getF('build')?.value,
      sizeWRaw: getF('sizeW')?.value,
      sizeLRaw: getF('sizeL')?.value,
      sizeHRaw: getF('sizeH')?.value,
      tailsRaw: getF('tails')?.value,
      headsRaw: getF('heads')?.value,
    });
    const label = scope === 'variant' ? `${ch.name}（${activeVariant.name}）` : ch.name;
    await openCharSpecPreview3D({ ...ch, ...patch, name: label }, e.currentTarget);
  });

  form?.querySelector('#dc-spec-clear')?.addEventListener('click', async () => {
    try {
      await saveCharacterBodySpecs(ch.id, { variantId: activeVariant.id, clearVariantSpecs: true });
      state.charSpecScope = 'char';
      setStatus(`已恢复 ${ch.name}（${activeVariant.name}）默认规格`);
      renderCharactersStage();
    } catch (err) {
      setStatus(err.message, true);
    }
  });

  stageBody.querySelectorAll('[data-dc-variant]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedVariantId = btn.dataset.dcVariant;
      state.charSpecScope = 'auto';
      renderCharactersStage();
    });
  });
}

function renderScenesStage() {
  const sc = state.bundle.scenes.find((s) => s.id === state.selectedSceneId) || state.bundle.scenes[0];
  if (!sc) {
    stageBody.innerHTML = '<div class="hgame-empty">暂无场景</div>';
    return;
  }
  state.selectedSceneId = sc.id;
  const states = Array.isArray(sc.states) && sc.states.length > 0
    ? sc.states
    : [{ id: 's_default', name: '常规', prompt: '', refImageUrl: '' }];
  const activeState = states.find((st) => st.id === state.selectedSceneStateId) || states[0];
  state.selectedSceneStateId = activeState.id;

  const promptText = String(activeState.prompt || '').trim();
  const generationPrompt = String(activeState.generationPrompt || '').trim();
  const lighting = String(activeState.lighting || '').trim();
  const imgUrl = String(activeState.refImageUrl || '').trim();
  const whiteModelUrl = String(activeState.whiteModelUrl || '').trim();
  const whiteModelFile = String(activeState.whiteModelFile || '').trim();
  const whiteModelPrompt = String(activeState.whiteModelPrompt || '').trim();
  const hasMultipleStates = states.length > 1;
  const sceneLabel = `${sc.name}${hasMultipleStates ? ` · ${activeState.name}` : ''}`;

  stageBody.innerHTML = `
    <div class="drama-char-workbench">
      <header class="drama-char-profile">
        <div class="drama-char-profile-head">
          <h2 id="ds-title">${esc(sc.name)}</h2>
          ${whiteModelFile ? `<button type="button" class="asset-model-action" id="ds-preview-3d" data-wm-glb="${esc(mediaBust(whiteModelFile.replace(/\.blend$/i, '.glb')))}" data-wm-meta="${esc(mediaBust(whiteModelFile.replace(/base\.blend$/i, 'objects.json')))}" data-wm-label="${esc(`${sceneLabel} 白模`)}">3D 预览</button>` : ''}
        </div>
      </header>

      <section class="drama-char-states" aria-label="场景状态展示">
        ${hasMultipleStates ? `
          <div class="character-mode-tabs drama-char-state-tabs" role="tablist" aria-label="场景状态">
            ${states.map((st) => {
              const active = st.id === activeState.id;
              const hasImg = Boolean(String(st.refImageUrl || '').trim());
              return `<button type="button" class="character-mode-tab drama-char-state-pill ${hasImg ? 'has-image' : ''}" role="tab" data-ds-state="${esc(st.id)}" aria-selected="${active}" tabindex="${active ? 0 : -1}">${esc(st.name || '默认状态')}</button>`;
            }).join('')}
          </div>
        ` : ''}

        <div class="drama-prompt-readonly ${promptText ? '' : 'is-empty'}">${promptText ? esc(promptText) : '暂无提示词'}</div>
        ${generationPrompt ? `
          <details>
            <summary>生图提示词</summary>
            <div class="drama-prompt-readonly">${esc(generationPrompt)}</div>
          </details>
        ` : ''}
        ${lighting ? `
          <details>
            <summary>光照锁定</summary>
            <div class="drama-prompt-readonly">${esc(lighting)}</div>
          </details>
        ` : ''}
        ${whiteModelPrompt ? `
          <details>
            <summary>白模说明</summary>
            <div class="drama-prompt-readonly">${esc(whiteModelPrompt)}</div>
          </details>
        ` : ''}

        <div class="asset-ai-results">
          ${imgUrl ? `
            <article class="asset-ai-card">
              <a class="asset-ai-image-link" href="${esc(imgUrl)}" target="_blank" rel="noopener" title="${esc(sceneLabel)}">
                <img src="${esc(imgUrl)}" alt="${esc(`${sceneLabel} 场景图`)}" loading="lazy" decoding="async">
              </a>
            </article>
          ` : `<div class="asset-ai-form-empty">${hasMultipleStates ? `暂无「${esc(activeState.name || '当前状态')}」场景图` : '暂无场景图'}</div>`}
          ${whiteModelUrl ? `
            <article class="asset-ai-card">
              ${whiteModelFile ? `
                <button type="button" class="asset-ai-image-link drama-wm-open" title="${esc(`${sceneLabel} 白模 · 3D 预览`)}" aria-label="${esc(`${sceneLabel} 白模 3D 预览`)}" data-wm-glb="${esc(mediaBust(whiteModelFile.replace(/\.blend$/i, '.glb')))}" data-wm-meta="${esc(mediaBust(whiteModelFile.replace(/base\.blend$/i, 'objects.json')))}" data-wm-label="${esc(`${sceneLabel} 白模`)}">
                  <img src="${esc(mediaBust(whiteModelUrl))}" alt="${esc(`${sceneLabel} 白模`)}" loading="lazy" decoding="async">
                  <span class="drama-wm-open-badge" aria-hidden="true">3D</span>
                </button>
              ` : `
                <a class="asset-ai-image-link" href="${esc(whiteModelUrl)}" target="_blank" rel="noopener" title="${esc(`${sceneLabel} 白模`)}">
                  <img src="${esc(whiteModelUrl)}" alt="${esc(`${sceneLabel} 白模`)}" loading="lazy" decoding="async">
                </a>
              `}
            </article>
          ` : ''}
        </div>
      </section>
    </div>
  `;

  stageBody.querySelectorAll('[data-ds-state]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedSceneStateId = btn.dataset.dsState;
      renderScenesStage();
    });
  });
  // 白模缩略图打开 3D 预览（与「测试」页同一套飞行 / 轨道相机）
  stageBody.querySelectorAll('[data-wm-glb]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (activeLightboxCleanup) activeLightboxCleanup();
      const { openWhiteModelViewer } = await import('./hgame-drama-white-model.js');
      activeLightboxCleanup = openWhiteModelViewer({ glbUrl: btn.dataset.wmGlb, metaUrl: btn.dataset.wmMeta, label: btn.dataset.wmLabel, opener: btn });
    });
  });
}

const PROP_SHAPE_OPTIONS = [
  { id: '', label: '自动 / GLB模型' },
  { id: 'box', label: '长方体' },
  { id: 'suv', label: 'SUV载具' },
  { id: 'vehicle', label: '通用载具' },
  { id: 'quadruped', label: '四足兽' },
  { id: 'golem', label: '木石傀儡' },
  { id: 'serpent', label: '巨蟒' },
  { id: 'flying', label: '飞禽' },
];

function resolvePropGlbUrl(rawModel) {
  const s = String(rawModel || '').trim().replace(/\\/g, '/');
  if (!s) return '';
  if (s.startsWith('/')) return s;
  if (s.startsWith('hgame-assets-cn/built/')) return `/assets/cn/${s.slice('hgame-assets-cn/built/'.length)}`;
  if (s.startsWith('media/')) return `/files/drama/${encodeURIComponent(state.activeSlug)}/${s}`;
  return `/${s}`;
}

function formatProp3dReadout(pr) {
  const parts = [];
  if (pr.model) parts.push(`GLB:${pr.model.split('/').pop()}`);
  else if (pr.shape) parts.push(pr.shape);
  if (Array.isArray(pr.size) && pr.size.length === 3) parts.push(`${pr.size.join('×')}m`);
  if (pr.scale !== undefined) parts.push(`×${Array.isArray(pr.scale) ? pr.scale.join(',') : pr.scale}`);
  if (pr.attach?.bone) parts.push(`挂点:${pr.attach.bone}`);
  return parts.join(' · ');
}

// 道具页：参考图 + 3D 白模规格（可复用）+ 出图提示词 + 本章绑定它的分镜
function renderPropsStage() {
  const props = Array.isArray(state.bundle?.props) ? state.bundle.props : [];
  if (!props.length) {
    stageBody.innerHTML = '<div class="hgame-empty">暂无道具</div>';
    return;
  }
  const pr = props.find((p) => p.id === state.selectedPropId) || props[0];
  state.selectedPropId = pr.id;
  const imgUrl = String(pr.refImageUrl || '').trim();
  const promptText = String(pr.prompt || '').trim();
  const aliases = Array.isArray(pr.aliases) ? pr.aliases.map((a) => String(a || '').trim()).filter(Boolean) : [];
  const usedShots = (state.storyboard?.shots || []).filter((sh) => Array.isArray(sh.propIds) && sh.propIds.includes(pr.id));
  const [szW, szL, szH] = Array.isArray(pr.size) && pr.size.length === 3 ? pr.size : ['', '', ''];
  const scaleVal = Array.isArray(pr.scale) ? pr.scale[0] : (pr.scale ?? '');
  const attachBone = pr.attach?.bone || '';
  const specSummary = formatProp3dReadout(pr);
  const glbUrl = resolvePropGlbUrl(pr.model);

  stageBody.innerHTML = `
    <div class="drama-char-workbench">
      <header class="drama-char-profile">
        <div class="drama-char-profile-head">
          <h2 id="dp-title">${esc(pr.name)}</h2>
          ${pr.category ? `<span class="drama-char-meta-pill">${esc(pr.category)}</span>` : ''}
          <span class="drama-char-meta-pill">${esc(pr.id)}</span>
          ${specSummary ? `<span class="drama-char-meta-pill" id="dp-3d-pill">${esc(specSummary)}</span>` : ''}
        </div>
        ${pr.desc ? `<div class="drama-char-origin">${esc(pr.desc)}</div>` : ''}
        ${aliases.length ? `<div class="drama-char-aliases">别名：${esc(aliases.join('、'))}</div>` : ''}
        <form class="drama-spec-bar" id="dp-spec-form" autocomplete="off">
          <label class="drama-spec-field"><span>形态</span><select class="drama-select drama-spec-select" data-prop-field="shape">${PROP_SHAPE_OPTIONS.map((o) => `<option value="${esc(o.id)}"${(pr.shape || '') === o.id ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>
          <label class="drama-spec-field"><span>3D模型</span><input type="text" class="drama-input" style="min-width:210px" data-prop-field="model" value="${esc(pr.model || '')}" placeholder="hgame-assets-cn/built/models/...glb"></label>
          <label class="drama-spec-field"><span>缩放</span><input type="number" class="drama-input drama-spec-num" data-prop-field="scale" min="0.01" max="50" step="0.05" value="${esc(scaleVal)}" placeholder="1"></label>
          <div class="drama-nonhuman-inputs">
            <label class="drama-inline-num"><span>宽</span><input type="number" class="drama-input drama-spec-num" data-prop-field="sizeW" min="0.01" max="50" step="0.05" value="${esc(szW)}"></label>
            <label class="drama-inline-num"><span>长</span><input type="number" class="drama-input drama-spec-num" data-prop-field="sizeL" min="0.01" max="50" step="0.05" value="${esc(szL)}"></label>
            <label class="drama-inline-num"><span>高</span><input type="number" class="drama-input drama-spec-num" data-prop-field="sizeH" min="0.01" max="50" step="0.05" value="${esc(szH)}"></label>
          </div>
          <label class="drama-spec-field"><span>挂点</span><select class="drama-select drama-spec-select" data-prop-field="bone">
            <option value=""${attachBone === '' ? ' selected' : ''}>地面/自由</option>
            <option value="hand_r"${attachBone === 'hand_r' ? ' selected' : ''}>右手 hand_r</option>
            <option value="hand_l"${attachBone === 'hand_l' ? ' selected' : ''}>左手 hand_l</option>
          </select></label>
          <button type="submit" class="drama-btn-mini is-primary" id="dp-spec-save">保存3D</button>
          <button type="button" class="drama-btn-mini" id="dp-preview-3d"${glbUrl ? '' : ' disabled title="先填写 .glb 模型路径"'}>3D预览</button>
        </form>
        <div class="drama-sb-tags">${usedShots.length
          ? usedShots.map((sh) => `<button type="button" class="drama-chip drama-chip-link" data-dp-shot="${esc(sh.id)}" title="跳到分镜 ${esc(sh.id)}">${esc(sh.id)}</button>`).join('')
          : '<span class="drama-muted">本章分镜未绑定</span>'}</div>
      </header>

      <section class="drama-char-states" aria-label="道具参考图">
        <div class="drama-prompt-readonly ${promptText ? '' : 'is-empty'}">${promptText ? esc(promptText) : '暂无出图提示词'}</div>

        <div class="asset-ai-results">
          ${imgUrl ? `
            <article class="asset-ai-card">
              <a class="asset-ai-image-link" href="${esc(imgUrl)}" target="_blank" rel="noopener" title="${esc(pr.name)}">
                <img src="${esc(imgUrl)}" alt="${esc(`${pr.name} 道具参考图`)}" loading="lazy" decoding="async">
              </a>
            </article>
          ` : `<div class="asset-ai-form-empty">暂无「${esc(pr.name)}」参考图</div>`}
        </div>
      </section>
    </div>
  `;

  const form = stageBody.querySelector('#dp-spec-form');
  const getF = (name) => form?.querySelector(`[data-prop-field="${name}"]`);
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = form.querySelector('#dp-spec-save');
    const shape = String(getF('shape')?.value || '').trim();
    const model = String(getF('model')?.value || '').trim();
    const scaleRaw = String(getF('scale')?.value || '').trim();
    const w = Number(getF('sizeW')?.value);
    const l = Number(getF('sizeL')?.value);
    const h = Number(getF('sizeH')?.value);
    const bone = String(getF('bone')?.value || '').trim();
    const patch = {
      shape: shape || null,
      model: model || null,
      scale: scaleRaw !== '' && Number.isFinite(Number(scaleRaw)) ? Number(scaleRaw) : null,
      size: [w, l, h].every((n) => Number.isFinite(n) && n > 0) ? [w, l, h] : null,
      attach: bone ? { ...(pr.attach || {}), bone } : null,
    };
    if (saveBtn) saveBtn.disabled = true;
    try {
      const res = await api(`/api/drama/projects/${encodeURIComponent(state.activeSlug)}/props/${encodeURIComponent(pr.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      const idx = props.findIndex((p) => p.id === pr.id);
      if (idx >= 0 && res?.prop) props[idx] = res.prop;
      renderPropsStage();
    } catch (err) {
      showError(err?.message || '保存道具 3D 规格失败');
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  });

  stageBody.querySelector('#dp-preview-3d')?.addEventListener('click', async (e) => {
    const curUrl = resolvePropGlbUrl(getF('model')?.value || pr.model);
    if (!curUrl) return;
    if (activeLightboxCleanup) activeLightboxCleanup();
    const { openWhiteModelViewer } = await import('./hgame-drama-white-model.js');
    activeLightboxCleanup = openWhiteModelViewer({
      glbUrl: curUrl,
      metaUrl: '',
      label: `${pr.name} 3D`,
      opener: e.currentTarget,
    });
  });

  stageBody.querySelectorAll('[data-dp-shot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = (state.storyboard?.shots || []).findIndex((sh) => sh.id === btn.dataset.dpShot);
      if (idx < 0) return;
      setSubtab('storyboard');
      stageBody.querySelector(`[data-preview-shot="${idx}"]`)?.scrollIntoView({ block: 'center' });
    });
  });
}

// 行号按显示段落顺序 1..N 编号：空行、首行 # 标题与 --- 分隔线不占号。
function formatSourceHtml(text, currentLine = null) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let strippedHeading = false;
  let lineNo = 0;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (!strippedHeading && /^#\s+/.test(trimmed)) {
      strippedHeading = true;
      continue;
    }
    strippedHeading = true;
    if (/^---+$/.test(trimmed)) {
      out.push('<hr class="drama-src-sep">');
      continue;
    }
    let html = esc(trimmed);
    html = html.replace(/「[^」]*」/g, (m) => `<span class="drama-tok-dlg">${m}</span>`);
    html = html.replace(/『[^』]*』/g, (m) => `<span class="drama-tok-tel">${m}</span>`);
    html = html.replace(/‘[^’]*’/g, (m) => `<span class="drama-tok-nar">${m}</span>`);
    lineNo += 1;
    out.push(
      `<div class="drama-src-line${lineNo === currentLine ? ' is-current' : ''}" data-line="${lineNo}">` +
        `<span class="drama-src-ln">${lineNo}</span><span class="drama-src-text">${html}</span>`,
      '</div>',
    );
  }
  return out.join('');
}

function renderSourceStage() {
  stageBody.innerHTML = `
    <article class="drama-source-reader">
      ${state.sbSourceText ? formatSourceHtml(state.sbSourceText, state.sbCurrentLine) : '<div class="drama-muted">暂无正文</div>'}
    </article>
  `;
  stageBody.querySelector('.drama-source-reader')?.addEventListener('click', (event) => {
    if (!window.getSelection()?.isCollapsed) return; // 拖选文字不算点击
    const row = event.target.closest('.drama-src-line[data-line]');
    if (row) setCurrentSourceLine(Number(row.dataset.line));
  });
}

function setCurrentSourceLine(line) {
  state.sbCurrentLine = line;
  for (const row of stageBody.querySelectorAll('.drama-src-line.is-current')) row.classList.remove('is-current');
  stageBody.querySelector(`.drama-src-line[data-line="${line}"]`)?.classList.add('is-current');
}

function sceneGroupLabel({ scene, state: sceneState, section }) {
  if (!scene) return section?.title || '未分场景';
  return scene.states?.length > 1 && sceneState?.name
    ? `${scene.name}（${sceneState.name}）`
    : scene.name;
}

function resolveShotCharactersInfo(shot) {
  const characters = state.bundle?.characters || [];
  const seen = new Set();
  const out = [];
  for (const b of shot.characterIds || []) {
    const cid = typeof b === 'string' ? b : b?.characterId;
    const ch = characters.find((c) => c.id === cid || c.name === cid);
    if (!ch || seen.has(ch.id)) continue;
    seen.add(ch.id);
    out.push({
      charId: ch.id,
      label: ch.name,
    });
  }
  return out;
}

function resolveShotPropsInfo(shot) {
  const props = state.bundle?.props || [];
  return (Array.isArray(shot.propIds) ? shot.propIds : [])
    .map((pid) => props.find((p) => p.id === pid || p.name === pid))
    .filter(Boolean)
    .map((p) => ({
      propId: p.id,
      label: p.name,
      aliases: Array.isArray(p.aliases) ? p.aliases : [],
      hasImg: Boolean(String(p.refImageUrl || '').trim()),
    }));
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function formatVisualWithHighlights(rawText, { sceneInfo, charInfos = [], propInfos = [] } = {}) {
  const text = String(rawText || '').trim();
  if (!text) return '—';

  const tokenMap = new Map();
  const addToken = (word, kind, title) => {
    const clean = String(word || '').trim();
    if (clean.length < 2) return;
    if (!tokenMap.has(clean)) tokenMap.set(clean, { kind, title });
  };

  // 1. 道具优先（绑定道具名 + 别名，再补项目道具全名）
  for (const p of propInfos) {
    addToken(p.label, 'prop', `道具：${p.label}`);
    for (const alias of p.aliases || []) addToken(alias, 'prop', `道具：${p.label}`);
  }
  for (const p of state.bundle?.props || []) {
    addToken(p?.name, 'prop', `道具：${p.name}`);
  }

  // 2. 场景名（本镜绑定场景 + 项目场景表，拆分 "/" 子名）
  const addSceneTokens = (name) => {
    const full = String(name || '').trim();
    if (!full) return;
    addToken(full, 'loc', `场景：${full}`);
    for (const part of full.split(/[\/·（）()]/u)) {
      addToken(part, 'loc', `场景：${full}`);
    }
  };
  if (sceneInfo?.label) addSceneTokens(sceneInfo.label);
  for (const sc of state.bundle?.scenes || []) addSceneTokens(sc?.name);

  // 3. 角色名（本镜绑定角色）
  for (const c of charInfos) {
    addToken(c.label, 'char', `角色：${c.label}`);
  }

  const tokens = [...tokenMap.keys()].sort((a, b) => b.length - a.length);
  const re = tokens.length ? new RegExp(tokens.map(escapeRegExp).join('|'), 'gu') : null;
  const highlightSegment = (segment) => {
    if (!re || !segment) return esc(segment);
    let out = '';
    let last = 0;
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(segment)) !== null) {
      if (m.index > last) out += esc(segment.slice(last, m.index));
      const matched = m[0];
      const meta = tokenMap.get(matched);
      out += `<mark class="drama-hl drama-hl-${meta.kind}" title="${esc(meta.title)}">${esc(matched)}</mark>`;
      last = m.index + matched.length;
    }
    if (last < segment.length) out += esc(segment.slice(last));
    return out;
  };

  // 将末尾【白模指定：…】独立展示为低干扰标签行，内部同样高亮角色与道具
  const wmMatch = text.match(/^(.*?)(\s*【(?:场景：[^｜】]*｜)?白模(?:颜色)?指定：[^】]*】)\s*$/su);
  if (wmMatch) {
    const bodyHtml = highlightSegment(wmMatch[1].trim());
    const wmTagHtml = highlightSegment(wmMatch[2].trim());
    return `${bodyHtml}<div class="drama-hl-wm">${wmTagHtml}</div>`;
  }
  return highlightSegment(text);
}

function formatClock(sec) {
  const total = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

let activeLightboxCleanup = null;
let lightboxPlaybackRate = 2;
const PAGE_LOAD_BUST = String(Date.now());

function mediaBust(url) {
  if (!url) return '';
  if (!String(url).startsWith('/files/') || String(url).includes('?')) return url;
  const v = state.storyboard?.updatedAt ? `${state.storyboard.updatedAt}-${PAGE_LOAD_BUST}` : PAGE_LOAD_BUST;
  return `${url}?v=${encodeURIComponent(v)}`;
}

function currentChapterMeta() {
  const chapters = state.bundle?.chapters || [];
  return chapters.find((c) => Number(c.chapter_id) === Number(state.sbChapterId)) || null;
}

function chapterVideoFilename(suffix = '', url = '') {
  const ch = currentChapterMeta();
  return buildDramaVideoFilename({
    projectName: state.bundle?.project?.name || state.activeSlug || '',
    chapterId: state.sbChapterId ?? ch?.chapter_id ?? null,
    chapterTitle: ch?.title || state.storyboard?.title || '',
    suffix,
    url,
  });
}

function syncChapterPreview() {
  const preview = state.storyboard?.voicePreview;
  if (voicePreviewBtn) {
    voicePreviewBtn.hidden = !preview?.videoUrl;
    voicePreviewBtn.disabled = !preview?.upToDate;
    voicePreviewBtn.textContent = preview?.upToDate ? '▶ 章节预览' : '预览待更新';
  }
  if (voiceDownloadLink) {
    const canDownload = Boolean(state.activeSlug && state.sbChapterId !== null && preview?.videoUrl && preview?.upToDate);
    voiceDownloadLink.hidden = !canDownload;
    if (canDownload) {
      const filename = chapterVideoFilename('', preview.videoUrl);
      voiceDownloadLink.href = `/api/drama/projects/${encodeURIComponent(state.activeSlug)}/storyboards/${state.sbChapterId}/voice-preview/download`;
      voiceDownloadLink.download = filename;
      voiceDownloadLink.title = filename;
    } else {
      voiceDownloadLink.removeAttribute('href');
      voiceDownloadLink.removeAttribute('download');
      voiceDownloadLink.removeAttribute('title');
    }
  }
  if (!chapterPreviewBtn) return;
  chapterPreviewBtn.hidden = !SHOW_STORYBOARD_VIDEO;
  if (!SHOW_STORYBOARD_VIDEO) return;
  const processing = previewingStoryboard !== null && previewingStoryboard === state.storyboard;
  chapterPreviewBtn.disabled = processing || !state.storyboard?.shots?.some(shot => shot.videoUrl);
  chapterPreviewBtn.textContent = processing ? ({ check: '检查中…', merge: '拼接中…' }[chapterPreviewStage] || '成片预览') : '成片预览';
}

// 章节预览：先问服务端章节视频是否需要更新，需要就弹窗确认后再把已有成片的镜头拼起来（没成片的留空），不用就直接播。
let chapterPreviewStage = 'check';

async function previewChapter() {
  const board = state.storyboard;
  if (!board || chapterPreviewBtn.disabled) return;
  const previewUrl = `/api/drama/projects/${encodeURIComponent(state.activeSlug)}/storyboards/${state.sbChapterId}/preview`;
  previewingStoryboard = board;
  chapterPreviewStage = 'check';
  syncChapterPreview();
  try {
    const status = await apiRequestJson(`${previewUrl}/status`);
    if (state.storyboard !== board) return;
    let result = status.preview;
    if (!result) {
      if (!status.upToDate && !(await askChapterPreviewUpdate(status))) return;
      if (state.storyboard !== board) return;
      chapterPreviewStage = 'merge';
      syncChapterPreview();
      result = await apiRequestJson(previewUrl, { method: 'POST' });
    }
    if (state.storyboard !== board) return;
    const url = `${result.videoUrl}?v=${encodeURIComponent(result.mergedAt)}`;
    const cues = result.subtitles?.cues ? ` · 字幕 ${result.subtitles.cues} 条` : '';
    setStatus(`${result.shotCount} / ${board.shots.length} 镜 · ${formatClock(result.durationSec)}${cues}`);
    openMediaLightbox({
      src: url,
      video: true,
      downloadName: chapterVideoFilename('', result.videoUrl),
      opener: chapterPreviewBtn,
    });
  } catch (error) {
    if (state.storyboard === board) setStatus(error.message, true);
  } finally {
    if (previewingStoryboard === board) previewingStoryboard = null;
    syncChapterPreview();
  }
}

// 弹窗说明为什么要更新，resolve true = 用户点了更新 / 生成
function askChapterPreviewUpdate(status) {
  if (!chapterPreviewDialog?.showModal) return Promise.resolve(true);
  const { changes } = status;
  const parts = [];
  if (!status.exists) parts.push('还没有章节视频');
  else {
    if (changes.added?.length) parts.push(`新增 ${changes.added.length} 条成片`);
    if (changes.replaced?.length) parts.push(`替换 ${changes.replaced.length} 条成片`);
    if (changes.removed?.length) parts.push(`移除 ${changes.removed.length} 条`);
    if (changes.subtitles) parts.push('台词或字幕有变化');
    if (!parts.length) parts.push('成片有变化');
  }
  const missing = status.missingShotIds?.length || 0;
  chapterPreviewText.textContent = `${parts.join('、')}。更新后拼接 ${status.shotCount} / ${status.totalShots} 条成片${missing ? `，${missing} 条未生成先留空` : ''}，并加上字幕。`;
  chapterPreviewConfirm.textContent = status.exists ? '更新' : '生成';
  // 等用户决定期间按钮不再写「检查中…」
  chapterPreviewStage = 'ask';
  syncChapterPreview();
  chapterPreviewDialog.returnValue = '';
  chapterPreviewDialog.showModal();
  return new Promise((resolve) => {
    chapterPreviewDialog.addEventListener('close', () => resolve(chapterPreviewDialog.returnValue === 'confirm'), { once: true });
  });
}

chapterPreviewConfirm?.addEventListener('click', () => chapterPreviewDialog.close('confirm'));
chapterPreviewDialog?.querySelector('[data-close-chapter-preview]')?.addEventListener('click', () => chapterPreviewDialog.close());
chapterPreviewDialog?.addEventListener('click', (event) => {
  if (event.target === chapterPreviewDialog) chapterPreviewDialog.close();
});

chapterPreviewBtn?.addEventListener('click', previewChapter);
voicePreviewBtn?.addEventListener('click', () => openVoicePreview(voicePreviewBtn));

async function openVoicePreview(button, group = null) {
  const board = state.storyboard;
  const canOpen = group ? Boolean(sceneVoiceRange(board?.voicePreview, group)) : Boolean(board?.voicePreview?.upToDate);
  if (button.disabled || !canOpen) return;
  button.disabled = true;
  try {
    const project = '/api/drama/projects/' + encodeURIComponent(state.activeSlug);
    const current = await apiRequestJson(project + '/storyboards/' + state.sbChapterId);
    if (state.storyboard !== board) return;
    board.voicePreview = current.voicePreview;
    const sameShots = !group || group.shots.every((shot, index) => current.shots?.[group.startIndex + index]?.id === shot.id);
    const canPlay = group ? Boolean(sceneVoiceRange(current.voicePreview, group)) : Boolean(current.voicePreview?.upToDate);
    if (!canPlay || !sameShots) {
      setStatus(group ? '场景预览待更新' : '章节预览待更新');
      return;
    }
    const playback = group ? await sceneVoicePlayback(current.voicePreview, group) : { src: current.voicePreview.videoUrl };
    if (state.storyboard !== board) return;
    if (playback) {
      const downloadName = group && !playback.range
        ? chapterVideoFilename(sceneGroupLabel(group), playback.src)
        : chapterVideoFilename('', playback.src);
      openMediaLightbox({ ...playback, video: true, downloadName, opener: button });
    }
  } catch (error) {
    if (state.storyboard === board) setStatus(error.message, true);
  } finally {
    if (group) button.disabled = !sceneVoiceRange(board.voicePreview, group);
    syncChapterPreview();
  }
}

// 分镜媒体放大预览：点四周黑色区域关闭。
// cues（数组或返回数组的函数）：单镜成片的字幕，叠在视频画面上按播放进度显示；合并片的字幕烧在画面里，不传。
function openMediaLightbox({ src, poster = '', video = false, cues = null, range = null, downloadName = '', items = null, index = 0, opener = document.activeElement }) {
  if (!src) return;
  if (activeLightboxCleanup) activeLightboxCleanup();

  const list = !video && Array.isArray(items) && items.length > 1 ? items : null;
  let curIndex = list ? Math.max(0, Math.min(list.length - 1, index)) : 0;
  const mediaUrl = range ? `${src}#t=${range.start.toFixed(6)},${range.end.toFixed(6)}` : src;
  const resolvedDownloadName = video ? (downloadName || chapterVideoFilename('', src)) : '';
  const downloadUrl = video ? buildDramaDownloadUrl(src, resolvedDownloadName) : '';
  const backdrop = document.createElement('div');
  backdrop.className = 'drama-preview-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', video ? '视频预览' : '画面预览');
  backdrop.innerHTML = video
    ? `<video src="${esc(mediaUrl)}" playsinline autoplay${poster ? ` poster="${esc(poster)}"` : ''}></video>
      <div class="drama-lightbox-controls">
        <button type="button" class="drama-lightbox-toggle" aria-label="暂停"></button>
        <input type="range" class="drama-lightbox-bar" min="0" max="1000" step="1" value="0" aria-label="视频进度条">
        <span class="drama-lightbox-time num">00:00 / 00:00</span>
        <select class="drama-lightbox-speed" aria-label="播放速度" title="播放速度">
          <option value="1">1×</option>
          <option value="1.25">1.25×</option>
          <option value="1.5">1.5×</option>
          <option value="1.75">1.75×</option>
          <option value="2">2×</option>
        </select>
        ${downloadUrl ? `<a class="drama-lightbox-download" href="${esc(downloadUrl)}" download="${esc(resolvedDownloadName)}" title="${esc(resolvedDownloadName)}">下载</a>` : ''}
      </div>`
    : `<img src="${esc(src)}" alt="">`;
  document.body.appendChild(backdrop);

  const el = backdrop.querySelector('video');
  const toggle = backdrop.querySelector('.drama-lightbox-toggle');
  const bar = backdrop.querySelector('.drama-lightbox-bar');
  const time = backdrop.querySelector('.drama-lightbox-time');
  const controls = backdrop.querySelector('.drama-lightbox-controls');

  // 字幕层：盖在视频画面上，位置与字号跟着视频的显示尺寸走，不接鼠标事件
  const cueLayer = video && cues ? document.createElement('div') : null;
  if (cueLayer) {
    cueLayer.className = 'drama-lightbox-cue';
    cueLayer.setAttribute('aria-hidden', 'true');
    backdrop.appendChild(cueLayer);
  }
  const placeCueLayer = () => {
    const box = el.getBoundingClientRect();
    const frame = backdrop.getBoundingClientRect();
    const ratio = shotSubtitles.style || {};
    cueLayer.style.left = `${box.left - frame.left}px`;
    cueLayer.style.top = `${box.top - frame.top}px`;
    cueLayer.style.width = `${box.width}px`;
    cueLayer.style.height = `${box.height}px`;
    // 与烧进合并片的字幕同一套比例（服务端给）：字号、底边距按画面高度
    cueLayer.style.fontSize = `${Math.max(12, Math.round(box.height * (ratio.fontSizeRatio || 0.062)))}px`;
    cueLayer.style.paddingBottom = `${Math.round(box.height * (ratio.marginVRatio || 0.06))}px`;
  };
  const cueList = typeof cues === 'function' ? cues : () => cues || [];
  const syncCues = () => {
    if (!cueLayer || el.readyState < 1) return;
    const t = el.currentTime;
    const active = cueList().find((cue) => t >= cue.start && t < cue.end);
    const text = active ? active.text : '';
    if (text === cueLayer.textContent) return;
    cueLayer.textContent = text;
    cueLayer.classList.toggle('is-on', Boolean(active));
  };
  // 字幕逐帧比对（timeupdate 一秒只来几次，会慢半拍）；关放大层时停
  let cueFrame = 0;
  const cueTick = () => {
    syncCues();
    if (range && !el.paused && atRangeEnd()) syncProgress();
    cueFrame = requestAnimationFrame(cueTick);
  };

  // 视频元素按自身比例贴满可用区域：黑边只留在外面，外面的黑色区域就是关闭区
  const fit = () => {
    if (!el || !el.videoWidth || !el.videoHeight) return;
    const availW = window.innerWidth - 36;
    const availH = window.innerHeight - 36 - 46;
    let width = availW;
    let height = (width * el.videoHeight) / el.videoWidth;
    if (height > availH) {
      height = availH;
      width = (height * el.videoWidth) / el.videoHeight;
    }
    el.style.width = `${Math.round(width)}px`;
    el.style.height = `${Math.round(height)}px`;
    controls.style.width = el.style.width;
    if (cueLayer) placeCueLayer();
  };
  const start = range?.start ?? 0;
  const playbackDuration = () => range ? range.end - start : Number.isFinite(el.duration) ? el.duration : 0;
  // 兼容仍使用整章文件的旧预览。
  const rangeLastFrame = range ? voiceRangeSeekTime(range, 1) : null;
  const atRangeEnd = () => range && el.currentTime >= rangeLastFrame - 0.001;
  const syncProgress = () => {
    const finished = atRangeEnd();
    if (finished) {
      if (!el.paused) el.pause();
      if (el.currentTime >= range.end) el.currentTime = rangeLastFrame;
    }
    const duration = playbackDuration();
    const elapsed = finished ? duration : Math.max(0, Math.min(duration, el.currentTime - start));
    if (bar) bar.value = String(duration > 0 ? Math.round((elapsed / duration) * 1000) : 0);
    if (time) time.textContent = `${formatClock(elapsed)} / ${formatClock(duration)}`;
  };
  const syncToggle = () => {
    toggle.textContent = el.paused ? '▶' : '❚❚';
    toggle.setAttribute('aria-label', el.paused ? '播放' : '暂停');
  };

  const cleanup = () => {
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', fit);
    cancelAnimationFrame(cueFrame);
    if (el) {
      el.pause();
      el.removeEventListener('timeupdate', syncProgress);
    }
    const restoreFocus = backdrop.contains(document.activeElement);
    backdrop.remove();
    if (restoreFocus) opener?.focus({ preventScroll: true });
    if (activeLightboxCleanup === cleanup) activeLightboxCleanup = null;
  };
  const onKeyDown = (e) => {
    if (e.key === 'Escape') cleanup();
    else if (list && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      const step = e.key === 'ArrowRight' ? 1 : -1;
      curIndex = (curIndex + step + list.length) % list.length;
      const img = backdrop.querySelector('img');
      if (img) img.src = list[curIndex];
    }
  };
  activeLightboxCleanup = cleanup;
  document.addEventListener('keydown', onKeyDown);
  // 点四周黑色区域关闭；图片点图本身也关闭
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop || e.target.tagName === 'IMG') cleanup();
  });

  if (!video) return;
  const speed = backdrop.querySelector('.drama-lightbox-speed');
  speed.value = String(lightboxPlaybackRate);
  el.defaultPlaybackRate = lightboxPlaybackRate;
  el.playbackRate = lightboxPlaybackRate;
  speed.addEventListener('change', () => {
    lightboxPlaybackRate = Number(speed.value);
    el.defaultPlaybackRate = lightboxPlaybackRate;
    el.playbackRate = lightboxPlaybackRate;
  });
  el.addEventListener('loadedmetadata', () => {
    if (range && el.currentTime < start) el.currentTime = start;
    el.defaultPlaybackRate = lightboxPlaybackRate;
    el.playbackRate = lightboxPlaybackRate;
    fit();
    syncProgress();
  });
  el.addEventListener('durationchange', syncProgress);
  window.addEventListener('resize', fit);
  el.addEventListener('timeupdate', syncProgress);
  el.addEventListener('play', () => {
    el.playbackRate = lightboxPlaybackRate;
    syncToggle();
  });
  el.addEventListener('pause', syncToggle);
  bar.addEventListener('input', () => {
    if (el.readyState === 0) return;
    const progress = Number(bar.value) / 1000;
    el.currentTime = range ? voiceRangeSeekTime(range, progress) : progress * playbackDuration();
  });
  toggle.addEventListener('click', () => {
    if (!el.paused) {
      el.pause();
      return;
    }
    if (el.ended || atRangeEnd()) el.currentTime = start;
    void el.play().catch(() => {});
  });
  syncToggle();
  toggle.focus({ preventScroll: true });
  void el.play().catch(() => {});
  if (cueLayer || range) cueFrame = requestAnimationFrame(cueTick);
}

// 按连续的 sceneId 分组，保留每组在整章中的起始镜号。
const collapsedSceneGroups = new Set();
const videoStatusLabels = { missing: '缺成片', stale: '台词已改', fail: '念白有误', review: '待试听', pass: '已通过' };
// 纯漫画形式，不做动态视频，隐藏视频列/成片预览/场景合并入口，工作流为 白模→首帧→漫画预览
const SHOW_STORYBOARD_VIDEO = false;

function sceneRowHtml(group, collapsed) {
  const totalSec = group.shots.reduce((sum, s) => sum + (Number(s.durationSec) || 0), 0);
  const missing = group.shots.filter((s) => !s.videoUrl).map((s) => s.id);
  const passed = group.shots.filter(s => s.videoStatus === 'pass').length;
  const canPlayVoice = sceneVoiceRange(state.storyboard?.voicePreview, group);
  const showSceneMerge = SHOW_STORYBOARD_VIDEO && group.canPreview;
  const summaryText = SHOW_STORYBOARD_VIDEO
    ? `${group.shots.length}镜 · ${formatClock(totalSec)} · 视频 ${group.videoCount}/${group.shots.length} · 通过 ${passed}/${group.shots.length}`
    : `${group.shots.length}镜 · ${formatClock(totalSec)}`;
  const timeLabel = group.scene?.timeOfDay ? String(group.scene.timeOfDay).trim() : '';
  return `
            <tr class="drama-scene-row" data-scene-row="${group.startIndex}">
              <td colspan="${SHOW_STORYBOARD_VIDEO ? 7 : 6}">
                <div class="drama-scene-row-inner">
                  <div class="drama-scene-row-info">
                    <button type="button" class="drama-scene-toggle" aria-expanded="${!collapsed}" aria-controls="drama-scene-shots-${group.startIndex}">
                      <span class="drama-scene-chevron" aria-hidden="true"></span>
                      <span class="drama-scene-row-title">${esc(sceneGroupLabel(group))}</span>
                    </button>
                    ${timeLabel ? `<span class="drama-scene-time-pill">${esc(timeLabel)}</span>` : ''}
                    <span class="drama-sb-summary num">${summaryText}</span>
                    ${SHOW_STORYBOARD_VIDEO && missing.length ? `<span class="drama-scene-row-missing">缺 ${esc(missing.join(' / '))}</span>` : ''}
                  </div>
                  ${canPlayVoice || showSceneMerge ? `<div class="drama-scene-row-actions">
                    ${canPlayVoice ? '<button type="button" class="drama-preview-launch drama-scene-voice-btn">▶ 场景预览</button>' : ''}
                    ${showSceneMerge ? '<button type="button" class="drama-preview-launch drama-scene-merge-btn" title="合并本组已有成片并连播预览">▶ 场景预览</button>' : ''}
                  </div>` : ''}
                </div>
              </td>
            </tr>`;
}

function renderStoryboardStage() {
  const shots = state.storyboard?.shots || [];
  if (shots.length === 0) {
    stageBody.innerHTML = '<div class="hgame-empty">暂无分镜</div>';
    return;
  }
  const sceneGroups = groupDramaShotsByScene(state.storyboard, state.bundle?.scenes || []);
  const collapseKey = (group) => JSON.stringify([state.activeSlug, state.sbChapterId, group.key, group.shots[0].id]);
  const sceneInfoByShot = sceneGroups.flatMap((group) => {
    const info = group.scene ? {
      sceneId: group.scene.id,
      stateId: group.state?.id || '',
      label: group.scene.name,
    } : null;
    return group.shots.map(() => info);
  });

  const shotRows = shots.map((sh, idx) => {
    const sceneInfo = sceneInfoByShot[idx];
    const charInfos = resolveShotCharactersInfo(sh);
    const propInfos = resolveShotPropsInfo(sh);
    // 白模与画面列：自动带章节 updatedAt 版本参数，避免改图后浏览器缓存旧图
    const wmMedia = sh.whiteModelUrl
      ? `<img src="${esc(mediaBust(sh.whiteModelUrl))}" alt="白模 ${idx + 1}">`
      : '<span>待出白模</span>';
    // 画面列：只放分镜 AI 首帧图，不挂视频（成片在「视频」列）
    const thumbMedia = sh.keyframeUrl
      ? `<img src="${esc(mediaBust(sh.keyframeUrl))}" alt="分镜 ${idx + 1}">`
      : '<span>待出图</span>';
    // 视频列：有首帧时用首帧当封面（不预加载视频），点击走单镜视频弹窗
    const videoThumb = sh.videoUrl
      ? `<button type="button" class="drama-shot-thumb drama-shot-thumb-btn drama-shot-video-btn" data-video-shot="${idx}" title="点击弹窗预览 ${esc(sh.id)} 视频">
          ${sh.keyframeUrl
            ? `<img src="${esc(sh.keyframeUrl)}" alt="视频 ${idx + 1}">`
            : `<video src="${esc(sh.videoUrl)}" muted playsinline preload="metadata"></video>`}
          <span class="drama-shot-play-badge">▶</span>
        </button>`
      : '<div class="drama-shot-thumb drama-shot-thumb-empty" title="尚未生成视频"><span>缺成片</span></div>';
    const linesList = Array.isArray(sh.lines) && sh.lines.length > 0 ? sh.lines : null;
    const renderSpeechLine = (entry, fallbackSpeaker) => {
      const aType = entry?.audioType || sh.audioType;
      const cls = aType === 'telepathy' ? 'drama-tok-tel' : aType === 'narration' ? 'drama-tok-nar' : 'drama-tok-dlg';
      const spk = entry?.speaker ?? fallbackSpeaker ?? '';
      const txt = entry?.dialogue ?? '';
      if (!txt) return '';
      return `<div class="drama-sb-audio">${spk ? `<b class="${cls}">${esc(spk)}：</b>` : ''}<span class="${cls}">${esc(txt)}</span></div>`;
    };
    const audioHtml = linesList
      ? linesList.map((entry) => renderSpeechLine(entry, sh.speaker)).filter(Boolean).join('') || '<span class="drama-muted">—</span>'
      : (sh.dialogue ? renderSpeechLine({ audioType: sh.audioType, speaker: sh.speaker, dialogue: sh.dialogue }) : '<span class="drama-muted">—</span>');
    return `
    <tr>
      <td class="col-idx num">${idx + 1}</td>
      <td class="col-wm">
        <button type="button" class="drama-shot-thumb drama-shot-thumb-btn" data-preview-wm="${idx}" title="查看白模 ${esc(sh.id)}">
          ${wmMedia}
        </button>
      </td>
      <td class="col-img">
        <button type="button" class="drama-shot-thumb drama-shot-thumb-btn" data-preview-shot="${idx}" title="查看画面 ${esc(sh.id)}">
          ${thumbMedia}
        </button>
      </td>
      ${SHOW_STORYBOARD_VIDEO ? `<td class="col-video" data-video-status="${esc(sh.videoStatus || '')}">${videoThumb}${sh.videoUrl ? `<span class="drama-muted">${videoStatusLabels[sh.videoStatus] || ''}</span>` : ''}</td>` : ''}
      <td class="col-entities">
        ${sceneInfo ? `<div class="drama-sb-tags"><button type="button" class="drama-chip drama-chip-loc drama-chip-link" data-jump-scene="${esc(sceneInfo.sceneId)}" data-jump-state="${esc(sceneInfo.stateId)}">${esc(sceneInfo.label)}</button></div>` : ''}
        ${charInfos.length ? `<div class="drama-sb-tags">${charInfos.map((c) => `<button type="button" class="drama-chip drama-chip-link" data-jump-char="${esc(c.charId)}">${esc(c.label)}</button>`).join('')}</div>` : ''}
        ${propInfos.length ? `<div class="drama-sb-tags">${propInfos.map((p) => `<button type="button" class="drama-chip drama-chip-prop drama-chip-link${p.hasImg ? '' : ' is-missing'}" data-jump-prop="${esc(p.propId)}" title="道具 ${esc(p.label)}${p.hasImg ? '' : '（缺参考图）'}">${esc(p.label)}</button>`).join('')}</div>` : ''}
        ${!sceneInfo && !charInfos.length && !propInfos.length ? '<span class="drama-muted">—</span>' : ''}
      </td>
      <td class="col-visual"><div class="drama-sb-visual">${formatVisualWithHighlights(sh.visual, { sceneInfo, charInfos, propInfos })}</div></td>
      <td class="col-audio">
        <div class="drama-sb-audio-box">
          ${audioHtml}
        </div>
      </td>
    </tr>`;
  });

  stageBody.innerHTML = `
    <div class="drama-table-wrap">
      <table class="drama-table drama-sb-table">
        <thead>
          <tr>
            <th class="col-idx">#</th>
            <th class="col-wm">白模</th>
            <th class="col-img">画面</th>
            ${SHOW_STORYBOARD_VIDEO ? '<th class="col-video">视频</th>' : ''}
            <th class="col-entities">场景 / 角色</th>
            <th class="col-visual">画面描述</th>
            <th class="col-audio">对话旁白</th>
          </tr>
        </thead>
        ${sceneGroups.map((group) => {
          const collapsed = collapsedSceneGroups.has(collapseKey(group));
          const { startIndex } = group;
          return `
            <tbody class="drama-scene-head">${sceneRowHtml(group, collapsed)}</tbody>
            <tbody class="drama-scene-shots" id="drama-scene-shots-${startIndex}"${collapsed ? ' hidden' : ''}>
              ${shotRows.slice(startIndex, startIndex + group.shots.length).join('')}
            </tbody>`;
        }).join('')}
      </table>
    </div>
  `;


  // 白模与画面列：点击放大看图，支持左右方向键切换相邻分镜
  const kfItems = shots.map((s) => mediaBust(s.keyframeUrl)).filter(Boolean);
  const wmItems = shots.map((s) => mediaBust(s.whiteModelUrl)).filter(Boolean);
  stageBody.querySelectorAll('[data-preview-wm]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sh = shots[Number(btn.dataset.previewWm)];
      const src = mediaBust(sh?.whiteModelUrl);
      if (!src) return;
      openMediaLightbox({ src, items: wmItems, index: wmItems.indexOf(src), opener: btn });
    });
  });
  stageBody.querySelectorAll('[data-preview-shot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sh = shots[Number(btn.dataset.previewShot)];
      const src = mediaBust(sh?.keyframeUrl);
      if (!src) return;
      openMediaLightbox({ src, items: kfItems, index: kfItems.indexOf(src), opener: btn });
    });
  });
  stageBody.querySelectorAll('[data-video-shot]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sh = shots[Number(btn.dataset.videoShot)];
      openMediaLightbox({
        video: true,
        src: sh?.videoUrl,
        poster: sh?.keyframeUrl || '',
        downloadName: chapterVideoFilename(sh?.id || '', sh?.videoUrl),
        cues: () => shotSubtitles.shots[sh?.id]?.cues || [],
      });
    });
  });

  const syncAudioBoxHeights = (root = stageBody) => {
    root.querySelectorAll('.drama-sb-audio-box').forEach((box) => {
      if (!box.classList.contains('is-overflow') && box.scrollHeight > 120) {
        box.classList.add('is-overflow');
      }
    });
  };
  syncAudioBoxHeights(stageBody);

  // 场景行：点一次 = 合并该场景全部分镜视频（输入未变时服务端直接复用）→ 弹窗连播
  const groupsByStart = new Map(sceneGroups.map((group) => [group.startIndex, group]));
  stageBody.querySelectorAll('[data-scene-row]').forEach((row) => {
    const group = groupsByStart.get(Number(row.dataset.sceneRow));
    const key = collapseKey(group);
    const toggle = row.querySelector('.drama-scene-toggle');
    const details = document.getElementById(toggle.getAttribute('aria-controls'));
    toggle.addEventListener('click', () => {
      details.hidden = !details.hidden;
      toggle.setAttribute('aria-expanded', String(!details.hidden));
      if (details.hidden) collapsedSceneGroups.add(key);
      else {
        collapsedSceneGroups.delete(key);
        syncAudioBoxHeights(details);
      }
    });
    const voiceButton = row.querySelector('.drama-scene-voice-btn');
    voiceButton?.addEventListener('click', () => openVoicePreview(voiceButton, group));
    const btn = row.querySelector('.drama-scene-merge-btn');
    btn?.addEventListener('click', async () => {
      if (btn.disabled || !state.activeSlug) return;
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = '合并中…';
      try {
        const project = `/api/drama/projects/${encodeURIComponent(state.activeSlug)}`;
        const res = await apiRequestJson(`${project}/storyboards/${state.sbChapterId}/scene-runs/${encodeURIComponent(group.shots[0].id)}/merge`, { method: 'POST' });
        if (!btn.isConnected) return;
        const missing = Array.isArray(res.missingShotIds) ? res.missingShotIds : [];
        setStatus(`${sceneGroupLabel(group)} · ${res.shotCount} 镜 · ${formatClock(Number(res.durationSec) || 0)}${missing.length ? `，缺 ${missing.join(' ')}` : ''}`);
        // src 带版本号，避免重合并后读到浏览器旧缓存
        const mergedSrc = res.videoUrl ? `${res.videoUrl}${res.videoUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(res.mergedAt || '')}` : '';
        openMediaLightbox({
          video: true,
          src: mergedSrc,
          poster: group.shots.find((s) => s.keyframeUrl)?.keyframeUrl || '',
          downloadName: chapterVideoFilename(sceneGroupLabel(group), res.videoUrl),
          opener: btn,
        });
      } catch (err) {
        if (btn.isConnected) setStatus(err.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    });
  });

  stageBody.querySelectorAll('[data-jump-scene]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedSceneId = btn.dataset.jumpScene;
      state.selectedSceneStateId = btn.dataset.jumpState;
      setSubtab('scenes', { preserveSelection: true });
    });
  });
  stageBody.querySelectorAll('[data-jump-char]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedCharId = btn.dataset.jumpChar;
      state.selectedVariantId = '';
      state.charRenaming = false;
      setSubtab('characters', { preserveSelection: true });
    });
  });
  stageBody.querySelectorAll('[data-jump-prop]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedPropId = btn.dataset.jumpProp;
      setSubtab('props', { preserveSelection: true });
    });
  });
}

if (dramaView) {
  syncSubtabButtons();
  subtabBtns.forEach((btn) => {
    btn.addEventListener('click', () => setSubtab(btn.dataset.dramaTab));
  });

  projectSelect?.addEventListener('change', () => {
    if (projectSelect.value) void loadProjectBundle(projectSelect.value);
  });

  const stepChapter = (delta) => {
    const chapters = state.bundle?.chapters || [];
    const idx = chapters.findIndex((c) => Number(c.chapter_id) === Number(state.sbChapterId));
    const target = idx >= 0 ? chapters[idx + delta] : null;
    if (target) void loadStoryboard(target.chapter_id);
  };
  prevChapterBtn?.addEventListener('click', () => stepChapter(-1));
  nextChapterBtn?.addEventListener('click', () => stepChapter(1));

  chapterSearchInput?.addEventListener('focus', () => {
    chapterSearchInput.select();
    renderChapterDropdown('');
  });

  chapterSearchInput?.addEventListener('input', () => {
    renderChapterDropdown(chapterSearchInput.value);
  });

  chapterSearchInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      closeChapterDropdown({ restore: true });
      chapterSearchInput.blur();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = getMatchedChapters(chapterSearchInput.value)[0];
      if (first) selectChapterFromPicker(first.chapter_id);
    }
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest?.('.drama-chapter-picker')) {
      closeChapterDropdown({ restore: true });
    }
  });

  window.addEventListener('webasset:workspace-change', (event) => {
    if (event.detail?.workspace !== 'drama') return;
    if (!state.initialized) {
      state.initialized = true;
      void loadProjects();
    }
  });

  if (location.hash === '#drama') {
    state.initialized = true;
    void loadProjects();
  }
}
