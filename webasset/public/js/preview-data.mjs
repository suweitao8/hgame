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
