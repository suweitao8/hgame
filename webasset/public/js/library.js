import { workspaceFor, remember } from './library-state.mjs';
import { projectReady, setProject } from './projects.js';
const studioTab = document.querySelector('#nav-studio');
const project = document.querySelector('#character-category');
const studio = await fetch('/api/project-studio',{cache:'no-store'})
  .then(r=>r.ok ? r.json() : null).catch(()=>null);
await projectReady;
function syncStudio() {
  studioTab.hidden = !studio || studio.project !== project.value;
}
syncStudio();
window.addEventListener('webasset:project-change', () => {
  syncStudio();
  if (studioTab.hidden && !document.querySelector('#studio-view').hidden) location.hash = 'characters';
});
const tabs = [...document.querySelectorAll('button[data-workspace]')];
const views = new Map(tabs.map(tab => [tab.dataset.workspace, document.getElementById(tab.getAttribute('aria-controls'))]));

function activate() {
  const hash = location.hash.slice(1);
  const [key, page] = hash.split('/');
  let workspace = workspaceFor(key, views);
  if (workspace === 'studio') {
    if (studio && key === 'studio' && studioTab.hidden) setProject(studio.project);
    if (studioTab.hidden) workspace = 'characters';
  }
  remember('workspace', workspace);
  if (workspace !== 'studio' && hash !== workspace) history.replaceState(null, '', '#' + workspace);
  for (const tab of tabs) {
    const active = tab.dataset.workspace === workspace;
    views.get(tab.dataset.workspace).hidden = !active;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active) document.title = tab.textContent + ' · WebAsset';
  }
  if (workspace === 'studio') {
    void import('./project-studio.js').then(({openPage}) => {
      if (location.hash.slice(1) === hash) openPage(page);
    });
  } else document.querySelector('#studio-stage').replaceChildren();
  if (workspace === 'characters') void import('./site.js');
  window.dispatchEvent(new CustomEvent('webasset:workspace-change', {detail: {workspace}}));
}
tabs.forEach(tab => {
  tab.onclick = () => { location.hash = tab.dataset.workspace; };
  tab.onkeydown = event => {
    const visible = tabs.filter(t=>!t.hidden);
    const i = visible.indexOf(tab);
    const next = { ArrowRight: i+1, ArrowLeft: i-1, Home: 0, End: visible.length-1 }[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    const target = visible[(next+visible.length)%visible.length];
    target.focus();
    target.click();
  };
});
window.addEventListener('hashchange', activate);
activate();
