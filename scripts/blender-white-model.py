import argparse
import math
import os
import sys
import bpy
from mathutils import Euler, Vector


JOINT_NAMES = {
    "root", "pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "head",
    "clavicle_l", "upperarm_l", "lowerarm_l", "hand_l",
    "clavicle_r", "upperarm_r", "lowerarm_r", "hand_r",
    "thigh_l", "calf_l", "foot_l", "ball_l",
    "thigh_r", "calf_r", "foot_r", "ball_r",
}


def parse_args():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Render 3D white-model video frames from anim23 GLB.")
    parser.add_argument("--anim", required=True, help="Path to anim23 .glb file")
    parser.add_argument("--out-frames", required=True, help="Output PNG directory")
    parser.add_argument("--width", type=int, default=480)
    parser.add_argument("--height", type=int, default=480)
    parser.add_argument("--frames", type=int, default=73)
    parser.add_argument("--fps", type=int, default=24)
    parser.add_argument("--camera", choices=["front", "push", "orbit", "low", "side"], default="front")
    parser.add_argument("--scene", choices=["studio", "corridor", "room", "arena"], default="studio")
    return parser.parse_args(argv)


def make_mat(name, color, roughness=0.72):
    mat = bpy.data.materials.new(name=name)
    if hasattr(mat, "use_nodes"):
        try:
            mat.use_nodes = True
        except Exception:
            pass
    if mat.node_tree:
        bsdf = mat.node_tree.nodes.get("Principled BSDF")
        if bsdf:
            bsdf.inputs["Base Color"].default_value = color
            bsdf.inputs["Roughness"].default_value = roughness
    return mat


def iter_action_fcurves(action):
    if action is None:
        return []
    fcurves = getattr(action, "fcurves", None)
    if fcurves is not None:
        return list(fcurves)
    result = []
    for layer in getattr(action, "layers", []):
        for strip in getattr(layer, "strips", []):
            for bag in getattr(strip, "channelbags", []):
                result.extend(list(getattr(bag, "fcurves", [])))
    return result


def ensure_looping_actions(target_frames):
    for action in bpy.data.actions:
        fcurves = iter_action_fcurves(action)
        if not fcurves:
            continue
        f_min, f_max = action.frame_range
        span = max(1.0, f_max - f_min)
        if span + 1 < target_frames:
            for fc in fcurves:
                if not any(m.type == "CYCLES" for m in fc.modifiers):
                    mod = fc.modifiers.new(type="CYCLES")
                    mod.mode_after = "REPEAT"
                    mod.mode_before = "REPEAT"


def create_mesh_parented(name, kind, parent_obj, local_loc, scale, mat, rot_euler=(0, 0, 0), bone_name=None):
    if kind == "sphere":
        bpy.ops.mesh.primitive_uv_sphere_add(segments=20, ring_count=14, radius=1.0, location=(0, 0, 0))
    else:
        bpy.ops.mesh.primitive_cylinder_add(vertices=20, radius=1.0, depth=2.0, location=(0, 0, 0))
    obj = bpy.context.active_object
    obj.name = name
    for poly in obj.data.polygons:
        poly.use_smooth = True
    obj.data.materials.append(mat)
    obj.parent = parent_obj
    if bone_name:
        obj.parent_type = "BONE"
        obj.parent_bone = bone_name
    obj.location = local_loc
    obj.rotation_euler = rot_euler
    obj.scale = scale
    return obj


def estimate_height_from_empties(joints):
    bpy.context.scene.frame_set(1)
    bpy.context.view_layer.update()
    zs = [
        obj.matrix_world.translation.z
        for name, obj in joints.items()
        if name not in ("root", "ik_foot_root", "ik_hand_root")
    ]
    return max(1.1, (max(zs) - min(zs) + 0.22) if zs else 1.7)


def build_mannequin_from_empties(joints, clay_mat, joint_mat):
    h = estimate_height_from_empties(joints)

    def add_seg_between(name, a_name, b_name, radius, with_start_joint=True, with_end_joint=False):
        a = joints.get(a_name)
        b = joints.get(b_name)
        if not a or not b:
            return
        vec = b.location.copy()
        seg_len = vec.length
        if seg_len < 1e-4:
            return
        rot = vec.to_track_quat("Z", "Y").to_euler()
        create_mesh_parented(
            name, "cyl", a, vec * 0.5, (radius, radius, seg_len * 0.5), clay_mat, rot_euler=rot
        )
        if with_start_joint:
            create_mesh_parented(
                f"{name}_j0", "sphere", a, (0, 0, 0), (radius * 1.06, radius * 1.06, radius * 1.06), joint_mat
            )
        if with_end_joint:
            create_mesh_parented(
                f"{name}_j1", "sphere", b, (0, 0, 0), (radius * 1.02, radius * 1.02, radius * 1.02), joint_mat
            )

    def add_joint_blob(name, j_name, scale, mat, offset=(0, 0, 0), orient_to_child=None):
        j = joints.get(j_name)
        if not j:
            return
        rot = (0, 0, 0)
        loc = Vector(offset)
        if orient_to_child and orient_to_child in joints:
            vec = joints[orient_to_child].location
            if vec.length > 1e-4:
                rot = vec.to_track_quat("Z", "Y").to_euler()
                loc = vec * 0.5
        create_mesh_parented(name, "sphere", j, loc, scale, mat, rot_euler=rot)

    # Torso & Pelvis
    add_joint_blob("WM_Pelvis", "pelvis", (0.092 * h, 0.072 * h, 0.076 * h), clay_mat)
    add_joint_blob("WM_Spine01", "spine_01", (0.080 * h, 0.068 * h, 0.075 * h), clay_mat, orient_to_child="spine_02")
    add_joint_blob("WM_Spine02", "spine_02", (0.090 * h, 0.074 * h, 0.085 * h), clay_mat, orient_to_child="spine_03")
    add_joint_blob("WM_Chest", "spine_03", (0.108 * h, 0.082 * h, 0.090 * h), clay_mat, orient_to_child="neck_01")
    add_seg_between("WM_Neck", "neck_01", "head", 0.028 * h, with_start_joint=False, with_end_joint=False)

    # Head sits forward/up along neck->head direction past head origin
    head = joints.get("head")
    if head:
        vec = head.location.copy()
        if vec.length > 1e-4:
            rot = vec.to_track_quat("Z", "Y").to_euler()
            up_offset = vec.normalized() * (0.072 * h)
        else:
            rot = (0, 0, 0)
            up_offset = Vector((0, 0, 0.072 * h))
        create_mesh_parented(
            "WM_Head", "sphere", head, up_offset, (0.064 * h, 0.072 * h, 0.082 * h), clay_mat, rot_euler=rot
        )

    # Clavicles & Arms
    for side in ("l", "r"):
        add_seg_between(f"WM_Clav_{side}", f"clavicle_{side}", f"upperarm_{side}", 0.025 * h, with_start_joint=False)
        add_seg_between(f"WM_UpperArm_{side}", f"upperarm_{side}", f"lowerarm_{side}", 0.029 * h, with_start_joint=True)
        add_seg_between(f"WM_LowerArm_{side}", f"lowerarm_{side}", f"hand_{side}", 0.024 * h, with_start_joint=True, with_end_joint=True)
        hand = joints.get(f"hand_{side}")
        if hand:
            hv = hand.location.copy()
            h_dir = hv.normalized() if hv.length > 1e-4 else Vector((1, 0, 0))
            rot = h_dir.to_track_quat("Z", "Y").to_euler()
            create_mesh_parented(
                f"WM_Hand_{side}", "sphere", hand, h_dir * (0.036 * h),
                (0.024 * h, 0.018 * h, 0.042 * h), clay_mat, rot_euler=rot
            )

    # Legs & Feet
    for side in ("l", "r"):
        add_seg_between(f"WM_Thigh_{side}", f"thigh_{side}", f"calf_{side}", 0.044 * h, with_start_joint=True)
        add_seg_between(f"WM_Calf_{side}", f"calf_{side}", f"foot_{side}", 0.032 * h, with_start_joint=True, with_end_joint=True)
        add_seg_between(f"WM_Foot_{side}", f"foot_{side}", f"ball_{side}", 0.028 * h, with_start_joint=False, with_end_joint=True)

    return h


def build_mannequin_from_armature(arm_obj, clay_mat, joint_mat):
    pose_bones = arm_obj.pose.bones
    bpy.context.scene.frame_set(1)
    bpy.context.view_layer.update()
    zs = [
        (arm_obj.matrix_world @ pb.head).z
        for pb in pose_bones
        if pb.name not in ("root", "ik_foot_root", "ik_hand_root")
    ]
    h = max(1.1, (max(zs) - min(zs) + 0.22) if zs else 1.7)

    def bone_len(name, fallback=0.14):
        pb = pose_bones.get(name)
        return pb.bone.length if pb else fallback * h

    def add_limb_seg(name, bname, r_ratio):
        if bname not in pose_bones:
            return
        blen = max(0.03 * h, bone_len(bname))
        r = r_ratio * h
        create_mesh_parented(
            name, "cyl", arm_obj, (0.0, -blen * 0.5, 0.0), (r, r, blen * 0.50),
            clay_mat, rot_euler=Euler((math.radians(90.0), 0.0, 0.0), "XYZ"), bone_name=bname
        )
        create_mesh_parented(
            f"{name}_joint", "sphere", arm_obj, (0.0, -blen, 0.0),
            (r * 1.06, r * 1.06, r * 1.06), joint_mat, bone_name=bname
        )

    for bname, scale in [
        ("pelvis", (0.092 * h, 0.072 * h, 0.076 * h)),
        ("spine_01", (0.080 * h, 0.068 * h, 0.065 * h)),
        ("spine_02", (0.090 * h, 0.074 * h, 0.070 * h)),
        ("spine_03", (0.108 * h, 0.082 * h, 0.076 * h)),
        ("head", (0.064 * h, 0.078 * h, 0.072 * h)),
    ]:
        if bname in pose_bones:
            bl = bone_len(bname)
            create_mesh_parented(f"WM_{bname}", "sphere", arm_obj, (0.0, -bl * 0.45, 0.0), scale, clay_mat, bone_name=bname)

    for side in ("l", "r"):
        add_limb_seg(f"WM_UpperArm_{side}", f"upperarm_{side}", 0.029)
        add_limb_seg(f"WM_LowerArm_{side}", f"lowerarm_{side}", 0.024)
        add_limb_seg(f"WM_Thigh_{side}", f"thigh_{side}", 0.044)
        add_limb_seg(f"WM_Calf_{side}", f"calf_{side}", 0.032)

    return h


def sample_motion_bounds(total_frames, joints=None, arm_obj=None):
    scene = bpy.context.scene
    sample_frames = sorted({1, total_frames} | {
        max(1, min(total_frames, int(round(1 + (total_frames - 1) * i / 7.0))))
        for i in range(8)
    })
    pts = []
    forward_acc = Vector((0.0, 0.0, 0.0))
    for f in sample_frames:
        scene.frame_set(f)
        bpy.context.view_layer.update()
        if joints is not None:
            for name, obj in joints.items():
                if name in ("root", "ik_foot_root", "ik_hand_root"):
                    continue
                pts.append(obj.matrix_world.translation.copy())
            if f == 1:
                ul = joints.get("upperarm_l")
                ur = joints.get("upperarm_r")
                if ul and ur:
                    l_vec = ul.matrix_world.translation - ur.matrix_world.translation
                    l_vec.z = 0.0
                    if l_vec.length > 1e-4:
                        forward_acc = l_vec.cross(Vector((0.0, 0.0, 1.0)))
                if forward_acc.length < 1e-4:
                    for side in ("l", "r"):
                        fo = joints.get(f"foot_{side}")
                        bo = joints.get(f"ball_{side}")
                        if fo and bo:
                            d = bo.matrix_world.translation - fo.matrix_world.translation
                            d.z = 0.0
                            forward_acc += d
        elif arm_obj is not None:
            mw = arm_obj.matrix_world
            for pb in arm_obj.pose.bones:
                if pb.name in ("root", "ik_foot_root", "ik_hand_root"):
                    continue
                pts.append(mw @ pb.head)
                pts.append(mw @ pb.tail)
            if f == 1:
                ul = arm_obj.pose.bones.get("upperarm_l")
                ur = arm_obj.pose.bones.get("upperarm_r")
                if ul and ur:
                    l_vec = (mw @ ul.head) - (mw @ ur.head)
                    l_vec.z = 0.0
                    if l_vec.length > 1e-4:
                        forward_acc = l_vec.cross(Vector((0.0, 0.0, 1.0)))
                if forward_acc.length < 1e-4:
                    for side in ("l", "r"):
                        fb = arm_obj.pose.bones.get(f"foot_{side}")
                        bb = arm_obj.pose.bones.get(f"ball_{side}")
                        if fb and bb:
                            d = (mw @ bb.head) - (mw @ fb.head)
                            d.z = 0.0
                            forward_acc += d

    xs = [p.x for p in pts]
    ys = [p.y for p in pts]
    zs = [p.z for p in pts]
    min_z = min(zs) - 0.05
    max_z = max(zs) + 0.14
    center = Vector(((min(xs) + max(xs)) * 0.5, (min(ys) + max(ys)) * 0.5, (min_z + max_z) * 0.5))
    height = max(1.0, max_z - min_z)
    if forward_acc.length < 1e-4:
        forward_acc = Vector((0.0, -1.0, 0.0))
    else:
        forward_acc.normalize()
    return center, min_z, height, forward_acc


def add_box(name, loc, scale, mat, rot_euler=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_cube_add(size=1.0, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    obj.rotation_euler = rot_euler
    obj.scale = scale
    obj.data.materials.append(mat)
    return obj


def build_blockout_scene(scene_kind, center, min_z, height, forward_vec, side_vec):
    wall_mat = make_mat("BlockoutWall", (0.42, 0.44, 0.48, 1.0), roughness=0.92)
    accent_mat = make_mat("BlockoutAccent", (0.32, 0.34, 0.38, 1.0), roughness=0.88)
    grid_mat = make_mat("FloorGrid", (0.28, 0.30, 0.34, 1.0), roughness=0.95)

    # Perspective ground grid strips so foot contact & camera parallax stay locked
    yaw = math.atan2(forward_vec.y, forward_vec.x)
    grid_span = max(12.0, height * 8.0)
    step = 0.8 * height
    for idx in range(-4, 5):
        offset = idx * step
        add_box(
            f"Grid_F_{idx}",
            (center.x + side_vec.x * offset, center.y + side_vec.y * offset, min_z + 0.004),
            (grid_span, 0.018 * height, 0.008),
            grid_mat,
            rot_euler=(0.0, 0.0, yaw),
        )
        add_box(
            f"Grid_S_{idx}",
            (center.x + forward_vec.x * offset, center.y + forward_vec.y * offset, min_z + 0.004),
            (0.018 * height, grid_span, 0.008),
            grid_mat,
            rot_euler=(0.0, 0.0, yaw),
        )

    if scene_kind == "corridor":
        half_w = 2.55 * height
        wall_h = 2.3 * height
        corr_len = 9.0 * height
        for side_sign, tag in ((1.0, "L"), (-1.0, "R")):
            w_pos = center + side_vec * (side_sign * half_w)
            w_pos.z = min_z + wall_h * 0.5
            add_box(f"CorrWall_{tag}", w_pos, (corr_len, 0.16 * height, wall_h), wall_mat, (0.0, 0.0, yaw))
        for i in range(-3, 4):
            f_off = i * 1.25 * height
            for side_sign, tag in ((1.0, "L"), (-1.0, "R")):
                p_pos = center + forward_vec * f_off + side_vec * (side_sign * (half_w - 0.16 * height))
                p_pos.z = min_z + wall_h * 0.5
                add_box(f"CorrPillar_{tag}_{i}", p_pos, (0.22 * height, 0.22 * height, wall_h), accent_mat, (0.0, 0.0, yaw))
            beam_pos = center + forward_vec * f_off
            beam_pos.z = min_z + wall_h - 0.10 * height
            add_box(f"CorrBeam_{i}", beam_pos, (0.20 * height, half_w * 2.0, 0.18 * height), accent_mat, (0.0, 0.0, yaw))
    elif scene_kind == "room":
        back_dist = 1.85 * height
        side_dist = 2.70 * height
        wall_h = 2.4 * height
        back_pos = center - forward_vec * back_dist
        back_pos.z = min_z + wall_h * 0.5
        add_box("RoomBackWall", back_pos, (0.18 * height, side_dist * 2.1, wall_h), wall_mat, (0.0, 0.0, yaw))
        for side_sign, tag in ((1.0, "L"), (-1.0, "R")):
            s_pos = center + side_vec * (side_sign * side_dist)
            s_pos.z = min_z + wall_h * 0.5
            add_box(f"RoomSide_{tag}", s_pos, (back_dist * 2.8, 0.18 * height, wall_h), wall_mat, (0.0, 0.0, yaw))
        win_pos = center - forward_vec * (back_dist - 0.11 * height)
        win_pos.z = min_z + 1.35 * height
        add_box("RoomWindowFrame", win_pos, (0.08 * height, 1.15 * height, 0.90 * height), accent_mat, (0.0, 0.0, yaw))
        table_pos = center - forward_vec * (1.15 * height) + side_vec * (1.15 * height)
        table_pos.z = min_z + 0.44 * height
        add_box("RoomTableTop", table_pos, (0.55 * height, 0.90 * height, 0.06 * height), accent_mat, (0.0, 0.0, yaw))
        add_box("RoomTableBase", (table_pos.x, table_pos.y, min_z + 0.22 * height), (0.42 * height, 0.72 * height, 0.42 * height), wall_mat, (0.0, 0.0, yaw))
    elif scene_kind == "arena":
        bpy.ops.mesh.primitive_cylinder_add(vertices=36, radius=1.55 * height, depth=0.14 * height, location=(center.x, center.y, min_z - 0.06 * height))
        plinth = bpy.context.active_object
        plinth.name = "ArenaPlinth"
        plinth.data.materials.append(accent_mat)
        ring_r = 2.85 * height
        for idx in range(6):
            ang = idx * (2.0 * math.pi / 6.0) + 0.35
            px = center.x + math.cos(ang) * ring_r
            py = center.y + math.sin(ang) * ring_r
            add_box(f"ArenaPillar_{idx}", (px, py, min_z + 1.25 * height), (0.34 * height, 0.34 * height, 2.5 * height), wall_mat, (0.0, 0.0, ang))


def setup_stage_and_camera(center, min_z, height, forward_vec, args):
    scene = bpy.context.scene
    floor_mat = make_mat("StudioFloor", (0.56, 0.58, 0.62, 1.0), roughness=0.92)
    bpy.ops.mesh.primitive_plane_add(size=max(12.0, height * 8.0), location=(center.x, center.y, min_z))
    floor = bpy.context.active_object
    floor.name = "StudioFloor"
    floor.data.materials.append(floor_mat)

    world = bpy.data.worlds.new("StudioWorld")
    if hasattr(world, "use_nodes"):
        try:
            world.use_nodes = True
        except Exception:
            pass
    if world.node_tree:
        bg = world.node_tree.nodes.get("Background")
        if bg:
            bg.inputs[0].default_value = (0.36, 0.38, 0.42, 1.0)
            bg.inputs[1].default_value = 0.75
    scene.world = world

    side_vec = Vector((-forward_vec.y, forward_vec.x, 0.0))
    build_blockout_scene(args.scene, center, min_z, height, forward_vec, side_vec)

    light_specs = [
        ("KeyLight", center + forward_vec * (1.8 * height) - side_vec * (1.2 * height) + Vector((0, 0, 1.4 * height)), 280.0 * height, 1.6 * height),
        ("FillLight", center + forward_vec * (1.5 * height) + side_vec * (1.4 * height) + Vector((0, 0, 0.8 * height)), 130.0 * height, 2.0 * height),
        ("RimLight", center - forward_vec * (1.6 * height) + Vector((0, 0, 1.4 * height)), 180.0 * height, 1.4 * height),
    ]
    for name, loc, energy, size in light_specs:
        bpy.ops.object.light_add(type="AREA", location=loc)
        lobj = bpy.context.active_object
        lobj.name = name
        lobj.data.energy = energy
        lobj.data.size = size
        direction = (center - loc).normalized()
        lobj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()

    target = bpy.data.objects.new("CamTarget", None)
    bpy.context.collection.objects.link(target)
    target.location = (center.x, center.y, center.z + 0.02 * height)

    bpy.ops.object.camera_add(location=center + forward_vec * (2.0 * height))
    cam = bpy.context.active_object
    cam.data.lens = 45.0
    if args.height > args.width:
        dist_base = height * 1.95
    elif args.width > args.height:
        dist_base = height * 2.25
    else:
        dist_base = height * 2.05

    cns = cam.constraints.new(type="TRACK_TO")
    cns.target = target
    cns.track_axis = "TRACK_NEGATIVE_Z"
    cns.up_axis = "UP_Y"
    scene.camera = cam

    f1 = 1
    f2 = max(2, args.frames)
    elev = Vector((0.0, 0.0, 0.10 * height))

    if args.camera == "push":
        cam.location = center + forward_vec * (dist_base * 1.12) + elev
        cam.keyframe_insert(data_path="location", frame=f1)
        cam.location = center + forward_vec * (dist_base * 0.84) + elev * 0.6
        cam.keyframe_insert(data_path="location", frame=f2)
    elif args.camera == "orbit":
        steps = 5
        for i in range(steps):
            fr = int(round(f1 + (f2 - f1) * i / (steps - 1)))
            ang = math.radians(-24.0 + 48.0 * i / (steps - 1))
            rot_dir = Vector((
                forward_vec.x * math.cos(ang) - forward_vec.y * math.sin(ang),
                forward_vec.x * math.sin(ang) + forward_vec.y * math.cos(ang),
                0.0,
            ))
            cam.location = center + rot_dir * dist_base + elev
            cam.keyframe_insert(data_path="location", frame=fr)
    elif args.camera == "low":
        target.location = (center.x, center.y, center.z + 0.08 * height)
        low_z = min_z + 0.28 * height
        cam.location = Vector((
            center.x + forward_vec.x * (dist_base * 1.05),
            center.y + forward_vec.y * (dist_base * 1.05),
            low_z,
        ))
        cam.keyframe_insert(data_path="location", frame=f1)
        cam.location = Vector((
            center.x + forward_vec.x * (dist_base * 0.85),
            center.y + forward_vec.y * (dist_base * 0.85),
            low_z + 0.08 * height,
        ))
        cam.keyframe_insert(data_path="location", frame=f2)
    elif args.camera == "side":
        side_dist = min(dist_base, height * 1.85)
        steps = 3
        for i, ang_deg in enumerate((50.0, 65.0, 80.0)):
            fr = int(round(f1 + (f2 - f1) * i / (steps - 1)))
            ang = math.radians(ang_deg)
            rot_dir = Vector((
                forward_vec.x * math.cos(ang) - forward_vec.y * math.sin(ang),
                forward_vec.x * math.sin(ang) + forward_vec.y * math.cos(ang),
                0.0,
            ))
            cam.location = center + rot_dir * side_dist + elev
            cam.keyframe_insert(data_path="location", frame=fr)
    else:
        cam.location = center + forward_vec * dist_base + elev


def main():
    args = parse_args()
    os.makedirs(args.out_frames, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)

    bpy.ops.import_scene.gltf(filepath=os.path.abspath(args.anim))

    for obj in list(bpy.context.scene.objects):
        if obj.type == "MESH":
            obj.hide_render = True
            obj.hide_viewport = True

    ensure_looping_actions(args.frames)

    clay_mat = make_mat("WhiteClay", (0.90, 0.90, 0.90, 1.0), roughness=0.72)
    joint_mat = make_mat("ClayJoint", (0.80, 0.81, 0.83, 1.0), roughness=0.78)

    arm_obj = next((o for o in bpy.context.scene.objects if o.type == "ARMATURE"), None)
    joints = {o.name: o for o in bpy.context.scene.objects if o.type == "EMPTY" and o.name in JOINT_NAMES}

    if arm_obj is not None:
        build_mannequin_from_armature(arm_obj, clay_mat, joint_mat)
        center, min_z, height, forward_vec = sample_motion_bounds(args.frames, arm_obj=arm_obj)
    elif joints:
        build_mannequin_from_empties(joints, clay_mat, joint_mat)
        center, min_z, height, forward_vec = sample_motion_bounds(args.frames, joints=joints)
    else:
        raise RuntimeError(f"No armature or humanoid_23 joint hierarchy found in {args.anim}")

    setup_stage_and_camera(center, min_z, height, forward_vec, args)

    scene = bpy.context.scene
    engines = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items]
    if "BLENDER_EEVEE_NEXT" in engines:
        scene.render.engine = "BLENDER_EEVEE_NEXT"
    elif "BLENDER_EEVEE" in engines:
        scene.render.engine = "BLENDER_EEVEE"
    else:
        scene.render.engine = "BLENDER_WORKBENCH"

    if hasattr(scene, "eevee") and hasattr(scene.eevee, "taa_render_samples"):
        scene.eevee.taa_render_samples = 8

    scene.frame_start = 1
    scene.frame_end = max(1, int(args.frames))
    scene.render.resolution_x = max(64, int(args.width))
    scene.render.resolution_y = max(64, int(args.height))
    scene.render.resolution_percentage = 100
    scene.render.fps = max(1, int(args.fps))
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = os.path.join(os.path.abspath(args.out_frames), "frame_")

    print(f"WM_RENDER_START engine={scene.render.engine} frames={scene.frame_end} res={scene.render.resolution_x}x{scene.render.resolution_y}", flush=True)
    bpy.ops.render.render(animation=True)
    print("WM_RENDER_DONE", flush=True)


if __name__ == "__main__":
    main()
