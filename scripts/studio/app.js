const $ = selector => document.querySelector(selector);
const labels = {pending:'待审', approved:'通过', revise:'返工'};
const icons = {audio:'♫', video:'▶', model:'◇', other:'…'};
const source = path => '/' + path.split('/').map(encodeURIComponent).join('/');
const category = item => {
  const type = item.type.split('/')[0];
  if (item.path.match(/\.fbx$/i)) return 'model';
  return ['image','audio','video','model'].includes(type) ? type : 'other';
};
let project, selected;
for (const [value,label] of Object.entries(labels)) {
  for (const select of ['#status','#filter']) $(select).add(new Option(label,value));
}

function show(item) {
  selected = item;
  $('aside').hidden = !item;
  $('#preview').replaceChildren();
  $('output').textContent = '';
  $('#list .active')?.classList.remove('active');
  if (!item) return;
  $('#list').children[item.index].classList.add('active');
  $('#file').textContent = item.path + ' ↓';
  $('#file').href = source(item.path);
  $('#size').textContent = item.type + ' · ' + (item.size / 1024).toFixed(1) + ' KB';
  $('#note').value = item.note;
  $('#status').value = item.status;
  const type = category(item);
  if (['image','audio','video'].includes(type) && item.type !== 'image/ktx2') {
    const media = document.createElement(type === 'image' ? 'img' : type);
    media.src = source(item.path);
    media.controls = true;
    media.onerror = () => { if (selected === item) $('#preview').textContent = '预览失败，可下载查看'; };
    $('#preview').append(media);
  } else $('#preview').textContent = '下载查看源文件';
}

function render() {
  const q = $('#search').value.trim().toLowerCase();
  const kind = $('#kind').value;
  const filter = $('#filter').value;
  const items = project.assets.filter(item =>
    (!kind || category(item) === kind) && (!filter || item.status === filter) &&
    (item.path + ' ' + item.note).toLowerCase().includes(q));
  $('#count').textContent = items.length + ' / ' + project.assets.length;
  const list = $('#list');
  list.replaceChildren();
  items.forEach((item,index) => {
    item.index = index;
    const button = document.createElement('button');
    const type = category(item);
    if (type === 'image' && item.type !== 'image/ktx2') {
      const img = new Image();
      img.loading = 'lazy';
      img.src = source(item.path);
      button.append(img);
    } else {
      const icon = document.createElement('strong');
      icon.textContent = icons[type] || '◇';
      button.append(icon);
    }
    button.title = item.path;
    const name = document.createElement('span');
    name.textContent = item.path.split('/').pop();
    const badge = document.createElement('small');
    badge.textContent = labels[item.status];
    badge.className = item.status;
    button.append(name,badge);
    button.onclick = () => show(item);
    list.append(button);
  });
  if (!items.length) list.textContent = '暂无匹配资产';
  show(items.find(item => item.path === selected?.path) || items[0]);
}

$('form').onsubmit = async event => {
  event.preventDefault();
  const item = selected;
  const data = {path:item.path, status:$('#status').value, note:$('#note').value};
  const button = $('form button');
  button.disabled = true;
  try {
    const res = await fetch('/api/notes', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
    if (!res.ok) throw Error();
    Object.assign(item,data);
    if (item === selected) {
      render();
      if (item === selected) $('output').textContent = '已保存';
    }
  } catch {
    if (item === selected) $('output').textContent = '保存失败，请重试';
  } finally { button.disabled = false; }
};

async function navigate() {
  const assets = location.hash === '#assets';
  $('#game').replaceChildren();
  $('#preview').replaceChildren();
  $('#game').hidden = assets;
  $('#assets').hidden = !assets;
  for (const link of document.querySelectorAll('nav a')) {
    link.classList.toggle('active', link.hash === (assets ? '#assets' : '#game'));
  }
  $('[role=alert]').textContent = '';
  try {
    project = await (await fetch('/api/assets')).json();
    if (assets !== (location.hash === '#assets')) return;
    $('#brand').textContent = project.name || project.id;
    document.title = $('#brand').textContent + ' · 项目工作台';
    $('#open').href = source(project.entry);
    if (assets) return render();
    const frame = document.createElement('iframe');
    frame.title = '游戏';
    frame.src = $('#open').href;
    frame.allowFullscreen = true;
    frame.onload = () => frame.focus();
    $('#game').replaceChildren(frame);
  } catch { $('[role=alert]').textContent = '工作台加载失败，请检查服务后刷新'; }
}
$('#refresh').onclick = navigate;
for (const id of ['#search','#kind','#filter']) $(id).oninput = render;
window.addEventListener('hashchange',navigate);
navigate();
