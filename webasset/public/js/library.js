import { workspaceFor, remember } from './library-state.mjs';
const tabs = [...document.querySelectorAll('button[data-workspace]')];
const views = new Map(tabs.map(tab => [tab.dataset.workspace, document.getElementById(tab.getAttribute('aria-controls'))]));

function activate() {
  const hash = location.hash.slice(1);
  const workspace = workspaceFor(hash, views);
  remember('workspace', workspace);
  if (hash !== workspace) history.replaceState(null, '', '#' + workspace);
  for (const tab of tabs) {
    const active = tab.dataset.workspace === workspace;
    views.get(tab.dataset.workspace).hidden = !active;
    tab.setAttribute('aria-selected', String(active));
    tab.tabIndex = active ? 0 : -1;
    if (active) document.title = tab.textContent + ' · WebAsset';
  }
  if (workspace === 'characters') void import('./site.js');
  window.dispatchEvent(new CustomEvent('webasset:workspace-change', {detail: {workspace}}));
}
tabs.forEach((tab, i) => {
  tab.onclick = () => { location.hash = tab.dataset.workspace; };
  tab.onkeydown = event => {
    const next = { ArrowRight: i+1, ArrowLeft: i-1, Home: 0, End: tabs.length-1 }[event.key];
    if (!Number.isInteger(next)) return;
    event.preventDefault();
    const target = tabs[(next+tabs.length)%tabs.length];
    target.focus();
    target.click();
  };
});
window.addEventListener('hashchange', activate);
activate();
