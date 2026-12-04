#!/usr/bin/env python3
"""
程序化构建带真实骨骼绑定（Armature + BONE 父子装配）的白模模板资产：
导出 humanoid.glb / fox.glb / golem.glb / hydra.glb / flying.glb 与共享动作表 poses.json
至 webasset/public/models/drama-rigs/，供 Blender staging 与 WebAsset Three.js 3D 预览共用。

坐标系约定（严格与 glTF export_yup=True 一致）：
- Blender 内：-Y 为正前方，+X 为角色左侧，+Z 向上（脚底 sole z=0，参考站立高 H=1.0m）
- 所有骨骼均轴对齐：tail = head + (0, 0, 0.06), roll = 0，保证 glTF 与 Three.js 欧拉角 XYZ 完全同向同号。
"""

import json
import math
import os
import sys
import bpy
import bmesh
from mathutils import Vector, Matrix, Euler, Quaternion

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..'))
ANIM23_DIR = os.path.join(REPO_ROOT, 'assets', 'anim23')
OUT_DIR = os.path.join(REPO_ROOT, 'webasset', 'public', 'models', 'drama-rigs')
os.makedirs(OUT_DIR, exist_ok=True)


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    for col in (bpy.data.meshes, bpy.data.materials, bpy.data.armatures, bpy.data.objects):
        for item in list(col):
            if item.users == 0:
                col.remove(item)


def make_materials():
    specs = {
        'wm_body': (0.42, 0.56, 0.76, 1.0),
        'wm_face': (0.82, 0.85, 0.90, 1.0),
        'wm_dark': (0.27, 0.36, 0.49, 1.0),
        'wm_hair': (0.14, 0.16, 0.21, 1.0),
        'wm_white': (0.95, 0.96, 0.98, 1.0),
    }
    mats = {}
    for name, rgba in specs.items():
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = rgba
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get('Principled BSDF')
        if bsdf:
            bsdf.inputs['Base Color'].default_value = rgba
            bsdf.inputs['Roughness'].default_value = 0.85
            if 'Metallic' in bsdf.inputs:
                bsdf.inputs['Metallic'].default_value = 0.04
        mats[name] = mat
    return mats


def new_armature(name):
    arm_data = bpy.data.armatures.new(name)
    arm_obj = bpy.data.objects.new(name, arm_data)
    bpy.context.collection.objects.link(arm_obj)
    return arm_obj, arm_data


def add_bones(arm_obj, arm_data, bone_specs):
    """bone_specs: list of (name, parent_name_or_None, (hx, hy, hz))"""
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode='EDIT')
    ebones = {}
    for bname, pname, head in bone_specs:
        eb = arm_data.edit_bones.new(bname)
        hx, hy, hz = head
        eb.head = (hx, hy, hz)
        eb.tail = (hx, hy, hz + 0.06)
        eb.roll = 0.0
        if pname and pname in ebones:
            eb.parent = ebones[pname]
        ebones[bname] = eb
    bpy.ops.object.mode_set(mode='OBJECT')
    for pb in arm_obj.pose.bones:
        pb.rotation_mode = 'XYZ'


def attach_bmesh(name, bm, anchor_world, mat, arm_obj, bone_name):
    """用 recalc_face_normals 保证外法线正确，并将网格原点置于 anchor_world 后绑定至 bone_name。"""
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    ax, ay, az = anchor_world
    inv_t = Matrix.Translation((-ax, -ay, -az))
    bmesh.ops.transform(bm, matrix=inv_t, verts=bm.verts)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    me.polygons.foreach_set('use_smooth', [False] * len(me.polygons))
    me.update()
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    ob.location = (ax, ay, az)
    ob.parent = arm_obj
    ob.parent_type = 'BONE'
    ob.parent_bone = bone_name
    pb = arm_obj.pose.bones[bone_name]
    ob.matrix_parent_inverse = (arm_obj.matrix_world @ pb.matrix @ Matrix.Translation((0.0, 0.06, 0.0))).inverted()
    return ob


def bm_ring_prism(c0, u0, v0, c1, u1, v1, segments=8):
    bm = bmesh.new()
    c0, u0, v0 = Vector(c0), Vector(u0), Vector(v0)
    c1, u1, v1 = Vector(c1), Vector(u1), Vector(v1)
    r0, r1 = [], []
    for i in range(segments):
        a = 2.0 * math.pi * i / segments
        r0.append(bm.verts.new(c0 + u0 * math.cos(a) + v0 * math.sin(a)))
    for i in range(segments):
        a = 2.0 * math.pi * i / segments
        r1.append(bm.verts.new(c1 + u1 * math.cos(a) + v1 * math.sin(a)))
    for i in range(segments):
        ni = (i + 1) % segments
        bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
    bm.faces.new(list(reversed(r0)))
    bm.faces.new(r1)
    return bm


def bm_limb(p0, p1, r0, r1, segments=8):
    p0, p1 = Vector(p0), Vector(p1)
    axis = p1 - p0
    if axis.length < 1e-5:
        axis = Vector((0.0, 0.0, 1e-3))
    n = axis.normalized()
    ref = Vector((1.0, 0.0, 0.0)) if abs(n.x) < 0.85 else Vector((0.0, 1.0, 0.0))
    u = n.cross(ref).normalized()
    v = n.cross(u).normalized()
    return bm_ring_prism(p0, u * r0, v * r0, p1, u * r1, v * r1, segments=segments)


def bm_ellipsoid(center, radii, subdiv=1, rot=None):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
    spin = Euler(rot, 'XYZ').to_matrix().to_4x4() if rot else Matrix.Identity(4)
    scale = Matrix.Diagonal((radii[0], radii[1], radii[2], 1.0))
    trans = Matrix.Translation(Vector(center))
    bmesh.ops.transform(bm, matrix=trans @ spin @ scale, verts=bm.verts)
    return bm


def bm_box(center, size):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    scale = Matrix.Diagonal((size[0], size[1], size[2], 1.0))
    trans = Matrix.Translation(Vector(center))
    bmesh.ops.transform(bm, matrix=trans @ scale, verts=bm.verts)
    return bm


def bm_oct_ring(center, rx, ry_front, ry_back, diag=0.72):
    """8 顶点非对称八角截面：-Y 为前（平直面部/胸廓），+Y 为后（圆润后脑/背脊），适合 Synty Polygon 切面造型。"""
    cx, cy, cz = center
    pts = [
        (cx + rx, cy, cz),
        (cx + rx * diag, cy - ry_front * diag, cz),
        (cx, cy - ry_front, cz),
        (cx - rx * diag, cy - ry_front * diag, cz),
        (cx - rx, cy, cz),
        (cx - rx * diag, cy + ry_back * diag, cz),
        (cx, cy + ry_back, cz),
        (cx + rx * diag, cy + ry_back * diag, cz),
    ]
    return [Vector(p) for p in pts]


def bm_loft_rings(rings):
    """把多圈等长截面串联成闭合低模几何体。"""
    bm = bmesh.new()
    v_rings = [[bm.verts.new(p) for p in ring] for ring in rings]
    n = len(v_rings[0])
    for r_idx in range(len(v_rings) - 1):
        r0, r1 = v_rings[r_idx], v_rings[r_idx + 1]
        for i in range(n):
            ni = (i + 1) % n
            bm.faces.new((r0[i], r0[ni], r1[ni], r1[i]))
    bm.faces.new(list(reversed(v_rings[0])))
    bm.faces.new(v_rings[-1])
    return bm


def bm_taper_box(p_bot, sx0, sy0, p_top, sx1, sy1):
    """双端矩形截面斜切块（用来做楔形鼻梁、领片、肩甲、前额刘海块等）。"""
    def rect(p, sx, sy):
        hx, hy = sx * 0.5, sy * 0.5
        return [
            Vector((p[0] + hx, p[1] - hy, p[2])),
            Vector((p[0] - hx, p[1] - hy, p[2])),
            Vector((p[0] - hx, p[1] + hy, p[2])),
            Vector((p[0] + hx, p[1] + hy, p[2])),
        ]
    return bm_loft_rings([rect(p_bot, sx0, sy0), rect(p_top, sx1, sy1)])


def export_rig(arm_obj, filepath):
    bpy.ops.object.select_all(action='DESELECT')
    arm_obj.select_set(True)
    for o in bpy.data.objects:
        if o.parent == arm_obj:
            o.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=filepath,
        export_format='GLB',
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_animations=False,
        export_materials='EXPORT',
    )


# ---------------------------------------------------------------------------
# 1. Humanoid (Anim58 / Synty Polygon proportions, H=1.0, front=-Y, left=+X)
# ---------------------------------------------------------------------------
def build_humanoid_rig():
    clear_scene()
    mats = make_materials()
    arm, arm_data = new_armature('RigHumanoid')

    # Synty Polygon 比例对齐：总高 H=1.0m，肩关半宽 ~0.122m（全肩宽 ~0.244+三角肌 0.30），饱满胸廓与头部轮廓
    sw, cw, ww, hw = 0.122, 0.112, 0.088, 0.098
    cd, wd = 0.086, 0.072
    nw, nd = 0.046, 0.046
    hip_x = 0.058

    bones = [
        ('pelvis', None, (0.0, 0.0, 0.490)),
        ('spine_01', 'pelvis', (0.0, 0.0, 0.560)),
        ('spine_02', 'spine_01', (0.0, 0.0, 0.650)),
        ('chest', 'spine_02', (0.0, 0.0, 0.765)),
        ('neck_01', 'chest', (0.0, 0.0, 0.818)),
        ('head', 'neck_01', (0.0, 0.0, 0.858)),
    ]
    for s, sx in (('l', 1.0), ('r', -1.0)):
        bones.extend([
            (f'clavicle_{s}', 'chest', (sx * 0.042, 0.0, 0.785)),
            (f'upperarm_{s}', f'clavicle_{s}', (sx * sw, 0.0, 0.775)),
            (f'lowerarm_{s}', f'upperarm_{s}', (sx * (sw + 0.018), 0.015, 0.620)),
            (f'hand_{s}', f'lowerarm_{s}', (sx * (sw + 0.012), -0.025, 0.465)),
            (f'thigh_{s}', 'pelvis', (sx * hip_x, 0.0, 0.490)),
            (f'calf_{s}', f'thigh_{s}', (sx * hip_x, -0.015, 0.275)),
            (f'foot_{s}', f'calf_{s}', (sx * hip_x, 0.0, 0.045)),
        ])
    add_bones(arm, arm_data, bones)

    # 1. 骨盆与腰带（正面强白金属带扣 + 围绕式深色腰带）
    attach_bmesh('Mesh_pelvis', bm_loft_rings([
        bm_oct_ring((0, 0, 0.468), hw * 0.96, wd * 0.95, wd * 0.98, 0.74),
        bm_oct_ring((0, 0, 0.520), hw * 1.04, wd * 1.00, wd * 1.02, 0.76),
        bm_oct_ring((0, 0, 0.562), ww * 1.02, wd * 0.94, wd * 0.92, 0.76),
    ]), (0, 0, 0.515), mats['wm_dark'], arm, 'pelvis')
    attach_bmesh('Mesh_belt', bm_loft_rings([
        bm_oct_ring((0, 0, 0.530), ww * 1.08, wd * 1.03, wd * 1.00, 0.76),
        bm_oct_ring((0, 0, 0.566), ww * 1.07, wd * 1.02, wd * 0.98, 0.76),
    ]), (0, 0, 0.548), mats['wm_hair'], arm, 'pelvis')
    attach_bmesh('Mesh_buckle', bm_box((0.0, -wd * 1.07, 0.548), (0.042, 0.016, 0.032)),
                 (0, 0, 0.548), mats['wm_white'], arm, 'pelvis')

    # 2. 躯干（八角 Polygon 胸背分型：前胸微挺，后背收肩胛骨+深色背脊条，正反一目了然）
    attach_bmesh('Mesh_waist', bm_loft_rings([
        bm_oct_ring((0, 0, 0.558), ww * 0.98, wd * 0.92, wd * 0.90, 0.76),
        bm_oct_ring((0, 0, 0.606), ww * 0.96, wd * 0.94, wd * 0.88, 0.76),
        bm_oct_ring((0, 0, 0.654), ww * 1.06, cd * 0.96, cd * 0.86, 0.76),
    ]), (0, 0, 0.606), mats['wm_body'], arm, 'spine_01')

    attach_bmesh('Mesh_torso', bm_loft_rings([
        bm_oct_ring((0, 0, 0.650), ww * 1.06, cd * 0.96, cd * 0.86, 0.76),
        bm_oct_ring((0, 0, 0.715), cw * 1.06, cd * 1.08, cd * 0.88, 0.75),
        bm_oct_ring((0, 0, 0.768), cw * 1.08, cd * 0.96, cd * 0.88, 0.74),
    ]), (0, 0, 0.709), mats['wm_body'], arm, 'spine_02')

    # 女性胸部微轮廓（仅 build=female 时保留，其余隐藏）
    attach_bmesh('Mesh_bust', bm_taper_box((0.0, -cd * 0.82, 0.684), 0.148, 0.048,
                                           (0.0, -cd * 0.76, 0.748), 0.132, 0.036),
                 (0, 0, 0.715), mats['wm_body'], arm, 'spine_02')

    # 背面肩胛/背脊区分条（+Y 背面识别：暗色垂直背缝 + 后肩轭）
    attach_bmesh('Mesh_back_panel', bm_taper_box((0.0, cd * 0.88, 0.568), 0.036, 0.016,
                                                 (0.0, cd * 0.91, 0.768), 0.136, 0.018),
                 (0, 0, 0.680), mats['wm_dark'], arm, 'spine_02')

    # 肩颈领区 + 正面醒目 V 字翻领与中襟/领带（-Y 正面超强辨识）
    attach_bmesh('Mesh_collar', bm_loft_rings([
        bm_oct_ring((0, 0, 0.765), cw * 1.05, cd * 0.94, cd * 0.88, 0.74),
        bm_oct_ring((0, 0, 0.818), nw * 1.15, nd * 1.05, nd * 0.96, 0.74),
    ]), (0, 0, 0.790), mats['wm_body'], arm, 'chest')
    attach_bmesh('Mesh_lapel', bm_taper_box((0.0, -cd * 1.00, 0.692), 0.054, 0.022,
                                            (0.0, -nd * 1.04, 0.820), 0.106, 0.028),
                 (0, 0, 0.765), mats['wm_white'], arm, 'chest')
    attach_bmesh('Mesh_placket', bm_taper_box((0.0, -cd * 0.96, 0.570), 0.026, 0.014,
                                              (0.0, -cd * 1.02, 0.740), 0.022, 0.014),
                 (0, 0, 0.660), mats['wm_dark'], arm, 'spine_02')
    attach_bmesh('Mesh_neck', bm_limb((0, 0, 0.814), (0, 0, 0.868), 0.038, 0.034, segments=8),
                 (0, 0, 0.818), mats['wm_face'], arm, 'neck_01')

    # 3. Synty Polygon 雕塑感头部：下颌线 -> 颧骨 -> 平直脸面 -> 浓眉檐 -> 眼白+黑瞳 -> 鼻梁 -> 立体耳
    hc = (0.0, -0.008, 0.922)
    attach_bmesh('Mesh_head', bm_loft_rings([
        bm_oct_ring((0.0, -0.012, 0.856), 0.036, 0.048, 0.034, 0.72),
        bm_oct_ring((0.0, -0.010, 0.878), 0.054, 0.066, 0.054, 0.72),
        bm_oct_ring((0.0, -0.008, 0.910), 0.062, 0.072, 0.068, 0.72),
        bm_oct_ring((0.0, -0.008, 0.948), 0.064, 0.072, 0.074, 0.72),
        bm_oct_ring((0.0, -0.006, 0.976), 0.056, 0.062, 0.068, 0.72),
        bm_oct_ring((0.0, -0.004, 0.994), 0.030, 0.034, 0.042, 0.72),
    ]), hc, mats['wm_face'], arm, 'head')
    # 立体楔形鼻梁（从鼻根直达鼻尖，侧面/3/4 一眼分清朝向）
    attach_bmesh('Mesh_nose', bm_taper_box((0.0, -0.084, 0.905), 0.018, 0.024,
                                           (0.0, -0.074, 0.938), 0.012, 0.014),
                 hc, mats['wm_face'], arm, 'head')
    # Polygon 招牌前突浓眉檐（阴影压眼眶）
    attach_bmesh('Mesh_brow', bm_box((0.0, -0.077, 0.943), (0.094, 0.022, 0.015)),
                 hc, mats['wm_hair'], arm, 'head')
    for s, sx in (('l', 1.0), ('r', -1.0)):
        # 眼白 + 黑瞳（纯白眼白与墨黑瞳孔高对比，远近都能一眼看到视线方向！）
        attach_bmesh(f'Mesh_eye_white_{s}', bm_box((sx * 0.024, -0.076, 0.924), (0.024, 0.014, 0.015)),
                     hc, mats['wm_white'], arm, 'head')
        attach_bmesh(f'Mesh_eye_{s}', bm_box((sx * 0.023, -0.080, 0.924), (0.013, 0.012, 0.014)),
                     hc, mats['wm_hair'], arm, 'head')
        # 左右切面耳朵（区分正面/侧面/背面）
        attach_bmesh(f'Mesh_ear_{s}', bm_box((sx * 0.068, 0.002, 0.914), (0.018, 0.026, 0.036)),
                     hc, mats['wm_face'], arm, 'head')

    # 4. Synty Polygon 贴头包覆发型（无悬浮方块，完整覆盖头顶与后脑，按发式切换）
    attach_bmesh('Mesh_hair_cap', bm_loft_rings([
        bm_oct_ring((0.0, 0.024, 0.874), 0.062, 0.014, 0.064, 0.74),
        bm_oct_ring((0.0, 0.014, 0.922), 0.068, 0.030, 0.072, 0.74),
        bm_oct_ring((0.0, 0.002, 0.954), 0.069, 0.056, 0.078, 0.74),
        bm_oct_ring((0.0, -0.004, 0.984), 0.060, 0.064, 0.072, 0.74),
        bm_oct_ring((0.0, -0.004, 1.004), 0.034, 0.038, 0.046, 0.74),
    ]), hc, mats['wm_hair'], arm, 'head')
    attach_bmesh('Mesh_hair_back', bm_taper_box((0.0, 0.054, 0.876), 0.096, 0.044,
                                                (0.0, 0.050, 0.962), 0.116, 0.046),
                 hc, mats['wm_hair'], arm, 'head')
    # 短发：斜切微蓬刘海扫额 + 左右鬓角
    attach_bmesh('Mesh_hair_short', bm_taper_box((0.0, -0.042, 0.956), 0.114, 0.048,
                                                 (0.0, -0.024, 0.996), 0.098, 0.060),
                 hc, mats['wm_hair'], arm, 'head')
    # 道士束发发髻 + 发簪 + 前额发箍束带
    attach_bmesh('Mesh_hair_bun', bm_loft_rings([
        bm_oct_ring((0.0, 0.012, 0.986), 0.036, 0.034, 0.034, 0.74),
        bm_oct_ring((0.0, 0.014, 1.022), 0.028, 0.026, 0.026, 0.74),
    ]), hc, mats['wm_hair'], arm, 'head')
    attach_bmesh('Mesh_hair_pin', bm_box((0.0, 0.014, 1.016), (0.096, 0.010, 0.008)),
                 hc, mats['wm_white'], arm, 'head')
    # 长发：顺滑厚实后披长发 + 两侧贴脸垂发
    attach_bmesh('Mesh_hair_long', bm_loft_rings([
        bm_oct_ring((0.0, 0.070, 0.735), 0.088, 0.024, 0.036, 0.72),
        bm_oct_ring((0.0, 0.062, 0.835), 0.082, 0.024, 0.038, 0.72),
        bm_oct_ring((0.0, 0.046, 0.945), 0.068, 0.022, 0.042, 0.72),
    ]), hc, mats['wm_hair'], arm, 'head')
    for s, sx in (('l', 1.0), ('r', -1.0)):
        attach_bmesh(f'Mesh_hair_side_{s}', bm_taper_box((sx * 0.062, -0.018, 0.840), 0.022, 0.030,
                                                          (sx * 0.064, -0.022, 0.955), 0.020, 0.032),
                     hc, mats['wm_hair'], arm, 'head')
    # 老者胡须（上唇髭 + 尖长山羊须）
    attach_bmesh('Mesh_beard', bm_taper_box((0.0, -0.068, 0.805), 0.024, 0.018,
                                            (0.0, -0.066, 0.892), 0.066, 0.030),
                 hc, mats['wm_face'], arm, 'head')

    # 5. Synty Polygon 手臂、衣袖与带拇指手掌
    for s, sx in (('l', 1.0), ('r', -1.0)):
        sh = (sx * sw, 0.0, 0.775)
        elb = (sx * (sw + 0.018), 0.015, 0.620)
        hd = (sx * (sw + 0.012), -0.025, 0.465)
        attach_bmesh(f'Mesh_sh_{s}', bm_loft_rings([
            bm_oct_ring((sh[0] - sx * 0.012, sh[1], sh[2] - 0.020), 0.040, 0.042, 0.042, 0.74),
            bm_oct_ring((sh[0], sh[1], sh[2] + 0.024), 0.036, 0.038, 0.038, 0.74),
        ]), sh, mats['wm_body'], arm, f'upperarm_{s}')
        attach_bmesh(f'Mesh_uarm_{s}', bm_limb(sh, elb, 0.038, 0.032, segments=6),
                     sh, mats['wm_body'], arm, f'upperarm_{s}')
        attach_bmesh(f'Mesh_elb_{s}', bm_ellipsoid(elb, (0.031, 0.031, 0.031), subdiv=1),
                     elb, mats['wm_dark'], arm, f'lowerarm_{s}')
        attach_bmesh(f'Mesh_larm_{s}', bm_limb(elb, hd, 0.031, 0.027, segments=6),
                     elb, mats['wm_body'], arm, f'lowerarm_{s}')
        cuff_p = (sx * (sw + 0.013), -0.019, 0.488)
        attach_bmesh(f'Mesh_cuff_{s}', bm_limb((cuff_p[0], cuff_p[1] + 0.004, cuff_p[2] + 0.022), cuff_p, 0.032, 0.033, segments=6),
                     elb, mats['wm_white'], arm, f'lowerarm_{s}')
        attach_bmesh(f'Mesh_hand_{s}', bm_box(hd, (0.024, 0.042, 0.056)),
                     hd, mats['wm_face'], arm, f'hand_{s}')
        attach_bmesh(f'Mesh_thumb_{s}', bm_box((hd[0] - sx * 0.006, hd[1] - 0.024, hd[2] + 0.008), (0.016, 0.020, 0.026)),
                     hd, mats['wm_face'], arm, f'hand_{s}')

        # 6. 下装裤腿、前护膝折面、长袍下摆与厚实靴子
        hp = (sx * hip_x, 0.0, 0.490)
        kn = (sx * hip_x, -0.015, 0.275)
        ak = (sx * hip_x, 0.0, 0.045)
        ft_c = (sx * hip_x, -0.034, 0.024)
        attach_bmesh(f'Mesh_thigh_{s}', bm_limb(hp, kn, 0.056, 0.043, segments=6),
                     hp, mats['wm_dark'], arm, f'thigh_{s}')
        attach_bmesh(f'Mesh_robe_{s}', bm_loft_rings([
            bm_oct_ring((sx * hip_x, -0.006, 0.320), 0.068, 0.082, 0.080, 0.72),
            bm_oct_ring((sx * hip_x, 0.0, 0.495), 0.060, 0.072, 0.070, 0.72),
        ]), hp, mats['wm_body'], arm, f'thigh_{s}')
        attach_bmesh(f'Mesh_knee_{s}', bm_box((kn[0], kn[1] - 0.018, kn[2]), (0.062, 0.048, 0.052)),
                     kn, mats['wm_dark'], arm, f'calf_{s}')
        attach_bmesh(f'Mesh_calf_{s}', bm_limb(kn, ak, 0.043, 0.032, segments=6),
                     kn, mats['wm_dark'], arm, f'calf_{s}')
        attach_bmesh(f'Mesh_boot_{s}', bm_limb((sx * hip_x, -0.006, 0.155), ak, 0.042, 0.036, segments=6),
                     kn, mats['wm_hair'], arm, f'calf_{s}')
        attach_bmesh(f'Mesh_foot_{s}', bm_taper_box((ft_c[0], ft_c[1], 0.014), 0.066, 0.132,
                                                    (ft_c[0], ft_c[1] + 0.012, 0.044), 0.058, 0.098),
                     ak, mats['wm_hair'], arm, f'foot_{s}')

    # 长袍后片（outfit='robe' 时与 Mesh_robe_l/r 同步启用，增强背面长衫剪影）
    attach_bmesh('Mesh_robe_back', bm_taper_box((0.0, 0.054, 0.300), 0.210, 0.044,
                                                (0.0, 0.046, 0.510), 0.186, 0.046),
                 (0, 0, 0.490), mats['wm_body'], arm, 'pelvis')

    export_rig(arm, os.path.join(OUT_DIR, 'humanoid.glb'))


# ---------------------------------------------------------------------------
# 2. Fox / Quadruped (ref H=1.0, ref aspect W=0.865, L=1.442, front=-Y)
# ---------------------------------------------------------------------------
def build_fox_rig():
    clear_scene()
    mats = make_materials()
    arm, arm_data = new_armature('RigFox')
    w, l, h = 0.865, 1.442, 1.0

    # Standing spine height 0.46, hip=+0.22*l (back), chest=-0.22*l (front)
    waist = Vector((0.0, 0.0, 0.45))
    hip = Vector((0.0, 0.21 * l, 0.44))
    chest = Vector((0.0, -0.22 * l, 0.46))
    neck_base = chest + Vector((0.0, -0.04 * l, 0.04))
    neck_top = neck_base + Vector((0.0, -0.18, 0.21))
    head_c = neck_top + Vector((0.0, -0.05 * l, 0.03))
    sh_x = 0.155 * w
    hip_x = 0.150 * w

    # Spine split at waist=(0,0,0.45): pelvis -> (hips, chest) BOTH pivot cleanly at waist so rearing/sitting never tear the torso
    bones = [
        ('pelvis', None, tuple(waist)),
        ('hips', 'pelvis', tuple(waist)),
        ('chest', 'pelvis', tuple(waist)),
        ('neck', 'chest', tuple(neck_base)),
        ('head', 'neck', tuple(neck_top)),
        ('ear_l', 'head', (head_c.x + 0.065 * w, head_c.y + 0.01 * l, head_c.z + 0.06)),
        ('ear_r', 'head', (head_c.x - 0.065 * w, head_c.y + 0.01 * l, head_c.z + 0.06)),
    ]
    for s, sx in (('l', 1.0), ('r', -1.0)):
        sh = (sx * sh_x, chest.y, chest.z - 0.04)
        elb = (sx * sh_x, chest.y + 0.04, 0.22)
        fpaw = (sx * sh_x, chest.y - 0.02, 0.025)
        hp = (sx * hip_x, hip.y, hip.z - 0.02)
        kn = (sx * hip_x, hip.y - 0.06, 0.22)
        bpaw = (sx * hip_x, hip.y + 0.04, 0.025)
        bones.extend([
            (f'fl_u_{s}', 'chest', sh),
            (f'fl_l_{s}', f'fl_u_{s}', elb),
            (f'fl_paw_{s}', f'fl_l_{s}', fpaw),
            (f'bl_u_{s}', 'hips', hp),
            (f'bl_l_{s}', f'bl_u_{s}', kn),
            (f'bl_paw_{s}', f'bl_l_{s}', bpaw),
        ])

    # 9 tail chains (k=0..8) attached cleanly at rump base (+Y back)
    tail_root = hip + Vector((0.0, 0.04 * l, 0.04))
    t0, t1, t2 = 0.15 * l, 0.23 * l, 0.22 * l
    for k in range(9):
        p0 = tail_root
        p1 = p0 + Vector((0.0, t0 * 0.92, t0 * 0.38))
        p2 = p1 + Vector((0.0, t1 * 0.85, t1 * 0.52))
        bones.extend([
            (f'tail_{k}_0', 'hips', tuple(p0)),
            (f'tail_{k}_1', f'tail_{k}_0', tuple(p1)),
            (f'tail_{k}_2', f'tail_{k}_1', tuple(p2)),
        ])
    add_bones(arm, arm_data, bones)

    # Meshes: rump & chest share waist pivot cleanly, plus Mesh_waist joint ball so extreme bend has zero seam
    attach_bmesh('Mesh_waist', bm_ellipsoid(waist, (0.145 * w, 0.11 * l, 0.105)),
                 tuple(waist), mats['wm_dark'], arm, 'pelvis')
    attach_bmesh('Mesh_rump', bm_ring_prism(hip + Vector((0.0, 0.05 * l, 0.0)), (0.18 * w, 0, 0), (0, 0, 0.105),
                                            waist - Vector((0.0, 0.03 * l, 0.0)), (0.145 * w, 0, 0), (0, 0, 0.098)),
                 tuple(waist), mats['wm_dark'], arm, 'hips')
    attach_bmesh('Mesh_chest', bm_ring_prism(waist + Vector((0.0, 0.03 * l, 0.0)), (0.145 * w, 0, 0), (0, 0, 0.098),
                                             chest, (0.20 * w, 0, 0), (0, 0, 0.135)),
                 tuple(waist), mats['wm_body'], arm, 'chest')
    ruff_c = chest + Vector((0.0, -0.05 * l, 0.0))
    attach_bmesh('Mesh_fox_ruff', bm_ellipsoid(ruff_c, (0.21 * w, 0.10 * l, 0.13)),
                 tuple(waist), mats['wm_face'], arm, 'chest')

    attach_bmesh('Mesh_neck', bm_limb(neck_base, neck_top, 0.115 * w, 0.085 * w),
                 tuple(neck_base), mats['wm_body'], arm, 'neck')
    attach_bmesh('Mesh_head', bm_ellipsoid(head_c, (0.125 * w, 0.110 * l, 0.098), subdiv=1),
                 tuple(head_c), mats['wm_body'], arm, 'head')
    snout_tip = head_c + Vector((0.0, -0.175 * l, -0.022))
    attach_bmesh('Mesh_snout', bm_limb(head_c + Vector((0.0, -0.045 * l, -0.005)), snout_tip, 0.075 * w, 0.028 * w, segments=6),
                 tuple(head_c), mats['wm_face'], arm, 'head')
    attach_bmesh('Mesh_jaw', bm_limb(head_c + Vector((0.0, -0.055 * l, -0.044)), snout_tip + Vector((0.0, 0.015 * l, -0.024)), 0.054 * w, 0.020 * w, segments=5),
                 tuple(head_c), mats['wm_dark'], arm, 'head')
    attach_bmesh('Mesh_nose', bm_ellipsoid(snout_tip, (0.028 * w, 0.020 * l, 0.020)),
                 tuple(head_c), mats['wm_hair'], arm, 'head')
    for s, sx in (('l', 1.0), ('r', -1.0)):
        attach_bmesh(f'Mesh_brow_{s}', bm_box(head_c + Vector((sx * 0.062 * w, -0.078 * l, 0.048)), (0.046 * w, 0.026 * l, 0.016)),
                     tuple(head_c), mats['wm_hair'], arm, 'head')
        attach_bmesh(f'Mesh_eye_white_{s}', bm_box(head_c + Vector((sx * 0.064 * w, -0.080 * l, 0.028)), (0.040 * w, 0.020 * l, 0.024)),
                     tuple(head_c), mats['wm_white'], arm, 'head')
        attach_bmesh(f'Mesh_eye_{s}', bm_box(head_c + Vector((sx * 0.068 * w, -0.085 * l, 0.028)), (0.018 * w, 0.018 * l, 0.022)),
                     tuple(head_c), mats['wm_hair'], arm, 'head')
        attach_bmesh(f'Mesh_fang_{s}', bm_limb(snout_tip + Vector((sx * 0.022 * w, 0.022 * l, -0.006)),
                                               snout_tip + Vector((sx * 0.022 * w, 0.022 * l, -0.036)), 0.010 * w, 0.002 * w, segments=4),
                     tuple(head_c), mats['wm_white'], arm, 'head')
        attach_bmesh(f'Mesh_fox_cheek_{s}', bm_ellipsoid(head_c + Vector((sx * 0.105 * w, 0.01 * l, -0.018)), (0.060 * w, 0.058 * l, 0.054)),
                     tuple(head_c), mats['wm_face'], arm, 'head')
        eb = head_c + Vector((sx * 0.065 * w, 0.01 * l, 0.06))
        et = eb + Vector((sx * 0.035 * w, 0.01 * l, 0.175))
        attach_bmesh(f'Mesh_ear_{s}', bm_limb(eb, et, 0.048 * w, 0.008 * w, segments=4),
                     tuple(eb), mats['wm_dark'], arm, f'ear_{s}')
        attach_bmesh(f'Mesh_ear_in_{s}', bm_limb(eb + Vector((0, -0.020 * l, 0.01)), et + Vector((0, -0.012 * l, -0.02)), 0.026 * w, 0.005 * w, segments=4),
                     tuple(eb), mats['wm_face'], arm, f'ear_{s}')

        sh = Vector((sx * sh_x, chest.y, chest.z - 0.04))
        elb = Vector((sx * sh_x, chest.y + 0.04, 0.22))
        fpaw = Vector((sx * sh_x, chest.y - 0.02, 0.025))
        attach_bmesh(f'Mesh_flu_{s}', bm_limb(sh, elb, 0.058 * w, 0.044 * w), tuple(sh), mats['wm_body'], arm, f'fl_u_{s}')
        attach_bmesh(f'Mesh_fll_{s}', bm_limb(elb, fpaw, 0.042 * w, 0.034 * w), tuple(elb), mats['wm_dark'], arm, f'fl_l_{s}')
        attach_bmesh(f'Mesh_fpaw_{s}', bm_ellipsoid(fpaw, (0.045 * w, 0.048 * l, 0.024)), tuple(fpaw), mats['wm_dark'], arm, f'fl_paw_{s}')

        hp = Vector((sx * hip_x, hip.y, hip.z - 0.02))
        kn = Vector((sx * hip_x, hip.y - 0.06, 0.22))
        bpaw = Vector((sx * hip_x, hip.y + 0.04, 0.025))
        attach_bmesh(f'Mesh_blu_{s}', bm_limb(hp, kn, 0.066 * w, 0.048 * w), tuple(hp), mats['wm_dark'], arm, f'bl_u_{s}')
        attach_bmesh(f'Mesh_bll_{s}', bm_limb(kn, bpaw, 0.046 * w, 0.035 * w), tuple(kn), mats['wm_dark'], arm, f'bl_l_{s}')
        attach_bmesh(f'Mesh_bpaw_{s}', bm_ellipsoid(bpaw, (0.048 * w, 0.048 * l, 0.024)), tuple(bpaw), mats['wm_dark'], arm, f'bl_paw_{s}')

    for k in range(9):
        p0 = tail_root
        p1 = p0 + Vector((0.0, t0 * 0.92, t0 * 0.38))
        p2 = p1 + Vector((0.0, t1 * 0.85, t1 * 0.52))
        p3 = p2 + Vector((0.0, t2 * 0.94, t2 * 0.24))
        attach_bmesh(f'Mesh_tail_{k}_a', bm_limb(p0, p1, 0.055 * w, 0.115 * w), tuple(p0), mats['wm_body'], arm, f'tail_{k}_0')
        attach_bmesh(f'Mesh_tail_{k}_b', bm_limb(p1, p2, 0.115 * w, 0.125 * w), tuple(p1), mats['wm_body'], arm, f'tail_{k}_1')
        attach_bmesh(f'Mesh_tail_{k}_c', bm_limb(p2, p3, 0.125 * w, 0.024 * w), tuple(p2), mats['wm_face'], arm, f'tail_{k}_2')

    export_rig(arm, os.path.join(OUT_DIR, 'fox.glb'))


# ---------------------------------------------------------------------------
# 3. Golem (ref H=1.0, aspect W=0.50, L=0.32, front=-Y, left=+X)
# ---------------------------------------------------------------------------
def build_golem_rig():
    clear_scene()
    mats = make_materials()
    arm, arm_data = new_armature('RigGolem')
    w, l = 0.50, 0.32
    sw, ww, hw = 0.34 * w, 0.21 * w, 0.25 * w
    cd, wd = 0.42 * l, 0.28 * l
    hip_x = 0.16 * w

    bones = [
        ('pelvis', None, (0.0, 0.0, 0.39)),
        ('waist', 'pelvis', (0.0, 0.0, 0.48)),
        ('chest', 'waist', (0.0, 0.0, 0.53)),
        ('head', 'chest', (0.0, -0.03 * l, 0.85)),
    ]
    for s, sx in (('l', 1.0), ('r', -1.0)):
        bones.extend([
            (f'sh_{s}', 'chest', (sx * sw, -0.02 * l, 0.80)),
            (f'uarm_{s}', f'sh_{s}', (sx * sw, -0.02 * l, 0.80)),
            (f'larm_{s}', f'uarm_{s}', (sx * (sw + 0.02 * w), 0.03, 0.48)),
            (f'hand_{s}', f'larm_{s}', (sx * (sw + 0.04 * w), -0.05, 0.14)),
            (f'thigh_{s}', 'pelvis', (sx * hip_x, 0.0, 0.39)),
            (f'calf_{s}', f'thigh_{s}', (sx * hip_x, -0.02, 0.21)),
            (f'foot_{s}', f'calf_{s}', (sx * hip_x, 0.0, 0.03)),
        ])
    add_bones(arm, arm_data, bones)

    attach_bmesh('Mesh_pelvis', bm_ring_prism((0, 0, 0.36), (hw, 0, 0), (0, -wd * 1.05, 0),
                                              (0, 0, 0.48), (ww, 0, 0), (0, -wd, 0), segments=6),
                 (0, 0, 0.42), mats['wm_dark'], arm, 'pelvis')
    attach_bmesh('Mesh_waist', bm_ring_prism((0, 0, 0.48), (ww * 0.78, 0, 0), (0, -wd * 0.78, 0),
                                             (0, 0, 0.53), (ww * 0.86, 0, 0), (0, -wd * 0.85, 0), segments=6),
                 (0, 0, 0.505), mats['wm_dark'], arm, 'waist')
    attach_bmesh('Mesh_torso', bm_ring_prism((0, 0, 0.53), (ww * 1.05, 0, 0), (0, -wd, 0),
                                             (0, -0.03 * l, 0.85), (sw, 0, 0), (0, -cd, 0), segments=6),
                 (0, 0, 0.69), mats['wm_body'], arm, 'chest')
    # Core on chest (-Y front)
    core0 = (0.0, -cd * 0.88 - 0.015 * l, 0.706)
    core1 = (0.0, core0[1] - 0.06 * l, 0.706)
    core2 = (0.0, core1[1] - 0.025 * l, 0.706)
    attach_bmesh('Mesh_core_rim', bm_limb(core0, core1, 0.11, 0.105, segments=12), (0, 0, 0.706), mats['wm_dark'], arm, 'chest')
    attach_bmesh('Mesh_core_disc', bm_limb(core1, core2, 0.08, 0.075, segments=12), (0, 0, 0.706), mats['wm_face'], arm, 'chest')

    # Square wooden mask head with dark visor cavity & glowing eye blocks (-Y front)
    hc = (0.0, -0.05 * l, 0.92)
    attach_bmesh('Mesh_neck', bm_limb((0, -0.03 * l, 0.85), (0, -0.05 * l, 0.87), 0.09 * w, 0.08 * w, segments=6),
                 (0, -0.04 * l, 0.86), mats['wm_dark'], arm, 'head')
    attach_bmesh('Mesh_head', bm_box(hc, (0.17 * w, 0.18 * l, 0.135)), hc, mats['wm_body'], arm, 'head')
    attach_bmesh('Mesh_face', bm_box((0.0, -0.145 * l, 0.916), (0.15 * w, 0.04 * l, 0.108)), hc, mats['wm_face'], arm, 'head')
    attach_bmesh('Mesh_visor', bm_box((0.0, -0.160 * l, 0.935), (0.14 * w, 0.025 * l, 0.032)), hc, mats['wm_hair'], arm, 'head')
    for s, sx in (('l', 1.0), ('r', -1.0)):
        attach_bmesh(f'Mesh_eye_{s}', bm_box((sx * 0.042 * w, -0.174 * l, 0.935), (0.036 * w, 0.016 * l, 0.018)),
                     hc, mats['wm_face'], arm, 'head')
    attach_bmesh('Mesh_jaw', bm_box((0.0, -0.152 * l, 0.868), (0.12 * w, 0.04 * l, 0.026)), hc, mats['wm_dark'], arm, 'head')
    attach_bmesh('Mesh_brow', bm_box((0.0, -0.138 * l, 0.980), (0.185 * w, 0.09 * l, 0.030)), hc, mats['wm_dark'], arm, 'head')

    for s, sx in (('l', 1.0), ('r', -1.0)):
        sh = (sx * sw, -0.02 * l, 0.80)
        pc = (sx * (sw + 0.05 * w), -0.02 * l, 0.85)
        elb = (sx * (sw + 0.02 * w), 0.03, 0.48)
        hd = (sx * (sw + 0.04 * w), -0.05, 0.14)
        attach_bmesh(f'Mesh_pauldron_{s}', bm_box(pc, (0.22 * w, 0.36 * l, 0.14)), sh, mats['wm_dark'], arm, f'sh_{s}')
        attach_bmesh(f'Mesh_sh_ring_{s}', bm_limb((sh[0] - 0.04 * w, sh[1], sh[2]), (sh[0] + 0.04 * w, sh[1], sh[2]), 0.075 * w, 0.075 * w, segments=10),
                     sh, mats['wm_dark'], arm, f'uarm_{s}')
        attach_bmesh(f'Mesh_uarm_{s}', bm_limb(sh, elb, 0.082 * w, 0.072 * w, segments=6), sh, mats['wm_body'], arm, f'uarm_{s}')
        attach_bmesh(f'Mesh_elb_ring_{s}', bm_limb((elb[0] - 0.04 * w, elb[1], elb[2]), (elb[0] + 0.04 * w, elb[1], elb[2]), 0.072 * w, 0.072 * w, segments=10),
                     elb, mats['wm_dark'], arm, f'larm_{s}')
        attach_bmesh(f'Mesh_larm_{s}', bm_limb(elb, hd, 0.078 * w, 0.088 * w, segments=6), elb, mats['wm_body'], arm, f'larm_{s}')
        attach_bmesh(f'Mesh_fist_{s}', bm_box(hd, (0.16 * w, 0.14 * l, 0.11)), hd, mats['wm_dark'], arm, f'hand_{s}')

        hp = (sx * hip_x, 0.0, 0.39)
        kn = (sx * hip_x, -0.02, 0.21)
        ak = (sx * hip_x, 0.0, 0.03)
        attach_bmesh(f'Mesh_thigh_{s}', bm_limb(hp, kn, 0.115 * w, 0.098 * w, segments=6), hp, mats['wm_body'], arm, f'thigh_{s}')
        attach_bmesh(f'Mesh_knee_ring_{s}', bm_limb((kn[0] - 0.05 * w, kn[1], kn[2]), (kn[0] + 0.05 * w, kn[1], kn[2]), 0.095 * w, 0.095 * w, segments=10),
                     kn, mats['wm_dark'], arm, f'calf_{s}')
        attach_bmesh(f'Mesh_calf_{s}', bm_limb(kn, ak, 0.102 * w, 0.092 * w, segments=6), kn, mats['wm_dark'], arm, f'calf_{s}')
        attach_bmesh(f'Mesh_foot_{s}', bm_box((ak[0], ak[1] - 0.04 * l, 0.0275), (0.17 * w, 0.24 * l, 0.055)), ak, mats['wm_dark'], arm, f'foot_{s}')

    export_rig(arm, os.path.join(OUT_DIR, 'golem.glb'))


# ---------------------------------------------------------------------------
# 4. Hydra / Serpent (ref H=1.0, aspect W=0.786, L=1.143, front=-Y)
# ---------------------------------------------------------------------------
def build_hydra_rig():
    clear_scene()
    mats = make_materials()
    arm, arm_data = new_armature('RigHydra')
    w, l = 0.786, 1.143
    rx, ry = 0.36 * l, 0.38 * w
    tube_r = max(0.08 * min(w, l), 0.072)

    steps = 18
    coil_pts = []
    for i in range(steps + 1):
        t = i / steps
        ang = t * 1.75 * 2.0 * math.pi + math.pi
        rs = 1.0 * (1.0 - 0.35 * t)
        # front is -Y, so forward cos->-y, side sin->x
        coil_pts.append(Vector((math.sin(ang) * ry * rs, -math.cos(ang) * rx * rs, tube_r + t * 0.24)))

    n0 = Vector((0.0, 0.06 * l, 0.44))
    n1 = Vector((0.0, -0.04 * l, 0.65))
    neck_top = Vector((0.0, -0.10 * l, 0.82))

    bones = [
        ('coil_base', None, (0.0, 0.0, tube_r)),
        ('neck_0', 'coil_base', tuple(coil_pts[-1])),
        ('neck_1', 'neck_0', tuple(n0)),
        ('neck_fork', 'neck_1', tuple(n1)),
    ]
    for k in range(4):
        bones.extend([
            (f'neck_br_{k}', 'neck_fork', tuple(n1)),
            (f'head_{k}', f'neck_br_{k}', tuple(neck_top)),
        ])
    add_bones(arm, arm_data, bones)

    for i in range(steps):
        r0 = tube_r * (1.0 - 0.16 * (i / steps))
        r1 = tube_r * (1.0 - 0.16 * ((i + 1) / steps))
        mat = mats['wm_body'] if i % 2 == 0 else mats['wm_dark']
        attach_bmesh(f'Mesh_coil_{i}', bm_limb(coil_pts[i], coil_pts[i + 1], r0, r1), (0, 0, tube_r), mat, arm, 'coil_base')

    attach_bmesh('Mesh_neck_a', bm_limb(coil_pts[-1], n0, tube_r * 0.88, tube_r * 0.80), tuple(coil_pts[-1]), mats['wm_body'], arm, 'neck_0')
    attach_bmesh('Mesh_neck_b', bm_limb(n0, n1, tube_r * 0.80, tube_r * 0.74), tuple(n0), mats['wm_body'], arm, 'neck_1')

    for k in range(4):
        hb = neck_top + Vector((0.0, -0.02 * l, 0.03))
        hm = hb + Vector((0.0, -0.13 * l, 0.01))
        ht = hb + Vector((0.0, -0.29 * l, -0.03))
        attach_bmesh(f'Mesh_br_{k}', bm_limb(n1, neck_top, tube_r * 0.68, tube_r * 0.54), tuple(n1), mats['wm_body'], arm, f'neck_br_{k}')
        attach_bmesh(f'Mesh_head_b_{k}', bm_ring_prism(hb, (0.115 * w, 0, 0), (0, 0, 0.062),
                                                       hm, (0.145 * w, 0, 0), (0, 0, 0.072), segments=6),
                     tuple(neck_top), mats['wm_dark'], arm, f'head_{k}')
        attach_bmesh(f'Mesh_head_f_{k}', bm_ring_prism(hm, (0.145 * w, 0, 0), (0, 0, 0.072),
                                                       ht, (0.040 * w, 0, 0), (0, 0, 0.028), segments=6),
                     tuple(neck_top), mats['wm_face'], arm, f'head_{k}')
        attach_bmesh(f'Mesh_nostril_{k}', bm_box(ht + Vector((0.0, 0.02 * l, 0.022)), (0.046 * w, 0.025 * l, 0.016)),
                     tuple(neck_top), mats['wm_hair'], arm, f'head_{k}')
        for s_tag, sx in (('l', 1.0), ('r', -1.0)):
            attach_bmesh(f'Mesh_eye_{k}_{s_tag}', bm_box(hm + Vector((sx * 0.092 * w, -0.045 * l, 0.038)), (0.044 * w, 0.048 * l, 0.028)),
                         tuple(neck_top), mats['wm_hair'], arm, f'head_{k}')
            attach_bmesh(f'Mesh_crest_{k}_{s_tag}', bm_box(hm + Vector((sx * 0.085 * w, 0.020 * l, 0.068)), (0.036 * w, 0.085 * l, 0.024)),
                         tuple(neck_top), mats['wm_body'], arm, f'head_{k}')
            attach_bmesh(f'Mesh_fang_{k}_{s_tag}', bm_limb(ht + Vector((sx * 0.026 * w, 0.03 * l, -0.01)), ht + Vector((sx * 0.026 * w, 0.03 * l, -0.048)), 0.012 * w, 0.003 * w, segments=4),
                         tuple(neck_top), mats['wm_face'], arm, f'head_{k}')
        tb = ht + Vector((0.0, 0.0, -0.015))
        tm = tb + Vector((0.0, -0.08 * l, 0.0))
        attach_bmesh(f'Mesh_tongue_{k}_m', bm_limb(tb, tm, 0.016 * w, 0.010 * w, segments=4), tuple(neck_top), mats['wm_face'], arm, f'head_{k}')
        for s_tag, sx in (('l', 1.0), ('r', -1.0)):
            attach_bmesh(f'Mesh_tongue_{k}_{s_tag}', bm_limb(tm, tm + Vector((sx * 0.035 * w, -0.045 * l, 0.0)), 0.009 * w, 0.004 * w, segments=4),
                         tuple(neck_top), mats['wm_face'], arm, f'head_{k}')

    export_rig(arm, os.path.join(OUT_DIR, 'hydra.glb'))


# ---------------------------------------------------------------------------
# 5. Flying (ref H=1.0, aspect W=1.45, L=1.10, front=-Y, wings extend along +-X)
# ---------------------------------------------------------------------------
def build_flying_rig():
    clear_scene()
    mats = make_materials()
    arm, arm_data = new_armature('RigFlying')
    w, l = 1.45, 1.10
    bz = 0.50

    bones = [
        ('body', None, (0.0, 0.0, bz)),
        ('neck', 'body', (0.0, -0.18 * l, bz + 0.04)),
        ('head', 'neck', (0.0, -0.30 * l, bz + 0.08)),
        ('tail', 'body', (0.0, 0.22 * l, bz - 0.02)),
    ]
    for s, sx in (('l', 1.0), ('r', -1.0)):
        bones.extend([
            (f'wing_in_{s}', 'body', (sx * 0.10 * w, -0.04 * l, bz + 0.05)),
            (f'wing_out_{s}', f'wing_in_{s}', (sx * 0.30 * w, 0.0, bz + 0.05)),
            (f'leg_{s}', 'body', (sx * 0.08 * w, 0.02 * l, bz - 0.10)),
        ])
    add_bones(arm, arm_data, bones)

    tail_c = (0.0, 0.34 * l, bz - 0.04)
    mid_c = (0.0, 0.0, bz)
    head_c = (0.0, -0.30 * l, bz + 0.08)
    beak_t = (0.0, -0.45 * l, bz + 0.04)
    attach_bmesh('Mesh_body_b', bm_ring_prism((0, 0.22 * l, bz - 0.02), (0.06 * w, 0, 0), (0, 0, 0.05),
                                             mid_c, (0.12 * w, 0, 0), (0, 0, 0.12)),
                 (0, 0, bz), mats['wm_dark'], arm, 'body')
    attach_bmesh('Mesh_body_f', bm_ring_prism(mid_c, (0.12 * w, 0, 0), (0, 0, 0.12),
                                             (0, -0.18 * l, bz + 0.04), (0.07 * w, 0, 0), (0, 0, 0.08)),
                 (0, 0, bz), mats['wm_body'], arm, 'body')
    attach_bmesh('Mesh_tail', bm_ring_prism((0, 0.22 * l, bz - 0.02), (0.06 * w, 0, 0), (0, 0, 0.04),
                                            tail_c, (0.14 * w, 0, 0), (0, 0, 0.015), segments=4),
                 (0, 0.22 * l, bz - 0.02), mats['wm_dark'], arm, 'tail')
    attach_bmesh('Mesh_neck', bm_limb((0, -0.18 * l, bz + 0.04), head_c, 0.065 * w, 0.045 * w),
                 (0, -0.18 * l, bz + 0.04), mats['wm_body'], arm, 'neck')
    attach_bmesh('Mesh_head', bm_ellipsoid(head_c, (0.055 * w, 0.07 * l, 0.06), subdiv=1),
                 head_c, mats['wm_body'], arm, 'head')
    attach_bmesh('Mesh_crest', bm_limb((head_c[0], head_c[1], head_c[2] + 0.04), (head_c[0], head_c[1] + 0.14 * l, head_c[2] + 0.09), 0.030 * w, 0.008 * w, segments=4),
                 head_c, mats['wm_dark'], arm, 'head')
    for s, sx in (('l', 1.0), ('r', -1.0)):
        attach_bmesh(f'Mesh_eye_{s}', bm_box((sx * 0.042 * w, head_c[1] - 0.042 * l, head_c[2] + 0.016), (0.018 * w, 0.020 * l, 0.018)),
                     head_c, mats['wm_hair'], arm, 'head')
    attach_bmesh('Mesh_beak', bm_limb(head_c, beak_t, 0.04 * w, 0.010 * w, segments=6),
                 head_c, mats['wm_face'], arm, 'head')

    for s, sx in (('l', 1.0), ('r', -1.0)):
        w0 = (sx * 0.10 * w, -0.04 * l, bz + 0.05)
        w1 = (sx * 0.30 * w, 0.0, bz + 0.05)
        w2 = (sx * 0.48 * w, 0.14 * l, bz + 0.02)
        attach_bmesh(f'Mesh_wing_in_{s}', bm_ring_prism(w0, (0, 0.10 * l, 0), (0, 0, 0.03),
                                                        w1, (0, 0.08 * l, 0), (0, 0, 0.025), segments=4),
                     w0, mats['wm_body'], arm, f'wing_in_{s}')
        attach_bmesh(f'Mesh_wing_out_{s}', bm_ring_prism(w1, (0, 0.08 * l, 0), (0, 0, 0.025),
                                                         w2, (0, 0.04 * l, 0), (0, 0, 0.015), segments=4),
                     w1, mats['wm_dark'], arm, f'wing_out_{s}')
        lg0 = (sx * 0.08 * w, 0.02 * l, bz - 0.10)
        lg1 = (sx * 0.08 * w, 0.0, 0.03)
        attach_bmesh(f'Mesh_leg_{s}', bm_limb(lg0, lg1, 0.024 * w, 0.016 * w, segments=6),
                     lg0, mats['wm_dark'], arm, f'leg_{s}')
        attach_bmesh(f'Mesh_claw_{s}', bm_limb((lg1[0], 0.02, 0.02), (lg1[0], -0.06, 0.02), 0.020 * w, 0.014 * w, segments=4),
                     lg1, mats['wm_dark'], arm, f'leg_{s}')

    export_rig(arm, os.path.join(OUT_DIR, 'flying.glb'))


# ---------------------------------------------------------------------------
# Shared Rig Pose & Gesture Dictionary (degrees, Blender bone-local == Three.js glTF Euler XYZ)
# Note sign convention:
#   +rx bends UP-pointing bone (+Z) FORWARD (-Y); -rx bends DOWN-pointing limb (-Z) FORWARD (-Y)!
#   +ry yaws CCW from above (-Y -> +X); +rz banks left down / side-tilt around -Y.
# ---------------------------------------------------------------------------
POSES_SPEC = {
    "templates": {
        "humanoid": {
            "glb": "humanoid.glb",
            "defaultHeight": 1.70,
            "poses": {
                "standing": {},
                "walking": {
                    "pelvis": [4, 0, 0],
                    "spine_01": [4, -4, 0],
                    "spine_02": [4, 6, 0],
                    "head": [-6, -2, 0],
                    "upperarm_l": [20, 0, -4],
                    "lowerarm_l": [-18, 0, 0],
                    "upperarm_r": [-24, 0, 4],
                    "lowerarm_r": [-28, 0, 0],
                    "thigh_l": [-24, 0, 3],
                    "calf_l": [22, 0, 0],
                    "foot_l": [4, 0, 0],
                    "thigh_r": [18, 0, -3],
                    "calf_r": [26, 0, 0],
                    "foot_r": [-24, 0, 0],
                },
                "combat": {
                    "pelvis": [8, 18, 0],
                    "spine_01": [8, -10, 0],
                    "spine_02": [6, -12, 0],
                    "neck_01": [-8, 8, 0],
                    "head": [-8, 14, 0],
                    "upperarm_l": [-56, 14, -14],
                    "lowerarm_l": [-76, 0, 22],
                    "upperarm_r": [-44, -18, 16],
                    "lowerarm_r": [-84, 0, -18],
                    "thigh_l": [-34, 0, 10],
                    "calf_l": [54, 0, 0],
                    "foot_l": [-20, 0, 0],
                    "thigh_r": [12, 18, -10],
                    "calf_r": [32, 0, 0],
                    "foot_r": [-36, 0, 0],
                },
                "kneeling": {
                    "pelvis": [10, 0, 0],
                    "spine_01": [8, 0, 0],
                    "spine_02": [6, 0, 0],
                    "neck_01": [-10, 0, 0],
                    "head": [-12, 0, 0],
                    "upperarm_l": [-34, 0, -6],
                    "lowerarm_l": [-44, 0, 10],
                    "upperarm_r": [-24, 0, 8],
                    "lowerarm_r": [-42, 0, -8],
                    "thigh_l": [-84, 0, 6],
                    "calf_l": [90, 0, 0],
                    "foot_l": [-14, 0, 0],
                    "thigh_r": [8, 0, -6],
                    "calf_r": [94, 0, 0],
                    "foot_r": [68, 0, 0],
                },
                "crouching": {
                    "pelvis": [14, 0, 0],
                    "spine_01": [10, 0, 0],
                    "spine_02": [8, 0, 0],
                    "neck_01": [-14, 0, 0],
                    "head": [-14, 0, 0],
                    "upperarm_l": [-22, 0, -6],
                    "upperarm_r": [-22, 0, 6],
                    "lowerarm_l": [-28, 0, 0],
                    "lowerarm_r": [-28, 0, 0],
                    "thigh_l": [-62, 0, 6],
                    "thigh_r": [-62, 0, -6],
                    "calf_l": [104, 0, 0],
                    "calf_r": [104, 0, 0],
                    "foot_l": [-56, 0, 0],
                    "foot_r": [-56, 0, 0],
                },
                "sitting": {
                    "pelvis": [-4, 0, 0],
                    "spine_01": [4, 0, 0],
                    "upperarm_l": [-20, 0, -4],
                    "upperarm_r": [-20, 0, 4],
                    "lowerarm_l": [-46, 0, 8],
                    "lowerarm_r": [-46, 0, -8],
                    "thigh_l": [-88, 0, 4],
                    "thigh_r": [-88, 0, -4],
                    "calf_l": [90, 0, 0],
                    "calf_r": [90, 0, 0],
                    "foot_l": [-2, 0, 0],
                    "foot_r": [-2, 0, 0],
                },
                "lying": {
                    "pelvis": [-90, 0, 0],
                    "spine_01": [4, 0, 0],
                    "spine_02": [4, 0, 0],
                    "neck_01": [10, 0, 0],
                    "head": [10, 0, 0],
                    "upperarm_l": [4, 0, 8],
                    "lowerarm_l": [20, 0, 0],
                    "upperarm_r": [4, 0, -8],
                    "lowerarm_r": [20, 0, 0],
                    "thigh_l": [0, 0, -2],
                    "thigh_r": [0, 0, 2],
                    "calf_l": [6, 0, 0],
                    "calf_r": [6, 0, 0],
                },
            },
            "gestures": {
                "rest": {},
                "hold": {
                    "upperarm_l": [-22, -16, 4],
                    "lowerarm_l": [-18, 0, 0],
                    "upperarm_r": [-22, 16, -4],
                    "lowerarm_r": [-18, 0, 0],
                },
                "raise": {
                    "upperarm_r": [-88, 0, 10],
                    "lowerarm_r": [-48, 0, -24],
                },
            },
            "bodyMasks": {
                "root": ["pelvis"],
                "lower": ["pelvis", "thigh_l", "calf_l", "foot_l", "thigh_r", "calf_r", "foot_r"],
                "torso": ["spine_01", "spine_02", "spine_03"],
                "head": ["neck_01", "head"],
                "upper": ["spine_01", "spine_02", "spine_03", "neck_01", "head", "clavicle_l", "upperarm_l", "lowerarm_l", "hand_l", "clavicle_r", "upperarm_r", "lowerarm_r", "hand_r"],
                "arms": ["clavicle_l", "upperarm_l", "lowerarm_l", "hand_l", "clavicle_r", "upperarm_r", "lowerarm_r", "hand_r"],
                "arm_l": ["clavicle_l", "upperarm_l", "lowerarm_l", "hand_l"],
                "arm_r": ["clavicle_r", "upperarm_r", "lowerarm_r", "hand_r"],
                "hand_l": ["hand_l", "thumb_01_l", "thumb_02_l", "index_01_l", "index_02_l", "fingers_01_l", "fingers_02_l"],
                "hand_r": ["hand_r", "thumb_01_r", "thumb_02_r", "index_01_r", "index_02_r", "fingers_01_r", "fingers_02_r"],
                "hands": ["hand_l", "thumb_01_l", "thumb_02_l", "index_01_l", "index_02_l", "fingers_01_l", "fingers_02_l", "hand_r", "thumb_01_r", "thumb_02_r", "index_01_r", "index_02_r", "fingers_01_r", "fingers_02_r"],
            },
            "lowerPoses": {
                "stand": {},
                "sit": {
                    "pelvis": [-4, 0, 0],
                    "thigh_l": [-82, 16, -24],
                    "calf_l": [96, 0, 0],
                    "foot_l": [12, 0, 0],
                    "thigh_r": [-82, -16, 24],
                    "calf_r": [96, 0, 0],
                    "foot_r": [12, 0, 0],
                },
                "lie": {
                    "pelvis": [-90, 0, 0],
                    "thigh_l": [0, 0, -2],
                    "calf_l": [6, 0, 0],
                    "thigh_r": [0, 0, 2],
                    "calf_r": [6, 0, 0],
                },
                "lie_bent": {
                    "pelvis": [-90, 0, 0],
                    "thigh_l": [-28, 0, -4],
                    "calf_l": [56, 0, 0],
                    "thigh_r": [-24, 0, 4],
                    "calf_r": [48, 0, 0],
                },
            },
            "upperPoses": {
                "rest": {
                    "spine_01": [2, 0, 0],
                    "upperarm_l": [2, 0, 4],
                    "lowerarm_l": [12, 0, 0],
                    "upperarm_r": [2, 0, -4],
                    "lowerarm_r": [12, 0, 0],
                },
                "lie_rest": {
                    "upperarm_l": [4, 0, 8],
                    "lowerarm_l": [20, 0, 0],
                    "upperarm_r": [4, 0, -8],
                    "lowerarm_r": [20, 0, 0],
                },
                "chest_clutch": {
                    "upperarm_l": [4, 0, 8],
                    "lowerarm_l": [20, 0, 0],
                    "upperarm_r": [2, 50, -10],
                    "lowerarm_r": [-16, 0, 0],
                    "hand_r": [22, 0, 0],
                },
                "carry_waist": {
                    "spine_01": [4, 0, 0],
                    "upperarm_l": [-22, -16, 4],
                    "lowerarm_l": [-18, 0, 0],
                    "upperarm_r": [-22, 16, -4],
                    "lowerarm_r": [-18, 0, 0],
                },
                "carry_chest": {
                    "spine_01": [3, 0, 0],
                    "upperarm_l": [-28, -20, 4],
                    "lowerarm_l": [-36, 0, 0],
                    "upperarm_r": [-28, 20, -4],
                    "lowerarm_r": [-36, 0, 0],
                },
                "weapon_ready": {
                    "spine_01": [4, 0, 0],
                    "upperarm_l": [-18, -14, 10],
                    "lowerarm_l": [-28, 0, 0],
                    "upperarm_r": [-42, 12, -8],
                    "lowerarm_r": [-46, 0, 0],
                },
                "arms_crossed": {
                    "upperarm_l": [-20, -46, 8],
                    "lowerarm_l": [-58, 0, 0],
                    "upperarm_r": [-24, 48, -8],
                    "lowerarm_r": [-58, 0, 0],
                },
                "hands_behind": {
                    "upperarm_l": [24, 58, 12],
                    "lowerarm_l": [68, 0, 0],
                    "upperarm_r": [24, -58, -12],
                    "lowerarm_r": [68, 0, 0],
                },
                "point_r": {
                    "upperarm_l": [2, 0, 4],
                    "lowerarm_l": [12, 0, 0],
                    "upperarm_r": [-82, 4, -4],
                    "lowerarm_r": [12, 0, 0],
                },
            },
            "armPoses": {
                "rest": {"upperarm": [2, 0, 4], "lowerarm": [12, 0, 0]},
                "lie_rest": {"upperarm": [4, 0, 8], "lowerarm": [20, 0, 0]},
                "chest_clutch": {"upperarm": [2, -50, 10], "lowerarm": [-16, 0, 0], "hand": [22, 0, 0]},
                "carry_waist": {"upperarm": [-22, -16, 4], "lowerarm": [-18, 0, 0]},
                "carry_chest": {"upperarm": [-28, -20, 4], "lowerarm": [-36, 0, 0]},
                "weapon_ready": {"upperarm": [-42, -12, 8], "lowerarm": [-46, 0, 0]},
                "hold_blade_low": {"upperarm": [-6, -12, 10], "lowerarm": [16, 0, 0], "hand": [0, 0, 0]},
                "hold_blade_ready": {"upperarm": [-32, -10, 10], "lowerarm": [38, 0, 0], "hand": [-12, 0, 0]},
                "hold_blade_shoulder": {"upperarm": [-72, -18, 12], "lowerarm": [95, 0, 0], "hand": [15, 0, 0]},
                "hold_item": {"upperarm": [-18, -8, 6], "lowerarm": [52, 0, 0], "hand": [0, 0, 0]},
                "raise": {"upperarm": [-88, 0, 10], "lowerarm": [-24, 0, 0]},
                "point": {"upperarm": [-82, -4, 4], "lowerarm": [12, 0, 0]},
                "behind": {"upperarm": [24, 58, 12], "lowerarm": [68, 0, 0]},
                "stiff_down": {"upperarm": [0, 0, 0], "lowerarm": [40, 0, 0]},
            },
            "handPoses": {
                "open": {},
                "relax": {
                    "thumb_01": [10, 0, -14], "thumb_02": [8, 0, -12],
                    "index_01": [0, 0, -16], "index_02": [0, 0, -18],
                    "fingers_01": [0, 0, -22], "fingers_02": [0, 0, -24],
                },
                "cup": {
                    "thumb_01": [16, 0, -22], "thumb_02": [14, 0, -20],
                    "index_01": [0, 0, -32], "index_02": [0, 0, -28],
                    "fingers_01": [0, 0, -36], "fingers_02": [0, 0, -32],
                },
                "grip": {
                    "thumb_01": [26, 0, -38], "thumb_02": [22, 0, -32],
                    "index_01": [0, 0, -58], "index_02": [0, 0, -65],
                    "fingers_01": [0, 0, -62], "fingers_02": [0, 0, -68],
                },
                "fist": {
                    "thumb_01": [34, 0, -48], "thumb_02": [28, 0, -46],
                    "index_01": [0, 0, -82], "index_02": [0, 0, -90],
                    "fingers_01": [0, 0, -86], "fingers_02": [0, 0, -92],
                },
                "point": {
                    "thumb_01": [32, 0, -46], "thumb_02": [26, 0, -42],
                    "index_01": [0, 0, -4], "index_02": [0, 0, -4],
                    "fingers_01": [0, 0, -86], "fingers_02": [0, 0, -92],
                },
            },
            "headPoses": {
                "neutral": {},
                "pillow_rest": {"neck_01": [10, 0, 0], "head": [10, 0, 0]},
                "look_down": {"neck_01": [8, 0, 0], "head": [14, 0, 0]},
                "look_up": {"neck_01": [-8, 0, 0], "head": [-14, 0, 0]},
            },
        },
        "fox": {
            "glb": "fox.glb",
            "defaultHeight": 5.20,
            "refAspect": [0.865, 1.442],
            "poses": {
                "standing": {},
                "walking": {
                    "pelvis": [4, 0, 0],
                    "spine_01": [4, -4, 0],
                    "spine_02": [4, 6, 0],
                    "head": [-6, -2, 0],
                    "upperarm_l": [20, 0, -4],
                    "lowerarm_l": [-18, 0, 0],
                    "upperarm_r": [-24, 0, 4],
                    "lowerarm_r": [-28, 0, 0],
                    "thigh_l": [-24, 0, 3],
                    "calf_l": [22, 0, 0],
                    "foot_l": [4, 0, 0],
                    "thigh_r": [18, 0, -3],
                    "calf_r": [26, 0, 0],
                    "foot_r": [-24, 0, 0],
                },
                "combat": {
                    "pelvis": [8, 18, 0],
                    "spine_01": [8, -10, 0],
                    "spine_02": [6, -12, 0],
                    "neck_01": [-8, 8, 0],
                    "head": [-8, 14, 0],
                    "upperarm_l": [-56, 14, -14],
                    "lowerarm_l": [-76, 0, 22],
                    "upperarm_r": [-44, -18, 16],
                    "lowerarm_r": [-84, 0, -18],
                    "thigh_l": [-34, 0, 10],
                    "calf_l": [54, 0, 0],
                    "foot_l": [-20, 0, 0],
                    "thigh_r": [12, 18, -10],
                    "calf_r": [32, 0, 0],
                    "foot_r": [-36, 0, 0],
                },
                "kneeling": {
                    "pelvis": [10, 0, 0],
                    "spine_01": [8, 0, 0],
                    "spine_02": [6, 0, 0],
                    "neck_01": [-10, 0, 0],
                    "head": [-12, 0, 0],
                    "upperarm_l": [-34, 0, -6],
                    "lowerarm_l": [-44, 0, 10],
                    "upperarm_r": [-24, 0, 8],
                    "lowerarm_r": [-42, 0, -8],
                    "thigh_l": [-84, 0, 6],
                    "calf_l": [90, 0, 0],
                    "foot_l": [-14, 0, 0],
                    "thigh_r": [8, 0, -6],
                    "calf_r": [94, 0, 0],
                    "foot_r": [68, 0, 0],
                },
                "crouching": {
                    "pelvis": [6, 0, 0],
                    "chest": [-10, 0, 0],
                    "neck": [-10, 0, 0],
                    "head": [14, 0, 0],
                    "fl_u_l": [42, 0, 0],
                    "fl_l_l": [-84, 0, 0],
                    "fl_paw_l": [42, 0, 0],
                    "fl_u_r": [42, 0, 0],
                    "fl_l_r": [-84, 0, 0],
                    "fl_paw_r": [42, 0, 0],
                    "bl_u_l": [-40, 0, 0],
                    "bl_l_l": [82, 0, 0],
                    "bl_paw_l": [-42, 0, 0],
                    "bl_u_r": [-40, 0, 0],
                    "bl_l_r": [82, 0, 0],
                    "bl_paw_r": [-42, 0, 0],
                },
                "prowling": {
                    "pelvis": [10, 0, 0],
                    "chest": [-6, 0, 0],
                    "neck": [-14, 0, 0],
                    "head": [14, 0, 0],
                    "fl_u_l": [22, 0, 0],
                    "fl_l_l": [-64, 0, 0],
                    "fl_paw_l": [42, 0, 0],
                    "fl_u_r": [48, 0, 0],
                    "fl_l_r": [-88, 0, 0],
                    "fl_paw_r": [40, 0, 0],
                    "bl_u_l": [-46, 0, 0],
                    "bl_l_l": [86, 0, 0],
                    "bl_paw_l": [-40, 0, 0],
                    "bl_u_r": [-26, 0, 0],
                    "bl_l_r": [68, 0, 0],
                    "bl_paw_r": [-42, 0, 0],
                },
                "sitting": {
                    "pelvis": [-6, 0, 0],
                    "hips": [24, 0, 0],
                    "chest": [-26, 0, 0],
                    "neck": [16, 0, 0],
                    "head": [16, 0, 0],
                    "fl_u_l": [34, 0, 0],
                    "fl_l_l": [0, 0, 0],
                    "fl_paw_l": [-2, 0, 0],
                    "fl_u_r": [34, 0, 0],
                    "fl_l_r": [0, 0, 0],
                    "fl_paw_r": [-2, 0, 0],
                    "bl_u_l": [-54, 0, -12],
                    "bl_l_l": [78, 0, 0],
                    "bl_paw_l": [-24, 0, 0],
                    "bl_u_r": [-54, 0, 12],
                    "bl_l_r": [78, 0, 0],
                    "bl_paw_r": [-24, 0, 0],
                },
                "lying": {
                    "pelvis": [0, 0, 0],
                    "neck": [-14, 0, 0],
                    "head": [14, 0, 0],
                    "fl_u_l": [-64, 0, -24],
                    "fl_l_l": [-16, 0, 22],
                    "fl_paw_l": [80, 0, 0],
                    "fl_u_r": [-64, 0, 24],
                    "fl_l_r": [-16, 0, -22],
                    "fl_paw_r": [80, 0, 0],
                    "bl_u_l": [-68, 0, -22],
                    "bl_l_l": [98, 0, 12],
                    "bl_paw_l": [-30, 0, 0],
                    "bl_u_r": [-68, 0, 22],
                    "bl_l_r": [98, 0, -12],
                    "bl_paw_r": [-30, 0, 0],
                },
                "rearing": {
                    "pelvis": [-10, 0, 0],
                    "hips": [16, 0, 0],
                    "chest": [-46, 0, 0],
                    "neck": [28, 0, 0],
                    "head": [24, 0, 0],
                    "fl_u_l": [24, 0, -8],
                    "fl_l_l": [-68, 0, 0],
                    "fl_paw_l": [24, 0, 0],
                    "fl_u_r": [24, 0, 8],
                    "fl_l_r": [-68, 0, 0],
                    "fl_paw_r": [24, 0, 0],
                    "bl_u_l": [-28, 0, 0],
                    "bl_l_l": [58, 0, 0],
                    "bl_paw_l": [-30, 0, 0],
                    "bl_u_r": [-28, 0, 0],
                    "bl_l_r": [58, 0, 0],
                    "bl_paw_r": [-30, 0, 0],
                },
            },
            "gestures": {
                "rest": {},
                "snarl": {"neck": [20, 0, 0], "head": [-8, 0, 0]},
                "raise": {"fl_u_r": [-38, 0, 0], "fl_l_r": [-24, 0, 0]},
            },
        },
        "golem": {
            "glb": "golem.glb",
            "defaultHeight": 8.80,
            "refAspect": [0.50, 0.32],
            "poses": {
                "standing": {},
                "carrying": {
                    "uarm_l": [-52, 0, -8],
                    "larm_l": [-62, 0, 12],
                    "uarm_r": [-52, 0, 8],
                    "larm_r": [-62, 0, -12],
                },
                "crouching": {
                    "pelvis": [16, 0, 0],
                    "chest": [10, 0, 0],
                    "head": [-24, 0, 0],
                    "uarm_l": [-18, 0, -6],
                    "uarm_r": [-18, 0, 6],
                    "thigh_l": [-52, 0, 6],
                    "thigh_r": [-52, 0, -6],
                    "calf_l": [90, 0, 0],
                    "calf_r": [90, 0, 0],
                    "foot_l": [-54, 0, 0],
                    "foot_r": [-54, 0, 0],
                },
                "sitting": {
                    "pelvis": [-4, 0, 0],
                    "uarm_l": [-14, 0, -4],
                    "uarm_r": [-14, 0, 4],
                    "larm_l": [-34, 0, 0],
                    "larm_r": [-34, 0, 0],
                    "thigh_l": [-86, 0, 6],
                    "thigh_r": [-86, 0, -6],
                    "calf_l": [90, 0, 0],
                    "calf_r": [90, 0, 0],
                },
                "lying": {
                    "pelvis": [-90, 0, 0],
                    "uarm_l": [0, 0, -4],
                    "uarm_r": [0, 0, 4],
                    "larm_l": [-6, 0, 0],
                    "larm_r": [-6, 0, 0],
                },
            },
            "gestures": {
                "rest": {},
                "hold": {
                    "uarm_l": [-52, 0, -8],
                    "larm_l": [-62, 0, 12],
                    "uarm_r": [-52, 0, 8],
                    "larm_r": [-62, 0, -12],
                },
                "carry": {
                    "uarm_l": [-52, 0, -8],
                    "larm_l": [-62, 0, 12],
                    "uarm_r": [-52, 0, 8],
                    "larm_r": [-62, 0, -12],
                },
                "raise": {
                    "uarm_r": [-120, 0, 8],
                    "larm_r": [-24, 0, -10],
                },
            },
        },
        "hydra": {
            "glb": "hydra.glb",
            "defaultHeight": 7.00,
            "refAspect": [0.786, 1.143],
            "poses": {
                "coiled": {},
                "standing": {},
                "rearing": {
                    "neck_0": [-14, 0, 0],
                    "neck_1": [-12, 0, 0],
                    "neck_fork": [-8, 0, 0],
                    "head_0": [28, 0, 0],
                    "head_1": [28, 0, 0],
                    "head_2": [28, 0, 0],
                    "head_3": [28, 0, 0],
                },
                "striking": {
                    "neck_0": [38, 0, 0],
                    "neck_1": [26, 0, 0],
                    "neck_fork": [12, 0, 0],
                    "head_0": [-70, 0, 0],
                    "head_1": [-70, 0, 0],
                    "head_2": [-70, 0, 0],
                    "head_3": [-70, 0, 0],
                },
                "crouching": {
                    "neck_0": [38, 0, 0],
                    "neck_1": [26, 0, 0],
                    "neck_fork": [12, 0, 0],
                    "head_0": [-70, 0, 0],
                    "head_1": [-70, 0, 0],
                    "head_2": [-70, 0, 0],
                    "head_3": [-70, 0, 0],
                },
                "resting": {
                    "neck_0": [58, 0, 0],
                    "neck_1": [34, 0, 0],
                    "head_0": [-86, 0, 0],
                    "head_1": [-86, 0, 0],
                    "head_2": [-86, 0, 0],
                    "head_3": [-86, 0, 0],
                },
                "lying": {
                    "neck_0": [58, 0, 0],
                    "neck_1": [34, 0, 0],
                    "head_0": [-86, 0, 0],
                    "head_1": [-86, 0, 0],
                    "head_2": [-86, 0, 0],
                    "head_3": [-86, 0, 0],
                },
            },
            "gestures": {
                "rest": {},
                "snarl": {"neck_1": [12, 0, 0], "head_0": [-14, 0, 0], "head_1": [-14, 0, 0]},
                "strike": {"neck_0": [16, 0, 0], "neck_1": [16, 0, 0], "head_0": [-26, 0, 0], "head_1": [-26, 0, 0]},
                "raise": {"neck_0": [-12, 0, 0], "neck_1": [-10, 0, 0]},
            },
        },
        "flying": {
            "glb": "flying.glb",
            "defaultHeight": 3.20,
            "refAspect": [1.45, 1.10],
            "poses": {
                "standing": {
                    "body": [-22, 0, 0],
                    "neck": [24, 0, 0],
                    "head": [-2, 0, 0],
                    "wing_in_l": [0, 56, 48],
                    "wing_out_l": [0, 28, 32],
                    "wing_in_r": [0, -56, -48],
                    "wing_out_r": [0, -28, -32],
                    "leg_l": [22, 0, 0],
                    "leg_r": [22, 0, 0],
                },
                "flying": {
                    "body": [8, 0, 0],
                    "neck": [-8, 0, 0],
                    "wing_in_l": [0, 0, -18],
                    "wing_out_l": [0, 0, 12],
                    "wing_in_r": [0, 0, 18],
                    "wing_out_r": [0, 0, -12],
                    "leg_l": [56, 0, 0],
                    "leg_r": [56, 0, 0],
                },
                "soaring": {
                    "body": [4, 0, 0],
                    "wing_in_l": [0, 0, -14],
                    "wing_out_l": [0, 0, 8],
                    "wing_in_r": [0, 0, 14],
                    "wing_out_r": [0, 0, -8],
                    "leg_l": [62, 0, 0],
                    "leg_r": [62, 0, 0],
                },
                "crouching": {
                    "body": [14, 0, 0],
                    "neck": [-18, 0, 0],
                    "wing_in_l": [0, 50, 38],
                    "wing_out_l": [0, 24, 24],
                    "wing_in_r": [0, -50, -38],
                    "wing_out_r": [0, -24, -24],
                },
                "lying": {
                    "body": [4, 0, 0],
                    "wing_in_l": [0, 62, 52],
                    "wing_out_l": [0, 32, 34],
                    "wing_in_r": [0, -62, -52],
                    "wing_out_r": [0, -32, -34],
                    "leg_l": [-76, 0, 0],
                    "leg_r": [-76, 0, 0],
                },
            },
            "gestures": {
                "rest": {},
                "raise": {
                    "wing_in_l": [0, -16, -24],
                    "wing_in_r": [0, 16, 24],
                },
            },
        },
    }
}


ANIM23_POSE_CLIPS = {
    'walking': ('_AnimDaily/MaleLocomotionSet/A_INP_WalkFwd_Loop.glb', 8),
    'combat': ('_AnimBattleHand/Unleashed_Boxer/guard_L.glb', 1),
    'crouching': ('_AnimDaily/MaleLocomotionSet/A_INP_Crouch_Idle.glb', 1),
    'kneeling': ('_AnimBattleHand/ClassicFemaleGhost/ClassicFemaleGhost_Idle_EmotionalKneel.glb', 160),
    'sitting': ('_AnimDaily/Dialogue_mocap/IP_Static_sitting_on_bench_loop_01.glb', 1),
}


def populate_humanoid_poses_from_anim_lib():
    """从 HGame 23 骨动作库（assets/anim23/）抽取稳定关键帧并解算为 RigHumanoid 局部欧拉角。"""
    idle_path = os.path.join(ANIM23_DIR, '_AnimDaily/Dialogue_mocap/MM_Idle.glb')
    if not os.path.exists(idle_path):
        return

    def load_frame(fp, frame):
        clear_scene()
        bpy.ops.import_scene.gltf(filepath=fp)
        bpy.context.scene.frame_set(int(frame))
        bpy.context.view_layer.update()
        pts = {o.name: o.matrix_world.translation.copy() for o in bpy.data.objects}
        mats = {o.name: o.matrix_world.to_3x3().normalized() for o in bpy.data.objects}
        return pts, mats

    def basis_from_xz(x_hint, z_dir):
        z = z_dir.normalized()
        x = x_hint - x_hint.dot(z) * z
        if x.length < 1e-5:
            ref = Vector((1, 0, 0)) if abs(z.x) < 0.85 else Vector((0, 1, 0))
            x = ref - ref.dot(z) * z
        x.normalize()
        y = z.cross(x).normalized()
        return Matrix((x, y, z)).transposed()

    def basis_from_xy(x_hint, y_dir):
        y = y_dir.normalized()
        x = x_hint - x_hint.dot(y) * y
        if x.length < 1e-5:
            ref = Vector((1, 0, 0)) if abs(y.x) < 0.85 else Vector((0, 0, 1))
            x = ref - ref.dot(y) * y
        x.normalize()
        z = x.cross(y).normalized()
        return Matrix((x, y, z)).transposed()

    # RigHumanoid 所有骨骼局轴在世界系下为 B_REST：local +X=world +X, local +Y=world +Z(骨长向上), local +Z=world -Y(正前方)
    B_REST = Matrix(((1.0, 0.0, 0.0), (0.0, 0.0, -1.0), (0.0, 1.0, 0.0)))
    B_REST_INV = B_REST.inverted()

    def rel_deg(R_parent, R_world):
        R_bone = B_REST_INV @ (R_parent.inverted() @ R_world) @ B_REST
        e = R_bone.to_euler('XYZ')
        return [round(math.degrees(v), 1) for v in (e.x, e.y, e.z)]

    def abs_deg(R_world):
        return rel_deg(Matrix.Identity(3), R_world)

    def limb_basis(p0, p1, hinge_hint, fallback_x, v_rest):
        u = (p1 - p0).normalized()
        R_target = basis_from_xz(hinge_hint if hinge_hint.length >= 1e-4 else fallback_x, -u)
        R_rest = basis_from_xz(Vector((1, 0, 0)), -v_rest.normalized())
        return R_target @ R_rest.inverted()

    _, idle_mats = load_frame(idle_path, 1)
    poses_out = POSES_SPEC['templates']['humanoid']['poses']
    for pose_name, (rel_fp, frame) in ANIM23_POSE_CLIPS.items():
        fp = os.path.join(ANIM23_DIR, rel_fp)
        if not os.path.exists(fp):
            continue
        pts, mats = load_frame(fp, frame)
        up_pelv = (pts['spine_02'] - pts['pelvis']).normalized()
        left_pelv = (pts['thigh_l'] - pts['thigh_r']).normalized()
        R_pelv = basis_from_xz(left_pelv, up_pelv)

        up_chest = (pts['neck_01'] - pts['spine_02']).normalized()
        left_chest = (pts['upperarm_l'] - pts['upperarm_r']).normalized()
        R_chest = basis_from_xz(left_chest, up_chest)

        R_torso_rel = R_pelv.inverted() @ R_chest
        q_torso = R_torso_rel.to_quaternion()
        R_sp1_w = R_pelv @ Quaternion().slerp(q_torso, 0.45).to_matrix()
        R_sp2_w = R_chest

        R_head_world = mats['head'] @ idle_mats['head'].inverted()
        q_head = (R_chest.inverted() @ R_head_world).to_quaternion()
        R_neck_w = R_chest @ Quaternion().slerp(q_head, 0.30).to_matrix()

        pose_dict = {
            'pelvis': abs_deg(R_pelv),
            'spine_01': rel_deg(R_pelv, R_sp1_w),
            'spine_02': rel_deg(R_sp1_w, R_sp2_w),
            'neck_01': rel_deg(R_chest, R_neck_w),
            'head': rel_deg(R_neck_w, R_head_world),
        }
        chest_x = R_chest @ Vector((1, 0, 0))
        pelv_x = R_pelv @ Vector((1, 0, 0))

        for s, sx in (('l', 1.0), ('r', -1.0)):
            u_ua = (pts[f'lowerarm_{s}'] - pts[f'upperarm_{s}']).normalized()
            u_la = (pts[f'hand_{s}'] - pts[f'lowerarm_{s}']).normalized()
            elbow_hinge = u_la.cross(u_ua)
            if elbow_hinge.length < 0.2:
                elbow_hinge = chest_x
            elif elbow_hinge.dot(chest_x) < 0:
                elbow_hinge = -elbow_hinge
            vr_ua = Vector((sx * 0.115, 0.096, -0.989))
            vr_la = Vector((-sx * 0.037, -0.249, -0.968))
            R_ua = limb_basis(pts[f'upperarm_{s}'], pts[f'lowerarm_{s}'], elbow_hinge, chest_x, vr_ua)
            R_la = limb_basis(pts[f'lowerarm_{s}'], pts[f'hand_{s}'], elbow_hinge, chest_x, vr_la)
            pose_dict[f'upperarm_{s}'] = rel_deg(R_chest, R_ua)
            pose_dict[f'lowerarm_{s}'] = rel_deg(R_ua, R_la)

            u_th = (pts[f'calf_{s}'] - pts[f'thigh_{s}']).normalized()
            u_ca = (pts[f'foot_{s}'] - pts[f'calf_{s}']).normalized()
            knee_hinge = u_th.cross(u_ca)
            if knee_hinge.length < 0.18:
                knee_hinge = pelv_x
            elif knee_hinge.dot(pelv_x) < 0:
                knee_hinge = -knee_hinge
            vr_th = Vector((0.0, -0.069, -0.998))
            vr_ca = Vector((0.0, 0.065, -0.998))
            R_th = limb_basis(pts[f'thigh_{s}'], pts[f'calf_{s}'], knee_hinge, pelv_x, vr_th)
            R_ca = limb_basis(pts[f'calf_{s}'], pts[f'foot_{s}'], knee_hinge, pelv_x, vr_ca)
            pose_dict[f'thigh_{s}'] = rel_deg(R_pelv, R_th)
            pose_dict[f'calf_{s}'] = rel_deg(R_th, R_ca)

            foot_fwd = (pts[f'ball_{s}'] - pts[f'foot_{s}']).normalized()
            calf_x = R_ca @ Vector((1, 0, 0))
            R_ft = basis_from_xy(calf_x, -foot_fwd)
            pose_dict[f'foot_{s}'] = rel_deg(R_ca, R_ft)

        poses_out[pose_name] = pose_dict
        POSES_SPEC['templates']['humanoid'].setdefault('poseSources', {})[pose_name] = f'{rel_fp}@{frame}'


def main():
    populate_humanoid_poses_from_anim_lib()
    build_humanoid_rig()
    build_fox_rig()
    build_golem_rig()
    build_hydra_rig()
    build_flying_rig()
    with open(os.path.join(OUT_DIR, 'poses.json'), 'w', encoding='utf-8') as f:
        json.dump(POSES_SPEC, f, indent=2, ensure_ascii=False)
    print('BUILD_RIGS_OK', OUT_DIR)


if __name__ == '__main__':
    main()
