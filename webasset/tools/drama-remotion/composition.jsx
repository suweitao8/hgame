import React from 'react';
import { AbsoluteFill, Composition, Easing, Img, Sequence, interpolate, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { shotTimeline } from './timeline.mjs';

function StoryboardShot({ image, camera, dialogue, cues, frames }) {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const pan = ['横移', '跟拍', '环绕'].includes(camera);
  const p = interpolate(frame, [0, Math.max(1, frames - 1)], [0, 1], { easing: Easing.inOut(Easing.cubic) });
  const scale = camera === '缓推' ? 1 + 0.055 * p : camera === '缓拉' ? 1.055 - 0.055 * p : pan ? 1.055 : 1;
  const x = pan ? width * 0.019 * (1 - 2 * p) : 0;
  const activeCue = Array.isArray(cues) && cues.length
    ? cues.find((cue) => frame >= cue.from && frame < cue.to)?.text
    : (dialogue && frame >= Math.round(0.1 * fps) ? dialogue : '');
  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#000' }}>
      <Img src={staticFile(image)} style={{ width: '100%', height: '100%', objectFit: 'cover', transform: `translateX(${x}px) scale(${scale})` }} />
      {activeCue ? (
        <div style={{ position: 'absolute', bottom: 48, left: 64, right: 64, textAlign: 'center',
          fontFamily: '"Microsoft YaHei", "Noto Sans CJK SC", sans-serif', fontSize: 37,
          lineHeight: 1.32, color: '#fff', WebkitTextStroke: '4px #151924', paintOrder: 'stroke fill',
          textShadow: '0 2px 4px #000b', overflowWrap: 'anywhere' }}>{activeCue}</div>
      ) : null}
    </AbsoluteFill>
  );
}

function Storyboard({ shots }) {
  return (
    <AbsoluteFill>
      {shotTimeline(shots).map(shot => (
        <Sequence key={shot.id} name={shot.id} from={shot.from} durationInFrames={shot.frames}>
          <StoryboardShot {...shot} />
        </Sequence>
      ))}
    </AbsoluteFill>
  );
}

function Root() {
  return <Composition id="Storyboard" component={Storyboard} width={1280} height={720}
    fps={24} durationInFrames={1} defaultProps={{ shots: [] }}
    calculateMetadata={({ props }) => ({
      durationInFrames: Math.max(1, props.shots.reduce((total, shot) => total + shot.frames, 0)),
    })} />;
}

registerRoot(Root);
