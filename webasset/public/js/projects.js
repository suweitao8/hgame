import { recall, remember } from './library-state.mjs';
import { sceneProject } from './character-filter.mjs';

const root = '/api/hgame/shared/';
const select = document.querySelector('#character-category');
const read = async (name, fallback) => {
  try {
    const res = await fetch(root + name, {cache:'no-cache'});
    if (res.ok) return await res.json();
  } catch { /* Individual workspaces report their own load errors. */ }
  return fallback;
};
export const categoriesReady = read('categories.json',{});
export const sharedReady = read('index.json',null);
const projectNames = new Set();
const studioLink = document.createElement('a');
studioLink.className = 'nav-tab';
studioLink.style.textDecoration = 'none';
studioLink.textContent = '实机';
let studio;
function syncStudio() {
  if (studio && select.value === studio.project) {
    studioLink.href = studio.path;
    document.querySelector('.main-nav').append(studioLink);
  } else studioLink.remove();
}
fetch('/api/project-studio',{cache:'no-store'}).then(r=>r.ok ? r.json() : null).then(data=>{
  studio = data;
  syncStudio();
}).catch(()=>studioLink.remove());
export function addProjects(names) {
  for (const name of names) if (name) projectNames.add(name);
  const saved = recall('project', recall('character.category'));
  const sorted = [...projectNames].sort((a,b) =>
    Number(a === '未分类') - Number(b === '未分类') || a.localeCompare(b,'zh-CN'));
  select.replaceChildren(new Option('全部项目',''), ...sorted.map(x => new Option(x,x)));
  if (projectNames.has(saved)) select.value = saved;
  select.disabled = false;
  syncStudio();
}
export function setProject(name) {
  select.value = name;
  syncStudio();
  remember('project', select.value);
  remember('character.category', '');
  window.dispatchEvent(new Event('webasset:project-change'));
}
select.onchange = () => setProject(select.value);
export const projectReady = Promise.all([categoriesReady,sharedReady]).then(([categories,rows]) => {
  addProjects([...Object.values(categories), '未分类',
    ...(rows || []).filter(r => r.type === 'scene').map(r => sceneProject(r,categories))]);
});
export function projectKey(key) {
  return select.value ? key + '.' + select.value : key;
}
