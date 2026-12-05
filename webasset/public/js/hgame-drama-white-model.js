import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createUnrealCameraRig } from './unreal-fly-controls.js';

// 白模 3D 预览（场景页白模卡片的放大层）：几何来自 base.glb（Blender 导出），相机操作与「测试」页同一套
// （右键+WASD 飞行、Q/E 升降、Shift 加速、滚轮调速；轨道模式拖拽 / 滚轮缩放）。画面固定 16:9，所见即分镜画幅。
const FRAME_ASPECT = 16 / 9;
const SENSOR_HEIGHT = 36 / FRAME_ASPECT;
const LENSES = [24, 28, 35, 50, 85];
const lensToFov = (lens) => (2 * Math.atan(SENSOR_HEIGHT / 2 / lens) * 180) / Math.PI;
const fovToLens = (fov) => SENSOR_HEIGHT / 2 / Math.tan(((fov / 2) * Math.PI) / 180);
const round = (v) => Math.round(v * 100) / 100;
// Blender 白模 Z 向上、+Y 向北；glTF 导出成 Y 向上：(x, y, z) -> (x, z, -y)，复制机位时再换回去
const toViewer = ([x, y, z]) => new THREE.Vector3(x, z, -y);
const toBlender = (v) => [v.x, -v.z, v.y];
const disposeGltf = (root) => root?.traverse((node) => {
  node.geometry?.dispose();
  for (const material of Array.isArray(node.material) ? node.material : [node.material]) material?.dispose?.();
});

// 机位：总览（Blender 总览相机）、layout 的验证机位（Blender 坐标），再加一个俯视（预览坐标，略带 5° 倾角，
// 因为飞行模式的俯仰上限是 85°，正俯视会被拉回来）
function buildViewpoints(meta, bounds, size, center, shotId = '') {
  const points = [];
  if (Array.isArray(meta.shots) && meta.shots.length) {
    const ordered = shotId
      ? [...meta.shots.filter((s) => s.id === shotId), ...meta.shots.filter((s) => s.id !== shotId)]
      : meta.shots;
    for (const s of ordered) {
      const at = s.position || s.at;
      if (at && s.look) points.push({ id: s.id, label: s.id === shotId ? `当前镜 ${s.id}` : s.id, at, look: s.look, lens: s.lens || 35 });
    }
  }
  const refViews = (meta.views || []).filter((v) => v?.at && v?.look);
  for (const v of refViews) {
    points.push({ id: v.id, label: v.id === 'ref' ? '平视近景' : v.id, at: v.at, look: v.look, lens: v.lens || 35 });
  }
  const overview = meta.cameras?.overview;
  if (overview?.at && overview?.look) {
    points.push({ id: 'overview', label: '总览', at: overview.at, look: overview.look, lens: overview.lens || 32 });
  } else {
    const radius = Math.max(0.25, size.length() * 0.5);
    const dist = Math.max(radius * 2.4, 0.8);
    points.push({
      id: 'overview',
      label: '总览',
      lens: 35,
      viewer: true,
      at: [center.x + dist * 0.65, center.y + dist * 0.45, center.z + dist * 0.85],
      look: center.toArray(),
    });
  }
  const planHeight = Math.max(size.x / 2 / (18 / 35), size.z / 2 / (SENSOR_HEIGHT / 2 / 35)) * 1.1;
  points.push({ id: 'plan', label: '俯视', lens: 35, viewer: true, at: [center.x, bounds.max.y + planHeight, center.z + planHeight * 0.0875], look: center.toArray() });
  return points.map((v) => ({ ...v, pos: v.viewer ? new THREE.Vector3(...v.at) : toViewer(v.at), target: v.viewer ? new THREE.Vector3(...v.look) : toViewer(v.look) }));
}

export function createWhiteModelViewer(stage, { gltf, meta, shotId = '', onHud = null, onViewpoint = null } = {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  stage.replaceChildren(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf4f4f2);
  const camera = new THREE.PerspectiveCamera(40, FRAME_ASPECT, 0.05, 2000);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.08;
  orbit.maxPolarAngle = Math.PI * 0.495;
  orbit.minDistance = 0.4;

  scene.add(new THREE.HemisphereLight(0xffffff, 0xb8b8b8, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  const root = gltf.scene;
  scene.add(root);
  // 构件按 wm_id 归组：悬停显示名字，点选后 F 聚焦；总览里隐藏的顶梁 / 吊顶默认不显示（与 Blender 总览一致），可开关
  const parts = new Map();
  const overhead = new Set();
  root.traverse((node) => {
    if (!node.isMesh) return;
    node.castShadow = true;
    node.receiveShadow = true;
    const id = String(node.userData?.wm_id || node.name || '构件');
    if (!parts.has(id)) parts.set(id, []);
    parts.get(id).push(node);
    if (Array.isArray(node.userData?.wm_hide) && node.userData.wm_hide.includes('overview')) overhead.add(node);
  });
  for (const node of overhead) node.visible = false;
  const bounds = new THREE.Box3().setFromObject(root);
  const size = bounds.getSize(new THREE.Vector3());
  const center = bounds.getCenter(new THREE.Vector3());
  const span = Math.max(size.x, size.z, 0.1);
  const exhibits = [...parts].map(([id, hitMeshes]) => {
    const box = new THREE.Box3();
    for (const mesh of hitMeshes) box.expandByObject(mesh);
    return { id, name: id, hitMeshes, overhead: hitMeshes.some((mesh) => overhead.has(mesh)),
      focusTarget: box.getCenter(new THREE.Vector3()).toArray(), focusRadius: box.getSize(new THREE.Vector3()).length() / 2 };
  });

  // 与 Blender 白模同一规则：跨度 <= 24 m 每 1 m 一格，<= 120 m 每 5 m，再大每 10 m
  const step = span <= 24 ? 1 : span <= 120 ? 5 : 10;
  const gridSize = Math.ceil((span + 2 * step) / step) * step;
  const grid = new THREE.GridHelper(gridSize, gridSize / step, 0xb8b8b8, 0xd6d6d6);
  grid.position.set(center.x, bounds.min.y - 0.01, center.z);
  scene.add(grid);
  sun.position.copy(center).addScaledVector(new THREE.Vector3(-0.55, 1, -0.45).normalize(), Math.max(20, span));
  sun.target.position.copy(center);
  // 阴影范围收到布景大小；大场景一个阴影像素有几厘米，沿法线推一点才不会在墙面上起条纹
  const half = Math.min(span * 0.62, 250);
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 0.5, far: Math.max(20, span) * 3 });
  sun.shadow.normalBias = Math.max(0.02, span / 500);
  sun.shadow.camera.updateProjectionMatrix();
  camera.far = Math.max(600, span * 6);
  orbit.maxDistance = Math.max(30, span * 3);

  const viewpoints = buildViewpoints(meta, bounds, size, center, shotId);
  let lens = viewpoints[0]?.lens || 35;
  let current = 0;
  let overheadShown = false;
  const lastLook = center.clone();

  function setOverhead(show) {
    overheadShown = Boolean(show);
    for (const node of overhead) node.visible = overheadShown;
    syncExhibits();
  }

  function setLens(next) {
    lens = next;
    camera.fov = lensToFov(lens);
    camera.updateProjectionMatrix();
  }
  function applyViewpoint(index) {
    const vp = viewpoints[index] || viewpoints[0];
    if (!vp) return;
    current = viewpoints[index] ? index : 0;
    rig.setPose(vp.pos.toArray(), vp.target.toArray());
    lastLook.copy(vp.target);
    setLens(vp.lens);
    onViewpoint?.(current, lens);
  }
  // 切到轨道时绕最近一次的注视点转，而不是绕镜头前 10 m 处
  function setMode(mode) {
    rig.setMode(mode, { preservePose: true });
    if (mode === 'orbit') {
      orbit.target.copy(lastLook);
      orbit.update();
    }
  }
  // 当前机位，按 staging.json 里 camera 的格式（Blender 坐标 + 焦距）
  function cameraJson() {
    const pos = camera.position;
    const look = rig.mode === 'orbit' ? orbit.target.clone()
      : pos.clone().add(camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(Math.max(1, pos.distanceTo(center))));
    lastLook.copy(look);
    return { at: toBlender(pos).map(round), look: toBlender(look).map(round), lens: Math.round(fovToLens(camera.fov)) };
  }
  function resize() {
    const w = Math.max(1, stage.clientWidth);
    const h = Math.max(1, stage.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  const onKeyDown = (e) => {
    if (e.code !== 'KeyR' || e.ctrlKey || e.metaKey || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target?.tagName)) return;
    e.preventDefault();
    applyViewpoint(current);
  };

  const rig = createUnrealCameraRig({
    camera,
    domElement: renderer.domElement,
    orbitControls: orbit,
    onHudUpdate: onHud,
    onHotbarViewpoint: applyViewpoint,
  });
  resize();
  const home = viewpoints[0] || { pos: center.clone().add(new THREE.Vector3(span, span * 0.6, span)), target: center };
  rig.setDefaultFocus(home.pos.toArray(), home.target.toArray());
  applyViewpoint(0);
  // 飞行速度随场景尺度：小房间 2 m/s，大场地 30 m/s（默认 9 m/s 在室内一冲就穿墙）
  rig.adjustSpeed(Math.max(2, Math.min(30, span / 6)) / rig.flySpeed);
  const syncExhibits = () => rig.setExhibits(overheadShown ? exhibits : exhibits.filter((ex) => !ex.overhead));
  syncExhibits();
  document.addEventListener('keydown', onKeyDown);

  let frame = 0;
  let last = 0;
  function tick(now) {
    frame = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - (last || now)) / 1000);
    last = now;
    rig.update(dt);
    renderer.render(scene, camera);
  }
  frame = requestAnimationFrame(tick);

  function dispose() {
    cancelAnimationFrame(frame);
    document.removeEventListener('keydown', onKeyDown);
    rig.dispose();
    orbit.dispose();
    grid.geometry.dispose();
    grid.material.dispose();
    disposeGltf(root);
    renderer.dispose();
  }
  return { viewpoints, applyViewpoint, setMode, setLens, resize, cameraJson, setOverhead, get overheadCount() { return overhead.size; }, dispose, get lens() { return lens; } };
}

// 放大层：点四周黑色区域或 Esc 关闭；控制条 = 相机模式、机位、焦距、复制机位、快捷键。
// 同步返回关闭函数（页面把它当当前放大层登记，加载途中再点别的预览也能先关掉），GLB 在后台加载。
export function openWhiteModelViewer({ glbUrl, fallbackGlbUrl = '', metaUrl, fallbackMetaUrl = '', shotId = '', label = '白模', opener = document.activeElement }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'drama-preview-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', `${label} 3D 预览`);
  backdrop.innerHTML = `
    <div class="drama-wm-viewer">
      <div class="drama-wm-stage" tabindex="0" aria-label="白模 3D 视口"><div class="drama-wm-canvas" data-wm-canvas></div><div class="hgame-test-crosshair" hidden aria-hidden="true"></div></div>
      <div class="drama-wm-controls">
        <div class="character-mode-tabs" role="tablist" aria-label="相机模式">
          <button type="button" class="character-mode-tab" role="tab" data-wm-cam="fly" aria-selected="true" tabindex="0">飞行</button>
          <button type="button" class="character-mode-tab" role="tab" data-wm-cam="orbit" aria-selected="false" tabindex="-1">轨道</button>
        </div>
        <select class="drama-wm-select" data-wm-view aria-label="机位"></select>
        <select class="drama-wm-select" data-wm-lens aria-label="焦距"></select>
        <span class="hgame-test-fly-speed-chip" data-wm-speed></span>
        <span class="hgame-test-fly-speed-chip" data-wm-pick hidden></span>
        <button type="button" class="asset-model-action drama-wm-overhead" aria-pressed="false" title="显示顶梁 / 吊顶（总览里隐藏的构件）" hidden>顶梁</button>
        <button type="button" class="asset-model-action drama-wm-copy" title="复制当前机位（staging.json 的 camera）">复制机位</button>
        <div class="stage-popover-wrap">
          <button type="button" class="asset-model-action stage-params-toggle" aria-expanded="false" aria-controls="drama-wm-help" aria-label="快捷键">?</button>
          <div id="drama-wm-help" class="stage-params-popover" hidden>
            <div class="stage-popover-group">
              <span class="stage-popover-title">快捷键</span>
              <div class="stage-popover-grid">
                <span>右键+WASD 飞行</span><span>Q/E 升降</span><span>Shift 加速</span><span>滚轮 调速</span>
                <span>L 锁准星</span><span>R 回机位</span><span>F 聚焦构件</span><span>1–9 切机位</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  document.body.appendChild(backdrop);

  const stage = backdrop.querySelector('.drama-wm-stage');
  const controls = backdrop.querySelector('.drama-wm-controls');
  // 画布和加载提示都落在视口里的画布宿主上，准星是它的兄弟，不会被加载提示冲掉
  const canvasHost = backdrop.querySelector('[data-wm-canvas]');
  const live = { viewer: null }; // GLB 加载完成后才有

  // 画面保持 16:9：在窗口里取最大的 16:9 区域，下面留出控制条
  const fit = () => {
    const availW = window.innerWidth - 36;
    const availH = window.innerHeight - 36 - 46;
    let width = availW;
    let height = width / FRAME_ASPECT;
    if (height > availH) {
      height = availH;
      width = height * FRAME_ASPECT;
    }
    stage.style.width = `${Math.round(width)}px`;
    stage.style.height = `${Math.round(height)}px`;
    controls.style.width = stage.style.width;
    live.viewer?.resize();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') cleanup();
  };
  const cleanup = () => {
    window.removeEventListener('resize', fit);
    document.removeEventListener('keydown', onKey);
    live.viewer?.dispose();
    const restoreFocus = backdrop.contains(document.activeElement);
    backdrop.remove();
    if (restoreFocus) opener?.focus({ preventScroll: true });
  };
  // 只有点到四周的黑色区域才关闭，视口和控制条里的点击不算
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) cleanup();
  });
  window.addEventListener('resize', fit);
  document.addEventListener('keydown', onKey);
  fit();
  canvasHost.innerHTML = '<div class="drama-wm-status">加载白模…</div>';
  void mountWhiteModel(live, { backdrop, stage, canvasHost, glbUrl, fallbackGlbUrl, metaUrl, fallbackMetaUrl, shotId });
  return cleanup;
}

const setText = (el, text) => {
  if (el.textContent !== text) el.textContent = text;
};

// 加载 GLB + 元数据（objects.json 或 camera-check.json），支持逐镜 GLB 缺省时自动回退到场景 base.glb
async function mountWhiteModel(live, { backdrop, stage, canvasHost, glbUrl, fallbackGlbUrl = '', metaUrl, fallbackMetaUrl = '', shotId = '' }) {
  let gltf;
  let meta = {};
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const fetchMeta = async (url) => {
    if (!url) return {};
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url} ${res.status}`);
    return res.json();
  };
  try {
    try {
      [gltf, meta] = await Promise.all([
        loader.loadAsync(glbUrl),
        fetchMeta(metaUrl).catch(() => ({})),
      ]);
    } catch (primaryErr) {
      if (!fallbackGlbUrl || fallbackGlbUrl === glbUrl) throw primaryErr;
      [gltf, meta] = await Promise.all([
        loader.loadAsync(fallbackGlbUrl),
        fetchMeta(fallbackMetaUrl).catch(() => ({})),
      ]);
    }
  } catch (err) {
    if (backdrop.isConnected) canvasHost.innerHTML = `<div class="drama-wm-status is-error">白模 3D 文件加载失败：${String(err.message || err)}</div>`;
    return;
  }
  if (!backdrop.isConnected) {
    disposeGltf(gltf.scene);
    return;
  }

  const crosshair = backdrop.querySelector('.hgame-test-crosshair');
  const speedEl = backdrop.querySelector('[data-wm-speed]');
  const pickEl = backdrop.querySelector('[data-wm-pick]');
  const viewSelect = backdrop.querySelector('[data-wm-view]');
  const lensSelect = backdrop.querySelector('[data-wm-lens]');
  const copyBtn = backdrop.querySelector('.drama-wm-copy');
  const overheadBtn = backdrop.querySelector('.drama-wm-overhead');
  const helpBtn = backdrop.querySelector('.stage-params-toggle');
  const helpPop = backdrop.querySelector('#drama-wm-help');
  const hud = (state = {}) => {
    if (state.mode) {
      const fly = state.mode === 'fly';
      setText(speedEl, fly ? `${state.flySpeed.toFixed(1)}${state.sprinting ? '×3' : ''} m/s` : '轨道');
      crosshair.hidden = !state.pointerLocked;
      for (const tab of backdrop.querySelectorAll('[data-wm-cam]')) {
        const on = tab.dataset.wmCam === state.mode;
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
        tab.tabIndex = on ? 0 : -1;
      }
    }
    const pick = state.hoveredExhibit?.name || state.selectedExhibit?.name || '';
    pickEl.hidden = !pick;
    setText(pickEl, pick);
  };
  const syncLens = () => {
    if (!live.viewer) return; // 建视口时会先回一次初始机位，那时视口还没登记；选项在下面统一补
    const currentLens = Math.round(live.viewer.lens);
    if (![...lensSelect.options].some((o) => Number(o.value) === currentLens)) lensSelect.add(new Option(`${currentLens}mm`, String(currentLens)));
    lensSelect.value = String(currentLens);
  };
  const viewer = createWhiteModelViewer(canvasHost, {
    gltf,
    meta,
    shotId,
    onHud: hud,
    onViewpoint: (index) => {
      viewSelect.value = String(index);
      syncLens();
    },
  });
  live.viewer = viewer;
  viewer.resize();
  for (const [index, vp] of viewer.viewpoints.entries()) viewSelect.add(new Option(vp.label, String(index)));
  for (const mm of LENSES) lensSelect.add(new Option(`${mm}mm`, String(mm)));
  syncLens();
  viewSelect.addEventListener('change', () => {
    viewer.applyViewpoint(Number(viewSelect.value));
    stage.focus({ preventScroll: true });
  });
  lensSelect.addEventListener('change', () => {
    viewer.setLens(Number(lensSelect.value));
    stage.focus({ preventScroll: true });
  });
  for (const tab of backdrop.querySelectorAll('[data-wm-cam]')) {
    tab.addEventListener('click', () => {
      viewer.setMode(tab.dataset.wmCam);
      stage.focus({ preventScroll: true });
    });
  }
  overheadBtn.hidden = !viewer.overheadCount;
  overheadBtn.addEventListener('click', () => {
    const show = overheadBtn.getAttribute('aria-pressed') !== 'true';
    overheadBtn.setAttribute('aria-pressed', show ? 'true' : 'false');
    viewer.setOverhead(show);
    stage.focus({ preventScroll: true });
  });
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(viewer.cameraJson()));
      copyBtn.textContent = '已复制';
    } catch {
      copyBtn.textContent = '复制失败';
    }
    setTimeout(() => { copyBtn.textContent = '复制机位'; }, 1200);
  });
  helpBtn.addEventListener('click', () => {
    helpPop.hidden = !helpPop.hidden;
    helpBtn.setAttribute('aria-expanded', helpPop.hidden ? 'false' : 'true');
  });
  stage.focus({ preventScroll: true });
}
