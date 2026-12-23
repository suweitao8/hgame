// Linear normal_rm stores tangent XY, roughness and metallic. Alpha is data.
export function applyActorSurface(scene) {
  const seen = new Set();
  scene.traverse(node => {
    for (const mat of [node.material].flat()) {
      if (mat?.userData?.packedSurface !== 'normal_rm' || seen.has(mat)) continue;
      seen.add(mat);
      if (!mat.normalMap || !mat.isMeshStandardMaterial) throw Error('Invalid normal_rm material');
      mat.onBeforeCompile = shader => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', [
          'vec4 surfaceRM = texture2D(normalMap, vNormalMapUv);',
          'vec2 xyRM = surfaceRM.rg * 2.0 - 1.0;',
          'float zRM = sqrt(max(0.0, 1.0 - dot(xyRM, xyRM)));',
          'normal = normalize(tbn * vec3(xyRM * normalScale, max(0.001, zRM)));',
          'roughnessFactor *= surfaceRM.b;',
          'metalnessFactor *= surfaceRM.a;'
        ].join('\n'));
      };
      mat.customProgramCacheKey = () => 'actor-normal-rm';
    }
  });
}
