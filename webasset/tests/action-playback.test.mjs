import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlayback, matchedClips } from '../public/js/action-playback.mjs';

const clips = [{id:'idle',label:'待机',times:[2,4],fps:10},{id:'run',label:'跑',times:[3,1,2],fps:10}];
test('two viewers share frame holds, pause, wrap and selection by id', () => {
  const p = createPlayback(clips,'run');
  p.advance(.29);
  assert.equal(p.frame,0);
  p.advance(.02);
  assert.equal(p.frame,1);
  p.seek(2);
  p.select('run');
  p.advance(1);
  assert.equal(p.frame,2);
  assert.equal(p.playing,false);
  p.playing=true;
  p.advance(.21);
  assert.equal(p.frame,0);
  p.select('idle');
  assert.equal(p.seconds,0);
  assert.equal(p.current.label,'待机');
});
test('stale selection falls back to the first published action, reject duplicate keys', () => {
  assert.equal(createPlayback(clips,'old').current.id,'idle');
  assert.throws(()=>createPlayback([...clips,clips[0]]));
});

test('match by stable action ID, not GLB order or equal total duration', () => {
  const {actions} = createPlayback(clips);
  const defs = ['run','idle'].map(clip => ({extras:{clip}}));
  const run = {duration:.6,tracks:[{times:[0,.3,.4,.6]}]};
  const idle = {duration:.6,tracks:[{times:[0,.2,.6]}]};
  assert.deepEqual(matchedClips(actions,defs,[run,idle]),[idle,run]);
  assert.throws(()=>matchedClips(actions,[],[]));
  idle.tracks[0].times[1] = .4;
  assert.throws(()=>matchedClips(actions,defs,[run,idle]));
});
