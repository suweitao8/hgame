import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

// 角色白模 3D 实时预览与 1.70m 标准人形对照（直接加载并驱动 Blender 骨骼绑定 GLB 模板与动作表 poses.json）。
// 坐标系：+X 为模型左侧，+Y 向上，+Z 为正前方（朝向默认相机）。
const FRAME_ASPECT = 16 / 9;
const RIGS_BASE = '/models/drama-rigs';
const gltfLoader = new GLTFLoader();
let rigPosesPromise = null;
const rigGltfCache = new Map();

async function ensureRigPoses() {
  if (!rigPosesPromise) {
    rigPosesPromise = fetch(`${RIGS_BASE}/poses.json`).then((r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status} loading drama-rigs/poses.json`);
      return r.json();
    });
  }
  return rigPosesPromise;
}

async function ensureRigScene(rigKey) {
  if (!rigGltfCache.has(rigKey)) {
    rigGltfCache.set(rigKey, gltfLoader.loadAsync(`${RIGS_BASE}/${rigKey}.glb`));
  }
  return rigGltfCache.get(rigKey);
}

const ACTOR_COLORS = {
  blue: 0x2563eb,
  red: 0xdc2626,
  orange: 0xf97316,
  yellow: 0xeab308,
  green: 0x16a34a,
  cyan: 0x22d3ee,
  plum: 0x9333ea,
  rose: 0xec4899,
  coral: 0xf04e37,
  amber: 0xf59e0b,
  teal: 0x06b6d4,
  olive: 0x84cc16,
  purple: 0x7e22ce,
  indigo: 0x4f46e5,
  crimson: 0xbe123c,
  slate: 0x94a3b8,
};

const BUILD_PRESETS = {
  average: { head: 1.00, sh: 1.00, waist: 1.00, hip: 1.00, chestD: 1.00, limb: 1.00 },
  male: { head: 1.00, sh: 1.08, waist: 0.96, hip: 0.96, chestD: 1.06, limb: 1.05 },
  female: { head: 0.96, sh: 0.84, waist: 0.72, hip: 1.08, chestD: 0.88, limb: 0.84 },
  slim: { head: 0.98, sh: 0.88, waist: 0.82, hip: 0.86, chestD: 0.84, limb: 0.84 },
  child: { head: 1.24, sh: 0.82, waist: 0.92, hip: 0.90, chestD: 0.92, limb: 0.88 },
  elder: { head: 1.02, sh: 0.86, waist: 0.90, hip: 0.90, chestD: 0.88, limb: 0.84 },
  broad: { head: 1.05, sh: 1.24, waist: 1.12, hip: 1.10, chestD: 1.24, limb: 1.24 },
};

const TEMPLATE_ASPECTS = {
  fox: [0.865, 1.442],
  quadruped: [0.75, 1.40],
  golem: [0.50, 0.32],
  serpent: [0.786, 1.143],
  hydra: [0.786, 1.143],
  flying: [1.45, 1.10],
};

export const TEMPLATE_POSES = {
  humanoid: [
    ['standing', '站立'],
    ['walking', '行进'],
    ['combat', '戒备迎战'],
    ['crouching', '蹲伏'],
    ['kneeling', '半跪'],
    ['sitting', '坐姿'],
    ['lying', '平躺'],
  ],
  fox: [
    ['standing', '站立'],
    ['prowling', '潜行扑击'],
    ['crouching', '伏低蓄势'],
    ['sitting', '蹲坐'],
    ['lying', '伏卧'],
    ['rearing', '人立咆哮'],
  ],
  quadruped: [
    ['standing', '站立'],
    ['crouching', '伏低'],
    ['sitting', '蹲坐'],
    ['lying', '伏卧'],
    ['rearing', '人立'],
  ],
  golem: [
    ['standing', '站立'],
    ['carrying', '双臂承托'],
    ['crouching', '半蹲蓄力'],
    ['sitting', '沉坐'],
    ['lying', '倒地'],
  ],
  hydra: [
    ['coiled', '盘踞昂首'],
    ['rearing', '高昂威慑'],
    ['striking', '低伏扑咬'],
    ['resting', '盘卧'],
  ],
  serpent: [
    ['coiled', '盘踞昂首'],
    ['rearing', '高昂威慑'],
    ['striking', '低伏扑咬'],
    ['resting', '盘卧'],
  ],
  flying: [
    ['standing', '栖立'],
    ['flying', '展翅'],
    ['crouching', '俯冲蓄势'],
    ['lying', '伏卧'],
  ],
};

export function canonicalTemplate(raw) {
  const key = String(raw || 'humanoid').trim().toLowerCase();
  if (key === 'beast') return 'quadruped';
  if (key === 'puppet') return 'golem';
  if (key === 'python' || key === 'snake') return 'hydra';
  if (key === 'bird' || key === 'dragon') return 'flying';
  return key in TEMPLATE_POSES ? key : 'humanoid';
}

function parseColor(raw) {
  if (typeof raw === 'number') return new THREE.Color(raw);
  if (typeof raw === 'string') {
    const key = raw.trim().toLowerCase();
    if (key in ACTOR_COLORS) return new THREE.Color(ACTOR_COLORS[key]);
    if (/^#[0-9a-f]{6}$/i.test(key)) return new THREE.Color(key);
  }
  if (Array.isArray(raw) && raw.length >= 3) {
    const vals = raw.slice(0, 3).map(Number);
    const scale = Math.max(...vals) > 1 ? 1 / 255 : 1;
    return new THREE.Color(vals[0] * scale, vals[1] * scale, vals[2] * scale);
  }
  return new THREE.Color(ACTOR_COLORS.blue);
}

function makeMaterials(colorRaw) {
  const base = parseColor(colorRaw);
  const face = base.clone().lerp(new THREE.Color(0xeaecef), 0.58);
  const dark = base.clone().multiplyScalar(0.65);
  const opts = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.85, metalness: 0.04, flatShading: true });
  return { body: opts(base), face: opts(face), dark: opts(dark), hair: opts(new THREE.Color(0x222630)), white: opts(new THREE.Color(0xf4f6f9)) };
}

// Blender 局部系 (fwd=+X, left=+Y, up=+Z) -> Three.js (left=+X, up=+Y, fwd=+Z)
const vB = (fwd, left, up) => new THREE.Vector3(left, up, fwd);

function rotateLocalB(vecB, pitchDeg = 0, yawDeg = 0) {
  const p = THREE.MathUtils.degToRad(-pitchDeg);
  const y = THREE.MathUtils.degToRad(yawDeg);
  const cosP = Math.cos(p);
  const sinP = Math.sin(p);
  const x1 = vecB.x * cosP + vecB.z * sinP;
  const y1 = vecB.y;
  const z1 = -vecB.x * sinP + vecB.z * cosP;
  const cosY = Math.cos(y);
  const sinY = Math.sin(y);
  return new THREE.Vector3(
    x1 * cosY - y1 * sinY,
    x1 * sinY + y1 * cosY,
    z1,
  );
}

function twoBoneJoint(pRoot, pTarget, lenU, lenL, bendDir) {
  const diff = pTarget.clone().sub(pRoot);
  let dist = diff.length();
  const d = dist < 1e-5 ? new THREE.Vector3(0, -1, 0) : diff.divideScalar(dist);
  const maxReach = (lenU + lenL) * 0.995;
  const minReach = Math.max(0.05 * (lenU + lenL), Math.abs(lenU - lenL) + 1e-3);
  const clamped = Math.max(minReach, Math.min(maxReach, dist));
  const adjTarget = pRoot.clone().addScaledVector(d, clamped);
  const cosA = Math.max(-1, Math.min(1, (lenU * lenU + clamped * clamped - lenL * lenL) / (2 * lenU * clamped)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  const ortho = bendDir.clone().addScaledVector(d, -bendDir.dot(d));
  if (ortho.lengthSq() < 1e-8) {
    const ref = Math.abs(d.x) < 0.85 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 0, 1);
    ortho.crossVectors(d, ref);
  }
  ortho.normalize();
  const joint = pRoot.clone().addScaledVector(d, lenU * cosA).addScaledVector(ortho, lenU * sinA);
  return [joint, adjTarget];
}

function addLimb(group, p0, p1, r0, r1, mat, segments = 8) {
  const diff = p1.clone().sub(p0);
  const len = Math.max(1e-4, diff.length());
  const geo = new THREE.CylinderGeometry(r1, r0, len, segments);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(p0).addScaledVector(diff, 0.5);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), diff.normalize());
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function addEllipsoid(group, center, radii, mat, detail = 1, quat = null) {
  const geo = new THREE.IcosahedronGeometry(1, detail);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(center);
  mesh.scale.set(radii[0], radii[1], radii[2]);
  if (quat) mesh.quaternion.copy(quat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function addBox(group, center, dims, mat) {
  const geo = new THREE.BoxGeometry(dims[0], dims[1], dims[2]);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(center);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function addRingPrism(group, c0, u0, v0, c1, u1, v1, mat, segments = 8) {
  const positions = [];
  const ring = (c, u, v) => {
    const pts = [];
    for (let i = 0; i < segments; i++) {
      const a = (2 * Math.PI * i) / segments;
      pts.push(c.clone().addScaledVector(u, Math.cos(a)).addScaledVector(v, Math.sin(a)));
    }
    return pts;
  };
  const r0 = ring(c0, u0, v0);
  const r1 = ring(c1, u1, v1);
  const cross0 = new THREE.Vector3().crossVectors(u0, v0);
  const cross1 = new THREE.Vector3().crossVectors(u1, v1);
  const refCross = cross0.lengthSq() >= cross1.lengthSq() ? cross0 : cross1;
  const flip = refCross.dot(c1.clone().sub(c0)) < 0;
  const pushTri = (a, b, c) => {
    positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };
  for (let i = 0; i < segments; i++) {
    const ni = (i + 1) % segments;
    if (flip) {
      pushTri(r0[i], r1[ni], r0[ni]);
      pushTri(r0[i], r1[i], r1[ni]);
    } else {
      pushTri(r0[i], r0[ni], r1[ni]);
      pushTri(r0[i], r1[ni], r1[i]);
    }
  }
  for (let i = 1; i < segments - 1; i++) {
    if (flip) {
      pushTri(r0[0], r0[i], r0[i + 1]);
      pushTri(r1[0], r1[i + 1], r1[i]);
    } else {
      pushTri(r0[0], r0[i + 1], r0[i]);
      pushTri(r1[0], r1[i], r1[i + 1]);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return mesh;
}

function resolveSize(spec, tpl) {
  const h = Number(spec?.height);
  const fallbackH = tpl === 'fox' ? 5.2 : tpl === 'golem' ? 8.8 : tpl === 'hydra' ? 7.0 : tpl === 'serpent' ? 4.5 : tpl === 'flying' ? 3.2 : 1.7;
  const H = Number.isFinite(h) && h >= 0.3 ? h : fallbackH;
  if (Array.isArray(spec?.size) && spec.size.length === 3) {
    const [w, l, sh] = spec.size.map(Number);
    if (w > 0 && l > 0 && sh > 0) {
      const k = Number.isFinite(h) && h >= 0.3 ? h / sh : 1;
      return [w * k, l * k, sh * k];
    }
  }
  const aspect = TEMPLATE_ASPECTS[tpl] || [0.75, 1.25];
  return [aspect[0] * H, aspect[1] * H, H];
}

function buildHumanoid(spec, pose) {
  const group = new THREE.Group();
  const H = Number.isFinite(Number(spec?.height)) && Number(spec.height) >= 0.3 ? Number(spec.height) : 1.7;
  const buildKey = String(spec?.build || (H <= 1.35 ? 'child' : 'average')).toLowerCase();
  const b = BUILD_PRESETS[buildKey] || BUILD_PRESETS.average;
  const mats = makeMaterials(spec?.color || 'blue');

  // 对齐 Unreal Anim58 / Synty Polygon 人形比例：肩关节半宽 ~0.114H、斜方肌领口、髋关节半宽 ~0.056H
  const sw = 0.114 * b.sh * H;
  const cw = 0.104 * b.sh * H;
  const ww = 0.088 * b.waist * H;
  const hw = 0.098 * b.hip * H;
  const cd = 0.082 * b.chestD * H;
  const wd = 0.072 * H;
  const nw = 0.044 * b.limb * H;
  const nd = 0.046 * b.limb * H;
  const hipY = 0.056 * b.hip * H;
  const lean = buildKey === 'elder' ? 0.02 * H : 0;

  let p;
  if (pose === 'sitting') {
    p = {
      pelvisB: vB(0, 0, 0), pelvisT: vB(0, 0, 0.09 * H),
      chestT: vB(0, 0, 0.30 * H), collarT: vB(0, 0, 0.355 * H),
      neckT: vB(0, 0, 0.395 * H), headC: vB(0.01 * H, 0, 0.46 * H),
      shL: vB(0, sw, 0.308 * H), shR: vB(0, -sw, 0.308 * H),
      hipL: vB(0.015 * H, hipY, 0.045 * H), hipR: vB(0.015 * H, -hipY, 0.045 * H),
      kneeL: vB(0.21 * H, hipY * 1.05, 0.045 * H), kneeR: vB(0.21 * H, -hipY * 1.05, 0.045 * H),
      ankL: vB(0.21 * H, hipY, -0.35 * H), ankR: vB(0.21 * H, -hipY, -0.35 * H),
    };
  } else if (pose === 'crouching') {
    p = {
      pelvisB: vB(-0.04 * H, 0, 0.30 * H), pelvisT: vB(-0.01 * H, 0, 0.39 * H),
      chestT: vB(0.06 * H, 0, 0.59 * H), collarT: vB(0.075 * H, 0, 0.64 * H),
      neckT: vB(0.08 * H, 0, 0.68 * H), headC: vB(0.095 * H, 0, 0.745 * H),
      shL: vB(0.055 * H, sw, 0.595 * H), shR: vB(0.055 * H, -sw, 0.595 * H),
      hipL: vB(-0.03 * H, hipY, 0.32 * H), hipR: vB(-0.03 * H, -hipY, 0.32 * H),
      kneeL: vB(0.15 * H, hipY * 1.18, 0.215 * H), kneeR: vB(0.15 * H, -hipY * 1.18, 0.215 * H),
      ankL: vB(0, hipY, 0.04 * H), ankR: vB(0, -hipY, 0.04 * H),
    };
  } else {
    p = {
      pelvisB: vB(0, 0, 0.47 * H), pelvisT: vB(0, 0, 0.56 * H),
      chestT: vB(lean, 0, 0.765 * H), collarT: vB(lean * 1.15, 0, 0.818 * H),
      neckT: vB(lean * 1.2, 0, 0.858 * H), headC: vB(lean * 1.25 + 0.008 * H, 0, 0.922 * H),
      shL: vB(lean, sw, 0.775 * H), shR: vB(lean, -sw, 0.775 * H),
      hipL: vB(0, hipY, 0.49 * H), hipR: vB(0, -hipY, 0.49 * H),
      kneeL: vB(0.015 * H, hipY, 0.275 * H), kneeR: vB(0.015 * H, -hipY, 0.275 * H),
      ankL: vB(0, hipY, 0.045 * H), ankR: vB(0, -hipY, 0.045 * H),
    };
  }

  const isLying = pose === 'lying';
  const X = (pt) => (isLying ? new THREE.Vector3(pt.x, pt.z + 0.095 * H, pt.y) : pt);
  const V = (x, y, z) => (isLying ? new THREE.Vector3(x, z, y) : new THREE.Vector3(x, y, z));

  addRingPrism(group, X(p.pelvisB), V(hw, 0, 0), V(0, 0, wd), X(p.pelvisT), V(ww, 0, 0), V(0, 0, wd * 0.94), mats.dark);
  addRingPrism(group, X(p.pelvisT), V(ww, 0, 0), V(0, 0, wd * 0.94), X(p.chestT), V(cw, 0, 0), V(0, 0, cd), mats.body);
  addRingPrism(group, X(p.chestT), V(cw, 0, 0), V(0, 0, cd), X(p.collarT), V(nw, 0, 0), V(0, 0, nd), mats.body);
  addLimb(group, X(p.collarT), X(p.neckT), 0.033 * b.limb * H, 0.029 * b.limb * H, mats.body);

  const hc = X(p.headC);
  const hr = isLying
    ? [0.055 * b.head * H, 0.062 * b.head * H, 0.074 * b.head * H]
    : [0.055 * b.head * H, 0.074 * b.head * H, 0.062 * b.head * H];
  addEllipsoid(group, hc, hr, mats.body, 1);
  // 面部朝向标识片
  const facePos = hc.clone().add(isLying ? new THREE.Vector3(0, hr[1] * 0.65, 0) : new THREE.Vector3(0, 0, hr[2] * 0.65));
  addEllipsoid(group, facePos, isLying ? [hr[0] * 0.6, 0.012 * H, hr[2] * 0.55] : [hr[0] * 0.6, hr[1] * 0.55, 0.012 * H], mats.face, 1);

  for (const [sh, side] of [[p.shL, 1], [p.shR, -1]]) {
    const elb = sh.clone().add(vB(-0.015 * H, side * 0.022 * H, -0.155 * H));
    const hand = elb.clone().add(vB(0.045 * H, -side * 0.006 * H, -0.155 * H));
    addEllipsoid(group, X(sh), [0.032 * b.limb * H, 0.032 * b.limb * H, 0.032 * b.limb * H], mats.body, 1);
    addLimb(group, X(sh), X(elb), 0.029 * b.limb * H, 0.025 * b.limb * H, mats.body);
    addEllipsoid(group, X(elb), [0.025 * b.limb * H, 0.025 * b.limb * H, 0.025 * b.limb * H], mats.dark, 1);
    addLimb(group, X(elb), X(hand), 0.024 * b.limb * H, 0.019 * b.limb * H, mats.body);
    addEllipsoid(group, X(hand), isLying ? [0.014 * b.limb * H, 0.024 * b.limb * H, 0.036 * b.limb * H] : [0.014 * b.limb * H, 0.036 * b.limb * H, 0.024 * b.limb * H], mats.face, 1);
  }

  for (const [hp, kn, ak] of [[p.hipL, p.kneeL, p.ankL], [p.hipR, p.kneeR, p.ankR]]) {
    addLimb(group, X(hp), X(kn), 0.046 * b.limb * H, 0.035 * b.limb * H, mats.dark);
    addEllipsoid(group, X(kn), [0.034 * b.limb * H, 0.034 * b.limb * H, 0.034 * b.limb * H], mats.dark, 1);
    addLimb(group, X(kn), X(ak), 0.034 * b.limb * H, 0.024 * b.limb * H, mats.dark);
    addLimb(group, X(ak.clone().add(vB(-0.02 * H, 0, -0.022 * H))), X(ak.clone().add(vB(0.075 * H, 0, -0.022 * H))),
      0.026 * b.limb * H, 0.021 * b.limb * H, mats.dark, 6);
  }
  return group;
}

function buildQuadruped(spec, pose, isFox) {
  const group = new THREE.Group();
  const [w, l, h] = resolveSize(spec, isFox ? 'fox' : 'quadruped');
  const mats = makeMaterials(spec?.color || (isFox ? 'coral' : 'blue'));
  const tails = Math.max(1, Math.min(9, Number(spec?.tails ?? (isFox ? 3 : 1)) || 1));

  const rumpWaistLen = 0.20 * l;
  const waistChestLen = 0.22 * l;
  const neckLen = 0.28 * h;
  const legULen = 0.22 * h;
  const legLLen = 0.21 * h;
  const earLen = (isFox ? 0.18 : 0.13) * h;

  let waistB;
  let spinePitch = 6;
  let neckPitch = 42;
  let tailElev = 48;
  if (pose === 'crouching' || pose === 'prowling') {
    waistB = new THREE.Vector3(0, 0, 0.27 * h);
    spinePitch = -6;
    neckPitch = 16;
    tailElev = 14;
  } else if (pose === 'sitting') {
    waistB = new THREE.Vector3(-0.05 * l, 0, 0.28 * h);
    spinePitch = 40;
    neckPitch = 52;
    tailElev = 32;
  } else if (pose === 'lying') {
    waistB = new THREE.Vector3(0, 0, 0.14 * h);
    spinePitch = 0;
    neckPitch = 18;
    tailElev = 8;
  } else if (pose === 'rearing') {
    waistB = new THREE.Vector3(-0.04 * l, 0, 0.44 * h);
    spinePitch = 52;
    neckPitch = 58;
    tailElev = 22;
  } else {
    waistB = new THREE.Vector3(0, 0, 0.44 * h);
  }

  const spineFwdB = rotateLocalB(new THREE.Vector3(1, 0, 0), spinePitch);
  const spineUpB = rotateLocalB(new THREE.Vector3(0, 0, 1), spinePitch);
  const hipB = waistB.clone().addScaledVector(spineFwdB, -rumpWaistLen);
  hipB.z = Math.max(0.12 * h, hipB.z);
  const chestB = waistB.clone().addScaledVector(spineFwdB, waistChestLen);

  const toT = (b) => vB(b.x, b.y, b.z);
  const hipC = toT(hipB);
  const waistC = toT(waistB);
  const chestC = toT(chestB);
  const spineUp = toT(spineUpB);

  addRingPrism(group, hipC, new THREE.Vector3(0.18 * w, 0, 0), spineUp.clone().multiplyScalar(0.10 * h),
    waistC, new THREE.Vector3(0.14 * w, 0, 0), spineUp.clone().multiplyScalar(0.09 * h), mats.dark);
  addRingPrism(group, waistC, new THREE.Vector3(0.14 * w, 0, 0), spineUp.clone().multiplyScalar(0.09 * h),
    chestC, new THREE.Vector3(0.21 * w, 0, 0), spineUp.clone().multiplyScalar(0.135 * h), mats.body);

  if (isFox) {
    const ruffC = toT(chestB.clone().addScaledVector(spineFwdB, 0.05 * l));
    addEllipsoid(group, ruffC, [0.22 * w, 0.13 * h, 0.10 * l], mats.face, 1);
  }

  const neckBaseB = chestB.clone().addScaledVector(spineFwdB, 0.04 * l).addScaledVector(spineUpB, 0.04 * h);
  const neckTopB = neckBaseB.clone().addScaledVector(rotateLocalB(new THREE.Vector3(1, 0, 0), neckPitch), neckLen);
  const headCB = neckTopB.clone().add(new THREE.Vector3(0.04 * l, 0, 0.03 * h));
  const snoutB = headCB.clone().add(new THREE.Vector3((isFox ? 0.16 : 0.12) * l, 0, -0.03 * h));
  addLimb(group, toT(neckBaseB), toT(neckTopB), 0.115 * w, 0.085 * w, mats.body);
  addEllipsoid(group, toT(headCB), [0.12 * w, 0.095 * h, 0.105 * l], mats.body, 1);
  addLimb(group, toT(headCB.clone().add(new THREE.Vector3(0.04 * l, 0, -0.01 * h))), toT(snoutB), 0.072 * w, 0.024 * w, mats.face, 6);

  for (const sy of [1, -1]) {
    if (isFox) {
      addEllipsoid(group, toT(headCB.clone().add(new THREE.Vector3(-0.01 * l, sy * 0.095 * w, -0.015 * h))),
        [0.055 * w, 0.05 * h, 0.055 * l], mats.face, 1);
    }
    const earB = headCB.clone().add(new THREE.Vector3(-0.01 * l, sy * 0.065 * w, 0.06 * h));
    const earT = earB.clone().add(new THREE.Vector3(-0.01 * l, sy * 0.035 * w, earLen));
    addLimb(group, toT(earB), toT(earT), 0.048 * w, 0.008 * w, mats.dark, 4);
  }

  for (const sy of [0.155 * w, -0.155 * w]) {
    const shB = chestB.clone().add(new THREE.Vector3(0, sy, -0.04 * h));
    const hpB = hipB.clone().add(new THREE.Vector3(0, sy, -0.02 * h));
    let pawFB;
    let pawBB;
    if (pose === 'sitting') {
      pawFB = new THREE.Vector3(shB.x + 0.06 * l, sy, 0.02 * h);
      pawBB = new THREE.Vector3(hpB.x + 0.12 * l, sy * 1.15, 0.02 * h);
    } else if (pose === 'lying') {
      pawFB = new THREE.Vector3(shB.x + 0.25 * l, sy * 0.85, 0.03 * h);
      pawBB = new THREE.Vector3(hpB.x + 0.06 * l, sy * 1.25, 0.02 * h);
    } else if (pose === 'rearing') {
      pawFB = shB.clone().add(new THREE.Vector3(0.18 * l, 0, -0.12 * h));
      pawBB = new THREE.Vector3(hpB.x - 0.04 * l, sy, 0.02 * h);
    } else {
      const spread = (pose === 'crouching' || pose === 'prowling') ? 0.05 * l : 0.02 * l;
      pawFB = new THREE.Vector3(shB.x + spread, sy, 0.02 * h);
      pawBB = new THREE.Vector3(hpB.x - spread, sy, 0.02 * h);
    }
    const fBend = pose === 'lying'
      ? new THREE.Vector3(sy > 0 ? 1 : -1, 0.15, -0.25)
      : new THREE.Vector3(0, -0.2, -1);
    const [elb, pawF] = twoBoneJoint(toT(shB), toT(pawFB), legULen, legLLen, fBend);
    const [kn, pawB] = twoBoneJoint(toT(hpB), toT(pawBB), legULen, legLLen, new THREE.Vector3(0, -0.2, 1));
    addLimb(group, toT(shB), elb, 0.058 * w, 0.044 * w, mats.body);
    addLimb(group, elb, pawF, 0.042 * w, 0.034 * w, mats.dark);
    addEllipsoid(group, pawF, [0.045 * w, 0.022 * h, 0.045 * l], mats.dark, 1);
    addLimb(group, toT(hpB), kn, 0.066 * w, 0.048 * w, mats.dark);
    addLimb(group, kn, pawB, 0.046 * w, 0.035 * w, mats.dark);
    addEllipsoid(group, pawB, [0.048 * w, 0.022 * h, 0.045 * l], mats.dark, 1);
  }

  const fanSpread = tails <= 3 ? 32 : 22;
  const tailRootB = hipB.clone().addScaledVector(spineFwdB, -0.04 * l).addScaledVector(spineUpB, 0.04 * h);
  const segs = [0.14 * l, 0.22 * l, 0.20 * l, 0.16 * l];
  for (let k = 0; k < tails; k++) {
    const yaw = (k - (tails - 1) / 2) * fanSpread;
    const dirs = [
      rotateLocalB(new THREE.Vector3(-1, 0, 0), -tailElev * 0.45, yaw * 0.7),
      rotateLocalB(new THREE.Vector3(-1, 0, 0), -tailElev * 1.05, yaw),
      rotateLocalB(new THREE.Vector3(-1, 0, 0), -tailElev * 0.65, yaw * 1.1),
      rotateLocalB(new THREE.Vector3(-1, 0, 0), -tailElev * 0.15, yaw * 1.15),
    ];
    const pts = [tailRootB];
    for (let i = 0; i < 4; i++) pts.push(pts[i].clone().addScaledVector(dirs[i], segs[i]));
    addLimb(group, toT(pts[0]), toT(pts[1]), 0.055 * w, 0.105 * w, mats.body);
    addLimb(group, toT(pts[1]), toT(pts[2]), 0.105 * w, 0.125 * w, mats.body);
    addLimb(group, toT(pts[2]), toT(pts[3]), 0.125 * w, 0.095 * w, mats.face);
    addLimb(group, toT(pts[3]), toT(pts[4]), 0.095 * w, 0.022 * w, mats.face);
  }
  return group;
}

function buildGolem(spec, pose) {
  const group = new THREE.Group();
  const [w, l, h] = resolveSize(spec, 'golem');
  const mats = makeMaterials(spec?.color || 'olive');

  const sw = 0.34 * w;
  const ww = 0.21 * w;
  const hw = 0.25 * w;
  const chestD = 0.42 * l;
  const waistD = 0.28 * l;
  const thighLen = 0.20 * h;
  const shinLen = 0.19 * h;
  const uarmLen = 0.33 * h;
  const larmLen = 0.36 * h;
  const hipY = 0.16 * w;

  const isCarry = pose === 'carrying';
  const pMode = isCarry ? 'standing' : pose;
  let g;
  if (pMode === 'sitting') {
    g = {
      pelvisB: vB(0, 0, 0), pelvisT: vB(0, 0, 0.12 * h), chestB: vB(0, 0, 0.18 * h), chestT: vB(0.03 * l, 0, 0.50 * h),
      headC: vB(0.05 * l, 0, 0.57 * h), shL: vB(0.03 * l, sw, 0.46 * h), shR: vB(0.03 * l, -sw, 0.46 * h),
      hipL: vB(0.04 * l, hipY, 0.07 * h), hipR: vB(0.04 * l, -hipY, 0.07 * h),
      footL: vB(0.25 * h, hipY, -0.22 * h), footR: vB(0.25 * h, -hipY, -0.22 * h),
    };
  } else if (pMode === 'crouching') {
    g = {
      pelvisB: vB(-0.06 * l, 0, 0.22 * h), pelvisT: vB(-0.02 * l, 0, 0.34 * h), chestB: vB(0, 0, 0.38 * h), chestT: vB(0.12 * l, 0, 0.67 * h),
      headC: vB(0.16 * l, 0, 0.74 * h), shL: vB(0.11 * l, sw, 0.63 * h), shR: vB(0.11 * l, -sw, 0.63 * h),
      hipL: vB(-0.05 * l, hipY, 0.25 * h), hipR: vB(-0.05 * l, -hipY, 0.25 * h),
      footL: vB(0.03 * l, hipY, 0.03 * h), footR: vB(0.03 * l, -hipY, 0.03 * h),
    };
  } else {
    g = {
      pelvisB: vB(0, 0, 0.36 * h), pelvisT: vB(0, 0, 0.48 * h), chestB: vB(0, 0, 0.53 * h), chestT: vB(0.03 * l, 0, 0.85 * h),
      headC: vB(0.05 * l, 0, 0.92 * h), shL: vB(0.02 * l, sw, 0.80 * h), shR: vB(0.02 * l, -sw, 0.80 * h),
      hipL: vB(0, hipY, 0.39 * h), hipR: vB(0, -hipY, 0.39 * h),
      footL: vB(0, hipY, 0.03 * h), footR: vB(0, -hipY, 0.03 * h),
    };
  }

  const isLying = pMode === 'lying';
  const lieLift = Math.max(0.16 * w, 0.43 * l);
  const X = (pt) => (isLying ? new THREE.Vector3(pt.x, pt.z + lieLift, pt.y) : pt);
  const V = (x, y, z) => (isLying ? new THREE.Vector3(x, z, y) : new THREE.Vector3(x, y, z));

  addRingPrism(group, X(g.pelvisB), V(hw, 0, 0), V(0, 0, waistD * 1.05), X(g.pelvisT), V(ww, 0, 0), V(0, 0, waistD), mats.dark, 6);
  addRingPrism(group, X(g.pelvisT), V(ww * 0.78, 0, 0), V(0, 0, waistD * 0.78), X(g.chestB), V(ww * 0.86, 0, 0), V(0, 0, waistD * 0.85), mats.dark, 6);
  addRingPrism(group, X(g.chestB), V(ww * 1.05, 0, 0), V(0, 0, waistD), X(g.chestT), V(sw, 0, 0), V(0, 0, chestD), mats.body, 6);

  const coreBase = g.chestB.clone().lerp(g.chestT, 0.55).add(vB(chestD * 0.88, 0, 0));
  const coreFront = coreBase.clone().add(vB(0.06 * l, 0, 0));
  addLimb(group, X(coreBase), X(coreFront), 0.11 * h, 0.105 * h, mats.dark, 12);
  addLimb(group, X(coreFront), X(coreFront.clone().add(vB(0.025 * l, 0, 0))), 0.08 * h, 0.075 * h, mats.face, 12);

  addLimb(group, X(g.chestT), X(g.headC.clone().add(vB(0, 0, -0.05 * h))), 0.09 * w, 0.08 * w, mats.dark, 6);
  addBox(group, X(g.headC), isLying ? [0.17 * w, 0.18 * l, 0.135 * h] : [0.17 * w, 0.135 * h, 0.18 * l], mats.body);
  addBox(group, X(g.headC.clone().add(vB(0.09 * l, 0, 0))), isLying ? [0.15 * w, 0.04 * l, 0.115 * h] : [0.15 * w, 0.115 * h, 0.04 * l], mats.face);
  addBox(group, X(g.headC.clone().add(vB(0.08 * l, 0, 0.06 * h))), isLying ? [0.18 * w, 0.08 * l, 0.03 * h] : [0.18 * w, 0.03 * h, 0.08 * l], mats.dark);

  for (const [sh, sy] of [[g.shL, 1], [g.shR, -1]]) {
    addBox(group, X(sh.clone().add(vB(0, sy * 0.05 * w, 0.05 * h))), isLying ? [0.22 * w, 0.36 * l, 0.14 * h] : [0.22 * w, 0.14 * h, 0.36 * l], mats.dark);
    const hd = isCarry
      ? sh.clone().add(vB(0.46 * h, -sy * 0.05 * w, -0.18 * h))
      : sh.clone().add(vB(0.06 * h, sy * 0.05 * w, -0.66 * h));
    const [elb, hdAdj] = twoBoneJoint(X(sh), X(hd), uarmLen, larmLen, V(0, 0, -1));
    addLimb(group, X(sh.clone().add(vB(0, -0.04 * w, 0))), X(sh.clone().add(vB(0, 0.04 * w, 0))), 0.075 * w, 0.075 * w, mats.dark, 10);
    addLimb(group, X(sh), elb, 0.082 * w, 0.072 * w, mats.body, 6);
    addLimb(group, elb.clone().add(V(-0.04 * w, 0, 0)), elb.clone().add(V(0.04 * w, 0, 0)), 0.072 * w, 0.072 * w, mats.dark, 10);
    addLimb(group, elb, hdAdj, 0.078 * w, 0.088 * w, mats.body, 6);
    addBox(group, hdAdj, isLying ? [0.16 * w, 0.14 * l, 0.11 * h] : [0.16 * w, 0.11 * h, 0.14 * l], mats.dark);
  }

  for (const [hp, ft] of [[g.hipL, g.footL], [g.hipR, g.footR]]) {
    const [kn, ftAdj] = twoBoneJoint(X(hp), X(ft), thighLen, shinLen, V(0, 0, 1));
    addLimb(group, X(hp), kn, 0.115 * w, 0.098 * w, mats.body, 6);
    addLimb(group, kn.clone().add(V(-0.05 * w, 0, 0)), kn.clone().add(V(0.05 * w, 0, 0)), 0.095 * w, 0.095 * w, mats.dark, 10);
    addLimb(group, kn, ftAdj, 0.102 * w, 0.092 * w, mats.dark, 6);
    addBox(group, ftAdj.clone().add(V(0, -0.015 * h, 0.04 * l)), isLying ? [0.17 * w, 0.24 * l, 0.055 * h] : [0.17 * w, 0.055 * h, 0.24 * l], mats.dark);
  }
  return group;
}

function buildSerpent(spec, pose, isHydra) {
  const group = new THREE.Group();
  const [w, l, h] = resolveSize(spec, isHydra ? 'hydra' : 'serpent');
  const mats = makeMaterials(spec?.color || 'coral');
  const heads = Math.max(1, Math.min(4, Number(spec?.heads ?? (isHydra ? 2 : 1)) || 1));

  const rx = 0.36 * l;
  const ry = 0.38 * w;
  const tubeR = Math.max(0.08 * Math.min(w, l), 0.072 * h);
  const steps = 20;

  let cfg = { coilScale: 1.0, coilLift: 0.25 * h, z1: 0.48 * h, z2: 0.65 * h, headZ: 0.84 * h, fwd: 0.12 * l };
  if (pose === 'rearing') cfg = { coilScale: 0.85, coilLift: 0.28 * h, z1: 0.56 * h, z2: 0.78 * h, headZ: 0.96 * h, fwd: 0.14 * l };
  else if (pose === 'striking' || pose === 'crouching') cfg = { coilScale: 1.05, coilLift: 0.15 * h, z1: 0.34 * h, z2: 0.44 * h, headZ: 0.52 * h, fwd: 0.32 * l };
  else if (pose === 'resting' || pose === 'lying') cfg = { coilScale: 1.12, coilLift: 0.12 * h, z1: 0.22 * h, z2: 0.28 * h, headZ: 0.30 * h, fwd: 0.16 * l };

  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const ang = t * 1.75 * 2 * Math.PI + Math.PI;
    const rs = cfg.coilScale * (1 - 0.35 * t);
    pts.push(vB(Math.cos(ang) * rx * rs, Math.sin(ang) * ry * rs, tubeR + t * cfg.coilLift));
  }
  for (let i = 0; i < steps; i++) {
    const r0 = tubeR * (1 - 0.16 * (i / steps));
    const r1 = tubeR * (1 - 0.16 * ((i + 1) / steps));
    addLimb(group, pts[i], pts[i + 1], r0, r1, i % 2 === 0 ? mats.body : mats.dark);
  }

  const n1 = vB(-0.06 * l, 0, cfg.z1);
  const n2 = vB(0.04 * l, 0, cfg.z2);
  addLimb(group, pts[steps], n1, tubeR * 0.88, tubeR * 0.80, mats.body);
  addLimb(group, n1, n2, tubeR * 0.80, tubeR * 0.74, mats.body);

  for (let k = 0; k < heads; k++) {
    const offY = heads === 1 ? 0 : (k - (heads - 1) / 2) * 0.38 * w;
    const yawK = heads === 1 ? 0 : (k - (heads - 1) / 2) * 18;
    const fwdB = rotateLocalB(new THREE.Vector3(1, 0, 0), 0, yawK);
    const sideB = new THREE.Vector3(-fwdB.y, fwdB.x, 0);
    const neckTop = new THREE.Vector3(0.04 * l + cfg.fwd * 0.45, offY, cfg.headZ - 0.03 * h);
    const headBack = neckTop.clone().addScaledVector(fwdB, 0.02 * l).add(new THREE.Vector3(0, 0, 0.03 * h));
    const headMid = headBack.clone().addScaledVector(fwdB, 0.13 * l).add(new THREE.Vector3(0, 0, 0.01 * h));
    const headTip = headBack.clone().addScaledVector(fwdB, 0.29 * l).add(new THREE.Vector3(0, 0, -0.03 * h));
    const toT = (b) => vB(b.x, b.y, b.z);
    addLimb(group, n2, toT(neckTop), tubeR * 0.68, tubeR * 0.54, mats.body);
    addRingPrism(group, toT(headBack), toT(sideB).multiplyScalar(0.115 * w), new THREE.Vector3(0, 0.062 * h, 0),
      toT(headMid), toT(sideB).multiplyScalar(0.145 * w), new THREE.Vector3(0, 0.072 * h, 0), mats.dark, 6);
    addRingPrism(group, toT(headMid), toT(sideB).multiplyScalar(0.145 * w), new THREE.Vector3(0, 0.072 * h, 0),
      toT(headTip), toT(sideB).multiplyScalar(0.040 * w), new THREE.Vector3(0, 0.028 * h, 0), mats.face, 6);
    const tBase = headTip.clone().add(new THREE.Vector3(0, 0, -0.015 * h));
    const tMid = tBase.clone().addScaledVector(fwdB, 0.08 * l);
    addLimb(group, toT(tBase), toT(tMid), 0.016 * w, 0.010 * w, mats.face, 4);
    for (const fs of [-1, 1]) {
      addLimb(group, toT(tMid), toT(tMid.clone().addScaledVector(fwdB, 0.045 * l).addScaledVector(sideB, fs * 0.035 * w)), 0.009 * w, 0.004 * w, mats.face, 4);
    }
  }
  return group;
}

function buildFlying(spec, pose) {
  const group = new THREE.Group();
  const [w, l, h] = resolveSize(spec, 'flying');
  const mats = makeMaterials(spec?.color || 'teal');
  const fold = pose === 'flying' ? 1.0 : 0.42;
  const bz = pose === 'lying' ? 0.22 * h : pose === 'crouching' ? 0.38 * h : 0.50 * h;
  const lift = pose === 'flying' ? 0.22 * h : 0.05 * h;

  const tailC = vB(-0.32 * l, 0, bz - 0.05 * h);
  const midC = vB(0, 0, bz);
  const headC = vB(0.30 * l, 0, bz + 0.08 * h);
  const beak = vB(0.45 * l, 0, bz + 0.04 * h);
  addRingPrism(group, tailC, new THREE.Vector3(0.06 * w, 0, 0), new THREE.Vector3(0, 0.05 * h, 0),
    midC, new THREE.Vector3(0.12 * w, 0, 0), new THREE.Vector3(0, 0.12 * h, 0), mats.dark);
  addRingPrism(group, midC, new THREE.Vector3(0.12 * w, 0, 0), new THREE.Vector3(0, 0.12 * h, 0),
    headC, new THREE.Vector3(0.07 * w, 0, 0), new THREE.Vector3(0, 0.08 * h, 0), mats.body);
  addLimb(group, headC, beak, 0.045 * w, 0.012 * w, mats.face, 6);

  for (const sy of [1, -1]) {
    const w0 = vB(0.04 * l, sy * 0.10 * w, bz + 0.05 * h);
    const w1 = vB(0, sy * 0.30 * w * fold, bz + 0.05 * h + lift);
    const w2 = vB(-0.14 * l, sy * 0.48 * w * fold, bz + 0.02 * h + lift * 0.6);
    addRingPrism(group, w0, new THREE.Vector3(0, 0, 0.10 * l), new THREE.Vector3(0, 0.03 * h, 0),
      w1, new THREE.Vector3(0, 0, 0.08 * l), new THREE.Vector3(0, 0.025 * h, 0), mats.body, 4);
    addRingPrism(group, w1, new THREE.Vector3(0, 0, 0.08 * l), new THREE.Vector3(0, 0.025 * h, 0),
      w2, new THREE.Vector3(0, 0, 0.04 * l), new THREE.Vector3(0, 0.015 * h, 0), mats.dark, 4);
  }
  return group;
}

function applyNodeEulerDeg(root, nodeName, degs) {
  const n = root.getObjectByName(nodeName);
  if (!n || !Array.isArray(degs)) return;
  n.rotation.order = 'XYZ';
  n.rotation.x += THREE.MathUtils.degToRad(Number(degs[0]) || 0);
  n.rotation.y += THREE.MathUtils.degToRad(Number(degs[1]) || 0);
  n.rotation.z += THREE.MathUtils.degToRad(Number(degs[2]) || 0);
}

function inferHumanStyle(spec, buildKey) {
  const variants = Array.isArray(spec?.variants) ? spec.variants : [];
  const text = [spec?.name, spec?.role, spec?.origin, spec?.description, ...variants.map((v) => v?.prompt || '')].filter(Boolean).join(' ');
  let hair = String(spec?.hair || '').trim().toLowerCase();
  if (!hair) {
    if (buildKey === 'female' || /长发|披肩|秀发|少女|仙子|夫人|女性|女子|女修/.test(text)) hair = 'long';
    else if (buildKey === 'child' || /短发|寸头|现代|平头|西装|夹克|孩童|少年/.test(text)) hair = 'short';
    else hair = 'bun';
  }
  let outfit = String(spec?.outfit || '').trim().toLowerCase();
  if (!outfit) {
    outfit = /西装|夹克|长裤|现代|便装|军绿|耐磨长裤/.test(text) ? 'pants' : 'robe';
  }
  const beard = spec?.beard != null
    ? Boolean(spec.beard)
    : (buildKey === 'elder' || /胡须|长须|白须|老者|老人/.test(text));
  return { hair, outfit, beard };
}

function applyRigBodyScaleThree(tpl, spec, clone, posesSpec) {
  const scaleMeshes = (prefix, sx, sy, sz) => {
    clone.traverse((o) => {
      if (o.isMesh && o.name.startsWith(prefix)) o.scale.set(sx, sy, sz);
    });
  };
  const hideMeshes = (...prefixes) => {
    clone.traverse((o) => {
      if (o.isMesh && prefixes.some((p) => o.name.startsWith(p))) o.visible = false;
    });
  };
  const shiftNodeX = (name, dx) => {
    const n = clone.getObjectByName(name);
    if (n) n.position.x += dx;
  };
  const H = Number.isFinite(Number(spec?.height)) && Number(spec.height) >= 0.3
    ? Number(spec.height)
    : (posesSpec?.defaultHeight || 1.7);

  if (tpl === 'humanoid') {
    const buildKey = String(spec?.build || (H <= 1.35 ? 'child' : 'average')).toLowerCase();
    const b = BUILD_PRESETS[buildKey] || BUILD_PRESETS.average;
    const { hair, outfit, beard } = inferHumanStyle(spec, buildKey);
    if (hair !== 'short') hideMeshes('Mesh_hair_short');
    if (hair !== 'bun') hideMeshes('Mesh_hair_bun', 'Mesh_hair_pin');
    if (hair !== 'long') hideMeshes('Mesh_hair_long', 'Mesh_hair_side_');
    if (!beard) hideMeshes('Mesh_beard');
    if (buildKey !== 'female') hideMeshes('Mesh_bust');
    if (outfit === 'pants') hideMeshes('Mesh_robe_');

    scaleMeshes('Mesh_pelvis', b.hip, 1, 1);
    scaleMeshes('Mesh_belt', b.waist, 1, b.chestD);
    scaleMeshes('Mesh_buckle', b.waist, 1, b.chestD);
    scaleMeshes('Mesh_waist', b.waist, 1, b.chestD);
    scaleMeshes('Mesh_torso', b.sh, 1, b.chestD);
    scaleMeshes('Mesh_bust', b.sh, 1, b.chestD);
    scaleMeshes('Mesh_back_panel', b.sh, 1, b.chestD);
    scaleMeshes('Mesh_placket', b.sh, 1, b.chestD);
    scaleMeshes('Mesh_collar', (b.sh + b.limb) * 0.5, 1, b.chestD);
    scaleMeshes('Mesh_lapel', (b.sh + b.waist) * 0.5, 1, b.chestD);
    scaleMeshes('Mesh_neck', b.limb, 1, b.limb);
    scaleMeshes('Mesh_robe_back', b.hip, 1, 1);
    for (const p of ['Mesh_head', 'Mesh_nose', 'Mesh_brow', 'Mesh_eye_', 'Mesh_ear_', 'Mesh_hair_', 'Mesh_beard']) {
      scaleMeshes(p, b.head, b.head, b.head);
    }
    for (const p of ['Mesh_uarm_', 'Mesh_larm_', 'Mesh_thigh_', 'Mesh_calf_', 'Mesh_boot_', 'Mesh_robe_l', 'Mesh_robe_r']) {
      scaleMeshes(p, b.limb, 1, b.limb);
    }
    for (const p of ['Mesh_sh_', 'Mesh_elb_', 'Mesh_cuff_', 'Mesh_hand_', 'Mesh_thumb_', 'Mesh_knee_', 'Mesh_foot_']) {
      scaleMeshes(p, b.limb, b.limb, b.limb);
    }
    for (const [s, sx] of [['l', 1], ['r', -1]]) {
      shiftNodeX(`clavicle_${s}`, sx * 0.042 * (b.sh - 1));
      shiftNodeX(`upperarm_${s}`, sx * (0.122 - 0.042) * (b.sh - 1));
      shiftNodeX(`thigh_${s}`, sx * 0.058 * (b.hip - 1));
    }
    if (buildKey === 'elder') {
      applyNodeEulerDeg(clone, 'spine_01', [4, 0, 0]);
      applyNodeEulerDeg(clone, 'spine_02', [5, 0, 0]);
      applyNodeEulerDeg(clone, 'neck_01', [-6, 0, 0]);
    }
  } else {
    const [w, l, h] = resolveSize(spec, tpl);
    const ref = TEMPLATE_ASPECTS[tpl] || [0.8, 1.0];
    const rw = Math.max(0.35, Math.min(2.8, (w / h) / ref[0]));
    const rl = Math.max(0.35, Math.min(2.8, (l / h) / ref[1]));
    if (tpl === 'fox' || tpl === 'quadruped') {
      const isFox = tpl === 'fox';
      const tails = Math.max(1, Math.min(9, Number(spec?.tails ?? (isFox ? 3 : 1)) || 1));
      clone.traverse((o) => {
        if (!o.isMesh) return;
        if (!isFox && (o.name === 'Mesh_fox_ruff' || o.name.startsWith('Mesh_fox_cheek_'))) o.visible = false;
        if (o.name.startsWith('Mesh_tail_')) {
          const k = Number(o.name.split('_')[2]);
          if (k >= tails) o.visible = false;
        }
      });
      if (!isFox) scaleMeshes('Mesh_ear_', 0.9, 0.72, 0.9);
      for (const p of ['Mesh_waist', 'Mesh_rump', 'Mesh_chest', 'Mesh_fox_ruff']) scaleMeshes(p, rw, 1, rl);
      const spread = tails <= 3 ? 30 : 20;
      for (let k = 0; k < tails; k++) {
        applyNodeEulerDeg(clone, `tail_${k}_0`, [0, (k - (tails - 1) / 2) * spread, 0]);
      }
    } else if (tpl === 'golem') {
      for (const p of ['Mesh_pelvis', 'Mesh_waist', 'Mesh_torso', 'Mesh_pauldron_']) scaleMeshes(p, rw, 1, rl);
      for (const [s, sx] of [['l', 1], ['r', -1]]) shiftNodeX(`sh_${s}`, sx * 0.17 * (rw - 1));
    } else if (tpl === 'hydra' || tpl === 'serpent') {
      const heads = Math.max(1, Math.min(4, Number(spec?.heads ?? (tpl === 'hydra' ? 2 : 1)) || 1));
      clone.traverse((o) => {
        if (!o.isMesh) return;
        for (const tok of ['Mesh_br_', 'Mesh_head_b_', 'Mesh_head_f_', 'Mesh_tongue_', 'Mesh_nostril_', 'Mesh_eye_', 'Mesh_crest_', 'Mesh_fang_']) {
          if (o.name.startsWith(tok)) {
            const k = Number(o.name.slice(tok.length).split('_')[0]);
            if (k >= heads) o.visible = false;
            break;
          }
        }
      });
      scaleMeshes('Mesh_coil_', rw, 1, rl);
      for (let k = 0; k < heads; k++) {
        const off = heads === 1 ? 0 : (k - (heads - 1) / 2) * 26;
        applyNodeEulerDeg(clone, `neck_br_${k}`, [0, off * 0.95, -off * 0.45]);
        applyNodeEulerDeg(clone, `head_${k}`, [0, -off * 0.25, off * 0.45]);
      }
    } else if (tpl === 'flying') {
      for (const p of ['Mesh_body_', 'Mesh_tail', 'Mesh_wing_']) scaleMeshes(p, rw, 1, rl);
      for (const [s, sx] of [['l', 1], ['r', -1]]) shiftNodeX(`wing_in_${s}`, sx * 0.145 * (rw - 1));
    }
  }
  clone.scale.setScalar(H);
}

const HUMANOID_BUILD_RIG_KEYS = {
  male: 'humanoid-male',
  average: 'humanoid-male',
  broad: 'humanoid-broad',
  heavy: 'humanoid-heavy',
  fat: 'humanoid-heavy',
  slim: 'humanoid-slim',
  female: 'humanoid-female',
  female_slim: 'humanoid-female-slim',
  elder: 'humanoid-elder',
  child: 'humanoid-child',
};

async function buildRiggedWhiteModelGroup(spec, pose) {
  const tpl = canonicalTemplate(spec?.template);
  const rigKey = (tpl === 'fox' || tpl === 'quadruped') ? 'fox' : (tpl === 'hydra' || tpl === 'serpent') ? 'hydra' : tpl;
  const h = Number(spec?.height) || 1.7;
  const buildKey = String(spec?.build || (h <= 1.38 ? 'child' : 'average')).trim().toLowerCase();
  const glbKey = rigKey === 'humanoid' ? (HUMANOID_BUILD_RIG_KEYS[buildKey] || 'humanoid') : rigKey;
  const [posesJson, gltf] = await Promise.all([ensureRigPoses(), ensureRigScene(glbKey)]);
  const rigSpec = posesJson?.templates?.[rigKey];
  if (!rigSpec || !gltf?.scene) return buildCharacterWhiteModelGroup(spec, pose);

  const validPoses = TEMPLATE_POSES[tpl] || TEMPLATE_POSES.humanoid;
  const p = validPoses.some(([id]) => id === pose) ? pose : validPoses[0][0];
  const clone = gltf.scene.clone(true);
  const mats = makeMaterials(spec?.color || '#7c8696');
  clone.traverse((o) => {
    if (!o.isMesh) return;
    const mname = String(o.material?.name || '');
    o.material = mname.startsWith('wm_face') ? mats.face : mname.startsWith('wm_dark') ? mats.dark : mname.startsWith('wm_hair') ? mats.hair : mname.startsWith('wm_white') ? mats.white : mats.body;
    o.castShadow = true;
    o.receiveShadow = true;
  });

  applyRigBodyScaleThree(tpl, spec, clone, rigSpec);
  const poseMap = rigSpec.poses?.[p] || {};
  for (const [bname, degs] of Object.entries(poseMap)) {
    applyNodeEulerDeg(clone, bname, degs);
  }
  const wrapper = new THREE.Group();
  wrapper.add(clone);
  return wrapper;
}

export function buildCharacterWhiteModelGroup(spec, pose) {
  const tpl = canonicalTemplate(spec?.template);
  const validPoses = TEMPLATE_POSES[tpl] || TEMPLATE_POSES.humanoid;
  const p = validPoses.some(([id]) => id === pose) ? pose : validPoses[0][0];
  if (tpl === 'fox' || tpl === 'quadruped') return buildQuadruped(spec, p, tpl === 'fox');
  if (tpl === 'golem') return buildGolem(spec, p);
  if (tpl === 'hydra' || tpl === 'serpent') return buildSerpent(spec, p, tpl === 'hydra');
  if (tpl === 'flying') return buildFlying(spec, p);
  return buildHumanoid(spec, p);
}

function makeSpriteLabel(text, { bg = 'rgba(20,25,19,0.82)', color = '#edf1e6', border = 'rgba(213,228,180,0.45)', fontSize = 26, depthTest = false } = {}) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
  const padX = 18;
  const w = Math.max(96, Math.ceil(ctx.measureText(text).width + padX * 2));
  const h = fontSize + 20;
  canvas.width = w;
  canvas.height = h;
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, sans-serif`;
  ctx.fillStyle = bg;
  ctx.strokeStyle = border;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.roundRect(1, 1, w - 2, h - 2, 10);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 1);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest });
  const sprite = new THREE.Sprite(mat);
  sprite.userData._aspect = w / h;
  return sprite;
}

function disposeObject(root) {
  root?.traverse((node) => {
    node.geometry?.dispose?.();
    const mats = Array.isArray(node.material) ? node.material : [node.material];
    for (const m of mats) {
      m?.map?.dispose?.();
      m?.dispose?.();
    }
  });
}

// 3D 角色白模对比预览浮层：同屏展示 1.70m 标准人形对照 + 当前角色 + 可选对比角色 + 身高标尺。
export function openCharacterWhiteModelViewer({
  primary,
  allCharacters = [],
  opener = document.activeElement,
} = {}) {
  const backdrop = document.createElement('div');
  backdrop.className = 'drama-preview-backdrop';
  backdrop.setAttribute('role', 'dialog');
  backdrop.setAttribute('aria-modal', 'true');
  backdrop.setAttribute('aria-label', `${primary?.name || '角色'} 3D 白模对照`);

  const primaryTpl = canonicalTemplate(primary?.template);
  const poses = TEMPLATE_POSES[primaryTpl] || TEMPLATE_POSES.humanoid;
  const compareChoices = allCharacters.filter((c) => c.id !== primary?.id);

  backdrop.innerHTML = `
    <div class="drama-wm-viewer">
      <div class="drama-wm-stage" tabindex="0" aria-label="角色白模 3D 对照视口">
        <div class="drama-wm-canvas" data-char3d-canvas></div>
      </div>
      <div class="drama-wm-controls">
        <button type="button" class="asset-model-action" data-char3d-ref aria-pressed="true">1.7m 对照</button>
        <select class="drama-wm-select" data-char3d-pose aria-label="姿势">
          ${poses.map(([id, label]) => `<option value="${id}">${label}</option>`).join('')}
        </select>
        <select class="drama-wm-select" data-char3d-compare aria-label="添加对照角色">
          <option value="">+ 对照角色</option>
          ${compareChoices.map((c) => `<option value="${c.id}">${c.name}${c.height ? ` (${c.height}m)` : ''}</option>`).join('')}
        </select>
        <div class="character-mode-tabs" role="tablist" aria-label="视角">
          <button type="button" class="character-mode-tab" data-char3d-view="front" aria-selected="false">正面</button>
          <button type="button" class="character-mode-tab" data-char3d-view="threeQuarter" aria-selected="true">3/4</button>
          <button type="button" class="character-mode-tab" data-char3d-view="side" aria-selected="false">侧面</button>
          <button type="button" class="character-mode-tab" data-char3d-view="top" aria-selected="false">俯视</button>
        </div>
        <span class="hgame-test-fly-speed-chip" data-char3d-info></span>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const stage = backdrop.querySelector('.drama-wm-stage');
  const controlsBar = backdrop.querySelector('.drama-wm-controls');
  const canvasHost = backdrop.querySelector('[data-char3d-canvas]');
  const refBtn = backdrop.querySelector('[data-char3d-ref]');
  const poseSelect = backdrop.querySelector('[data-char3d-pose]');
  const compareSelect = backdrop.querySelector('[data-char3d-compare]');
  const infoChip = backdrop.querySelector('[data-char3d-info]');

  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  canvasHost.replaceChildren(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xf2f2ef);
  const camera = new THREE.PerspectiveCamera(36, FRAME_ASPECT, 0.05, 500);
  const orbit = new OrbitControls(camera, renderer.domElement);
  orbit.enableDamping = true;
  orbit.dampingFactor = 0.08;
  orbit.maxPolarAngle = Math.PI * 0.495;
  orbit.minDistance = 0.5;

  scene.add(new THREE.HemisphereLight(0xffffff, 0xb0b2aa, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.bias = -0.0005;
  scene.add(sun, sun.target);

  const floorGeo = new THREE.PlaneGeometry(160, 160);
  const floorMat = new THREE.MeshStandardMaterial({ color: 0xe6e7e2, roughness: 0.95 });
  const floor = new THREE.Mesh(floorGeo, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const contentRoot = new THREE.Group();
  scene.add(contentRoot);

  let showRef = true;
  let currentPose = poses[0][0];
  let compareId = '';
  let currentView = 'threeQuarter';
  let sceneBounds = new THREE.Box3();
  let gridHelper = null;

  const setViewCamera = (viewName) => {
    currentView = viewName;
    for (const btn of backdrop.querySelectorAll('[data-char3d-view]')) {
      btn.setAttribute('aria-selected', btn.dataset.char3dView === viewName ? 'true' : 'false');
    }
    const size = sceneBounds.getSize(new THREE.Vector3());
    const center = sceneBounds.getCenter(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z, 1.8);
    const dist = maxDim * 1.65;
    let dir;
    if (viewName === 'front') dir = new THREE.Vector3(0, 0.14, 1).normalize();
    else if (viewName === 'side') dir = new THREE.Vector3(1, 0.14, 0).normalize();
    else if (viewName === 'top') dir = new THREE.Vector3(0, 1, 0.12).normalize();
    else dir = new THREE.Vector3(0.46, 0.24, 0.85).normalize();
    camera.position.copy(center).addScaledVector(dir, dist);
    orbit.target.copy(center);
    orbit.update();
  };

  let closed = false;
  let rebuildToken = 0;
  const rebuildScene = async (resetCam = false) => {
    const token = ++rebuildToken;
    while (contentRoot.children.length) {
      const child = contentRoot.children[0];
      contentRoot.remove(child);
      disposeObject(child);
    }
    if (gridHelper) {
      scene.remove(gridHelper);
      gridHelper.geometry.dispose();
      gridHelper.material.dispose();
      gridHelper = null;
    }

    const entries = [];
    if (showRef) {
      entries.push({
        label: '标准人 1.70m',
        spec: { template: 'humanoid', height: 1.7, build: 'average', color: '#9ea6b0', hair: 'short', outfit: 'pants' },
        pose: 'standing',
        isRef: true,
      });
    }
    entries.push({
      label: primary?.name || '当前角色',
      spec: primary || { template: 'humanoid', height: 1.75 },
      pose: currentPose,
      isRef: false,
    });
    const extra = compareId ? compareChoices.find((c) => c.id === compareId) : null;
    if (extra) {
      entries.push({
        label: extra.name,
        spec: extra,
        pose: (TEMPLATE_POSES[canonicalTemplate(extra.template)] || [['standing']])[0][0],
        isRef: false,
      });
    }

    const groups = await Promise.all(entries.map((e) => buildRiggedWhiteModelGroup(e.spec, e.pose).catch(() => buildCharacterWhiteModelGroup(e.spec, e.pose))));
    if (closed || token !== rebuildToken) {
      groups.forEach(disposeObject);
      return;
    }

    const built = entries.map((e, idx) => {
      const g = groups[idx];
      g.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(g);
      const sz = box.getSize(new THREE.Vector3());
      const minY = box.min.y;
      let pelvisOffsetY = 0;
      const pelvisNode = g.getObjectByName('pelvis');
      if (pelvisNode && Number.isFinite(minY)) {
        const pv = new THREE.Vector3();
        pelvisNode.getWorldPosition(pv);
        pelvisOffsetY = pv.y - minY;
      }
      if (Number.isFinite(minY)) g.position.y -= minY;
      return { ...e, group: g, size: sz, box, pelvisOffsetY };
    });

    const gap = Math.max(0.9, Math.min(2.4, Math.max(...built.map((b) => b.size.x)) * 0.35));
    const totalW = built.reduce((sum, b) => sum + b.size.x, 0) + gap * Math.max(0, built.length - 1);
    let cursorX = -totalW / 2;
    for (const item of built) {
      const cx = cursorX + item.size.x / 2;
      item.group.position.x = cx;
      contentRoot.add(item.group);
      const itemTpl = canonicalTemplate(item.spec?.template);
      const benchH = item.pelvisOffsetY > 0.12 ? item.pelvisOffsetY - Math.max(0.02, item.size.y * 0.025) : -item.box.min.y;
      if (item.pose === 'sitting' && (itemTpl === 'humanoid' || itemTpl === 'golem') && benchH > 0.08) {
        const seatW = Math.max(0.45, item.size.x * 0.65);
        const seatD = Math.max(0.38, item.size.z * 0.55);
        const seatMesh = new THREE.Mesh(
          new THREE.BoxGeometry(seatW, benchH, seatD),
          new THREE.MeshStandardMaterial({ color: 0xb9bfb4, transparent: true, opacity: 0.45, roughness: 0.9 }),
        );
        seatMesh.position.set(cx, benchH / 2, -seatD * 0.12);
        seatMesh.receiveShadow = true;
        contentRoot.add(seatMesh);
      }
      cursorX += item.size.x + gap;

      const measuredH = Math.round(item.size.y * 100) / 100;
      const labelText = item.isRef ? item.label : `${item.label} · ${measuredH}m`;
      const sprite = makeSpriteLabel(labelText, item.isRef
        ? { bg: 'rgba(60,65,72,0.86)', color: '#eef2f6', border: 'rgba(180,190,200,0.5)' }
        : {});
      const labelScale = Math.max(0.28, Math.min(0.65, measuredH * 0.085 + 0.20));
      sprite.scale.set(labelScale * sprite.userData._aspect, labelScale, 1);
      sprite.position.set(cx, item.size.y + labelScale * 0.9, 0);
      contentRoot.add(sprite);
    }

    sceneBounds = new THREE.Box3().setFromObject(contentRoot);
    const totalSize = sceneBounds.getSize(new THREE.Vector3());
    const center = sceneBounds.getCenter(new THREE.Vector3());
    const maxH = Math.max(2.0, sceneBounds.max.y);
    const rulerZ = sceneBounds.min.z - Math.max(0.8, totalSize.z * 0.25);
    const rulerW = Math.max(totalSize.x + 1.2, 3.6);
    const tickStep = maxH <= 3.5 ? 0.5 : maxH <= 10 ? 1 : 2;
    const lineMat = new THREE.LineBasicMaterial({ color: 0xb0b5ac });
    for (let y = tickStep; y <= maxH + 0.01; y += tickStep) {
      const lGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-rulerW / 2, y, rulerZ),
        new THREE.Vector3(rulerW / 2, y, rulerZ),
      ]);
      contentRoot.add(new THREE.Line(lGeo, lineMat));
      const tickLabel = makeSpriteLabel(`${y.toFixed(1)}m`, { bg: 'rgba(240,242,238,0.9)', color: '#333b30', border: '#a8b0a2', fontSize: 22, depthTest: true });
      const ts = Math.max(0.22, Math.min(0.5, maxH * 0.055 + 0.16));
      tickLabel.scale.set(ts * tickLabel.userData._aspect, ts, 1);
      tickLabel.position.set(-rulerW / 2 - ts * 0.7, y, rulerZ);
      contentRoot.add(tickLabel);
    }
    if (showRef) {
      const refLineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-rulerW / 2, 1.7, rulerZ + 0.01),
        new THREE.Vector3(rulerW / 2, 1.7, rulerZ + 0.01),
      ]);
      contentRoot.add(new THREE.Line(refLineGeo, new THREE.LineBasicMaterial({ color: 0x3b82f6 })));
    }

    const span = Math.max(totalSize.x, totalSize.z, maxH, 2);
    const gridStep = span <= 12 ? 1 : 2;
    const gridSpan = Math.ceil((span * 2.2) / gridStep) * gridStep;
    gridHelper = new THREE.GridHelper(gridSpan, gridSpan / gridStep, 0x9aa296, 0xcfd4cb);
    gridHelper.position.y = 0.002;
    scene.add(gridHelper);

    sun.position.set(center.x - span * 0.9, maxH * 1.8 + 4, center.z + span * 1.1);
    sun.target.position.copy(center);
    const half = Math.max(4, span * 0.85);
    Object.assign(sun.shadow.camera, { left: -half, right: half, top: half, bottom: -half, near: 0.5, far: span * 6 });
    sun.shadow.camera.updateProjectionMatrix();
    camera.far = Math.max(120, span * 10);
    orbit.maxDistance = Math.max(12, span * 5);

    const pItem = built.find((b) => !b.isRef);
    if (pItem && infoChip) {
      const hSpec = Number(primary?.height) || Math.round(pItem.size.y * 100) / 100;
      const ratio = (hSpec / 1.7).toFixed(2);
      const dimsTxt = pItem.size.toArray().map((v) => v.toFixed(2)).join('×');
      infoChip.textContent = `${pItem.label} · 实测高 ${pItem.size.y.toFixed(2)}m（${dimsTxt}m · ${ratio}× 标准人）`;
    }
    if (resetCam) setViewCamera(currentView);
  };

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
    controlsBar.style.width = stage.style.width;
    const w = Math.max(1, stage.clientWidth);
    const h = Math.max(1, stage.clientHeight);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  };

  refBtn.addEventListener('click', () => {
    showRef = !showRef;
    refBtn.setAttribute('aria-pressed', showRef ? 'true' : 'false');
    rebuildScene(true);
  });
  poseSelect.addEventListener('change', () => {
    currentPose = poseSelect.value;
    rebuildScene(false);
  });
  compareSelect.addEventListener('change', () => {
    compareId = compareSelect.value;
    rebuildScene(true);
  });
  for (const btn of backdrop.querySelectorAll('[data-char3d-view]')) {
    btn.addEventListener('click', () => setViewCamera(btn.dataset.char3dView));
  }

  let raf = 0;
  const tick = () => {
    raf = requestAnimationFrame(tick);
    orbit.update();
    renderer.render(scene, camera);
  };

  const onKey = (e) => {
    if (e.key === 'Escape') cleanup();
    else if (e.code === 'KeyR' && !['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target?.tagName)) setViewCamera(currentView);
  };

  const cleanup = () => {
    closed = true;
    cancelAnimationFrame(raf);
    window.removeEventListener('resize', fit);
    document.removeEventListener('keydown', onKey);
    orbit.dispose();
    disposeObject(contentRoot);
    floorGeo.dispose();
    floorMat.dispose();
    if (gridHelper) {
      gridHelper.geometry.dispose();
      gridHelper.material.dispose();
    }
    renderer.dispose();
    const restore = backdrop.contains(document.activeElement);
    backdrop.remove();
    if (restore) opener?.focus?.({ preventScroll: true });
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) cleanup();
  });
  window.addEventListener('resize', fit);
  document.addEventListener('keydown', onKey);
  fit();
  rebuildScene(true);
  raf = requestAnimationFrame(tick);
  stage.focus({ preventScroll: true });
  return cleanup;
}
