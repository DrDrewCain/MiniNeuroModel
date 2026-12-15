"""Shared geometry kit for the MiniMac model library."""
from __future__ import annotations

import math
import random
from dataclasses import dataclass, field
from typing import Callable, Mapping

import bmesh
from mathutils import Matrix, Vector

TOLERANCE = 1e-4
SONAR_Y, CAMERA_Y, ROBOT_TOP = .42, .32, .72
DIRT = (54, 46, 38)
MAX_STRETCH = 1.15

FAMILIES = ("painted_metal", "bare_metal", "galvanised", "rubber", "plastic", "wood", "cardboard", "concrete", "masonry",
            "fabric", "glass", "emissive", "hazard", "label")
TAGS = ("wall", "column", "rack", "pallet", "crate", "tote_stack", "locker", "bench", "machine", "cabinet", "desk",
        "container", "vehicle", "fence", "barrier", "door_frame")
PARTS: dict[str, dict[str, float | bool | str]] = {
    "paint": dict(roughness=.62, metalness=.1, material="painted_metal"),
    "metal": dict(roughness=.34, metalness=.75, material="bare_metal"),
    "galvanised": dict(roughness=.46, metalness=.7, material="galvanised"),
    "wood": dict(roughness=.84, metalness=0., material="wood"),
    "plastic": dict(roughness=.5, metalness=0., material="plastic"),
    "rubber": dict(roughness=.92, metalness=0., material="rubber"),
    "fabric": dict(roughness=.97, metalness=0., material="fabric"),
    "foliage": dict(roughness=.9, metalness=0., material="fabric"),
    "cardboard": dict(roughness=.9, metalness=0., material="cardboard"),
    "concrete": dict(roughness=.93, metalness=0., material="concrete"),
    "masonry": dict(roughness=.95, metalness=0., material="masonry"),
    "hazard": dict(roughness=.6, metalness=.05, material="hazard"),
    "label": dict(roughness=.7, metalness=0., material="label"),
    "glass": dict(roughness=.08, metalness=.2, material="glass"),
    "clear": dict(roughness=.05, metalness=0., opacity=.32, material="glass"),
    "glow": dict(roughness=.45, metalness=0., emissive=True, material="emissive"),
    "lamp": dict(roughness=.45, metalness=0., emissive=True, material="emissive"),
}
WORN = frozenset(("paint", "metal", "galvanised", "plastic", "wood", "concrete", "masonry", "hazard"))
JITTER = {"wood": .16, "cardboard": .1, "fabric": .08, "concrete": .07, "masonry": .1}

INK, STEEL, BLACK, WHITE = "#172531", "#344655", "#0b141c", "#dde7ed"
GLOW, GOLD, TEAL, AMBER = "#6effd2", "#ffcb52", "#27bba8", "#ffae48"
ORANGE, SLATE, SLATE_DARK, RUBBER = "#f29c38", "#6385a3", "#465e70", "#1b2731"
BRASS, CHROME, SHELL, DARK = "#c8a25a", "#b9c6cd", "#e2eeee", "#30404a"
ZINC, NAIL, BOLT, HAZARD_YELLOW = "#9aa7af", "#4a4e52", "#5b656c", "#e7b416"

Point = tuple[float, float, float]
AXES = {"X": Vector((1., 0., 0.)), "Y": Vector((0., 1., 0.)), "Z": Vector((0., 0., 1.))}


def srgb(color: str) -> tuple[int, int, int]:
    return int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)


def hexcolor(rgb: tuple[float, float, float]) -> str:
    return "#" + "".join(f"{max(0, min(255, round(c))):02x}" for c in rgb)


def shade(color: str, k: float) -> str:
    r, g, b = srgb(color)
    return hexcolor((r * k, g * k, b * k))


def linear(channel: float) -> float:
    c = channel / 255
    return c / 12.92 if c <= .04045 else ((c + .055) / 1.055) ** 2.4


def worn(color: str, part: str, edge: bool, z: float, piece: int, dirt: float) -> tuple[int, int, int]:
    base = srgb(color)
    if PARTS[part].get("emissive") or part in ("glass", "clear"):
        return base
    jitter = 1 + (((piece * 2654435761) >> 7) % 1000 / 1000 - .5) * JITTER.get(part, .09)
    rgb = [c * jitter for c in base]
    if edge and part in WORN:
        rgb = [c + (226 - c) * .17 for c in rgb]
    if dirt > 0 and z < dirt:
        t = (1 - max(z, 0.) / dirt) ** 1.5 * .3
        rgb = [c + (k - c) * t for c, k in zip(rgb, DIRT)]
    return max(0, min(255, round(rgb[0]))), max(0, min(255, round(rgb[1]))), max(0, min(255, round(rgb[2])))


def toward(axis: Vector) -> Matrix:
    return Vector((0., 0., 1.)).rotation_difference(axis.normalized()).to_matrix().to_4x4()


def basis(x: Vector, z: Vector) -> Matrix:
    xn = x.normalized()
    zn = (z - xn * z.dot(xn)).normalized()
    yn = zn.cross(xn)
    return Matrix((xn, yn, zn)).transposed().to_4x4()


@dataclass(frozen=True)
class Side:
    origin: Vector
    u: Vector
    v: Vector
    n: Vector
    half: float

    def at(self, u: float, v: float, depth: float) -> Vector:
        return self.origin + self.u * u + self.v * v - self.n * depth


def box_sides(w: float, d: float, h: float, z0: float = 0.) -> dict[str, Side]:
    return dict(front=Side(Vector((0., -d / 2, z0)), AXES["X"], AXES["Z"], Vector((0., -1., 0.)), w / 2),
                back=Side(Vector((0., d / 2, z0)), -AXES["X"], AXES["Z"], Vector((0., 1., 0.)), w / 2),
                left=Side(Vector((-w / 2, 0., z0)), -AXES["Y"], AXES["Z"], Vector((-1., 0., 0.)), d / 2),
                right=Side(Vector((w / 2, 0., z0)), AXES["Y"], AXES["Z"], Vector((1., 0., 0.)), d / 2),
                top=Side(Vector((0., 0., z0 + h)), AXES["X"], AXES["Y"], Vector((0., 0., 1.)), w / 2))


def sector(r_in: float, r_out: float, a0: float, a1: float, segments: int) -> list[tuple[float, float]]:
    angles = [a0 + (a1 - a0) * i / segments for i in range(segments + 1)]
    outer = [(r_out * math.cos(a), r_out * math.sin(a)) for a in angles]
    inner = [(r_in * math.cos(a), r_in * math.sin(a)) for a in reversed(angles)]
    return outer + inner


def stable(text: str) -> int:
    h = 2166136261
    for ch in text.encode():
        h = ((h ^ ch) * 16777619) & 0xFFFFFFFF
    return h


def spot(co: Vector) -> tuple[float, float, float]:
    return round(co.x, 6), round(co.y, 6), round(co.z, 6)


def face_key(face: bmesh.types.BMFace, rank: dict[bmesh.types.BMVert, int]) -> tuple[int, ...]:
    return tuple(sorted(rank[v] for v in face.verts))


class Model:
    def __init__(self, detail: str, dirt: float, skip: float = 0., seed: int = 0) -> None:
        self.detail = detail
        self.hero = detail == "hero"
        self.far = detail == "far"
        self.dirt = dirt
        self.raw = False
        self.skip = skip
        self.rng = random.Random(seed)
        self.bm = bmesh.new()
        self.piece_layer = self.bm.faces.layers.int.new("piece")
        self.edge_layer = self.bm.faces.layers.int.new("edge")
        self.keys: list[tuple[str, str]] = []
        self.pieces = 0
        self.solids: list[tuple[Point, Point]] = []
        self.occlusion = 0.
        self.maps: dict[str, str] = {}
        self.bake = False
        self.finish: dict[str, str] = {}

    def seg(self, hero: int, room: int) -> int:
        if self.far:
            return max(6, room // 3)
        return hero if self.hero else room

    def pick(self, hero: float, room: float) -> float:
        return hero if self.hero else room

    def slot(self, color: str, part: str) -> int:
        if part not in PARTS or len(color) != 7:
            raise ValueError(f"Unknown part or colour {part} {color}")
        key = (part, color)
        if key not in self.keys:
            self.keys.append(key)
        return self.keys.index(key)

    def merge(self, piece: bmesh.types.BMesh, color: str, part: str,
              edges: list[bmesh.types.BMFace] | None = None,
              alt: dict[bmesh.types.BMFace, tuple[str, str]] | None = None, recalc: bool = True,
              canonical: bool = False) -> None:
        if self.far and self.skip > 0 and piece.verts:
            lo = [min(v.co[i] for v in piece.verts) for i in range(3)]
            hi = [max(v.co[i] for v in piece.verts) for i in range(3)]
            if max(b - a for a, b in zip(lo, hi)) < self.skip:
                piece.free()
                return
        if recalc:
            bmesh.ops.recalc_face_normals(piece, faces=list(piece.faces))
        slot = self.slot(color, part)
        extra = {face: self.slot(*value) for face, value in (alt or {}).items()}
        self.pieces += 1
        edged = set(edges or [])
        source_uv = piece.loops.layers.uv.active
        target_uv = None if source_uv is None else self.bm.loops.layers.uv.get("uv") or self.bm.loops.layers.uv.new("uv")
        order = sorted(piece.verts, key=lambda v: spot(v.co)) if canonical else list(piece.verts)
        rank = {v: i for i, v in enumerate(order)}
        verts = [self.bm.verts.new(v.co) for v in order]
        faces = sorted(piece.faces, key=lambda f: face_key(f, rank)) if canonical else list(piece.faces)
        for face in faces:
            made = self.bm.faces.new([verts[rank[v]] for v in face.verts])
            made.material_index = extra.get(face, slot)
            made.smooth = False
            made[self.piece_layer] = self.pieces
            made[self.edge_layer] = 1 if face in edged else 0
            if source_uv is not None and target_uv is not None:
                for theirs, mine in zip(face.loops, made.loops):
                    mine[target_uv].uv = theirs[source_uv].uv
        piece.free()

    def solid(self, lo: Point, hi: Point) -> None:
        self.solids.append((lo, hi))

    def cube(self, size: Point, bevel: float, segments: int | None) -> tuple[bmesh.types.BMesh, list[bmesh.types.BMFace]]:
        piece = bmesh.new()
        bmesh.ops.create_cube(piece, size=1.)
        bmesh.ops.scale(piece, vec=size, verts=list(piece.verts))
        edges: list[bmesh.types.BMFace] = []
        if bevel > 0 and not self.far:
            count = segments if segments is not None else (self.seg(3 if bevel >= .006 else 2, 1))
            result = bmesh.ops.bevel(piece, geom=list(piece.edges), offset=min(bevel, .45 * min(size)),
                                     offset_type="OFFSET", segments=count, profile=.5, affect="EDGES",
                                     clamp_overlap=True)
            edges = list(result["faces"])
        return piece, edges

    def box(self, lo: Point, hi: Point, color: str, part: str, bevel: float = 0., segments: int | None = None) -> None:
        size = (hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
        if min(size) <= 0:
            raise ValueError(f"Empty box {lo} {hi}")
        piece, edges = self.cube(size, bevel, segments)
        bmesh.ops.translate(piece, vec=[(a + b) / 2 for a, b in zip(lo, hi)], verts=list(piece.verts))
        self.merge(piece, color, part, edges)

    def block(self, size: Point, matrix: Matrix, color: str, part: str, bevel: float = 0.) -> None:
        piece, edges = self.cube(size, bevel, self.seg(2, 1) if bevel >= .004 else 1)
        bmesh.ops.transform(piece, matrix=matrix, verts=list(piece.verts))
        self.merge(piece, color, part, edges)

    def slab(self, lo: Point, hi: Point, color: str, part: str, bevel: float = .004, bow: float = 0.,
             rough: float = 0., dents: int = 0, dent_depth: float = .003, end: str | None = None,
             step: float = .03, inward: Vector | None = None, chips: int = 0) -> None:
        size = Vector([b - a for a, b in zip(lo, hi)])
        if min(size) <= 0:
            raise ValueError(f"Empty slab {lo} {hi}")
        if not self.hero:
            self.box(lo, hi, color, part, bevel)
            return
        thin, wide, long_ = sorted(range(3), key=lambda i: (size[i], i))
        piece = bmesh.new()
        bmesh.ops.create_cube(piece, size=1.)
        bmesh.ops.scale(piece, vec=size, verts=list(piece.verts))
        for axis, pitch in ((long_, step), (wide, step * .85)):
            cuts = min(48, int(size[axis] / pitch))
            if cuts > 0:
                along = [e for e in piece.edges if abs(e.verts[0].co[axis] - e.verts[1].co[axis]) > 1e-7]
                bmesh.ops.subdivide_edges(piece, edges=along, cuts=cuts, use_grid_fill=True)
        piece.normal_update()
        edges: list[bmesh.types.BMFace] = []
        b = min(bevel, .3 * size[thin])
        if b > 0:
            sharp = [e for e in piece.edges if len(e.link_faces) == 2
                     and e.link_faces[0].normal.dot(e.link_faces[1].normal) < .5]
            edges = list(bmesh.ops.bevel(piece, geom=sharp, offset=b, offset_type="OFFSET", segments=2, profile=.5,
                                         affect="EDGES", clamp_overlap=True)["faces"])
        piece.normal_update()
        alt: dict[bmesh.types.BMFace, tuple[str, str]] = {}
        if end is not None:
            ends = [f for f in piece.faces if abs(f.normal[long_]) > .99]
            bmesh.ops.inset_individual(piece, faces=ends, thickness=min(.0025, size[thin] * .18), depth=-.001)
            alt = {f: (end, part) for f in ends}
        center = Vector([(a + c) / 2 for a, c in zip(lo, hi)])
        if inward is None:
            inward = Vector((0., 0., 0.))
            inward[thin] = -1. if (center[thin] > 0 if thin < 2 else True) else 1.
        out = -inward
        limit = size[thin] / 2 - b * 1.05 - 1e-6
        outer = [v for v in piece.verts if v.co.dot(out) >= limit]
        bend = self.rng.uniform(.45, 1.) * bow
        for v in piece.verts:
            t = v.co[long_] / size[long_] + .5
            v.co += inward * bend * math.sin(math.pi * t)
        for v in outer:
            if rough > 0:
                v.co += inward * self.rng.uniform(0., rough)
        span_l, span_w = size[long_] / 2, size[wide] / 2
        for _ in range(dents):
            cl = self.rng.uniform(-span_l * .8, span_l * .8)
            cw = self.rng.uniform(-span_w * .7, span_w * .7)
            radius = self.rng.uniform(.025, .07) * min(1., size[wide] * 4)
            depth = self.rng.uniform(.4, 1.) * dent_depth
            for v in outer:
                dist = math.hypot(v.co[long_] - cl, v.co[wide] - cw)
                if dist < radius:
                    v.co += inward * depth * (1 - (dist / radius) ** 2) ** 2
        rims = list(dict.fromkeys(v for f in edges for v in f.verts))
        for _ in range(chips if rims else 0):
            v = rims[self.rng.randrange(len(rims))]
            v.co += inward * self.rng.uniform(.0005, .0018) - v.co.normalized() * 0.
        bmesh.ops.translate(piece, vec=center, verts=list(piece.verts))
        self.merge(piece, color, part, edges, alt, canonical=True)

    def board(self, lo: Point, hi: Point, color: str, part: str = "wood", bevel: float = .004,
              end: str | None = None, inward: Vector | None = None) -> None:
        self.slab(lo, hi, color, part, bevel, bow=.0022, rough=.0007, dents=self.rng.randrange(0, 3),
                  dent_depth=.0025, end=end if end is not None else shade(color, .72), inward=inward, chips=4)

    def panel(self, lo: Point, hi: Point, color: str, part: str = "paint", bevel: float = .004, dents: int = 2,
              inward: Vector | None = None) -> None:
        self.slab(lo, hi, color, part, bevel, dents=dents, dent_depth=.0035, step=.04, inward=inward)

    def cylinder(self, center: Point | Vector, axis: str | Vector, radius: float, length: float, color: str,
                 part: str, segments: int = 16, bevel: float = 0., top: float | None = None) -> None:
        piece = bmesh.new()
        bmesh.ops.create_cone(piece, cap_ends=True, cap_tris=False, segments=segments, radius1=radius,
                              radius2=radius if top is None else top, depth=length)
        edges: list[bmesh.types.BMFace] = []
        if bevel > 0 and not self.far:
            rims = [e for e in piece.edges if abs(e.verts[0].co.z - e.verts[1].co.z) < 1e-7]
            edges = list(bmesh.ops.bevel(piece, geom=rims, offset=bevel, offset_type="OFFSET",
                                         segments=self.seg(2, 1), profile=.5, affect="EDGES",
                                         clamp_overlap=True)["faces"])
        direction = AXES[axis] if isinstance(axis, str) else axis
        bmesh.ops.transform(piece, matrix=Matrix.Translation(Vector(center)) @ toward(direction),
                            verts=list(piece.verts))
        self.merge(piece, color, part, edges)

    def rod(self, a: Point | Vector, b: Point | Vector, radius: float, color: str, part: str, segments: int = 8) -> None:
        start, end = Vector(a), Vector(b)
        self.cylinder((start + end) / 2, end - start, radius, (end - start).length, color, part, segments)

    def tube(self, points: list[Point] | list[Vector], radius: float, color: str, part: str, segments: int = 8) -> None:
        for a, b in zip(points, points[1:]):
            self.rod(a, b, radius, color, part, segments)
        if self.hero:
            for p in points[1:-1]:
                self.sphere(p, radius, color, part, segments)

    def sphere(self, center: Point | Vector, radius: float, color: str, part: str, segments: int = 12,
               squash: float = 1.) -> None:
        piece = bmesh.new()
        c = Vector(center)
        rings = max(4, segments // 2)
        south = piece.verts.new(c + Vector((0., 0., -radius * squash)))
        north = piece.verts.new(c + Vector((0., 0., radius * squash)))
        bands = []
        for i in range(1, rings):
            lat = -math.pi / 2 + math.pi * i / rings
            bands.append([piece.verts.new(c + Vector((math.cos(lat) * math.cos(2 * math.pi * k / segments) * radius,
                                                      math.cos(lat) * math.sin(2 * math.pi * k / segments) * radius,
                                                      math.sin(lat) * radius * squash))) for k in range(segments)])
        for k in range(segments):
            j = (k + 1) % segments
            piece.faces.new((south, bands[0][j], bands[0][k]))
            piece.faces.new((north, bands[-1][k], bands[-1][j]))
            for low, high in zip(bands, bands[1:]):
                piece.faces.new((low[k], low[j], high[j], high[k]))
        self.merge(piece, color, part)

    def prism(self, points: list[tuple[float, float]], lo: float, hi: float, color: str, part: str,
              axis: str = "Z", bevel: float = 0.) -> None:
        def place(p: tuple[float, float], height: float) -> Point:
            return {"Z": (p[0], p[1], height), "Y": (p[0], height, p[1]), "X": (height, p[0], p[1])}[axis]

        piece = bmesh.new()
        bottom = [piece.verts.new(place(p, lo)) for p in points]
        top = [piece.verts.new(place(p, hi)) for p in points]
        caps = [piece.faces.new(bottom), piece.faces.new(top)]
        for i in range(len(points)):
            j = (i + 1) % len(points)
            piece.faces.new((bottom[i], bottom[j], top[j], top[i]))
        edges: list[bmesh.types.BMFace] = []
        if bevel > 0 and not self.far:
            rims = list(dict.fromkeys(e for cap in caps for e in cap.edges))
            edges = list(bmesh.ops.bevel(piece, geom=rims, offset=bevel, offset_type="OFFSET", segments=self.seg(2, 1),
                                         profile=.5, affect="EDGES", clamp_overlap=True)["faces"])
        self.merge(piece, color, part, edges)

    def ring(self, r_in: float, r_out: float, lo: float, hi: float, color: str, part: str, segments: int,
             center: tuple[float, float] = (0., 0.)) -> None:
        half = max(4, segments // 2)
        for start in (0., math.pi):
            pts = [(center[0] + x, center[1] + y) for x, y in sector(r_in, r_out, start, start + math.pi, half)]
            self.prism(pts, lo, hi, color, part)

    def lumpy(self, lo: Point, hi: Point, color: str, part: str, cuts: int, depth: float, seed: int,
              top: float = .7) -> None:
        size = (hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2])
        piece = bmesh.new()
        bmesh.ops.create_cube(piece, size=1.)
        bmesh.ops.scale(piece, vec=size, verts=list(piece.verts))
        bmesh.ops.translate(piece, vec=[(a + b) / 2 for a, b in zip(lo, hi)], verts=list(piece.verts))
        bmesh.ops.subdivide_edges(piece, edges=list(piece.edges), cuts=cuts, use_grid_fill=True)
        rng = random.Random(seed)
        for v in piece.verts:
            if v.co.z <= lo[2] + 1e-6:
                continue
            push = rng.uniform(.25, 1.) * depth
            for axis in (0, 1):
                if abs(v.co[axis] - lo[axis]) < 1e-6:
                    v.co[axis] += push
                elif abs(v.co[axis] - hi[axis]) < 1e-6:
                    v.co[axis] -= push
            if abs(v.co.z - hi[2]) < 1e-6:
                v.co.z -= push * top
        self.merge(piece, color, part)

    def plate(self, side: Side, u0: float, v0: float, u1: float, v1: float, d0: float, d1: float, color: str,
              part: str, bevel: float = 0.) -> None:
        a, b = side.at(u0, v0, d0), side.at(u1, v1, d1)
        self.box(corner_lo(a, b), corner_hi(a, b), color, part, bevel)

    def side_board(self, side: Side, u0: float, v0: float, u1: float, v1: float, d0: float, d1: float, color: str,
                   part: str = "wood", bevel: float = .004) -> None:
        a, b = side.at(u0, v0, d0), side.at(u1, v1, d1)
        self.board(corner_lo(a, b), corner_hi(a, b), color, part, bevel, inward=-side.n)

    def side_panel(self, side: Side, u0: float, v0: float, u1: float, v1: float, d0: float, d1: float, color: str,
                   part: str = "paint", bevel: float = .004, dents: int = 2) -> None:
        a, b = side.at(u0, v0, d0), side.at(u1, v1, d1)
        self.panel(corner_lo(a, b), corner_hi(a, b), color, part, bevel, dents, inward=-side.n)

    def stud(self, side: Side, u: float, v: float, depth: float, radius: float, length: float, color: str,
             part: str = "metal", segments: int = 6) -> None:
        self.cylinder(side.at(u, v, depth - length / 2), side.n, radius, length, color, part, segments)

    def nail(self, point: Vector, normal: Vector, color: str = NAIL) -> None:
        if not self.hero:
            return
        self.cylinder(point + normal * .0007, normal, .0042, .0014, color, "metal", 8, top=.003)

    def screw(self, point: Vector, normal: Vector, color: str = ZINC) -> None:
        if not self.hero:
            return
        self.cylinder(point + normal * .0009, normal, .0052, .0018, color, "metal", 10, top=.0042)
        frame = Matrix.Translation(point + normal * .0019) @ toward(normal)
        for angle in (0., math.pi / 2):
            self.block((.0072, .0012, .0006), frame @ Matrix.Rotation(angle, 4, "Z"), BLACK, "metal")

    def bolt(self, point: Vector, normal: Vector, color: str = BOLT, size: float = 1.) -> None:
        if self.far:
            return
        if not self.hero:
            self.cylinder(point + normal * .002 * size, normal, .0065 * size, .004 * size, color, "metal", 6)
            return
        self.cylinder(point + normal * .0006 * size, normal, .0095 * size, .0012 * size, ZINC, "metal", 14)
        self.cylinder(point + normal * .0032 * size, normal, .0068 * size, .004 * size, color, "metal", 6,
                      bevel=.0007 * size)
        self.cylinder(point + normal * .0058 * size, normal, .0028 * size, .0012 * size, shade(color, .8), "metal", 8)

    def rivet(self, point: Vector, normal: Vector, color: str = ZINC) -> None:
        if not self.hero:
            return
        self.sphere(point, .0035, color, "metal", 8, squash=.45)

    def staple(self, point: Vector, normal: Vector, along: Vector, color: str = ZINC) -> None:
        if not self.hero:
            return
        self.block((.011, .0011, .0005), Matrix.Translation(point + normal * .00025) @ basis(along, normal), color, "metal")

    def band(self, a: Vector, b: Vector, normal: Vector, width: float, thickness: float, color: str,
             part: str = "metal") -> None:
        length = (b - a).length
        if length <= 1e-6:
            return
        matrix = Matrix.Translation((a + b) / 2 + normal * thickness / 2) @ basis(b - a, normal)
        self.block((length, width, thickness), matrix, color, part)

    def buckle(self, center: Vector, normal: Vector, up: Vector, color: str = ZINC) -> None:
        if self.far:
            return
        frame = Matrix.Translation(center) @ basis(up, normal)
        self.block((.055, .036, .003), frame @ Matrix.Translation((0., 0., .0015)), color, "metal",
                   bevel=self.pick(.001, 0.))
        if self.hero:
            for x in (-.016, .016):
                self.block((.006, .03, .0016), frame @ Matrix.Translation((x, 0., .0038)), shade(color, .78), "metal")
            for k in range(4):
                self.block((.003, .022, .0006), frame @ Matrix.Translation((-.006 + k * .004, 0., .0033)),
                           shade(color, .62), "metal")

    def hinge(self, side: Side, u: float, v0: float, v1: float, depth: float, color: str, knuckles: int = 5,
              radius: float = .0065) -> None:
        if self.far:
            return
        self.plate(side, u - .026, v0, u - .002, v1, depth + .0, depth + .002, color, "metal", self.pick(.0008, 0.))
        self.plate(side, u + .002, v0, u + .026, v1, depth + .0, depth + .002, color, "metal", self.pick(.0008, 0.))
        pitch = (v1 - v0) / knuckles
        for k in range(knuckles):
            a, b = v0 + k * pitch + .0008, v0 + (k + 1) * pitch - .0008
            self.cylinder(side.at(u, (a + b) / 2, depth - radius + .0005), side.v, radius, b - a, color, "metal",
                          self.seg(12, 8))
        if self.hero:
            for v in (v0 - .002, v1 + .002):
                self.cylinder(side.at(u, v, depth - radius + .0005), side.v, radius * .55, .004, shade(color, .7),
                              "metal", 10)
            for k in range(3):
                v = v0 + (v1 - v0) * (k + .5) / 3
                for du in (-.014, .014):
                    self.screw(side.at(u + du, v, depth), side.n)

    def label_plate(self, side: Side, u0: float, v0: float, u1: float, v1: float, depth: float, color: str,
                    ink: str = INK, lines: int = 3, fixings: str = "rivet", seed: int = 0) -> None:
        if self.far:
            return
        self.plate(side, u0, v0, u1, v1, depth, depth + .0015, color, "label", self.pick(.0008, 0.))
        if not self.hero:
            return
        rng = random.Random(seed)
        m = min(u1 - u0, v1 - v0) * .12
        for a0, b0, a1, b1 in ((u0 + m * .5, v0 + m * .5, u1 - m * .5, v0 + m * .8),
                               (u0 + m * .5, v1 - m * .8, u1 - m * .5, v1 - m * .5),
                               (u0 + m * .5, v0 + m * .5, u0 + m * .8, v1 - m * .5),
                               (u1 - m * .8, v0 + m * .5, u1 - m * .5, v1 - m * .5)):
            self.plate(side, a0, b0, a1, b1, depth - .0004, depth, ink, "label")
        pitch = (v1 - v0 - 2.2 * m) / max(1, lines)
        for k in range(lines):
            v = v1 - 1.1 * m - (k + .5) * pitch
            length = (u1 - u0 - 2.6 * m) * rng.uniform(.45, 1.)
            self.plate(side, u0 + 1.3 * m, v - pitch * .18, u0 + 1.3 * m + length, v + pitch * .18, depth - .0004,
                       depth, ink, "label")
        for u, v in ((u0 + m * .45, v0 + m * .45), (u1 - m * .45, v0 + m * .45), (u0 + m * .45, v1 - m * .45),
                     (u1 - m * .45, v1 - m * .45)):
            if fixings == "rivet":
                self.rivet(side.at(u, v, depth - .0015), side.n)
            else:
                self.staple(side.at(u, v, depth - .0015), side.n, side.u)

    def louvres(self, side: Side, u0: float, v0: float, u1: float, v1: float, depth: float, count: int, frame: str,
                blade: str) -> None:
        t = .012
        self.plate(side, u0, v0, u1, v1, depth + .004, depth + .012, RUBBER, "paint")
        for a0, b0, a1, b1 in ((u0, v0, u1, v0 + t), (u0, v1 - t, u1, v1), (u0, v0, u0 + t, v1), (u1 - t, v0, u1, v1)):
            self.plate(side, a0, b0, a1, b1, depth, depth + .008, frame, "metal", self.pick(.001, 0.))
        pitch = (v1 - v0 - 2 * t) / count
        for k in range(count):
            self.slat(side, u0 + t, u1 - t, v0 + t + (k + .5) * pitch, depth + .005, pitch * 1.15, -.6, blade, "metal")

    def slat(self, side: Side, u0: float, u1: float, v: float, depth: float, width: float, tilt: float, color: str,
             part: str) -> None:
        frame = Matrix((side.u, side.v, side.n)).transposed().to_4x4()
        center = side.at((u0 + u1) / 2, v, depth)
        matrix = Matrix.Translation(center) @ frame @ Matrix.Rotation(tilt, 4, "X")
        self.block((u1 - u0, width, .004), matrix, color, part, self.pick(.0012, 0.))

    def face_prism(self, side: Side, points: list[tuple[float, float]], d0: float, d1: float, color: str,
                   part: str) -> None:
        piece = bmesh.new()
        outer = [piece.verts.new(side.at(u, v, d0)) for u, v in points]
        inner = [piece.verts.new(side.at(u, v, d1)) for u, v in points]
        piece.faces.new(outer)
        piece.faces.new(inner)
        for i in range(len(points)):
            j = (i + 1) % len(points)
            piece.faces.new((outer[i], outer[j], inner[j], inner[i]))
        self.merge(piece, color, part)

    def digits(self, side: Side, u: float, v: float, text: str, size: float, depth: float, color: str) -> None:
        segments = {"0": "abcdef", "1": "bc", "2": "abged", "3": "abgcd", "4": "fgbc", "5": "afgcd", "6": "afgedc",
                    "7": "abc", "8": "abcdefg", "9": "abcdfg", "A": "abcefg", "B": "cdefg", "C": "adef", "D": "bcdeg",
                    "E": "adefg", "F": "aefg", "H": "bcefg", "L": "def", "P": "abefg", "U": "bcdef", "-": "g"}
        w, t = size * .55, size * .12
        for i, ch in enumerate(text):
            x = u + i * (w + size * .3)
            bars = {"a": (x, v + size - t, x + w, v + size), "g": (x, v + size / 2 - t / 2, x + w, v + size / 2 + t / 2),
                    "d": (x, v, x + w, v + t), "f": (x, v + size / 2, x + t, v + size),
                    "b": (x + w - t, v + size / 2, x + w, v + size), "e": (x, v, x + t, v + size / 2),
                    "c": (x + w - t, v, x + w, v + size / 2)}
            for key in segments.get(ch, ""):
                a0, b0, a1, b1 = bars[key]
                self.plate(side, a0, b0, a1, b1, depth - .0015, depth, color, "label")

    def arrow(self, side: Side, u: float, v: float, size: float, depth: float, color: str) -> None:
        s = size
        pts = [(u - s * .18, v), (u + s * .18, v), (u + s * .18, v + s * .55), (u + s * .42, v + s * .55), (u, v + s),
               (u - s * .42, v + s * .55), (u - s * .18, v + s * .55)]
        self.face_prism(side, pts, depth - .0012, depth, color, "label")

    def hazard_band(self, side: Side, u0: float, v0: float, u1: float, v1: float, depth: float, stripes: int = 6,
                    a: str = HAZARD_YELLOW, b: str = BLACK) -> None:
        pitch = (u1 - u0) / stripes
        h = v1 - v0
        for k in range(stripes):
            x0 = u0 + k * pitch
            pts = [(x0, v0), (x0 + pitch, v0), (x0 + pitch, v1), (x0, v1)]
            self.face_prism(side, pts, depth - .0012, depth, a if k % 2 == 0 else b, "hazard")
        if self.hero and h > .02:
            self.plate(side, u0, v0, u1, v0 + .002, depth - .0016, depth - .0012, shade(a, .7), "hazard")


def corner_lo(a: Vector, b: Vector) -> Point:
    return min(a.x, b.x), min(a.y, b.y), min(a.z, b.z)


def corner_hi(a: Vector, b: Vector) -> Point:
    return max(a.x, b.x), max(a.y, b.y), max(a.z, b.z)


def pallet(m: Model, w: float, d: float, z0: float = 0., height: float = .144, color: str = "#b98b55",
           block: str = "#9c7140") -> None:
    hw, hd = w / 2, d / 2
    deck_t, bottom_t = .022, .022
    zb1 = z0 + bottom_t
    zt0 = z0 + height - deck_t
    m.box((-hw + .04, -hd + .04, zb1), (hw - .04, hd - .04, zt0), "#2a2119", "wood")
    for y0, y1 in ((-hd, -hd + .1), (-.05, .05), (hd - .1, hd)):
        m.board((-hw + .004, y0, z0), (hw - .004, y1, zb1), color, inward=Vector((0., 0., 1.)))
    for x0, x1 in ((-hw, -hw + .1), (-.05, .05), (hw - .1, hw)):
        for y0, y1 in ((-hd, -hd + .1), (-.05, .05), (hd - .1, hd)):
            m.slab((x0, y0, zb1), (x1, y1, zt0), block, "wood", .004, rough=.0008, end=shade(block, .7))
    boards = 7
    gap = (w - boards * .1) / (boards - 1)
    for k in range(boards):
        x0 = -hw + k * (.1 + gap)
        m.board((x0, -hd, zt0), (x0 + .1, hd, z0 + height), color)
        for y in (-hd + .05, 0., hd - .05):
            for dx in (.03, .07):
                m.nail(Vector((x0 + dx, y, z0 + height)), Vector((0., 0., 1.)))
    if m.hero:
        for x in (-hw + .05, 0., hw - .05):
            for side in (-1, 1):
                m.nail(Vector((x, side * (hd - .0015), zb1 - .011)), Vector((0., side, 0.)))


@dataclass(frozen=True)
class Spec:
    name: str
    category: str
    theme: str
    size: Point
    build: Callable[..., None]
    tag: str | None = None
    family: str = ""
    variant: str = ""
    stretch: tuple[Point, Point] | None = None
    radius: float | None = None
    options: tuple[tuple[str, str | int | float | bool], ...] = ()
    dirt: float = .18
    repeat: dict[str, object] | None = None
    module: dict[str, object] | None = None
    solid: bool = True
    far_budget: int = 600
    notes: tuple[str, ...] = field(default_factory=tuple)
    source: Mapping[str, str | tuple[str, ...]] | None = None

    def scale_range(self) -> tuple[tuple[float, float], tuple[float, float], tuple[float, float]]:
        if self.stretch is not None:
            lo, hi = self.stretch
            return (lo[0], hi[0]), (lo[1], hi[1]), (lo[2], hi[2])
        if self.category in ("obstacle",):
            low, high = 1 / MAX_STRETCH, MAX_STRETCH
            return (low, high), (low, high), (low, high)
        return (1., 1.), (1., 1.), (1., 1.)
