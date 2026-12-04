#!/usr/bin/env python3
"""
基于 naver/anny 生成无胡须/无古装杂件、按性别/年龄/肌肉/体型参数化的素体人形白模 GLB（带完整 20 骨标准蒙皮）。
导出严格兼容 poses.json 与 white-model.py spawn_rigged_actor()：
- Blender Z-up：-Y 正前方，+X 左侧，+Z 向上（脚底 z=0，身高归一化 H=1.0m）
- glTF 2.0 Y-up：(x, y, z) -> (x, z, -y)，所有骨骼节点静息零旋转（Blender 导入即得 tail=head+(0,0,0.06), roll=0）
用法：
  python anny-rig.py --batch jobs.json
  jobs.json: [{ "out": "...glb", "gender": 0.0, "age": 0.72, "muscle": 0.45, "weight": 0.45, "proportions": 0.5 }, ...]
"""

import argparse
import json
import math
import os
import struct
import sys

import numpy as np
import torch


BONE_TREE = [
    ('pelvis', None, 'root'),
    ('spine_01', 'pelvis', 'spine05'),
    ('spine_02', 'spine_01', 'spine03'),
    ('spine_03', 'spine_02', 'spine01'),
    ('neck_01', 'spine_03', 'neck01'),
    ('head', 'neck_01', 'head'),
    ('clavicle_l', 'spine_03', 'clavicle.L'),
    ('upperarm_l', 'clavicle_l', 'upperarm01.L'),
    ('lowerarm_l', 'upperarm_l', 'lowerarm01.L'),
    ('hand_l', 'lowerarm_l', 'wrist.L'),
    ('thumb_01_l', 'hand_l', 'finger1-1.L'),
    ('thumb_02_l', 'thumb_01_l', 'finger1-2.L'),
    ('thumb_03_l', 'thumb_02_l', 'finger1-3.L'),
    ('index_01_l', 'hand_l', 'finger2-1.L'),
    ('index_02_l', 'index_01_l', 'finger2-2.L'),
    ('index_03_l', 'index_02_l', 'finger2-3.L'),
    ('middle_01_l', 'hand_l', 'finger3-1.L'),
    ('middle_02_l', 'middle_01_l', 'finger3-2.L'),
    ('middle_03_l', 'middle_02_l', 'finger3-3.L'),
    ('ring_01_l', 'hand_l', 'finger4-1.L'),
    ('ring_02_l', 'ring_01_l', 'finger4-2.L'),
    ('ring_03_l', 'ring_02_l', 'finger4-3.L'),
    ('pinky_01_l', 'hand_l', 'finger5-1.L'),
    ('pinky_02_l', 'pinky_01_l', 'finger5-2.L'),
    ('pinky_03_l', 'pinky_02_l', 'finger5-3.L'),
    ('clavicle_r', 'spine_03', 'clavicle.R'),
    ('upperarm_r', 'clavicle_r', 'upperarm01.R'),
    ('lowerarm_r', 'upperarm_r', 'lowerarm01.R'),
    ('hand_r', 'lowerarm_r', 'wrist.R'),
    ('thumb_01_r', 'hand_r', 'finger1-1.R'),
    ('thumb_02_r', 'thumb_01_r', 'finger1-2.R'),
    ('thumb_03_r', 'thumb_02_r', 'finger1-3.R'),
    ('index_01_r', 'hand_r', 'finger2-1.R'),
    ('index_02_r', 'index_01_r', 'finger2-2.R'),
    ('index_03_r', 'index_02_r', 'finger2-3.R'),
    ('middle_01_r', 'hand_r', 'finger3-1.R'),
    ('middle_02_r', 'middle_01_r', 'finger3-2.R'),
    ('middle_03_r', 'middle_02_r', 'finger3-3.R'),
    ('ring_01_r', 'hand_r', 'finger4-1.R'),
    ('ring_02_r', 'ring_01_r', 'finger4-2.R'),
    ('ring_03_r', 'ring_02_r', 'finger4-3.R'),
    ('pinky_01_r', 'hand_r', 'finger5-1.R'),
    ('pinky_02_r', 'pinky_01_r', 'finger5-2.R'),
    ('pinky_03_r', 'pinky_02_r', 'finger5-3.R'),
    ('thigh_l', 'pelvis', 'upperleg01.L'),
    ('calf_l', 'thigh_l', 'lowerleg01.L'),
    ('foot_l', 'calf_l', 'foot.L'),
    ('thigh_r', 'pelvis', 'upperleg01.R'),
    ('calf_r', 'thigh_r', 'lowerleg01.R'),
    ('foot_r', 'calf_r', 'foot.R'),
]


def build_anny_to_target_map(anny_bone_labels):
    target_idx = {name: i for i, (name, _, _) in enumerate(BONE_TREE)}
    mapping = []
    for lbl in anny_bone_labels:
        if lbl in ('root', 'pelvis.L', 'pelvis.R'):
            t = 'pelvis'
        elif lbl in ('spine05', 'spine04'):
            t = 'spine_01'
        elif lbl in ('spine03', 'spine02'):
            t = 'spine_02'
        elif lbl == 'spine01':
            t = 'spine_03'
        elif lbl in ('neck01', 'neck02', 'neck03'):
            t = 'neck_01'
        elif lbl in ('head', 'eye.L', 'eye.R'):
            t = 'head'
        elif lbl in ('clavicle.L', 'shoulder01.L'):
            t = 'clavicle_l'
        elif lbl in ('upperarm01.L', 'upperarm02.L'):
            t = 'upperarm_l'
        elif lbl in ('lowerarm01.L', 'lowerarm02.L'):
            t = 'lowerarm_l'
        elif lbl == 'wrist.L' or lbl.startswith('metacarpal') and lbl.endswith('.L'):
            t = 'hand_l'
        elif lbl == 'finger1-1.L':
            t = 'thumb_01_l'
        elif lbl == 'finger1-2.L':
            t = 'thumb_02_l'
        elif lbl == 'finger1-3.L':
            t = 'thumb_03_l'
        elif lbl == 'finger2-1.L':
            t = 'index_01_l'
        elif lbl == 'finger2-2.L':
            t = 'index_02_l'
        elif lbl == 'finger2-3.L':
            t = 'index_03_l'
        elif lbl == 'finger3-1.L':
            t = 'middle_01_l'
        elif lbl == 'finger3-2.L':
            t = 'middle_02_l'
        elif lbl == 'finger3-3.L':
            t = 'middle_03_l'
        elif lbl == 'finger4-1.L':
            t = 'ring_01_l'
        elif lbl == 'finger4-2.L':
            t = 'ring_02_l'
        elif lbl == 'finger4-3.L':
            t = 'ring_03_l'
        elif lbl == 'finger5-1.L':
            t = 'pinky_01_l'
        elif lbl == 'finger5-2.L':
            t = 'pinky_02_l'
        elif lbl == 'finger5-3.L':
            t = 'pinky_03_l'
        elif lbl == 'clavicle.R' or lbl == 'shoulder01.R':
            t = 'clavicle_r'
        elif lbl in ('upperarm01.R', 'upperarm02.R'):
            t = 'upperarm_r'
        elif lbl in ('lowerarm01.R', 'lowerarm02.R'):
            t = 'lowerarm_r'
        elif lbl == 'wrist.R' or lbl.startswith('metacarpal') and lbl.endswith('.R'):
            t = 'hand_r'
        elif lbl == 'finger1-1.R':
            t = 'thumb_01_r'
        elif lbl == 'finger1-2.R':
            t = 'thumb_02_r'
        elif lbl == 'finger1-3.R':
            t = 'thumb_03_r'
        elif lbl == 'finger2-1.R':
            t = 'index_01_r'
        elif lbl == 'finger2-2.R':
            t = 'index_02_r'
        elif lbl == 'finger2-3.R':
            t = 'index_03_r'
        elif lbl == 'finger3-1.R':
            t = 'middle_01_r'
        elif lbl == 'finger3-2.R':
            t = 'middle_02_r'
        elif lbl == 'finger3-3.R':
            t = 'middle_03_r'
        elif lbl == 'finger4-1.R':
            t = 'ring_01_r'
        elif lbl == 'finger4-2.R':
            t = 'ring_02_r'
        elif lbl == 'finger4-3.R':
            t = 'ring_03_r'
        elif lbl == 'finger5-1.R':
            t = 'pinky_01_r'
        elif lbl == 'finger5-2.R':
            t = 'pinky_02_r'
        elif lbl == 'finger5-3.R':
            t = 'pinky_03_r'
        elif lbl in ('upperleg01.L', 'upperleg02.L'):
            t = 'thigh_l'
        elif lbl in ('lowerleg01.L', 'lowerleg02.L'):
            t = 'calf_l'
        elif lbl == 'foot.L' or (lbl.startswith('toe') and lbl.endswith('.L')):
            t = 'foot_l'
        elif lbl in ('upperleg01.R', 'upperleg02.R'):
            t = 'thigh_r'
        elif lbl in ('lowerleg01.R', 'lowerleg02.R'):
            t = 'calf_r'
        elif lbl == 'foot.R' or (lbl.startswith('toe') and lbl.endswith('.R')):
            t = 'foot_r'
        else:
            t = 'pelvis'
        mapping.append(target_idx[t])
    return np.array(mapping, dtype=np.int32)


def rot_between(a: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
    a = a / a.norm()
    b = b / b.norm()
    v = torch.cross(a, b, dim=-1)
    c = torch.dot(a, b)
    s = v.norm()
    if s < 1e-8:
        return torch.eye(3, dtype=a.dtype)
    K = torch.tensor(
        [[0.0, -v[2], v[1]], [v[2], 0.0, -v[0]], [-v[1], v[0], 0.0]],
        dtype=a.dtype,
    )
    return torch.eye(3, dtype=a.dtype) + K + (K @ K) * ((1.0 - c) / (s * s))


def compute_smooth_normals(verts: np.ndarray, tris: np.ndarray) -> np.ndarray:
    normals = np.zeros_like(verts, dtype=np.float32)
    v0 = verts[tris[:, 0]]
    v1 = verts[tris[:, 1]]
    v2 = verts[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    for k in range(3):
        np.add.at(normals, tris[:, k], fn)
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    lengths = np.where(lengths > 1e-8, lengths, 1.0)
    return (normals / lengths).astype(np.float32)


def collapse_weights(model, anny_to_target: np.ndarray):
    w_src = model.vertex_bone_weights.detach().cpu().numpy()  # (V, K)
    i_src = model.vertex_bone_indices.detach().cpu().numpy()  # (V, K)
    v_count = w_src.shape[0]
    t_count = len(BONE_TREE)
    dense = np.zeros((v_count, t_count), dtype=np.float32)
    for k in range(w_src.shape[1]):
        tgt_col = anny_to_target[i_src[:, k]]
        np.add.at(dense, (np.arange(v_count), tgt_col), w_src[:, k])

    order = np.argsort(-dense, axis=1)[:, :4]
    top_w = np.take_along_axis(dense, order, axis=1)
    sums = top_w.sum(axis=1, keepdims=True)
    sums = np.where(sums > 1e-8, sums, 1.0)
    top_w = (top_w / sums).astype(np.float32)
    top_i = order.astype(np.uint8)
    return top_i, top_w


def pad4(buf: bytes, pad_byte: bytes = b'\x00') -> bytes:
    rem = len(buf) % 4
    return buf if rem == 0 else buf + pad_byte * (4 - rem)


def write_skinned_glb(out_path: str, verts_zup: np.ndarray, tris: np.ndarray, bone_heads_zup: np.ndarray, joints_u8: np.ndarray, weights_f32: np.ndarray):
    # Blender Z-up (x, y, z) -> glTF Y-up (x, z, -y)
    verts_yup = np.stack([verts_zup[:, 0], verts_zup[:, 2], -verts_zup[:, 1]], axis=1).astype(np.float32)
    norms_yup = compute_smooth_normals(verts_yup, tris)
    heads_yup = np.stack([bone_heads_zup[:, 0], bone_heads_zup[:, 2], -bone_heads_zup[:, 1]], axis=1).astype(np.float32)
    tris_u32 = tris.astype(np.uint32).reshape(-1)

    n_bones = len(BONE_TREE)
    ibms = np.zeros((n_bones, 4, 4), dtype=np.float32)
    for bi in range(n_bones):
        m = np.eye(4, dtype=np.float32)
        m[0, 3] = -heads_yup[bi, 0]
        m[1, 3] = -heads_yup[bi, 1]
        m[2, 3] = -heads_yup[bi, 2]
        # glTF stores column-major matrices
        ibms[bi] = m.T

    pos_bytes = verts_yup.tobytes()
    nrm_bytes = norms_yup.tobytes()
    jnt_bytes = joints_u8.tobytes()
    wgt_bytes = weights_f32.tobytes()
    idx_bytes = tris_u32.tobytes()
    ibm_bytes = ibms.tobytes()

    chunks = [pos_bytes, nrm_bytes, jnt_bytes, wgt_bytes, idx_bytes, ibm_bytes]
    offsets = []
    cur = 0
    for c in chunks:
        offsets.append(cur)
        cur += len(c)
    bin_blob = pad4(b''.join(chunks), b'\x00')

    buffer_views = [
        {'buffer': 0, 'byteOffset': offsets[0], 'byteLength': len(pos_bytes), 'target': 34962},
        {'buffer': 0, 'byteOffset': offsets[1], 'byteLength': len(nrm_bytes), 'target': 34962},
        {'buffer': 0, 'byteOffset': offsets[2], 'byteLength': len(jnt_bytes), 'target': 34962},
        {'buffer': 0, 'byteOffset': offsets[3], 'byteLength': len(wgt_bytes), 'target': 34962},
        {'buffer': 0, 'byteOffset': offsets[4], 'byteLength': len(idx_bytes), 'target': 34963},
        {'buffer': 0, 'byteOffset': offsets[5], 'byteLength': len(ibm_bytes)},
    ]

    vmin = verts_yup.min(axis=0).tolist()
    vmax = verts_yup.max(axis=0).tolist()
    accessors = [
        {'bufferView': 0, 'componentType': 5126, 'count': len(verts_yup), 'type': 'VEC3', 'min': vmin, 'max': vmax},
        {'bufferView': 1, 'componentType': 5126, 'count': len(norms_yup), 'type': 'VEC3'},
        {'bufferView': 2, 'componentType': 5121, 'count': len(joints_u8), 'type': 'VEC4'},
        {'bufferView': 3, 'componentType': 5126, 'count': len(weights_f32), 'type': 'VEC4'},
        {'bufferView': 4, 'componentType': 5125, 'count': len(tris_u32), 'type': 'SCALAR'},
        {'bufferView': 5, 'componentType': 5126, 'count': n_bones, 'type': 'MAT4'},
    ]

    # Node layout:
    # 0..n_bones-1 = joint nodes (pelvis at 0, etc.)
    # n_bones = Mesh node (skin=0)
    # n_bones+1 = Armature root node (children: [0, n_bones])
    bone_idx_map = {name: i for i, (name, _, _) in enumerate(BONE_TREE)}
    nodes = []
    for i, (bname, pname, _) in enumerate(BONE_TREE):
        children = [ci for ci, (_, cp, _) in enumerate(BONE_TREE) if cp == bname]
        if pname is None:
            tr = heads_yup[i].tolist()
        else:
            pi = bone_idx_map[pname]
            tr = (heads_yup[i] - heads_yup[pi]).tolist()
        node = {'name': bname, 'translation': tr}
        if children:
            node['children'] = children
        nodes.append(node)

    mesh_node_idx = len(nodes)
    nodes.append({'name': 'AnnyBody', 'mesh': 0, 'skin': 0})
    arm_node_idx = len(nodes)
    nodes.append({'name': 'AnnyRig', 'children': [0, mesh_node_idx]})

    gltf = {
        'asset': {'version': '2.0', 'generator': 'hgame-anny-rig'},
        'scene': 0,
        'scenes': [{'nodes': [arm_node_idx]}],
        'nodes': nodes,
        'materials': [{'name': 'wm_body', 'pbrMetallicRoughness': {'baseColorFactor': [0.42, 0.56, 0.76, 1.0], 'roughnessFactor': 0.85, 'metallicFactor': 0.04}}],
        'meshes': [{
            'name': 'AnnyBodyMesh',
            'primitives': [{
                'attributes': {'POSITION': 0, 'NORMAL': 1, 'JOINTS_0': 2, 'WEIGHTS_0': 3},
                'indices': 4,
                'material': 0,
            }],
        }],
        'skins': [{
            'inverseBindMatrices': 5,
            'skeleton': 0,
            'joints': list(range(n_bones)),
        }],
        'bufferViews': buffer_views,
        'accessors': accessors,
        'buffers': [{'byteLength': len(bin_blob)}],
    }

    json_bytes = pad4(json.dumps(gltf, separators=(',', ':')).encode('utf-8'), b' ')
    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    with open(out_path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, total_len))
        f.write(struct.pack('<II', len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack('<II', len(bin_blob), 0x004E4942))
        f.write(bin_blob)


def generate_one(model, anny_idx_map, anny_to_target, joints_u8, weights_f32, tris, spec):
    phen = {
        'gender': [float(spec.get('gender', 0.0))],
        'age': [float(spec.get('age', 0.72))],
        'muscle': [float(spec.get('muscle', 0.45))],
        'weight': [float(spec.get('weight', 0.45))],
        'proportions': [float(spec.get('proportions', 0.50))],
    }
    if 'height' in spec and spec['height'] is not None:
        phen['height'] = [float(spec['height'])]

    out0 = model(phenotype_kwargs=phen)
    bp0 = out0['rest_bone_poses'][0]
    poses = {}
    for side, sign in (('L', 1.0), ('R', -1.0)):
        u = bp0[anny_idx_map[f'lowerarm01.{side}'], :3, 3] - bp0[anny_idx_map[f'upperarm01.{side}'], :3, 3]
        tgt = torch.tensor([sign * math.sin(math.radians(10.0)), -0.02, -math.cos(math.radians(10.0))], dtype=model.dtype)
        Rw = rot_between(u, tgt)
        T = torch.eye(4, dtype=model.dtype)
        T[:3, :3] = Rw
        poses[f'upperarm01.{side}'] = T.unsqueeze(0)

    out1 = model(pose_parameters=poses, phenotype_kwargs=phen)
    verts = out1['vertices'][0].detach().cpu().numpy()
    bp1 = out1['bone_poses'][0].detach().cpu().numpy()

    min_z = float(verts[:, 2].min())
    max_z = float(verts[:, 2].max())
    raw_h = max(1e-4, max_z - min_z)
    scale = 1.0 / raw_h

    root_pos = bp1[anny_idx_map['root'], :3, 3]
    offset = np.array([root_pos[0], root_pos[1], min_z], dtype=np.float32)

    verts_norm = ((verts - offset) * scale).astype(np.float32)
    heads_norm = np.stack([
        ((bp1[anny_idx_map[src], :3, 3] - offset) * scale)
        for _, _, src in BONE_TREE
    ], axis=0).astype(np.float32)

    write_skinned_glb(spec['out'], verts_norm, tris, heads_norm, joints_u8, weights_f32)


DEFAULT_LIBRARY_SPECS = [
    {'name': 'humanoid.glb', 'gender': 0.0, 'age': 0.62, 'muscle': 0.52, 'weight': 0.46, 'proportions': 0.50},
    {'name': 'humanoid-male.glb', 'gender': 0.0, 'age': 0.62, 'muscle': 0.58, 'weight': 0.48, 'proportions': 0.52},
    {'name': 'humanoid-broad.glb', 'gender': 0.0, 'age': 0.66, 'muscle': 0.88, 'weight': 0.84, 'proportions': 0.68},
    {'name': 'humanoid-heavy.glb', 'gender': 0.0, 'age': 0.68, 'muscle': 0.40, 'weight': 0.96, 'proportions': 0.66},
    {'name': 'humanoid-slim.glb', 'gender': 0.0, 'age': 0.56, 'muscle': 0.28, 'weight': 0.20, 'proportions': 0.42},
    {'name': 'humanoid-female.glb', 'gender': 1.0, 'age': 0.56, 'muscle': 0.34, 'weight': 0.44, 'proportions': 0.58},
    {'name': 'humanoid-female-slim.glb', 'gender': 1.0, 'age': 0.52, 'muscle': 0.22, 'weight': 0.22, 'proportions': 0.48},
    {'name': 'humanoid-elder.glb', 'gender': 0.0, 'age': 0.96, 'muscle': 0.16, 'weight': 0.22, 'proportions': 0.44},
    {'name': 'humanoid-child.glb', 'gender': 0.75, 'age': 0.28, 'muscle': 0.22, 'weight': 0.34, 'proportions': 0.48},
]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--batch', help='JSON batch spec path')
    parser.add_argument('--build-library', help='Output directory to build the standard 9-variant high-res humanoid rig library')
    parser.add_argument('--topology', default='notoes', help='Anny topology (default: notoes = 24,540 tris)')
    args = parser.parse_args()

    if args.build_library:
        out_dir = os.path.abspath(args.build_library)
        jobs = [{**s, 'out': os.path.join(out_dir, s['name'])} for s in DEFAULT_LIBRARY_SPECS]
    elif args.batch:
        with open(args.batch, 'r', encoding='utf-8-sig') as f:
            jobs = json.load(f)
    else:
        parser.error('Require either --batch or --build-library')

    if not jobs:
        print(json.dumps({'ok': True, 'count': 0}))
        return

    import anny
    model = anny.Anny(topology=args.topology)
    anny_idx_map = {n: i for i, n in enumerate(model.bone_labels)}
    anny_to_target = build_anny_to_target_map(model.bone_labels)
    joints_u8, weights_f32 = collapse_weights(model, anny_to_target)
    tris = model.get_triangular_faces().detach().cpu().numpy()

    for job in jobs:
        generate_one(model, anny_idx_map, anny_to_target, joints_u8, weights_f32, tris, job)

    print(json.dumps({'ok': True, 'topology': args.topology, 'tris': int(len(tris)), 'count': len(jobs)}))


if __name__ == '__main__':
    main()
