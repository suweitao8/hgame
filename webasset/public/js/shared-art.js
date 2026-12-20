const list = document.querySelector('#shared-list');
const search = document.querySelector('#shared-search');
const title = document.querySelector('#shared-title');
const details = document.querySelector('#shared-details');
const preview = document.querySelector('#shared-preview');
const root = '/api/hgame/shared/';
let records = [], type, request;

function select(row) {
  preview.querySelector('video')?.pause();
  preview.replaceChildren();
  preview.scrollLeft = 0;
  title.textContent = row?.name || '暂无匹配资源';
  details.textContent = '';
  if (!row) return;
  for (const button of list.children) button.setAttribute('aria-current', String(button.dataset.id === row.id));
  const images = row.files.filter(f => f.size);
  for (const f of images) {
    const img = new Image();
    img.alt = f.name;
    img.src = root + [row.type, row.id, f.name].map(encodeURIComponent).join('/');
    img.style.cssText = 'object-fit:contain;image-rendering:pixelated;max-height:100%;min-width:0;width:' + 100/images.length + '%';
    img.onclick = () => {
      for (const el of preview.children) {
        const zoom = el.style.flexShrink !== '0';
        el.style.flexShrink = zoom ? '0' : '1';
        el.style.width = zoom ? el.naturalWidth + 'px' : 100/images.length + '%';
        el.style.maxHeight = zoom ? 'none' : '100%';
      }
    };
    preview.append(img);
  }
  const movie = row.files.find(f => f.name.endsWith('.mp4'));
  if (movie) {
    const video = document.createElement('video');
    video.controls = true;
    video.preload = 'none';
    video.poster = preview.firstChild.src;
    video.src = root + [row.type, row.id, movie.name].map(encodeURIComponent).join('/');
    video.style.cssText = 'width:100%;height:100%;object-fit:contain';
    preview.replaceChildren(video);
  }
  details.textContent = [row.project, row.id, images.map(f => f.size.join('×')).join(' + '),
    row.files.map(f => f.name.split('.').pop()).filter((v,i,a) => a.indexOf(v) === i).join(' · ')].join('   /   ');
}
function render() {
  list.replaceChildren();
  const rows = records.filter(r => r.type === type && [r.name,r.id,r.project].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()));
  for (const row of rows) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'hgame-list-item';
    button.textContent = row.name;
    button.dataset.id = row.id;
    button.onclick = () => select(row);
    list.append(button);
  }
  select(rows[0]);
}
async function open(workspace) {
  preview.querySelector('video')?.pause();
  if (!['scenes','bundles'].includes(workspace)) return;
  type = workspace === 'scenes' ? 'scene' : 'character';
  search.value = '';
  try {
    request ??= fetch(root + 'index.json', {cache:'no-cache'}).then(r => r.ok ? r.json() : []);
    records = await request;
    render();
  } catch {
    request = null;
    select(null);
    title.textContent = '资源目录读取失败';
  }
}
search.oninput = render;
window.addEventListener('webasset:workspace-change', e => open(e.detail.workspace));
open(location.hash === '#game' ? 'bundles' : location.hash.slice(1));
