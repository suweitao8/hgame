/**
 * Presentation-only character squash & stretch: no changes to sim state,
 * hitboxes, velocity, facing or combat timing. Time and actor are read-only.
 */
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export function getCharacterMotionTarget(actor, time) {
  const phase = time * 2.8 + actor.id * 1.37;
  const breath = .008 * Math.sin(phase);
  const speed = Math.hypot(actor.vx || 0, actor.vy || 0);
  const movement = actor.alive ? clamp(speed / 9.6, 0, 1) : 0;
  const gait = time * 12 + actor.id * 1.19;
  const bounce = Math.abs(Math.sin(gait));
  const contact = Math.cos(gait * 2);
  const throwPhase = clamp(1 - (actor.throwFlash || 0) / .12, 0, 1);
  const throwPulse = actor.throwFlash > 0 ? Math.sin(Math.PI * throwPhase) : 0;
  const dashPhase = clamp(1 - (actor.dashTime || 0) / .2, 0, 1);
  const dashPulse = actor.dashTime > 0 ? Math.sin(Math.PI * dashPhase) : 0;

  if (!actor.alive) {
    return { scaleX: 1.12, scaleY: .65, scaleZ: 1.08,
      bob: -.2, leanZ: 1.12, pitchX: 0 };
  }

  return {
    // Keep squash/stretch readable but restrained: the old amplitudes made
    // food characters visibly wobble and balloon while simply walking.
    scaleX: 1 + breath - movement * .008 * contact + throwPulse * .04 - dashPulse * .045,
    scaleY: 1 - breath + movement * .012 * contact - throwPulse * .045 + dashPulse * .025,
    scaleZ: 1 + movement * .006 * contact + throwPulse * .02 + dashPulse * .05,
    bob: .012 * (1 + Math.sin(phase + .5)) + movement * bounce * .045,
    leanZ: clamp(-(actor.vx || 0) / 9.6 * .035, -.04, .04) + .008 * Math.sin(phase),
    pitchX: clamp((actor.vy || 0) / 9.6 * .025, -.03, .03) - throwPulse * .025
  };
}

/** Exponential, frame-rate-independent tween. No allocations outside target. */
export function tweenCharacterMotion(previous, target, dt, rate = 17) {
  const alpha = 1 - Math.exp(-rate * clamp(dt, 0, .1));
  const result = {};
  for (const key of Object.keys(target)) {
    const start = Number.isFinite(previous?.[key]) ? previous[key] : target[key];
    result[key] = start + (target[key] - start) * alpha;
  }
  return result;
}
