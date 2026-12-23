import * as THREE from 'three';

export function solidWire(meshes, sourceEdges) {
  // Neutral, camera-relative shading keeps the surface readable from either side.
  const clay = new THREE.MeshMatcapMaterial({
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1
  });
  const wire = new THREE.MeshMatcapMaterial({
    color: 0xcacaca, wireframe: true, depthTest: true, depthWrite: false
  });
  // Optional Blender edges preserve quads. Never infer a diagonal from its angle.
  let topology, follow;
  if (Array.isArray(sourceEdges) && sourceEdges.length && meshes.length === 1) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.Float32BufferAttribute(sourceEdges.flat(),3));
    geometry.computeBoundingBox();
    // The original edges describe the rest positions, excluding morph target bounds.
    const bounds = new THREE.Box3().setFromBufferAttribute(meshes[0].geometry.attributes.position);
    const ratio = bounds.getSize(new THREE.Vector3()).y / geometry.boundingBox.getSize(new THREE.Vector3()).y;
    geometry.scale(ratio,ratio,ratio);
    if (geometry.boundingBox.min.distanceTo(bounds.min)<1e-5 && geometry.boundingBox.max.distanceTo(bounds.max)<1e-5) {
      const mesh = meshes[0];
      if (mesh.isSkinnedMesh || mesh.morphTargetInfluences) {
        const base = mesh.geometry.attributes.position;
        const point = new THREE.Vector3();
        const key = p => [p.x,p.y,p.z].map(x=>Math.round(x*1e5)).join(',');
        const lookup = new Map();
        for(let i=0;i<base.count;i++) lookup.set(key(point.fromBufferAttribute(base,i)),i);
        const indices = sourceEdges.map((_,i)=>lookup.get(key(point.fromBufferAttribute(geometry.attributes.position,i))));
        if(indices.every(i=>i!==undefined)) {
          geometry.setIndex(indices);
          geometry.setAttribute('position',base.clone());
          follow = () => {
            const dst = geometry.attributes.position;
            mesh.updateWorldMatrix(true,false);
            for(const bone of mesh.skeleton?.bones || []) bone.updateWorldMatrix(true,false);
            for(let i=0;i<base.count;i++) {
              mesh.getVertexPosition(i,point);
              dst.setXYZ(i,point.x,point.y,point.z);
            }
            dst.needsUpdate = true;
          };
        } else geometry.dispose();
      }
      if (follow || !(mesh.isSkinnedMesh || mesh.morphTargetInfluences))
        topology = new THREE.LineSegments(geometry,new THREE.LineBasicMaterial({color:0x28323c,depthWrite:false}));
    } else geometry.dispose();
  }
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
      const lines = topology || mesh.clone(false);
      lines.name = '';
      lines.matrixAutoUpdate = false;
      lines.matrix.identity();
      lines.morphTargetInfluences = mesh.morphTargetInfluences;
      if (!topology) lines.material = wire;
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
    follow?.();
    const spacing = projectedHeight / Math.sqrt(Math.max(1,count));
    const contrast = THREE.MathUtils.smoothstep(spacing, 1, 8);
    wire.color.setScalar(THREE.MathUtils.lerp(.66, .064, contrast));
  }
  return {originalEdges: !!topology, set, update, dispose() {
    set(false);
    topology?.geometry.dispose();
    topology?.material.dispose();
    clay.dispose();
    wire.dispose();
  }};
}
