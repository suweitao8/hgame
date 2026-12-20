import { projectReady, projectKey, sharedReady, categoriesReady } from './projects.js';
import { sceneProject } from './character-filter.mjs';
const project = document.querySelector('#character-category');
import { recall, remember } from './library-state.mjs';
const list = document.querySelector('#shared-list');
const search = document.querySelector('#shared-search');
const title = document.querySelector('#shared-title');
const details = document.querySelector('#shared-details');
const preview = document.querySelector('#shared-preview');
const root = '/api/hgame/shared/';
let records = [], type;

function setZoom(zoomed) {
  preview.classList.toggle('zoomed', zoomed);
  preview.setAttribute('aria-label', zoomed ? '缩小场景' : '放大场景');
  preview.scrollTo(0, 0);
}
preview.onclick = () => setZoom(!preview.classList.contains('zoomed'));

function select(row) {
  preview.replaceChildren();
  setZoom(false);
  const images = row?.files.filter(f => f.size) ?? [];
  preview.hidden = !images.length;
  title.textContent = row?.name || '无匹配场景';
  details.textContent = '';
  if (!row) return;
  remember(projectKey('scene.id'), row.id);
  for (const button of list.children) button.setAttribute('aria-current', String(button.dataset.id === row.id));
  for (const f of images) {
    const img = new Image();
    img.alt = f.name;
    img.src = root + [row.type, row.id, f.name].map(encodeURIComponent).join('/');
    preview.append(img);
  }
  const sizes = images.map(f => f.size.join('×'));
  const dimensions = sizes.length > 1 && new Set(sizes).size === 1
    ? sizes[0] + ' × ' + sizes.length : sizes.join(' + ');
  const formats = [...new Set(images.map(f => f.name.split('.').pop().toUpperCase()))];
  details.textContent = [project.value ? '' : row.category, dimensions, ...formats].filter(Boolean).join(' · ');
}
function render() {
  list.replaceChildren();
  const rows = records.filter(r => r.type === type && (!project.value || project.value === r.category) && [r.name,r.id,r.project,r.category].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()));
  for (const row of rows) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hgame-list-item';
    const thumbnail = new Image();
    thumbnail.alt = '';
    thumbnail.loading = 'lazy';
    thumbnail.src = root + [row.type,row.id,row.files[0].name].map(encodeURIComponent).join('/');
    const name = document.createElement('span');
    name.textContent = row.name;
    button.append(thumbnail, name);
    button.dataset.id = row.id;
    button.onclick = () => select(row);
    list.append(button);
  }
  const id = recall(projectKey('scene.id'));
  select(rows.find(row => row.id === id) || rows[0]);
}
async function open(workspace) {
  if (workspace !== 'scenes') return;
  type = 'scene';
  try {
    await projectReady;
    const categories = await categoriesReady;
    search.value = recall(projectKey('scene.search'));
    const rows = await sharedReady || await fetch(root + 'index.json').then(r => r.json());
    records = rows.map(row => ({...row, category:sceneProject(row,categories)}));
    render();
  } catch {
    select(null);
    title.textContent = '资源目录读取失败';
  }
}
search.oninput = () => {
  remember(projectKey('scene.search'), search.value);
  render();
};
window.addEventListener('webasset:workspace-change', e => open(e.detail.workspace));
open(location.hash.slice(1));

window.addEventListener('webasset:project-change', () => open(location.hash.slice(1)));
