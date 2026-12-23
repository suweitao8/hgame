// Ported from GameHub MessengerVisualLab InkOutlinePass.ts; keep visual constants in sync.
import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/addons/postprocessing/Pass.js';
export const INK_OUTLINE_PROFILE = Object.freeze({
    color: '#10100f',
    strength: 0.95,
});
/**
 * Five-tap screen-space depth/normal edges with world-anchored ink breakup.
 * Source-style surface IDs and per-material outline contributions are packed
 * alongside normals in the information buffer; depth remains a depth texture.
 */
export class InkOutlinePass extends Pass {
    technique = 'depth-normal-id-world-ink';
    scene;
    camera;
    gbuffer;
    normalMaterial;
    material;
    quad;
    omitted;
    constructor(scene, camera, width, height, omitted = []) {
        super();
        this.scene = scene;
        this.camera = camera;
        this.omitted = omitted;
        const depth = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
        depth.minFilter = THREE.NearestFilter;
        depth.magFilter = THREE.NearestFilter;
        this.gbuffer = new THREE.WebGLRenderTarget(width, height, {
            minFilter: THREE.NearestFilter,
            magFilter: THREE.NearestFilter,
            depthTexture: depth,
            depthBuffer: true,
            stencilBuffer: false,
        });
        this.gbuffer.texture.colorSpace = THREE.NoColorSpace;
        this.gbuffer.texture.name = 'Ink normal RG / surface ID B / contribution A';
        depth.name = 'Ink linearized depth input';
        this.normalMaterial = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide, blending: THREE.NoBlending });
        this.normalMaterial.onBeforeCompile = (shader) => {
            shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
        attribute float inkSurfaceId;
        attribute float inkContribution;
        attribute float inkBreakup;
        varying float vInkSurfaceId;
        varying float vInkContribution;
        varying float vInkBreakup;
        varying vec3 vInkLocalPosition;`);
            shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        vInkSurfaceId = inkSurfaceId;
        vInkContribution = inkContribution;
        vInkBreakup = inkBreakup;
        vInkLocalPosition = position;`);
            shader.fragmentShader = shader.fragmentShader.replace('#include <uv_pars_fragment>', `#include <uv_pars_fragment>
        varying float vInkSurfaceId;
        varying float vInkContribution;
        varying float vInkBreakup;
        varying vec3 vInkLocalPosition;
        vec2 encodeInkNormal(vec3 normalValue) {
          vec3 n = normalValue / (abs(normalValue.x) + abs(normalValue.y) + abs(normalValue.z));
          vec2 encoded = n.xy;
          if (n.z < 0.0) encoded = (1.0 - abs(encoded.yx)) * sign(encoded.xy);
          return encoded * 0.5 + 0.5;
        }`);
            const normalOutput = 'gl_FragColor = vec4( normalize( normal ) * 0.5 + 0.5, diffuseColor.a );';
            if (!shader.fragmentShader.includes(normalOutput))
                throw new Error('MeshNormalMaterial output changed; ink info packing must be revalidated.');
            shader.fragmentShader = shader.fragmentShader.replace(normalOutput, `
        float wave = sin(dot(vInkLocalPosition, vec3(23.9, 17.1, 13.7))
          + sin(vInkLocalPosition.y * 11.4 + vInkSurfaceId * 41.0) * 1.5) * 0.5 + 0.5;
        float localMask = smoothstep(0.22, 0.41, wave);
        float contribution = vInkContribution * mix(1.0, localMask, vInkBreakup);
        gl_FragColor = vec4(encodeInkNormal(normalize(normal)), vInkSurfaceId, contribution);`);
            // MeshNormalMaterial is normally OPAQUE and would overwrite info alpha.
            shader.fragmentShader = shader.fragmentShader.replace('gl_FragColor.a = 1.0;', '');
        };
        this.normalMaterial.customProgramCacheKey = () => 'gamehub-ink-surface-info-v1';
        this.material = new THREE.ShaderMaterial({
            uniforms: {
                tDiffuse: { value: null },
                tInfo: { value: this.gbuffer.texture },
                tDepth: { value: depth },
                uResolution: { value: new THREE.Vector2(width, height) },
                uWidth: { value: 1 },
                uColor: { value: new THREE.Color(INK_OUTLINE_PROFILE.color) },
                uNear: { value: camera.near },
                uFar: { value: camera.far },
                uInverseProjection: { value: camera.projectionMatrixInverse },
                uCameraWorld: { value: camera.matrixWorld },
            },
            vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
            fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse;
        uniform sampler2D tInfo;
        uniform sampler2D tDepth;
        uniform vec2 uResolution;
        uniform float uWidth;
        uniform vec3 uColor;
        uniform float uNear;
        uniform float uFar;
        uniform mat4 uInverseProjection;
        uniform mat4 uCameraWorld;
        varying vec2 vUv;

        float viewDepth(float z) {
          return (uNear * uFar) / max(0.0001, uFar - z * (uFar - uNear));
        }

        vec3 decodeInkNormal(vec2 encoded) {
          vec2 f = encoded * 2.0 - 1.0;
          vec3 n = vec3(f, 1.0 - abs(f.x) - abs(f.y));
          if (n.z < 0.0) n.xy = (1.0 - abs(n.yx)) * sign(n.xy);
          return normalize(n);
        }

        float hash21(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }

        float valueNoise(vec2 p) {
          vec2 cell = floor(p);
          vec2 local = fract(p);
          local = local * local * (3.0 - 2.0 * local);
          float a = hash21(cell);
          float b = hash21(cell + vec2(1.0, 0.0));
          float c = hash21(cell + vec2(0.0, 1.0));
          float d = hash21(cell + vec2(1.0, 1.0));
          return mix(mix(a, b, local.x), mix(c, d, local.x), local.y);
        }

        vec3 reconstructWorldPosition(float depth) {
          vec4 clipPosition = vec4(vUv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
          vec4 viewPosition = uInverseProjection * clipPosition;
          viewPosition /= max(abs(viewPosition.w), 0.000001);
          return (uCameraWorld * viewPosition).xyz;
        }

        vec2 stableInkCoordinates(vec3 worldPosition, vec3 worldNormal) {
          vec3 dominant = abs(worldNormal);
          if (dominant.x > dominant.y && dominant.x > dominant.z) return worldPosition.yz;
          if (dominant.y > dominant.z) return worldPosition.xz;
          return worldPosition.xy;
        }

        void main() {
          vec3 base = texture2D(tDiffuse, vUv).rgb;
          float centerZ = texture2D(tDepth, vUv).r;
          vec4 centerInfo = texture2D(tInfo, vUv);
          vec3 centerN = centerZ < 0.9999 ? decodeInkNormal(centerInfo.rg) : vec3(0.0, 0.0, 1.0);
          float centerId = centerInfo.b;
          float centerContribution = centerInfo.a;
          vec3 worldPosition = reconstructWorldPosition(centerZ);
          vec3 worldNormal = normalize(mat3(uCameraWorld) * centerN);
          vec2 lineSpace = stableInkCoordinates(worldPosition, worldNormal);
          float widthVariation = centerZ < 0.9999
            ? mix(0.88, 1.12, valueNoise(lineSpace * 2.2 + vec2(5.2, 2.9)))
            : 1.0;
          vec2 texel = (uWidth * widthVariation) / uResolution;
          vec2 directions[4];
          directions[0] = vec2(-1.0, 0.0);
          directions[1] = vec2( 1.0, 0.0);
          directions[2] = vec2(0.0, -1.0);
          directions[3] = vec2(0.0,  1.0);
          float silhouetteEdge = 0.0;
          float depthCrease = 0.0;
          float normalEdge = 0.0;
          float idEdge = 0.0;
          float centerDepth = viewDepth(centerZ);
          float nearestDepth = centerDepth;
          float nearestContribution = centerContribution;
          for (int i = 0; i < 4; i++) {
            vec2 neighborUv = clamp(vUv + directions[i] * texel, vec2(0.0), vec2(1.0));
            float neighborZ = texture2D(tDepth, neighborUv).r;
            vec4 neighborInfo = texture2D(tInfo, neighborUv);
            vec3 neighborN = decodeInkNormal(neighborInfo.rg);
            float differentSurface = float((centerZ < 0.9999) != (neighborZ < 0.9999));
            float delta = abs(viewDepth(neighborZ) - centerDepth);
            float depthStrength = smoothstep(0.028, 0.13, delta / max(1.0, min(centerDepth, 80.0)));
            silhouetteEdge = max(silhouetteEdge, differentSurface);
            depthCrease = max(depthCrease, depthStrength);
            float neighborDepth = viewDepth(neighborZ);
            if (neighborDepth < nearestDepth) {
              nearestDepth = neighborDepth;
              nearestContribution = neighborInfo.a;
            }
            if (centerZ < 0.9999 && neighborZ < 0.9999) {
              float nChange = 1.0 - clamp(dot(normalize(centerN), normalize(neighborN)), -1.0, 1.0);
              normalEdge = max(normalEdge, smoothstep(0.065, 0.28, nChange));
              idEdge = max(idEdge, smoothstep(0.004, 0.035, abs(centerId - neighborInfo.b)));
            }
          }
          // Reconstruct world position from depth so ink breakup is anchored
          // to the surface instead of the screen. Camera motion can no longer
          // make the hand-drawn gaps crawl across a building.
          float fineNoise = valueNoise(lineSpace * 3.4 + vec2(19.1, 7.7));
          float broadNoise = valueNoise(lineSpace * 1.25 + vec2(3.4, 11.8));
          // Background-side silhouette pixels stay continuous; breakup is
          // applied on the surface side where the reconstructed position is
          // meaningful, avoiding far-plane noise at the edge of the frame.
          float silhouetteMask = centerZ < 0.9999 ? smoothstep(0.12, 0.24, fineNoise) : 1.0;
          float structuralMask = smoothstep(0.28, 0.48, broadNoise) * smoothstep(0.16, 0.34, fineNoise);
          float silhouetteInk = silhouetteEdge * silhouetteMask;
          float structuralInk = max(max(depthCrease, normalEdge * 0.82), idEdge * 0.90) * structuralMask;
          float lineVariation = centerZ < 0.9999
            ? mix(0.78, 1.0, valueNoise(lineSpace * 5.6 + vec2(11.3, 2.9)))
            : 1.0;
          float frontContribution = nearestDepth < centerDepth
            ? max(centerContribution, nearestContribution)
            : centerContribution;
          float distanceFade = 1.0 - smoothstep(5.0, 80.0, nearestDepth);
          float ink = clamp(max(silhouetteInk, structuralInk) * lineVariation
            * frontContribution * distanceFade, 0.0, 1.0);
          gl_FragColor = vec4(mix(base, uColor, ink * ${INK_OUTLINE_PROFILE.strength.toFixed(2)}), 1.0);
        }
      `,
            depthWrite: false,
            depthTest: false,
        });
        this.quad = new FullScreenQuad(this.material);
        this.needsSwap = true;
    }
    set width(value) {
        this.material.uniforms['uWidth'].value = Math.max(0.5, Math.min(4, value));
    }
    render(renderer, writeBuffer, readBuffer) {
        const previousTarget = renderer.getRenderTarget();
        const previousOverride = this.scene.overrideMaterial;
        const previousBackground = this.scene.background;
        const previousToneMapping = renderer.toneMapping;
        const previousClear = new THREE.Color();
        renderer.getClearColor(previousClear);
        const previousClearAlpha = renderer.getClearAlpha();
        const visibility = this.omitted.map((object) => object.visible);
        try {
            for (const object of this.omitted)
                object.visible = false;
            this.scene.background = null;
            this.scene.overrideMaterial = this.normalMaterial;
            renderer.toneMapping = THREE.NoToneMapping;
            renderer.setRenderTarget(this.gbuffer);
            renderer.setClearColor('#000000', 0);
            renderer.clear(true, true, false);
            renderer.render(this.scene, this.camera);
        }
        finally {
            this.scene.overrideMaterial = previousOverride;
            this.scene.background = previousBackground;
            this.omitted.forEach((object, i) => { object.visible = visibility[i] ?? true; });
            renderer.toneMapping = previousToneMapping;
            renderer.setClearColor(previousClear, previousClearAlpha);
        }
        this.material.uniforms['tDiffuse'].value = readBuffer.texture;
        this.material.uniforms['uNear'].value = this.camera.near;
        this.material.uniforms['uFar'].value = this.camera.far;
        this.camera.updateMatrixWorld();
        this.material.uniforms['uInverseProjection'].value.copy(this.camera.projectionMatrixInverse);
        this.material.uniforms['uCameraWorld'].value.copy(this.camera.matrixWorld);
        renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
        if (this.clear)
            renderer.clear();
        this.quad.render(renderer);
        renderer.setRenderTarget(previousTarget);
    }
    setSize(width, height) {
        this.gbuffer.setSize(width, height);
        this.material.uniforms['uResolution'].value.set(width, height);
    }
    dispose() {
        this.quad.dispose();
        this.material.dispose();
        this.normalMaterial.dispose();
        this.gbuffer.depthTexture?.dispose();
        this.gbuffer.dispose();
    }
}
