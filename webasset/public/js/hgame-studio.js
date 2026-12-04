import { createSidebarSquareCard } from './hgame-shared.js';

const studioView = document.querySelector('#studio-view');
const historyList = document.querySelector('#studio-history-list');
const modeTabs = [...document.querySelectorAll('#studio-view .studio-mode-tab')];
const toVideoBtn = document.querySelector('#studio-to-video');
const asRefBtn = document.querySelector('#studio-as-ref');
const asRefVideoBtn = document.querySelector('#studio-as-ref-video');
const chatClearBtn = document.querySelector('#studio-chat-clear');
const detailPromptEl = document.querySelector('#studio-detail-prompt');
const emptyEl = document.querySelector('#studio-empty');
const previewImg = document.querySelector('#studio-preview-img');
const previewVideo = document.querySelector('#studio-preview-video');
const chatLogEl = document.querySelector('#studio-chat-log');
const promptInput = document.querySelector('#studio-prompt');
const refImgGroup = document.querySelector('#studio-ref-img-group');
const imgControls = document.querySelector('#studio-img-controls');
const imgSizeSelect = document.querySelector('#studio-img-size');
const imgRatioSelect = document.querySelector('#studio-img-ratio');
const vidControls = document.querySelector('#studio-vid-controls');
const vidImageInput = document.querySelector('#studio-video-image');
const refPreviewWrap = document.querySelector('#studio-ref-preview-wrap');
const refPreviewImg = document.querySelector('#studio-ref-preview');
const refClearBtn = document.querySelector('#studio-ref-clear');
const refVideoInput = document.querySelector('#studio-ref-video-input');
const refVideoWrap = document.querySelector('#studio-ref-video-wrap');
const refVideoNameEl = document.querySelector('#studio-ref-video-name');
const refVideoClearBtn = document.querySelector('#studio-ref-video-clear');
const studioControlsEl = document.querySelector('#studio-view .studio-controls');
const vidDurationSelect = document.querySelector('#studio-vid-duration');
const vidSizeSelect = document.querySelector('#studio-vid-size');
const vidRatioSelect = document.querySelector('#studio-vid-ratio');
const submitBtn = document.querySelector('#studio-submit');
const statusEl = document.querySelector('#studio-status');

let initialized = false;
let currentMode = 'image';
let historyItems = [];
let activeItemId = null;
let activeImageId = null;
let activeVideoId = null;
let whiteModelItems = [];
let activeWhiteModelId = null;
let selectedRef = null; // { dataUrl?, localAssetId?, previewUrl }
let selectedRefVideo = null; // { dataUrl?, localVideoAssetId?, localWhiteModelFile?, name }
let chatSessions = [];
let activeChatId = null;
let chatsLoaded = false;
let chatMessages = [];
const activePolls = new Map(); // promptId -> timerId
let liveTickTimer = 0;

function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '';
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const mins = Math.floor(ms / 60000);
  const secs = Math.round((ms % 60000) / 1000);
  return `${mins}m ${secs}s`;
}

function setStatus(text) {
  if (statusEl) statusEl.textContent = text || '';
}

function badgeInfoForItem(item) {
  const status = item.status || (item.url ? 'done' : 'queued');
  if (status === 'queued') {
    return { state: 'queued', text: '排队中' };
  }
  if (status === 'running') {
    const elapsed = typeof item.runningAtMs === 'number'
      ? formatDuration(Math.max(0, Date.now() - item.runningAtMs))
      : '';
    return {
      state: 'running',
      text: elapsed ? `生成中 ${elapsed}` : '生成中',
    };
  }
  if (status === 'error') {
    return { state: 'error', text: '失败' };
  }
  return {
    state: 'done',
    text: formatDuration(item.durationMs),
  };
}

function kindLabel(item) {
  return item?.kind === 'video' ? '视频' : '图片';
}

function syncLiveBadges() {
  let hasRunning = false;
  for (const item of historyItems) {
    if (item.status === 'running') {
      hasRunning = true;
      const badgeEl = historyList?.querySelector(`.studio-card-badge[data-job-id="${CSS.escape(item.id)}"]`);
      const info = badgeInfoForItem(item);
      if (badgeEl) {
        badgeEl.dataset.state = info.state;
        badgeEl.textContent = info.text;
      }
      if (item.id === activeItemId && currentMode !== 'text' && ((item.kind || 'image') === (currentMode === 'video' ? 'video' : 'image'))) {
        setStatus(`${kindLabel(item)} · ${info.text}`);
      }
    }
  }
  if (!hasRunning && liveTickTimer) {
    clearInterval(liveTickTimer);
    liveTickTimer = 0;
  }
}

function ensureLiveTicker() {
  if (!liveTickTimer && historyItems.some((it) => it.status === 'running')) {
    liveTickTimer = setInterval(syncLiveBadges, 500);
  }
}

function createChatMessageElement(msg) {
  const wrap = document.createElement('div');
  wrap.className = `studio-chat-msg studio-chat-${msg.role === 'user' ? 'user' : 'assistant'}${msg.streaming ? ' studio-chat-streaming' : ''}`;
  if (msg.thinking || msg.streaming) {
    const details = document.createElement('details');
    details.className = 'studio-chat-think';
    if (msg.thinking && !msg.content && msg.streaming) details.open = true;
    if (!msg.thinking) details.hidden = true;
    const summary = document.createElement('summary');
    summary.textContent = msg.streaming && !msg.content ? '思考中...' : '思考';
    const thinkBody = document.createElement('div');
    thinkBody.textContent = msg.thinking || '';
    details.append(summary, thinkBody);
    wrap.append(details);
  }
  const body = document.createElement('div');
  body.className = 'studio-chat-body';
  body.textContent = msg.content || (msg.streaming && !msg.thinking ? '思考中...' : '');
  wrap.append(body);
  return wrap;
}

function renderChatLog() {
  if (!chatLogEl) return;
  chatLogEl.replaceChildren();
  if (!chatMessages.length) {
    const empty = document.createElement('div');
    empty.className = 'hgame-empty';
    empty.textContent = 'Qwen3.8-27B 就绪';
    chatLogEl.append(empty);
    return;
  }
  for (const msg of chatMessages) {
    chatLogEl.append(createChatMessageElement(msg));
  }
  chatLogEl.scrollTop = chatLogEl.scrollHeight;
}

async function probeLlmStatus() {
  try {
    const res = await fetch('/api/comfy/llm/status');
    const data = await res.json();
    if (currentMode === 'text') {
      setStatus(data.connected ? `${data.model || 'Qwen3.8-27B'} · 就绪` : '文本模型未连接');
    }
  } catch { /* ignore */ }
}

function defaultItemForMode(mode) {
  const targetKind = mode === 'video' ? 'video' : 'image';
  const list = historyItems.filter((it) => (it.kind || 'image') === targetKind);
  const preferredId = targetKind === 'video' ? activeVideoId : activeImageId;
  return list.find((it) => it.id === preferredId) || list[0] || null;
}

async function loadChatSessions() {
  try {
    const res = await fetch('/api/comfy/llm/chats');
    const data = await res.json();
    if (!res.ok) return;
    chatsLoaded = true;
    chatSessions = Array.isArray(data.chats) ? data.chats : [];
    if (!activeChatId && !chatMessages.length && chatSessions.length) {
      activeChatId = chatSessions[0].id;
      chatMessages = (chatSessions[0].messages || []).map((m) => ({ ...m }));
      if (currentMode === 'text') renderChatLog();
    }
    if (currentMode === 'text') renderHistory();
  } catch { /* ignore */ }
}

async function persistActiveChat() {
  const cleanMsgs = chatMessages
    .filter((m) => !m.streaming && !m.error && (m.content || m.thinking))
    .map(({ role, content, thinking }) => ({
      role,
      content: content || '',
      ...(thinking ? { thinking } : {}),
    }));
  if (!cleanMsgs.length) return;
  try {
    const res = await fetch('/api/comfy/llm/chats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: activeChatId || undefined,
        messages: cleanMsgs,
      }),
    });
    const data = await res.json();
    if (res.ok && data.chat) {
      activeChatId = data.chat.id;
      chatSessions = [data.chat, ...chatSessions.filter((c) => c.id !== data.chat.id)];
      if (currentMode === 'text') renderHistory();
    }
  } catch { /* ignore */ }
}

async function deleteChatSession(session) {
  if (!session?.id) return;
  try {
    const res = await fetch(`/api/comfy/llm/chats/${encodeURIComponent(session.id)}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) return;
  } catch {
    return;
  }
  const idx = chatSessions.findIndex((c) => c.id === session.id);
  if (idx >= 0) chatSessions.splice(idx, 1);
  if (activeChatId === session.id) {
    const next = chatSessions[idx] || chatSessions[idx - 1] || chatSessions[0] || null;
    activeChatId = next?.id || null;
    chatMessages = next ? (next.messages || []).map((m) => ({ ...m })) : [];
    if (currentMode === 'text') renderChatLog();
  }
  if (currentMode === 'text') renderHistory();
}

function showWhiteModel(item) {
  activeWhiteModelId = item?.id || null;
  if (currentMode !== 'whitemodel') return;
  if (detailPromptEl) {
    detailPromptEl.hidden = true;
    detailPromptEl.textContent = '';
  }
  if (previewImg) {
    previewImg.hidden = true;
    previewImg.removeAttribute('src');
  }
  if (asRefBtn) asRefBtn.hidden = true;
  if (toVideoBtn) toVideoBtn.hidden = true;
  if (!item) {
    if (emptyEl) {
      emptyEl.textContent = '暂无白模视频';
      emptyEl.hidden = false;
    }
    hideMediaElements();
    if (asRefVideoBtn) asRefVideoBtn.hidden = true;
    setStatus('');
    renderHistory();
    return;
  }
  if (emptyEl) emptyEl.hidden = true;
  if (previewVideo) {
    previewVideo.src = item.url;
    previewVideo.defaultPlaybackRate = 2;
    previewVideo.playbackRate = 2;
    previewVideo.hidden = false;
    previewVideo.play().catch(() => {});
  }
  if (asRefVideoBtn) asRefVideoBtn.hidden = false;
  setStatus(`白模 · ${item.name || item.filename}`);
  renderHistory();
}

async function loadWhiteModels() {
  try {
    const res = await fetch('/api/comfy/white-models');
    const data = await res.json();
    if (!res.ok) return;
    whiteModelItems = Array.isArray(data.items) ? data.items : [];
    const active = whiteModelItems.find((it) => it.id === activeWhiteModelId) || whiteModelItems[0] || null;
    activeWhiteModelId = active?.id || null;
    if (currentMode === 'whitemodel') {
      showWhiteModel(active);
    }
  } catch { /* ignore */ }
}

async function deleteWhiteModelItem(item) {
  if (!item?.filename) return;
  try {
    const res = await fetch(`/api/comfy/white-models/${encodeURIComponent(item.filename)}`, { method: 'DELETE' });
    if (!res.ok && res.status !== 404) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.message || `删除失败 (HTTP ${res.status})`);
    }
  } catch (err) {
    setStatus(err.message || '删除失败');
    return;
  }
  const idx = whiteModelItems.findIndex((it) => it.id === item.id);
  if (idx >= 0) whiteModelItems.splice(idx, 1);
  if (selectedRefVideo?.localWhiteModelFile === item.filename) {
    clearRefVideo();
  }
  if (activeWhiteModelId === item.id) {
    const nextItem = whiteModelItems[idx] || whiteModelItems[idx - 1] || whiteModelItems[0] || null;
    showWhiteModel(nextItem);
  } else {
    renderHistory();
  }
}

function setMode(mode) {
  currentMode = ['video', 'text', 'whitemodel'].includes(mode) ? mode : 'image';
  for (const tab of modeTabs) {
    const active = tab.dataset.studioMode === currentMode;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  if (studioControlsEl) studioControlsEl.hidden = currentMode === 'whitemodel';
  if (imgControls) imgControls.hidden = currentMode !== 'image';
  if (vidControls) vidControls.hidden = currentMode !== 'video';
  if (refImgGroup) refImgGroup.hidden = currentMode === 'text' || currentMode === 'whitemodel';
  if (chatClearBtn) chatClearBtn.hidden = currentMode !== 'text';
  if (chatLogEl) chatLogEl.hidden = currentMode !== 'text';

  if (currentMode === 'text') {
    if (detailPromptEl) detailPromptEl.hidden = true;
    if (emptyEl) emptyEl.hidden = true;
    if (asRefBtn) asRefBtn.hidden = true;
    if (toVideoBtn) toVideoBtn.hidden = true;
    if (asRefVideoBtn) asRefVideoBtn.hidden = true;
    hideMediaElements();
    renderHistory();
    renderChatLog();
    if (!chatsLoaded) void loadChatSessions();
    void probeLlmStatus();
  } else if (currentMode === 'whitemodel') {
    const active = whiteModelItems.find((it) => it.id === activeWhiteModelId) || whiteModelItems[0] || null;
    showWhiteModel(active);
    void loadWhiteModels();
  } else {
    if (emptyEl) emptyEl.textContent = '输入提示词生成';
    showResult(defaultItemForMode(currentMode));
  }

  if (submitBtn) {
    submitBtn.dataset.studioMode = currentMode;
    submitBtn.textContent = currentMode === 'video' ? '生成视频' : currentMode === 'text' ? '发送' : '生成图片';
  }
  if (promptInput) {
    promptInput.placeholder = currentMode === 'video' ? '视频提示词' : currentMode === 'text' ? '对话内容' : '图片提示词';
  }
}

function nearestRatioOption(naturalWidth, naturalHeight, selectEl) {
  if (!selectEl || !(naturalWidth > 0) || !(naturalHeight > 0)) return '';
  const targetRatio = naturalWidth / naturalHeight;
  let bestVal = '';
  let bestDiff = Infinity;
  for (const opt of selectEl.options) {
    const [rw = 0, rh = 0] = String(opt.value || '').split(':').map(Number);
    if (!(rw > 0) || !(rh > 0)) continue;
    const diff = Math.abs(Math.log(targetRatio / (rw / rh)));
    if (diff < bestDiff) {
      bestDiff = diff;
      bestVal = opt.value;
    }
  }
  return bestVal;
}

function syncVideoRatioFromRefPreview() {
  if (!selectedRef?.autoSyncVidRatio || !vidRatioSelect) return;
  const nw = refPreviewImg?.naturalWidth || 0;
  const nh = refPreviewImg?.naturalHeight || 0;
  if (!(nw > 0) || !(nh > 0)) return;
  const matched = nearestRatioOption(nw, nh, vidRatioSelect);
  if (matched) vidRatioSelect.value = matched;
  selectedRef.autoSyncVidRatio = false;
}

function renderRefImage() {
  if (!refPreviewWrap || !refPreviewImg) return;
  if (selectedRef?.previewUrl) {
    refPreviewImg.src = selectedRef.previewUrl;
    refPreviewWrap.hidden = false;
    if (refPreviewImg.complete && refPreviewImg.naturalWidth > 0) {
      syncVideoRatioFromRefPreview();
    }
  } else {
    refPreviewImg.removeAttribute('src');
    refPreviewWrap.hidden = true;
  }
}

function clearRefImage() {
  selectedRef = null;
  if (vidImageInput) vidImageInput.value = '';
  renderRefImage();
}

function renderRefVideo() {
  if (!refVideoWrap || !refVideoNameEl) return;
  if (selectedRefVideo?.name || selectedRefVideo?.localVideoAssetId || selectedRefVideo?.localWhiteModelFile || selectedRefVideo?.dataUrl) {
    refVideoNameEl.textContent = selectedRefVideo.name || '参考视频.mp4';
    refVideoNameEl.title = selectedRefVideo.name || '参考视频';
    refVideoWrap.hidden = false;
  } else {
    refVideoNameEl.textContent = '';
    refVideoWrap.hidden = true;
  }
}

function clearRefVideo() {
  selectedRefVideo = null;
  if (refVideoInput) refVideoInput.value = '';
  renderRefVideo();
}

function hideMediaElements() {
  if (previewImg) {
    previewImg.hidden = true;
    previewImg.removeAttribute('src');
  }
  if (previewVideo) {
    previewVideo.pause();
    previewVideo.hidden = true;
    previewVideo.removeAttribute('src');
  }
}

function showResult(item) {
  activeItemId = item?.id || null;
  if (item?.id) {
    if ((item.kind || 'image') === 'video') activeVideoId = item.id;
    else activeImageId = item.id;
  }
  if (currentMode === 'text' || currentMode === 'whitemodel') {
    return;
  }
  if (!item) {
    if (detailPromptEl) {
      detailPromptEl.hidden = true;
      detailPromptEl.textContent = '';
    }
    if (emptyEl) emptyEl.hidden = false;
    hideMediaElements();
    if (asRefBtn) asRefBtn.hidden = true;
    if (toVideoBtn) toVideoBtn.hidden = true;
    if (asRefVideoBtn) asRefVideoBtn.hidden = true;
    setStatus('');
    renderHistory();
    return;
  }

  if (detailPromptEl) {
    const text = (item.prompt || '').trim() || (item.kind === 'video' ? '图生视频' : '');
    const en = item.effectivePrompt && item.effectivePrompt !== item.prompt ? item.effectivePrompt : '';
    detailPromptEl.textContent = en ? `${text}\nEN: ${en}` : text;
    detailPromptEl.hidden = !text;
  }

  const status = item.status || (item.url ? 'done' : 'queued');
  if (status !== 'done' || !item.url) {
    if (emptyEl) emptyEl.hidden = true;
    hideMediaElements();
    if (asRefBtn) asRefBtn.hidden = true;
    if (toVideoBtn) toVideoBtn.hidden = true;
    if (asRefVideoBtn) asRefVideoBtn.hidden = true;
    if (status === 'error') {
      setStatus(`${kindLabel(item)} · 失败: ${item.error || '未知错误'}`);
    } else {
      setStatus(`${kindLabel(item)} · ${badgeInfoForItem(item).text}`);
    }
    renderHistory();
    return;
  }

  if (emptyEl) emptyEl.hidden = true;
  if (item.kind === 'video') {
    if (previewImg) {
      previewImg.hidden = true;
      previewImg.removeAttribute('src');
    }
    if (previewVideo) {
      previewVideo.src = item.url;
      previewVideo.defaultPlaybackRate = 2;
      previewVideo.playbackRate = 2;
      previewVideo.hidden = false;
      previewVideo.play().catch(() => {});
    }
    if (asRefBtn) asRefBtn.hidden = true;
    if (toVideoBtn) toVideoBtn.hidden = true;
    if (asRefVideoBtn) asRefVideoBtn.hidden = false;
  } else {
    if (previewVideo) {
      previewVideo.pause();
      previewVideo.hidden = true;
      previewVideo.removeAttribute('src');
    }
    if (previewImg) {
      previewImg.src = item.url;
      previewImg.hidden = false;
    }
    if (asRefBtn) asRefBtn.hidden = false;
    if (toVideoBtn) toVideoBtn.hidden = false;
    if (asRefVideoBtn) asRefVideoBtn.hidden = true;
  }
  const dur = formatDuration(item.durationMs);
  setStatus([kindLabel(item), item.model, dur ? `耗时 ${dur}` : ''].filter(Boolean).join(' · '));
  renderHistory();
}

async function deleteHistoryItem(item) {
  if (!item) return;
  const status = item.status || (item.url ? 'done' : 'queued');
  if ((status === 'done' || item.id?.startsWith('job-')) && item.id) {
    try {
      const res = await fetch(`/api/comfy/history/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.message || `删除失败 (HTTP ${res.status})`);
      }
    } catch (err) {
      setStatus(err.message || '删除失败');
      return;
    }
  }
  if (item.promptId) {
    clearJobPoll(item.promptId);
  }

  const idx = historyItems.findIndex((it) => it.id === item.id);
  if (idx >= 0) historyItems.splice(idx, 1);
  if (selectedRef?.localAssetId === item.id) {
    clearRefImage();
  }
  if (selectedRefVideo?.localVideoAssetId === item.id) {
    clearRefVideo();
  }
  if (activeItemId === item.id) {
    const targetKind = (item.kind || 'image') === 'video' ? 'video' : 'image';
    const sameKind = historyItems.filter((it) => (it.kind || 'image') === targetKind);
    const nextItem = sameKind[0] || null;
    if (targetKind === 'video') activeVideoId = nextItem?.id || null;
    else activeImageId = nextItem?.id || null;
    showResult(nextItem);
  } else {
    renderHistory();
  }
}

function renderHistory() {
  if (!historyList) return;
  historyList.replaceChildren();
  if (currentMode === 'text') {
    if (!chatSessions.length) {
      const empty = document.createElement('span');
      empty.className = 'game-list-empty';
      empty.textContent = '暂无对话';
      historyList.append(empty);
      return;
    }
    for (const session of chatSessions) {
      const card = document.createElement('div');
      card.className = 'studio-chat-session-card';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `studio-chat-session-btn${session.id === activeChatId ? ' active' : ''}`;
      btn.title = session.title || '新对话';
      const titleEl = document.createElement('span');
      titleEl.className = 'studio-chat-session-title';
      titleEl.textContent = session.title || '新对话';
      const metaEl = document.createElement('span');
      metaEl.className = 'studio-chat-session-meta';
      const turns = Math.max(1, Math.ceil((session.messages?.length || 0) / 2));
      metaEl.textContent = `${turns}轮`;
      btn.append(titleEl, metaEl);
      btn.addEventListener('click', () => {
        activeChatId = session.id;
        chatMessages = (session.messages || []).map((m) => ({ ...m }));
        renderHistory();
        renderChatLog();
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'studio-card-delete';
      delBtn.ariaLabel = '删除对话';
      delBtn.title = '删除对话';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        delBtn.disabled = true;
        void deleteChatSession(session).finally(() => { delBtn.disabled = false; });
      });
      card.append(btn, delBtn);
      historyList.append(card);
    }
    return;
  }

  if (currentMode === 'whitemodel') {
    if (!whiteModelItems.length) {
      const empty = document.createElement('span');
      empty.className = 'game-list-empty';
      empty.textContent = '暂无白模';
      historyList.append(empty);
      return;
    }
    for (const item of whiteModelItems) {
      const card = document.createElement('div');
      card.className = 'studio-history-card';
      const { button } = createSidebarSquareCard({
        name: (item.name || item.filename || '白模').slice(0, 20),
        thumbUrl: '',
        badge: '▶',
        active: item.id === activeWhiteModelId,
        className: 'hgame-list-item studio-history-item',
        onClick: () => showWhiteModel(item),
      });
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'studio-card-delete';
      delBtn.ariaLabel = '删除';
      delBtn.title = '删除';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', (event) => {
        event.stopPropagation();
        delBtn.disabled = true;
        void deleteWhiteModelItem(item).finally(() => { delBtn.disabled = false; });
      });
      card.append(button, delBtn);
      historyList.append(card);
    }
    return;
  }

  const targetKind = currentMode === 'video' ? 'video' : 'image';
  const filteredItems = historyItems.filter((it) => (it.kind || 'image') === targetKind);
  if (!filteredItems.length) {
    const empty = document.createElement('span');
    empty.className = 'game-list-empty';
    empty.textContent = targetKind === 'video' ? '暂无视频' : '暂无图片';
    historyList.append(empty);
    return;
  }
  for (const item of filteredItems) {
    const status = item.status || (item.url ? 'done' : 'queued');
    const label = (item.prompt || (item.kind === 'video' ? '视频' : '图片')).slice(0, 20);
    const card = document.createElement('div');
    card.className = 'studio-history-card';
    const { button } = createSidebarSquareCard({
      name: label,
      thumbUrl: status === 'done' && item.kind === 'image' ? item.url : '',
      badge: status === 'done' ? (item.kind === 'video' ? '▶' : '✦') : '',
      active: item.id === activeItemId,
      className: 'hgame-list-item studio-history-item',
      onClick: () => showResult(item),
    });
    const thumbBox = button.querySelector('.sidebar-card-thumb');
    const badgeInfo = badgeInfoForItem(item);
    if (thumbBox && badgeInfo.text) {
      const badgeEl = document.createElement('span');
      badgeEl.className = 'studio-card-badge';
      badgeEl.dataset.state = badgeInfo.state;
      badgeEl.dataset.jobId = item.id;
      badgeEl.textContent = badgeInfo.text;
      thumbBox.append(badgeEl);
    }
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'studio-card-delete';
    delBtn.ariaLabel = '删除';
    delBtn.title = '删除';
    delBtn.textContent = '✕';
    delBtn.addEventListener('click', (event) => {
      event.stopPropagation();
      delBtn.disabled = true;
      void deleteHistoryItem(item).finally(() => { delBtn.disabled = false; });
    });
    card.append(button, delBtn);
    historyList.append(card);
  }
  ensureLiveTicker();
}

async function loadStudioHistory() {
  try {
    const res = await fetch('/api/comfy/config');
    const data = await res.json();
    const doneItems = (Array.isArray(data.items) ? data.items : []).map((it) => ({ ...it, status: 'done' }));
    const pendingItems = (Array.isArray(data.pending) ? data.pending : []).map((it) => ({ ...it, status: it.status || 'queued' }));
    historyItems = [...pendingItems, ...doneItems];
    activeImageId = historyItems.find((it) => (it.kind || 'image') === 'image')?.id || null;
    activeVideoId = historyItems.find((it) => it.kind === 'video')?.id || null;
    if (currentMode === 'text') {
      renderHistory();
    } else {
      showResult(defaultItemForMode(currentMode));
    }
    for (const p of pendingItems) {
      if (p.promptId && !activePolls.has(p.promptId)) {
        void pollJob(p.promptId);
      }
    }
  } catch (err) {
    setStatus(err.message || '加载失败');
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

async function handleImageFile(file) {
  if (!file) return;
  const dataUrl = await readFileAsDataUrl(file);
  selectedRef = { dataUrl, previewUrl: dataUrl, autoSyncVidRatio: true };
  renderRefImage();
}

async function handleVideoFile(file) {
  if (!file) return;
  const dataUrl = await readFileAsDataUrl(file);
  selectedRefVideo = { dataUrl, name: file.name || '参考视频.mp4' };
  renderRefVideo();
}

function clearJobPoll(promptId) {
  const timer = activePolls.get(promptId);
  if (timer) {
    clearTimeout(timer);
    activePolls.delete(promptId);
  }
}

async function pollJob(promptId, retryCount = 0) {
  clearJobPoll(promptId);
  const jobId = `job-${promptId}`;
  try {
    const res = await fetch(`/api/comfy/jobs/${encodeURIComponent(promptId)}`);
    const data = await res.json().catch(() => ({}));
    if (data.status === 'done' && data.item) {
      const doneItem = { ...data.item, status: 'done' };
      const idx = historyItems.findIndex((it) => it.id === jobId || it.promptId === promptId);
      const wasActive = activeItemId === jobId || activeItemId === doneItem.id;
      if (idx >= 0) {
        historyItems.splice(idx, 1, doneItem);
      } else {
        historyItems = [doneItem, ...historyItems];
      }
      const doneKind = (doneItem.kind || 'image') === 'video' ? 'video' : 'image';
      if (doneKind === 'video') activeVideoId = doneItem.id;
      else activeImageId = doneItem.id;
      if (wasActive && currentMode === doneKind) {
        showResult(doneItem);
      } else if (currentMode === doneKind) {
        renderHistory();
      }
      return;
    }
    if ((!res.ok || data.retryable === true) && retryCount < 15) {
      const timer = setTimeout(() => { void pollJob(promptId, retryCount + 1); }, 3000);
      activePolls.set(promptId, timer);
      return;
    }
    if (data.status === 'error' || !res.ok) {
      const target = historyItems.find((it) => it.id === jobId || it.promptId === promptId);
      if (target) {
        target.status = 'error';
        target.error = data.message || `HTTP ${res.status}`;
      }
      const targetKind = (target?.kind || 'image') === 'video' ? 'video' : 'image';
      if (activeItemId === jobId && target && currentMode === targetKind) {
        showResult(target);
      } else if (currentMode === targetKind) {
        renderHistory();
      }
      return;
    }
    const target = historyItems.find((it) => it.id === jobId || it.promptId === promptId);
    if (target) {
      if (data.status === 'running') {
        target.status = 'running';
        if (typeof data.elapsedMs === 'number') {
          target.runningAtMs = Date.now() - data.elapsedMs;
        } else if (typeof target.runningAtMs !== 'number') {
          target.runningAtMs = Date.now();
        }
        ensureLiveTicker();
        syncLiveBadges();
      } else {
        target.status = 'queued';
        target.runningAtMs = null;
        const badgeEl = historyList?.querySelector(`.studio-card-badge[data-job-id="${CSS.escape(target.id)}"]`);
        const info = badgeInfoForItem(target);
        if (badgeEl) {
          badgeEl.dataset.state = info.state;
          badgeEl.textContent = info.text;
        }
        if (target.id === activeItemId && currentMode === ((target.kind || 'image') === 'video' ? 'video' : 'image')) {
          setStatus(`${kindLabel(target)} · ${info.text}`);
        }
      }
    }
    const timer = setTimeout(() => { void pollJob(promptId, 0); }, 2000);
    activePolls.set(promptId, timer);
  } catch (err) {
    if (retryCount < 15) {
      const timer = setTimeout(() => { void pollJob(promptId, retryCount + 1); }, 3000);
      activePolls.set(promptId, timer);
      return;
    }
    const target = historyItems.find((it) => it.id === jobId || it.promptId === promptId);
    if (target) {
      target.status = 'error';
      target.error = err.message || String(err);
      if (activeItemId === jobId) showResult(target);
      else renderHistory();
    }
  }
}

function resolveStudioDimensions(tier = '720p', ratio = '1:1') {
  const key = String(tier || '').toLowerCase();
  const base = key === '1080p' ? 1080 : key === '480p' ? 480 : 720;
  const [rw = 1, rh = 1] = String(ratio || '1:1').split(':').map(Number);
  const wRatio = Number.isFinite(rw) && rw > 0 ? rw : 1;
  const hRatio = Number.isFinite(rh) && rh > 0 ? rh : 1;
  const snap32 = (n) => Math.max(64, Math.round(n / 32) * 32);
  return wRatio >= hRatio
    ? { width: snap32(base * (wRatio / hRatio)), height: snap32(base) }
    : { width: snap32(base), height: snap32(base * (hRatio / wRatio)) };
}

async function submitTextChat() {
  const prompt = (promptInput?.value || '').trim();
  if (!prompt) {
    setStatus('请输入对话内容');
    return;
  }
  const requestMessages = chatMessages
    .filter((m) => !m.streaming && !m.error && (m.content || '').trim())
    .map(({ role, content }) => ({ role, content }));
  chatMessages.push({ role: 'user', content: prompt });
  requestMessages.push({ role: 'user', content: prompt });
  const pendingMsg = { role: 'assistant', content: '', thinking: '', streaming: true };
  chatMessages.push(pendingMsg);
  if (promptInput) promptInput.value = '';
  renderChatLog();
  const msgEl = chatLogEl?.lastElementChild || null;
  const detailsEl = msgEl?.querySelector('.studio-chat-think') || null;
  const summaryEl = detailsEl?.querySelector('summary') || null;
  const thinkBodyEl = detailsEl?.querySelector('div') || null;
  const bodyEl = msgEl?.querySelector('.studio-chat-body') || null;
  const syncPendingDom = () => {
    if (!msgEl) {
      renderChatLog();
      return;
    }
    msgEl.classList.toggle('studio-chat-streaming', Boolean(pendingMsg.streaming));
    if (detailsEl && thinkBodyEl && summaryEl) {
      if (pendingMsg.thinking) {
        detailsEl.hidden = false;
        thinkBodyEl.textContent = pendingMsg.thinking;
        if (pendingMsg.streaming && !pendingMsg.content) {
          detailsEl.open = true;
          summaryEl.textContent = '思考中...';
        } else {
          if (pendingMsg.content && summaryEl.textContent === '思考中...') {
            detailsEl.open = false;
          }
          summaryEl.textContent = '思考';
        }
      } else {
        detailsEl.hidden = true;
      }
    }
    if (bodyEl) {
      bodyEl.textContent = pendingMsg.content || (pendingMsg.streaming ? (pendingMsg.thinking ? '' : '思考中...') : '');
    }
    if (chatLogEl) chatLogEl.scrollTop = chatLogEl.scrollHeight;
  };

  if (submitBtn) submitBtn.disabled = true;
  setStatus('生成中...');
  try {
    const res = await fetch('/api/comfy/llm/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: requestMessages,
        stream: true,
      }),
    });
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.message || `HTTP ${res.status}`);
    }
    if (contentType.includes('text/event-stream') && res.body) {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let sseBuf = '';
      let doneMeta = null;
      const handleLine = (line) => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return;
        const raw = trimmed.slice(5).trim();
        if (!raw) return;
        let evt;
        try {
          evt = JSON.parse(raw);
        } catch {
          return;
        }
        if (evt.type === 'delta') {
          if (evt.reasoning) pendingMsg.thinking += evt.reasoning;
          if (evt.content) pendingMsg.content += evt.content;
          syncPendingDom();
        } else if (evt.type === 'done') {
          doneMeta = evt;
        } else if (evt.type === 'error') {
          throw new Error(evt.message || '连接中断');
        }
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        const lines = sseBuf.split(/\r?\n/);
        sseBuf = lines.pop() || '';
        for (const line of lines) handleLine(line);
      }
      if (sseBuf.trim()) handleLine(sseBuf);
      pendingMsg.streaming = false;
      pendingMsg.content = pendingMsg.content.trim()
        || (pendingMsg.thinking.trim() ? '（仅输出了思考过程，可展开上方“思考”查看）' : '（模型返回为空）');
      syncPendingDom();
      const dur = formatDuration(doneMeta?.durationMs);
      setStatus([doneMeta?.model || 'Qwen3.8-27B', dur ? `耗时 ${dur}` : ''].filter(Boolean).join(' · '));
      await persistActiveChat();
    } else {
      const data = await res.json();
      pendingMsg.streaming = false;
      pendingMsg.content = data.reply || (data.thinking ? '（仅输出了思考过程，可展开上方“思考”查看）' : '（模型返回为空）');
      if (data.thinking) pendingMsg.thinking = data.thinking;
      syncPendingDom();
      const dur = formatDuration(data.durationMs);
      setStatus([data.model || 'Qwen3.8-27B', dur ? `耗时 ${dur}` : ''].filter(Boolean).join(' · '));
      await persistActiveChat();
    }
  } catch (err) {
    pendingMsg.streaming = false;
    pendingMsg.error = true;
    pendingMsg.content = `发送失败：${err.message || '请求中断，请重试'}`;
    syncPendingDom();
    setStatus(err.message || '对话失败');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

async function submitGeneration() {
  if (currentMode === 'whitemodel') return;
  if (currentMode === 'text') {
    await submitTextChat();
    return;
  }
  const prompt = (promptInput?.value || '').trim();
  const hasVideoRef = currentMode === 'video' && Boolean(
    selectedRefVideo?.localVideoAssetId || selectedRefVideo?.localWhiteModelFile || selectedRefVideo?.dataUrl,
  );
  if (!prompt && !selectedRef && !hasVideoRef) {
    setStatus(currentMode === 'video' ? '请输入提示词或选参考图/参考视频' : '请输入提示词或选参考图');
    return;
  }
  if (submitBtn) submitBtn.disabled = true;
  setStatus('提交中');
  try {
    let endpoint = '/api/comfy/generate/image';
    let payload;
    const refPayload = {
      ...(selectedRef?.localAssetId ? { localAssetId: selectedRef.localAssetId } : {}),
      ...(selectedRef?.dataUrl ? { imageDataUrl: selectedRef.dataUrl } : {}),
    };
    if (currentMode === 'image') {
      const { width: w, height: h } = resolveStudioDimensions(imgSizeSelect?.value || '720p', imgRatioSelect?.value || '1:1');
      payload = { prompt, width: w, height: h, ...refPayload };
    } else {
      endpoint = '/api/comfy/generate/video';
      const { width: w, height: h } = resolveStudioDimensions(vidSizeSelect?.value || '480p', vidRatioSelect?.value || '16:9');
      const duration = Number(vidDurationSelect?.value || 3);
      const refVideoPayload = {
        ...(selectedRefVideo?.localVideoAssetId ? { localVideoAssetId: selectedRefVideo.localVideoAssetId } : {}),
        ...(selectedRefVideo?.localWhiteModelFile ? { localWhiteModelFile: selectedRefVideo.localWhiteModelFile } : {}),
        ...(selectedRefVideo?.dataUrl ? { videoDataUrl: selectedRefVideo.dataUrl } : {}),
      };
      payload = {
        prompt,
        width: w,
        height: h,
        duration,
        steps: 4,
        videoModel: 'sulphur3',
        ...refPayload,
        ...refVideoPayload,
      };
    }
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);

    const queuedItem = {
      id: `job-${data.promptId}`,
      promptId: data.promptId,
      kind: data.kind || currentMode,
      ...(data.model ? { model: data.model } : {}),
      prompt: prompt || (hasVideoRef ? (selectedRef ? '白模视频换角' : '视频参考') : ''),
      ...(data.effectivePrompt ? { effectivePrompt: data.effectivePrompt } : {}),
      status: 'queued',
      runningAtMs: null,
      createdAt: new Date().toISOString(),
    };
    historyItems = [queuedItem, ...historyItems];
    showResult(queuedItem);
    void pollJob(data.promptId);
  } catch (err) {
    setStatus(err.message || '提交失败');
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
}

modeTabs.forEach((tab) => {
  tab.addEventListener('click', () => setMode(tab.dataset.studioMode));
});

refPreviewImg?.addEventListener('load', syncVideoRatioFromRefPreview);
chatClearBtn?.addEventListener('click', () => {
  activeChatId = null;
  chatMessages = [];
  renderHistory();
  renderChatLog();
  setStatus('');
  promptInput?.focus();
});
promptInput?.addEventListener('keydown', (event) => {
  if (currentMode === 'text' && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void submitGeneration();
  }
});
submitBtn?.addEventListener('click', () => { void submitGeneration(); });
refClearBtn?.addEventListener('click', clearRefImage);
refVideoClearBtn?.addEventListener('click', clearRefVideo);

vidImageInput?.addEventListener('change', () => {
  const file = vidImageInput.files?.[0];
  if (file) void handleImageFile(file);
});

refVideoInput?.addEventListener('change', () => {
  const file = refVideoInput.files?.[0];
  if (file) void handleVideoFile(file);
});

asRefBtn?.addEventListener('click', () => {
  const item = historyItems.find((it) => it.id === activeItemId);
  if (!item || item.kind !== 'image' || !item.url) return;
  selectedRef = { localAssetId: item.id, previewUrl: item.url, autoSyncVidRatio: true };
  renderRefImage();
  setMode('image');
});

toVideoBtn?.addEventListener('click', () => {
  const item = historyItems.find((it) => it.id === activeItemId);
  if (!item || item.kind !== 'image' || !item.url) return;
  selectedRef = { localAssetId: item.id, previewUrl: item.url, autoSyncVidRatio: true };
  renderRefImage();
  setMode('video');
});

asRefVideoBtn?.addEventListener('click', () => {
  if (currentMode === 'whitemodel') {
    const wmItem = whiteModelItems.find((it) => it.id === activeWhiteModelId);
    if (!wmItem?.filename) return;
    selectedRefVideo = { localWhiteModelFile: wmItem.filename, name: wmItem.name || wmItem.filename };
    renderRefVideo();
    setMode('video');
    return;
  }
  const item = historyItems.find((it) => it.id === activeItemId);
  if (!item || item.kind !== 'video' || !item.url) return;
  selectedRefVideo = { localVideoAssetId: item.id, name: item.prompt || '参考视频.mp4' };
  renderRefVideo();
  setMode('video');
});

window.addEventListener('paste', (event) => {
  if (!studioView || studioView.hidden || currentMode === 'text' || currentMode === 'whitemodel') return;
  const dtFiles = Array.from(event.clipboardData?.files || []);
  const itemFiles = Array.from(event.clipboardData?.items || [])
    .filter((it) => it.kind === 'file')
    .map((it) => it.getAsFile())
    .filter(Boolean);
  const allFiles = [...dtFiles, ...itemFiles];
  const videoFile = allFiles.find((f) => f.type?.startsWith('video/') || /\.(mp4|webm|mov)$/i.test(f.name || ''));
  if (videoFile) {
    event.preventDefault();
    void handleVideoFile(videoFile).then(() => {
      if (currentMode !== 'video') setMode('video');
      setStatus('已粘贴参考视频');
    });
    return;
  }
  const imageFile = allFiles.find((f) => f.type?.startsWith('image/'));
  if (imageFile) {
    event.preventDefault();
    void handleImageFile(imageFile);
  }
});

function ensureStudioLoaded() {
  if (!initialized && studioView && !studioView.hidden) {
    initialized = true;
    setMode('image');
    void loadStudioHistory();
  }
}

window.addEventListener('webasset:workspace-change', (event) => {
  if (event.detail?.workspace === 'studio') ensureStudioLoaded();
});
ensureStudioLoaded();
