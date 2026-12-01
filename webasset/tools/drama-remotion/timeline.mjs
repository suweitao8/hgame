export function shotTimeline(shots) {
  let from = 0;
  return shots.map(shot => {
    const item = { ...shot, from };
    from += shot.frames;
    return item;
  });
}
