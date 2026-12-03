import React from 'react';
import { AbsoluteFill, Composition, Img, Sequence, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { shotTimeline } from './timeline.mjs';

function StoryboardShot({ image, dialogue, cues }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const activeCue = Array.isArray(cues) && cues.length
    ? cues.find((cue) => frame >= cue.from && frame < cue.to)?.text
    : (dialogue && frame >= Math.round(0.1 * fps) ? dialogue : '');
  return (
    <AbsoluteFill style={{ overflow: 'hidden', backgroundColor: '#000' }}>
      <Img src={staticFile(image)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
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
