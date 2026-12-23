import { octahedra } from './arp-bones.js';
import { solidWire } from './solid-wire.mjs';
import { meshStats, previewIndex } from './preview-data.mjs';
import { clipLabels, smoothPoseTracks, scenePlayer } from './action-playback.mjs';
import { remember, recall } from './library-state.mjs';
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { applyActorSurface } from './actor-surface.mjs';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { hideSecondaryLodNodes } from './hgame-shared.js';

// GLB files are served only from the local catalogued model endpoint.
// The viewer never creates a placeholder mesh or fabricates animation clips.
export class CharacterModelViewer {
  constructor({ stage, uvCanvas, uvSelect, uvControls, runButton, status }) {
    Object.assign(this, { stage, uvCanvas, uvSelect, uvControls, runButton, status });
    this.vertices = document.querySelector('#model-vertices');
    this.clipName = document.querySelector('#model-clip-name');
    this.clip = document.querySelector('#model-clip');
    this.seek = document.querySelector('#model-time');
    this.bones = document.querySelector('#model-bones');
    this.wire = document.querySelector('#model-wire');
    this.resetView = document.querySelector('#model-reset');
    this.version = 0;
    this.animationFrame = 0;
    this.uvSelect.addEventListener('change', () => this.drawUV());
    this.runButton.addEventListener('click', () => this.toggleRun());
  }

  clear() {
    this.loading?.abort();
    this.loading = null;
    this.shared = null;
    this.clipName.hidden = true;
    this.seek.max = 1000;
    this.version += 1;
    for (const control of [this.clip, this.seek, this.bones, this.wire, this.resetView]) {
      control.hidden = true;
      control.onchange = control.oninput = control.onclick = null;
    }
    this.clip.replaceChildren();
    this.wireView?.dispose();
    this.wireView = null;
    this.helper?.dispose();
    this.helper = null;
    this.mixer?.stopAllAction();
    if (this.animationFrame) cancelAnimationFrame(this.animationFrame);
    this.animationFrame = 0;
    this.resizeObserver?.disconnect();
    this.intersectionObserver?.disconnect();
    this.controls?.dispose();
    if (this.gltf) {
      this.gltf.scene.traverse(node => {
        node.geometry?.dispose();
        for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
          if (!material) continue;
          for (const value of Object.values(material)) {
            if (value?.isTexture) value.dispose();
          }
          material.dispose();
        }
      });
    }
    this.gridHelper?.geometry?.dispose();
    if (this.gridHelper?.material) {
      for (const m of Array.isArray(this.gridHelper.material) ? this.gridHelper.material : [this.gridHelper.material]) {
        m.dispose();
      }
    }
    this.gridHelper = null;
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.stage.replaceChildren();
    this.stage.hidden = true;
    this.uvCanvas.hidden = true;
    this.uvControls.hidden = true;
    this.runButton.hidden = true;
    this.runButton.disabled = true;
    this.runButton.textContent = '播放';
    this.uvSelect.replaceChildren();
    this.renderer = null;
    this.controls = null;
    this.mixer = null;
    this.runAction = null;
    this.playing = false;
    this.gltf = null;
    this.uvMeshes = [];
    this.status.textContent = '';
    this.status.title = '';
    this.vertices.hidden = true;
    this.vertices.textContent = '';
  }

  async open(url, mode, playback, edgeUrl) {
    this.clear();
    if (!url) return;
    const currentVersion = this.version;
    this.status.textContent = '正在载入模型…';
    let gltf;
    this.loading = new AbortController();
    const {signal} = this.loading;
    let edges;
    try {
      if(url.startsWith('game:')){
        const {loadGameMotion}=await import('/local-games/KaisenPK/src/review/generated/sukuna-low/character-motion.js');
        signal.throwIfAborted();
        const id=url.slice(5);
        if(id==='yuta')this.renderer=new THREE.WebGLRenderer({alpha:true,antialias:true});
        gltf=await loadGameMotion(id,signal,this.renderer);
      }else{
        const src = new URL(url, document.baseURI);
        const [bytes, topology] = await Promise.all([
          fetch(src,{signal}).then(r=>{
            if(!r.ok)throw Error('GLB '+r.status);
            return r.arrayBuffer();
          }),
          edgeUrl ? fetch(edgeUrl,{signal}).then(r=>r.json()).catch(()=>null) : null
        ]);
        if (signal.aborted) return;
        edges = topology;
        gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
          .parseAsync(bytes, new URL('.',src).href);
      }
    } catch (error) {
      if (currentVersion === this.version) {
        this.status.textContent = '模型加载失败：请检查 GLB 是否自包含贴图、是否使用了不支持的压缩格式。';
        console.error('GLB load failed:', error);
      }
      return;
    }
    if (currentVersion !== this.version) {
      gltf.scene.traverse(node => node.geometry?.dispose());
      return;
    }
    this.gltf = gltf;
    this.shared = playback;
    this.clipKey = 'clip.' + url;
    if (mode === 'uv') {
      this.showUV();
      return;
    }
    try {
      this.show3D(mode,edges);
    } catch (error) {
      this.status.textContent = error.message?.startsWith('骨骼动作') ? error.message : '无法显示 3D 模型：当前浏览器可能未启用 WebGL。';
      console.error('3D renderer unavailable:', error);
    }
  }

  show3D(mode,edges) {
    this.stage.hidden = false;
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xf6faff, 0x53614e, 2.2));
    const keyLight = new THREE.DirectionalLight(0xfff8e8, 2.7);
    keyLight.position.set(4, 8, 6);
    scene.add(keyLight);
    const fillLight = new THREE.DirectionalLight(0x99bbfa, 1.1);
    fillLight.position.set(-5, 3, -4);
    scene.add(fillLight);
    if (this.shared?.gameModel) {
      this.gltf.scene.traverse(node => {
        if (node.isMesh && node.material.normalMap) node.material.userData.packedSurface='normal_rm';
      });
    }
    applyActorSurface(this.gltf.scene);
    hideSecondaryLodNodes(this.gltf.scene);
    scene.add(this.gltf.scene);

    const clips = mode === 'motion' ? this.gltf.animations : [];
    const initial = previewIndex(clips, recall(this.clipKey) || (this.shared ? clips[0]?.name : undefined));
    if (clips.length) {
      if (!clips[0].sample) smoothPoseTracks(clips, THREE.InterpolateDiscrete, THREE.InterpolateLinear);
      this.mixer = clips[0].sample ? scenePlayer() : new THREE.AnimationMixer(this.gltf.scene);
      this.mixer.clipAction(clips[initial]).play();
      this.mixer.update(0);
      this.gltf.scene.updateMatrixWorld(true);
    }
    // Frame the posed mesh. Summed morph bounds exaggerate the size of corrective keys.
    const bounds = new THREE.Box3().setFromObject(this.gltf.scene, clips.length > 0);
    const center = bounds.isEmpty() ? new THREE.Vector3() : bounds.getCenter(new THREE.Vector3());
    const size = Math.max(bounds.isEmpty() ? 1 : bounds.getSize(new THREE.Vector3()).length(), 0.1);
    const groundY = this.shared?.gameModel || bounds.isEmpty() ? 0 : bounds.min.y;
    const gridSpan = Math.max(2, Number((size * 3.5).toFixed(2)));
    const gridHelper = new THREE.GridHelper(gridSpan, 20, 0x627a5d, 0x2f3b31);
    gridHelper.position.set(center.x, groundY, center.z);
    scene.add(gridHelper);
    this.gridHelper = gridHelper;
    const framing = this.shared?.camera;
    const camera = framing ? new THREE.OrthographicCamera(-1,1,1,-1,.001,size*100)
      : new THREE.PerspectiveCamera(40, 1, Math.max(size / 10000, 0.001), size * 100);
    const span = bounds.getSize(new THREE.Vector3());
    const aspect = this.stage.clientWidth / Math.max(1,this.stage.clientHeight);
    const distance = 1.85 * Math.max(span.y, Math.hypot(span.x,span.z)/Math.max(.5,aspect), size*.55);
    const direction = new THREE.Vector3(.66,.22,1).normalize();
    if (framing) {
      const {yaw,pixelsPerUnit,bounds:[l,t,r,b]} = framing;
      direction.set(-Math.sin(yaw),0,Math.cos(yaw));
      this.right = new THREE.Vector3(Math.cos(yaw),0,Math.sin(yaw)).divideScalar(pixelsPerUnit);
      center.copy(this.right).multiplyScalar((l+r)/2);
      center.y = -(t+b)/(2*pixelsPerUnit);
      gridHelper.position.y = 0;
    }
    camera.position.copy(center).addScaledVector(direction, distance);
    const renderer = this.renderer || new THREE.WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'default' });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer = renderer;
    this.stage.append(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(center);
    controls.enableDamping = true;
    controls.minDistance = size * 0.1;
    controls.zoomToCursor = true;
    controls.maxDistance = size * 12;
    controls.update();
    controls.saveState();
    this.resetView.hidden = false;
    this.resetView.onclick = () => controls.reset();
    this.controls = controls;

    let dirty = true;
    const invalidate = () => { dirty = true; };
    controls.addEventListener('change',invalidate);
    const resize = () => {
      invalidate();
      if (!this.renderer) return;
      const width = Math.max(1, this.stage.clientWidth);
      const height = Math.max(1, this.stage.clientHeight);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      if (framing) {
        const [l,t,r,b] = framing.bounds;
        const half = Math.max(b-t,(r-l)/camera.aspect)*.53/framing.pixelsPerUnit;
        camera.top = half;
        camera.bottom = -half;
        camera.right = half*camera.aspect;
        camera.left = -camera.right;
      }
      camera.updateProjectionMatrix();
    };
    resize();
    this.resizeObserver = new ResizeObserver(resize);
    this.resizeObserver.observe(this.stage);
    this.inView = true;
    if ('IntersectionObserver' in window) {
      this.intersectionObserver = new IntersectionObserver(entries => {
        this.inView = entries.some(entry => entry.isIntersecting);
      });
      this.intersectionObserver.observe(this.stage);
    }

    const meshes = [];
    this.gltf.scene.traverseVisible(node => { if (node.isMesh) meshes.push(node); });
    this.updateStats(meshes);
    const toggle = (button, apply) => {
      button.hidden = false;
      button.setAttribute('aria-pressed', 'false');
      button.onclick = () => {
        const on = button.getAttribute('aria-pressed') !== 'true';
        button.setAttribute('aria-pressed', String(on));
        apply(on);
        invalidate();
      };
    };
    this.wireView = solidWire(meshes,edges);
    this.wire.textContent = this.wireView.originalEdges ? '原始布线' : '三角线框';
    toggle(this.wire, this.wireView.set);
    if (meshes.some(mesh => mesh.skeleton?.bones.length)) {
      const joints = [...new Set(meshes.flatMap(m => m.skeleton?.bones || []))];
      this.helper = joints.every(b => b.userData.arpLength > 0 && b.userData.arpName)
        ? octahedra(joints,this.stage) : new THREE.SkeletonHelper(this.gltf.scene);
      this.helper.visible = false;
      this.helper.renderOrder = 1000;
      this.helper.material.depthTest = false;
      this.helper.material.depthWrite = false;
      scene.add(this.helper);
      toggle(this.bones, on => { if (this.helper.showBones) this.helper.showBones(on); else this.helper.visible = on; });
    }

    if (clips.length) {
      const labels = clipLabels(clips, this.gltf.parser?.json.animations, this.shared?.actions);
      this.clip.replaceChildren(...labels.map((label,i) => new Option(label,String(i))));
      this.clip.hidden = clips.length < 2;
      this.clipName.hidden = clips.length !== 1;
      this.clipName.textContent = labels[0];
      this.seek.hidden = this.runButton.hidden = this.runButton.disabled = false;
      this.clip.selectedIndex = initial;
      this.clip.onchange = () => {
        const clip = clips[this.clip.selectedIndex];
        remember(this.clipKey, clip.name);
        this.mixer.stopAllAction();
        this.runAction = this.mixer.clipAction(clip).reset().play();
        this.playing = true;
        this.runButton.textContent = this.playing ? '暂停' : '播放';
        this.seek.value = 0;
        this.mixer.update(0);
      };
      this.seek.oninput = () => {
        invalidate();
        if (this.playing) this.toggleRun();
        this.runAction.time = this.runAction.getClip().duration * this.seek.valueAsNumber / 1000;
        this.mixer.update(0);
      };
      this.clip.onchange();
    }
    const clock = new THREE.Clock();
    const listeners = {signal:this.loading.signal};
    this.stage.addEventListener('change', invalidate, listeners);
    document.addEventListener('visibilitychange', () => clock.start(), listeners);
    const tick = () => {
      this.animationFrame = requestAnimationFrame(tick);
      const dt = clock.getDelta();
      if (!document.hidden && this.inView) {
        if (this.playing) {
          this.mixer.update(dt);
          this.seek.value = 1000 * this.runAction.time / (this.runAction.getClip().duration || 1);
        }
        controls.update();
        if (!this.playing && !dirty) return;
        dirty = false;
        const depth = camera.isPerspectiveCamera ? controls.getDistance() : 1;
        this.wireView.update(renderer.domElement.height * size * camera.projectionMatrix.elements[5] / (2 * depth));
        if (this.helper?.visible && this.helper.updateBones) {
          this.gltf.scene.updateMatrixWorld(true);
          this.helper.updateBones();
        }
        renderer.render(scene, camera);
      }
    };
    tick();
  }

  updateStats(meshes, target = this.vertices) {
    this.status.textContent = '';
    target.textContent = meshStats(meshes).vertices.toLocaleString() + ' 顶点';
    target.title = 'GLB 顶点数包含 UV 和法线拆点';
    target.hidden = false;
  }

  toggleRun() {
    if (!this.runAction) return;
    this.playing = !this.playing;
    this.runAction.paused = !this.playing;
    this.runButton.textContent = this.playing ? '暂停' : '播放';
  }

  showUV() {
    this.uvCanvas.hidden = false;
    this.uvMeshes = [];
    this.gltf.scene.traverse(node => {
      if (node.isMesh && node.geometry?.attributes.uv) {
        this.uvMeshes.push(node);
      }
    });
    if (!this.uvMeshes.length) {
      this.status.textContent = '该模型没有 UV 坐标，无法显示展开图。';
      return;
    }
    this.uvControls.hidden = this.uvMeshes.length < 2;
    this.uvMeshes.forEach((mesh, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = mesh.name || `网格 ${index + 1}`;
      this.uvSelect.append(option);
    });
    this.drawUV();
  }

  drawUV() {
    const canvas = this.uvCanvas;
    const context = canvas.getContext('2d');
    if (!context) {
      this.status.textContent = '当前浏览器无法绘制 UV 画布。';
      return;
    }
    const width = canvas.width;
    const height = canvas.height;
    context.clearRect(0, 0, width, height);
    context.fillStyle = '#171e18';
    context.fillRect(0, 0, width, height);
    const boxSize = Math.min(width - 40, height - 40);
    const x = (width - boxSize) / 2;
    const y = (height - boxSize) / 2;
    context.fillStyle = '#263127';
    context.fillRect(x, y, boxSize, boxSize);
    const mesh = this.uvMeshes[Number(this.uvSelect.value) || 0];
    if (!mesh) return;
    const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const image = material?.map?.image;
    if (image) {
      try { context.drawImage(image, x, y, boxSize, boxSize); } catch { /* unsupported image source */ }
    }
    const uv = mesh.geometry.getAttribute('uv');
    const index = mesh.geometry.index;
    const count = index ? index.count : uv.count;
    const max = Math.min(count - (count % 3), 300000);
    context.save();
    context.beginPath();
    context.rect(x, y, boxSize, boxSize);
    context.clip();
    context.strokeStyle = '#d6f59b';
    context.lineWidth = 1;
    for (let i = 0; i < max; i += 3) {
      context.beginPath();
      for (let j = 0; j < 3; j++) {
        const vertex = index ? index.getX(i + j) : i + j;
        const u = uv.getX(vertex);
        const v = uv.getY(vertex);
        if (!Number.isFinite(u) || !Number.isFinite(v)) continue;
        const px = x + u * boxSize;
        // glTF 2.0 UV origin (0, 0) is the upper-left of the texture.
        const py = y + v * boxSize;
        if (j === 0) context.moveTo(px, py);
        else context.lineTo(px, py);
      }
      context.closePath();
      context.stroke();
    }
    context.restore();
    context.strokeStyle = '#9eb794';
    context.lineWidth = 2;
    context.strokeRect(x, y, boxSize, boxSize);
    this.updateStats([mesh]);
  }
}
