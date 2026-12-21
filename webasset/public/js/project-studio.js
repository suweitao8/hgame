const list = document.querySelector('#studio-list');
const stage = document.querySelector('#studio-stage');
const fullscreen = document.querySelector('#studio-fullscreen');
let request;
fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.onclick = async () => {
  await stage.requestFullscreen();
  stage.querySelector('iframe')?.focus();
};
window.addEventListener('webasset:workspace-change',({detail})=>{
  if (detail.workspace !== 'studio') request?.abort();
});

export async function openPage() {
  const route = location.hash;
  request?.abort();
  request = new AbortController();
  const {signal} = request;
  try {
    const response = await fetch('/api/pages',{cache:'no-store',signal});
    if (!response.ok) throw Error(response.status);
    const {mount,pages} = await response.json();
    if (signal.aborted || location.hash !== route) return;
    const page = pages.find(p=>p.id==='arcade');
    if (!page) throw Error('缺少夜校突围入口');
    if (route !== '#studio/arcade') history.replaceState(null,'','#studio/arcade');
    document.title = page.title+' · WebAsset';
    const item = document.createElement('span');
    item.textContent = page.title;
    item.setAttribute('aria-current','page');
    list.replaceChildren(item);
    if (page.missing.length) {
      stage.textContent = '缺少文件 · '+page.missing.join('、');
      return;
    }
    const frame = document.createElement('iframe');
    frame.name = 'kaisen-studio';
    frame.title = page.title;
    frame.allow = 'fullscreen; autoplay; gamepad; clipboard-write';
    frame.src = mount + page.path;
    frame.onload = () => { if (frame.isConnected) frame.focus(); };
    stage.replaceChildren(frame);
  } catch(error) {
    if (!signal.aborted) {
      console.error(error);
      list.replaceChildren();
      stage.textContent='实机加载失败';
    }
  }
}
