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
import sys

import bmesh
import bpy
from mathutils import Euler, Quaternion, Vector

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
    """人字屋顶：at 是屋檐矩形一角，ridge 为屋脊方向，overhang 为出檐。"""
    x0, y0 = item['at'][0], item['at'][1]
    sx, sy = item['size']
    z, h, ov = float(item.get('z', 0.0)), float(item.get('h', 1.5)), float(item.get('overhang', 0.4))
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


def tree_parts(item, ctx, name, at, h):
    trunk = float(item.get('trunk', 0.16))
    canopy = item.get('canopy', [2.6, 2.6, 3.0])
    parts = []
    if item.get('pine'):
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


BUILDERS = {
    'box': build_box, 'plane': build_plane, 'cyl': build_cyl, 'sphere': build_sphere, 'rock': build_rock,
    'wall': build_wall, 'room': build_room, 'roof': build_roof, 'terrain': build_terrain, 'path': build_path,
    'fence': build_fence, 'tree': build_tree, 'forest': build_forest, 'stairs': build_stairs, 'ramp': build_ramp,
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


def render_to(scene, filepath, camera, frame=1):
    scene.camera = camera
    scene.frame_set(frame)
    scene.render.filepath = filepath
    bpy.ops.render.render(write_still=True)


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
    dump_json(os.path.join(out, 'objects.json'), {
        'schemaVersion': 1, 'sceneId': layout.get('sceneId'), 'stateId': layout.get('stateId'), 'name': layout.get('name', ''),
        'kind': layout.get('kind', 'interior'), 'layoutHash': hashlib.sha1(raw).hexdigest()[:12], 'bounds': bounds,
        'cameras': {'overview': {'at': [round(v, 3) for v in at], 'look': [round(v, 3) for v in look], 'lens': lens}, 'plan': {'ortho': round(span, 3)}},
        'views': views,
        'objects': ctx.objects, 'doors': ctx.doors, 'lights': ctx.lights,
    })
    export_glb(scene, os.path.join(out, 'base.glb'))
    print('WHITE_MODEL_OK ' + json.dumps({'mode': 'build', 'objects': len(ctx.objects), 'doors': len(ctx.doors), 'bounds': bounds}, ensure_ascii=False))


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


# ---------- 分镜摆位 ----------

def mannequin(actor, spec, at, pose, yaw, ctx, suffix):
    """比例替身：头（椭球）+ 躯干 + 四肢，局部 +x 为面朝方向，尺寸随身高 H 等比。
    standing 站（at 为脚下）、sitting 坐（at 为坐面）、lying 仰卧（at 为脚，头朝 yaw）。返回根空物体与其部件。"""
    H = float(spec.get('height', 1.7))
    root = bpy.data.objects.new(f'{actor} {suffix}', None)
    root.empty_display_type = 'PLAIN_AXES'
    root.empty_display_size = 0.3
    root.location = at
    root.rotation_euler = (0.0, 0.0, math.radians(yaw or 0.0))
    ctx.cast.objects.link(root)
    root['wm_actor'] = actor
    mat = material('figure')
    if pose == 'lying':
        head, head_r = (0.915, 0, 0.065), (0.085, 0.07, 0.065)
        torso, limbs = (0.68, 0, 0.065), (0.34, 0.22, 0.13)
        parts = [((0.225, 0.04, 0.035), (0.45, 0.07, 0.07)), ((0.225, -0.04, 0.035), (0.45, 0.07, 0.07)),
                 ((0.68, 0.135, 0.025), (0.33, 0.05, 0.05)), ((0.68, -0.135, 0.025), (0.33, 0.05, 0.05))]
    elif pose == 'sitting':
        head, head_r = (0, 0, 0.485), (0.065, 0.07, 0.085)
        torso, limbs = (0, 0, 0.23), (0.13, 0.22, 0.34)
        parts = [((0.125, 0.04, 0.035), (0.25, 0.07, 0.07)), ((0.125, -0.04, 0.035), (0.25, 0.07, 0.07)),
                 ((0.22, 0.04, -0.22), (0.07, 0.07, 0.44)), ((0.22, -0.04, -0.22), (0.07, 0.07, 0.44)),
                 ((0, 0.135, 0.25), (0.05, 0.05, 0.25)), ((0, -0.135, 0.25), (0.05, 0.05, 0.25))]
    else:
        head, head_r = (0, 0, 0.915), (0.065, 0.07, 0.085)
        torso, limbs = (0, 0, 0.68), (0.13, 0.22, 0.34)
        parts = [((0, 0.04, 0.225), (0.07, 0.07, 0.45)), ((0, -0.04, 0.225), (0.07, 0.07, 0.45)),
                 ((0, 0.135, 0.665), (0.05, 0.05, 0.33)), ((0, -0.135, 0.665), (0.05, 0.05, 0.33))]
    objs = [ellipsoid(f'{actor} {suffix} head', [c * H for c in head], [r * H for r in head_r], mat, ctx.cast)]
    objs.append(box(f'{actor} {suffix} torso', [c * H for c in torso], [v * H for v in limbs], mat, ctx.cast, anchor='center'))
    for k, (c, s) in enumerate(parts):
        objs.append(box(f'{actor} {suffix} limb {k + 1}', [v * H for v in c], [v * H for v in s], mat, ctx.cast, anchor='center'))
    for ob in objs:
        ob.parent = root
    root['wm_head'] = [c * H for c in head]
    root['wm_torso'] = [c * H for c in torso]
    return root, objs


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


# 景别 → (主体处的画幅高度（米）, 缺省焦距 mm)；size 也可以直接写数字（米）
SHOT_SIZES = {'wide': (3.4, 20.0), 'full': (2.0, 32.0), 'medium': (1.1, 40.0), 'close': (0.7, 50.0), 'insert': (0.45, 50.0)}


def head_of(root):
    return root.matrix_world @ Vector(list(root['wm_head']))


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
    points = {}
    for root, member in roots:
        points[member['actor']] = head_of(root)
    for root, prop in props:
        points[prop['id']] = root.matrix_world @ Vector((0.0, 0.0, float(prop['size'][2]) * (0.5 if prop.get('anchor') == 'center' else 1.0)))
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
    size = frame.get('size', 'medium')
    if isinstance(size, (int, float)) and not isinstance(size, bool):
        frame_h, lens = float(size), float(frame.get('lens', 40.0))
    else:
        if size not in SHOT_SIZES:
            fail(f"{shot['id']}: 未知景别 {size!r}（可用：{', '.join(SHOT_SIZES)}，或直接写画幅高度米数）")
        frame_h, lens = SHOT_SIZES[size]
        lens = float(frame.get('lens', lens))
    height = float(frame.get('height', 1.5 if size == 'wide' else 1.3 if size in ('full', 'medium') else focus.z + 0.2))
    look = Vector(focus)
    if size == 'wide':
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
        behind = points.get(frame['shoulder'])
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
    ignore = {root for root, _ in roots}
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
        owned = ob in ignore or (ob.parent in ignore if ob.parent else False)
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
    targets = [(member['actor'], root, head_of(root)) for root, member in roots]
    targets += [(prop['id'], root, root.matrix_world @ Vector((0.0, 0.0, float(prop['size'][2]) * (0.5 if prop.get('anchor') == 'center' else 1.0)))) for root, prop in props]
    named = (shot.get('frame') or {}).get('subjects')
    for name, root, point in targets:
        blocker = ray_hit(scene, depsgraph, origin, point, {root})
        uv = world_to_camera_view(scene, cam, point)
        in_frame = 0.0 <= uv.x <= 1.0 and 0.0 <= uv.y <= 1.0 and uv.z > 0
        rows.append({'id': name, 'x': round(uv.x, 2), 'y': round(uv.y, 2), 'inFrame': in_frame, 'occludedBy': label_of(blocker)})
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


def stage_cast(shot, cast, actors, start, end, ctx, prefs, marks, index):
    """按 cast 摆替身：move.to / move.yawTo 是镜内终点；appearAt / leaveAt 是入画 / 出画的帧（相对镜首）。"""
    roots = []
    for member in cast:
        actor = member['actor']
        spec = actors.get(actor, {})
        pose = member.get('pose', 'standing')
        if pose not in ('standing', 'sitting', 'lying'):
            fail(f"{shot['id']}: 未知姿势 {pose!r}")
        at = Vector(resolve_point(member['at'], marks, index, f"{shot['id']} {actor} at"))
        root, objs = mannequin(actor, spec, at, pose, member.get('yaw', 0.0), ctx, shot['id'])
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
        roots.append((root, member))
    return roots


def stage_props(shot, props, ctx, prefs, start, end, marks, index):
    """道具占位：默认长方体（at 为底面中心），shape='vehicle'|'suv' 时按 [宽x, 长y, 高z]（+Y 为车头）生成带车厢与四轮的载具代理。"""
    placed = []
    for prop in props:
        root = bpy.data.objects.new(f"{prop['id']} {shot['id']}", None)
        root.empty_display_type = 'PLAIN_AXES'
        root.location = resolve_point(prop['at'], marks, index, f"{shot['id']} {prop['id']} at")
        root.rotation_euler = (0, 0, math.radians(float(prop.get('yaw', 0.0))))
        ctx.props.objects.link(root)
        parts = []
        shape = prop.get('shape')
        if shape in ('vehicle', 'suv'):
            w, l, h = (float(v) for v in prop['size'])
            prop_mat = material(prop.get('mat', 'prop'))
            metal_mat = material('metal')
            wheel_r = 0.22 * h
            wheel_w = 0.14 * w
            chassis = box(f"{prop['id']} {shot['id']} chassis", (0, 0, 0.20 * h), (w, l, 0.48 * h), prop_mat, ctx.props, anchor='bottom')
            cabin = box(f"{prop['id']} {shot['id']} cabin", (0, -0.08 * l, 0.58 * h), (0.86 * w, 0.56 * l, 0.42 * h), prop_mat, ctx.props, anchor='bottom')
            hood = box(f"{prop['id']} {shot['id']} hood", (0, 0.34 * l, 0.56 * h), (0.94 * w, 0.26 * l, 0.12 * h), metal_mat, ctx.props, anchor='bottom')
            parts.extend([chassis, cabin, hood])
            for side, sx in (('L', -0.46 * w), ('R', 0.46 * w)):
                for axle, sy in (('F', 0.30 * l), ('R', -0.30 * l)):
                    wheel = cylinder(f"{prop['id']} {shot['id']} wheel_{side}{axle}", (0, 0, -wheel_w / 2), wheel_r, wheel_w, metal_mat, ctx.props, segments=16)
                    wheel.rotation_euler = (0, math.pi / 2, 0)
                    wheel.location = (sx, sy, wheel_r)
                    parts.append(wheel)
        else:
            parts.append(box(f"{prop['id']} {shot['id']} body", (0, 0, 0), prop['size'], material(prop.get('mat', 'prop')), ctx.props,
                             anchor=prop.get('anchor', 'bottom')))
        for part in parts:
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
            (r0, _), (r1, _) = roots[0], roots[1]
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
        placed = stage_props(shot, props, ctx, prefs, start, end, marks, index)
        opened = stage_set_state(shot, doors, base, scene, start, end, prefs)
        scene.frame_set(start)
        spec = solve_camera(shot, roots, placed, scene, marks, index, default_side)
        at = Vector(resolve_point(spec['at'], marks, index, f"{shot['id']} camera.at"))
        look = Vector(resolve_point(spec['look'], marks, index, f"{shot['id']} camera.look"))
        cam = stage_camera(shot, spec, at, look, start, end, ctx, prefs, marks, index)
        axis = check_axis(shot, cam, roots, start, end, scene)
        scene.frame_set(start)
        bpy.context.view_layer.update()
        rows, issues = check_visibility(shot, cam, roots, placed, scene, bpy.context.evaluated_depsgraph_get())
        report.append({'id': shot['id'], 'frames': frames, 'start': start, 'end': end, 'lens': float(spec.get('lens', 35.0)),
                       'position': [round(v, 3) for v in cam.matrix_world.translation], 'look': [round(v, 3) for v in look], 'at': [round(v, 3) for v in at],
                       'size': (shot.get('frame') or {}).get('size'), 'moving': bool(spec.get('move')),
                       'cast': [m['actor'] for m in cast], 'props': [p['id'] for p in props], 'doors': opened,
                       'subjects': rows, 'issues': issues, **(axis or {})})
    scene.frame_end = cursor - 1
    scene.frame_set(1)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(out, 'staged.blend'))
    for entry in report:
        render_to(scene, os.path.join(out, f"{entry['id']}.png"), bpy.data.objects[entry['id']], entry['start'])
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
    dump_json(os.path.join(out, 'camera-check.json'), {
        'schemaVersion': 2, 'sceneId': base.get('sceneId'), 'stateId': base.get('stateId'), 'baseHash': base.get('layoutHash'), 'fps': FPS,
        'actors': actors, 'marks': marks, 'doors': base.get('doors', {}), 'shots': report, 'warnings': warnings,
    })
    print('WHITE_MODEL_OK ' + json.dumps({'mode': 'stage', 'shots': len(report), 'warnings': warnings}, ensure_ascii=False))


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


def main():
    mode, args = parse_args()
    {'build': cmd_build, 'export': cmd_export, 'stage': cmd_stage, 'report': cmd_report}.get(mode, lambda a: fail(f'未知模式 {mode!r}'))(args)


if __name__ == '__main__':
    main()
