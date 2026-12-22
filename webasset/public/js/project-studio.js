import { createSidebarSquareCard } from './hgame-shared.js';

const list = document.querySelector('#studio-list');
const stage = document.querySelector('#studio-stage');
let request;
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
    const page = pages.find(p=>route==='#studio/'+p.id) ?? pages[0];
    if (!page) throw Error('缺少实机入口');
    if (route !== '#studio/'+page.id) history.replaceState(null,'','#studio/'+page.id);
    document.title = page.title+' · WebAsset';
    list.replaceChildren(...pages.map(item=>{
      const active=item.id===page.id;
      const {button}=createSidebarSquareCard({
        name:item.title,
        thumbUrl:mount+(item.id==='bosses'?'assets/mob-sukuna-face.webp':'assets/campus-gate0.webp'),
        className:'asset-character-item',
        active,
        onClick:()=>{
          if(active)stage.querySelector('iframe')?.focus();
          else location.hash='studio/'+item.id;
        },
      });
      button.dataset.page=item.id;
      return button;
    }));
    if (page.missing.length) {
      stage.textContent = '缺少文件 · '+page.missing.join('、');
      return;
    }
    const frame = document.createElement('iframe');
    frame.name = 'kaisen-studio';
    frame.title = page.title;
    frame.allow = 'autoplay; gamepad; clipboard-write';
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
