#!/usr/bin/env python3
"""
程序化低模 3D 道具生成器（Blender 无头运行）：
按真实米制尺度与清晰轮廓生成可复用的漫剧道具 .glb，供 WebAsset 3D 预览与分镜白模摆位直接调用。

用法：
  blender --background --factory-startup --python-exit-code 2 -P build-props.py -- \
    --out-dir <webasset/data/drama/<slug>/media/props> [--preview-dir <dir>] [--only PROP_01,PROP_05]
"""
import argparse
import math
import os
import sys

import bmesh
import bpy
from mathutils import Euler, Matrix, Vector


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.unit_settings.system = 'METRIC'
    scene.unit_settings.scale_length = 1.0


def make_mat(name, rgba, roughness=0.62, metallic=0.0):
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get('Principled BSDF')
        if bsdf:
            bsdf.inputs['Base Color'].default_value = (rgba[0], rgba[1], rgba[2], 1.0)
            bsdf.inputs['Roughness'].default_value = roughness
            bsdf.inputs['Metallic'].default_value = metallic
        m.diffuse_color = (rgba[0], rgba[1], rgba[2], 1.0)
    return m


def link_mesh(name, bm, mat, coll=None, smooth=False):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    if smooth:
        for poly in mesh.polygons:
            poly.use_smooth = True
    ob = bpy.data.objects.new(name, mesh)
    (coll or bpy.context.scene.collection).objects.link(ob)
    if mat:
        ob.data.materials.append(mat)
    return ob


def add_box(name, center, size, mat, rot=(0, 0, 0), bevel=0.0, anchor='center'):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    sx, sy, sz = size
    cx, cy, cz = center
    if anchor == 'bottom':
        cz += sz * 0.5
    m_scale = Matrix.Diagonal((sx, sy, sz, 1.0))
    bmesh.ops.transform(bm, matrix=m_scale, verts=bm.verts)
    if bevel > 0.0:
        bmesh.ops.bevel(bm, geom=list(bm.edges), offset=bevel, segments=1, affect='EDGES', clamp_overlap=True)
    m_xform = Matrix.Translation((cx, cy, cz)) @ Euler(rot, 'XYZ').to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=m_xform, verts=bm.verts)
    return link_mesh(name, bm, mat)


def add_cyl(name, center, r_bottom, r_top, depth, mat, segments=20, rot=(0, 0, 0), anchor='center', smooth=True):
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm, cap_ends=True, cap_tris=False, segments=segments,
        radius1=r_bottom, radius2=r_top, depth=depth,
    )
    cx, cy, cz = center
    if anchor == 'bottom':
        cz += depth * 0.5
    m_xform = Matrix.Translation((cx, cy, cz)) @ Euler(rot, 'XYZ').to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=m_xform, verts=bm.verts)
    return link_mesh(name, bm, mat, smooth=smooth)


def add_ellipsoid(name, center, radii, mat, subdiv=2, rot=(0, 0, 0), smooth=True):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
    m_scale = Matrix.Diagonal((radii[0], radii[1], radii[2], 1.0))
    bmesh.ops.transform(bm, matrix=m_scale, verts=bm.verts)
    m_xform = Matrix.Translation(center) @ Euler(rot, 'XYZ').to_matrix().to_4x4()
    bmesh.ops.transform(bm, matrix=m_xform, verts=bm.verts)
    return link_mesh(name, bm, mat, smooth=smooth)


def add_prism(name, profile_xy, z0, z1, mat, xform=None):
    """沿 Z 轴挤出二维轮廓 profile_xy（逆时针）。"""
    bm = bmesh.new()
    bottom_v = [bm.verts.new((x, y, z0)) for x, y in profile_xy]
    top_v = [bm.verts.new((x, y, z1)) for x, y in profile_xy]
    n = len(profile_xy)
    bm.faces.new(list(reversed(bottom_v)))
    bm.faces.new(top_v)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new([bottom_v[i], bottom_v[j], top_v[j], top_v[i]])
    if xform is not None:
        bmesh.ops.transform(bm, matrix=xform, verts=bm.verts)
    return link_mesh(name, bm, mat)


def add_tube_along(name, points, radius, mat, segments=10, cap=True, smooth=True, ref_up=None):
    """沿折线 points 扫掠圆形管体（用于竹篮提梁等）。"""
    bm = bmesh.new()
    rings = []
    for i, pt in enumerate(points):
        p = Vector(pt)
        if i == 0:
            tangent = (Vector(points[1]) - p).normalized()
        elif i == len(points) - 1:
            tangent = (p - Vector(points[i - 1])).normalized()
        else:
            tangent = (Vector(points[i + 1]) - Vector(points[i - 1])).normalized()
        up = Vector(ref_up) if ref_up is not None else (Vector((0, 0, 1)) if abs(tangent.z) < 0.9 else Vector((0, 1, 0)))
        side = tangent.cross(up).normalized()
        ortho = side.cross(tangent).normalized()
        ring = []
        for s in range(segments):
            ang = 2.0 * math.pi * s / segments
            v = p + (side * math.cos(ang) + ortho * math.sin(ang)) * radius
            ring.append(bm.verts.new(v))
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(segments):
            s2 = (s + 1) % segments
            bm.faces.new([r0[s], r0[s2], r1[s2], r1[s]])
    if cap and rings:
        bm.faces.new(list(reversed(rings[0])))
        bm.faces.new(rings[-1])
    return link_mesh(name, bm, mat, smooth=smooth)


# ---------------------------------------------------------------------------
# 1. PROP_01 银色公司SUV（+Y 为车头，1.90m 宽 × 4.70m 长 × 1.75m 高，底面 z=0）
# ---------------------------------------------------------------------------
def build_prop_01_suv():
    m_body = make_mat('suv_silver', (0.70, 0.74, 0.78), roughness=0.35, metallic=0.45)
    m_trim = make_mat('suv_trim', (0.14, 0.15, 0.17), roughness=0.75, metallic=0.05)
    m_glass = make_mat('suv_glass', (0.10, 0.14, 0.19), roughness=0.15, metallic=0.2)
    m_tire = make_mat('suv_tire', (0.09, 0.09, 0.10), roughness=0.88)
    m_rim = make_mat('suv_rim', (0.80, 0.82, 0.85), roughness=0.28, metallic=0.75)
    m_head = make_mat('suv_headlight', (0.95, 0.94, 0.86), roughness=0.2)
    m_tail = make_mat('suv_taillight', (0.78, 0.10, 0.08), roughness=0.25)

    objs = []
    # 侧视车身轮廓（Y-Z 平面，挤出 X 宽度 1.86m）
    # 车尾 y=-2.35，车头 y=+2.35
    lower_profile = [
        (-2.32, 0.34), (2.30, 0.34), (2.35, 0.56), (2.26, 0.96),
        (1.05, 1.06), (-2.26, 1.06), (-2.35, 0.82),
    ]
    # add_prism 沿 Z 挤出，旋转到 X 方向挤出
    rot_yz_to_xy = Matrix.Rotation(math.pi / 2.0, 4, 'Z') @ Matrix.Rotation(math.pi / 2.0, 4, 'X')
    objs.append(add_prism('suv_lower_body', lower_profile, -0.92, 0.92, m_body, xform=rot_yz_to_xy))

    # 上半车厢（带倾斜前风挡与微倾后尾门，略收窄）
    cabin_profile = [
        (-2.12, 1.04), (1.02, 1.04), (0.48, 1.72), (-1.82, 1.72),
    ]
    objs.append(add_prism('suv_cabin', cabin_profile, -0.79, 0.79, m_body, xform=rot_yz_to_xy))

    # 暗色玻璃带（侧窗 + 前风挡 + 后尾门玻璃）
    glass_profile = [
        (-2.06, 1.08), (0.94, 1.08), (0.46, 1.65), (-1.78, 1.65),
    ]
    objs.append(add_prism('suv_glass_side', glass_profile, -0.805, 0.805, m_glass, xform=rot_yz_to_xy))
    windshield_profile = [
        (-2.13, 1.12), (1.03, 1.12), (0.50, 1.66), (-1.84, 1.66),
    ]
    objs.append(add_prism('suv_glass_fb', windshield_profile, -0.68, 0.68, m_glass, xform=rot_yz_to_xy))
    # 车顶盖板（压住玻璃带顶部）
    objs.append(add_box('suv_roof', (0, -0.68, 1.69), (1.56, 2.28, 0.07), m_body, bevel=0.02))
    # 车顶行李架双纵轨
    for sx in (-0.64, 0.64):
        objs.append(add_box(f'suv_rail_{"L" if sx < 0 else "R"}', (sx, -0.68, 1.745), (0.05, 2.05, 0.045), m_trim))

    # 前后保险杠 + 进气格栅 + 侧裙
    objs.append(add_box('suv_bumper_f', (0, 2.28, 0.42), (1.88, 0.20, 0.24), m_trim, bevel=0.03))
    objs.append(add_box('suv_bumper_r', (0, -2.28, 0.44), (1.88, 0.20, 0.24), m_trim, bevel=0.03))
    objs.append(add_box('suv_grille', (0, 2.33, 0.74), (1.16, 0.06, 0.24), m_trim))
    for sx in (-0.91, 0.91):
        objs.append(add_box(f'suv_skirt_{"L" if sx < 0 else "R"}', (sx, 0.0, 0.34), (0.06, 2.40, 0.12), m_trim))
        # 后视镜
        objs.append(add_box(f'suv_mirror_{"L" if sx < 0 else "R"}', (sx * 1.08, 0.72, 1.15), (0.18, 0.12, 0.11), m_body, bevel=0.015))

    # 前大灯 + 红尾灯
    for sx in (-0.70, 0.70):
        objs.append(add_box(f'suv_headlight_{"L" if sx < 0 else "R"}', (sx, 2.31, 0.80), (0.34, 0.08, 0.14), m_head))
        objs.append(add_box(f'suv_taillight_{"L" if sx < 0 else "R"}', (sx, -2.31, 0.86), (0.36, 0.08, 0.14), m_tail))

    # 四个车轮（直径 0.74m，底面贴地 z=0）
    wheel_r = 0.37
    wheel_w = 0.24
    for side, sx in (('L', -0.86), ('R', 0.86)):
        for axle, sy in (('F', 1.42), ('R', -1.42)):
            objs.append(add_cyl(f'suv_tire_{side}{axle}', (sx, sy, wheel_r), wheel_r, wheel_r, wheel_w, m_tire, segments=22, rot=(0, math.pi / 2, 0)))
            objs.append(add_cyl(f'suv_rim_{side}{axle}', (sx + (0.02 if sx > 0 else -0.02), sy, wheel_r), wheel_r * 0.58, wheel_r * 0.58, wheel_w * 0.92, m_rim, segments=16, rot=(0, math.pi / 2, 0)))
    return objs


# ---------------------------------------------------------------------------
# 2. PROP_02 线装武功秘籍（0.24m × 0.32m × 0.036m，平放 z=0）
# ---------------------------------------------------------------------------
def build_prop_02_manual():
    m_cover = make_mat('book_cover_blue', (0.14, 0.20, 0.34), roughness=0.78)
    m_pages = make_mat('book_pages_aged', (0.84, 0.76, 0.58), roughness=0.85)
    m_label = make_mat('book_title_slip', (0.92, 0.88, 0.78), roughness=0.80)
    m_thread = make_mat('book_thread', (0.88, 0.84, 0.74), roughness=0.75)

    objs = []
    # 内页主体（略微内缩于封面）
    objs.append(add_box('manual_pages', (0.004, 0.0, 0.004), (0.228, 0.308, 0.026), m_pages, anchor='bottom'))
    # 上下粗布封面
    objs.append(add_box('manual_cover_bottom', (0, 0, 0.0), (0.24, 0.32, 0.004), m_cover, anchor='bottom', bevel=0.001))
    objs.append(add_box('manual_cover_top', (0, 0, 0.030), (0.24, 0.32, 0.004), m_cover, anchor='bottom', bevel=0.001))
    # 左侧包脊
    objs.append(add_box('manual_spine', (-0.118, 0, 0.0), (0.006, 0.32, 0.034), m_cover, anchor='bottom'))
    # 封面左侧竖排题签条
    objs.append(add_box('manual_title_slip', (-0.055, 0.03, 0.034), (0.042, 0.165, 0.0015), m_label, anchor='bottom'))
    # 四孔中式线装装订线（竖线 + 四道横线）
    objs.append(add_box('manual_stitch_v', (-0.098, 0, 0.034), (0.003, 0.26, 0.002), m_thread, anchor='bottom'))
    for sy in (-0.11, -0.036, 0.036, 0.11):
        objs.append(add_box(f'manual_stitch_h_{sy:.2f}', (-0.109, sy, 0.034), (0.022, 0.003, 0.002), m_thread, anchor='bottom'))
    return objs


# ---------------------------------------------------------------------------
# 3. PROP_03 手工肥皂与木模（0.42m × 0.28m × 0.12m，木质模具槽 + 4 块切好肥皂）
# ---------------------------------------------------------------------------
def build_prop_03_soap_mold():
    m_wood = make_mat('soap_wood', (0.52, 0.36, 0.22), roughness=0.78)
    m_wood_dark = make_mat('soap_wood_dark', (0.38, 0.25, 0.15), roughness=0.82)
    m_soap = make_mat('soap_bar', (0.86, 0.84, 0.77), roughness=0.52)

    objs = []
    # 浅底木垫板
    objs.append(add_box('soap_board', (0, 0, 0.0), (0.42, 0.28, 0.014), m_wood_dark, anchor='bottom', bevel=0.003))

    # 后排：长条木质肥皂模具（四壁围框 + 槽内待脱模长条皂体）
    my = 0.055
    objs.append(add_box('mold_base', (0, my, 0.014), (0.36, 0.11, 0.014), m_wood, anchor='bottom'))
    objs.append(add_box('mold_wall_back', (0, my + 0.048, 0.028), (0.36, 0.014, 0.072), m_wood, anchor='bottom', bevel=0.002))
    objs.append(add_box('mold_wall_front', (0, my - 0.048, 0.028), (0.36, 0.014, 0.072), m_wood, anchor='bottom', bevel=0.002))
    objs.append(add_box('mold_wall_left', (-0.173, my, 0.028), (0.014, 0.084, 0.072), m_wood_dark, anchor='bottom'))
    objs.append(add_box('mold_wall_right', (0.173, my, 0.028), (0.014, 0.084, 0.072), m_wood_dark, anchor='bottom'))
    # 槽内整条肥皂
    objs.append(add_box('mold_soap_loaf', (0, my, 0.028), (0.33, 0.080, 0.062), m_soap, anchor='bottom', bevel=0.004))

    # 前排：4 块切好的手工肥皂块（3 块整齐横排 + 1 块斜叠在上方）
    for i, sx in enumerate((-0.125, -0.025, 0.075)):
        objs.append(add_box(f'soap_bar_{i+1}', (sx, -0.065, 0.014), (0.084, 0.056, 0.036), m_soap, anchor='bottom', rot=(0, 0, (i - 1) * 0.04), bevel=0.005))
    objs.append(add_box('soap_bar_4', (0.145, -0.068, 0.014), (0.056, 0.084, 0.036), m_soap, anchor='bottom', rot=(0, 0, 0.18), bevel=0.005))
    objs.append(add_box('soap_bar_5', (-0.075, -0.065, 0.050), (0.084, 0.056, 0.036), m_soap, anchor='bottom', rot=(0, 0, -0.12), bevel=0.005))
    return objs


# ---------------------------------------------------------------------------
# 4. PROP_04 竹篮煮土豆（宽0.34m × 长0.34m × 高0.36m，竹编提篮 + 6 个煮土豆）
# ---------------------------------------------------------------------------
def build_prop_04_basket():
    m_bamboo = make_mat('basket_bamboo', (0.68, 0.54, 0.30), roughness=0.76)
    m_rim = make_mat('basket_rim', (0.50, 0.36, 0.18), roughness=0.72)
    m_potato = make_mat('basket_potato', (0.62, 0.45, 0.25), roughness=0.68)
    m_potato2 = make_mat('basket_potato_light', (0.72, 0.55, 0.33), roughness=0.65)

    objs = []
    # 上宽下窄竹篮壁（带空心内腔：底板 + 外斜壁环 + 加强篮口/腰箍）
    objs.append(add_cyl('basket_base', (0, 0, 0.0), 0.125, 0.128, 0.018, m_rim, segments=20, anchor='bottom'))

    # 篮身（用截锥体 + 上口内凹圆盘营造盛物感，外加两条竹箍）
    bm = bmesh.new()
    segs = 20
    r_b, r_t, h_wall, thick = 0.125, 0.170, 0.165, 0.014
    z_b, z_t = 0.014, 0.014 + h_wall
    outer_b, outer_t, inner_b, inner_t = [], [], [], []
    for s in range(segs):
        ang = 2.0 * math.pi * s / segs
        ca, sa = math.cos(ang), math.sin(ang)
        outer_b.append(bm.verts.new((ca * r_b, sa * r_b, z_b)))
        outer_t.append(bm.verts.new((ca * r_t, sa * r_t, z_t)))
        inner_b.append(bm.verts.new((ca * (r_b - thick), sa * (r_b - thick), z_b + 0.01)))
        inner_t.append(bm.verts.new((ca * (r_t - thick), sa * (r_t - thick), z_t)))
    for s in range(segs):
        s2 = (s + 1) % segs
        bm.faces.new([outer_b[s], outer_b[s2], outer_t[s2], outer_t[s]])
        bm.faces.new([inner_t[s], inner_t[s2], inner_b[s2], inner_b[s]])
        bm.faces.new([outer_t[s], outer_t[s2], inner_t[s2], inner_t[s]])
    objs.append(link_mesh('basket_body', bm, m_bamboo, smooth=True))

    # 篮口加强圆环 & 腰箍
    for tag, rad, zz in (('rim_top', 0.172, z_t), ('hoop_mid', 0.150, z_b + h_wall * 0.52)):
        pts = [(math.cos(2 * math.pi * k / 24) * rad, math.sin(2 * math.pi * k / 24) * rad, zz) for k in range(25)]
        objs.append(add_tube_along(f'basket_{tag}', pts, 0.011, m_rim, segments=8, cap=False))

    # 拱形竹提梁（横跨 X 轴，高至 z=0.35m）
    handle_pts = []
    for k in range(15):
        t = k / 14.0
        ang = math.pi * t
        hx = -math.cos(ang) * 0.170
        hz = z_t + math.sin(ang) * 0.175
        handle_pts.append((hx, 0.0, hz))
    objs.append(add_tube_along('basket_handle', handle_pts, 0.012, m_rim, segments=10, cap=True, ref_up=(0, 1, 0)))

    # 篮内堆放的 6 个带皮煮土豆
    potatoes = [
        ((-0.055, -0.040, 0.105), (0.052, 0.040, 0.036), (0.2, 0.1, 0.4), m_potato),
        ((0.052, -0.035, 0.108), (0.050, 0.038, 0.035), (-0.1, 0.25, 1.1), m_potato2),
        ((0.002, 0.055, 0.110), (0.054, 0.042, 0.038), (0.15, -0.2, 0.7), m_potato),
        ((-0.058, 0.042, 0.140), (0.048, 0.038, 0.034), (0.3, 0.15, -0.5), m_potato2),
        ((0.048, 0.038, 0.145), (0.050, 0.036, 0.034), (-0.2, -0.1, 0.9), m_potato),
        ((0.000, -0.010, 0.165), (0.054, 0.040, 0.036), (0.1, 0.22, 0.2), m_potato2),
    ]
    for i, (pos, rads, rot, mat) in enumerate(potatoes):
        objs.append(add_ellipsoid(f'basket_potato_{i+1}', pos, rads, mat, subdiv=2, rot=rot))
    return objs


# ---------------------------------------------------------------------------
# 5. PROP_05 玄铁重刀（总长 1.28m，宽厚中式重刀；刀柄中心在 z=0.18m，沿 +Z 伸出）
# ---------------------------------------------------------------------------
def build_prop_05_heavy_blade():
    m_iron = make_mat('blade_dark_iron', (0.18, 0.19, 0.22), roughness=0.42, metallic=0.82)
    m_edge = make_mat('blade_edge', (0.58, 0.60, 0.64), roughness=0.25, metallic=0.92)
    m_guard = make_mat('blade_guard', (0.34, 0.28, 0.18), roughness=0.45, metallic=0.72)
    m_grip = make_mat('blade_grip_rope', (0.24, 0.18, 0.13), roughness=0.88)

    objs = []
    # 刀柄尾环首（z=0.00 ~ 0.055）
    ring_pts = [(0.0, math.cos(2 * math.pi * k / 16) * 0.028, 0.028 + math.sin(2 * math.pi * k / 16) * 0.028) for k in range(17)]
    objs.append(add_tube_along('blade_pommel_ring', ring_pts, 0.008, m_guard, segments=8, cap=False))
    # 缠绳刀柄（z=0.055 ~ 0.305，握心约 z=0.18m，真实单手重刀握径 3.5–3.8cm，完美贴合 Anny grip 掌心握腔）
    objs.append(add_cyl('blade_grip', (0, 0, 0.055), 0.0175, 0.019, 0.25, m_grip, segments=14, anchor='bottom'))
    # 几道缠绳凸棱
    for kz in (0.095, 0.145, 0.195, 0.245):
        objs.append(add_cyl(f'blade_wrap_{kz:.2f}', (0, 0, kz), 0.0205, 0.0205, 0.014, m_guard, segments=14, anchor='bottom'))
    # 厚重盘形/方形护手格（z=0.305 ~ 0.340）
    objs.append(add_box('blade_guard', (0, 0.010, 0.305), (0.068, 0.145, 0.034), m_guard, anchor='bottom', bevel=0.006))

    # 宽刃厚背大刀身（z=0.340 ~ 1.280，刀背在 -Y 侧厚 0.020m，刀刃在 +Y 侧渐薄成斜尖）
    bm = bmesh.new()
    # 截面定义：(z, y_back, y_mid, y_edge, half_t_back, half_t_mid)
    sections = [
        (0.340, -0.042, 0.018, 0.058, 0.012, 0.010),
        (0.580, -0.044, 0.022, 0.068, 0.011, 0.009),
        (0.860, -0.046, 0.028, 0.082, 0.010, 0.008),
        (1.080, -0.044, 0.032, 0.092, 0.009, 0.007),
        (1.190, -0.034, 0.024, 0.072, 0.007, 0.005),
    ]
    rings = []
    for z, yb, ym, ye, tb, tm in sections:
        ring = [
            bm.verts.new((-tb, yb, z)),
            bm.verts.new((tb, yb, z)),
            bm.verts.new((tm, ym, z)),
            bm.verts.new((0.0, ye, z)),
            bm.verts.new((-tm, ym, z)),
        ]
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for k in range(5):
            k2 = (k + 1) % 5
            bm.faces.new([r0[k], r0[k2], r1[k2], r1[k]])
    # 底部封口
    bm.faces.new(list(reversed(rings[0])))
    # 刀尖收束到一点（微向刀背偏移）
    tip = bm.verts.new((0.0, -0.012, 1.280))
    last_r = rings[-1]
    for k in range(5):
        k2 = (k + 1) % 5
        bm.faces.new([last_r[k], last_r[k2], tip])

    blade_ob = link_mesh('blade_body', bm, m_iron, smooth=False)
    # 刃面槽用亮钢材质区分
    blade_ob.data.materials.append(m_edge)
    for poly in blade_ob.data.polygons:
        if poly.center.y > 0.036:
            poly.material_index = 1
    objs.append(blade_ob)
    return objs


BUILDERS = {
    'PROP_01': build_prop_01_suv,
    'PROP_02': build_prop_02_manual,
    'PROP_03': build_prop_03_soap_mold,
    'PROP_04': build_prop_04_basket,
    'PROP_05': build_prop_05_heavy_blade,
}


def render_preview(objs, png_path):
    scene = bpy.context.scene
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.display.shading.light = 'STUDIO'
    scene.display.shading.color_type = 'MATERIAL'
    scene.render.resolution_x = 640
    scene.render.resolution_y = 480
    scene.render.film_transparent = False
    world = bpy.data.worlds.new('PropWorld')
    world.color = (0.16, 0.17, 0.19)
    scene.world = world

    # 计算包围盒自动取景
    pts = []
    for ob in objs:
        if ob.type != 'MESH':
            continue
        for corner in ob.bound_box:
            pts.append(ob.matrix_world @ Vector(corner))
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    center = (lo + hi) * 0.5
    radius = max(0.15, (hi - lo).length * 0.5)

    cam_data = bpy.data.cameras.new('PreviewCam')
    cam_data.lens = 50.0
    cam = bpy.data.objects.new('PreviewCam', cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    dist = radius * 2.55
    cam.location = center + Vector((dist * 0.68, -dist * 0.68, dist * 0.42))
    cam.rotation_euler = (center - cam.location).to_track_quat('-Z', 'Y').to_euler()

    scene.render.filepath = png_path
    bpy.ops.render.render(write_still=True)
    bpy.data.objects.remove(cam, do_unlink=True)


def export_glb(objs, glb_path):
    bpy.ops.object.select_all(action='DESELECT')
    for ob in objs:
        ob.select_set(True)
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format='GLB',
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_animations=False,
        export_materials='EXPORT',
    )


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--preview-dir', default='')
    ap.add_argument('--only', default='')
    args = ap.parse_args(argv)

    os.makedirs(args.out_dir, exist_ok=True)
    if args.preview_dir:
        os.makedirs(args.preview_dir, exist_ok=True)

    targets = [s.strip() for s in args.only.split(',') if s.strip()] if args.only else list(BUILDERS.keys())
    built = []
    for pid in targets:
        if pid not in BUILDERS:
            raise SystemExit(f'Unknown prop id: {pid}')
        reset_scene()
        objs = BUILDERS[pid]()
        glb_path = os.path.join(args.out_dir, f'prop-{pid}.glb')
        export_glb(objs, glb_path)
        if args.preview_dir:
            render_preview(objs, os.path.join(args.preview_dir, f'prop-{pid}-preview.png'))
        built.append((pid, glb_path, os.path.getsize(glb_path)))
    for pid, p, sz in built:
        print(f'PROP_BUILT {pid} {p} ({sz} bytes)')


if __name__ == '__main__':
    main()
