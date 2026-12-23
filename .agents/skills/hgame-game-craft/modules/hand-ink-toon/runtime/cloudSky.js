// GameHub procedural sky port (original generated cloud noise, no research assets).
import * as THREE from 'three';
import { createCloudNoiseData } from './procedural.js';
const SKY_VERTEX = "\r\n  varying vec2 vUv;\r\n  void main() {\r\n    vUv = uv;\r\n    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);\r\n  }\r\n";
const SKY_FRAGMENT = "\r\n  uniform sampler2D uNoise;\r\n  uniform vec2 uResolution;\r\n  uniform float uTime;\r\n  uniform float uSpeed;\r\n  uniform float uThreshold;\r\n  uniform vec3 uSkyBottom;\r\n  uniform vec3 uSkyTop;\r\n  uniform vec3 uCloudShadow;\r\n  uniform vec3 uCloudLight;\r\n  varying vec2 vUv;\r\n\r\n  void main() {\r\n    vec2 uv = vec2(vUv.x, clamp(vUv.y, 0.0, 1.0));\r\n    float poleFade = smoothstep(0.10, 0.20, min(uv.y, 1.0 - uv.y));\r\n    uv.y *= 2.0;\r\n    vec2 drift = vec2(uTime * uSpeed * 0.0005, 0.0);\r\n    float broad = texture2D(uNoise, uv + drift).r;\r\n    float detail = texture2D(uNoise, uv).r;\r\n    float cloudField = broad * detail;\r\n    float clouds = step(uThreshold, cloudField * poleFade);\r\n    float outline = smoothstep(uThreshold - 0.018, uThreshold - 0.004, cloudField * poleFade) - clouds;\r\n    // The original sky's cloud tint is based on screen height rather than\r\n    // sphere UV: turning the camera should not rotate the sky color gradient.\r\n    float height = clamp(gl_FragCoord.y / max(uResolution.y, 1.0), 0.0, 1.0);\r\n    vec3 sky = mix(uSkyBottom, uSkyTop, pow(height, 1.35));\r\n    vec3 cloud = mix(uCloudShadow, uCloudLight, height);\r\n    vec3 color = mix(sky, cloud, clouds);\r\n    color = mix(color, vec3(0.31, 0.55, 0.54), outline * 0.32);\r\n    gl_FragColor = vec4(color, 1.0);\r\n    #include <tonemapping_fragment>\r\n    #include <colorspace_fragment>\r\n  }\r\n";
export function makeCloudSky() {
  const noise = new THREE.DataTexture(createCloudNoiseData(512), 512, 512, THREE.RedFormat, THREE.UnsignedByteType);
  noise.wrapS = THREE.RepeatWrapping; noise.wrapT = THREE.RepeatWrapping;
  noise.minFilter = THREE.LinearMipmapLinearFilter; noise.magFilter = THREE.LinearFilter;
  noise.generateMipmaps = true; noise.colorSpace = THREE.NoColorSpace; noise.needsUpdate = true;
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uNoise: { value: noise }, uResolution: { value: new THREE.Vector2(1, 1) },
      uTime: { value: 0 }, uSpeed: { value: 0.65 }, uThreshold: { value: 0.27 },
      uSkyBottom: { value: new THREE.Color('#75bdc3') }, uSkyTop: { value: new THREE.Color('#75bdc3') },
      uCloudShadow: { value: new THREE.Color('#9fe2e0') }, uCloudLight: { value: new THREE.Color('#b9ebea') }
    }, vertexShader: SKY_VERTEX, fragmentShader: SKY_FRAGMENT,
    side: THREE.BackSide, depthWrite: false, toneMapped: false
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(165, 64, 32), material);
  mesh.name = 'GameHub Procedural Sky'; mesh.userData.inkSkip = true; mesh.renderOrder = -100;
  return { mesh, material };
}
