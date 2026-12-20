export function previewIndex(clips, saved) {
  for (const match of [name => name === saved, name => /run|跑步|奔跑/i.test(name),
    name => /walk|行走|步行/i.test(name), name => /idle|待机/i.test(name)]) {
    const i = clips.findIndex(clip => match(clip.name));
    if (i >= 0) return i;
  }
  return clips.length ? 0 : -1;
}

export function meshStats(meshes) {
  let vertices = 0, triangles = 0;
  for (const {geometry} of meshes) {
    const count = geometry.attributes.position?.count || 0;
    vertices += count;
    triangles += Math.floor((geometry.index?.count ?? count) / 3);
  }
  return {vertices, triangles};
}

// Use one ground origin for the entire clip, never resize individual frames.
export function frameLayout(data, pages, bounds) {
  if (!(data.fps > 0 && Number.isFinite(data.fps)) || !data.frames?.length) throw Error('无效帧表');
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const frames = data.frames.map(({rect, framePivot, page = 0, travelX = 0}) => {
    const [u,v,w,h] = rect;
    const [px,py] = framePivot;
    if (!pages[page] || ![u,v,w,h].every(Number.isInteger) || ![px,py,travelX].every(Number.isFinite)
      || u < 0 || v < 0 || w <= 0 || h <= 0 || u+w > pages[page].width || v+h > pages[page].height) {
      throw Error('帧表与图集尺寸不匹配');
    }
    const x = -Math.round(px - travelX), y = -Math.round(py);
    left = Math.min(left,x); top = Math.min(top,y);
    right = Math.max(right,x+w); bottom = Math.max(bottom,y+h);
    return {rect, x, y, page};
  });
  if (Array.isArray(bounds) && bounds.length === 4 && bounds.every(Number.isInteger)) {
    left = Math.min(left, bounds[0]);
    top = Math.min(top, bounds[1]);
    right = Math.max(right, bounds[2]);
    bottom = Math.max(bottom, bounds[3]);
  }
  if (right-left > 8192 || bottom-top > 8192) throw Error('帧表范围过大');
  for (const f of frames) { f.x -= left; f.y -= top; }
  return {width:right-left, height:bottom-top, frames};
}

// Legacy atlases store holds in simulation ticks. Uniform clips keep one tick per frame.
export function frameTiming(count, times = Array(count).fill(1)) {
  if (!Array.isArray(times) || times.length !== count || !count ||
      !times.every(t => Number.isFinite(t) && t > 0)) throw Error('帧时长无效');
  let total = 0;
  const starts = times.map(duration => {
    const start = total;
    total += duration;
    return start;
  });
  const indexAt = elapsed => {
    const tick = elapsed % total;
    return starts.findLastIndex(start => start <= tick);
  };
  return { starts, indexAt };
}
