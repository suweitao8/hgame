import * as THREE from 'three';

export function solidWire(meshes) {
  // Neutral, camera-relative shading keeps the surface readable from either side.
  const clay = new THREE.MeshMatcapMaterial({
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1
  });
  const wire = new THREE.MeshMatcapMaterial({
    color: 0xcacaca, wireframe: true, depthTest: true, depthWrite: false
  });
  const overlays = new Map();
  function set(enabled) {
    if (!enabled) {
      for (const [mesh, {original, lines}] of overlays) {
        mesh.remove(lines);
        mesh.material = original;
      }
      overlays.clear();
      return;
    }
    for (const mesh of meshes) {
      if (overlays.has(mesh)) continue;
      // Share geometry and skeleton. The parent already applies the animated transform.
      const lines = mesh.clone(false);
      lines.name = '';
      lines.matrixAutoUpdate = false;
      lines.matrix.identity();
      lines.morphTargetInfluences = mesh.morphTargetInfluences;
      lines.material = wire;
      lines.renderOrder = mesh.renderOrder + 1;
      overlays.set(mesh, {original:mesh.material, lines});
      mesh.material = clay;
      mesh.add(lines);
    }
  }
  // Shade even fully overlapping lines. The density estimate is in pixels per edge.
  const count = meshes.reduce((sum,m)=>sum+(m.geometry.index ?? m.geometry.attributes.position).count/3,0);
  function update(projectedHeight) {
    if (!overlays.size) return;
    const spacing = projectedHeight / Math.sqrt(Math.max(1,count));
    const contrast = THREE.MathUtils.smoothstep(spacing, 1, 8);
    wire.color.setScalar(THREE.MathUtils.lerp(.66, .064, contrast));
  }
  return {set, update, dispose() {
    set(false);
    clay.dispose();
    wire.dispose();
  }};
}
