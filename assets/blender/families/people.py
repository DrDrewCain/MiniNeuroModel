from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Callable, Dict, List, Sequence, Tuple, TypeVar

import bmesh
from mathutils import Matrix, Vector

from families.delivery import bridge, lathe, loft, ring_verts, smoothed
from minimac_kit import Model, Spec, basis

Flat = Tuple[float, float]
Level = Tuple[float, float, float, float]
Strip = Tuple[float, float, float, float]
Size = Tuple[float, float, float]
Ring = Tuple[Level, float]
T = TypeVar("T")

WHITE = "#ffffff"
EYE = "#211b18"
FRAME = "#2a3138"
LENS = "#9fb4c0"
ZIP = "#7d8287"
CORD = "#d8d4cc"
SHIRT = "#c9d6e3"
TIE = "#2b3a5c"
LEATHER = "#4b3527"
CLASP = "#a8a49a"
CANE = "#3b2a1d"
TIP = "#1b1b1b"
TOTE = "#b5683a"
PACK = "#56603f"
POCKET = "#4a5336"
SCARF = "#c99a2e"
TWEED = "#5b5348"
TORSO_CX = .006
HEAD_CX = .014
PARTS = ("body", "arm_l", "arm_r", "thigh_l", "thigh_r", "shin_l", "shin_r", "foot_l", "foot_r")
SHOE = ((-.06, 0.), (.2, 0.), (.218, .025), (.205, .055), (.13, .085), (.04, .105), (-.035, .12), (-.065, .1),
        (-.07, .04))


@dataclass(frozen=True)
class Look:
    skin: str
    hair: str
    legs: str
    shoes: str
    sole: str


@dataclass(frozen=True)
class Build:
    name: str
    height: float
    shoulder: float
    hip: float
    chest: float
    pelvis: float
    depth: float
    limb: float
    spread: float
    sleeve: float
    hem: float
    cuff: float
    belly: float
    look: Look
    hair: Callable[[Model, "Build"], None]
    extras: Tuple[Tuple[str, Callable[[Model, "Build", float], None]], ...] = ()


def unit(b: Build) -> float:
    return b.height / 1.8


def head_unit(b: Build) -> float:
    return .55 + .45 * unit(b)


def corners(m: Model) -> int:
    if m.far:
        return 1
    return 4 if m.hero else 2


def detail(m: Model, hero: int, room: int) -> int:
    return hero if m.hero else room


def limb_seg(m: Model) -> int:
    return 4 if m.far else detail(m, 16, 8)


def tiered(m: Model, profile: Sequence[Flat], keep: Sequence[int]) -> List[Flat]:
    if m.far:
        return [profile[i] for i in keep]
    return list(profile)


def level(z: float, hx: float, hy: float) -> Level:
    return z, hx, hy, .7 * min(hx, hy)


def rows_to_levels(b: Build, rows: Sequence[Tuple[float, float, float]], scale: float) -> List[Level]:
    return [level(f * b.height, x * scale, y * scale) for f, x, y in rows]


def kept(m: Model, levels: List[T], keep: Sequence[int]) -> List[T]:
    if m.far:
        return [levels[i] for i in keep]
    return levels


def smooth_loft(m: Model, levels: Sequence[Level], color: str, part: str, cx: float = 0.) -> None:
    start = len(m.bm.faces)
    loft(m, levels, corners(m), color, part, cx)
    smoothed(m, start)


def ring_loft(m: Model, rings: Sequence[Ring], color: str, part: str) -> None:
    piece = bmesh.new()
    loops = [ring_verts(piece, shape, corners(m), cx, 0.) for shape, cx in rings]
    for low, high in zip(loops, loops[1:]):
        bridge(piece, low, high)
    piece.faces.new(loops[0])
    piece.faces.new(loops[-1])
    start = len(m.bm.faces)
    m.merge(piece, color, part)
    smoothed(m, start)


def edge_x(rings: Sequence[Ring], z: float, facing: float) -> float:
    edges = [(shape[0], cx + facing * shape[1]) for shape, cx in rings]
    for (z0, x0), (z1, x1) in zip(edges, edges[1:]):
        if z0 <= z <= z1:
            return x0 + (x1 - x0) * (z - z0) / (z1 - z0)
    return edges[-1][1] if z > edges[-1][0] else edges[0][1]


def smooth_lathe(m: Model, centre: Vector, axis: Vector, profile: Sequence[Flat], color: str, part: str) -> None:
    lathe(m, (centre.x, centre.y, centre.z), (axis.x, axis.y, axis.z), profile, limb_seg(m), color, part)


def surface_x(levels: Sequence[Level], z: float) -> float:
    for (z0, x0, _, _), (z1, x1, _, _) in zip(levels, levels[1:]):
        if z0 <= z <= z1:
            return x0 + (x1 - x0) * (z - z0) / (z1 - z0)
    return levels[-1][1] if z > levels[-1][0] else levels[0][1]


def ribbon(m: Model, strips: Sequence[Strip], lift: float, color: str, part: str) -> None:
    piece = bmesh.new()
    rings = [[piece.verts.new((x + lift, y0, z)), piece.verts.new((x + lift, y1, z)),
              piece.verts.new((x - .01, y1, z)), piece.verts.new((x - .01, y0, z))] for z, x, y0, y1 in strips]
    for low, high in zip(rings, rings[1:]):
        bridge(piece, low, high)
    piece.faces.new(rings[0])
    piece.faces.new(rings[-1])
    m.merge(piece, color, part)


def hip_joint(b: Build, side: float) -> Vector:
    return Vector((0., side * b.hip, .53 * b.height))


def knee(b: Build, side: float) -> Vector:
    return Vector((0., side * b.hip, .285 * b.height))


def ankle(b: Build, side: float) -> Vector:
    return Vector((0., side * b.hip, .042 * b.height))


def shoulder(b: Build, side: float) -> Vector:
    return Vector((0., side * b.shoulder, .8 * b.height))


def upper_axis(b: Build, side: float) -> Vector:
    a = math.radians(b.spread)
    return Vector((0., side * math.sin(a), -math.cos(a)))


def fore_axis(b: Build, side: float) -> Vector:
    a, f = math.radians(b.spread), math.radians(14.)
    return Vector((math.sin(f), side * math.sin(a) * math.cos(f), -math.cos(a) * math.cos(f))).normalized()


def elbow(b: Build, side: float) -> Vector:
    return shoulder(b, side) + upper_axis(b, side) * (.172 * b.height)


def wrist(b: Build, side: float) -> Vector:
    return elbow(b, side) + fore_axis(b, side) * (.155 * b.height)


def hand_length(b: Build) -> float:
    return .105 * b.height


def palm(b: Build, side: float) -> Vector:
    return wrist(b, side) + fore_axis(b, side) * (.48 * hand_length(b))


def hand_turn(b: Build, side: float) -> Matrix:
    fore = fore_axis(b, side)
    return basis(fore.cross(Vector((0., 1., 0.))), fore)


def bulged(b: Build, rows: Sequence[Tuple[float, float, float, float]]) -> List[Ring]:
    s = unit(b)
    return [(level(f * b.height, (x * b.depth + .5 * bulge * b.belly) * s, y * s), (TORSO_CX + .5 * bulge * b.belly) * s)
            for f, x, y, bulge in rows]


def thigh_radius(b: Build) -> float:
    return .074 * unit(b) * b.limb


def hip_cover(b: Build) -> float:
    return (b.hip + thigh_radius(b) + .006) / unit(b)


def torso_rings(b: Build) -> List[Ring]:
    cover = hip_cover(b)
    return bulged(b, ((b.hem, .112, cover, .3), (.55, .108, cover, .6), (.6, .1, .15 * (b.pelvis + b.chest) / 2, 1.),
                      (.68, .108, .155 * b.chest, .8), (.74, .115, .16 * b.chest, .3),
                      (.78, .108, .162 * b.chest, 0.), (.805, .088, .15 * b.chest, 0.),
                      (.822, .055, .075 * b.chest, 0.)))


def pelvis_rings(b: Build) -> List[Ring]:
    cover, s = hip_cover(b), unit(b)
    return bulged(b, ((.465, .072, .1 * b.pelvis, 0.), (.49, .095, min(.145 * b.pelvis, cover - .008 / s), .3),
                      (.53, .1, cover - .004 / s, .3), (min(b.hem + .04, .54), .096, cover - .012 / s, .3)))


def head_levels(b: Build) -> List[Level]:
    return rows_to_levels(b, ((.862, .04, .035), (.876, .072, .06), (.905, .094, .071), (.935, .1, .077),
                              (.962, .097, .076), (.984, .08, .064), (.997, .045, .038), (1., .02, .018)),
                          head_unit(b))


def face_x(b: Build, f: float) -> float:
    return HEAD_CX * head_unit(b) + surface_x(head_levels(b), f * b.height)


def torso_x(b: Build, f: float) -> float:
    return edge_x(torso_rings(b), f * b.height, 1.)


def back_x(b: Build, f: float) -> float:
    return edge_x(torso_rings(b), f * b.height, -1.)


def neck(m: Model, b: Build) -> None:
    s = head_unit(b)
    m.cylinder((.008 * s, 0., .842 * b.height), "Z", .052 * s, .085 * b.height, b.look.skin, "fabric",
               4 if m.far else detail(m, 16, 8))


def nose(m: Model, b: Build) -> None:
    s, h, f = head_unit(b), b.height, face_x(b, .92)
    points = [(f - .01 * s, .945 * h), (f + .022 * s, .908 * h), (f + .012 * s, .9 * h), (f - .01 * s, .9 * h)]
    m.prism(points, -.013 * s, .013 * s, b.look.skin, "fabric", axis="Y", bevel=m.pick(.004, 0.))


def features(m: Model, b: Build) -> None:
    s, h, f = head_unit(b), b.height, face_x(b, .935)
    for side in (-1., 1.):
        m.sphere((f - .007 * s, side * .033 * s, .935 * h), .009 * s, EYE, "fabric", 8)
        lo, hi = sorted((side * .018 * s, side * .052 * s))
        m.box((f - .012 * s, lo, .952 * h), (f + .001 * s, hi, .958 * h), b.look.hair, "fabric")
        ear_lo, ear_hi = sorted((side * .07 * s, side * .088 * s))
        m.box((HEAD_CX * s - .03 * s, ear_lo, .905 * h), (HEAD_CX * s + .005 * s, ear_hi, .945 * h), b.look.skin,
              "fabric", .006)


def head(m: Model, b: Build) -> None:
    smooth_loft(m, kept(m, head_levels(b), (0, 2, 4, 6)), b.look.skin, "fabric", HEAD_CX * head_unit(b))
    if m.far:
        return
    nose(m, b)
    if m.hero:
        features(m, b)


def hair_cap(m: Model, b: Build) -> None:
    s = head_unit(b)
    cap = rows_to_levels(b, ((.95, .104, .083), (.975, .1, .081), (.993, .075, .064), (1.006, .032, .03)), s)
    smooth_loft(m, kept(m, cap, (0, 3)), b.look.hair, "fabric", (HEAD_CX - .008) * s)


def hair_back(m: Model, b: Build, color: str) -> None:
    if m.far:
        return
    s = head_unit(b)
    back = rows_to_levels(b, ((.888, .05, .07), (.93, .075, .081), (.958, .08, .083)), s)
    smooth_loft(m, back, color, "fabric", (HEAD_CX - .035) * s)


def short_hair(m: Model, b: Build) -> None:
    hair_cap(m, b)
    hair_back(m, b, b.look.hair)


def ponytail(m: Model, b: Build) -> None:
    short_hair(m, b)
    s = head_unit(b)
    profile = [(0., -.01 * s), (.028 * s, 0.), (.034 * s, .04 * s), (.03 * s, .1 * s), (.02 * s, .15 * s),
               (0., .175 * s)]
    root = Vector(((HEAD_CX - .1) * s, 0., .955 * b.height))
    smooth_lathe(m, root, Vector((-.3, 0., -1.)).normalized(), tiered(m, profile, (0, 2, 5)), b.look.hair, "fabric")
    if m.hero:
        m.cylinder((root.x - .004 * s, 0., root.z - .012 * s), Vector((-.3, 0., -1.)), .03 * s, .012 * s, TIP,
                   "fabric", 12)


def long_hair(m: Model, b: Build) -> None:
    short_hair(m, b)
    s = head_unit(b)
    curtain = rows_to_levels(b, ((.79, .03, .07), (.83, .045, .085), (.9, .06, .088), (.95, .07, .088)), s)
    smooth_loft(m, kept(m, curtain, (0, 3)), b.look.hair, "fabric", (HEAD_CX - .06) * s)


def flat_cap(m: Model, b: Build) -> None:
    hair_back(m, b, b.look.hair)
    s, h = head_unit(b), b.height
    cx = (HEAD_CX + .004) * s
    cap = rows_to_levels(b, ((.958, .108, .087), (.985, .106, .085), (1.003, .09, .074), (1.012, .05, .045)), s)
    smooth_loft(m, kept(m, cap, (0, 1, 3)), TWEED, "fabric", cx)
    front = cx + .108 * s
    brim = [(front - .02 * s, .956 * h), (front + .05 * s, .954 * h), (front + .05 * s, .961 * h),
            (front - .02 * s, .975 * h)]
    m.prism(brim, -.078 * s, .078 * s, TWEED, "fabric", axis="Y", bevel=m.pick(.004, 0.))


def body(m: Model, b: Build) -> None:
    ring_loft(m, kept(m, pelvis_rings(b), (0, 2)), b.look.legs, "fabric")
    ring_loft(m, kept(m, torso_rings(b), (0, 1, 2, 4, 6, 7) if b.belly > .02 else (0, 1, 4, 6, 7)), WHITE, "fabric")
    neck(m, b)
    head(m, b)
    b.hair(m, b)


def upper_arm(m: Model, b: Build, side: float) -> None:
    s, rk, length = unit(b), unit(b) * b.limb, .172 * b.height
    profile = [(0., -.055 * s), (.032 * rk, -.05 * s), (.05 * rk, -.028 * s), (.054 * rk, 0.), (.05 * rk, .06 * s),
               (.044 * rk, .14 * s), (.04 * rk, length - .03 * s), (.038 * rk, length),
               (.026 * rk, length + .03 * s), (0., length + .038 * s)]
    smooth_lathe(m, shoulder(b, side), upper_axis(b, side), tiered(m, profile, (0, 3, 7, 9)), WHITE, "fabric")


def forearm(m: Model, b: Build, side: float) -> None:
    s, rk, length = unit(b), unit(b) * b.limb, .155 * b.height
    start, axis = elbow(b, side), fore_axis(b, side)
    flesh = [(0., -.03 * s), (.028 * rk, -.026 * s), (.037 * rk, 0.), (.038 * rk, .05 * s), (.034 * rk, .13 * s),
             (.027 * rk, length - .02 * s), (.025 * rk, length), (0., length + .012 * s)]
    if b.sleeve >= 1.:
        cloth = [(r * 1.1, z) for r, z in flesh]
        smooth_lathe(m, start, axis, tiered(m, cloth, (0, 2, 6, 7)), WHITE, "fabric")
        return
    smooth_lathe(m, start, axis, tiered(m, flesh, (0, 2, 6, 7)), b.look.skin, "fabric")
    end = b.sleeve * length
    cloth = [(0., -.034 * s), (.031 * rk, -.03 * s), (.042 * rk, 0.), (.043 * rk, .05 * s), (.04 * rk, end), (0., end)]
    smooth_lathe(m, start, axis, tiered(m, cloth, (0, 2, 4, 5)), WHITE, "fabric")


def fingers(m: Model, b: Build, side: float) -> None:
    s, length = unit(b), hand_length(b)
    fore, turn = fore_axis(b, side), hand_turn(b, side)
    across = fore.cross(Vector((0., 1., 0.)))
    root = wrist(b, side)
    m.block((.084 * s, .032 * s, .52 * length), Matrix.Translation(root + fore * (.27 * length)) @ turn,
            b.look.skin, "fabric", .008)
    for offset, reach in ((-.03, .4), (-.01, .45), (.01, .44), (.03, .36)):
        centre = root + fore * ((.52 + reach / 2) * length) + across * (offset * s)
        m.block((.018 * s, .024 * s, reach * length), Matrix.Translation(centre) @ turn, b.look.skin, "fabric", .006)
    thumb = root + fore * (.36 * length) + across * (.05 * s) - Vector((0., side * .006 * s, 0.))
    m.block((.02 * s, .024 * s, .3 * length), Matrix.Translation(thumb) @ turn, b.look.skin, "fabric", .006)


def hand(m: Model, b: Build, side: float) -> None:
    if m.hero:
        fingers(m, b, side)
        return
    s = unit(b)
    frame = Matrix.Translation(palm(b, side)) @ hand_turn(b, side)
    m.block((.084 * s, .032 * s, .95 * hand_length(b)), frame, b.look.skin, "fabric", m.pick(.01, .008))


def arm(m: Model, b: Build, side: float) -> None:
    upper_arm(m, b, side)
    forearm(m, b, side)
    hand(m, b, side)


def thigh(m: Model, b: Build, side: float) -> None:
    s, rk, length, top = unit(b), unit(b) * b.limb, .245 * b.height, thigh_radius(b)
    profile = [(0., -top), (.5 * top, -.866 * top), (.866 * top, -.5 * top), (top, 0.), (.078 * rk, .09 * s),
               (.07 * rk, .17 * s), (.056 * rk, .29 * s), (.046 * rk, length - .03 * s), (.044 * rk, length),
               (.03 * rk, length + .03 * s), (0., length + .042 * s)]
    smooth_lathe(m, hip_joint(b, side), Vector((0., 0., -1.)), tiered(m, profile, (0, 3, 8, 10)), b.look.legs,
                 "fabric")


def shoe(m: Model, b: Build, side: float) -> None:
    s, y = unit(b), side * b.hip
    half = .048 * s
    if m.far:
        m.box((-.07 * s, y - half, 0.), (.218 * s, y + half, .12 * s), b.look.shoes, "plastic")
        return
    m.prism([(x * s, z * s) for x, z in SHOE], y - half, y + half, b.look.shoes, "plastic", axis="Y",
            bevel=m.pick(.014, .008))
    m.box((-.072 * s, y - half - .003 * s, 0.), (.212 * s, y + half + .003 * s, .022 * s), b.look.sole, "rubber",
          m.pick(.006, 0.))


def shin(m: Model, b: Build, side: float) -> None:
    s, rk, length = unit(b), unit(b) * b.limb, .24 * b.height
    cuff = b.cuff * s
    profile = [(0., -.04 * s), (.032 * rk, -.035 * s), (.044 * rk, -.015 * s), (.046 * rk, 0.), (.055 * rk, .07 * s),
               (.059 * rk, .13 * s), (.05 * rk, .21 * s), (max(cuff, .038 * rk), length - .08 * s),
               (cuff, length - .02 * s), (cuff, length + .005 * s), (0., length + .005 * s)]
    smooth_lathe(m, knee(b, side), Vector((0., 0., -1.)), tiered(m, profile, (0, 3, 5, 9, 10)), b.look.legs, "fabric")


def shirt_and_tie(m: Model, b: Build, side: float) -> None:
    if m.far:
        return
    s, h = unit(b), b.height
    opening = [(f * h, torso_x(b, f), -w * s, w * s) for f, w in ((.7, .004), (.73, .018), (.76, .032), (.79, .046),
                                                                 (.812, .056))]
    ribbon(m, opening, .003 * s, SHIRT, "fabric")
    tie = [(f * h, torso_x(b, f), -w * s, w * s) for f, w in ((.705, .004), (.715, .02), (.79, .013), (.805, .016))]
    ribbon(m, tie, .007 * s, TIE, "fabric")


def hood(m: Model, b: Build, side: float) -> None:
    if m.far:
        return
    s = unit(b)
    folds = rows_to_levels(b, ((.785, .045, .09), (.83, .06, .105), (.86, .05, .095)), s)
    smooth_loft(m, folds, WHITE, "fabric", (TORSO_CX - .085) * s)
    h = b.height
    for y0, y1 in ((-.036, -.028), (.028, .036)):
        cord = [(f * h, torso_x(b, f), y0 * s, y1 * s) for f in (.72, .76, .79, .81)]
        ribbon(m, cord, .004 * s, CORD, "fabric")


def backpack(m: Model, b: Build, side: float) -> None:
    s, h = unit(b), b.height
    back = back_x(b, .74)
    m.box((back - .15 * s, -.12 * s, .58 * h), (back + .015 * s, .12 * s, .79 * h), PACK, "fabric",
          m.pick(.035, .025))
    if m.far:
        return
    m.box((back - .175 * s, -.09 * s, .6 * h), (back - .14 * s, .09 * s, .68 * h), POCKET, "fabric",
          m.pick(.02, .012))
    for y0, y1 in ((-.07, -.04), (.04, .07)):
        straps = [(f * h, torso_x(b, f), y0 * s, y1 * s) for f in (.64, .7, .76, .8)]
        ribbon(m, straps, .006 * s, POCKET, "fabric")
        m.box((back - .01 * s, y0 * s, .806 * h), (torso_x(b, .8), y1 * s, .818 * h), POCKET, "fabric")


def zip_line(m: Model, b: Build, side: float) -> None:
    if m.far:
        return
    s, h = unit(b), b.height
    line = [(f * h, torso_x(b, f), -.008 * s, .008 * s) for f in (b.hem + .005, .6, .68, .74, .78, .8)]
    ribbon(m, line, .004 * s, ZIP, "metal")


def glasses(m: Model, b: Build, side: float) -> None:
    if not m.hero:
        return
    s, h, f = head_unit(b), b.height, face_x(b, .935)
    for y in (-.033, .033):
        m.box((f - .002 * s, (y - .02) * s, .928 * h), (f + .002 * s, (y + .02) * s, .943 * h), LENS, "glass")
        m.box((f - .004 * s, (y - .023) * s, .943 * h), (f + .004 * s, (y + .023) * s, .947 * h), FRAME, "plastic")
        m.box((f - .004 * s, (y - .023) * s, .925 * h), (f + .004 * s, (y + .023) * s, .927 * h), FRAME, "plastic")
    m.box((f - .002 * s, -.012 * s, .94 * h), (f + .004 * s, .012 * s, .944 * h), FRAME, "plastic")
    for y in (-.078, .072):
        m.box((HEAD_CX * s - .02 * s, y * s, .94 * h), (f, (y + .006) * s, .944 * h), FRAME, "plastic")


def scarf(m: Model, b: Build, side: float) -> None:
    s, h = head_unit(b), b.height
    wrap = rows_to_levels(b, ((.8, .075, .095), (.82, .078, .098), (.845, .066, .082), (.86, .06, .074)), s)
    smooth_loft(m, kept(m, wrap, (0, 3)), SCARF, "fabric", .008 * s)
    if m.far:
        return
    tail = [(f * h, torso_x(b, f), .02 * s, .06 * s) for f in (.66, .72, .78, .81)]
    ribbon(m, tail, .012 * s, SCARF, "fabric")


def briefcase(m: Model, b: Build, side: float) -> None:
    s, grip = unit(b), palm(b, side)
    top = grip.z - .03 * s
    m.box((grip.x - .2 * s, grip.y - .045 * s, top - .3 * s), (grip.x + .2 * s, grip.y + .045 * s, top), LEATHER,
          "plastic", m.pick(.012, .008))
    if m.far:
        return
    m.box((grip.x - .055 * s, grip.y - .008 * s, top - .002), (grip.x + .055 * s, grip.y + .008 * s, top + .03 * s),
          LEATHER, "plastic", m.pick(.006, 0.))
    for dx in (-.13, .13):
        m.box((grip.x + (dx - .015) * s, grip.y - .048 * s, top - .05 * s),
              (grip.x + (dx + .015) * s, grip.y + .048 * s, top - .02 * s), CLASP, "metal")


def cane(m: Model, b: Build, side: float) -> None:
    s, grip = unit(b), palm(b, side)
    foot = Vector((0., grip.y, .015 * s))
    m.rod((grip.x + .01 * s, grip.y, grip.z + .03 * s), foot, .012 * s, CANE, "wood", 4 if m.far else detail(m, 10, 6))
    if m.far:
        return
    m.rod((grip.x - .06 * s, grip.y, grip.z + .03 * s), (grip.x + .03 * s, grip.y, grip.z + .03 * s), .014 * s, CANE,
          "wood", detail(m, 10, 6))
    m.cylinder((foot.x, foot.y, foot.z + .02 * s), "Z", .016 * s, .04 * s, TIP, "rubber", detail(m, 10, 6))


def tote(m: Model, b: Build, side: float) -> None:
    s, grip = unit(b), palm(b, side)
    top = grip.z - .13 * s
    m.box((grip.x - .16 * s, grip.y - .05 * s, top - .3 * s), (grip.x + .16 * s, grip.y + .05 * s, top), TOTE,
          "fabric", m.pick(.02, .012))
    if m.far:
        return
    for dx in (-.08, .08):
        m.rod((grip.x + dx * s, grip.y, top - .005), (grip.x + dx * .2 * s, grip.y, grip.z + .01 * s), .006 * s, TOTE,
              "fabric", detail(m, 6, 4))


def boot(m: Model, b: Build, side: float) -> None:
    s = unit(b)
    m.cylinder((0., side * b.hip, .09 * s), "Z", .047 * s, .1 * s, b.look.shoes, "plastic",
               4 if m.far else detail(m, 16, 8))


def side_of(part: str) -> float:
    if part.endswith("_l"):
        return 1.
    return -1. if part.endswith("_r") else 0.


def pivot(b: Build, part: str) -> Vector:
    side = side_of(part)
    if part.startswith("arm"):
        return shoulder(b, side)
    if part.startswith("thigh"):
        return hip_joint(b, side)
    if part.startswith("shin"):
        return knee(b, side)
    if part.startswith("foot"):
        return ankle(b, side)
    return Vector((0., 0., .53 * b.height))


def limb(m: Model, b: Build, part: str) -> None:
    side = side_of(part)
    if part.startswith("arm"):
        arm(m, b, side)
        return
    if part.startswith("thigh"):
        thigh(m, b, side)
        return
    if part.startswith("shin"):
        shin(m, b, side)
        return
    shoe(m, b, side)


def draw(m: Model, b: Build, part: str) -> None:
    if part == "body":
        body(m, b)
    else:
        limb(m, b, part)
    for owner, extra in b.extras:
        if owner == part:
            extra(m, b, side_of(part))


def whole_builder(b: Build) -> Callable[..., None]:
    def build(m: Model, w: float, d: float, h: float) -> None:
        m.raw = True
        for part in PARTS:
            draw(m, b, part)
    return build


def part_builder(b: Build, part: str) -> Callable[..., None]:
    def build(m: Model, w: float, d: float, h: float) -> None:
        m.raw = True
        draw(m, b, part)
        bmesh.ops.translate(m.bm, vec=-pivot(b, part), verts=list(m.bm.verts))
    return build


def measured(build: Callable[..., None]) -> Size:
    m = Model("room", 0.)
    build(m, 0., 0., 0.)
    points = [v.co for v in m.bm.verts]
    lo = [min(p[i] for p in points) for i in range(3)]
    hi = [max(p[i] for p in points) for i in range(3)]
    m.bm.free()
    return round(hi[0] - lo[0], 4), round(hi[1] - lo[1], 4), round(hi[2] - lo[2], 4)


def three(point: Vector) -> str:
    return ",".join(f"{round(v, 4) + 0.:.4f}" for v in (point.x, point.z, -point.y))


def parent(b: Build, part: str) -> str:
    whole = f"person_{b.name}"
    if part.startswith("shin"):
        return f"{whole}_thigh{part[-2:]}"
    if part.startswith("foot"):
        return f"{whole}_shin{part[-2:]}"
    return whole if part == "body" else f"{whole}_body"


def person_specs(b: Build) -> List[Spec]:
    whole = f"person_{b.name}"
    build = whole_builder(b)
    found = [Spec(whole, "dressing", "field", measured(build), build, family="people", variant="whole", dirt=0.,
                  solid=False)]
    for part in PARTS:
        made = part_builder(b, part)
        rig: Dict[str, str] = {"part_of": whole, "parent": parent(b, part), "pivot": three(pivot(b, part))}
        found.append(Spec(f"{whole}_{part}", "dressing", "field", measured(made), made, family="people",
                          variant="part", dirt=0., solid=False, source=rig))
    return found


BUILDS = (
    Build("commuter", 1.8, shoulder=.205, hip=.088, chest=.95, pelvis=.97, depth=1., limb=1., spread=8., sleeve=1.,
          hem=.5, cuff=.045, belly=0., look=Look("#8a5a3c", "#1f1a17", "#363b44", "#17181a", "#202022"), hair=short_hair,
          extras=(("body", shirt_and_tie), ("arm_r", briefcase))),
    Build("student", 1.68, shoulder=.178, hip=.08, chest=.88, pelvis=.97, depth=.88, limb=.86, spread=6.,
          sleeve=1., hem=.53, cuff=.034, belly=0., look=Look("#e2bb9c", "#6b4a2b", "#3d5a80", "#d6d2c8", "#b8875a"),
          hair=ponytail, extras=(("body", hood), ("body", backpack))),
    Build("elder", 1.74, shoulder=.245, hip=.09, chest=1.2, pelvis=1.14, depth=1.25, limb=1.12, spread=9.,
          sleeve=1., hem=.5, cuff=.05, belly=.09, look=Look("#c99c7e", "#a3a19b", "#8b7b5b", "#4a3424", "#1e1b19"),
          hair=flat_cap, extras=(("body", zip_line), ("body", glasses), ("arm_r", cane))),
    Build("shopper", 1.62, shoulder=.182, hip=.085, chest=.92, pelvis=1.02, depth=.95, limb=.94, spread=7.,
          sleeve=.6, hem=.47, cuff=.034, belly=.008, look=Look("#5e3b28", "#17120f", "#24262c", "#3a2a20", "#141210"),
          hair=long_hair, extras=(("body", scarf), ("arm_l", tote), ("shin_l", boot), ("shin_r", boot))),
)

SPECS = tuple(spec for b in BUILDS for spec in person_specs(b))
