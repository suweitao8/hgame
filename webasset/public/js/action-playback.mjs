// Match names by action ID without requiring sequence data or reordering GLB clips.
export function clipLabels(clips, definitions = [], actions = []) {
  const names = new Map(actions.map(a => [a.id, a.label]));
  return clips.map((clip,i) => {
    const id = definitions[i]?.extras?.clip || clip.name;
    const raw = names.get(id) || ({idle:'待机',run:'前跑'})[id] || clip.name || '';
    const name = raw.split(/[·|｜]|共\s*\d+\s*张|\d+\s*fps/i)[0].trim();
    return Array.from(name || '动作' + (i+1)).slice(0,5).join('');
  });
}

// These reviewed game models replace the atlas-era pose caches only for
// the same two actions. Never hide new clips or replace another project.
const rigged = new Set(['hanami','gojo','yuji','toji','megumi','yuki','panda','maki','yaga','mob-brass']);
export function motionSource(id, actions) {
  const expected = id==='yuta' ? ['idle','run','attack1','attack2','attack3','attack4'] : ['idle','run'];
  if (['sukuna','yuta','inkhair','exam'].includes(id) && actions?.length===expected.length &&
      expected.every(name=>actions.some(a=>a.id===name))) return 'game:'+id;
  if (!rigged.has(id) || actions?.length !== 2 ||
      !['idle','run'].every(name => actions.some(a=>a.id===name))) return null;
  return '/local-games/KaisenPK/src/review/generated/sukuna-low/' + id + '.glb';
}

// Old character exports encode a hold on every pose. Change only continuous
// pose channels in the preview. Preserve cubic curves and authored event tracks.
export function smoothPoseTracks(clips, discrete, linear) {
  for (const clip of clips) for (const track of clip.tracks) {
    if (/\.(position|quaternion|scale|morphTargetInfluences)$/.test(track.name) &&
        track.getInterpolation() === discrete) track.setInterpolation(linear);
  }
}

// Continuous scene samplers expose the same transport as a Three mixer.
export function scenePlayer() {
  let action;
  return {
    clipAction(clip) {
      return action = {
        time:0, paused:false, getClip:()=>clip,
        reset(){this.time=0;return this},
        play(){this.paused=false;return this}
      };
    },
    stopAllAction(){action=null},
    update(dt){
      if(!action)return;
      const clip=action.getClip();
      if(!action.paused)action.time=(action.time+dt)%clip.duration;
      clip.sample(action.time);
    }
  };
}
