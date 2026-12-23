import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SourceToonMaterial } from './SourceToonMaterial.js';
import { InkOutlinePass } from './InkOutlinePass.js';
import { attachInkSurface } from './InkSurface.js';
import { makeCloudSky } from './cloudSky.js';

/** Approved local GameHub Hand Ink Toon V1.1, independent of any game scene. */
export const HAND_INK_PRESET = Object.freeze({
  styleId: 'gamehub.hand-ink-toon.v1',
  outlineWidth: 1.5,
  outlineColor: '#10100f',
  sunIntensity: 3.5,
  sunPosition: [90, 120, 80],
  hemisphereIntensity: .22,
  shadowMapSize: 2048,
  skyNoiseSize: 512,
  cloudSpeed: .65,
  cloudDensity: .27
});

const preparedMeshes = new WeakSet();
const assignedGeometries = new WeakSet();

/**
 * Prepare arbitrary Three.js meshes for the depth/normal/surface-ID pass.
 * Never call on original copyrighted assets without authorization to use them.
 */
export function prepareHandInkScene(scene) {
  const omitted = [];
  scene.traverse(object => {
    if (object.userData.inkSkip || object.isSprite || object.isLine || object.isPoints) {
      omitted.push(object);
      return;
    }
    if (!object.isMesh || preparedMeshes.has(object)) return;
    if (assignedGeometries.has(object.geometry)) {
      // Shared primitives must not share the same info-pass object ID.
      object.geometry = object.geometry.clone();
      for (const key of ['inkSurfaceId', 'inkContribution', 'inkBreakup'])
        object.geometry.deleteAttribute(key);
    }
    assignedGeometries.add(object.geometry);
    attachInkSurface(object, {
      contribution: object.userData.inkContribution ?? .96,
      breakup: object.userData.inkBreakup ?? .12
    });
    preparedMeshes.add(object);
  });
  return omitted;
}

/**
 * Generic rendering adapter for future Three.js WebGL2 games.
 * The caller owns renderer/scene/camera; this class owns only its additions.
 */
export class HandInkPipeline {
  constructor({ renderer, scene, camera, withSky = true, withLighting = true } = {}) {
    if (!renderer || !scene || !camera) throw new TypeError('HandInkPipeline needs renderer, scene and camera');
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.materials = new Set();
    this.enabled = true;
    this.sky = withSky ? makeCloudSky() : null;
    if (this.sky) scene.add(this.sky.mesh);
    this.lighting = withLighting ? this.installLighting() : null;
    this.composer = new EffectComposer(renderer);
    this.composer.addPass(new RenderPass(scene, camera));
    this.outline = new InkOutlinePass(scene, camera, 1, 1);
    this.outline.width = HAND_INK_PRESET.outlineWidth;
    this.composer.addPass(this.outline);
    this.composer.addPass(new OutputPass());
    const canvas = renderer.domElement;
    this.resize(Math.max(1, canvas.clientWidth || canvas.width),
      Math.max(1, canvas.clientHeight || canvas.height));
  }

  installLighting() {
    const sun = new THREE.DirectionalLight('#fffdf4', HAND_INK_PRESET.sunIntensity);
    sun.position.set(...HAND_INK_PRESET.sunPosition);
    sun.castShadow = true;
    sun.shadow.mapSize.set(HAND_INK_PRESET.shadowMapSize, HAND_INK_PRESET.shadowMapSize);
    sun.shadow.camera.near = .5;
    sun.shadow.camera.far = 260;
    sun.shadow.camera.left = -55;
    sun.shadow.camera.right = 55;
    sun.shadow.camera.top = 55;
    sun.shadow.camera.bottom = -55;
    sun.shadow.camera.zoom = 1.45;
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -.00015;
    sun.shadow.normalBias = .035;
    const fill = new THREE.HemisphereLight('#b9e2e6', '#596553', HAND_INK_PRESET.hemisphereIntensity);
    fill.position.set(0, 40, 0);
    this.scene.add(sun, fill);
    return { sun, fill };
  }

  toon(color, options = {}) {
    const material = new SourceToonMaterial(color, options);
    material.setToonEnabled(this.enabled);
    this.materials.add(material);
    return material;
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    this.outline.enabled = this.enabled;
    if (this.sky) this.sky.mesh.visible = this.enabled;
    for (const material of this.materials) material.setToonEnabled(this.enabled);
  }

  resize(width, height) {
    const w = Math.max(1, width), h = Math.max(1, height);
    this.composer.setSize(w, h);
    if (this.sky) this.sky.material.uniforms.uResolution.value.set(
      w * this.renderer.getPixelRatio(), h * this.renderer.getPixelRatio());
  }

  render(time = 0) {
    if (!this.enabled) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.outline.omitted = prepareHandInkScene(this.scene);
    if (this.sky) {
      this.sky.mesh.position.copy(this.camera.position);
      this.sky.material.uniforms.uTime.value = time;
    }
    this.composer.render();
  }

  dispose() {
    for (const material of this.materials) material.dispose();
    this.materials.clear();
    this.outline.dispose();
    this.composer.dispose();
    if (this.sky) {
      this.scene.remove(this.sky.mesh);
      this.sky.mesh.geometry.dispose();
      this.sky.material.uniforms.uNoise.value.dispose();
      this.sky.material.dispose();
    }
    if (this.lighting) {
      this.scene.remove(this.lighting.sun, this.lighting.fill);
      this.lighting.sun.shadow.map?.dispose();
    }
  }
}
