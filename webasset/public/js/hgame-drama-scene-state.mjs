function statesFor(scene) {
  return Array.isArray(scene?.states) ? scene.states : [];
}

export function resolveDramaSceneState(scenes, reference, locationId = '') {
  const ref = String(reference || '').trim();
  if (!ref) return null;

  const separator = ref.indexOf(':');
  if (separator !== -1) {
    const scene = scenes.find((item) => item.id === ref.slice(0, separator));
    const state = statesFor(scene).find((item) => item.id === ref.slice(separator + 1));
    return state ? { scene, state } : null;
  }

  const location = scenes.find((item) => item.id === ref);
  if (location) return { scene: location, state: statesFor(location)[0] };

  const matches = [];
  for (const scene of scenes) {
    if (locationId && scene.id !== locationId) continue;
    const state = statesFor(scene).find((item) => item.id === ref);
    if (state) matches.push({ scene, state });
  }
  return matches.length === 1 ? matches[0] : null;
}

export function groupDramaShotsByScene(storyboard, scenes) {
  const sections = new Map((storyboard?.scenes || []).map((section) => [section.id, section]));
  const groups = [];
  for (const [startIndex, shot] of (storyboard?.shots || []).entries()) {
    const section = sections.get(shot.sceneId);
    const locationId = shot.locationId || section?.locationId;
    const reference = shot.sceneStateId || section?.sceneStateId || locationId;
    const resolved = resolveDramaSceneState(scenes, reference, locationId);
    const key = resolved
      ? JSON.stringify([resolved.scene.id, resolved.state?.id])
      : JSON.stringify([null, shot.sceneId, reference]);
    let group = groups.at(-1);
    if (group?.key !== key) {
      group = { key, startIndex, section, scene: resolved?.scene, state: resolved?.state, shots: [], videoCount: 0, canPreview: false };
      groups.push(group);
    }
    group.shots.push(shot);
    if (shot.videoUrl) group.videoCount += 1;
    group.canPreview = Boolean(group.scene && group.videoCount >= 3);
  }
  return groups;
}

export function sceneVoiceRange(preview, group) {
  if (!preview?.upToDate || !preview.videoUrl || !Array.isArray(preview.shotEnds) || !group.shots.length) return null;
  const start = group.startIndex === 0 ? 0 : preview.shotEnds[group.startIndex - 1];
  const end = preview.shotEnds[group.startIndex + group.shots.length - 1];
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { start, end } : null;
}

export function voiceRunFilename(startIndex, shotCount) {
  return 'voice-run-' + String(startIndex + 1).padStart(3, '0') + '-' + shotCount + '.mp4';
}

export async function sceneVoicePlayback(preview, group, request = fetch) {
  const range = sceneVoiceRange(preview, group);
  if (!range) return null;
  const directory = preview.videoUrl.slice(0, preview.videoUrl.lastIndexOf('/') + 1);
  const src = directory + voiceRunFilename(group.startIndex, group.shots.length);
  try {
    const response = await request(src, { method: 'HEAD' });
    if (response.ok && response.headers.get('content-type') === 'video/mp4') return { src };
  } catch {
    // A legacy preview may only have its chapter file.
  }
  return { src: preview.videoUrl, range };
}

export function voiceRangeSeekTime({ start, end }, progress) {
  // Legacy chapter previews are 24 fps. Seek just inside the final frame.
  const duration = end - start;
  return Math.min(start + progress * duration, end - Math.min(0.04, duration / 2));
}
