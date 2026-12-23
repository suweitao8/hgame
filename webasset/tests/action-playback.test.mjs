import test from 'node:test';
import assert from 'node:assert/strict';
import {clipLabels, motionSource, smoothPoseTracks, scenePlayer} from '../public/js/action-playback.mjs';

test('GLB clips use short names in file order without a sequence table', () => {
  const clips = [{name:'run'}, {name:'A'}, {name:'B'}, {name:'idle'}];
  const definitions = [{}, {extras:{clip:'a'}}, {extras:{clip:'b'}}];
  assert.deepEqual(clipLabels(clips, definitions, [
    {id:'b',label:'连续攻击第三式'}, {id:'a',label:'待机 · 共 40 张'}
  ]), ['前跑','待机','连续攻击第','待机']);
  assert.deepEqual(clipLabels([{name:'格挡共 8 张'}]),['格挡']);
});

test('only replace complete matching game action sets', () => {
  const actions = ['run','idle'].map(id=>({id}));
  assert.match(motionSource('mob-brass',actions), /mob-brass\.glb$/);
  assert.match(motionSource('yuji',actions), /yuji\.glb$/);
  assert.match(motionSource('hanami',actions), /hanami\.glb$/);
  assert.equal(motionSource('exam',actions),'game:exam');
  assert.equal(motionSource('yuta',actions),null);
  const full = actions.concat([1,2,3,4].map(n=>({id:'attack'+n})));
  assert.equal(motionSource('yuta',full),'game:yuta');
  assert.equal(motionSource('maki',full),null);
  assert.equal(motionSource('unknown',actions),null);
});

test('interpolate held transforms and morphs while retaining events and curves', () => {
  const tracks = ['arm.quaternion','hips.position','face.morphTargetInfluences','fx.visible','leg.scale']
    .map((name,i)=>({name,mode:i===4?2:0,getInterpolation(){return this.mode},setInterpolation(v){this.mode=v}}));
  smoothPoseTracks([{tracks}],0,1);
  assert.deepEqual(tracks.map(t=>t.mode),[1,1,1,0,2]);
});

test('advance in real seconds, pause, seek, wrap and switch', () => {
  const player=scenePlayer(), times=[];
  const clip={duration:1,sample:t=>times.push(t)};
  const action=player.clipAction(clip).reset().play();
  player.update(.01);
  player.update(.02);
  action.paused=true;
  player.update(.3);
  action.time=.75;
  player.update(0);
  action.play();
  player.update(.5);
  player.stopAllAction();
  player.update(.4);
  player.clipAction(clip).play();
  player.update(0);
  assert.deepEqual(times,[.01,.03,.03,.75,.25,0]);
});
