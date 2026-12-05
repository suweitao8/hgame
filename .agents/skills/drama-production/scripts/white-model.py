#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""漫剧白模工具（Blender 无头运行，Blender 4.2+ / 5.x）。

  build  --layout <layout.json> --out <dir>
         声明式布局 -> 基础白模（空景）：base.blend、base.glb（WebAsset 场景页 3D 预览）、objects.json、overview.png、plan.png、view-*.png
  export --blend <base.blend> --out <base.glb>
         给已建好的白模补导出 GLB
  stage  --base <base.blend> --staging <staging.json> --out <dir>
         在基础白模上摆替身、道具与机位，查轴线，出逐镜透视图 <镜号>.png、camera-check.json、staged.blend
  report --out <json>
         导出当前已打开 .blend 的物体清单（核对用）

调用：blender --background --factory-startup -P white-model.py -- <mode> --key value
坐标单位为米，Z 向上；白模只做几何与占位，不上贴图、不打真实灯光（Workbench 棚灯出图）。
"""
import bisect
import hashlib
import json
import math
import os
import random
import re
import sys

import bmesh
import bpy
from mathutils import Euler, Matrix, Quaternion, Vector

FPS = 24
WIDTH, HEIGHT = 1280, 720
SENSOR = 36.0
ASPECT = WIDTH / HEIGHT

# 灰阶分类：Workbench 取材质的视口显示色，布景与替身靠明暗区分（替身偏蓝灰，道具偏暖灰）
PALETTE = {
    'plaster': (0.80, 0.80, 0.80),
    'ground': (0.58, 0.58, 0.58),
    'wood': (0.46, 0.46, 0.46),
    'furniture': (0.68, 0.68, 0.68),
    'soft': (0.90, 0.90, 0.90),
    'stone': (0.38, 0.38, 0.38),
    'paper': (0.96, 0.96, 0.96),
    'metal': (0.32, 0.33, 0.36),
    'water': (0.30, 0.35, 0.42),
    'foliage': (0.40, 0.43, 0.40),
    'cloth': (0.74, 0.74, 0.74),
    'figure': (0.56, 0.63, 0.78),
    'prop': (0.56, 0.52, 0.46),
    'guide': (0.72, 0.72, 0.72),
    'asphalt': (0.30, 0.30, 0.31),
    'paint': (0.88, 0.86, 0.70),
    'bark': (0.44, 0.40, 0.36),
}

BOX_FACES = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]


def parse_args():
    argv = sys.argv
    argv = argv[argv.index('--') + 1:] if '--' in argv else []
    if not argv:
        raise SystemExit('usage: blender --background --factory-startup -P white-model.py -- <build|export|stage|report> ...')
    mode, args, i = argv[0], {}, 1
    while i < len(argv):
        token = argv[i]
        if token.startswith('--'):
            if i + 1 < len(argv) and not argv[i + 1].startswith('--'):
                args[token[2:]] = argv[i + 1]
                i += 2
            else:
                args[token[2:]] = True
                i += 1
        else:
            i += 1
    return mode, args


def load_json(file):
    with open(file, 'r', encoding='utf-8') as fh:
        return json.load(fh)


def dump_json(file, data):
    with open(file, 'w', encoding='utf-8') as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)


def fail(message):
    print(f'WHITE_MODEL_ERROR {message}', file=sys.stderr)
    raise SystemExit(1)


# ---------- 材质与网格基础 ----------

def material(kind):
    key = PALETTE.get(kind, PALETTE['furniture'])
    name = f'wm_{kind}'
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (key[0], key[1], key[2], 1.0)
        mat.roughness = 0.9
        mat.metallic = 0.0
    return mat


ACTOR_COLORS = {
    'blue': (0.145, 0.388, 0.922),
    'red': (0.863, 0.149, 0.149),
    'orange': (0.976, 0.451, 0.086),
    'yellow': (0.918, 0.702, 0.031),
    'green': (0.086, 0.639, 0.290),
    'cyan': (0.133, 0.827, 0.933),
    'plum': (0.576, 0.200, 0.918),
    'rose': (0.925, 0.282, 0.600),
    'coral': (0.941, 0.306, 0.216),
    'amber': (0.961, 0.620, 0.043),
    'teal': (0.024, 0.714, 0.831),
    'olive': (0.518, 0.800, 0.086),
    'purple': (0.494, 0.133, 0.808),
    'indigo': (0.310, 0.275, 0.898),
    'crimson': (0.745, 0.071, 0.235),
    'slate': (0.580, 0.639, 0.722),
}
ACTOR_COLOR_KEYS = list(ACTOR_COLORS.keys())

BUILD_PRESETS = {
    'average': {'head_scale': 1.00, 'shoulder_w': 1.00, 'waist_w': 1.00, 'hip_w': 1.00, 'chest_d': 1.00, 'limb_scale': 1.00},
    'male': {'head_scale': 1.00, 'shoulder_w': 1.08, 'waist_w': 0.96, 'hip_w': 0.96, 'chest_d': 1.06, 'limb_scale': 1.05},
    'female': {'head_scale': 0.96, 'shoulder_w': 0.84, 'waist_w': 0.72, 'hip_w': 1.08, 'chest_d': 0.88, 'limb_scale': 0.84},
    'slim': {'head_scale': 0.98, 'shoulder_w': 0.88, 'waist_w': 0.82, 'hip_w': 0.86, 'chest_d': 0.84, 'limb_scale': 0.84},
    'child': {'head_scale': 1.24, 'shoulder_w': 0.82, 'waist_w': 0.92, 'hip_w': 0.90, 'chest_d': 0.92, 'limb_scale': 0.88},
    'elder': {'head_scale': 1.02, 'shoulder_w': 0.86, 'waist_w': 0.90, 'hip_w': 0.90, 'chest_d': 0.88, 'limb_scale': 0.84},
    'broad': {'head_scale': 1.05, 'shoulder_w': 1.24, 'waist_w': 1.12, 'hip_w': 1.10, 'chest_d': 1.24, 'limb_scale': 1.24},
}

TEMPLATE_ASPECTS = {
    'fox': (0.865, 1.442),
    'quadruped': (0.75, 1.40),
    'beast': (0.75, 1.40),
    'golem': (0.50, 0.32),
    'puppet': (0.50, 0.32),
    'serpent': (0.786, 1.143),
    'hydra': (0.786, 1.143),
    'python': (0.786, 1.143),
    'snake': (0.786, 1.143),
    'flying': (1.45, 1.10),
    'bird': (1.45, 1.10),
    'dragon': (1.45, 1.10),
}


def parse_actor_color(actor, spec):
    """返回角色主色 (r, g, b)。支持色名、#RRGGBB 或 [r, g, b]；缺省按编号或 hash 分配。"""
    raw = spec.get('color') if isinstance(spec, dict) else None
    if isinstance(raw, str):
        key = raw.strip().lower()
        if key in ACTOR_COLORS:
            return ACTOR_COLORS[key]
        if re.fullmatch(r'#[0-9a-f]{6}', key):
            return tuple(int(key[i:i + 2], 16) / 255.0 for i in (1, 3, 5))
    elif isinstance(raw, (list, tuple)) and len(raw) >= 3:
        vals = [float(v) for v in raw[:3]]
        if max(vals) > 1.0:
            vals = [v / 255.0 for v in vals]
        return tuple(max(0.0, min(1.0, v)) for v in vals)
    m = re.search(r'(\d+)$', str(actor))
    idx = (int(m.group(1)) - 1) if m else int(hashlib.md5(str(actor).encode('utf-8')).hexdigest()[:8], 16)
    return ACTOR_COLORS[ACTOR_COLOR_KEYS[idx % len(ACTOR_COLOR_KEYS)]]


def _make_solid_mat(name, rgb):
    mat = bpy.data.materials.get(name)
    if mat is None:
        mat = bpy.data.materials.new(name)
        mat.diffuse_color = (rgb[0], rgb[1], rgb[2], 1.0)
        mat.roughness = 0.88
        mat.metallic = 0.0
    return mat


def actor_materials(actor, spec):
    """生成角色的 (主色, 前脸浅色, 下身/关节深色) 三档 Workbench 材质。"""
    rgb = parse_actor_color(actor, spec)
    tag = hashlib.md5(f'{rgb[0]:.3f},{rgb[1]:.3f},{rgb[2]:.3f}'.encode('utf-8')).hexdigest()[:8]
    body = _make_solid_mat(f'wm_actor_{tag}_body', rgb)
    face_rgb = tuple(min(0.95, c * 0.45 + 0.90 * 0.55) for c in rgb)
    dark_rgb = tuple(max(0.08, c * 0.65) for c in rgb)
    return body, _make_solid_mat(f'wm_actor_{tag}_face', face_rgb), _make_solid_mat(f'wm_actor_{tag}_dark', dark_rgb)


def prop_material(prop, fallback='prop'):
    """道具若指定 color 则使用高对比区分色材质，否则退回默认灰阶材质。"""
    if isinstance(prop, dict) and prop.get('color'):
        body, _, _ = actor_materials(f"prop_{prop.get('id', '')}", {'color': prop.get('color')})
        return body
    return material(prop.get('mat', fallback) if isinstance(prop, dict) else fallback)


def new_collection(name):
    coll = bpy.data.collections.get(name)
    if coll is None:
        coll = bpy.data.collections.new(name)
        bpy.context.scene.collection.children.link(coll)
    return coll


def mesh_object(name, verts, faces, mat, coll, smooth=False):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    if smooth:
        me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.update()
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


def prism(name, bottom, height=None, mat=None, coll=None, top=None):
    """四棱柱 / 楔形：bottom 是底面四角（从上方看逆时针），top 省略时为 bottom 整体抬高 height。"""
    if top is None:
        top = [(x, y, z + height) for x, y, z in bottom]
    return mesh_object(name, list(bottom) + list(top), BOX_FACES, mat, coll)


def box(name, at, size, mat, coll, rot=0.0, anchor='bottom'):
    """长方体。at 默认是底面中心（anchor='center' 为几何中心），rot 为绕 Z 的角度（度）。"""
    sx, sy, sz = size
    hx, hy = sx / 2, sy / 2
    x, y, z = at
    z0 = z if anchor == 'bottom' else z - sz / 2
    r = math.radians(rot or 0.0)
    c, s = math.cos(r), math.sin(r)
    bottom = []
    for dx, dy in ((-hx, -hy), (hx, -hy), (hx, hy), (-hx, hy)):
        bottom.append((x + dx * c - dy * s, y + dx * s + dy * c, z0))
    return prism(name, bottom, sz, mat, coll)


def cylinder(name, at, r, h, mat, coll, segments=24, r_top=None, smooth=True):
    """圆柱 / 圆台 / 圆锥：at 是底面圆心。"""
    rt = r if r_top is None else r_top
    x, y, z = at
    verts = []
    for radius, zz in ((r, z), (rt, z + h)):
        for i in range(segments):
            a = 2 * math.pi * i / segments
            verts.append((x + radius * math.cos(a), y + radius * math.sin(a), zz))
    faces = [(i, (i + 1) % segments, segments + (i + 1) % segments, segments + i) for i in range(segments)]
    faces.append(tuple(reversed(range(segments))))
    faces.append(tuple(range(segments, 2 * segments)))
    ob = mesh_object(name, verts, faces, mat, coll, smooth=False)
    if smooth:
        ob.data.polygons.foreach_set('use_smooth', [True] * segments + [False] * 2)
    return ob


def ellipsoid(name, center, radii, mat, coll, subdiv=3, jitter=0.0, seed=0, smooth=True, rot=None):
    """椭球（岩块用 jitter 抖动顶点，faceted 观感）。rot 为 XYZ 欧拉角（弧度），绕中心转，顶点仍是世界坐标。"""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=1.0)
    rnd = random.Random(seed)
    origin = Vector(center)
    spin = Euler(rot, 'XYZ').to_matrix() if rot else None
    for v in bm.verts:
        k = 1.0 + (rnd.uniform(-jitter, jitter) if jitter else 0.0)
        co = Vector((v.co.x * radii[0] * k, v.co.y * radii[1] * k, v.co.z * radii[2] * k))
        v.co = (spin @ co if spin else co) + origin
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    if smooth:
        me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    me.update()
    me.materials.append(mat)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


def ring_prism(name, c0, u0, v0, c1, u1, v1, mat, coll, segments=8):
    """连接两处 3D 截面环的削面棱柱（用于躯干、骨盆与四肢节段）。"""
    c0, u0, v0 = Vector(c0), Vector(u0), Vector(v0)
    c1, u1, v1 = Vector(c1), Vector(u1), Vector(v1)
    verts = []
    for c, u, v in ((c0, u0, v0), (c1, u1, v1)):
        for i in range(segments):
            a = 2 * math.pi * i / segments
            verts.append(tuple(c + u * math.cos(a) + v * math.sin(a)))
    faces = [(i, (i + 1) % segments, segments + (i + 1) % segments, segments + i) for i in range(segments)]
    faces.append(tuple(reversed(range(segments))))
    faces.append(tuple(range(segments, 2 * segments)))
    cross_ref = u0.cross(v0)
    if cross_ref.length_squared < u1.cross(v1).length_squared:
        cross_ref = u1.cross(v1)
    if cross_ref.dot(c1 - c0) < 0:
        faces = [tuple(reversed(f)) for f in faces]
    return mesh_object(name, verts, faces, mat, coll, smooth=False)


def limb_segment(name, p0, p1, r0, r1, mat, coll, segments=8):
    """在局部两点 p0 -> p1 间生成 8 棱削面圆台。"""
    p0, p1 = Vector(p0), Vector(p1)
    axis = p1 - p0
    if axis.length < 1e-5:
        axis = Vector((0.0, 0.0, 1e-3))
    n = axis.normalized()
    ref = Vector((1.0, 0.0, 0.0)) if abs(n.x) < 0.85 else Vector((0.0, 1.0, 0.0))
    u = n.cross(ref).normalized()
    v = n.cross(u).normalized()
    return ring_prism(name, p0, u * r0, v * r0, p1, u * r1, v * r1, mat, coll, segments=segments)


def world_bounds(objs):
    lo = [float('inf')] * 3
    hi = [float('-inf')] * 3
    for ob in objs:
        if ob.type != 'MESH' or not ob.data.vertices:
            continue
        mw = ob.matrix_world
        for v in ob.data.vertices:
            p = mw @ v.co
            for k in range(3):
                lo[k] = min(lo[k], p[k])
                hi[k] = max(hi[k], p[k])
    return {'min': [round(v, 3) for v in lo], 'max': [round(v, 3) for v in hi]}


# ---------- 布局构件 ----------

class Ctx:
    def __init__(self):
        self.set = new_collection('Set')
        self.guides = new_collection('Guides')
        self.markers = new_collection('Markers')
        self.cast = new_collection('Cast')
        self.props = new_collection('Props')
        self.cameras = new_collection('Cameras')
        self.objects = []
        self.heights = {}
        self.doors = {}
        self.lights = []


def build_box(item, ctx):
    return {'parts': [box(item['id'], item['at'], item['size'], material(item.get('mat', 'furniture')), ctx.set,
                         rot=item.get('rot', 0.0), anchor=item.get('anchor', 'bottom'))]}


def build_plane(item, ctx):
    return build_box({**item, 'size': [item['size'][0], item['size'][1], 0.02]}, ctx)


def build_cyl(item, ctx):
    return {'parts': [cylinder(item['id'], item['at'], item['r'], item['h'], material(item.get('mat', 'furniture')), ctx.set,
                               segments=int(item.get('segments', 24)), r_top=item.get('rTop'), smooth=item.get('smooth', True))]}


def build_sphere(item, ctx):
    r = item.get('r', 0.5)
    radii = list(r) if isinstance(r, list) else [r, r, r]
    return {'parts': [ellipsoid(item['id'], item['at'], radii, material(item.get('mat', 'furniture')), ctx.set,
                                subdiv=int(item.get('subdiv', 3)))]}


def build_rock(item, ctx):
    size = item.get('size', [1, 1, 1])
    at = item['at']
    center = (at[0], at[1], at[2] + size[2] / 2)
    return {'parts': [ellipsoid(item['id'], center, [s / 2 for s in size], material(item.get('mat', 'stone')), ctx.set,
                                subdiv=int(item.get('subdiv', 2)), jitter=item.get('jitter', 0.16), seed=int(item.get('seed', 1)),
                                smooth=bool(item.get('smooth', True)), rot=item.get('rot'))]}


def build_wall(item, ctx):
    """直墙：from/to 是墙中线两端，openings 沿墙量距（at 为距 from 的距离）。门带可旋转的铰链空物体，窗带窗框、格栅与可选窗纸。"""
    wid = item['id']
    ax, ay = item['from'][0], item['from'][1]
    bx, by = item['to'][0], item['to'][1]
    length = math.hypot(bx - ax, by - ay)
    ux, uy = (bx - ax) / length, (by - ay) / length
    h, t, z0 = float(item.get('h', 2.55)), float(item.get('t', 0.16)), float(item.get('z', 0.0))
    plaster = material(item.get('mat', 'plaster'))
    wood = material(item.get('wood', 'wood'))
    parts = []

    def P(s, n, z):
        return (ax + ux * s - uy * n, ay + uy * s + ux * n, z)

    def seg(name, s0, s1, zb, zt, nt=None):
        nt = t if nt is None else nt
        bottom = [P(s0, -nt / 2, zb), P(s1, -nt / 2, zb), P(s1, nt / 2, zb), P(s0, nt / 2, zb)]
        ob = prism(f'{wid} {name}', bottom, zt - zb, plaster, ctx.set)
        parts.append(ob)
        return ob

    def bar(name, sc, nc, zc, sl, nl, zh, mat=None):
        mat = wood if mat is None else mat
        bottom = [P(sc - sl / 2, nc - nl / 2, zc - zh / 2), P(sc + sl / 2, nc - nl / 2, zc - zh / 2),
                  P(sc + sl / 2, nc + nl / 2, zc - zh / 2), P(sc - sl / 2, nc + nl / 2, zc - zh / 2)]
        ob = prism(f'{wid} {name}', bottom, zh, mat, ctx.set)
        parts.append(ob)
        return ob

    openings = sorted(item.get('openings', []), key=lambda o: o['at'])
    cursor, tag = 0.0, ''
    for k, op in enumerate(openings):
        c, w = float(op['at']), float(op.get('w', 0.9))
        left, right = c - w / 2, c + w / 2
        tag = '' if len(openings) == 1 else f' {k + 1}'
        if left > cursor + 1e-4:
            seg('left' + tag, cursor, left, z0, z0 + h)
        if op.get('kind', 'door') == 'door':
            dh = float(op.get('h', 1.95))
            jw, jt = 0.075, t + 0.05
            seg('head' + tag, left, right, z0 + dh, z0 + h)
            bar(f'door{tag} jamb', left, 0, z0 + dh / 2, jw, jt, dh)
            bar(f'door{tag} jamb b', right, 0, z0 + dh / 2, jw, jt, dh)
            bar(f'door{tag} lintel', c, 0, z0 + dh, w + jw * 2, jt, 0.09)
            leaf_w, leaf_h, leaf_t = w - jw - 0.01, dh - 0.095, 0.06
            hinge = bpy.data.objects.new(f'{wid} door{tag} hinge', None)
            hinge.empty_display_size = 0.2
            hinge.location = P(left + jw / 2, 0, z0)
            ctx.set.objects.link(hinge)
            door_id = op.get('id') or f'{wid} door{tag}'
            hinge['wm_door'] = door_id
            leaf = box(f'{wid} door{tag} leaf', (0, leaf_w / 2, 0), (leaf_t, leaf_w, leaf_h), wood, ctx.set)
            latch = box(f'{wid} door{tag} latch', (leaf_t / 2 + 0.012, leaf_w - 0.1, 1.0), (0.05, 0.12, 0.06), wood, ctx.set)
            brace = box(f'{wid} door{tag} brace', (leaf_t / 2 + 0.012, leaf_w / 2, dh * 0.6), (0.04, leaf_w - 0.06, 0.1), wood, ctx.set)
            for ob in (leaf, latch, brace):
                ob.parent = hinge
                parts.append(ob)
            parts.append(hinge)
            ctx.doors[door_id] = {'hinge': hinge.name, 'at': [round(v, 3) for v in hinge.location], 'width': w,
                                  'label': op.get('label', door_id)}
        else:
            sill, wh = float(op.get('sill', 0.9)), float(op.get('h', 1.1))
            jt = t + 0.05
            zc = z0 + sill + wh / 2
            seg('sill' + tag, left, right, z0, z0 + sill)
            seg('head' + tag, left, right, z0 + sill + wh, z0 + h)
            bar(f'window{tag} jamb', left, 0, zc, 0.085, jt, wh + 0.12)
            bar(f'window{tag} jamb b', right, 0, zc, 0.085, jt, wh + 0.12)
            bar(f'window{tag} rail', c, 0, z0 + sill, w + 0.1, jt, 0.095)
            bar(f'window{tag} rail b', c, 0, z0 + sill + wh, w + 0.1, jt, 0.095)
            if op.get('lattice', True):
                count = max(1, int(round(w / 0.13)))
                for j in range(1, count + 1):
                    bar(f'window{tag} lattice {j}', left + j * w / (count + 1), 0, zc, 0.021, 0.11, wh - 0.04)
                for frac in (0.165, 0.835):
                    bar(f'window{tag} lattice rail', c, 0, z0 + sill + wh * frac, w, 0.11, 0.027)
            if op.get('paper'):
                bar(f'window{tag} paper', c, 0, zc, w, 0.019, wh, material('paper'))
        cursor = right
    if cursor < length - 1e-4:
        seg('right' + tag, cursor, length, z0, z0 + h)
    return {'parts': parts}


def build_room(item, ctx):
    """房间：四墙 + 地板（+ 可选吊顶）。walls 里每侧开口的 at 用绝对坐标（南北墙量 x，东西墙量 y）。
    omit 省略某侧墙（与相邻房间共用墙时另用 wall 建）；cutaway 列出的墙在总览图和俯视图里隐藏（剖面）。"""
    x0, y0 = item['at'][0], item['at'][1]
    sx, sy = item['size']
    h, t = float(item.get('h', 2.55)), float(item.get('t', 0.16))
    z0 = float(item.get('z', 0.0))
    x1, y1 = x0 + sx, y0 + sy
    omit = set(item.get('omit', []))
    cut = set(item.get('cutaway', ['s', 'w']))
    walls = item.get('walls', {})
    sides = {
        's': ((x0, y0), (x1, y0), lambda v: v - x0),
        'e': ((x1, y0), (x1, y1), lambda v: v - y0),
        'n': ((x1, y1), (x0, y1), lambda v: x1 - v),
        'w': ((x0, y1), (x0, y0), lambda v: y1 - v),
    }
    parts = []
    for side, (a, b, along) in sides.items():
        if side in omit:
            continue
        openings = []
        for op in walls.get(side, []):
            op = dict(op)
            op['at'] = along(float(op['at']))
            openings.append(op)
        entry = build_wall({'id': f"{item['id']} {side} wall", 'from': a, 'to': b, 'h': h, 't': t, 'z': z0,
                            'mat': item.get('mat', 'plaster'), 'openings': openings}, ctx)
        for ob in entry['parts']:
            if side in cut:
                ob['wm_hide'] = sorted(set(ob.get('wm_hide', [])) | {'overview', 'plan'})
        parts += entry['parts']
    floor = item.get('floor', 'ground')
    if floor:
        parts.append(box(f"{item['id']} floor", (x0 + sx / 2, y0 + sy / 2, z0 - 0.15), (sx + t, sy + t, 0.15), material(floor), ctx.set))
    if item.get('ceiling'):
        top = box(f"{item['id']} ceiling", (x0 + sx / 2, y0 + sy / 2, z0 + h), (sx + t, sy + t, 0.12), material('plaster'), ctx.set)
        top['wm_hide'] = ['overview', 'plan']
        parts.append(top)
    return {'parts': parts}


def build_roof(item, ctx):
    """人字屋顶：at 是屋檐矩形一角（支持 [x,y] + z 或 [x,y,z]），ridge 为屋脊方向，overhang 为出檐。"""
    x0, y0 = item['at'][0], item['at'][1]
    sx, sy = item['size']
    z_default = item['at'][2] if len(item['at']) > 2 else 0.0
    z, h, ov = float(item.get('z', z_default)), float(item.get('h', 1.5)), float(item.get('overhang', 0.4))
    # 檐口四角 a/b/c/d（俯视逆时针）+ 两端屋脊点 r1/r2；面用顶点索引，朝外法线。
    verts = [
        (x0 - ov, y0 - ov, z), (x0 + sx + ov, y0 - ov, z),
        (x0 + sx + ov, y0 + sy + ov, z), (x0 - ov, y0 + sy + ov, z),
    ]
    if item.get('ridge', 'x') == 'x':
        verts += [(x0 - ov, y0 + sy / 2, z + h), (x0 + sx + ov, y0 + sy / 2, z + h)]
        faces = [(0, 1, 5, 4), (2, 3, 4, 5), (3, 0, 4), (1, 2, 5)]
    else:
        verts += [(x0 + sx / 2, y0 - ov, z + h), (x0 + sx / 2, y0 + sy + ov, z + h)]
        faces = [(0, 4, 5, 3), (1, 2, 5, 4), (0, 1, 4), (2, 3, 5)]
    return {'parts': [mesh_object(item['id'], verts, faces, material(item.get('mat', 'wood')), ctx.set)]}


def build_terrain(item, ctx):
    """地形：grid 是 rows(y) x cols(x) 的高度表（米），xs/ys 省略时在 at/size 范围内等距；smooth 做平滑插值。
    建好后登记高度函数，供 path/fence 的 drape 贴地。"""
    cx, cy = item['at'][0], item['at'][1]
    sx, sy = item.get('size', [40, 40])
    grid = item['grid']
    ny, nx = len(grid), len(grid[0])
    if nx < 2 or ny < 2:
        fail(f"terrain {item['id']}: grid 每个方向至少 2 个控制点")
    z0, amp = float(item.get('z', 0.0)), float(item.get('amp', 1.0))
    xs = item.get('xs') or [cx - sx / 2 + sx * i / (nx - 1) for i in range(nx)]
    ys = item.get('ys') or [cy - sy / 2 + sy * j / (ny - 1) for j in range(ny)]
    if len(xs) != nx or len(ys) != ny:
        fail(f"terrain {item['id']}: xs/ys 长度须与 grid 一致")
    smooth = item.get('smooth', True)

    def height(x, y):
        i = min(max(bisect.bisect_right(xs, x) - 1, 0), nx - 2)
        j = min(max(bisect.bisect_right(ys, y) - 1, 0), ny - 2)
        u = (x - xs[i]) / (xs[i + 1] - xs[i])
        v = (y - ys[j]) / (ys[j + 1] - ys[j])
        if smooth:
            u = u * u * (3 - 2 * u)
            v = v * v * (3 - 2 * v)

        def row(jj):
            lo, hi = grid[jj][i], grid[jj][i + 1]
            return lo + (hi - lo) * u
        return z0 + amp * (row(j) + (row(j + 1) - row(j)) * v)

    ctx.heights[item['id']] = height
    sub = int(item.get('subdiv', 24))

    def samples(breaks, step):
        # 采样点落在每个控制点上，控制点之间再按 step 细分：高度表的折线（路缘、崖沿）才能精确成型
        out = [breaks[0]]
        for a, b in zip(breaks, breaks[1:]):
            n = max(1, int(round((b - a) / step)))
            out += [a + (b - a) * k / n for k in range(1, n + 1)]
        return out

    xs_s = samples(xs, (xs[-1] - xs[0]) / sub)
    ys_s = samples(ys, (ys[-1] - ys[0]) / sub)
    nx_s = len(xs_s)
    verts = [(x, y, height(x, y)) for y in ys_s for x in xs_s]
    faces = [(jj * nx_s + ii, jj * nx_s + ii + 1, (jj + 1) * nx_s + ii + 1, (jj + 1) * nx_s + ii)
             for jj in range(len(ys_s) - 1) for ii in range(nx_s - 1)]
    return {'parts': [mesh_object(item['id'], verts, faces, material(item.get('mat', 'ground')), ctx.set, smooth=True)]}


def ground_z(item, point, ctx):
    """path/fence 的落地高度：drape 指定地形 id 时贴地，否则取点自带的 z 或 0。"""
    drape = item.get('drape')
    if drape:
        fn = ctx.heights.get(drape)
        if fn is None:
            fail(f"{item['id']}: 找不到地形 {drape!r}（drape 要写在它后面）")
        return fn(point[0], point[1])
    return float(point[2]) if len(point) > 2 else 0.0


def build_path(item, ctx):
    """带状路面 / 河道：points 是中线折点，w 是宽度；压在地形上时写 drape。"""
    pts = item['points']
    w, zoff = float(item.get('w', 4.0)), float(item.get('z', 0.05))
    left, right = [], []
    for k, p in enumerate(pts):
        p0, p1 = pts[max(k - 1, 0)], pts[min(k + 1, len(pts) - 1)]
        dx, dy = p1[0] - p0[0], p1[1] - p0[1]
        length = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / length, dx / length
        z = ground_z(item, p, ctx) + zoff
        left.append((p[0] + nx * w / 2, p[1] + ny * w / 2, z))
        right.append((p[0] - nx * w / 2, p[1] - ny * w / 2, z))
    faces = [(k, len(pts) + k, len(pts) + k + 1, k + 1) for k in range(len(pts) - 1)]
    return {'parts': [mesh_object(item['id'], left + right, faces, material(item.get('mat', 'ground')), ctx.set)]}


def build_fence(item, ctx):
    """栏杆 / 篱笆：沿折线按 spacing 立柱，rails 是各横杆离地高度。"""
    pts = item['points']
    h, spacing, post = float(item.get('h', 1.1)), float(item.get('spacing', 2.0)), float(item.get('post', 0.1))
    rails = item.get('rails', [0.35, 0.9])
    zoff = float(item.get('z', 0.0))
    mat = material(item.get('mat', 'wood'))
    posts = []
    for k in range(len(pts) - 1):
        a, b = pts[k], pts[k + 1]
        length = math.hypot(b[0] - a[0], b[1] - a[1])
        count = max(1, int(math.ceil(length / spacing)))
        for i in range(count + 1):
            if k > 0 and i == 0:
                continue
            s = i / count
            posts.append((a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s))
    parts = []
    for k, p in enumerate(posts):
        parts.append(box(f"{item['id']} post {k + 1}", (p[0], p[1], ground_z(item, p, ctx) + zoff), (post, post, h), mat, ctx.set))
    for k in range(len(posts) - 1):
        a, b = posts[k], posts[k + 1]
        dx, dy = b[0] - a[0], b[1] - a[1]
        length = math.hypot(dx, dy) or 1.0
        nx, ny = -dy / length * 0.03, dx / length * 0.03
        for r in rails:
            za, zb = ground_z(item, a, ctx) + zoff + r, ground_z(item, b, ctx) + zoff + r
            bottom = [(a[0] - nx, a[1] - ny, za), (b[0] - nx, b[1] - ny, zb), (b[0] + nx, b[1] + ny, zb), (a[0] + nx, a[1] + ny, za)]
            parts.append(prism(f"{item['id']} rail", bottom, 0.08, mat, ctx.set))
    return {'parts': parts}


def _limb_seg(name, p0, p1, r0, r1, mat, coll, segments=8):
    v0, v1 = Vector(p0), Vector(p1)
    dv = v1 - v0
    length = dv.length
    if length < 1e-4:
        return None
    ob = cylinder(name, (0, 0, 0), r0, length, mat, coll, segments=segments, r_top=r1, smooth=True)
    ob.location = v0
    ob.rotation_mode = 'QUATERNION'
    ob.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(dv.normalized())
    return ob


def tree_parts(item, ctx, name, at, h):
    trunk = float(item.get('trunk', 0.16))
    canopy = item.get('canopy', [2.6, 2.6, 3.0])
    style = str(item.get('style', '')).lower()
    parts = []
    if style == 'bent_pine':
        lean = item.get('lean', [h * 0.55, 0.0])
        lx, ly = float(lean[0]), float(lean[1])
        bark_mat = material('bark') if 'bark' in PALETTE else material('wood')
        fol_mat = material('foliage')
        # 5-segment curved main trunk (graceful Huangshan-style S-bend)
        pts = []
        for i in range(6):
            t = i / 5.0
            curve = (t ** 1.35)
            x = at[0] + lx * curve
            y = at[1] + ly * curve
            z = at[2] + h * (0.86 * t - 0.08 * t * t)
            pts.append((x, y, z))
        for i in range(5):
            r0 = trunk * (1.0 - 0.55 * (i / 5.0))
            r1 = trunk * (1.0 - 0.55 * ((i + 1) / 5.0))
            seg = _limb_seg(f'{name} trunk_{i}', pts[i], pts[i + 1], r0, r1, bark_mat, ctx.set)
            if seg:
                parts.append(seg)
        # Secondary forked limb curving out slightly lower & wider
        if item.get('fork', True):
            base_pt = pts[2]
            fork_mid = (base_pt[0] + lx * 0.48, base_pt[1] + ly * 0.3 - 0.6, base_pt[2] + h * 0.18)
            fork_tip = (base_pt[0] + lx * 0.92, base_pt[1] + ly * 0.5 - 1.0, base_pt[2] + h * 0.28)
            for idx, (a, b, ra, rb) in enumerate(((base_pt, fork_mid, trunk * 0.55, trunk * 0.36), (fork_mid, fork_tip, trunk * 0.36, trunk * 0.2))):
                seg = _limb_seg(f'{name} fork_{idx}', a, b, ra, rb, bark_mat, ctx.set)
                if seg:
                    parts.append(seg)
            parts.append(ellipsoid(f'{name} pad_fork', (fork_tip[0], fork_tip[1], fork_tip[2] + 0.25),
                                   [canopy[0] * 0.42, canopy[1] * 0.36, max(0.45, canopy[2] * 0.18)], fol_mat, ctx.set, subdiv=2))
        # Layered flat horizontal pine canopy pads along upper crown
        top = pts[-1]
        mid = pts[4]
        pad_specs = [
            (top[0], top[1], top[2] + 0.35, 0.55, 0.42, 0.22),
            (top[0] - lx * 0.26, top[1] - ly * 0.15, top[2] + 0.12, 0.46, 0.36, 0.18),
            (top[0] + lx * 0.28, top[1] + ly * 0.12, top[2] + 0.05, 0.44, 0.34, 0.17),
            (mid[0] - lx * 0.18, mid[1] + 0.5, mid[2] + 0.25, 0.38, 0.32, 0.16),
            (top[0] + lx * 0.08, top[1] - 0.45, top[2] + 0.62, 0.36, 0.30, 0.16),
        ]
        for idx, (px, py, pz, rx, ry, rz) in enumerate(pad_specs):
            parts.append(ellipsoid(f'{name} pad_{idx}', (px, py, pz),
                                   [canopy[0] * rx, canopy[1] * ry, max(0.38, canopy[2] * rz)], fol_mat, ctx.set, subdiv=2))
    elif item.get('pine'):
        parts.append(cylinder(f'{name} trunk', at, trunk, h * 0.5, material('wood'), ctx.set, segments=10, smooth=False))
        for frac, radius, rise in ((0.28, 1.0, 0.34), (0.5, 0.74, 0.3), (0.7, 0.48, 0.3)):
            parts.append(cylinder(f'{name} canopy', (at[0], at[1], at[2] + h * frac), canopy[0] / 2 * radius, h * rise,
                                  material('foliage'), ctx.set, segments=12, r_top=0.02, smooth=False))
    else:
        parts.append(cylinder(f'{name} trunk', at, trunk, h * 0.6, material('wood'), ctx.set, segments=10, smooth=False))
        parts.append(ellipsoid(f'{name} canopy', (at[0], at[1], at[2] + h * 0.72), [canopy[0] / 2, canopy[1] / 2, canopy[2] / 2],
                               material('foliage'), ctx.set, subdiv=2))
    return parts


def build_tree(item, ctx):
    at = list(item['at']) + [0.0] * (3 - len(item['at']))
    if item.get('drape'):
        at[2] = ground_z(item, at, ctx)
    return {'parts': tree_parts(item, ctx, item['id'], at, float(item.get('h', 5.0)))}


def build_forest(item, ctx):
    """成片树木：在 at/size 范围内按 seed 撒点，avoid 是 [[x, y, 半径], ...] 的空地（角色站位处不种树）；drape 贴地形。"""
    cx, cy = item['at'][0], item['at'][1]
    sx, sy = item['size']
    z = float(item['at'][2]) if len(item['at']) > 2 else 0.0
    count, seed = int(item.get('count', 40)), int(item.get('seed', 1))
    avoid = item.get('avoid', [])
    gap = float(item.get('gap', 2.5))
    lo_h, hi_h = item.get('h', [4.0, 7.0])
    rnd = random.Random(seed)
    placed, parts = [], []
    for _ in range(count * 30):
        if len(placed) >= count:
            break
        x, y = cx - sx / 2 + rnd.random() * sx, cy - sy / 2 + rnd.random() * sy
        if any(math.hypot(x - c[0], y - c[1]) < c[2] for c in avoid):
            continue
        if any(math.hypot(x - p[0], y - p[1]) < gap for p in placed):
            continue
        placed.append((x, y))
        tree = dict(item, h=lo_h + (hi_h - lo_h) * rnd.random())
        parts += tree_parts(tree, ctx, f"{item['id']} {len(placed):03d}", (x, y, ground_z(item, (x, y, z), ctx) if item.get('drape') else z), tree['h'])
    return {'parts': parts}


DIRS = {'+y': (0, 1), '-y': (0, -1), '+x': (1, 0), '-x': (-1, 0)}


def build_stairs(item, ctx):
    """台阶：at 是第一级的落脚边中点，size [宽, 总进深]，向 dir 方向上升 h。"""
    sx, sy = item['size']
    x0, y0 = item['at'][0], item['at'][1]
    z0 = float(item['at'][2]) if len(item['at']) > 2 else 0.0
    steps, rise = int(item.get('steps', 6)), float(item.get('h', 1.2))
    dx, dy = DIRS[item.get('dir', '+y')]
    run = sy if dx == 0 else sx
    width = sx if dx == 0 else sy
    parts = []
    for i in range(steps):
        along, height = (i + 0.5) * run / steps, (i + 1) * rise / steps
        at = (x0 + dx * along, y0 + dy * along, z0)
        size = (width, run / steps, height) if dx == 0 else (run / steps, width, height)
        parts.append(box(f"{item['id']} step {i + 1}", at, size, material(item.get('mat', 'stone')), ctx.set))
    return {'parts': parts}


def build_ramp(item, ctx):
    """斜坡 / 楔形：at 是坡脚前缘中点，size [宽, 进深]，向 dir 方向升高 h。"""
    sx, sy = item['size']
    x0, y0 = item['at'][0], item['at'][1]
    z0 = float(item['at'][2]) if len(item['at']) > 2 else 0.0
    h = float(item.get('h', 1.0))
    dx, dy = DIRS[item.get('dir', '+y')]
    corners = []
    for across, along in ((-1, 0), (1, 0), (1, 1), (-1, 1)):
        if dx == 0:
            corners.append((x0 + across * sx / 2, y0 + dy * along * sy, along * h))
        else:
            corners.append((x0 + dx * along * sx, y0 + across * sy / 2, along * h))
    bottom = [(x, y, z0) for x, y, _ in corners]
    top = [(x, y, z0 + z) for x, y, z in corners]
    return {'parts': [prism(item['id'], bottom, mat=material(item.get('mat', 'ground')), coll=ctx.set, top=top)]}


def build_round_platform(item, ctx):
    """圆形石台/演武台/祭坛：at 为底面圆心，r 半径，h 总高，tiers 同心台阶环数（默认 1）。"""
    at = item['at']
    x0, y0 = float(at[0]), float(at[1])
    z0 = float(at[2]) if len(at) > 2 else 0.0
    r = float(item.get('r', 5.0))
    h = float(item.get('h', 0.6))
    tiers = max(1, int(item.get('tiers', 1)))
    step_r = float(item.get('stepR', 0.65))
    segs = max(16, int(item.get('segments', 36)))
    mat = material(item.get('mat', 'stone'))
    parts = []
    tier_h = h / tiers
    for i in range(tiers):
        ri = r + (tiers - 1 - i) * step_r
        zi = z0 + i * tier_h
        parts.append(cylinder(f"{item['id']} tier{i}", (x0, y0, zi), ri, tier_h, mat, ctx.set, segments=segs, smooth=True))
    return {'parts': parts}


def build_arc_pillars(item, ctx):
    """圆弧阵列石柱/战旗柱：at 圆心，r 半径，fromDeg..toDeg 起止角，count 根数，pillarR/pillarH，flag 可选旗帜。"""
    at = item['at']
    x0, y0 = float(at[0]), float(at[1])
    z0 = float(at[2]) if len(at) > 2 else 0.0
    r = float(item.get('r', 6.0))
    a0 = float(item.get('fromDeg', -60.0))
    a1 = float(item.get('toDeg', 60.0))
    count = max(1, int(item.get('count', 6)))
    pr = float(item.get('pillarR', 0.22))
    ph = float(item.get('pillarH', 3.6))
    mat = material(item.get('mat', 'stone'))
    flag_mat = material(item.get('flagMat', 'wood'))
    has_flag = bool(item.get('flag', False))
    parts = []
    for i in range(count):
        t = 0.5 if count == 1 else i / (count - 1)
        ang = math.radians(a0 + (a1 - a0) * t)
        px, py = x0 + r * math.cos(ang), y0 + r * math.sin(ang)
        parts.append(cylinder(f"{item['id']} p{i}", (px, py, z0), pr * 1.35, 0.35, mat, ctx.set, segments=12, smooth=True))
        parts.append(cylinder(f"{item['id']} c{i}", (px, py, z0 + 0.35), pr, ph - 0.35, mat, ctx.set, segments=12, smooth=True))
        if has_flag:
            fw = float(item.get('flagW', 1.25))
            fh = float(item.get('flagH', 0.65))
            fx, fy = px + math.cos(ang) * (pr + fw * 0.5), py + math.sin(ang) * (pr + fw * 0.5)
            parts.append(box(f"{item['id']} f{i}", (fx, fy, z0 + ph - fh * 0.65), (fw, 0.04, fh), flag_mat, ctx.set, rot=math.degrees(ang), anchor='center'))
    return {'parts': parts}


def build_chinese_roof(item, ctx):
    """中式单檐/重檐歇山飞檐屋顶：at 底面中心，size [宽, 进深, 总高]，eave 挑檐，tiers 层数(1/2)，rot 旋转角(度)。"""
    at = item['at']
    x0, y0 = float(at[0]), float(at[1])
    z0 = float(at[2]) if len(at) > 2 else 0.0
    sx, sy, sh = [float(v) for v in item.get('size', [10.0, 7.0, 3.2])]
    eave = float(item.get('eave', 1.1))
    tiers = max(1, min(2, int(item.get('tiers', 2))))
    rot_rad = math.radians(float(item.get('rot', 0.0)))
    c, s = math.cos(rot_rad), math.sin(rot_rad)
    mat = material(item.get('mat', 'roof'))

    def rot_pt(dx, dy, dz):
        return (x0 + dx * c - dy * s, y0 + dx * s + dy * c, z0 + dz)

    parts = []
    for t in range(tiers):
        frac0 = t / tiers
        frac1 = (t + 1) / tiers
        scale_b = 1.0 - 0.16 * t
        scale_t = 0.52 if t == tiers - 1 else (scale_b * 0.72)
        bw, bd = (sx + 2 * eave) * scale_b, (sy + 2 * eave) * scale_b
        tw, td = sx * scale_t, sy * (0.12 if t == tiers - 1 else scale_t)
        zb = sh * frac0
        zt = sh * frac1
        bottom = [rot_pt(ax * bw / 2, ay * bd / 2, zb) for ax, ay in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        top = [rot_pt(ax * tw / 2, ay * td / 2, zt) for ax, ay in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        parts.append(prism(f"{item['id']} tier{t}", bottom, mat=mat, coll=ctx.set, top=top))
    # 正脊
    ridge_w = sx * 0.56
    parts.append(box(f"{item['id']} ridge", (x0, y0, z0 + sh), (ridge_w, 0.28, 0.28), mat, ctx.set, rot=math.degrees(rot_rad), anchor='bottom'))
    return {'parts': parts}


def build_building(item, ctx):
    """完整单体建筑（墙体 + 自动对齐屋顶 + 可选石台基/檐柱，彻底杜绝屋顶悬空错位）：
    at 为底面中心 [cx, cy, z]，size 为墙体 [sx, sy, h]，roof 支持 gable(双坡人字) | chinese(歇山飞檐) | flat(平顶)。"""
    at = item['at']
    cx, cy = float(at[0]), float(at[1])
    z0 = float(at[2]) if len(at) > 2 else 0.0
    sx, sy, h = [float(v) for v in item['size']]
    plinth = float(item.get('plinth', 0.0))
    wall_mat = material(item.get('mat', 'plaster'))
    roof_mat_name = item.get('roofMat', 'stone')
    parts = []
    if plinth > 0:
        parts.append(box(f"{item['id']} plinth", (cx, cy, z0), (sx + 0.5, sy + 0.5, plinth),
                         material('stone'), ctx.set, anchor='bottom'))
    wall_z = z0 + plinth
    parts.append(box(f"{item['id']} body", (cx, cy, wall_z), (sx, sy, h), wall_mat, ctx.set, anchor='bottom'))
    roof_kind = str(item.get('roof', 'gable')).lower()
    roof_z = wall_z + h - 0.05
    roof_h = float(item.get('roofH', max(1.4, min(sx, sy) * 0.28)))
    ov = float(item.get('overhang', 0.6))
    if roof_kind == 'chinese':
        cr = build_chinese_roof({
            'id': f"{item['id']} roof", 'at': [cx, cy, roof_z],
            'size': [sx + ov * 2, sy + ov * 2, roof_h],
            'tiers': int(item.get('tiers', 1)), 'mat': roof_mat_name,
        }, ctx)
        parts.extend(cr['parts'])
    elif roof_kind == 'gable':
        ridge = item.get('ridge', 'y' if sy >= sx else 'x')
        rf = build_roof({
            'id': f"{item['id']} roof", 'at': [cx - sx / 2, cy - sy / 2],
            'size': [sx, sy], 'z': roof_z, 'h': roof_h, 'ridge': ridge, 'overhang': ov, 'mat': roof_mat_name,
        }, ctx)
        parts.extend(rf['parts'])
    else:
        parts.append(box(f"{item['id']} roof", (cx, cy, roof_z), (sx + ov, sy + ov, 0.25),
                         material(roof_mat_name), ctx.set, anchor='bottom'))
    return {'parts': parts}


def validate_layout_geometry(objects):
    """建完基础白模后按真实世界包围盒自动核查结构完整性：拦截悬空屋顶、陷地屋顶、树长在屋檐/建筑内。"""
    warnings = []
    supports = [o for o in objects if o.get('type') in ('box', 'room', 'wall', 'cyl', 'building', 'round_platform')]
    roof_like = [
        o for o in objects
        if o.get('type') in ('roof', 'chinese_roof')
        or (o.get('type') == 'ramp' and o.get('mat') != 'cloth' and o.get('bounds', {}).get('min', [0, 0, 0])[2] >= 2.0)
    ]
    buildings_and_roofs = [
        o for o in objects
        if o.get('type') in ('roof', 'chinese_roof', 'building', 'room')
        or (o.get('type') == 'ramp' and o.get('bounds', {}).get('min', [0, 0, 0])[2] >= 2.0)
    ]

    def xy_overlap(a, b):
        ox = max(0.0, min(a['max'][0], b['max'][0]) - max(a['min'][0], b['min'][0]))
        oy = max(0.0, min(a['max'][1], b['max'][1]) - max(a['min'][1], b['min'][1]))
        return ox * oy

    for r in roof_like:
        rb = r.get('bounds')
        if not rb:
            continue
        if r.get('type') in ('roof', 'chinese_roof') and rb['min'][2] < 1.2:
            warnings.append(f"SUNKEN_ROOF: {r['id']} 屋顶底面 z={rb['min'][2]:.2f}m 陷地（请检查 z 高度）")
        r_area = max(0.01, (rb['max'][0] - rb['min'][0]) * (rb['max'][1] - rb['min'][1]))
        supported = False
        for s in supports:
            if s['id'] == r['id'] or not s.get('bounds'):
                continue
            sb = s['bounds']
            if abs(rb['min'][2] - sb['max'][2]) <= 1.5 and (xy_overlap(rb, sb) / r_area >= 0.22 or (s.get('type') in ('box', 'cyl') and xy_overlap(rb, sb) >= 0.8)):
                supported = True
                break
        if not supported:
            warnings.append(f"FLOATING_ROOF: {r['id']} (z={rb['min'][2]:.2f}m) 下方缺少承重墙体/建筑底座（屋顶悬空或与墙体错位）")

    for t in [o for o in objects if o.get('type') == 'tree']:
        tb = t.get('bounds')
        if not tb:
            continue
        tx = (tb['min'][0] + tb['max'][0]) * 0.5
        ty = (tb['min'][1] + tb['max'][1]) * 0.5
        for br in buildings_and_roofs:
            bb = br.get('bounds')
            if not bb:
                continue
            if bb['min'][0] - 0.25 <= tx <= bb['max'][0] + 0.25 and bb['min'][1] - 0.25 <= ty <= bb['max'][1] + 0.25:
                warnings.append(f"TREE_IN_BUILDING: 树木 {t['id']} 位于 {br['id']} 屋檐/建筑范围内（请移至街道/空地外侧）")
                break
    return warnings


BUILDERS = {
    'box': build_box, 'plane': build_plane, 'cyl': build_cyl, 'sphere': build_sphere, 'rock': build_rock,
    'wall': build_wall, 'room': build_room, 'roof': build_roof, 'building': build_building,
    'terrain': build_terrain, 'path': build_path,
    'fence': build_fence, 'tree': build_tree, 'forest': build_forest, 'stairs': build_stairs, 'ramp': build_ramp,
    'round_platform': build_round_platform, 'arc_pillars': build_arc_pillars, 'chinese_roof': build_chinese_roof,
}


def scatter_rock(item, ctx, builder, step, count):
    """石头的 repeat 不做等距复制：同样的岩块一排排码过去会成格子（岩壁尤甚），当参考图会把这个规整感带给生图。
    逐份重新生成——沿 step 错位、三轴各缩放、换朝向、换抖动种子。layout 里写 "vary": false 可退回等距复制。"""
    rnd = random.Random(int(item.get('seed', 1)) * 7919 + 17)
    size, at = item['size'], item['at']
    along = [abs(step[a]) > 1e-6 for a in range(3)]
    parts = []
    for i in range(1, count):
        pos = []
        for a in range(3):
            drift = step[a] * rnd.uniform(-0.3, 0.3) if along[a] else size[a] * rnd.uniform(-0.14, 0.14)
            if a == 2 and not along[a]:
                drift = size[2] * rnd.uniform(-0.14, 0.08)  # 竖向只许略微沉下去或抬起，别悬空
            pos.append(at[a] + step[a] * i + drift)
        # 沿 step 的那一轴别缩得太小，免得岩壁露出大缝
        copy = dict(item, at=pos, size=[s * (rnd.uniform(0.95, 1.3) if along[a] else rnd.uniform(0.7, 1.32)) for a, s in enumerate(size)],
                    seed=int(item.get('seed', 1)) + i * 13,
                    rot=[rnd.uniform(-0.14, 0.14), rnd.uniform(-0.14, 0.14), rnd.uniform(-0.65, 0.65)])
        parts += builder(copy, ctx)['parts']
    return parts


def add_item(item, ctx):
    """按构件建网格，登记到 objects 清单。repeat 只给简单构件用（沿 step 复制 count-1 份；石头改为逐份变化的散布）。"""
    kind = item.get('type')
    builder = BUILDERS.get(kind)
    if builder is None:
        fail(f"layout: 未知的构件类型 {kind!r}（{item.get('id')}）")
    if not item.get('id'):
        fail(f'layout: 构件缺少 id（type={kind}）')
    entry = builder(item, ctx)
    parts = entry.pop('parts')
    rep = item.get('repeat')
    if rep:
        base = list(parts)
        step = Vector(rep.get('step', [1, 0, 0]))
        count = int(rep.get('count', 2))
        if kind == 'rock' and item.get('vary', True):
            parts += scatter_rock(item, ctx, builder, step, count)
        else:
            for i in range(1, count):
                for ob in base:
                    clone = ob.copy()
                    clone.location = ob.location + step * i
                    ctx.set.objects.link(clone)
                    parts.append(clone)
    hide = set(item.get('hide', []))
    for ob in parts:
        ob['wm_id'] = item['id']
        ob['wm_hide'] = sorted(set(ob.get('wm_hide', [])) | hide)
    bpy.context.view_layer.update()
    bounds = world_bounds([o for o in parts if o.type == 'MESH'])
    center = [round((a + b) / 2, 3) for a, b in zip(bounds['min'], bounds['max'])]
    ctx.objects.append({'id': item['id'], 'label': item.get('label', item['id']), 'type': kind, 'mat': item.get('mat', ''),
                        'hide': sorted(hide), 'center': center, 'bounds': bounds, 'parts': [o.name for o in parts]})
    return entry


def add_light(item, ctx):
    """光源标记：白模不打真实灯光，灯位只记物体与清单，供摆位时核对光向。"""
    kind = {'point': 'POINT', 'area': 'AREA', 'sun': 'SUN'}.get(item.get('kind', 'point'), 'POINT')
    name = f"Light {item['id']}"
    light = bpy.data.lights.new(name, kind)
    light.energy = float(item.get('power', 200.0))
    light.color = tuple(item.get('color', [1.0, 1.0, 1.0]))
    ob = bpy.data.objects.new(name, light)
    ob.location = item.get('at', [0.0, 0.0, 10.0])
    if kind == 'SUN' and item.get('dir'):
        ob.rotation_euler = Vector(item['dir']).to_track_quat('-Z', 'Y').to_euler()
    ctx.markers.objects.link(ob)
    ob['wm_id'] = item['id']
    ob['wm_label'] = item.get('label', item['id'])
    ctx.lights.append({'id': item['id'], 'label': item.get('label', item['id']), 'kind': item.get('kind', 'point'), 'at': list(ob.location)})


# ---------- 出图设置 ----------

def setup_render(scene):
    """Workbench 棚灯出图：白底、灰阶材质、阴影 + 空腔，标准色彩变换（不让 AgX 把灰色压暗）。"""
    scene.render.engine = 'BLENDER_WORKBENCH'
    scene.render.resolution_x, scene.render.resolution_y, scene.render.resolution_percentage = WIDTH, HEIGHT, 100
    scene.render.fps = FPS
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGB'
    scene.render.image_settings.color_depth = '8'
    scene.render.film_transparent = False
    scene.display.render_aa = '8'
    sh = scene.display.shading
    sh.light = 'STUDIO'
    sh.color_type = 'MATERIAL'
    sh.show_shadows = True
    sh.shadow_intensity = 0.35
    sh.show_cavity = True
    sh.cavity_type = 'BOTH'
    sh.cavity_ridge_factor = 0.6
    sh.cavity_valley_factor = 0.8
    sh.curvature_ridge_factor = 0.4
    sh.curvature_valley_factor = 0.6
    sh.show_object_outline = False
    sh.show_specular_highlight = True
    if scene.world is None:
        scene.world = bpy.data.worlds.new('World')
    scene.world.use_nodes = False
    scene.world.color = (1.0, 1.0, 1.0)
    scene.view_settings.view_transform = 'Standard'


def make_camera(name, at, look, lens=35.0, ortho=None, ctx=None, roll=0.0):
    """相机：at 机位，look 注视点，lens 焦距（毫米，36mm 传感器），roll 滚转角（度，荷兰角）。"""
    cam = bpy.data.cameras.new(name)
    cam.sensor_width = SENSOR
    cam.sensor_fit = 'HORIZONTAL'
    cam.lens = lens
    cam.clip_start = 0.03
    cam.clip_end = 5000.0
    if ortho:
        cam.type = 'ORTHO'
        cam.ortho_scale = ortho
    ob = bpy.data.objects.new(name, cam)
    ob.location = at
    q = (Vector(look) - Vector(at)).to_track_quat('-Z', 'Y')
    if roll:
        q = q @ Quaternion((0, 0, 1), math.radians(float(roll)))
    ob.rotation_euler = q.to_euler()
    (ctx.cameras if ctx else bpy.context.scene.collection).objects.link(ob)
    return ob


def apply_view(view, scene):
    """按构件的 hide 标记决定本次出图隐藏哪些物体：overview 总览、plan 俯视、shot 分镜机位。"""
    for ob in scene.objects:
        hide = ob.get('wm_hide')
        ob.hide_render = bool(hide and view in list(hide))


def _write_overlay_blend(wm_path, ref_path, out_path, alpha=0.5):
    """将普通直线透视场景参考图与白模渲染图做 50% 半透明叠图，用于地编同机位校准验收（不污染正式白模图）。"""
    if not ref_path or not os.path.isfile(ref_path) or not os.path.isfile(wm_path):
        return None
    img_wm = bpy.data.images.load(wm_path, check_existing=False)
    img_ref = bpy.data.images.load(ref_path, check_existing=False)
    w, h = img_wm.size[0], img_wm.size[1]
    if img_ref.size[0] != w or img_ref.size[1] != h:
        img_ref.scale(w, h)
    px_wm = list(img_wm.pixels)
    px_ref = list(img_ref.pixels)
    a = float(alpha)
    b = 1.0 - a
    out_img = bpy.data.images.new('_wm_overlay_tmp', width=w, height=h, alpha=True)
    out_img.pixels.foreach_set([px_wm[i] * a + px_ref[i] * b if (i % 4) < 3 else 1.0 for i in range(len(px_wm))])
    out_img.filepath_raw = out_path
    out_img.file_format = 'PNG'
    out_img.save()
    bpy.data.images.remove(out_img)
    bpy.data.images.remove(img_ref)
    bpy.data.images.remove(img_wm)
    return out_path


def render_to(scene, filepath, camera, frame=1, overlay_ref=None):
    scene.camera = camera
    scene.frame_set(frame)
    scene.render.filepath = filepath
    bpy.ops.render.render(write_still=True)
    if overlay_ref:
        stem, _ = os.path.splitext(filepath)
        _write_overlay_blend(filepath, overlay_ref, f'{stem}_overlay.png', alpha=0.5)


def fit_camera(bounds, lens, az_deg=225.0, el_deg=50.0, margin=1.08):
    """取景到包围盒：机位在 center 外、方位角 az（自 +x 向 +y 量）与仰角 el 的方向上；
    先按包围球估距，再把包围盒 8 个角点投到像面迭代收近，让主体占满画面的 1/margin。"""
    lo, hi = Vector(bounds['min']), Vector(bounds['max'])
    center = (lo + hi) / 2
    radius = max((hi - lo).length / 2, 0.5)
    tan_h, tan_v = (SENSOR / 2) / lens, (SENSOR / ASPECT / 2) / lens
    az, el = math.radians(az_deg), math.radians(el_deg)
    direction = Vector((math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el)))
    corners = [Vector((x, y, z)) for x in (lo.x, hi.x) for y in (lo.y, hi.y) for z in (lo.z, hi.z)]
    dist, fill = radius / min(tan_h, tan_v), 1.0 / margin
    at = center
    for _ in range(10):
        at = center + direction * dist
        to_cam = (center - at).to_track_quat('-Z', 'Y').to_matrix().inverted()
        scale = 0.0
        for corner in corners:
            p = to_cam @ (corner - at)
            scale = 2.0 if p.z > -1e-3 else max(scale, abs(p.x) / (-p.z * tan_h), abs(p.y) / (-p.z * tan_v))
        scale /= fill
        if abs(scale - 1.0) < 0.004:
            break
        dist *= scale
    return at, center


def build_grid(bounds, ctx):
    """地面比例网格（小场景每 1 米、大场景每 5 米一条），只在总览与俯视图里出现。"""
    lo, hi = bounds['min'], bounds['max']
    span = max(hi[0] - lo[0], hi[1] - lo[1])
    step = 1 if span <= 24 else (5 if span <= 120 else 10)
    z = lo[2] - 0.012
    cx, cy = (lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2
    sx, sy = hi[0] - lo[0] + 2 * step, hi[1] - lo[1] + 2 * step
    mat = material('guide')
    parts = []
    x = math.floor(lo[0] / step) * step
    while x <= hi[0] + step:
        parts.append(box(f'_grid x {x:g}', (x, cy, z), (0.02, sy, 0.004), mat, ctx.guides))
        x += step
    y = math.floor(lo[1] / step) * step
    while y <= hi[1] + step:
        parts.append(box(f'_grid y {y:g}', (cx, y, z), (sx, 0.02, 0.004), mat, ctx.guides))
        y += step
    for ob in parts:
        ob['wm_hide'] = ['shot']
    return parts


def cmd_build(args):
    for key in ('layout', 'out'):
        if not args.get(key):
            fail(f'build 缺少 --{key}')
    layout_path, out = args['layout'], args['out']
    os.makedirs(out, exist_ok=True)
    with open(layout_path, 'rb') as fh:
        raw = fh.read()
    layout = json.loads(raw.decode('utf-8-sig'))
    scene = bpy.context.scene
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    setup_render(scene)
    ctx = Ctx()
    for item in layout.get('objects', []):
        add_item(item, ctx)
    for light in layout.get('lights', []):
        add_light(light, ctx)
    bpy.context.view_layer.update()
    meshes = [o for o in ctx.set.objects if o.type == 'MESH']
    bounds = world_bounds(meshes)
    visible = {view: world_bounds([o for o in meshes if view not in list(o.get('wm_hide', []))]) for view in ('overview', 'plan')}
    build_grid(bounds, ctx)

    ov = layout.get('overview', {})
    lens = float(ov.get('lens', 32))
    # 取景范围：默认全部可见构件；大地形外景可写 overview.size（平面尺寸）+ target（布景中心的地面点）只按布景取景，远处地形照常渲染但不必入画
    focus = visible['overview']
    if ov.get('size'):
        raw_t = ov.get('target', [0.0, 0.0, 0.0])
        if len(raw_t) != 3 or len(ov['size']) != 2:
            fail('overview.size 取景需要 target [x,y,z] 与 size [宽,深]')
        t = Vector(raw_t)
        fx, fy = float(ov['size'][0]), float(ov['size'][1])
        focus = {'min': (t.x - fx / 2, t.y - fy / 2, t.z), 'max': (t.x + fx / 2, t.y + fy / 2, t.z + float(ov.get('height', 30)))}
    # 细长的空间机位往长轴的正侧偏（方位角偏离 225°），让长边在画面里更水平；仍在西南角，剖面墙照旧是南、西两侧
    olo, ohi = focus['min'], focus['max']
    span_x, span_y = max(ohi[0] - olo[0], 0.1), max(ohi[1] - olo[1], 0.1)
    az = float(ov.get('az', 225 + (20 * (1 - min(span_y / span_x, 1)) if span_x >= span_y else -20 * (1 - min(span_x / span_y, 1)))))
    at, look = fit_camera(focus, lens, az, float(ov.get('el', 52)), float(ov.get('margin', 1.08)))
    if ov.get('target') and not ov.get('size'):
        look = Vector(ov['target'])
    if ov.get('at'):
        at = Vector(ov['at'])
    overview_cam = make_camera('_overview', at, look, lens)
    plo, phi = visible['plan']['min'], visible['plan']['max']
    span = max(phi[0] - plo[0], (phi[1] - plo[1]) * ASPECT, 1.0) * 1.06
    px, py = (plo[0] + phi[0]) / 2, (plo[1] + phi[1]) / 2
    plan_cam = make_camera('_plan', (px, py, bounds['max'][2] + 50), (px, py, 0), ortho=span)

    apply_view('shot', scene)
    scene.camera = overview_cam
    scene.display.shading.show_shadows = True
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, 'base.blend'))
    for view, cam, name in (('overview', overview_cam, 'overview.png'), ('plan', plan_cam, 'plan.png')):
        apply_view(view, scene)
        # 俯视图关阴影：顶梁、屋架的投影会盖住下面的陈设
        scene.display.shading.show_shadows = view != 'plan'
        render_to(scene, os.path.join(out, name), cam)
    scene.display.shading.show_shadows = True
    for v in layout.get('views', []):
        cam = make_camera(f"_view {v['id']}", v['at'], v['look'], float(v.get('lens', 35)), v.get('ortho'))
        apply_view('shot', scene)
        render_to(scene, os.path.join(out, f"view-{v['id']}.png"), cam)
    apply_view('shot', scene)
    views = [{'id': v['id'], 'at': list(v['at']), 'look': list(v['look']), 'lens': float(v.get('lens', 35)), **({'ortho': float(v['ortho'])} if v.get('ortho') else {})}
             for v in layout.get('views', [])]
    geometry_warnings = validate_layout_geometry(ctx.objects)
    dump_json(os.path.join(out, 'objects.json'), {
        'schemaVersion': 1, 'sceneId': layout.get('sceneId'), 'stateId': layout.get('stateId'), 'name': layout.get('name', ''),
        'kind': layout.get('kind', 'interior'), 'layoutHash': hashlib.sha1(raw).hexdigest()[:12], 'bounds': bounds,
        'cameras': {'overview': {'at': [round(v, 3) for v in at], 'look': [round(v, 3) for v in look], 'lens': lens}, 'plan': {'ortho': round(span, 3)}},
        'views': views, 'geometryWarnings': geometry_warnings,
        'objects': ctx.objects, 'doors': ctx.doors, 'lights': ctx.lights,
    })
    export_glb(scene, os.path.join(out, 'base.glb'))
    print('WHITE_MODEL_OK ' + json.dumps({'mode': 'build', 'objects': len(ctx.objects), 'doors': len(ctx.doors), 'bounds': bounds, 'geometryWarnings': geometry_warnings}, ensure_ascii=False))


def export_glb(scene, out):
    """导出 WebAsset 场景页 3D 预览用的 GLB：分镜视图状态（梁、吊顶可见，比例网格隐藏），不带相机和灯。
    Workbench 用的是材质的 diffuse_color，glTF 只认节点，所以给白模材质补一个同色的 Principled 节点（不存回 base.blend）。"""
    for ob in scene.objects:
        hide = ob.get('wm_hide')
        hidden = bool(hide and 'shot' in list(hide))
        ob.hide_render = hidden
        ob.hide_viewport = hidden
    for mat in bpy.data.materials:
        if not mat.name.startswith('wm_'):
            continue
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get('Principled BSDF') if mat.node_tree else None
        if bsdf:
            bsdf.inputs['Base Color'].default_value = mat.diffuse_color
            bsdf.inputs['Roughness'].default_value = mat.roughness
    bpy.context.view_layer.update()
    bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', use_visible=True, export_cameras=False, export_lights=False,
                              export_apply=True, export_extras=True)
    return os.path.getsize(out)


def export_staged_shot_glb(scene, out, frame):
    """导出当前镜（frame）的摆位白模 GLB（仅含该镜可见的场景、已摆姿角色与道具），供 WebAsset 分镜页 3D 预览。"""
    scene.frame_set(frame)
    saved_vp = {}
    for ob in scene.objects:
        saved_vp[ob] = ob.hide_viewport
        hide = ob.get('wm_hide')
        hidden_in_shot = bool(hide and 'shot' in list(hide))
        ob.hide_viewport = bool(ob.hide_render or hidden_in_shot)
    for mat in bpy.data.materials:
        if not mat.name.startswith('wm_'):
            continue
        mat.use_nodes = True
        bsdf = mat.node_tree.nodes.get('Principled BSDF') if mat.node_tree else None
        if bsdf:
            bsdf.inputs['Base Color'].default_value = mat.diffuse_color
            bsdf.inputs['Roughness'].default_value = mat.roughness
    bpy.context.view_layer.update()
    try:
        bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', use_visible=True, export_cameras=False, export_lights=False,
                                  export_apply=True, export_animations=False, export_extras=True)
    finally:
        for ob, vp in saved_vp.items():
            ob.hide_viewport = vp
        bpy.context.view_layer.update()
    return os.path.getsize(out)


def cmd_export(args):
    """给已建好的 base.blend 补导出 base.glb（白模工具早于 3D 预览时建的目录用）。"""
    for key in ('blend', 'out'):
        if not args.get(key):
            fail(f'export 缺少 --{key}')
    if not os.path.exists(args['blend']):
        fail(f'找不到 {args["blend"]}')
    bpy.ops.wm.open_mainfile(filepath=args['blend'])
    size = export_glb(bpy.context.scene, args['out'])
    print('WHITE_MODEL_OK ' + json.dumps({'mode': 'export', 'bytes': size}))


# ---------- 真实骨骼绑定白模加载与摆位 ----------

RIGS_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..', 'webasset', 'public', 'models', 'drama-rigs'))
_RIG_POSES_CACHE = None


def _load_rig_poses():
    global _RIG_POSES_CACHE
    if _RIG_POSES_CACHE is None:
        poses_path = os.path.join(RIGS_DIR, 'poses.json')
        if not os.path.exists(poses_path):
            fail(f'缺少骨骼白模动作表：{poses_path}（请先运行 build-rigs.py）')
        with open(poses_path, 'r', encoding='utf-8') as f:
            _RIG_POSES_CACHE = json.load(f)['templates']
    return _RIG_POSES_CACHE


def _pose_bone_add_euler(arm, bname, degs):
    pb = arm.pose.bones.get(bname)
    if not pb:
        return
    pb.rotation_mode = 'XYZ'
    cur = Vector(pb.rotation_euler)
    pb.rotation_euler = Euler((
        cur.x + math.radians(degs[0]),
        cur.y + math.radians(degs[1]),
        cur.z + math.radians(degs[2]),
    ), 'XYZ')


def _set_bone_euler(arm, bname, degs):
    pb = arm.pose.bones.get(bname)
    if not pb or not isinstance(degs, (list, tuple)) or len(degs) != 3:
        return
    pb.rotation_mode = 'XYZ'
    pb.rotation_euler = Euler(tuple(math.radians(float(v)) for v in degs), 'XYZ')


def _mirror_side_pose(pose_dict, side):
    """将通用单侧手臂/手部姿态（L基准定义）展开到指定左右侧骨骼（'l' 或 'r'）。"""
    out = {}
    for k, v in (pose_dict or {}).items():
        if not isinstance(v, (list, tuple)) or len(v) != 3:
            continue
        rx, ry, rz = float(v[0]), float(v[1]), float(v[2])
        if k.endswith('_l') or k.endswith('_r'):
            out[k] = [rx, ry, rz]
            continue
        bname = f'{k}_{side}'
        if side == 'r':
            # 左右镜像：绕 X 俯仰同号，绕 Y/Z 偏转反号
            out[bname] = [rx, -ry, -rz]
        else:
            out[bname] = [rx, ry, rz]
    return out


def _apply_masked_pose(arm, pose_dict, mask_bones=None):
    """按 AvatarMask（骨骼白名单）覆写对应部位关节角；未列出的骨骼不受影响。"""
    if not pose_dict:
        return
    allow = None if (not mask_bones or '*' in mask_bones) else set(mask_bones)
    # 覆写前将遮罩内未在目标表出现但需要清零复位的主骨架骨骼复位，防止底牌残余（手部独立遮罩除外）
    if allow is not None:
        for bname in allow:
            if bname in pose_dict:
                _set_bone_euler(arm, bname, pose_dict[bname])
            else:
                _set_bone_euler(arm, bname, [0.0, 0.0, 0.0])
    else:
        for bname, degs in pose_dict.items():
            _set_bone_euler(arm, bname, degs)


def _infer_human_style(spec, build_name):
    """依据角色档案自动推断默认发型/服饰/胡须，强化分镜面部朝向与轮廓区分。"""
    text = ' '.join(str(x or '') for x in (
        spec.get('name'), spec.get('role'), spec.get('origin'), spec.get('description'),
        *(v.get('prompt', '') for v in (spec.get('variants') or []) if isinstance(v, dict)),
    ))
    hair = str(spec.get('hair') or '').strip().lower()
    if not hair:
        if build_name == 'female' or any(k in text for k in ('长发', '披肩', '秀发', '少女', '仙子', '夫人', '女性', '女子', '女修')):
            hair = 'long'
        elif build_name == 'child' or any(k in text for k in ('短发', '寸头', '现代', '平头', '西装', '夹克', '孩童', '少年')):
            hair = 'short'
        else:
            hair = 'bun'
    outfit = str(spec.get('outfit') or '').strip().lower()
    if not outfit:
        if any(k in text for k in ('西装', '夹克', '长裤', '现代', '便装', '军绿', '耐磨长裤')):
            outfit = 'pants'
        else:
            outfit = 'robe'
    beard = spec.get('beard')
    if beard is None:
        beard = build_name == 'elder' or any(k in text for k in ('胡须', '长须', '白须', '老者', '老人'))
    return hair, outfit, bool(beard)


def _apply_rig_body_scale(template, spec, arm, meshes):
    """在骨架 Rest Pose 下按体型预设或宽高长比例微调子网格/关节偏移，绝不产生剪裁畸变。"""
    def scale_mesh(prefix, sx, sy, sz):
        for m in meshes:
            if m.name.split('.')[0].startswith(prefix):
                m.scale = (sx, sy, sz)

    def drop_meshes(*prefixes):
        for m in list(meshes):
            base = m.name.split('.')[0]
            if any(base.startswith(p) for p in prefixes):
                bpy.data.objects.remove(m, do_unlink=True)
                meshes.remove(m)

    def shift_bone_x(bname, dx):
        pb = arm.pose.bones.get(bname)
        if pb:
            pb.location.x += dx

    if template == 'humanoid':
        H = float(spec.get('height', 1.7))
        build_name = str(spec.get('build') or ('child' if H <= 1.35 else 'average')).lower()
        b = BUILD_PRESETS.get(build_name, BUILD_PRESETS['average'])
        sh, ww, hw = b['shoulder_w'], b['waist_w'], b['hip_w']
        cd, hs, ls = b['chest_d'], b['head_scale'], b.get('limb_scale', 1.0)
        hair, outfit, has_beard = _infer_human_style(spec, build_name)
        if hair != 'short':
            drop_meshes('Mesh_hair_short')
        if hair != 'bun':
            drop_meshes('Mesh_hair_bun', 'Mesh_hair_pin')
        if hair != 'long':
            drop_meshes('Mesh_hair_long', 'Mesh_hair_side_')
        if not has_beard:
            drop_meshes('Mesh_beard')
        if build_name != 'female':
            drop_meshes('Mesh_bust')
        if outfit == 'pants':
            drop_meshes('Mesh_robe_')

        scale_mesh('Mesh_pelvis', hw, 1.0, 1.0)
        scale_mesh('Mesh_belt', ww, cd, 1.0)
        scale_mesh('Mesh_buckle', ww, cd, 1.0)
        scale_mesh('Mesh_waist', ww, cd, 1.0)
        scale_mesh('Mesh_torso', sh, cd, 1.0)
        scale_mesh('Mesh_bust', sh, cd, 1.0)
        scale_mesh('Mesh_back_panel', sh, cd, 1.0)
        scale_mesh('Mesh_placket', sh, cd, 1.0)
        scale_mesh('Mesh_collar', (sh + ls) * 0.5, cd, 1.0)
        scale_mesh('Mesh_lapel', (sh + ww) * 0.5, cd, 1.0)
        scale_mesh('Mesh_neck', ls, ls, 1.0)
        scale_mesh('Mesh_robe_back', hw, 1.0, 1.0)
        for p in ('Mesh_head', 'Mesh_nose', 'Mesh_brow', 'Mesh_eye_', 'Mesh_ear_', 'Mesh_hair_', 'Mesh_beard'):
            scale_mesh(p, hs, hs, hs)
        for p in ('Mesh_uarm_', 'Mesh_larm_', 'Mesh_thigh_', 'Mesh_calf_', 'Mesh_boot_', 'Mesh_robe_l', 'Mesh_robe_r'):
            scale_mesh(p, ls, ls, 1.0)
        for p in ('Mesh_sh_', 'Mesh_elb_', 'Mesh_cuff_', 'Mesh_hand_', 'Mesh_thumb_', 'Mesh_knee_', 'Mesh_foot_'):
            scale_mesh(p, ls, ls, ls)
        for s, sx in (('l', 1.0), ('r', -1.0)):
            shift_bone_x(f'clavicle_{s}', sx * 0.042 * (sh - 1.0))
            shift_bone_x(f'upperarm_{s}', sx * (0.122 - 0.042) * (sh - 1.0))
            shift_bone_x(f'thigh_{s}', sx * 0.058 * (hw - 1.0))
        if build_name == 'elder':
            _pose_bone_add_euler(arm, 'spine_01', [4, 0, 0])
            _pose_bone_add_euler(arm, 'spine_02', [5, 0, 0])
            _pose_bone_add_euler(arm, 'neck_01', [-6, 0, 0])
    else:
        size = resolve_actor_size(spec, template)
        h_val = max(0.2, float(size[2]))
        ref = TEMPLATE_ASPECTS.get(template, (0.8, 1.0))
        rw = max(0.35, min(2.8, (float(size[0]) / h_val) / ref[0]))
        rl = max(0.35, min(2.8, (float(size[1]) / h_val) / ref[1]))
        if template in ('fox', 'quadruped'):
            is_fox = template == 'fox'
            tails = max(1, min(9, int(spec.get('tails', 3 if is_fox else 1))))
            for m in list(meshes):
                base = m.name.split('.')[0]
                if not is_fox and (base == 'Mesh_fox_ruff' or base.startswith('Mesh_fox_cheek_')):
                    bpy.data.objects.remove(m, do_unlink=True)
                    meshes.remove(m)
                    continue
                if base.startswith('Mesh_tail_'):
                    k = int(base.split('_')[2])
                    if k >= tails:
                        bpy.data.objects.remove(m, do_unlink=True)
                        meshes.remove(m)
                        continue
            if not is_fox:
                scale_mesh('Mesh_ear_', 0.9, 0.9, 0.72)
            for p in ('Mesh_waist', 'Mesh_rump', 'Mesh_chest', 'Mesh_fox_ruff'):
                scale_mesh(p, rw, rl, 1.0)
            spread = 30.0 if tails <= 3 else 20.0
            for k in range(tails):
                _pose_bone_add_euler(arm, f'tail_{k}_0', [0, (k - (tails - 1) / 2.0) * spread, 0])
        elif template == 'golem':
            for p in ('Mesh_pelvis', 'Mesh_waist', 'Mesh_torso', 'Mesh_pauldron_'):
                scale_mesh(p, rw, rl, 1.0)
            for s, sx in (('l', 1.0), ('r', -1.0)):
                shift_bone_x(f'sh_{s}', sx * 0.17 * (rw - 1.0))
        elif template in ('hydra', 'serpent'):
            heads = max(1, min(4, int(spec.get('heads', 2 if template == 'hydra' else 1))))
            for m in list(meshes):
                base = m.name.split('.')[0]
                for tok in ('Mesh_br_', 'Mesh_head_b_', 'Mesh_head_f_', 'Mesh_tongue_', 'Mesh_nostril_', 'Mesh_eye_', 'Mesh_crest_', 'Mesh_fang_'):
                    if base.startswith(tok) and int(base.replace(tok, '').split('_')[0]) >= heads:
                        bpy.data.objects.remove(m, do_unlink=True)
                        meshes.remove(m)
                        break
            for p in ('Mesh_coil_',):
                scale_mesh(p, rw, rl, 1.0)
            for k in range(heads):
                off = 0.0 if heads == 1 else (k - (heads - 1) / 2.0) * 26.0
                _pose_bone_add_euler(arm, f'neck_br_{k}', [0, off * 0.95, -off * 0.45])
                _pose_bone_add_euler(arm, f'head_{k}', [0, -off * 0.25, off * 0.45])
        elif template == 'flying':
            for p in ('Mesh_body_', 'Mesh_tail', 'Mesh_wing_'):
                scale_mesh(p, rw, rl, 1.0)
            for s, sx in (('l', 1.0), ('r', -1.0)):
                shift_bone_x(f'wing_in_{s}', sx * 0.145 * (rw - 1.0))


# 标准可复用电影级全身姿势扩展（优先加载 webasset/public/models/drama-rigs/full-poses.json 中的 UE5 Anim58 动捕库）
_FULL_POSES_CACHE = None


def _load_full_poses_lib():
    global _FULL_POSES_CACHE
    if _FULL_POSES_CACHE is not None:
        return _FULL_POSES_CACHE
    loaded = {
        # 武侠沉腰提刀三七步（Contrapposto 拧腰沉肩、前脚踏实微屈、后脚稳撑、极具武道张力）
        'martial_blade_stance': {
            'pelvis': [4.0, 14.0, -2.0],
            'spine_01': [4.0, -8.0, 1.5],
            'spine_02': [2.0, -10.0, 1.0],
            'neck_01': [-2.0, -6.0, 0.0],
            'head': [3.0, -14.0, -2.0],
            'thigh_l': [-18.0, -8.0, 6.0],
            'calf_l': [22.0, 0.0, 0.0],
            'foot_l': [-4.0, 6.0, -4.0],
            'thigh_r': [12.0, 10.0, -7.0],
            'calf_r': [12.0, 0.0, 0.0],
            'foot_r': [-22.0, -8.0, 5.0],
        },
        # 宗师临渊持刀背影（稳步挺立、阔肩挺胸、抬头远望云海，孤绝威严）
        'martial_blade_overlook': {
            'pelvis': [-2.0, 6.0, 0.0],
            'spine_01': [-3.0, -4.0, 0.0],
            'spine_02': [-4.0, -4.0, 0.0],
            'neck_01': [-6.0, -4.0, 0.0],
            'head': [-10.0, -6.0, 0.0],
            'thigh_l': [-6.0, -4.0, 4.0],
            'calf_l': [6.0, 0.0, 0.0],
            'foot_l': [0.0, 3.0, -3.0],
            'thigh_r': [5.0, 5.0, -4.0],
            'calf_r': [5.0, 0.0, 0.0],
            'foot_r': [-8.0, -3.0, 3.0],
        },
    }
    lib_path = os.path.join(RIGS_DIR, 'full-poses.json')
    if os.path.isfile(lib_path):
        with open(lib_path, 'r', encoding='utf-8') as f:
            raw = json.load(f)
        poses = raw.get('poses') if isinstance(raw, dict) else None
        if isinstance(poses, dict):
            for k, v in poses.items():
                if isinstance(v, dict) and isinstance(v.get('bones'), dict):
                    loaded[k] = v['bones']
                elif isinstance(v, dict):
                    loaded[k] = v
    _FULL_POSES_CACHE = loaded
    return _FULL_POSES_CACHE


BUILTIN_FULL_POSES = _load_full_poses_lib()

# 标准可复用手臂姿势扩展（单源对齐 build-rigs.py；无需重烘焙 .blend 即可全局复用）
BUILTIN_ARM_POSES = {
    'hold_blade_low': {'upperarm': [6, -16, 18], 'lowerarm': [-14, 0, 0], 'hand': [46, -12, 34]},
    'hold_blade_ready': {'upperarm': [-26, -12, 10], 'lowerarm': [-46, 0, 0], 'hand': [-10, 8, 0]},
    'hold_blade_shoulder': {'upperarm': [-72, -18, 12], 'lowerarm': [-95, 0, 0], 'hand': [15, 0, 0]},
    'guard_low': {'upperarm': [-16, -16, 16], 'lowerarm': [-42, 0, -12], 'hand': [6, 12, 0]},
    'hold_item': {'upperarm': [-24, -14, 6], 'lowerarm': [-72, 0, 0], 'hand': [0, 48, 0]},
}

# 5 指 15 骨独立手指精确手势库（单一事实源：webasset/public/models/drama-rigs/hand-poses.json，
# 全部从 UE5 Anim58 真实动捕/手工骨骼经解剖学掌面正交基重定向求解到 Anny 15 骨，0 穿模可复用）
_HAND_POSES_CACHE = None


def _load_hand_poses_lib():
    global _HAND_POSES_CACHE
    if _HAND_POSES_CACHE is not None:
        return _HAND_POSES_CACHE
    lib_path = os.path.join(RIGS_DIR, 'hand-poses.json')
    loaded = {'open': {}}
    if os.path.isfile(lib_path):
        with open(lib_path, 'r', encoding='utf-8') as f:
            raw = json.load(f)
        poses = raw.get('poses') if isinstance(raw, dict) else None
        if isinstance(poses, dict):
            for k, v in poses.items():
                if isinstance(v, dict) and isinstance(v.get('bones'), dict):
                    loaded[k] = v['bones']
                elif isinstance(v, dict):
                    loaded[k] = v
    _HAND_POSES_CACHE = loaded
    return _HAND_POSES_CACHE


BUILTIN_HAND_POSES = _load_hand_poses_lib()

# 已验收纯净人形姿态库（单一事实源：webasset/public/models/drama-rigs/verified-poses.json，
# 全部经 4 视角 pose-check 目视与贴地/扭转红线验收，支持 poseBase / lowerPose / upperPose / blendPose 分区组合）
_VERIFIED_POSES_CACHE = None


def _load_verified_poses_lib():
    global _VERIFIED_POSES_CACHE
    if _VERIFIED_POSES_CACHE is not None:
        return _VERIFIED_POSES_CACHE
    lib_path = os.path.join(RIGS_DIR, 'verified-poses.json')
    full_map, lower_map, upper_map = {}, {}, {}
    if os.path.isfile(lib_path):
        with open(lib_path, 'r', encoding='utf-8') as f:
            raw = json.load(f)
        poses = raw.get('poses') if isinstance(raw, dict) else None
        if isinstance(poses, dict):
            for k, v in poses.items():
                if not isinstance(v, dict) or not isinstance(v.get('bones'), dict):
                    continue
                key = str(k).strip().lower()
                layer = str(v.get('layer') or 'full').strip().lower()
                bones = v['bones']
                full_map[key] = bones
                if layer == 'lower':
                    lower_map[key] = bones
                elif layer == 'upper':
                    upper_map[key] = bones
                elif layer == 'full':
                    lower_map.setdefault(key, bones)
                    upper_map.setdefault(key, bones)
    _VERIFIED_POSES_CACHE = {'full': full_map, 'lower': lower_map, 'upper': upper_map}
    return _VERIFIED_POSES_CACHE


def _blend_pose_bones(arm, target_bones, weight, mask_bones=None):
    w = max(0.0, min(1.0, float(weight)))
    if w <= 1e-6 or not isinstance(target_bones, dict):
        return
    allowed = set(mask_bones) if mask_bones else None
    for bname, degs in target_bones.items():
        if allowed is not None and bname not in allowed:
            continue
        pb = arm.pose.bones.get(bname)
        if not pb or not isinstance(degs, (list, tuple)) or len(degs) < 3:
            continue
        pb.rotation_mode = 'XYZ'
        cur = pb.rotation_euler
        tx, ty, tz = (math.radians(float(degs[0])), math.radians(float(degs[1])), math.radians(float(degs[2])))
        pb.rotation_euler = (
            cur.x * (1.0 - w) + tx * w,
            cur.y * (1.0 - w) + ty * w,
            cur.z * (1.0 - w) + tz * w,
        )

FULL_HAND_MASK_L = [
    'hand_l',
    'thumb_01_l', 'thumb_02_l', 'thumb_03_l',
    'index_01_l', 'index_02_l', 'index_03_l',
    'middle_01_l', 'middle_02_l', 'middle_03_l',
    'ring_01_l', 'ring_02_l', 'ring_03_l',
    'pinky_01_l', 'pinky_02_l', 'pinky_03_l',
    'fingers_01_l', 'fingers_02_l',
]
FULL_HAND_MASK_R = [b[:-2] + '_r' for b in FULL_HAND_MASK_L]

# 标准可复用道具手部抓握挂点预设（按 Anny 15 骨 grip 手势掌心握腔数学求解共轴对齐，
# 刀柄严格锁死在四指环抱圆柱腔正中，刀刃朝向一律由手臂/手腕骨骼驱动，严禁掰歪刀柄）
ATTACH_PRESETS = {
    'blade_low_r': {'bone': 'hand_r', 'offset': [0.0163, -0.0758, 0.0711], 'grip': 0.18, 'rot': [29.5, -1.9, 169.8]},
    'blade_low_l': {'bone': 'hand_l', 'offset': [-0.0163, -0.0758, 0.0711], 'grip': 0.18, 'rot': [29.5, 1.9, -169.8]},
    'blade_ready_r': {'bone': 'hand_r', 'offset': [0.0163, -0.0758, 0.0711], 'grip': 0.18, 'rot': [29.5, -1.9, 169.8]},
    'blade_ready_l': {'bone': 'hand_l', 'offset': [-0.0163, -0.0758, 0.0711], 'grip': 0.18, 'rot': [29.5, 1.9, -169.8]},
    'blade_reverse_r': {'bone': 'hand_r', 'offset': [0.0163, -0.0758, 0.0711], 'grip': 0.18, 'rot': [150.5, 1.9, -10.2]},
    'blade_reverse_l': {'bone': 'hand_l', 'offset': [-0.0163, -0.0758, 0.0711], 'grip': 0.18, 'rot': [150.5, -1.9, 10.2]},
    'book_r': {'bone': 'hand_r', 'offset': [0.10, -0.09, 0.02], 'grip': 0.0, 'rot': [-26, 0, 10]},
    'book_l': {'bone': 'hand_l', 'offset': [-0.10, -0.09, 0.02], 'grip': 0.0, 'rot': [-26, 0, -10]},
    'basket_r': {'bone': 'hand_r', 'offset': [0.0, 0.08, -0.18], 'grip': 0.0, 'rot': [0, 0, 0]},
    'basket_l': {'bone': 'hand_l', 'offset': [0.0, 0.08, -0.18], 'grip': 0.0, 'rot': [0, 0, 0]},
}


# 按性别/体型/年龄自动路由高精度 Anny 人形素体库（24,540 tris，100% 共享 20 骨标准骨架与手势预设）
HUMANOID_BUILD_GLBS = {
    'male': 'humanoid-male.glb',
    'average': 'humanoid-male.glb',
    'broad': 'humanoid-broad.glb',
    'heavy': 'humanoid-heavy.glb',
    'fat': 'humanoid-heavy.glb',
    'slim': 'humanoid-slim.glb',
    'female': 'humanoid-female.glb',
    'female_slim': 'humanoid-female-slim.glb',
    'elder': 'humanoid-elder.glb',
    'child': 'humanoid-child.glb',
}


def resolve_humanoid_rig_glb(spec, default_glb):
    H = float(spec.get('height', 1.7))
    build = str(spec.get('build') or ('child' if H <= 1.38 else 'average')).strip().lower()
    cand = HUMANOID_BUILD_GLBS.get(build)
    if cand:
        full = os.path.join(RIGS_DIR, cand)
        if os.path.exists(full):
            return full
    return os.path.join(RIGS_DIR, default_glb)


def spawn_rigged_actor(actor, template, spec, at, pose, yaw, ctx, suffix, gesture=None, member=None):
    """基于 Blender Armature + glTF 骨骼模板摆位：骨长恒定、外法线校验、支持自定义身高/体型/多尾多头/姿势/手势。"""
    rig_key = 'fox' if template in ('fox', 'quadruped') else 'hydra' if template in ('hydra', 'serpent') else template
    poses_all = _load_rig_poses()
    rig_spec = poses_all.get(rig_key)
    if not rig_spec:
        fail(f"{actor} {suffix}: 未定义骨骼白模模板 {rig_key!r}")
    p = str(pose or ('coiled' if rig_key == 'hydra' else 'standing')).lower()
    bone_overrides = {}
    if isinstance(spec.get('bones'), dict):
        bone_overrides.update(spec['bones'])
    if isinstance((member or {}).get('bones'), dict):
        bone_overrides.update(member['bones'])
    full_pose_pool = {**rig_spec['poses'], **(BUILTIN_FULL_POSES if template == 'humanoid' else {})}
    if p != 'custom' and p not in full_pose_pool:
        avail = ' / '.join(full_pose_pool.keys())
        fail(f"{actor} {suffix}: {template} 不支持姿势 {pose!r}（可用：{avail}）")

    custom_glb = str(spec.get('model') or '').strip()
    if custom_glb:
        glb_path = custom_glb
    elif template == 'humanoid':
        glb_path = resolve_humanoid_rig_glb(spec, rig_spec['glb'])
    else:
        glb_path = os.path.join(RIGS_DIR, rig_spec['glb'])
    if not os.path.exists(glb_path):
        fail(f"找不到骨骼白模 {glb_path}")

    H = float(spec.get('height', rig_spec['defaultHeight']))
    size = resolve_actor_size(spec, template) if template != 'humanoid' else [0.36 * H, 0.24 * H, H]
    spec_mat = dict(spec)
    shot_color = (member or {}).get('color') if isinstance(member, dict) else None
    if shot_color is not None and str(shot_color).strip():
        spec_mat['color'] = shot_color
    elif template == 'fox':
        spec_mat.setdefault('color', 'coral')
    elif template == 'quadruped':
        spec_mat.setdefault('color', 'cyan')
    elif template == 'golem':
        spec_mat.setdefault('color', 'olive')
    elif template in ('hydra', 'serpent'):
        spec_mat.setdefault('color', 'coral')
    elif template == 'flying':
        spec_mat.setdefault('color', 'teal')

    root = _make_actor_root(actor, template, H, size, p, at, yaw, ctx, suffix)
    body_mat, face_mat, dark_mat = actor_materials(actor, spec_mat)
    hair_mat = _make_solid_mat('wm_actor_hair_ink', (0.14, 0.16, 0.21))
    white_mat = _make_solid_mat('wm_actor_white', (0.95, 0.96, 0.98))

    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=glb_path)
    added = [o for o in bpy.data.objects if o not in before]
    arm = next((o for o in added if o.type == 'ARMATURE'), None)
    if not arm:
        fail(f"{glb_path}: 未包含 Armature")
    meshes = [o for o in added if o.type == 'MESH' and o.parent == arm]
    for m in meshes:
        for poly in m.data.polygons:
            poly.use_smooth = True
    for o in list(added):
        if o != arm and o.parent != arm:
            bpy.data.objects.remove(o, do_unlink=True)
    for o in [arm, *meshes]:
        for col in list(o.users_collection):
            col.objects.unlink(o)
        ctx.cast.objects.link(o)
    arm.name = f'{actor} {suffix} rig'
    arm.parent = root
    arm.rotation_mode = 'XYZ'
    arm.rotation_euler = (0.0, 0.0, math.radians(90.0))
    arm.scale = (H, H, H)

    # 替换材质为角色区分色
    for m in meshes:
        m.name = f'{actor} {suffix} {m.name.split(".")[0]}'
        if not len(m.data.materials):
            m.data.materials.append(body_mat)
        for idx, slot in enumerate(m.data.materials):
            mname = slot.name if slot else ''
            if mname.startswith('wm_face'):
                m.data.materials[idx] = face_mat
            elif mname.startswith('wm_dark'):
                m.data.materials[idx] = dark_mat
            elif mname.startswith('wm_hair'):
                m.data.materials[idx] = hair_mat
            elif mname.startswith('wm_white'):
                m.data.materials[idx] = white_mat
            else:
                m.data.materials[idx] = body_mat

    if not custom_glb:
        _apply_rig_body_scale(template, spec, arm, meshes)

    pose_base = str((member or {}).get('poseBase') or spec.get('poseBase') or '').strip().lower()
    blend_pose = (member or {}).get('blendPose') if (member or {}).get('blendPose') is not None else spec.get('blendPose')
    lower_pose = str((member or {}).get('lowerPose') or spec.get('lowerPose') or '').strip().lower()
    upper_pose = str((member or {}).get('upperPose') or spec.get('upperPose') or '').strip().lower()
    arm_l_pose = str((member or {}).get('armLPose') or spec.get('armLPose') or '').strip().lower()
    arm_r_pose = str((member or {}).get('armRPose') or spec.get('armRPose') or '').strip().lower()
    hand_pose = str((member or {}).get('handPose') or spec.get('handPose') or '').strip().lower()
    hand_l_pose = str((member or {}).get('handLPose') or spec.get('handLPose') or hand_pose).strip().lower()
    hand_r_pose = str((member or {}).get('handRPose') or spec.get('handRPose') or hand_pose).strip().lower()
    head_pose = str((member or {}).get('headPose') or spec.get('headPose') or '').strip().lower()
    pose_layers = (member or {}).get('poseLayers') or spec.get('poseLayers') or []

    masks = dict(rig_spec.get('bodyMasks', {}))
    verified_lib = _load_verified_poses_lib() if template == 'humanoid' else {'full': {}, 'lower': {}, 'upper': {}}
    if template == 'humanoid':
        masks['hand_l'] = FULL_HAND_MASK_L
        masks['hand_r'] = FULL_HAND_MASK_R
        masks.setdefault('lower', ['pelvis', 'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r'])
        masks.setdefault('upper', ['spine_01', 'spine_02', 'neck_01', 'head', 'upperarm_l', 'lowerarm_l', 'hand_l', 'upperarm_r', 'lowerarm_r', 'hand_r'])
    lower_lib = {**rig_spec.get('lowerPoses', {}), **verified_lib['lower']}
    upper_lib = {**rig_spec.get('upperPoses', {}), **verified_lib['upper']}
    arm_lib = {**rig_spec.get('armPoses', {}), **BUILTIN_ARM_POSES}
    hand_lib = {**rig_spec.get('handPoses', {}), **BUILTIN_HAND_POSES}
    head_lib = rig_spec.get('headPoses', {})

    full_poses = {**rig_spec['poses'], **BUILTIN_FULL_POSES, **verified_lib['full']}
    if p != 'custom':
        for bname, degs in full_poses.get(p, {}).items():
            _pose_bone_add_euler(arm, bname, degs)
    if pose_base:
        src = verified_lib['full'].get(pose_base) or full_poses.get(pose_base)
        if src is None:
            fail(f"{actor} {suffix}: 未知 poseBase {pose_base!r}")
        for bname, degs in src.items():
            _set_bone_euler(arm, bname, degs)
    if lower_pose:
        src = lower_lib.get(lower_pose)
        if src is None:
            alias = {'stand': 'standing', 'walk': 'walking', 'sit': 'sitting', 'kneel': 'kneeling', 'crouch': 'crouching', 'lie': 'lying'}.get(lower_pose, lower_pose)
            src = rig_spec['poses'].get(alias) or rig_spec['poses'].get(lower_pose)
        if src is None:
            fail(f"{actor} {suffix}: 未知 lowerPose {lower_pose!r}")
        _apply_masked_pose(arm, src, masks.get('lower'))

    g = str(gesture or 'rest').lower()
    if upper_pose:
        src = upper_lib.get(upper_pose) or rig_spec.get('gestures', {}).get(upper_pose) or rig_spec['poses'].get(upper_pose)
        if src is None:
            fail(f"{actor} {suffix}: 未知 upperPose {upper_pose!r}")
        _apply_masked_pose(arm, src, masks.get('upper'))
    elif g and g != 'rest':
        for bname, degs in rig_spec.get('gestures', {}).get(g, {}).items():
            _pose_bone_add_euler(arm, bname, degs)

    if arm_l_pose:
        src = arm_lib.get(arm_l_pose) or upper_lib.get(arm_l_pose) or rig_spec.get('gestures', {}).get(arm_l_pose)
        if src is None:
            fail(f"{actor} {suffix}: 未知 armLPose {arm_l_pose!r}")
        _apply_masked_pose(arm, _mirror_side_pose(src, 'l'), masks.get('arm_l'))
    if arm_r_pose:
        src = arm_lib.get(arm_r_pose) or upper_lib.get(arm_r_pose) or rig_spec.get('gestures', {}).get(arm_r_pose)
        if src is None:
            fail(f"{actor} {suffix}: 未知 armRPose {arm_r_pose!r}")
        _apply_masked_pose(arm, _mirror_side_pose(src, 'r'), masks.get('arm_r'))

    if hand_l_pose:
        src = hand_lib.get(hand_l_pose)
        if src is None:
            fail(f"{actor} {suffix}: 未知 handLPose {hand_l_pose!r}")
        # hand_l_pose 只改手部手指遮罩，保留腕部 hand_l 来自手臂层的指向（除非 hand_l 本身在字典里指定）
        finger_mask_l = [b for b in masks.get('hand_l', []) if b != 'hand_l' or 'hand_l' in _mirror_side_pose(src, 'l')]
        _apply_masked_pose(arm, _mirror_side_pose(src, 'l'), finger_mask_l)
    if hand_r_pose:
        src = hand_lib.get(hand_r_pose)
        if src is None:
            fail(f"{actor} {suffix}: 未知 handRPose {hand_r_pose!r}")
        finger_mask_r = [b for b in masks.get('hand_r', []) if b != 'hand_r' or 'hand_r' in _mirror_side_pose(src, 'r')]
        _apply_masked_pose(arm, _mirror_side_pose(src, 'r'), finger_mask_r)

    if head_pose:
        src = head_lib.get(head_pose)
        if src is None:
            fail(f"{actor} {suffix}: 未知 headPose {head_pose!r}")
        _apply_masked_pose(arm, src, masks.get('head'))

    for layer in (pose_layers if isinstance(pose_layers, list) else []):
        if not isinstance(layer, dict):
            continue
        mname = str(layer.get('mask') or 'full').lower()
        mbones = masks.get(mname) if not isinstance(layer.get('mask'), list) else layer.get('mask')
        lp = layer.get('bones')
        if not isinstance(lp, dict):
            pname = str(layer.get('pose') or '').lower()
            if mname in ('arm_l', 'arm_r'):
                raw = arm_lib.get(pname) or upper_lib.get(pname) or {}
                lp = _mirror_side_pose(raw, 'l' if mname == 'arm_l' else 'r')
            elif mname in ('hand_l', 'hand_r'):
                raw = hand_lib.get(pname) or {}
                lp = _mirror_side_pose(raw, 'l' if mname == 'hand_l' else 'r')
            else:
                lp = lower_lib.get(pname) or upper_lib.get(pname) or head_lib.get(pname) or rig_spec['poses'].get(pname) or {}
        _apply_masked_pose(arm, lp, mbones)

    if blend_pose:
        blends = blend_pose if isinstance(blend_pose, list) else [blend_pose]
        for bspec in blends:
            if not isinstance(bspec, dict):
                continue
            bname_key = str(bspec.get('pose') or '').strip().lower()
            bw = float(bspec.get('weight', 0.5))
            bmask_name = str(bspec.get('mask') or '').strip().lower()
            bmask = masks.get(bmask_name) if bmask_name else None
            bsrc = verified_lib['full'].get(bname_key) or full_poses.get(bname_key) or lower_lib.get(bname_key) or upper_lib.get(bname_key)
            if bsrc is None:
                fail(f"{actor} {suffix}: 未知 blendPose {bname_key!r}")
            _blend_pose_bones(arm, bsrc, bw, bmask)

    for bname, degs in bone_overrides.items():
        _set_bone_euler(arm, bname, degs)

    head_yaw = float((member or {}).get('headYaw', 0.0))
    head_pitch = float((member or {}).get('headPitch', 0.0))
    if abs(head_yaw) > 1e-3 or abs(head_pitch) > 1e-3:
        head_bones = [f'head_{k}' for k in range(4)] if rig_key == 'hydra' else ['head']
        for hb in head_bones:
            _pose_bone_add_euler(arm, hb, [head_pitch, head_yaw, 0.0])

    # 评估贴地偏移：sitting 保持臀部坐面贴齐 at.z（与既有家具坐面兼容）；其余姿势底面贴地 min_z = at.z
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    eff_lower = lower_pose or p
    if eff_lower in ('sitting', 'sit') and rig_key in ('humanoid', 'golem'):
        pelvis_h = 0.468 if rig_key == 'humanoid' else 0.358
        arm.location.z = -pelvis_h * H
    else:
        min_z = float('inf')
        for m in meshes:
            ev = m.evaluated_get(dg)
            me = ev.to_mesh()
            mw = ev.matrix_world
            for v in me.vertices:
                min_z = min(min_z, (mw @ v.co).z)
            ev.to_mesh_clear()
        if math.isfinite(min_z):
            arm.location.z -= (min_z - Vector(at).z)
    bpy.context.view_layer.update()

    inv_root = root.matrix_world.inverted()
    head_pb = arm.pose.bones.get('head') or arm.pose.bones.get('head_0')
    torso_pb = arm.pose.bones.get('spine_02') or arm.pose.bones.get('chest') or arm.pose.bones.get('body') or arm.pose.bones.get('neck_0')
    head_w = (arm.matrix_world @ head_pb.matrix.translation) if head_pb else Vector((0, 0, H * 0.9))
    torso_w = (arm.matrix_world @ torso_pb.matrix.translation) if torso_pb else Vector((0, 0, H * 0.55))
    root['wm_head'] = list(inv_root @ head_w)
    root['wm_torso'] = list(inv_root @ torso_w)
    return root, meshes


def mannequin(actor, spec, at, pose, yaw, ctx, suffix, gesture=None, member=None):
    """基于骨骼绑定的人形白模摆位（保留兼容签名）。"""
    return spawn_rigged_actor(actor, 'humanoid', spec, at, pose, yaw, ctx, suffix, gesture=gesture, member=member)


def line_distance(p, a, b):
    ab = b - a
    if ab.length < 1e-6:
        return (p - a).length
    return ab.cross(p - a).length / ab.length


def side_of(a, b, p):
    """机位在 a->b 轴线的哪一侧（俯视）：A = 左，B = 右，ON = 轴上。"""
    cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
    if abs(cross) < 0.09:
        return 'ON'
    return 'A' if cross > 0 else 'B'


def resolve_point(value, marks, index, where, depth=0):
    """摆位坐标：[x,y,z]；staging.marks 里的命名锚点；{"on": "构件 id"} = 基础白模该构件包围盒的顶面中心；
    都可以再加 offset [dx,dy,dz]。替身站到床上、篮子放到凳上都不用手量高度。"""
    if depth > 8:
        fail(f'{where}: 锚点循环引用')
    offset = [0.0, 0.0, 0.0]
    if isinstance(value, dict):
        raw = value.get('offset')
        offset = [float(v) for v in raw] if raw else [0.0, 0.0, 0.0]
        if len(offset) == 2:
            offset.append(0.0)
        if len(offset) != 3:
            fail(f'{where}: offset 需要 [dx,dy,dz]')
        if 'on' in value:
            entry = index.get(value['on'])
            if entry is None:
                fail(f"{where}: 基础白模里没有构件 {value['on']!r}")
            lo, hi = entry['bounds']['min'], entry['bounds']['max']
            value = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, hi[2]]
        else:
            value = value.get('mark', value.get('at'))
    if isinstance(value, (list, tuple)):
        if len(value) != 3:
            fail(f'{where}: 坐标需要 [x,y,z]')
        point = [float(v) for v in value]
    elif isinstance(value, str):
        if value not in marks:
            fail(f"{where}: 没有命名锚点 {value!r}（可用：{', '.join(sorted(marks)) or '无'}）")
        point = resolve_point(marks[value], marks, index, f'{where} → {value}', depth + 1)
    else:
        fail(f'{where}: 位置需要 [x,y,z]、锚点名或 {{"on": "构件 id"}} / {{"mark": "锚点"}}')
    return [point[i] + offset[i] for i in range(3)]


def merge_members(defaults, overrides, key):
    """场次级默认摆位 + 本镜改写：按 key（actor / 道具 id）合并，本镜条目整体替换同名默认条目，其余沿用。"""
    merged = {member[key]: dict(member) for member in defaults}
    for member in overrides:
        merged[member[key]] = dict(member)
    return list(merged.values())


# 景别 → (主体处的画幅高度（米）, 缺省焦距 mm, 解剖注视点比例 look_ratio)；size 也可以直接写数字（米）
# 8 档标准中英文景别（与 webasset/lib/drama-shot-framing.mjs 单源对齐），同时兼容旧键 wide/full/medium/close/insert
SHOT_SIZES = {
    'ews': (12.0, 21.0, 0.50), '大远景': (12.0, 21.0, 0.50),
    'ls': (5.0, 24.0, 0.50), '远景': (5.0, 24.0, 0.50), 'wide': (3.4, 24.0, 0.52),
    'fs': (2.35, 32.0, 0.52), '全景': (2.35, 32.0, 0.52), 'full': (2.35, 32.0, 0.52),
    'mls': (1.55, 35.0, 0.63), '中全景': (1.55, 35.0, 0.63),
    'ms': (1.05, 45.0, 0.73), '中景': (1.05, 45.0, 0.73), 'medium': (1.05, 45.0, 0.73),
    'mcu': (0.68, 65.0, 0.84), '近景': (0.68, 65.0, 0.84),
    'cu': (0.42, 85.0, 0.91), '特写': (0.42, 85.0, 0.91), 'close': (0.42, 85.0, 0.91),
    'ecu': (0.22, 100.0, 0.93), '大特写': (0.22, 100.0, 0.93), 'insert': (0.22, 100.0, 0.93),
}


def head_of(root):
    return root.matrix_world @ Vector(list(root['wm_head']))


def torso_of(root):
    if 'wm_torso' in root:
        return root.matrix_world @ Vector(list(root['wm_torso']))
    h = head_of(root)
    base_z = root.matrix_world.translation.z
    return Vector((h.x, h.y, base_z + (h.z - base_z) * 0.62))


def anchor_of(root, look_ratio):
    """按景别的 look_ratio 在躯干(0.55)与头部(0.88+)之间插值解剖注视点，兼容站/坐/蹲/卧姿态。"""
    head_w = head_of(root)
    if look_ratio >= 0.88:
        return head_w
    torso_w = torso_of(root)
    if look_ratio <= 0.55:
        return torso_w
    t = (look_ratio - 0.55) / (0.88 - 0.55)
    return torso_w.lerp(head_w, t)


def azimuth_of(direction):
    """方向向量 → 方位角（度）：0 = 机位在主体正南朝北看，90 = 正东朝西看。"""
    return math.degrees(math.atan2(direction.x, -direction.y))


def rotate_z(vector, degrees):
    rad = math.radians(degrees)
    return Vector((vector.x * math.cos(rad) - vector.y * math.sin(rad), vector.x * math.sin(rad) + vector.y * math.cos(rad), 0.0))


def solve_camera(shot, roots, props, scene, marks, index, default_side):
    """语义化取景 → 机位。frame = { subjects, size, lens, from, height, offset, side, lookHeight }：
    subjects 是要收进画面的替身 / 道具（缺省 = 本镜全部），size 定画幅，from 定机位方向（缺省按轴线垂线偏 30° 自动选，
    落在 side 一侧，优先视线不被挡的方向），height 定机位高，offset 是主体落在画面横向的位置（-1 左缘 … 1 右缘）。
    camera 里显式写的 at / look / lens 仍然优先；move 原样保留。"""
    frame = shot.get('frame') or {}
    spec = dict(shot.get('camera') or {})
    size = frame.get('size', 'ms')
    if isinstance(size, (int, float)) and not isinstance(size, bool):
        frame_h = float(size)
        lens = float(frame.get('lens', 45.0))
        look_ratio = 0.52 if frame_h >= 2.0 else (0.73 if frame_h >= 0.9 else 0.90)
    else:
        key = str(size).strip()
        spec_tuple = SHOT_SIZES.get(key) or SHOT_SIZES.get(key.lower())
        if not spec_tuple:
            fail(f"{shot['id']}: 未知景别 {size!r}（可用：大远景/远景/全景/中全景/中景/近景/特写/大特写 或 ews/ls/fs/mls/ms/mcu/cu/ecu，或直接写画幅高度米数）")
        frame_h, default_lens, look_ratio = spec_tuple
        lens = float(frame.get('lens', default_lens))
    points = {}
    head_points = {}
    for root, member, *_ in roots:
        points[member['actor']] = anchor_of(root, look_ratio)
        head_points[member['actor']] = head_of(root)
    for root, prop in props:
        if prop.get('size'):
            p = root.matrix_world @ Vector((0.0, 0.0, float(prop['size'][2]) * (0.5 if prop.get('anchor') == 'center' else 1.0)))
        else:
            p = root.matrix_world.translation.copy()
        points[prop['id']] = p
        head_points[prop['id']] = p
    subjects = frame.get('subjects') or list(points)
    missing = [s for s in subjects if s not in points]
    if missing:
        fail(f"{shot['id']}: frame.subjects 里有本镜没有的主体 {missing}")
    if not subjects:
        if spec.get('at') and spec.get('look'):
            roll = spec.get('roll', frame.get('roll'))
            return {
                'at': spec['at'],
                'look': spec['look'],
                'lens': spec.get('lens', 35.0),
                **({'roll': float(roll)} if roll is not None else {}),
                **({'move': spec['move']} if spec.get('move') else {}),
            }
        fail(f"{shot['id']}: 空镜没有主体时须显式写 camera.at 与 camera.look")
    focus = sum((points[s] for s in subjects), Vector()) / len(subjects)
    default_height = (
        focus.z if look_ratio >= 0.80
        else (max(1.15, focus.z + 0.15) if look_ratio > 0.55 else 1.45)
    )
    height = float(frame.get('height', default_height))
    look = Vector(focus)
    if frame_h >= 3.0:
        look.z = max(look.z, float(frame.get('lookHeight', 0.9)))
    # offset：主体落在画面横向的位置（-1 左缘 … 1 右缘）= 注视点沿机位右方反向横移；写了 camera.look 就以它为准
    offset = float(frame.get('offset', 0.0))
    if offset and not spec.get('look'):
        # 先按 focus 定机位朝向，再横移注视点（机位随注视点一起平移，距离不变）
        az0 = math.radians(float(frame.get('from', auto_azimuth(frame, shot, roots, points, default_side))))
        forward0 = Vector((-math.sin(az0), math.cos(az0), 0.0))
        right0 = Vector((forward0.y, -forward0.x, 0.0))
        look = look - right0 * offset * (frame_h * ASPECT / 2)
    if spec.get('look'):
        look = Vector(resolve_point(spec['look'], marks, index, f"{shot['id']} camera.look"))
    if frame.get('shoulder'):
        # 越肩：机位放在该替身肩后（头后 0.9 米、略低），看着 subjects
        behind = head_points.get(frame['shoulder'])
        if behind is None:
            fail(f"{shot['id']}: frame.shoulder {frame['shoulder']!r} 不在本镜")
        back = behind - look
        back.z = 0.0
        at = behind + back.normalized() * float(frame.get('distance', 0.9)) if back.length > 1e-3 else behind
        at.z = behind.z - 0.1
        side = rotate_z(back.normalized(), -90.0 if (frame.get('side') or default_side) == 'A' else 90.0) * 0.3
        at = at + side
    else:
        # 画幅高度 → 距离：frame_h = 距离 × 传感器高 / 焦距
        distance = frame_h * lens / (SENSOR / ASPECT)
        if 'from' in frame:
            az = float(frame['from'])
        else:
            az = auto_azimuth(frame, shot, roots, points, default_side)
        rad = math.radians(az)
        at = Vector((look.x + distance * math.sin(rad), look.y - distance * math.cos(rad), height))
    roll = spec.get('roll', frame.get('roll'))
    return {
        'at': spec.get('at') or [round(v, 3) for v in at],
        'look': spec.get('look') or [round(v, 3) for v in look],
        'lens': spec.get('lens', lens),
        **({'roll': float(roll)} if roll is not None else {}),
        **({'move': spec['move']} if spec.get('move') else {}),
    }


def auto_azimuth(frame, shot, roots, points, default_side):
    """没写 from 时的机位方向：双人（或给了 axis）取轴线垂线方向偏 30° / 0°，单人取面向偏 30°；
    落在 frame.side（缺省场次 side，再缺省 A）一侧，按视线是否被布景挡住排序。"""
    want = frame.get('side') or default_side or 'A'
    given = shot.get('axis')
    if given:
        a, b = (Vector(v[:2]) for v in given)
    elif len(roots) >= 2:
        a, b = head_of(roots[0][0]).xy, head_of(roots[1][0]).xy
    else:
        a = b = None
    candidates = []
    if a is not None:
        normal = Vector((-(b - a).y, (b - a).x, 0.0)).normalized()  # 轴线左侧（A 侧）方向
        base = normal if want == 'A' else -normal
        candidates = [rotate_z(base, -30.0), base, rotate_z(base, 30.0)]
    elif roots:
        yaw = math.radians(float(roots[0][1].get('yaw', 0.0)))
        facing = Vector((math.cos(yaw), math.sin(yaw), 0.0))
        candidates = [rotate_z(facing, 30.0), rotate_z(facing, -30.0), facing]
    if not candidates:
        return float(frame.get('from', 225.0))
    focus = sum(points.values(), Vector()) / len(points)
    bpy.context.view_layer.update()
    depsgraph = bpy.context.evaluated_depsgraph_get()
    ignore = {root for root, *_ in roots}
    scored = []
    for direction in candidates:
        probe = focus + direction * 1.2
        scored.append((ray_hit(bpy.context.scene, depsgraph, probe, focus, ignore) is not None, azimuth_of(direction)))
    scored.sort(key=lambda item: item[0])
    return scored[0][1]


def ray_hit(scene, depsgraph, origin, target, ignore):
    """从 origin 看向 target 的视线被谁挡住：跳过本镜隐藏的布景、比例网格和 ignore 里的替身（连同其部件）；畅通返回 None。"""
    direction = target - origin
    length = direction.length
    if length < 1e-3:
        return None
    unit = direction.normalized()
    pos = origin.copy()
    for _ in range(10):
        hit, loc, normal, index, ob, matrix = scene.ray_cast(depsgraph, pos, unit, distance=length)
        if not hit:
            return None
        owned = False
        cur = ob
        while cur is not None:
            if cur in ignore:
                owned = True
                break
            cur = cur.parent
        if ob.hide_render or ob.name.startswith('_grid') or owned:
            step = (loc - pos).length + 0.01
            if step >= length:
                return None
            length -= step
            pos = loc + unit * 0.01
            continue
        return ob
    return None


def label_of(ob):
    return ob.get('wm_id') or ob.get('wm_actor') or ob.name.split(' ')[0] if ob else None


def check_visibility(shot, cam, roots, props, scene, depsgraph):
    """逐主体核对：注视点是否在画内、落在画面横向的位置、视线被谁挡住；再看机位到注视中心的视线是否被布景挡住。
    frame.subjects 点名了主体就只查点名的（故意留在画外的人不报警）。"""
    from bpy_extras.object_utils import world_to_camera_view
    origin = cam.matrix_world.translation
    rows, issues = [], []
    actor_roots = {member['actor']: root for root, member, *_ in roots}
    targets = [(member['actor'], root, head_of(root), {root}) for root, member, *_ in roots]
    for root, prop in props:
        ign = {root}
        attach_actor = (prop.get('attach') or {}).get('actor')
        if attach_actor and attach_actor in actor_roots:
            ign.add(actor_roots[attach_actor])
            pt = root.matrix_world.translation
        else:
            sz = prop.get('size') or [0.2, 0.2, 1.0]
            pt = root.matrix_world @ Vector((0.0, 0.0, float(sz[2]) * (0.5 if prop.get('anchor') == 'center' else 1.0)))
        targets.append((prop['id'], root, pt, ign))
    named = (shot.get('frame') or {}).get('subjects')
    for name, root, point, ign in targets:
        blocker = ray_hit(scene, depsgraph, origin, point, ign)
        uv = world_to_camera_view(scene, cam, point)
        in_frame = 0.0 <= uv.x <= 1.0 and 0.0 <= uv.y <= 1.0 and uv.z > 0
        edge_frac = None
        if not in_frame and name in actor_roots:
            total_v, inside_v = 0, 0
            for ch in root.children_recursive:
                if ch.type != 'MESH':
                    continue
                ev = ch.evaluated_get(depsgraph)
                me = ev.to_mesh()
                mw = ev.matrix_world
                step = max(1, len(me.vertices) // 250)
                for vi in range(0, len(me.vertices), step):
                    total_v += 1
                    vuv = world_to_camera_view(scene, cam, mw @ me.vertices[vi].co)
                    if 0.0 <= vuv.x <= 1.0 and 0.0 <= vuv.y <= 1.0 and vuv.z > 0:
                        inside_v += 1
                ev.to_mesh_clear()
            if total_v > 0:
                edge_frac = inside_v / total_v
        rows.append({'id': name, 'x': round(uv.x, 2), 'y': round(uv.y, 2), 'inFrame': in_frame, 'occludedBy': label_of(blocker), **({'edgeFrac': round(edge_frac, 3)} if edge_frac is not None else {})})
        if edge_frac is not None and 0.002 <= edge_frac < 0.22:
            issues.append(f'{name} 仅在画面边缘露出约 {round(edge_frac * 100)}% 肢体碎块，易误导生图 AI，请微调机位移出画外或收进构图')
        if named and name not in named:
            continue
        if not in_frame:
            issues.append(f'{name} 不在画内')
        elif blocker:
            issues.append(f'{name} 被 {label_of(blocker)} 挡住')
    return rows, issues


def stage_camera(shot, spec, at, look, start, end, ctx, prefs, marks, index):
    """每镜一台相机：at / look 写起始机位，roll 写荷兰角（度），move.to / move.lookTo 写镜内终点（线性关键帧）。"""
    roll = float(spec.get('roll', 0.0))
    cam = make_camera(shot['id'], at, look, float(spec.get('lens', 35.0)), ctx=ctx, roll=roll)
    move = spec.get('move')
    if move:
        prefs.keyframe_new_interpolation_type = 'LINEAR'
        cam.keyframe_insert('location', frame=start)
        cam.keyframe_insert('rotation_euler', frame=start)
        to = Vector(resolve_point(move['to'], marks, index, f"{shot['id']} camera.move.to"))
        cam.location = to
        q = (Vector(resolve_point(move.get('lookTo', spec['look']), marks, index, f"{shot['id']} camera.move.lookTo")) - to).to_track_quat('-Z', 'Y')
        roll_to = float(move.get('rollTo', roll))
        if roll_to:
            q = q @ Quaternion((0, 0, 1), math.radians(roll_to))
        cam.rotation_euler = q.to_euler()
        cam.keyframe_insert('location', frame=end)
        cam.keyframe_insert('rotation_euler', frame=end)
    return cam


def key_visibility(objs, prefs, start, end, appear_at=None, leave_at=None):
    """本镜的替身 / 道具只在自己的帧段可见（CONSTANT 关键帧），不会叠进别的镜头；
    appearAt / leaveAt 是镜内入画 / 出画的帧（相对镜首）。"""
    prefs.keyframe_new_interpolation_type = 'CONSTANT'
    keys = ([(start - 1, True)] if start > 1 else []) + [(start, appear_at is not None), (end + 1, True)]
    if appear_at is not None:
        keys.append((start + int(appear_at), False))
    if leave_at is not None:
        keys.append((start + int(leave_at), True))
    for ob in objs:
        for frame, hidden in sorted(keys):
            ob.hide_render = hidden
            ob.keyframe_insert('hide_render', frame=frame)


def resolve_actor_template(spec):
    """返回角色白模模板：humanoid / fox / quadruped / golem / serpent / hydra / flying。"""
    raw = str((spec or {}).get('template') or (spec or {}).get('shape') or 'humanoid').strip().lower()
    if raw in ('human', 'humanoid', ''):
        return 'humanoid'
    if raw in ('fox', 'quadruped', 'beast'):
        return 'fox' if raw == 'fox' else 'quadruped'
    if raw in ('golem', 'puppet'):
        return 'golem'
    if raw in ('serpent', 'hydra', 'python', 'snake'):
        return 'hydra' if raw in ('hydra', 'python') else 'serpent'
    if raw in ('flying', 'bird', 'dragon'):
        return 'flying'
    return raw


def resolve_actor_size(spec, template):
    """由角色标准身高 height 与固定模板纵横比推算一致的 [W, L, H]（若显式给出 size 则保持 H 一致）。"""
    spec = spec or {}
    h = spec.get('height')
    raw_size = spec.get('size')
    if isinstance(raw_size, (list, tuple)) and len(raw_size) == 3:
        w, l, sh = (float(raw_size[0]), float(raw_size[1]), float(raw_size[2]))
        if h is not None and sh > 1e-4:
            k = float(h) / sh
            return (round(w * k, 4), round(l * k, 4), round(float(h), 4))
        return (w, l, sh)
    H = float(h if h is not None else (5.2 if template == 'fox' else 8.8 if template == 'golem' else 7.0 if template in ('serpent', 'hydra') else 3.2 if template == 'flying' else 1.7))
    aw, al = TEMPLATE_ASPECTS.get(template, (0.75, 1.25))
    return (round(aw * H, 4), round(al * H, 4), round(H, 4))


def _make_actor_root(actor, template, height, size, pose, at, yaw, ctx, suffix):
    root = bpy.data.objects.new(f'{actor} {suffix}', None)
    root.empty_display_type = 'PLAIN_AXES'
    root.empty_display_size = max(0.3, min(1.2, float(height) * 0.16))
    root.location = at
    root.rotation_euler = (0.0, 0.0, math.radians(yaw or 0.0))
    root.scale = (1.0, 1.0, 1.0)
    root.lock_scale = (True, True, True)
    ctx.cast.objects.link(root)
    root['wm_actor'] = actor
    root['wm_template'] = template
    root['wm_height'] = float(height)
    root['wm_size'] = [float(v) for v in size]
    root['wm_pose'] = pose
    return root


def _two_bone_joint(p_root, p_target, len_u, len_l, bend_dir):
    """保持上下骨段严格定长（len_u, len_l）的二段关节解算，返回 (joint_pos, clamped_target)。"""
    p_root = Vector(p_root)
    p_target = Vector(p_target)
    diff = p_target - p_root
    dist = diff.length
    if dist < 1e-5:
        d = Vector((0.0, 0.0, -1.0))
        dist = 1e-4
    else:
        d = diff / dist
    max_reach = (len_u + len_l) * 0.995
    min_reach = max(0.05 * (len_u + len_l), abs(len_u - len_l) + 1e-3)
    clamped = max(min_reach, min(max_reach, dist))
    adj_target = p_root + d * clamped
    cos_a = max(-1.0, min(1.0, (len_u * len_u + clamped * clamped - len_l * len_l) / (2.0 * len_u * clamped)))
    sin_a = math.sqrt(max(0.0, 1.0 - cos_a * cos_a))
    ortho = Vector(bend_dir) - d * Vector(bend_dir).dot(d)
    if ortho.length < 1e-5:
        ref = Vector((1.0, 0.0, 0.0)) if abs(d.x) < 0.85 else Vector((0.0, 1.0, 0.0))
        ortho = d.cross(ref)
    ortho.normalize()
    joint = p_root + d * (len_u * cos_a) + ortho * (len_u * sin_a)
    return joint, adj_target


def _rotate_dir_local(v, pitch_deg=0.0, yaw_deg=0.0):
    """绕局部 Y（俯仰，正值抬头向上）与 Z（偏航）旋转向量（+X 为正前）。"""
    rot = Euler((0.0, math.radians(-pitch_deg), math.radians(yaw_deg)), 'XYZ').to_matrix()
    return rot @ Vector(v)


def build_quadruped(prefix, size, mat_triple, coll, tails=1, pose='standing', gesture=None, is_fox=False, head_yaw=0.0, head_pitch=0.0):
    """程序化 Low-Poly 四足兽 / 三尾妖狐（局部 +X 为正前方，+Y 为左侧，+Z 向上，at 为地面中心）。
    支持 standing / crouching / prowling / sitting / lying / rearing 姿势，所有骨骼段长度与截面在不同姿势下严格恒定。"""
    w, l, h = (float(v) for v in size)
    body_mat, face_mat, dark_mat = mat_triple
    parts = []

    p = str(pose or 'standing').lower()
    g = str(gesture or 'rest').lower()
    if p not in ('standing', 'crouching', 'prowling', 'sitting', 'lying', 'rearing'):
        fail(f"{prefix}: 四足兽不支持姿势 {pose!r}（可用：standing / crouching / prowling / sitting / lying / rearing）")

    # 固定骨骼段尺寸（绝不随姿势改变体型/体积）
    rump_waist_len = 0.20 * l
    waist_chest_len = 0.22 * l
    neck_len = 0.28 * h
    leg_u_len = 0.22 * h
    leg_l_len = 0.21 * h
    ear_len = (0.18 if is_fox else 0.13) * h
    tail_l0, tail_l1, tail_l2 = 0.18 * l, 0.28 * l, 0.24 * l

    if p in ('crouching', 'prowling'):
        waist_c = Vector((0.0, 0.0, 0.27 * h))
        spine_pitch = -6.0
        neck_pitch = 16.0
        tail_elev = 14.0
    elif p == 'sitting':
        waist_c = Vector((-0.05 * l, 0.0, 0.28 * h))
        spine_pitch = 40.0
        neck_pitch = 52.0
        tail_elev = 32.0
    elif p == 'lying':
        waist_c = Vector((0.0, 0.0, 0.14 * h))
        spine_pitch = 0.0
        neck_pitch = 18.0
        tail_elev = 8.0
    elif p == 'rearing':
        waist_c = Vector((-0.04 * l, 0.0, 0.44 * h))
        spine_pitch = 52.0
        neck_pitch = 58.0
        tail_elev = 22.0
    else:
        waist_c = Vector((0.0, 0.0, 0.44 * h))
        spine_pitch = 6.0
        neck_pitch = 42.0
        tail_elev = 48.0

    if g == 'snarl':
        neck_pitch -= 16.0
    elif g == 'raise':
        neck_pitch += 10.0

    spine_fwd = _rotate_dir_local((1.0, 0.0, 0.0), pitch_deg=spine_pitch)
    spine_up = _rotate_dir_local((0.0, 0.0, 1.0), pitch_deg=spine_pitch)
    hip_c = waist_c - spine_fwd * rump_waist_len
    chest_c = waist_c + spine_fwd * waist_chest_len
    hip_c.z = max(0.12 * h, hip_c.z)

    # 1. 臀 → 腰 → 胸 躯干（固定截面，沿 spine_up 对齐）
    parts.append(ring_prism(f'{prefix} rump', hip_c, Vector((0, 0.18 * w, 0)), spine_up * (0.10 * h),
                            waist_c, Vector((0, 0.14 * w, 0)), spine_up * (0.09 * h), dark_mat, coll))
    parts.append(ring_prism(f'{prefix} chest', waist_c, Vector((0, 0.14 * w, 0)), spine_up * (0.09 * h),
                            chest_c, Vector((0, 0.21 * w, 0)), spine_up * (0.135 * h), body_mat, coll))
    if is_fox:
        # 狐狸蓬松胸毛领
        ruff_c = chest_c + spine_fwd * (0.05 * l)
        parts.append(ellipsoid(f'{prefix} ruff', ruff_c, [0.10 * l, 0.22 * w, 0.13 * h], face_mat, coll, subdiv=1, smooth=False))

    # 2. 颈 + 兽首 + 尖吻 + 双耳
    neck_base = chest_c + spine_fwd * (0.04 * l) + spine_up * (0.04 * h)
    neck_dir = _rotate_dir_local((1.0, 0.0, 0.0), pitch_deg=neck_pitch, yaw_deg=head_yaw)
    neck_top = neck_base + neck_dir * neck_len
    head_fwd = _rotate_dir_local((1.0, 0.0, 0.0), pitch_deg=head_pitch, yaw_deg=head_yaw)
    head_up = _rotate_dir_local((0.0, 0.0, 1.0), pitch_deg=head_pitch, yaw_deg=head_yaw)
    head_side = Vector((0.0, 1.0, 0.0))
    head_side = head_up.cross(head_fwd).normalized()
    head_c = neck_top + head_fwd * (0.04 * l) + head_up * (0.03 * h)
    snout_tip = head_c + head_fwd * (0.16 * l if is_fox else 0.12 * l) - head_up * (0.03 * h)
    parts.append(limb_segment(f'{prefix} neck', neck_base, neck_top, 0.115 * w, 0.085 * w, body_mat, coll))
    head_rot = head_fwd.to_track_quat('X', 'Z').to_euler()
    parts.append(ellipsoid(f'{prefix} head', head_c, [0.105 * l, 0.12 * w, 0.095 * h], body_mat, coll, subdiv=2, smooth=False, rot=head_rot))
    parts.append(limb_segment(f'{prefix} snout', head_c + head_fwd * (0.04 * l) - head_up * (0.01 * h), snout_tip,
                              0.072 * w, 0.024 * w, face_mat, coll, segments=6))
    for side, sy in (('l', 1.0), ('r', -1.0)):
        if is_fox:
            cheek_c = head_c - head_fwd * (0.01 * l) + head_side * (sy * 0.095 * w) - head_up * (0.015 * h)
            parts.append(ellipsoid(f'{prefix} cheek_{side}', cheek_c, [0.055 * l, 0.055 * w, 0.05 * h], face_mat, coll, subdiv=1, smooth=False, rot=head_rot))
        ear_b = head_c + head_side * (sy * 0.065 * w) - head_fwd * (0.01 * l) + head_up * (0.06 * h)
        ear_t = ear_b + head_side * (sy * 0.035 * w) - head_fwd * (0.01 * l) + head_up * ear_len
        parts.append(limb_segment(f'{prefix} ear_{side}', ear_b, ear_t, 0.048 * w, 0.008 * w, dark_mat, coll, segments=4))

    # 3. 四足（严格定长二段骨骼 + 爪掌）
    for side, sy in (('l', 0.155 * w), ('r', -0.155 * w)):
        sh = chest_c + Vector((0.0, sy, -0.04 * h))
        hp = hip_c + Vector((0.0, sy, -0.02 * h))
        if p == 'sitting':
            paw_f = Vector((sh.x + 0.06 * l, sy, 0.02 * h))
            paw_b = Vector((hp.x + 0.12 * l, sy * 1.15, 0.02 * h))
        elif p == 'lying':
            paw_f = Vector((sh.x + 0.25 * l, sy * 0.85, 0.03 * h))
            paw_b = Vector((hp.x + 0.06 * l, sy * 1.25, 0.02 * h))
        elif p == 'rearing':
            paw_f = sh + Vector((0.18 * l, 0.0, -0.12 * h))
            paw_b = Vector((hp.x - 0.04 * l, sy, 0.02 * h))
        elif p in ('crouching', 'prowling'):
            paw_f = Vector((sh.x + 0.05 * l, sy, 0.02 * h))
            paw_b = Vector((hp.x - 0.05 * l, sy, 0.02 * h))
        else:
            paw_f = Vector((sh.x + 0.02 * l, sy, 0.02 * h))
            paw_b = Vector((hp.x - 0.03 * l, sy, 0.02 * h))

        if g == 'raise' and side == 'r' and p != 'lying':
            paw_f = sh + Vector((0.20 * l, 0.0, -0.06 * h))

        f_bend = Vector((-0.25, 1.0 if sy > 0 else -1.0, 0.15)) if p == 'lying' else Vector((-1.0, 0.0, -0.2))
        elb, paw_f_adj = _two_bone_joint(sh, paw_f, leg_u_len, leg_l_len, f_bend)
        kn, paw_b_adj = _two_bone_joint(hp, paw_b, leg_u_len, leg_l_len, Vector((1.0, 0.0, -0.2)))
        parts.append(limb_segment(f'{prefix} fleg_u_{side}', sh, elb, 0.058 * w, 0.044 * w, body_mat, coll))
        parts.append(limb_segment(f'{prefix} fleg_l_{side}', elb, paw_f_adj, 0.042 * w, 0.034 * w, dark_mat, coll))
        parts.append(ellipsoid(f'{prefix} fpaw_{side}', paw_f_adj, [0.045 * l, 0.045 * w, 0.022 * h], dark_mat, coll, subdiv=1, smooth=False))
        parts.append(limb_segment(f'{prefix} bleg_u_{side}', hp, kn, 0.066 * w, 0.048 * w, dark_mat, coll))
        parts.append(limb_segment(f'{prefix} bleg_l_{side}', kn, paw_b_adj, 0.046 * w, 0.035 * w, dark_mat, coll))
        parts.append(ellipsoid(f'{prefix} bpaw_{side}', paw_b_adj, [0.045 * l, 0.048 * w, 0.022 * h], dark_mat, coll, subdiv=1, smooth=False))

    # 4. 多尾弧形蓬松狐尾（每条尾总长恒定，呈自然 S 形蓬松弧线）
    tail_n = max(1, int(tails))
    spread = 32.0 if tail_n <= 3 else 22.0
    tail_root = hip_c - spine_fwd * (0.04 * l) + spine_up * (0.04 * h)
    t_seg0, t_seg1, t_seg2, t_seg3 = 0.14 * l, 0.22 * l, 0.20 * l, 0.16 * l
    for k in range(tail_n):
        fan_yaw = (k - (tail_n - 1) / 2.0) * spread
        d0 = _rotate_dir_local((-1.0, 0.0, 0.0), pitch_deg=-tail_elev * 0.45, yaw_deg=fan_yaw * 0.7)
        d1 = _rotate_dir_local((-1.0, 0.0, 0.0), pitch_deg=-tail_elev * 1.05, yaw_deg=fan_yaw)
        d2 = _rotate_dir_local((-1.0, 0.0, 0.0), pitch_deg=-tail_elev * 0.65, yaw_deg=fan_yaw * 1.1)
        d3 = _rotate_dir_local((-1.0, 0.0, 0.0), pitch_deg=-tail_elev * 0.15, yaw_deg=fan_yaw * 1.15)
        p0 = tail_root
        p1 = p0 + d0 * t_seg0
        p2 = p1 + d1 * t_seg1
        p3 = p2 + d2 * t_seg2
        p4 = p3 + d3 * t_seg3
        parts.append(limb_segment(f'{prefix} tail_{k}_a', p0, p1, 0.055 * w, 0.105 * w, body_mat, coll))
        parts.append(limb_segment(f'{prefix} tail_{k}_b', p1, p2, 0.105 * w, 0.125 * w, body_mat, coll))
        parts.append(limb_segment(f'{prefix} tail_{k}_c', p2, p3, 0.125 * w, 0.095 * w, face_mat, coll))
        parts.append(limb_segment(f'{prefix} tail_{k}_d', p3, p4, 0.095 * w, 0.022 * w, face_mat, coll))

    return parts, head_c, waist_c


def quadruped_actor(actor, spec, at, pose, yaw, ctx, suffix, gesture=None, member=None):
    template = resolve_actor_template(spec)
    return spawn_rigged_actor(actor, template, spec, at, pose, yaw, ctx, suffix, gesture=gesture, member=member)


def build_golem(prefix, size, mat_triple, coll, pose='standing', gesture=None, head_yaw=0.0):
    """程序化木石机关傀儡（局部 +X 为正前方，+Y 为左侧，+Z 向上，at 为地面中心）。
    特征：方形木雕面甲（无五官）、宽厚倒梯形石木胸甲 + 凸出圆形胸口机关核、块状双肩甲平台、粗长垂地双臂与圆环铁箍关节、粗石柱双腿。"""
    w, l, h = (float(v) for v in size)
    body_mat, face_mat, dark_mat = mat_triple
    parts = []

    p = str(pose or 'standing').lower()
    g = str(gesture or 'rest').lower()
    if p == 'carrying':
        p = 'standing'
        if g == 'rest':
            g = 'hold'
    if p not in ('standing', 'crouching', 'sitting', 'lying'):
        fail(f"{prefix}: 机关傀儡不支持姿势 {pose!r}（可用：standing / crouching / sitting / lying / carrying）")

    # 固定尺寸（确保所有姿势和动作保持同一体型与臂腿长度）
    sw = 0.34 * w       # 半肩宽（宽肩）
    ww = 0.21 * w       # 半腰宽
    hw = 0.25 * w       # 半胯宽
    chest_d = 0.42 * l  # 半胸厚
    waist_d = 0.28 * l
    thigh_len = 0.20 * h
    shin_len = 0.19 * h
    uarm_len = 0.33 * h
    larm_len = 0.36 * h  # 粗长双臂垂地
    hip_y = 0.16 * w

    if p == 'sitting':
        pelvis_b, pelvis_t = Vector((0.0, 0.0, 0.00 * h)), Vector((0.0, 0.0, 0.12 * h))
        chest_b, chest_t = Vector((0.0, 0.0, 0.18 * h)), Vector((0.03 * l, 0.0, 0.50 * h))
        head_c = Vector((0.05 * l, 0.0, 0.57 * h))
        sh_l, sh_r = Vector((0.03 * l, sw, 0.46 * h)), Vector((0.03 * l, -sw, 0.46 * h))
        hip_l, hip_r = Vector((0.04 * l, hip_y, 0.07 * h)), Vector((0.04 * l, -hip_y, 0.07 * h))
        foot_l, foot_r = Vector((0.25 * h, hip_y, -0.22 * h)), Vector((0.25 * h, -hip_y, -0.22 * h))
    elif p == 'crouching':
        pelvis_b, pelvis_t = Vector((-0.06 * l, 0.0, 0.22 * h)), Vector((-0.02 * l, 0.0, 0.34 * h))
        chest_b, chest_t = Vector((0.0, 0.0, 0.38 * h)), Vector((0.12 * l, 0.0, 0.67 * h))
        head_c = Vector((0.16 * l, 0.0, 0.74 * h))
        sh_l, sh_r = Vector((0.11 * l, sw, 0.63 * h)), Vector((0.11 * l, -sw, 0.63 * h))
        hip_l, hip_r = Vector((-0.05 * l, hip_y, 0.25 * h)), Vector((-0.05 * l, -hip_y, 0.25 * h))
        foot_l, foot_r = Vector((0.03 * l, hip_y, 0.03 * h)), Vector((0.03 * l, -hip_y, 0.03 * h))
    else:
        pelvis_b, pelvis_t = Vector((0.0, 0.0, 0.36 * h)), Vector((0.0, 0.0, 0.48 * h))
        chest_b, chest_t = Vector((0.0, 0.0, 0.53 * h)), Vector((0.03 * l, 0.0, 0.85 * h))
        head_c = Vector((0.05 * l, 0.0, 0.92 * h))
        sh_l, sh_r = Vector((0.02 * l, sw, 0.80 * h)), Vector((0.02 * l, -sw, 0.80 * h))
        hip_l, hip_r = Vector((0.0, hip_y, 0.39 * h)), Vector((0.0, -hip_y, 0.39 * h))
        foot_l, foot_r = Vector((0.0, hip_y, 0.03 * h)), Vector((0.0, -hip_y, 0.03 * h))

    # 双臂目标（依据 gesture 保持定长）
    if g in ('hold', 'carry'):
        hand_l = sh_l + Vector((0.46 * h, -0.05 * w, -0.18 * h))
        hand_r = sh_r + Vector((0.46 * h, 0.05 * w, -0.18 * h))
    elif g == 'raise':
        hand_l = sh_l + Vector((0.08 * h, 0.04 * w, -0.62 * h))
        hand_r = sh_r + Vector((0.20 * h, -0.02 * w, 0.42 * h))
    else:
        hand_l = sh_l + Vector((0.06 * h, 0.05 * w, -0.66 * h))
        hand_r = sh_r + Vector((0.06 * h, -0.05 * w, -0.66 * h))

    is_lying = p == 'lying'

    def X(pt):
        pt = Vector(pt)
        return Vector((pt.z, pt.y, pt.x + max(0.16 * w, 0.43 * l))) if is_lying else pt

    def V(dx, dy, dz):
        return Vector((dz, dy, dx)) if is_lying else Vector((dx, dy, dz))

    # 1. 石块骨盆 + 木制榫卯腰柱 + 巨型倒梯形胸甲
    parts.append(ring_prism(f'{prefix} pelvis', X(pelvis_b), V(waist_d * 1.05, 0, 0), V(0, hw, 0),
                            X(pelvis_t), V(waist_d, 0, 0), V(0, ww, 0), dark_mat, coll, segments=6))
    parts.append(ring_prism(f'{prefix} waist', X(pelvis_t), V(waist_d * 0.78, 0, 0), V(0, ww * 0.78, 0),
                            X(chest_b), V(waist_d * 0.85, 0, 0), V(0, ww * 0.86, 0), dark_mat, coll, segments=6))
    parts.append(ring_prism(f'{prefix} torso', X(chest_b), V(waist_d, 0, 0), V(0, ww * 1.05, 0),
                            X(chest_t), V(chest_d, 0, 0), V(0, sw, 0), body_mat, coll, segments=6))

    # 2. 胸口圆形木制机关核心（凸出铁箍 + 浅色核盘，正前明显辨识）
    chest_mid = (chest_b + chest_t) * 0.55 + Vector((chest_d * 0.88, 0.0, 0.0))
    core_front = chest_mid + Vector((0.06 * l, 0.0, 0.0))
    parts.append(limb_segment(f'{prefix} core_rim', X(chest_mid), X(core_front), 0.11 * h, 0.105 * h, dark_mat, coll, segments=12))
    parts.append(limb_segment(f'{prefix} core_disc', X(core_front), X(core_front + Vector((0.025 * l, 0, 0))), 0.08 * h, 0.075 * h, face_mat, coll, segments=12))

    # 3. 方形木雕面甲头部（无五官平面方板，非圆球）
    head_rot_z = 0.0 if is_lying else head_yaw
    hr = Vector((0.18 * l, 0.17 * w, 0.135 * h))
    neck_c = (chest_t + head_c) * 0.5
    parts.append(limb_segment(f'{prefix} neck', X(chest_t), X(head_c - Vector((0, 0, 0.05 * h))), 0.09 * w, 0.08 * w, dark_mat, coll, segments=6))
    parts.append(box(f'{prefix} head_block', X(head_c), (hr.z if is_lying else hr.x, hr.y, hr.x if is_lying else hr.z), body_mat, coll, rot=head_rot_z, anchor='center'))
    mask_pos = head_c + _rotate_dir_local((hr.x * 0.52, 0.0, 0.0), yaw_deg=head_rot_z)
    parts.append(box(f'{prefix} face_mask', X(mask_pos), (0.04 * l if not is_lying else hr.z * 0.84, hr.y * 0.88, hr.z * 0.84 if not is_lying else 0.04 * l), face_mat, coll, rot=head_rot_z, anchor='center'))
    brow_pos = head_c + _rotate_dir_local((hr.x * 0.45, 0.0, hr.z * 0.44), yaw_deg=head_rot_z)
    parts.append(box(f'{prefix} head_brow', X(brow_pos), (0.08 * l if not is_lying else 0.03 * h, hr.y * 1.06, 0.03 * h if not is_lying else 0.08 * l), dark_mat, coll, rot=head_rot_z, anchor='center'))

    # 4. 宽厚石木双肩甲（含上方承托平台）+ 粗长垂地分段机械臂
    for tag, sh, hd in (('l', sh_l, hand_l), ('r', sh_r, hand_r)):
        pauldron_c = sh + Vector((0.0, (0.05 if tag == 'l' else -0.05) * w, 0.05 * h))
        parts.append(box(f'{prefix} pauldron_{tag}', X(pauldron_c),
                         (0.14 * h if is_lying else 0.36 * l, 0.22 * w, 0.36 * l if is_lying else 0.14 * h), dark_mat, coll, anchor='center'))
        elb, hd_adj = _two_bone_joint(sh, hd, uarm_len, larm_len, Vector((-1.0, 0.0, 0.0)))
        parts.append(limb_segment(f'{prefix} sh_ring_{tag}', X(sh - Vector((0, 0.04 * w, 0))), X(sh + Vector((0, 0.04 * w, 0))), 0.075 * w, 0.075 * w, dark_mat, coll, segments=10))
        parts.append(limb_segment(f'{prefix} uarm_{tag}', X(sh), X(elb), 0.082 * w, 0.072 * w, body_mat, coll, segments=6))
        parts.append(limb_segment(f'{prefix} elb_ring_{tag}', X(elb - Vector((0, 0.04 * w, 0))), X(elb + Vector((0, 0.04 * w, 0))), 0.072 * w, 0.072 * w, dark_mat, coll, segments=10))
        parts.append(limb_segment(f'{prefix} larm_{tag}', X(elb), X(hd_adj), 0.078 * w, 0.088 * w, body_mat, coll, segments=6))
        parts.append(box(f'{prefix} fist_{tag}', X(hd_adj), (0.14 * l, 0.16 * w, 0.11 * h) if not is_lying else (0.11 * h, 0.16 * w, 0.14 * l), dark_mat, coll, anchor='center'))

    # 5. 粗石柱双腿与宽厚石足
    for tag, hp, ft in (('l', hip_l, foot_l), ('r', hip_r, foot_r)):
        kn, ft_adj = _two_bone_joint(hp, ft, thigh_len, shin_len, Vector((1.0, 0.0, 0.0)))
        parts.append(limb_segment(f'{prefix} thigh_{tag}', X(hp), X(kn), 0.115 * w, 0.098 * w, body_mat, coll, segments=6))
        parts.append(limb_segment(f'{prefix} knee_ring_{tag}', X(kn - Vector((0, 0.05 * w, 0))), X(kn + Vector((0, 0.05 * w, 0))), 0.095 * w, 0.095 * w, dark_mat, coll, segments=10))
        parts.append(limb_segment(f'{prefix} shin_{tag}', X(kn), X(ft_adj), 0.102 * w, 0.092 * w, dark_mat, coll, segments=6))
        parts.append(box(f'{prefix} foot_{tag}', X(ft_adj + Vector((0.04 * l, 0, -0.015 * h))),
                         (0.24 * l, 0.17 * w, 0.055 * h) if not is_lying else (0.055 * h, 0.17 * w, 0.24 * l), dark_mat, coll, anchor='center'))

    return parts, X(head_c), X((chest_b + chest_t) * 0.5)


def golem_actor(actor, spec, at, pose, yaw, ctx, suffix, gesture=None, member=None):
    return spawn_rigged_actor(actor, 'golem', spec, at, pose, yaw, ctx, suffix, gesture=gesture, member=member)


def build_serpent(prefix, size, mat_triple, coll, heads=1, pose='standing', gesture=None, head_yaw=0.0):
    """程序化 Low-Poly 盘踞巨蟒（支持单头/双头，局部 +X 为正前方，+Y 为左侧，+Z 向上，at 为底面中心）。
    支持 standing / coiled / rearing / crouching / striking / lying / resting 姿势，蛇身管径与蛇头尺寸严格恒定。"""
    w, l, h = (float(v) for v in size)
    body_mat, face_mat, dark_mat = mat_triple
    parts = []

    p = str(pose or 'standing').lower()
    g = str(gesture or 'rest').lower()
    if p not in ('standing', 'coiled', 'rearing', 'crouching', 'striking', 'lying', 'resting'):
        fail(f"{prefix}: 巨蟒不支持姿势 {pose!r}（可用：standing / coiled / rearing / crouching / striking / lying / resting）")

    # 固定粗细与头部尺度
    rx, ry = 0.36 * l, 0.38 * w
    tube_r = max(0.08 * min(w, l), 0.072 * h)
    turns = 1.75
    steps = 20

    if p == 'rearing':
        coil_scale, coil_lift, rise_z1, rise_z2, head_z, fwd_ext = 0.85, 0.28 * h, 0.56 * h, 0.78 * h, 0.96 * h, 0.14 * l
    elif p in ('crouching', 'striking'):
        coil_scale, coil_lift, rise_z1, rise_z2, head_z, fwd_ext = 1.05, 0.15 * h, 0.34 * h, 0.44 * h, 0.52 * h, 0.32 * l
    elif p in ('lying', 'resting'):
        coil_scale, coil_lift, rise_z1, rise_z2, head_z, fwd_ext = 1.12, 0.12 * h, 0.22 * h, 0.28 * h, 0.30 * h, 0.16 * l
    else:
        coil_scale, coil_lift, rise_z1, rise_z2, head_z, fwd_ext = 1.00, 0.25 * h, 0.48 * h, 0.65 * h, 0.84 * h, 0.12 * l

    if g == 'raise':
        head_z += 0.06 * h
    elif g in ('strike', 'hold'):
        fwd_ext += 0.10 * l

    # 1. 底部盘踞螺旋蛇身（+X 为前，逆时针收拢）
    pts = []
    for i in range(steps + 1):
        t = i / steps
        ang = t * turns * 2.0 * math.pi + math.pi
        rad_scale = coil_scale * (1.0 - 0.35 * t)
        pts.append(Vector((
            math.cos(ang) * rx * rad_scale,
            math.sin(ang) * ry * rad_scale,
            tube_r + t * coil_lift,
        )))
    for i in range(steps):
        r0 = tube_r * (1.0 - 0.16 * (i / steps))
        r1 = tube_r * (1.0 - 0.16 * ((i + 1) / steps))
        mat = body_mat if i % 2 == 0 else dark_mat
        parts.append(limb_segment(f'{prefix} coil_{i}', pts[i], pts[i + 1], r0, r1, mat, coll))

    # 2. S 形昂起主躯干
    n0 = pts[-1]
    n1 = Vector((-0.06 * l, 0.0, rise_z1))
    n2 = Vector((0.04 * l, 0.0, rise_z2))
    parts.append(limb_segment(f'{prefix} rise_a', n0, n1, tube_r * 0.88, tube_r * 0.80, body_mat, coll))
    parts.append(limb_segment(f'{prefix} rise_b', n1, n2, tube_r * 0.80, tube_r * 0.74, body_mat, coll))

    # 3. 顶部单头/双头分叉与菱形蛇头 + 分叉信子（朝向 +X）
    head_n = max(1, int(heads))
    head_centers = []
    for k in range(head_n):
        offset_y = 0.0 if head_n == 1 else ((k - (head_n - 1) / 2.0) * 0.38 * w)
        yaw_k = head_yaw + (0.0 if head_n == 1 else ((k - (head_n - 1) / 2.0) * 18.0))
        fwd_k = _rotate_dir_local((1.0, 0.0, 0.0), yaw_deg=yaw_k)
        side_k = Vector((-fwd_k.y, fwd_k.x, 0.0))
        neck_top = Vector((n2.x + fwd_ext * 0.45, offset_y, head_z - 0.03 * h))
        head_back = neck_top + fwd_k * (0.02 * l) + Vector((0, 0, 0.03 * h))
        head_mid = head_back + fwd_k * (0.13 * l) + Vector((0, 0, 0.01 * h))
        head_tip = head_back + fwd_k * (0.29 * l) - Vector((0, 0, 0.03 * h))
        head_centers.append(head_mid)
        parts.append(limb_segment(f'{prefix} hneck_{k}', n2, neck_top, tube_r * 0.68, tube_r * 0.54, body_mat, coll))
        parts.append(ring_prism(f'{prefix} head_b_{k}', head_back, side_k * (0.115 * w), Vector((0, 0, 0.062 * h)),
                                head_mid, side_k * (0.145 * w), Vector((0, 0, 0.072 * h)), dark_mat, coll, segments=6))
        parts.append(ring_prism(f'{prefix} head_f_{k}', head_mid, side_k * (0.145 * w), Vector((0, 0, 0.072 * h)),
                                head_tip, side_k * (0.040 * w), Vector((0, 0, 0.028 * h)), face_mat, coll, segments=6))
        # 分叉信子
        t_base = head_tip - Vector((0, 0, 0.015 * h))
        t_mid = t_base + fwd_k * (0.08 * l)
        parts.append(limb_segment(f'{prefix} tongue_{k}', t_base, t_mid, 0.016 * w, 0.010 * w, face_mat, coll, segments=4))
        for fork_s in (-1.0, 1.0):
            parts.append(limb_segment(f'{prefix} tongue_f_{k}_{int(fork_s > 0)}', t_mid,
                                      t_mid + fwd_k * (0.045 * l) + side_k * (fork_s * 0.035 * w),
                                      0.009 * w, 0.004 * w, face_mat, coll, segments=4))

    avg_head = sum(head_centers, Vector()) / len(head_centers)
    return parts, avg_head, n1


def serpent_actor(actor, spec, at, pose, yaw, ctx, suffix, gesture=None, member=None):
    template = resolve_actor_template(spec)
    return spawn_rigged_actor(actor, template, spec, at, pose, yaw, ctx, suffix, gesture=gesture, member=member)


def build_flying(prefix, size, mat_triple, coll, pose='standing', gesture=None):
    """程序化 Low-Poly 飞禽/飞兽（局部 +X 为正前方，+Y 为左侧，+Z 向上，at 为底面中心）。"""
    w, l, h = (float(v) for v in size)
    body_mat, face_mat, dark_mat = mat_triple
    parts = []
    p = str(pose or 'standing').lower()
    if p not in ('standing', 'flying', 'soaring', 'crouching', 'lying'):
        fail(f"{prefix}: 飞禽不支持姿势 {pose!r}（可用：standing / flying / soaring / crouching / lying）")
    fold = 0.42 if p in ('standing', 'crouching', 'lying') else 1.0
    body_z = 0.22 * h if p == 'lying' else 0.38 * h if p == 'crouching' else 0.50 * h
    tail_c = Vector((-0.32 * l, 0.0, body_z - 0.05 * h))
    mid_c = Vector((0.0, 0.0, body_z))
    head_c = Vector((0.30 * l, 0.0, body_z + 0.08 * h))
    beak_tip = Vector((0.45 * l, 0.0, body_z + 0.04 * h))
    parts.append(ring_prism(f'{prefix} body_b', tail_c, Vector((0, 0.06 * w, 0)), Vector((0, 0, 0.05 * h)),
                            mid_c, Vector((0, 0.12 * w, 0)), Vector((0, 0, 0.12 * h)), dark_mat, coll))
    parts.append(ring_prism(f'{prefix} body_f', mid_c, Vector((0, 0.12 * w, 0)), Vector((0, 0, 0.12 * h)),
                            head_c, Vector((0, 0.07 * w, 0)), Vector((0, 0, 0.08 * h)), body_mat, coll))
    parts.append(limb_segment(f'{prefix} beak', head_c, beak_tip, 0.045 * w, 0.012 * w, face_mat, coll, segments=6))
    wing_lift = 0.22 * h if (str(gesture or '').lower() == 'raise' or p in ('flying', 'soaring')) else 0.05 * h
    for side, sy in (('l', 1.0), ('r', -1.0)):
        w0 = Vector((0.04 * l, sy * 0.10 * w, body_z + 0.05 * h))
        w1 = Vector((0.00 * l, sy * 0.30 * w * fold, body_z + 0.05 * h + wing_lift))
        w2 = Vector((-0.14 * l, sy * 0.48 * w * fold, body_z + 0.02 * h + wing_lift * 0.6))
        parts.append(ring_prism(f'{prefix} wing_in_{side}', w0, Vector((0.10 * l, 0, 0)), Vector((0, 0, 0.03 * h)),
                                w1, Vector((0.08 * l, 0, 0)), Vector((0, 0, 0.025 * h)), body_mat, coll, segments=4))
        parts.append(ring_prism(f'{prefix} wing_out_{side}', w1, Vector((0.08 * l, 0, 0)), Vector((0, 0, 0.025 * h)),
                                w2, Vector((0.04 * l, 0, 0)), Vector((0, 0, 0.015 * h)), dark_mat, coll, segments=4))
    return parts, head_c, mid_c


def flying_actor(actor, spec, at, pose, yaw, ctx, suffix, gesture=None, member=None):
    return spawn_rigged_actor(actor, 'flying', spec, at, pose, yaw, ctx, suffix, gesture=gesture, member=member)


def _orient_prop_parts(parts):
    """stage_cast 统一用 +X 为正前；stage_props 沿用 +Y 为正前，局部绕 Z 转 +90° 兼容旧 props。"""
    rot_z = Matrix.Rotation(math.pi / 2.0, 4, 'Z')
    for ob in parts:
        ob.data.transform(rot_z)
        ob.data.update()


def stage_cast(shot, cast, actors, start, end, ctx, prefs, marks, index):
    """按 cast 摆替身：按角色白模模板（humanoid / fox / quadruped / golem / serpent / hydra / flying）建固定体型角色；
    所有角色 root.scale 锁死 (1,1,1)，严禁镜内缩放关键帧。"""
    roots = []
    for member in cast:
        actor = member['actor']
        spec = actors.get(actor, {})
        template = resolve_actor_template(spec)
        pose = member.get('pose', 'standing')
        at = Vector(resolve_point(member['at'], marks, index, f"{shot['id']} {actor} at"))
        yaw = member.get('yaw', 0.0)
        gesture = member.get('gesture')
        if template == 'humanoid':
            root, objs = mannequin(actor, spec, at, pose, yaw, ctx, shot['id'], gesture=gesture, member=member)
        elif template in ('fox', 'quadruped'):
            root, objs = quadruped_actor(actor, spec, at, pose, yaw, ctx, shot['id'], gesture=gesture, member=member)
        elif template == 'golem':
            root, objs = golem_actor(actor, spec, at, pose, yaw, ctx, shot['id'], gesture=gesture, member=member)
        elif template in ('serpent', 'hydra'):
            root, objs = serpent_actor(actor, spec, at, pose, yaw, ctx, shot['id'], gesture=gesture, member=member)
        elif template == 'flying':
            root, objs = flying_actor(actor, spec, at, pose, yaw, ctx, shot['id'], gesture=gesture, member=member)
        else:
            fail(f"{shot['id']}: 未知角色白模模板 {template!r}")
        root.scale = (1.0, 1.0, 1.0)
        root.lock_scale = (True, True, True)
        move = member.get('move')
        if move:
            prefs.keyframe_new_interpolation_type = 'LINEAR'
            root.keyframe_insert('location', frame=start)
            root.keyframe_insert('rotation_euler', frame=start)
            if 'to' in move:
                root.location = resolve_point(move['to'], marks, index, f"{shot['id']} {actor} move.to")
                root.keyframe_insert('location', frame=end)
            if 'yawTo' in move:
                root.rotation_euler = (0, 0, math.radians(float(move['yawTo'])))
                root.keyframe_insert('rotation_euler', frame=end)
        key_visibility(objs, prefs, start, end, member.get('appearAt'), member.get('leaveAt'))
        roots.append((root, member, objs))
    return roots


def _resolve_prop_model(raw_model):
    p = str(raw_model or '').strip()
    if not p:
        return None
    if os.path.isabs(p) and os.path.exists(p):
        return p
    webasset_dir = os.path.abspath(os.path.join(RIGS_DIR, '..', '..', '..'))
    for candidate in (
        os.path.join(webasset_dir, p.lstrip('/')),
        os.path.join(webasset_dir, '..', p.lstrip('/')),
    ):
        cand = os.path.abspath(candidate)
        if os.path.exists(cand):
            return cand
    fail(f'找不到道具模型 {raw_model!r}')


def stage_props(shot, props, ctx, prefs, start, end, marks, index, roots=None):
    """道具占位：默认长方体，支持 model(.glb) 导入与 attach({actor,bone,offset,rot}) 附着到角色手部骨骼，及 vehicle/suv/生物代理。"""
    placed = []
    actor_map = {member['actor']: (root, objs) for root, member, objs in (roots or [])}
    for prop in props:
        root = bpy.data.objects.new(f"{prop['id']} {shot['id']}", None)
        root.empty_display_type = 'PLAIN_AXES'
        attach = prop.get('attach')
        if attach and attach.get('actor') in actor_map:
            preset_name = str(attach.get('preset') or '').strip().lower()
            if preset_name:
                preset = ATTACH_PRESETS.get(preset_name)
                if preset is None:
                    fail(f"{shot['id']} {prop['id']}: 未知 attach.preset {preset_name!r}（可用：{', '.join(sorted(ATTACH_PRESETS))}）")
                attach = {**preset, **attach}
            actor_root, actor_objs = actor_map[attach['actor']]
            arm = next((o for o in [*actor_objs, *actor_root.children] if o.type == 'ARMATURE'), None)
            if arm is None:
                fail(f"{shot['id']} {prop['id']}: 附着角色 {attach['actor']!r} 缺少骨架")
            bname = str(attach.get('bone', 'hand_r'))
            pb = arm.pose.bones.get(bname)
            if pb is None:
                fail(f"{shot['id']} {prop['id']}: 角色 {attach['actor']!r} 没有骨骼 {bname!r}")
            bpy.context.view_layer.update()
            off = Vector(attach.get('offset', [0.0, 0.0, 0.0]))
            arot = [math.radians(float(v)) for v in attach.get('rot', [0.0, 0.0, 0.0])]
            grip = float(attach.get('grip', 0.0))
            hand_w = arm.matrix_world @ pb.matrix
            # 握腔偏移随角色手部缩放等比自适应（以 1.82m 标准男性为基准），道具本体保持 1:1 真实米制尺寸
            hand_s = hand_w.to_scale().x
            off_scaled = off * (hand_s / 1.82) if hand_s > 0.1 else off
            local_m = Matrix.Translation(off_scaled) @ Euler(arot, 'XYZ').to_matrix().to_4x4() @ Matrix.Translation((0.0, 0.0, -grip))
            hand_w_rigid = Matrix.Translation(hand_w.to_translation()) @ hand_w.to_quaternion().to_matrix().to_4x4()
            root.parent = actor_root
            root.matrix_parent_inverse = actor_root.matrix_world.inverted()
            root.matrix_world = hand_w_rigid @ local_m
        else:
            root.location = resolve_point(prop['at'], marks, index, f"{shot['id']} {prop['id']} at")
            if 'rot' in prop:
                r = [math.radians(float(v)) for v in prop['rot']]
                root.rotation_euler = Euler(r, 'XYZ')
            else:
                root.rotation_euler = (0, 0, math.radians(float(prop.get('yaw', 0.0))))
        ctx.props.objects.link(root)
        parts = []
        raw_shape = str(prop.get('shape') or '').strip().lower()
        model_path = _resolve_prop_model(prop.get('model'))
        pid_upper = str(prop.get('id') or '').upper()
        if not raw_shape and not model_path:
            if 'FOX' in pid_upper:
                raw_shape = 'fox'
            elif any(k in pid_upper for k in ('PYTHON', 'SNAKE', 'SERPENT', 'HYDRA')):
                raw_shape = 'hydra' if ('PYTHON' in pid_upper or 'HYDRA' in pid_upper) else 'serpent'
            elif 'GOLEM' in pid_upper or 'PUPPET' in pid_upper:
                raw_shape = 'golem'
        prefix = f"{prop['id']} {shot['id']}"
        if model_path:
            before = set(bpy.data.objects)
            bpy.ops.import_scene.gltf(filepath=model_path)
            added = [o for o in bpy.data.objects if o not in before]
            prop_mat = prop_material(prop, 'metal')
            sc = prop.get('scale', 1.0)
            s_vec = tuple(float(v) for v in sc) if isinstance(sc, (list, tuple)) else (float(sc),) * 3
            for ob in added:
                for col in list(ob.users_collection):
                    col.objects.unlink(ob)
                ctx.props.objects.link(ob)
                if ob.parent is None or ob.parent not in added:
                    ob.parent = root
                    ob.scale = tuple(ob.scale[k] * s_vec[k] for k in range(3))
                if ob.type == 'MESH':
                    ob.name = f"{prefix} {ob.name.split('.')[0]}"
                    ob.data.materials.clear()
                    ob.data.materials.append(prop_mat)
                parts.append(ob)
            bpy.context.view_layer.update()
        elif raw_shape in ('vehicle', 'suv'):
            w, l, h = (float(v) for v in prop['size'])
            prop_mat = prop_material(prop, 'prop')
            metal_mat = material('metal')
            wheel_r = 0.22 * h
            wheel_w = 0.14 * w
            chassis = box(f"{prefix} chassis", (0, 0, 0.20 * h), (w, l, 0.48 * h), prop_mat, ctx.props, anchor='bottom')
            cabin = box(f"{prefix} cabin", (0, -0.08 * l, 0.58 * h), (0.86 * w, 0.56 * l, 0.42 * h), prop_mat, ctx.props, anchor='bottom')
            hood = box(f"{prefix} hood", (0, 0.34 * l, 0.56 * h), (0.94 * w, 0.26 * l, 0.12 * h), metal_mat, ctx.props, anchor='bottom')
            parts.extend([chassis, cabin, hood])
            for side, sx in (('L', -0.46 * w), ('R', 0.46 * w)):
                for axle, sy in (('F', 0.30 * l), ('R', -0.30 * l)):
                    wheel = cylinder(f"{prefix} wheel_{side}{axle}", (0, 0, -wheel_w / 2), wheel_r, wheel_w, metal_mat, ctx.props, segments=16)
                    wheel.rotation_euler = (0, math.pi / 2, 0)
                    wheel.location = (sx, sy, wheel_r)
                    parts.append(wheel)
        elif raw_shape in ('quadruped', 'fox', 'beast'):
            spec = dict(prop)
            spec.setdefault('color', 'amber' if raw_shape == 'fox' else 'red')
            tails = prop.get('tails', 3 if raw_shape == 'fox' else 1)
            parts, _, _ = build_quadruped(prefix, prop['size'], actor_materials(prop['id'], spec), ctx.props, tails=tails, is_fox=(raw_shape == 'fox'))
            _orient_prop_parts(parts)
        elif raw_shape in ('golem', 'puppet'):
            spec = dict(prop)
            spec.setdefault('color', 'olive')
            parts, _, _ = build_golem(prefix, prop['size'], actor_materials(prop['id'], spec), ctx.props)
            _orient_prop_parts(parts)
        elif raw_shape in ('serpent', 'snake', 'python', 'hydra'):
            spec = dict(prop)
            spec.setdefault('color', 'coral')
            heads = prop.get('heads', 2 if raw_shape in ('hydra', 'python') else 1)
            parts, _, _ = build_serpent(prefix, prop['size'], actor_materials(prop['id'], spec), ctx.props, heads=heads)
            _orient_prop_parts(parts)
        elif raw_shape in ('flying', 'bird', 'dragon'):
            spec = dict(prop)
            spec.setdefault('color', 'teal')
            parts, _, _ = build_flying(prefix, prop['size'], actor_materials(prop['id'], spec), ctx.props)
            _orient_prop_parts(parts)
        elif raw_shape in ('sphere', 'orb', 'ball'):
            sz = prop.get('size', [0.2, 0.2, 0.2])
            r_vec = [float(v) / 2.0 for v in sz] if isinstance(sz, (list, tuple)) else [float(sz) / 2.0] * 3
            parts.append(ellipsoid(f"{prefix} orb", (0, 0, r_vec[2]), r_vec, prop_material(prop, 'prop'), ctx.props, subdiv=3))
        else:
            parts.append(box(f"{prefix} body", (0, 0, 0), prop['size'], prop_material(prop, 'prop'), ctx.props,
                             anchor=prop.get('anchor', 'bottom')))
        for part in parts:
            if part.parent is None or (model_path and part.parent not in parts):
                part.parent = root
        move = prop.get('move')
        if move:
            prefs.keyframe_new_interpolation_type = 'LINEAR'
            root.keyframe_insert('location', frame=start)
            root.keyframe_insert('rotation_euler', frame=start)
            if 'to' in move:
                root.location = resolve_point(move['to'], marks, index, f"{shot['id']} {prop['id']} move.to")
                root.keyframe_insert('location', frame=end)
            if 'yawTo' in move:
                root.rotation_euler = (0, 0, math.radians(float(move['yawTo'])))
                root.keyframe_insert('rotation_euler', frame=end)
        key_visibility(parts, prefs, start, end)
        placed.append((root, prop))
    return placed


def stage_set_state(shot, doors, base, scene, start, end, prefs):
    """门的开启角（度，铰链旋转；正负看俯视）与本镜隐藏的布景构件（按构件 id）。"""
    opened = {}
    for door_id, state in (doors or {}).items():
        door = base['doors'].get(door_id)
        hinge = bpy.data.objects.get(door['hinge']) if door else None
        if hinge is None:
            fail(f"{shot['id']}: 找不到门 {door_id!r}（可用：{', '.join(base['doors'])}）")
        prefs.keyframe_new_interpolation_type = 'LINEAR'
        hinge.rotation_euler = (0, 0, math.radians(float(state.get('angle', 0))))
        hinge.keyframe_insert('rotation_euler', frame=start)
        if 'to' in state:
            hinge.rotation_euler = (0, 0, math.radians(float(state['to'])))
            hinge.keyframe_insert('rotation_euler', frame=end)
        opened[door_id] = state
    hidden = shot.get('hide', [])
    if hidden:
        prefs.keyframe_new_interpolation_type = 'CONSTANT'
        known = {o.get('wm_id') for o in scene.objects}
        missing = [h for h in hidden if h not in known]
        if missing:
            fail(f"{shot['id']}: hide 里有布景没有的构件 {missing}")
        for ob in scene.objects:
            if ob.get('wm_id') in hidden:
                ob.hide_render = True
                ob.keyframe_insert('hide_render', frame=start)
                ob.hide_render = False
                ob.keyframe_insert('hide_render', frame=end + 1)
    return opened


def check_axis(shot, cam, roots, start, end, scene):
    """轴线核对：视线轴 = 前两名替身的头部连线（或 staging 给的 axis），动作轴 = 躯干连线。
    沿镜内采样机位，输出离两轴的最近距离与所在侧；镜内两侧都出现即判跳轴。"""
    given = shot.get('axis')
    frames = end - start + 1
    sight, action, sides = None, None, set()
    first, side_start = None, None
    for f in range(start, end + 1, max(1, frames // 12)):
        scene.frame_set(f)
        p = cam.matrix_world.translation
        if given:
            a, b = (Vector(v) if len(v) > 2 else Vector((v[0], v[1], 1.5)) for v in given)
            ta, tb = Vector((a.x, a.y, 1.0)), Vector((b.x, b.y, 1.0))
        elif len(roots) >= 2:
            r0, r1 = roots[0][0], roots[1][0]
            m0, m1 = r0.matrix_world, r1.matrix_world
            a, b = m0 @ Vector(list(r0['wm_head'])), m1 @ Vector(list(r1['wm_head']))
            ta, tb = m0 @ Vector(list(r0['wm_torso'])), m1 @ Vector(list(r1['wm_torso']))
        else:
            return None
        if first is None:
            first, side_start = (a, b), side_of(a, b, p)
        sight = line_distance(p, a, b) if sight is None else min(sight, line_distance(p, a, b))
        action = line_distance(p, ta, tb) if action is None else min(action, line_distance(p, ta, tb))
        sides.add(side_of(a, b, p))
    a, b = first
    return {'axis': [[round(v, 3) for v in a], [round(v, 3) for v in b]], 'side': side_start,
            'sides': sorted(sides), 'crossesAxis': len([s for s in sides if s in ('A', 'B')]) > 1,
            'minSightlineDistance': round(sight, 3), 'minActionLineDistance': round(action, 3)}


def local_bounds_of(root, objs):
    """计算相对于 root 局部坐标系的包围盒尺寸（不随 yaw 旋转与平移变化，用于校验视频帧间与跨镜体型稳定性）。"""
    inv = root.matrix_world.inverted()
    lo = [float('inf')] * 3
    hi = [float('-inf')] * 3
    for ob in objs:
        if ob.type != 'MESH' or not ob.data.vertices:
            continue
        mat = inv @ ob.matrix_world
        for v in ob.data.vertices:
            p = mat @ v.co
            for k in range(3):
                lo[k] = min(lo[k], p[k])
                hi[k] = max(hi[k], p[k])
    return [round(hi[k] - lo[k], 4) for k in range(3)]


def measure_shot_actors(roots, scene, start, end):
    """在镜首/镜尾评估每个演员的缩放锁定、世界高度与局部体型尺寸，防止白模视频中体型忽大忽小。"""
    scene.frame_set(start)
    bpy.context.view_layer.update()
    metrics = []
    issues = []
    for root, member, objs in roots:
        actor = member['actor']
        wb_s = world_bounds(objs)
        wh_s = round(wb_s['max'][2] - wb_s['min'][2], 4)
        ld_s = local_bounds_of(root, objs)
        sc_s = [round(v, 4) for v in root.matrix_world.to_scale()]
        entry = {
            'actor': actor,
            'template': root.get('wm_template', 'humanoid'),
            'specHeight': round(float(root.get('wm_height', 1.7)), 4),
            'pose': root.get('wm_pose', 'standing'),
            'worldHeight': wh_s,
            'localDims': ld_s,
            'scale': sc_s,
        }
        if any(abs(v - 1.0) > 1e-3 for v in sc_s):
            issues.append(f'{actor} 缩放异常 {sc_s}（应锁定为 [1,1,1]）')
        if member.get('move') and end > start:
            scene.frame_set(end)
            bpy.context.view_layer.update()
            wb_e = world_bounds(objs)
            wh_e = round(wb_e['max'][2] - wb_e['min'][2], 4)
            ld_e = local_bounds_of(root, objs)
            sc_e = [round(v, 4) for v in root.matrix_world.to_scale()]
            entry['worldHeightEnd'] = wh_e
            if any(abs(v - 1.0) > 1e-3 for v in sc_e):
                issues.append(f'{actor} 镜尾缩放异常 {sc_e}')
            if abs(wh_e - wh_s) > 0.005 or any(abs(a - b) > 0.005 for a, b in zip(ld_s, ld_e)):
                issues.append(f'{actor} 镜内移动时体型不稳定（首 {ld_s} vs 尾 {ld_e}）')
        metrics.append(entry)
    scene.frame_set(start)
    bpy.context.view_layer.update()
    return metrics, issues


def check_shot_composition(shot, rows):
    """按镜头声明的 composition（thirds_l / thirds_r / center / dual_thirds / ots_l / ots_r / leading）校核主体落点。"""
    comp = shot.get('composition')
    if not comp:
        return None, []
    ctype = str(comp.get('type') if isinstance(comp, dict) else comp).strip().lower()
    target_id = str(comp.get('subject') or '').strip() if isinstance(comp, dict) else ''
    actors_in = [r for r in rows if r.get('inFrame') and str(r.get('id', '')).startswith('CHAR_')]
    if not actors_in:
        actors_in = [r for r in rows if r.get('inFrame')]
    if not actors_in:
        return ctype, []
    primary = next((r for r in actors_in if r.get('id') == target_id), actors_in[0])
    px = float(primary.get('x', 0.5))
    issues = []
    if ctype == 'thirds_l' and not (0.24 <= px <= 0.41):
        issues.append(f"COMPOSITION_DRIFT({ctype}): {primary['id']} 位于 x={px:.2f}（左三分线目标 0.24~0.41，须留右侧视线空间）")
    elif ctype == 'thirds_r' and not (0.59 <= px <= 0.76):
        issues.append(f"COMPOSITION_DRIFT({ctype}): {primary['id']} 位于 x={px:.2f}（右三分线目标 0.59~0.76，须留左侧视线空间）")
    elif ctype == 'center' and not (0.44 <= px <= 0.56):
        issues.append(f"COMPOSITION_DRIFT({ctype}): {primary['id']} 位于 x={px:.2f}（中心构图目标 0.44~0.56）")
    elif ctype == 'dual_thirds' and len(actors_in) >= 2:
        xs = sorted(float(r.get('x', 0.5)) for r in actors_in[:2])
        if xs[0] > 0.42 or xs[-1] < 0.58:
            issues.append(f"COMPOSITION_DRIFT({ctype}): 双人落点 [{xs[0]:.2f}, {xs[-1]:.2f}]（目标分居左右三分线 <=0.42 与 >=0.58）")
    elif ctype == 'ots_r' and len(actors_in) >= 2:
        xs = sorted(float(r.get('x', 0.5)) for r in actors_in[:2])
        if xs[0] > 0.45 or xs[-1] < 0.72:
            issues.append(f"COMPOSITION_DRIFT({ctype}): 右过肩反打落点 [{xs[0]:.2f}, {xs[-1]:.2f}]（目标主焦 <=0.45、前景肩 >=0.72）")
    elif ctype == 'ots_l' and len(actors_in) >= 2:
        xs = sorted(float(r.get('x', 0.5)) for r in actors_in[:2])
        if xs[0] > 0.28 or xs[-1] < 0.55:
            issues.append(f"COMPOSITION_DRIFT({ctype}): 左过肩反打落点 [{xs[0]:.2f}, {xs[-1]:.2f}]（目标前景肩 <=0.28、主焦 >=0.55）")
    return ctype, issues


def audit_shot_quality(shot, roots, placed, base, rows, scene, start):
    """每镜自动四维体检：人形姿势红线 + 道具悬空/无支撑 + 边缘挤压与顶头裁切。"""
    issues = []
    scene.frame_set(start)
    bpy.context.view_layer.update()

    # 1. 全镜人形姿势体检（复用 audit_humanoid_pose）
    actor_xy = []
    for root, member, objs in roots:
        actor = member['actor']
        wb = world_bounds(objs)
        actor_xy.append(((wb['min'][0] + wb['max'][0]) * 0.5, (wb['min'][1] + wb['max'][1]) * 0.5, wb['min'][2], wb['max'][2]))
        if root.get('wm_template', 'humanoid') != 'humanoid':
            continue
        arm = next((o for o in objs if o.type == 'ARMATURE'), None)
        meshes = [o for o in objs if o.type == 'MESH']
        if not arm or not meshes:
            continue
        pose_base = str(member.get('poseBase') or '').strip().lower()
        res = audit_humanoid_pose(arm, meshes, ground_z=float(root.location.z))
        for w in res.get('warnings', []):
            if pose_base == 'sit_ledge_dangle' and w.startswith('INVISIBLE_STOOL'):
                continue
            issues.append(f"{actor} 姿势告警: {w}")

    # 2. 道具悬空/无支撑体检（未挂接且未标 floating:true 的道具）
    base_objs = base.get('objects') if isinstance(base, dict) else []
    if isinstance(base_objs, dict):
        base_objs = list(base_objs.values())
    for root, prop in placed:
        if prop.get('attach') or prop.get('floating') or str(prop.get('shape') or '').lower() in ('sphere', 'orb', 'ball'):
            continue
        p_objs = [o for o in [root, *root.children_recursive] if o.type == 'MESH']
        if not p_objs:
            continue
        wb = world_bounds(p_objs)
        min_z = wb['min'][2]
        if min_z <= 0.08:
            continue
        cx = (wb['min'][0] + wb['max'][0]) * 0.5
        cy = (wb['min'][1] + wb['max'][1]) * 0.5
        supported = False
        # 2a. 检查场景构件顶面支撑
        for bo in (base_objs or []):
            b = bo.get('bounds') if isinstance(bo, dict) else None
            if not b or not b.get('min') or not b.get('max'):
                continue
            bmin, bmax = b['min'], b['max']
            if abs(bmax[2] - min_z) <= 0.08 and (bmin[0] - 0.16) <= cx <= (bmax[0] + 0.16) and (bmin[1] - 0.16) <= cy <= (bmax[1] + 0.16):
                supported = True
                break
        # 2b. 检查是否由 0.65m 内角色手持/托举（或落在另一道具顶面）
        if not supported:
            for ax, ay, amin_z, amax_z in actor_xy:
                if math.hypot(cx - ax, cy - ay) <= 0.65 and (amin_z - 0.1) <= min_z <= (amax_z + 0.35):
                    supported = True
                    break
        if not supported:
            issues.append(f"PROP_FLOATING: {prop['id']} 底部 z={min_z:.2f}m（中心 [{cx:.2f}, {cy:.2f}]）悬空无支撑，请核对场景 objects.json 台面坐标或标记 floating:true")

    # 3. 构图边缘挤压与头顶裁切体检
    comp = shot.get('composition')
    ctype = str(comp.get('type') if isinstance(comp, dict) else (comp or '')).strip().lower()
    is_ots = ctype in ('ots_l', 'ots_r')
    lens = float((shot.get('camera') or {}).get('lens', 35.0))
    if not shot.get('allowEdge'):
        for r in rows:
            if not r.get('inFrame') or not str(r.get('id', '')).startswith('CHAR_'):
                continue
            rx, ry = float(r.get('x', 0.5)), float(r.get('y', 0.5))
            if not is_ots and (rx < 0.13 or rx > 0.87):
                issues.append(f"EDGE_SQUEEZE: {r['id']} 过于贴近画框边缘 (x={rx:.2f}，安全区 0.13~0.87)")
            if lens < 80.0 and ry > 0.96:
                issues.append(f"HEAD_CLIPPED: {r['id']} 头部紧贴/裁出顶框 (y={ry:.2f}，须留 Headroom)")
    return issues


def check_cross_shot_consistency(report):
    """核对跨分镜同角色身高与同一姿势下实际渲染高度的一致性，并输出基准比例。"""
    seen = {}
    warnings = []
    for entry in report:
        for m in entry.get('actorMetrics') or []:
            key = m['actor']
            prev = seen.get(key)
            if prev is None:
                seen[key] = {'specHeight': m['specHeight'], 'template': m['template'], 'poses': {m['pose']: m['worldHeight']}, 'shot': entry['id']}
                continue
            if abs(m['specHeight'] - prev['specHeight']) > 0.005 or m['template'] != prev['template']:
                warnings.append(f"{entry['id']}: {key} 跨分镜规格不一致（{m['template']}/{m['specHeight']}m vs {prev['shot']} {prev['template']}/{prev['specHeight']}m）")
            if m['pose'] in prev['poses']:
                if abs(m['worldHeight'] - prev['poses'][m['pose']]) > 0.005:
                    warnings.append(f"{entry['id']}: {key} 同姿势 {m['pose']} 跨分镜高度漂移（{m['worldHeight']}m vs {prev['poses'][m['pose']]}m）")
            else:
                prev['poses'][m['pose']] = m['worldHeight']
    return warnings


def cmd_stage(args):
    for key in ('base', 'staging', 'out'):
        if not args.get(key):
            fail(f'stage 缺少 --{key}')
    out = args['out']
    os.makedirs(out, exist_ok=True)
    staging = load_json(args['staging'])
    objects_path = os.path.join(os.path.dirname(args['base']), 'objects.json')
    if not os.path.exists(objects_path):
        fail(f'基础白模缺 objects.json：{objects_path}（请先用 build 生成）')
    base = load_json(objects_path)
    for key in ('sceneId', 'stateId'):
        if staging.get(key) != base.get(key):
            fail(f"staging 的 {key}={staging.get(key)!r} 与基础白模 {base.get(key)!r} 不一致")
    shots = staging.get('shots') or []
    if not shots:
        fail('staging 没有 shots')
    scene = bpy.context.scene
    setup_render(scene)
    for ob in list(bpy.data.objects):
        if ob.type == 'CAMERA':
            bpy.data.objects.remove(ob, do_unlink=True)
    apply_view('shot', scene)
    ctx, prefs, report, cursor = Ctx(), bpy.context.preferences.edit, [], 1
    scene.frame_start = 1
    actors = staging.get('actors', {})
    index = {entry['id']: entry for entry in base.get('objects', [])}
    # 场次级：命名锚点、默认摆位（cast / props / doors）、缺省轴线侧
    marks = {}
    for name, value in (staging.get('marks') or {}).items():
        marks[name] = resolve_point(value, marks, index, f'marks.{name}')
    default_side = staging.get('side', 'A')
    default_cast, default_props = staging.get('cast', []), staging.get('props', [])
    default_doors = staging.get('doors') or {}
    for shot in shots:
        frames = max(1, int(shot.get('frames', 48)))
        start, end = cursor, cursor + frames - 1
        cursor = end + 1
        if 'camera' not in shot and 'frame' not in shot:
            fail(f"{shot['id']}: 需要 camera（at / look）或 frame（语义化取景）")
        without = set(shot.get('without', []))
        cast = [m for m in merge_members(default_cast, shot.get('cast', []), 'actor') if m['actor'] not in without]
        props = [p for p in merge_members(default_props, shot.get('props', []), 'id') if p['id'] not in without]
        doors = {**default_doors, **(shot.get('doors') or {})}
        roots = stage_cast(shot, cast, actors, start, end, ctx, prefs, marks, index)
        placed = stage_props(shot, props, ctx, prefs, start, end, marks, index, roots=roots)
        opened = stage_set_state(shot, doors, base, scene, start, end, prefs)
        scene.frame_set(start)
        spec = solve_camera(shot, roots, placed, scene, marks, index, default_side)
        at = Vector(resolve_point(spec['at'], marks, index, f"{shot['id']} camera.at"))
        look = Vector(resolve_point(spec['look'], marks, index, f"{shot['id']} camera.look"))
        cam = stage_camera(shot, spec, at, look, start, end, ctx, prefs, marks, index)
        axis = check_axis(shot, cam, roots, start, end, scene)
        actor_metrics, actor_issues = measure_shot_actors(roots, scene, start, end)
        rows, issues = check_visibility(shot, cam, roots, placed, scene, bpy.context.evaluated_depsgraph_get())
        comp_type, comp_issues = check_shot_composition(shot, rows)
        quality_issues = audit_shot_quality(shot, roots, placed, base, rows, scene, start)
        issues = issues + actor_issues + comp_issues + quality_issues
        report.append({'id': shot['id'], 'frames': frames, 'start': start, 'end': end, 'lens': float(spec.get('lens', 35.0)),
                       'position': [round(v, 3) for v in cam.matrix_world.translation], 'look': [round(v, 3) for v in look], 'at': [round(v, 3) for v in at],
                       'size': (shot.get('frame') or {}).get('size'), 'composition': comp_type, 'moving': bool(spec.get('move')),
                       'cast': [m['actor'] for m in cast], 'props': [p['id'] for p in props], 'doors': opened,
                       'actorMetrics': actor_metrics, 'subjects': rows, 'issues': issues, **(axis or {})})
    scene.frame_end = cursor - 1
    scene.frame_set(1)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, 'staged.blend'))
    render_video = bool(args.get('video'))
    overlay_ref = args.get('overlay-ref')
    for entry in report:
        cam_ob = bpy.data.objects[entry['id']]
        render_to(scene, os.path.join(out, f"{entry['id']}.png"), cam_ob, entry['start'], overlay_ref=overlay_ref)
        export_staged_shot_glb(scene, os.path.join(out, f"{entry['id']}.glb"), entry['start'])
        if render_video:
            frames_dir = os.path.join(out, '_frames', entry['id'])
            os.makedirs(frames_dir, exist_ok=True)
            scene.camera = cam_ob
            scene.frame_start = entry['start']
            scene.frame_end = entry['end']
            scene.render.filepath = os.path.join(frames_dir, 'frame_')
            bpy.ops.render.render(animation=True)
    scene.frame_start = 1
    scene.frame_end = cursor - 1
    warnings = []
    allow = set(staging.get('allowCross', []))
    sides = {}
    for entry in report:
        if entry.get('side') in ('A', 'B') and entry['id'] not in allow:
            sides.setdefault(entry['side'], []).append(entry['id'])
    if len(sides) > 1:
        warnings.append('机位分布在轴线两侧，剪切点可能跳轴：' + '；'.join(f"{k} 侧 {', '.join(v)}" for k, v in sorted(sides.items())))
    for entry in report:
        if entry.get('crossesAxis'):
            warnings.append(f"{entry['id']} 镜内机位跨过轴线")
        warnings += [f"{entry['id']}: {issue}" for issue in entry['issues']]
    warnings += check_cross_shot_consistency(report)
    dump_json(os.path.join(out, 'camera-check.json'), {
        'schemaVersion': 2, 'sceneId': base.get('sceneId'), 'stateId': base.get('stateId'), 'baseHash': base.get('layoutHash'), 'fps': FPS,
        'actors': actors, 'marks': marks, 'doors': base.get('doors', {}), 'shots': report, 'warnings': warnings,
    })
    print('WHITE_MODEL_OK ' + json.dumps({'mode': 'stage', 'shots': len(report), 'video': render_video, 'warnings': warnings}, ensure_ascii=False))


def cmd_report(args):
    """把当前 .blend 的物体清单导成 JSON（核对或逆向已有白模时用）。"""
    data = {'objects': [], 'materials': sorted(m.name for m in bpy.data.materials)}
    for ob in bpy.data.objects:
        entry = {'name': ob.name, 'type': ob.type, 'location': [round(v, 3) for v in ob.location],
                 'rotation': [round(v, 3) for v in ob.rotation_euler], 'parent': ob.parent.name if ob.parent else None,
                 'hide_render': ob.hide_render}
        if ob.type == 'MESH':
            entry['dims'] = [round(v, 3) for v in ob.dimensions]
            entry['mats'] = [s.material.name if s.material else None for s in ob.material_slots]
        if ob.type == 'CAMERA':
            entry['lens'], entry['camType'] = round(ob.data.lens, 2), ob.data.type
        data['objects'].append(entry)
    if args.get('out'):
        dump_json(args['out'], data)
    else:
        print(json.dumps(data, ensure_ascii=False))


def audit_humanoid_pose(arm, meshes, ground_z=0.0):
    """计算人形骨骼姿势的真实 3D 体检遥测与红线告警（零猜想，直接读评估后骨骼与网格）。"""
    bpy.context.view_layer.update()
    dg = bpy.context.evaluated_depsgraph_get()
    min_z, max_z = float('inf'), float('-inf')
    min_x, max_x = float('inf'), float('-inf')
    min_y, max_y = float('inf'), float('-inf')
    for m in meshes:
        ev = m.evaluated_get(dg)
        me = ev.to_mesh()
        mw = ev.matrix_world
        for v in me.vertices:
            w = mw @ v.co
            min_x, max_x = min(min_x, w.x), max(max_x, w.x)
            min_y, max_y = min(min_y, w.y), max(max_y, w.y)
            min_z, max_z = min(min_z, w.z), max(max_z, w.z)
        ev.to_mesh_clear()

    def _deg(bname):
        pb = arm.pose.bones.get(bname)
        if not pb:
            return [0.0, 0.0, 0.0]
        e = pb.rotation_euler
        return [round(math.degrees(e.x), 1), round(math.degrees(e.y), 1), round(math.degrees(e.z), 1)]

    def _wz(bname):
        pb = arm.pose.bones.get(bname)
        if not pb:
            return None
        return round((arm.matrix_world @ pb.head).z - ground_z, 3)

    pelvis_d = _deg('pelvis')
    thigh_l_d, thigh_r_d = _deg('thigh_l'), _deg('thigh_r')
    calf_l_d, calf_r_d = _deg('calf_l'), _deg('calf_r')
    hand_l_d, hand_r_d = _deg('hand_l'), _deg('hand_r')

    contacts = {
        'meshMinZ': round(min_z - ground_z, 3) if math.isfinite(min_z) else None,
        'meshMaxZ': round(max_z - ground_z, 3) if math.isfinite(max_z) else None,
        'pelvisZ': _wz('pelvis'),
        'kneeLZ': _wz('calf_l'),
        'kneeRZ': _wz('calf_r'),
        'footLZ': _wz('foot_l'),
        'footRZ': _wz('foot_r'),
    }

    warnings = []
    is_lying = abs(pelvis_d[0]) >= 65.0
    if not is_lying:
        if pelvis_d[0] > 28.0:
            warnings.append(f"BUTT_TILT: pelvis X={pelvis_d[0]}° (>28° 疑似翘臀)")
        if pelvis_d[0] < -22.0:
            warnings.append(f"BENCH_SLUMP: pelvis X={pelvis_d[0]}° (<-22° 疑似后仰瘫坐)")
    for side, td, cd in (('L', thigh_l_d, calf_l_d), ('R', thigh_r_d, calf_r_d)):
        if abs(td[1]) > 25.0 and cd[0] > 35.0:
            warnings.append(f"THIGH_Y_TWIST_{side}: thigh_{side.lower()} Y={td[1]}° 且屈膝 calf X={cd[0]}°（会把小腿撇出体外）")
    for side, hd in (('L', hand_l_d), ('R', hand_r_d)):
        if abs(hd[1]) > 55.0:
            warnings.append(f"WRIST_TWIST_{side}: hand_{side.lower()} Y={hd[1]}° (>55° 手腕异常扭转)")

    pz = contacts['pelvisZ']
    klz, krz = contacts['kneeLZ'], contacts['kneeRZ']
    flz, frz = contacts['footLZ'], contacts['footRZ']
    if not is_lying and pz is not None and klz is not None and krz is not None:
        # 坐姿隐形矮凳检测：双大腿前抬且屈膝，但臀部悬空 > 0.24m 且无膝盖着地
        both_seated_thighs = thigh_l_d[0] < -65.0 and thigh_r_d[0] < -65.0
        if both_seated_thighs and pz > 0.24 and min(klz, krz) > 0.14:
            warnings.append(f"INVISIBLE_STOOL: 双腿呈坐姿但 pelvisZ={pz}m (>0.24m 疑似悬空隐形矮凳，须抬高膝盖或前伸小腿)")
        # 单膝跪地悬空检测：一侧屈膝在后但双膝均离地 > 0.12m
        one_kneel_back = (thigh_l_d[0] < -70.0 and thigh_r_d[0] > -35.0 and calf_r_d[0] > 65.0) or (thigh_r_d[0] < -70.0 and thigh_l_d[0] > -35.0 and calf_l_d[0] > 65.0)
        if one_kneel_back and min(klz, krz) > 0.14:
            warnings.append(f"FLOATING_KNEE: 疑似单膝跪地但最低膝盖离地 {min(klz, krz)}m（检查后脚 foot X 勾脚或前脚掌高度）")

    bbox = {
        'min': [round(min_x, 3), round(min_y, 3), round(min_z, 3)],
        'max': [round(max_x, 3), round(max_y, 3), round(max_z, 3)],
    }
    return {
        'ok': len(warnings) == 0,
        'warnings': warnings,
        'contacts': contacts,
        'bbox': bbox,
        'keyBones': {
            'pelvis': pelvis_d, 'thigh_l': thigh_l_d, 'calf_l': calf_l_d,
            'thigh_r': thigh_r_d, 'calf_r': calf_r_d, 'hand_l': hand_l_d, 'hand_r': hand_r_d,
        },
    }


def cmd_pose_check(args):
    """空棚 4 视角姿态验尸（正 / 右侧 / 45° / 顶视）+ 自动骨骼/贴地体检。"""
    spec_path = args.get('spec')
    out_dir = args.get('out')
    if not spec_path or not out_dir:
        fail('pose-check 需要 --spec <json> 和 --out <dir>')
    os.makedirs(out_dir, exist_ok=True)
    payload = load_json(spec_path)
    actor_name = str(payload.get('actor') or 'POSE_ACTOR')
    actor_spec = dict(payload.get('actorSpec') or {'template': 'humanoid', 'height': 1.75, 'build': 'average', 'color': 'blue'})
    member = dict(payload.get('member') or {'actor': actor_name, 'pose': 'custom'})
    pose_name = member.get('pose') or 'custom'

    scene = bpy.context.scene
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    setup_render(scene)
    scene.render.resolution_x = 640
    scene.render.resolution_y = 480
    col_stage = bpy.data.collections.new('Studio')
    col_cast = bpy.data.collections.new('Cast')
    scene.collection.children.link(col_stage)
    scene.collection.children.link(col_cast)
    ctx = type('PoseCtx', (), {'cast': col_cast, 'stage': col_stage, 'props': col_stage, 'actors': {}, 'objects': {}})()

    # 中性灰地面 + 0.5m 细格参照线（一眼看出是否贴地与前后脚距）
    bpy.ops.mesh.primitive_plane_add(size=8.0, location=(0, 0, 0))
    floor = bpy.context.active_object
    floor.name = 'StudioFloor'
    floor.data.materials.append(_make_solid_mat('wm_studio_floor', (0.36, 0.37, 0.39)))
    grid_mat = _make_solid_mat('wm_studio_grid', (0.24, 0.25, 0.27))
    for i in range(-4, 5):
        p = i * 0.5
        for sx, sy, lx, ly in ((4.0, 0.012, 0.0, p), (0.012, 4.0, p, 0.0)):
            bpy.ops.mesh.primitive_plane_add(size=1.0, location=(lx, ly, 0.002))
            line = bpy.context.active_object
            line.scale = (sx, sy, 1.0)
            line.data.materials.append(grid_mat)

    # 三点柔光（让关节折痕与肢体前后关系最清晰）
    for lname, loc, rot, energy in (
        ('KeyLight', (2.6, -2.8, 3.6), (math.radians(48), 0, math.radians(40)), 3.2),
        ('FillLight', (-2.8, -2.0, 2.2), (math.radians(62), 0, math.radians(-50)), 1.4),
        ('RimLight', (0.0, 3.2, 2.8), (math.radians(125), 0, 0), 1.8),
    ):
        ld = bpy.data.lights.new(lname, 'SUN')
        ld.energy = energy
        lo = bpy.data.objects.new(lname, ld)
        lo.location = loc
        lo.rotation_euler = rot
        col_stage.objects.link(lo)

    root, meshes = spawn_rigged_actor(actor_name, 'humanoid', actor_spec, [0, 0, 0], pose_name, 0.0, ctx, 'check', member=member)
    arm = next((o for o in bpy.data.objects if o.type == 'ARMATURE' and o.parent == root), None)
    audit = audit_humanoid_pose(arm, meshes, ground_z=0.0)

    bmin = Vector(audit['bbox']['min'])
    bmax = Vector(audit['bbox']['max'])
    center = (bmin + bmax) * 0.5
    span = max((bmax - bmin).length, 0.9)
    dist = max(2.2, span * 1.65)

    # Anny 人形默认朝向 +X（arm.rotation_euler.z = +90°），因此正面机位在 +X，右侧面在 -Y，左前 3/4 在 (+0.74, +0.68)
    views = [
        ('front', (center.x + dist, center.y, max(center.z, 0.55)), 50),
        ('right', (center.x, center.y - dist, max(center.z, 0.55)), 50),
        ('three_quarter', (center.x + dist * 0.74, center.y + dist * 0.68, max(center.z + 0.25, 0.75)), 45),
        ('top', (center.x + dist * 0.42, center.y, center.z + dist * 0.92), 45),
    ]
    rendered = {}
    for vname, cam_loc, lens in views:
        cd = bpy.data.cameras.new(f'cam_{vname}')
        cd.lens = lens
        co = bpy.data.objects.new(f'cam_{vname}', cd)
        co.location = cam_loc
        direction = center - Vector(cam_loc)
        co.rotation_euler = direction.to_track_quat('-Z', 'Y').to_euler()
        col_stage.objects.link(co)
        out_png = os.path.join(out_dir, f'{vname}.png')
        render_to(scene, out_png, co, 1)
        rendered[vname] = out_png

    report = {
        'ok': audit['ok'],
        'actor': actor_name,
        'pose': pose_name,
        'poseBase': member.get('poseBase'),
        'lowerPose': member.get('lowerPose'),
        'upperPose': member.get('upperPose'),
        'warnings': audit['warnings'],
        'contacts': audit['contacts'],
        'bbox': audit['bbox'],
        'keyBones': audit['keyBones'],
        'views': rendered,
    }
    dump_json(os.path.join(out_dir, 'pose-check.json'), report)
    print('WHITE_MODEL_OK ' + json.dumps(report, ensure_ascii=False))


def main():
    mode, args = parse_args()
    {'build': cmd_build, 'export': cmd_export, 'stage': cmd_stage, 'report': cmd_report, 'pose-check': cmd_pose_check}.get(mode, lambda a: fail(f'未知模式 {mode!r}'))(args)


if __name__ == '__main__':
    main()
