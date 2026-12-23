# 跨项目集成说明

## 项目约束

- Three.js 0.187.0，WebGL2；有 `package.json` 的 Vite / ES Modules 项目可以直接用裸导入 `three`。
- 不使用构建器的 HTML 页面，需要在 `type="module"` 前加 import map：

```html
<script type="importmap">
{"imports":{"three":"./node_modules/three/build/three.module.js","three/addons/":"./node_modules/three/examples/jsm/"}}
</script>
```

## 最小 3D 场景（新项目）

```js
import * as THREE from 'three';
import { HandInkPipeline, HAND_INK_PRESET } from './src/visual/gamehub-hand-ink-toon/HandInkPipeline.js';

const renderer = new THREE.WebGLRenderer({ canvas: document.querySelector('canvas'), antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(48, 16 / 9, 0.1, 220);
camera.position.set(7, 9, 12);
camera.lookAt(0, 0, 0);
const ink = new HandInkPipeline({ renderer, scene, camera });

const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), ink.toon('#acd47d', { shadowMode: 'soft' }));
mesh.castShadow = true;
mesh.receiveShadow = true;
scene.add(mesh);

function resize() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  renderer.setSize(width, height, false);
  camera.aspect = width / height;
  camera.updateProjectionMatrix();
  ink.resize(width, height);
}
window.addEventListener('resize', resize);
resize();
requestAnimationFrame(function frame(ms) {
  ink.render(ms / 1000);
  requestAnimationFrame(frame);
});
```

## 旧项目安全迁移

1. 核对已有 Three.js 版本、WebGL 后处理、阴影、Tone Mapping、透明物体与相机。先复制一份对照截图。
2. 单独替换 1 个 Mesh 的材质为 `ink.toon(color, {shadowMode:'hard'|'soft'})`，核查贴图、透明度和 normals。
3. `HandInkPipeline` 默认增加场景光源与云层。若原有灯光、天空已经符合需求，改用 `withLighting:false`、`withSky:false`，保留原有光照和背景，避免重复叠加。
4. 将重要 Mesh 逐步替换，渲染循环改为 `ink.render(time)`，并将窗口 resize 传给 `ink.resize(width,height)`。
5. 对不需要墨线的对象（全屏天空、粒子、遮罩、UI Mesh、透明特效）设置 `mesh.userData.inkSkip = true`；HTML HUD 不经 WebGL 后处理。
6. 保留旧渲染分支，A/B 对比再决定是否设为默认；仍存在的旧风格不要在新 Shader 中混用不兼容后处理。

## 共享几何、SkinnedMesh、实例化

`prepareHandInkScene()` 自动为不同 Mesh 赋予表面 ID；复用的 BufferGeometry 会为后续对象按需克隆。大规模 InstancedMesh 或骨骼动画需要单独的实例/骨骼信息通道适配，不能误以为与普通 Mesh 自动等价。遇到自定义 Shader、MRT、透明排序或 WebGL2 驱动差异，使用独立演示场景先做回归。

## 性能与设备

墨线信息通道需要额外绘制一次整个场景。手机建议 DPR ≤ 1.75、阴影图 2048 为上限、减少对象数、实例化静态景物、适度关闭远处角色的墨线贡献。性能下降时先关天空再测墨线，必要时调用 `ink.setEnabled(false)` 做原生渲染回退。

## 缩放 Tween 示例

```js
import { getCharacterMotionTarget, tweenCharacterMotion } from './src/visual/gamehub-hand-ink-toon/characterMotion.js';

// 游戏模拟绝不读取/修改这些值：
const target = getCharacterMotionTarget(actor, gameTime);
visualMotion = tweenCharacterMotion(visualMotion || target, target, dt);
body.scale.set(visualMotion.scaleX, visualMotion.scaleY, visualMotion.scaleZ);
body.position.y = visualMotion.bob;
body.rotation.z = visualMotion.leanZ;
body.rotation.x = visualMotion.pitchX;
```

注意：Tween 的外部坐标来自角色逻辑状态，只把动画施加在 `root` 下的独立 `body` 视觉层；不要把包含 Collider / Camera / Arrow 方向的上层根节点一起缩放。
