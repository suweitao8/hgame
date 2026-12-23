// Ported from GameHub MessengerVisualLab SourceToonMaterial.ts; keep visual constants in sync.
import * as THREE from 'three';
export const SOURCE_TOON_PROFILE = Object.freeze({
    technique: 'source-hsv-two-tone',
    softShadow: Object.freeze({ low: 0.2, high: 0.4 }),
    hardShadow: Object.freeze({ low: 0.1, high: 0.15 }),
    shadowHueOffset: -0.02,
    shadowValueScale: 0.5,
    indirectFillScale: 0.45,
    defaultSpecularAmount: 0.075,
});
const DIRECTIONAL_SHADOW_LINE = 'directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;';
function validatedLightingChunk() {
    const chunk = THREE.ShaderChunk.lights_fragment_begin;
    if (!chunk.includes('DirectionalLight directionalLight;') || !chunk.includes(DIRECTIONAL_SHADOW_LINE)) {
        throw new Error('Three.js directional shadow chunk changed; source-style shadow thresholds must be revalidated.');
    }
    // Keep Three.js's native directional shadow application intact. Its shadow
    // factor is already reflected in directDiffuse and must not be multiplied
    // into the toon threshold a second time.
    return chunk;
}
const SOURCE_COLOR_FUNCTIONS = /* glsl */ `
  vec3 sourceRgbToHsv(vec3 c) {
    vec4 k = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 p = mix(vec4(c.bg, k.wz), vec4(c.gb, k.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
    float d = q.x - min(q.w, q.y);
    return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
  }

  vec3 sourceHsvToRgb(vec3 c) {
    vec3 rgb = clamp(abs(mod(c.x * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return c.z * mix(vec3(1.0), rgb, c.y);
  }
`;
/**
 * Recreates the original game's material-lighting decision rather than using
 * MeshToonMaterial's multi-band gradient ramp. Diffuse color/atlas is kept
 * separate from white lighting input so the original 0.2–0.4 / 0.1–0.15
 * shadow thresholds behave consistently across different material colors.
 */
export class SourceToonMaterial extends THREE.MeshPhongMaterial {
    sourceUniforms;
    constructor(color, options = {}) {
        const { shadowMode = 'soft', specularAmount = SOURCE_TOON_PROFILE.defaultSpecularAmount, ...materialOptions } = options;
        super({
            color,
            specular: '#111111',
            shininess: 1,
            ...materialOptions,
        });
        this.sourceUniforms = {
            uSourceToonEnabled: { value: 1 },
            uSourceHardCut: { value: shadowMode === 'hard' ? 1 : 0 },
            uSourceSpecularAmount: { value: THREE.MathUtils.clamp(specularAmount, 0, 0.2) },
        };
        this.onBeforeCompile = (shader) => {
            shader.uniforms['uSourceToonEnabled'] = this.sourceUniforms.uSourceToonEnabled;
            shader.uniforms['uSourceHardCut'] = this.sourceUniforms.uSourceHardCut;
            shader.uniforms['uSourceSpecularAmount'] = this.sourceUniforms.uSourceSpecularAmount;
            shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vSourceWorldNormal;');
            shader.vertexShader = shader.vertexShader.replace('#include <defaultnormal_vertex>', '#include <defaultnormal_vertex>\nvSourceWorldNormal = inverseTransformDirection(transformedNormal, viewMatrix);');
            shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nuniform float uSourceToonEnabled;\nuniform float uSourceHardCut;\nuniform float uSourceSpecularAmount;\nvarying vec3 vSourceWorldNormal;\n${SOURCE_COLOR_FUNCTIONS}`);
            shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', `#if NUM_DIR_LIGHTS > 0\nvec3 sourceBaseColor = diffuseColor.rgb;\ndiffuseColor.rgb = mix(sourceBaseColor, vec3(1.0), uSourceToonEnabled);\n#endif\n#include <normal_fragment_begin>`);
            const lightsInclude = '#include <lights_fragment_begin>';
            if (!shader.fragmentShader.includes(lightsInclude))
                throw new Error('MeshPhong shader no longer exposes lights_fragment_begin.');
            shader.fragmentShader = shader.fragmentShader.replace(lightsInclude, validatedLightingChunk());
            const outgoingLine = 'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + reflectedLight.directSpecular + reflectedLight.indirectSpecular + totalEmissiveRadiance;';
            const sourceLighting = /* glsl */ `
        vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + reflectedLight.directSpecular + reflectedLight.indirectSpecular + totalEmissiveRadiance;
        #if NUM_DIR_LIGHTS > 0
          vec3 sourceShadowHsv = sourceRgbToHsv(sourceBaseColor);
          sourceShadowHsv.x += ${SOURCE_TOON_PROFILE.shadowHueOffset.toFixed(2)};
          sourceShadowHsv.z *= ${SOURCE_TOON_PROFILE.shadowValueScale.toFixed(1)};
          vec3 sourceShadowColor = sourceHsvToRgb(sourceShadowHsv);
          float sourceTotalShadow = reflectedLight.directDiffuse.r;
          float sourceSoftCut = smoothstep(${SOURCE_TOON_PROFILE.softShadow.low.toFixed(2)}, ${SOURCE_TOON_PROFILE.softShadow.high.toFixed(2)}, sourceTotalShadow);
          float sourceHardCut = smoothstep(${SOURCE_TOON_PROFILE.hardShadow.low.toFixed(2)}, ${SOURCE_TOON_PROFILE.hardShadow.high.toFixed(2)}, sourceTotalShadow);
          float sourceShadowCut = mix(sourceSoftCut, sourceHardCut, uSourceHardCut);
          vec3 sourceToonLight = mix(sourceShadowColor, sourceBaseColor, sourceShadowCut);
          float sourceSideHighlight = 1.0 - smoothstep(0.9, 0.95, dot(normalize(vSourceWorldNormal), vec3(0.0, 1.0, 0.0)));
          sourceToonLight += smoothstep(vec3(0.01), vec3(0.011), reflectedLight.directSpecular) * uSourceSpecularAmount * sourceSideHighlight;
          // Keep a little hemisphere fill for readable shadow color, but do
          // not let it wash the original two-tone split back into flat gray.
          sourceToonLight += reflectedLight.indirectDiffuse * ${SOURCE_TOON_PROFILE.indirectFillScale.toFixed(2)} + totalEmissiveRadiance;
          outgoingLight = mix(outgoingLight, sourceToonLight, uSourceToonEnabled);
        #endif
      `;
            if (!shader.fragmentShader.includes(outgoingLine))
                throw new Error('MeshPhong outgoingLight expression changed; source toon injection must be revalidated.');
            shader.fragmentShader = shader.fragmentShader.replace(outgoingLine, sourceLighting);
        };
        this.customProgramCacheKey = () => 'gamehub-source-hsv-two-tone-v2';
    }
    setToonEnabled(enabled) {
        this.sourceUniforms.uSourceToonEnabled.value = enabled ? 1 : 0;
    }
}
