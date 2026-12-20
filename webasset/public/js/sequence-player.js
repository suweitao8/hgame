import { frameLayout, frameTiming } from './preview-data.mjs';

function button(text) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = text;
  return el;
}

export function showSequence(container, file, sources) {
  const abort = new AbortController();
  let raf = 0;
  async function load() {
    const response = await fetch(file.sequenceUrl, {signal:abort.signal});
    if (!response.ok) throw Error('帧表读取失败');
    const meta = await response.json();
    const pages = await Promise.all((meta.pages || [file.name]).map(async name => {
      const asset = sources.find(f => f.packId === file.packId && f.name === name);
      if (!asset) throw Error('缺少图集 ' + name);
      const img = new Image();
      img.src = asset.url;
      await img.decode();
      return img;
    }));
    if (abort.signal.aborted) return;
    const {width,height,frames} = frameLayout(meta,pages,file.previewBounds);
    const timing = frameTiming(frames.length, meta.times);
    const shared = file.playback;
    if (shared && (shared.current.id !== file.actionId || shared.current.fps !== meta.fps ||
      shared.current.times.length !== frames.length ||
      shared.current.times.some((v,i) => v !== (meta.times?.[i] ?? 1)))) throw Error('动作与帧表不一致');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.setAttribute('aria-label',file.version);
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    const tools = document.createElement('div');
    tools.className = 'sequence-tools';
    const play = button('暂停'), sheet = button('图集');
    const seek = document.createElement('input');
    seek.type = 'range';
    seek.min = 0;
    seek.max = frames.length-1;
    seek.setAttribute('aria-label','序列帧进度');
    const counter = document.createElement('output');
    const image = new Image();
    image.hidden = true;
    image.alt = file.name;
    const zoomButton = button('原寸');
    zoomButton.setAttribute('aria-pressed','false');
    sheet.setAttribute('aria-pressed','false');
    tools.append(play,seek,counter,zoomButton,sheet);
    container.replaceChildren(canvas,image);
    container.after(tools);
    abort.signal.addEventListener('abort', () => tools.remove());
    let playing = shared?.playing ?? true, elapsed = 0, last = performance.now(), current = -1, zoom = Infinity;
    play.textContent = playing ? '暂停' : '播放';
    const fit = () => {
      const scale = Math.min((container.clientWidth-12)/width,(container.clientHeight-12)/height);
      canvas.style.cursor = (zoom === 1) === (scale > 1) ? 'zoom-in' : 'zoom-out';
      canvas.style.width = width * (zoom === 1 ? 1 : Math.max(.1,scale)) + 'px';
    };
    const observer = new ResizeObserver(fit);
    observer.observe(container);
    abort.signal.addEventListener('abort', () => observer.disconnect());
    canvas.onclick = image.onclick = zoomButton.onclick = () => {
      zoom = zoom === 1 ? Infinity : 1;
      zoomButton.setAttribute('aria-pressed',String(zoom === 1));
      container.classList.toggle('native-size',zoom === 1);
      container.scrollTo(0,0);
      fit();
    };
    const draw = i => {
      if (current === i) return;
      current = i;
      const {page,rect:[u,v,w,h],x,y} = frames[i];
      ctx.clearRect(0,0,width,height);
      ctx.drawImage(pages[page],u,v,w,h,x,y,w,h);
      if (image.src !== pages[page].src) image.src = pages[page].src;
      seek.value = i;
      counter.textContent = (i+1) + ' / ' + frames.length;
    };
    const tick = now => {
      if (playing && !document.hidden && container.clientHeight && image.hidden) {
        const dt = Math.max(0,now-last)/1000;
        if (shared) shared.advance(dt);
        else elapsed += dt*meta.fps;
        draw(shared?.frame ?? timing.indexAt(elapsed));
      }
      last = now;
      raf = requestAnimationFrame(tick);
    };
    play.onclick = () => {
      playing = !playing;
      if (shared) shared.playing = playing;
      play.textContent = playing ? '暂停' : '播放';
    };
    seek.oninput = () => {
      if (playing) play.click();
      elapsed = timing.starts[seek.valueAsNumber];
      shared?.seek(seek.valueAsNumber);
      draw(seek.valueAsNumber);
    };
    sheet.onclick = () => {
      image.hidden = !image.hidden;
      canvas.hidden = !image.hidden;
      if (playing && !image.hidden) play.click();
      play.disabled = seek.disabled = !image.hidden;
      sheet.setAttribute('aria-pressed',String(!image.hidden));
      container.scrollTo(0,0);
    };
    fit();
    draw(shared?.frame ?? 0);
    raf = requestAnimationFrame(tick);
  }
  container.classList.add('sequence');
  container.textContent = '正在读取帧表…';
  load().catch(error => {
    if (!abort.signal.aborted) container.textContent = '无法播放序列帧 · ' + error.message;
  });
  return () => { abort.abort(); cancelAnimationFrame(raf); };
}
