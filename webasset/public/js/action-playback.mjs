import { frameTiming } from './preview-data.mjs';

// One playhead per character pack. Both viewers address the same source frames.
export function createPlayback(actions, saved, remember = () => {}) {
  const byId = new Map();
  for (const a of actions) {
    if (!a.id || byId.has(a.id) || !Number.isFinite(a.fps) || a.fps <= 0 || !a.times?.length)
      throw Error('动作表无效');
    byId.set(a.id, {...a, ...frameTiming(a.times.length, a.times), ticks:a.times.reduce((x,y)=>x+y,0)});
  }
  let current = byId.get(saved) || byId.values().next().value;
  let ticks = 0;
  return {
    actions:[...byId.values()], playing:true,
    get current() { return current; },
    get frame() { return current.indexAt(ticks); },
    get seconds() { return ticks/current.fps; },
    select(id) {
      if (!byId.has(id)) throw Error('未知动作');
      if (current.id !== id) {
        current = byId.get(id);
        ticks = 0;
        this.playing = true;
      }
      remember(id);
    },
    seek(frame) {
      this.playing = false;
      ticks = current.starts[frame];
    },
    advance(dt) {
      if (this.playing) ticks = (ticks + dt*current.fps) % current.ticks;
    }
  };
}

export function matchedClips(actions, definitions, clips) {
  return actions.map(a => {
    const i = definitions.findIndex(c => c.extras?.clip === a.id);
    const clip = clips[i];
    const match = clip?.tracks?.length && Math.abs(clip.duration - a.ticks/a.fps) < .0001 &&
      clip.tracks.every(track => track.times.length === a.times.length+1 &&
        a.starts.every((start,j) => Math.abs(track.times[j] - start/a.fps) < .0001));
    if (!match) throw Error('骨骼动作与帧表不匹配 ' + a.id);
    return clip;
  });
}
