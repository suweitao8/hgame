import { createSidebarSquareCard } from './hgame-shared.js';
import { recall, remember } from './library-state.mjs';
import { showPreview, studioCards } from '/app.js';

const search = document.querySelector('#studio-search');
const list = document.querySelector('#studio-list');
const stage = document.querySelector('#studio-stage');
let pages = [], selected, request;

function renderList() {
  const query = search.value.trim().toLowerCase();
  list.replaceChildren();
  for (const page of pages) {
    if (!`${page.category} ${page.title} ${page.id}`.toLowerCase().includes(query)) continue;
    const {button} = createSidebarSquareCard({
      name:page.title,
      thumbUrl:page.cover,
      badge:page.title.slice(0,2),
      active:page.id === selected,
      className:'asset-character-item',
      onClick:()=>{ location.hash='studio/'+page.id; },
    });
    button.dataset.page = page.id;
    list.append(button);
  }
  if (!list.childElementCount) {
    const empty = document.createElement('p');
    empty.className = 'asset-character-list-empty';
    empty.textContent = '无匹配结果';
    list.append(empty);
  }
}
search.oninput = renderList;
window.addEventListener('webasset:workspace-change',({detail})=>{
  if (detail.workspace !== 'studio') {
    request?.abort();
    search.value = '';
  }
});

export async function openPage(id) {
  const route = location.hash;
  request?.abort();
  const {signal} = request = new AbortController();
  try {
    const response = await fetch('/api/pages',{cache:'no-store',signal});
    if (!response.ok) throw Error(response.status);
    const {mount,pages:entries} = await response.json();
    if (signal.aborted || location.hash !== route) return;
    const base = location.origin+mount;
    pages = entries.filter(p=>Object.hasOwn(studioCards,p.id))
      .map(p=>({...p,cover:base+'assets/'+studioCards[p.id]}));
    const page = (id && entries.find(p=>p.id===id))
      || pages.find(p=>p.id===recall('studio.page')) || pages[0];
    if (!page) { stage.textContent='暂无实机页面'; return; }
    selected = page.id;
    const listed = Object.hasOwn(studioCards,selected);
    if (listed) remember('studio.page',selected);
    if (route !== '#studio/'+selected) history.replaceState(null,'','#studio/'+selected);
    document.title = page.title+' · WebAsset';
    renderList();
    if (listed && !list.querySelector('[aria-current=true]')) {
      search.value='';
      renderList();
    }
    list.querySelector('[aria-current=true]')?.scrollIntoView({block:'nearest'});
    if (page.missing.length) stage.textContent = '缺少文件 · '+page.missing.join('、');
    else showPreview(stage,base,page);
  } catch(error) {
    if (!signal.aborted) {
      console.error(error);
      stage.textContent='实机加载失败';
    }
  }
}
