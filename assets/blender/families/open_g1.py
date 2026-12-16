from __future__ import annotations

import math
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Callable, Dict, List, Mapping, Optional, Sequence, Tuple

import bmesh
import bpy
import numpy as np
import numpy.typing as npt

from import_open import RAW, Source, read_sources
from minimac_kit import Model, Spec

Array = npt.NDArray[np.float64]
Faces = npt.NDArray[np.int64]
Mesh = Tuple[Array, Faces]
Pose = Mapping[str, float]
Rig = Dict[str, str]
Point = Tuple[float, float, float]

SOURCE_NAME = "unitree_g1"
LIMIT = 64 * 1024 * 1024
MERGE_M = 1e-6
PARTS = ("body", "arm_l", "arm_r", "thigh_l", "thigh_r", "shin_l", "shin_r", "foot_l", "foot_r")
PIVOT_JOINT = {"thigh": "hip_pitch", "shin": "knee", "foot": "ankle_pitch", "arm": "shoulder_pitch"}
LIMB = {"hip": "thigh", "knee": "shin", "ankle": "foot"}
TARGETS: Dict[str, Dict[str, int]] = {
    "hero": {"body": 40000, "arm": 16000, "thigh": 6000, "shin": 6000, "foot": 4000},
    "room": {"body": 3300, "arm": 1300, "thigh": 700, "shin": 700, "foot": 450},
    "far": {"body": 250, "arm": 90, "thigh": 50, "shin": 50, "foot": 40},
}
FLOOR = {"hero": 60, "room": 16, "far": 8}
FAR_SLACK = 1.3
LOOKS = {"metal": ("#b3b3b3", "paint"), "black": ("#333333", "plastic")}
RUBBER = ("#262626", "rubber")
STAND: Dict[str, float] = {"left_shoulder_roll_joint": .2, "right_shoulder_roll_joint": -.2,
                           "left_elbow_joint": 1.28, "right_elbow_joint": 1.28}
CARRY: Dict[str, float] = {}
LOGO = "logo_link"
FLEET, SHELL, GRAPHITE, LENS = "#2f5fb3", "#e9ece8", "#2b3136", "#101418"
FRONT_LAMP, REAR_LAMP, PAD = "#ffe7a8", "#e3160f", "#1b2329"
TOTE_REAR, TOTE_FRONT, TOTE_Y = .095, .455, .20
TOTE_FLOOR, TOTE_TOP, WALL, RIM = .958, 1.148, .01, .012
CARRIES = ("delivery_carton_small", "delivery_food_bag")
CHEEK_INNER, CHEEK_OUTER, CHEEK_T, CHEEK_LOW, PAD_LOW = .092, .186, .008, .824, .953
RUNNER = (.10, .44)
FEET = ((.10, .145), (.395, .44))
CHEST = ((-.05, -.017, .0755), (-.017, .017, .0785), (.017, .05, .0755))
BACK_X = -.0697
ARM_SWING_DEG_INFERRED = {"unitree_g1": 12., "g1_courier": 0.}
WALK_PACE_INFERRED = .7
RATED_PARCEL_KG_INFERRED = 5.


@dataclass(frozen=True)
class Geom:
    mesh: str
    material: str
    local: Array


Extra = Callable[[Model, Array], None]


@dataclass(frozen=True)
class Variant:
    name: str
    pose: Mapping[str, float]
    hidden: Mapping[str, Tuple[str, ...]]
    body_room: int
    extras: Optional[Extra] = None
    extent: Optional[Tuple[Point, Point]] = None
    carries: Tuple[str, ...] = ()


@dataclass(frozen=True)
class Posture:
    worlds: Dict[str, Array]
    lift: Array


@dataclass(frozen=True)
class Link:
    name: str
    parent: Optional[str]
    offset: Array
    joint: Optional[str]
    axis: Array
    hinge: Array
    geoms: Tuple[Geom, ...]


def numbers(text: Optional[str], default: Sequence[float]) -> Array:
    if text is None:
        return np.array(default, dtype=np.float64)
    values: Array = np.array([float(v) for v in text.split()], dtype=np.float64)
    if len(values) != len(default):
        raise ValueError(f"expected {len(default)} numbers in {text!r}")
    return values


def rotation(axis: Array, angle: float) -> Array:
    x, y, z = axis / np.linalg.norm(axis)
    c, s, t = math.cos(angle), math.sin(angle), 1. - math.cos(angle)
    return np.array([[t * x * x + c, t * x * y - s * z, t * x * z + s * y],
                     [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
                     [t * x * z - s * y, t * y * z + s * x, t * z * z + c]])


def quaternion(quat: Array) -> Array:
    w, x, y, z = quat / np.linalg.norm(quat)
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])


def placed(element: ET.Element) -> Array:
    out = np.eye(4)
    out[:3, :3] = quaternion(numbers(element.get("quat"), (1., 0., 0., 0.)))
    out[:3, 3] = numbers(element.get("pos"), (0., 0., 0.))
    return out


def visual(geom: ET.Element) -> bool:
    return geom.get("class") == "visual" and geom.get("mesh") is not None


def link_of(body: ET.Element, parent: Optional[str]) -> Link:
    joint = body.find("joint")
    hinge = joint is not None and joint.get("type", "hinge") == "hinge"
    geoms = tuple(Geom(str(g.get("mesh")), g.get("material", "metal"), placed(g))
                  for g in body.findall("geom") if visual(g))
    return Link(name=str(body.get("name")), parent=parent, offset=placed(body),
                joint=str(joint.get("name")) if hinge and joint is not None else None,
                axis=numbers(joint.get("axis") if hinge and joint is not None else None, (0., 0., 1.)),
                hinge=numbers(joint.get("pos") if hinge and joint is not None else None, (0., 0., 0.)), geoms=geoms)


def walk(body: ET.Element, parent: Optional[str], out: List[Link]) -> None:
    out.append(link_of(body, parent))
    for child in body.findall("body"):
        walk(child, str(body.get("name")), out)


def mesh_files(root: ET.Element) -> Dict[str, str]:
    found = {}
    for mesh in root.iter("mesh"):
        file = str(mesh.get("file"))
        if Path(file).name != file or not file.lower().endswith(".stl"):
            raise ValueError(f"refusing mesh file {file!r}")
        found[mesh.get("name") or Path(file).stem] = file
    return found


@lru_cache(maxsize=1)
def robot() -> Tuple[Tuple[Link, ...], Dict[str, str]]:
    root = ET.parse(folder() / g1_source().model).getroot()
    world = root.find("worldbody")
    if world is None:
        raise ValueError("g1.xml has no worldbody")
    links: List[Link] = []
    for body in world.findall("body"):
        walk(body, None, links)
    return tuple(links), mesh_files(root)


@lru_cache(maxsize=None)
def g1_source() -> Source:
    found = [s for s in read_sources() if s.name == SOURCE_NAME and s.kind == "mjcf"]
    if not found:
        raise ValueError(f"assets/open_sources.json has no mjcf source {SOURCE_NAME}")
    return found[0]


def folder() -> Path:
    return RAW / g1_source().folder


def record() -> Rig:
    s = g1_source()
    return {"title": s.title, "url": s.url, "licence": s.licence, "copyright": s.copyright,
            "attribution": s.attribution, "kind": "open"}


def available() -> bool:
    return (folder() / g1_source().model).is_file() and (folder() / "assets").is_dir()


def read_stl(path: Path) -> Array:
    size = path.stat().st_size
    if path.is_symlink() or size > LIMIT or size < 84:
        raise ValueError(f"{path.name}: refusing file of {size} bytes")
    raw = path.read_bytes()
    count = int.from_bytes(raw[80:84], "little")
    if 84 + 50 * count != size:
        raise ValueError(f"{path.name}: not a binary STL of {count} triangles")
    layout = np.dtype([("n", "<f4", (3,)), ("v", "<f4", (3, 3)), ("a", "<u2")])
    return np.frombuffer(raw, dtype=layout, count=count, offset=84)["v"].astype(np.float64)


@lru_cache(maxsize=None)
def source(mesh: str) -> Mesh:
    _, files = robot()
    triangles = read_stl(folder() / "assets" / files[mesh]).reshape(-1, 3)
    keys = np.round(triangles / MERGE_M).astype(np.int64)
    _, first, inverse = np.unique(keys, axis=0, return_index=True, return_inverse=True)
    faces = inverse.reshape(-1, 3).astype(np.int64)
    keep = (faces[:, 0] != faces[:, 1]) & (faces[:, 1] != faces[:, 2]) & (faces[:, 0] != faces[:, 2])
    return triangles[first], faces[keep]


def to_object(mesh: Mesh, label: str) -> "bpy.types.Object":
    verts, faces = mesh
    data = bpy.data.meshes.new(label)
    data.from_pydata(verts.tolist(), [], faces.tolist())
    data.validate()
    obj = bpy.data.objects.new(label, data)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def from_object(obj: "bpy.types.Object") -> Mesh:
    evaluated = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    data = evaluated.to_mesh()
    data.calc_loop_triangles()
    verts: Array = np.zeros(len(data.vertices) * 3, dtype=np.float64)
    data.vertices.foreach_get("co", verts)
    faces: Faces = np.zeros(len(data.loop_triangles) * 3, dtype=np.int64)
    data.loop_triangles.foreach_get("vertices", faces)
    evaluated.to_mesh_clear()
    return verts.reshape(-1, 3), faces.reshape(-1, 3)


def drop(obj: "bpy.types.Object") -> None:
    data = obj.data
    bpy.data.objects.remove(obj)
    if isinstance(data, bpy.types.Mesh):
        bpy.data.meshes.remove(data)


def decimate(mesh: Mesh, count: int, label: str) -> Mesh:
    if count >= len(mesh[1]):
        return mesh
    obj = to_object(mesh, label)
    modifier = obj.modifiers.new("decimate", "DECIMATE")
    assert isinstance(modifier, bpy.types.DecimateModifier)
    modifier.ratio = max(.0005, count / len(mesh[1]))
    modifier.use_collapse_triangulate = True
    out = from_object(obj)
    drop(obj)
    return out


def convex(mesh: Mesh) -> Mesh:
    bm = bmesh.new()
    verts = [bm.verts.new(tuple(v)) for v in mesh[0]]
    bmesh.ops.convex_hull(bm, input=verts)
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context="VERTS")
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    bm.verts.index_update()
    points: Array = np.array([tuple(v.co) for v in bm.verts], dtype=np.float64)
    faces: Faces = np.array([[v.index for v in f.verts] for f in bm.faces], dtype=np.int64)
    bm.free()
    return points, faces


@lru_cache(maxsize=None)
def reduced(mesh: str, detail: str, count: int) -> Mesh:
    raw = source(mesh)
    made = decimate(raw, count, f"g1_{detail}_{mesh}")
    if detail != "far" or len(made[1]) <= count * FAR_SLACK:
        return made
    hull = decimate(convex(raw), count, f"g1_hull_{mesh}")
    print(f"FAR {mesh} target={count} decimated={len(made[1])} hull={len(hull[1])}", flush=True)
    return hull


def part_of(link: str) -> str:
    side = "l" if link.startswith("left_") else "r" if link.startswith("right_") else ""
    if not side:
        return "body"
    joint = link.split("_")[1]
    return f"{LIMB.get(joint, 'arm')}_{side}"


def joint_matrix(link: Link, pose: Pose) -> Array:
    out = np.eye(4)
    if link.joint is None:
        return out
    turn = rotation(link.axis, pose.get(link.joint, 0.))
    out[:3, :3] = turn
    out[:3, 3] = link.hinge - turn @ link.hinge
    return out


def worlds(pose: Pose) -> Dict[str, Array]:
    links, _ = robot()
    found: Dict[str, Array] = {}
    for link in links:
        base = found[link.parent] if link.parent else np.eye(4)
        found[link.name] = base @ link.offset @ joint_matrix(link, pose)
    return found


def posed(points: Array, matrix: Array) -> Array:
    moved: Array = points @ matrix[:3, :3].T + matrix[:3, 3]
    return moved


def posture(pose: Pose) -> Posture:
    links, _ = robot()
    placed_at = worlds(pose)
    low = min(float(posed(source(g.mesh)[0], placed_at[link.name] @ g.local)[:, 2].min())
              for link in links for g in link.geoms)
    return Posture(worlds=placed_at, lift=np.array([0., 0., -low]))


def joint_point(at: Posture, link_name: str) -> Array:
    links, _ = robot()
    link = next(item for item in links if item.name == link_name)
    point: Array = posed(link.hinge[None, :], at.worlds[link_name])[0] + at.lift
    return point


def pivot(at: Posture, part: str) -> Array:
    if part == "body":
        left, right = joint_point(at, "left_hip_pitch_link"), joint_point(at, "right_hip_pitch_link")
        return np.array([0., 0., (left[2] + right[2]) / 2])
    limb, side = part.split("_")
    prefix = "left" if side == "l" else "right"
    return joint_point(at, f"{prefix}_{PIVOT_JOINT[limb]}_link")


@lru_cache(maxsize=None)
def weight(mesh: str, detail: str) -> float:
    if detail != "far":
        return float(len(source(mesh)[1]))
    points = source(mesh)[0]
    w, d, h = points.max(axis=0) - points.min(axis=0)
    return float(w * d + d * h + h * w)


def part_weight(part: str, detail: str) -> float:
    links, _ = robot()
    return sum(weight(g.mesh, detail) for link in links if part_of(link.name) == part for g in link.geoms)


def geom_count(variant: Variant, part: str, mesh: str, detail: str) -> int:
    limb = part.split("_")[0]
    target = variant.body_room if detail == "room" and limb == "body" else TARGETS[detail][limb]
    share = weight(mesh, detail) / max(1e-9, part_weight(part, detail))
    return max(FLOOR[detail], int(target * share))


def look_of(geom: Geom) -> Tuple[str, str]:
    if "rubber" in geom.mesh:
        return RUBBER
    return LOOKS.get(geom.material, LOOKS["metal"])


def to_bmesh(points: Array, faces: Faces) -> "bmesh.types.BMesh":
    bm = bmesh.new()
    verts = [bm.verts.new(tuple(p)) for p in points]
    for face in faces:
        corners = [verts[int(i)] for i in face]
        if len(set(corners)) == 3:
            try:
                bm.faces.new(corners)
            except ValueError:
                continue
    return bm


def emit(m: Model, points: Array, faces: Faces, look: Tuple[str, str]) -> None:
    piece = to_bmesh(points, faces)
    if not piece.faces:
        piece.free()
        return
    before = len(m.bm.faces)
    m.merge(piece, look[0], look[1])
    m.bm.faces.ensure_lookup_table()
    for face in m.bm.faces[before:]:
        face.smooth = True


def part_points(variant: Variant, at: Posture, part: str, detail: str) -> List[Tuple[Array, Faces, Tuple[str, str]]]:
    links, _ = robot()
    hidden = variant.hidden.get(detail, ())
    out = []
    for link in links:
        if part_of(link.name) != part:
            continue
        for geom in link.geoms:
            if geom.mesh in hidden:
                continue
            points, faces = reduced(geom.mesh, detail, geom_count(variant, part, geom.mesh, detail))
            out.append((posed(points, at.worlds[link.name] @ geom.local) + at.lift, faces, look_of(geom)))
    return out


def bounds(variant: Variant, at: Posture, parts: Sequence[str], offset: Array) -> Tuple[Array, Array]:
    found = [p - offset for part in parts for p, _, _ in part_points(variant, at, part, "room")]
    if "body" in parts and variant.extent is not None:
        found.append(np.array(variant.extent, dtype=np.float64) - offset)
    every = np.vstack(found)
    return every.min(axis=0), every.max(axis=0)


def builder(variant: Variant, at: Posture, parts: Sequence[str], offset: Array) -> Callable[..., None]:
    def build(m: Model, w: float, d: float, h: float) -> None:
        m.raw = True
        for part in parts:
            for points, faces, look in part_points(variant, at, part, m.detail):
                emit(m, points - offset, faces, look)
            if part == "body" and variant.extras is not None:
                variant.extras(m, offset)
            if len(parts) > 1:
                lo, hi = bounds(variant, at, [part], offset)
                m.solid((float(lo[0]), float(lo[1]), float(lo[2])), (float(hi[0]), float(hi[1]), float(hi[2])))
    return build


def three(point: Array) -> str:
    return ",".join(f"{round(float(v), 4) + 0.:.4f}" for v in (point[0], point[2], -point[1]))


def parent_of(name: str, part: str) -> str:
    if part == "body":
        return name
    limb, side = part.split("_")
    above = {"thigh": "body", "arm": "body", "shin": f"thigh_{side}", "foot": f"shin_{side}"}[limb]
    return f"{name}_{above}"


def size_of(lo: Array, hi: Array) -> Tuple[float, float, float]:
    w, d, h = (round(float(b - a), 4) for a, b in zip(lo, hi))
    return w, d, h


def shifted(point: Point, offset: Array) -> Point:
    return point[0] - float(offset[0]), point[1] - float(offset[1]), point[2] - float(offset[2])


def box(m: Model, lo: Point, hi: Point, offset: Array, colour: str, kind: str, bevel: float = 0.) -> None:
    m.box(shifted(lo, offset), shifted(hi, offset), colour, kind, bevel)


def runners(m: Model, offset: Array) -> None:
    if m.far:
        return
    for side in (-1., 1.):
        for start in (CHEEK_INNER, CHEEK_OUTER):
            near, far = sorted((side * start, side * (start + CHEEK_T)))
            for back, front in FEET:
                box(m, (back, near, CHEEK_LOW), (front, far, TOTE_FLOOR), offset, GRAPHITE, "plastic",
                    m.pick(.003, 0.))
        near, far = sorted((side * (CHEEK_INNER + CHEEK_T), side * CHEEK_OUTER))
        box(m, (RUNNER[0], near, PAD_LOW), (RUNNER[1], far, TOTE_FLOOR), offset, PAD, "rubber")


def tote_walls() -> List[Tuple[Point, Point]]:
    base, top = TOTE_FLOOR + WALL, TOTE_TOP - RIM
    inner = TOTE_Y - WALL
    return [((TOTE_REAR, -TOTE_Y, TOTE_FLOOR), (TOTE_FRONT, TOTE_Y, base)),
            ((TOTE_REAR, -TOTE_Y, base), (TOTE_REAR + WALL, TOTE_Y, top)),
            ((TOTE_FRONT - WALL, -TOTE_Y, base), (TOTE_FRONT, TOTE_Y, top)),
            ((TOTE_REAR + WALL, -TOTE_Y, base), (TOTE_FRONT - WALL, -inner, top)),
            ((TOTE_REAR + WALL, inner, base), (TOTE_FRONT - WALL, TOTE_Y, top))]


def tote_rim() -> List[Tuple[Point, Point]]:
    low, out, lip = TOTE_TOP - RIM, .004, WALL + .002
    return [((TOTE_REAR - out, -TOTE_Y - out, low), (TOTE_REAR + lip, TOTE_Y + out, TOTE_TOP)),
            ((TOTE_FRONT - lip, -TOTE_Y - out, low), (TOTE_FRONT + out, TOTE_Y + out, TOTE_TOP)),
            ((TOTE_REAR + lip, -TOTE_Y - out, low), (TOTE_FRONT - lip, -TOTE_Y + lip, TOTE_TOP)),
            ((TOTE_REAR + lip, TOTE_Y - lip, low), (TOTE_FRONT - lip, TOTE_Y + out, TOTE_TOP))]


def tote_shell(m: Model, offset: Array) -> None:
    if m.far:
        box(m, (TOTE_REAR, -TOTE_Y, TOTE_FLOOR), (TOTE_FRONT, TOTE_Y, TOTE_TOP), offset, FLEET, "plastic")
        return
    bevel = m.pick(.004, 0.)
    for low, high in tote_walls():
        box(m, low, high, offset, FLEET, "plastic", bevel)
    for low, high in tote_rim():
        box(m, low, high, offset, GRAPHITE, "plastic", bevel)
    for side in (-1., 1.):
        outer, inner = side * (TOTE_Y + .003), side * (TOTE_Y - .005)
        box(m, (TOTE_REAR + .02, min(outer, inner), 1.04), (TOTE_FRONT - .02, max(outer, inner), 1.058), offset,
            SHELL, "plastic")


def tote_front(m: Model, offset: Array) -> None:
    box(m, (TOTE_FRONT, -.13, 1.09), (TOTE_FRONT + .006, .13, 1.108), offset, FRONT_LAMP, "lamp")
    if m.far:
        return
    box(m, (TOTE_FRONT, -.03, 1.005), (TOTE_FRONT + .008, .03, 1.03), offset, GRAPHITE, "plastic", m.pick(.002, 0.))
    box(m, (TOTE_FRONT + .008, -.012, 1.011), (TOTE_FRONT + .010, .012, 1.024), offset, LENS, "glass")


def badge(m: Model, offset: Array) -> None:
    if m.far:
        return
    for y0, y1, front in CHEST:
        box(m, (front - .006, y0, 1.047), (front + .002, y1, 1.08), offset, FLEET, "plastic")


def tail_lamps(m: Model, offset: Array) -> None:
    if not m.far:
        box(m, (BACK_X - .01, -.062, 1.05), (BACK_X + .008, .062, 1.068), offset, GRAPHITE, "plastic")
    box(m, (BACK_X - .012, -.056, 1.054), (BACK_X - .01, .056, 1.064), offset, REAR_LAMP, "lamp")


def tote_kit(m: Model, offset: Array) -> None:
    runners(m, offset)
    tote_shell(m, offset)
    tote_front(m, offset)


def courier_kit(m: Model, offset: Array) -> None:
    tote_kit(m, offset)
    badge(m, offset)
    tail_lamps(m, offset)


def inferred(variant: Variant) -> Rig:
    return {"arm_swing_deg_inferred": f"{ARM_SWING_DEG_INFERRED.get(variant.name, 0.):g}",
            "walk_pace_inferred": f"{WALK_PACE_INFERRED:g}"}


def whole_source(variant: Variant, at: Posture) -> Dict[str, str | Tuple[str, ...]]:
    found: Dict[str, str | Tuple[str, ...]] = {**record(), **inferred(variant)}
    if not variant.carries:
        return found
    seat = np.array([(TOTE_REAR + TOTE_FRONT) / 2, 0., TOTE_FLOOR + WALL]) + at.lift
    found.update({"carries": variant.carries, "release": "set_down", "seat": three(seat),
                  "rated_parcel_kg_inferred": f"{RATED_PARCEL_KG_INFERRED:g}"})
    return found


def specs_for(variant: Variant) -> List[Spec]:
    at, origin, name = posture(variant.pose), np.zeros(3), variant.name
    lo, hi = bounds(variant, at, PARTS, origin)
    found = [Spec(name, "robot", "open", size_of(lo, hi), builder(variant, at, PARTS, origin), family="open_g1",
                  variant="whole", dirt=0., far_budget=900, source=whole_source(variant, at))]
    for part in PARTS:
        joint = pivot(at, part)
        plo, phi = bounds(variant, at, [part], joint)
        rig: Rig = {**record(), "part_of": name, "parent": parent_of(name, part), "pivot": three(joint)}
        found.append(Spec(f"{name}_{part}", "dressing", "open", size_of(plo, phi), builder(variant, at, [part], joint),
                          family="open_g1", variant="part", dirt=0., solid=False, source=rig))
    return found


AS_IMPORTED = Variant("unitree_g1", STAND, {"room": (LOGO,), "far": (LOGO,)}, 3300)
TOTE_EXTENT = ((TOTE_REAR - .004, -TOTE_Y - .004, CHEEK_LOW), (TOTE_FRONT + .01, TOTE_Y + .004, TOTE_TOP))
COURIER = Variant("g1_courier", CARRY, {"hero": (LOGO,), "room": (LOGO,), "far": (LOGO,)}, 3000, courier_kit,
                  TOTE_EXTENT, carries=CARRIES)
LIBRARY = (AS_IMPORTED, COURIER)
SPECS = tuple(spec for variant in LIBRARY for spec in specs_for(variant)) if available() else ()
