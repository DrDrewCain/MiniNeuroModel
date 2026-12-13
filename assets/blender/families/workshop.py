"""Workshop benches, machines and cabinets."""
from __future__ import annotations

import math
import random

import bmesh
from mathutils import Matrix, Vector

from minimac_kit import (AMBER, BLACK, BOLT, BRASS, CHROME, HAZARD_YELLOW, INK, ORANGE, RUBBER, TEAL, WHITE, ZINC,
                         Model, Point, Side, Spec, basis, box_sides, corner_hi, corner_lo, sector, shade, toward)

X_AXIS, Y_AXIS, Z_AXIS = Vector((1., 0., 0.)), Vector((0., 1., 0.)), Vector((0., 0., 1.))
RED = "#c0392b"
GREEN = "#2f9e5b"
CORE = "#1b252d"
FONT: dict[str, tuple[int, ...]] = {
    "A": (14, 17, 17, 31, 17, 17, 17), "B": (30, 17, 17, 30, 17, 17, 30), "C": (14, 17, 16, 16, 16, 17, 14),
    "D": (28, 18, 17, 17, 17, 18, 28), "E": (31, 16, 16, 30, 16, 16, 31), "F": (31, 16, 16, 30, 16, 16, 16),
    "G": (14, 17, 16, 23, 17, 17, 15), "H": (17, 17, 17, 31, 17, 17, 17), "I": (14, 4, 4, 4, 4, 4, 14),
    "J": (7, 2, 2, 2, 2, 18, 12), "K": (17, 18, 20, 24, 20, 18, 17), "L": (16, 16, 16, 16, 16, 16, 31),
    "M": (17, 27, 21, 21, 17, 17, 17), "N": (17, 17, 25, 21, 19, 17, 17), "O": (14, 17, 17, 17, 17, 17, 14),
    "P": (30, 17, 17, 30, 16, 16, 16), "Q": (14, 17, 17, 17, 21, 18, 13), "R": (30, 17, 17, 30, 20, 18, 17),
    "S": (15, 16, 16, 14, 1, 1, 30), "T": (31, 4, 4, 4, 4, 4, 4), "U": (17, 17, 17, 17, 17, 17, 14),
    "V": (17, 17, 17, 17, 17, 10, 4), "W": (17, 17, 17, 21, 21, 21, 10), "X": (17, 17, 10, 4, 10, 17, 17),
    "Y": (17, 17, 10, 4, 4, 4, 4), "Z": (31, 1, 2, 4, 8, 16, 31), "0": (14, 17, 19, 21, 25, 17, 14),
    "1": (4, 12, 4, 4, 4, 4, 14), "2": (14, 17, 1, 2, 4, 8, 31), "3": (31, 2, 4, 2, 1, 17, 14),
    "4": (2, 6, 10, 18, 31, 2, 2), "5": (31, 16, 30, 1, 1, 17, 14), "6": (6, 8, 16, 30, 17, 17, 14),
    "7": (31, 1, 2, 4, 8, 8, 8), "8": (14, 17, 17, 14, 17, 17, 14), "9": (14, 17, 17, 15, 1, 2, 12),
    "-": (0, 0, 0, 31, 0, 0, 0), "/": (1, 1, 2, 4, 8, 16, 16), ".": (0, 0, 0, 0, 0, 12, 12),
}
BIN_COLORS = ("#3f7f9a", "#e9a04e", "#3f7f9a", "#27bba8", "#e9a04e", "#3f7f9a", "#58707f", "#27bba8")


def face(origin: Point, u: Vector, v: Vector, n: Vector) -> Side:
    return Side(Vector(origin), u, v, n, 1.)


def facing(y: float) -> Side:
    return face((0., y, 0.), X_AXIS, Z_AXIS, -Y_AXIS)


def upward(z: float) -> Side:
    return face((0., 0., z), X_AXIS, Y_AXIS, Z_AXIS)


def text_width(words: str, size: float) -> float:
    return (len(words) * 6 - 1) * size / 7


def lettering(m: Model, side: Side, u: float, v: float, words: str, size: float, depth: float, color: str,
              part: str = "label") -> None:
    if not m.hero:
        return
    px = size / 7
    for i, ch in enumerate(words):
        rows = FONT.get(ch, ())
        x0 = u + i * 6 * px
        for r, bits in enumerate(rows):
            vv = v + size - (r + 1) * px
            c = 0
            while c < 5:
                if not bits >> (4 - c) & 1:
                    c += 1
                    continue
                start = c
                while c < 5 and bits >> (4 - c) & 1:
                    c += 1
                m.plate(side, x0 + start * px, vv, x0 + c * px, vv + px, depth - .001, depth, color, part)


def centred_text(m: Model, side: Side, u: float, v: float, words: str, size: float, depth: float, color: str) -> None:
    lettering(m, side, u - text_width(words, size) / 2, v, words, size, depth, color)


def torus(m: Model, center: Point | Vector, axis: Vector, major: float, minor: float, color: str, part: str,
          ring: int, tube: int) -> None:
    piece = bmesh.new()
    rows = []
    for i in range(ring):
        a = 2 * math.pi * i / ring
        rows.append([piece.verts.new(Vector(((major + minor * math.cos(b)) * math.cos(a),
                                             (major + minor * math.cos(b)) * math.sin(a), minor * math.sin(b))))
                     for b in (2 * math.pi * k / tube for k in range(tube))])
    for i in range(ring):
        j = (i + 1) % ring
        for k in range(tube):
            n = (k + 1) % tube
            piece.faces.new((rows[i][k], rows[j][k], rows[j][n], rows[i][n]))
    bmesh.ops.transform(piece, matrix=Matrix.Translation(Vector(center)) @ toward(axis), verts=list(piece.verts))
    m.merge(piece, color, part)


def ellipsoid(m: Model, center: Point | Vector, radii: Point, color: str, part: str, segments: int) -> None:
    piece = bmesh.new()
    c = Vector(center)
    rings = max(4, segments // 2)
    south = piece.verts.new(c + Vector((0., 0., -radii[2])))
    north = piece.verts.new(c + Vector((0., 0., radii[2])))
    bands = []
    for i in range(1, rings):
        lat = -math.pi / 2 + math.pi * i / rings
        bands.append([piece.verts.new(c + Vector((math.cos(lat) * math.cos(2 * math.pi * k / segments) * radii[0],
                                                  math.cos(lat) * math.sin(2 * math.pi * k / segments) * radii[1],
                                                  math.sin(lat) * radii[2]))) for k in range(segments)])
    for k in range(segments):
        j = (k + 1) % segments
        piece.faces.new((south, bands[0][j], bands[0][k]))
        piece.faces.new((north, bands[-1][k], bands[-1][j]))
        for low, high in zip(bands, bands[1:]):
            piece.faces.new((low[k], low[j], high[j], high[k]))
    m.merge(piece, color, part)


def turn(o: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def hull2d(points: list[tuple[float, float]]) -> list[tuple[float, float]]:
    ordered = sorted(dict.fromkeys(points))
    lower: list[tuple[float, float]] = []
    upper: list[tuple[float, float]] = []
    for p in ordered:
        while len(lower) >= 2 and turn(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    for p in reversed(ordered):
        while len(upper) >= 2 and turn(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    return lower[:-1] + upper[:-1]


def circle(cx: float, cy: float, r: float, count: int) -> list[tuple[float, float]]:
    return [(round(cx + r * math.cos(2 * math.pi * k / count), 6), round(cy + r * math.sin(2 * math.pi * k / count), 6))
            for k in range(count)]


def sheet(m: Model, lo: Point, hi: Point, color: str, part: str = "paint", dents: int = 2) -> None:
    m.slab(lo, hi, color, part, .003, dents=dents, dent_depth=.003, step=.08)


def side_sheet(m: Model, s: Side, u0: float, v0: float, u1: float, v1: float, d0: float, d1: float, color: str,
               part: str = "paint", dents: int = 2) -> None:
    a, b = s.at(u0, v0, d0), s.at(u1, v1, d1)
    m.slab(corner_lo(a, b), corner_hi(a, b), color, part, .003, dents=dents, dent_depth=.003, step=.08, inward=-s.n)


def bar_handle(m: Model, side: Side, u: float, v0: float, v1: float, depth: float, color: str = CHROME,
               reach: float = .03, radius: float = .012) -> None:
    for v in (v0, v1):
        disc_on(m, side, u, v, depth, radius * .9, reach, color, "metal", m.seg(12, 6))
    m.rod(side.at(u, v0 - radius, depth - reach), side.at(u, v1 + radius, depth - reach), radius, color, "metal",
          m.seg(14, 6))


def padlock(m: Model, side: Side, u: float, v: float, depth: float) -> None:
    torus(m, side.at(u, v, depth), side.n, .013, .0032, CHROME, "metal", m.seg(20, 8), m.seg(8, 4))
    m.plate(side, u - .022, v - .068, u + .022, v - .018, depth - .009, depth + .007, BRASS, "metal",
            m.pick(.004, .002))
    if m.hero:
        m.plate(side, u - .023, v - .07, u + .023, v - .064, depth - .0095, depth + .0075, shade(BRASS, .8), "metal",
                .002)
        disc_on(m, side, u, v - .052, depth - .009, .005, .001, BLACK, "metal", 12)
        m.plate(side, u - .0012, v - .062, u + .0012, v - .05, depth - .0101, depth - .009, BLACK, "metal")


def hasp(m: Model, side: Side, u: float, v: float, depth: float, color: str) -> None:
    m.plate(side, u + .008, v - .03, u + .04, v + .03, depth - .003, depth, color, "metal", m.pick(.002, 0.))
    torus(m, side.at(u + .018, v, depth - .004), side.u, .011, .003, color, "metal", m.seg(16, 8), m.seg(8, 4))
    m.plate(side, u - .08, v - .02, u + .03, v + .02, depth - .006, depth - .003, color, "metal", m.pick(.002, 0.))
    m.plate(side, u + .012, v - .011, u + .024, v + .011, depth - .0062, depth - .006, BLACK, "metal")
    m.cylinder(side.at(u - .085, v, depth - .006), side.v, .006, .05, color, "metal", m.seg(12, 6))
    m.plate(side, u - .125, v - .03, u - .088, v + .03, depth - .003, depth, color, "metal", m.pick(.002, 0.))
    if m.hero:
        for du, dv in ((.032, .02), (.032, -.02), (-.11, .018), (-.11, -.018)):
            m.screw(side.at(u + du, v + dv, depth - .003), side.n)


def across(axis: Vector) -> tuple[Vector, Vector]:
    rot = toward(axis).to_3x3()
    return rot @ X_AXIS, rot @ Y_AXIS


def handwheel(m: Model, center: Vector, axis: Vector, radius: float, color: str, spokes: int = 3,
              knob: bool = True) -> None:
    a, b = across(axis)
    torus(m, center, axis, radius, max(.004, radius * .085), color, "metal", m.seg(32, 10), m.seg(8, 4))
    m.cylinder(center, axis, radius * .24, radius * .35, color, "metal", m.seg(18, 8), bevel=m.pick(.002, 0.))
    m.cylinder(center + axis.normalized() * radius * .19, axis, radius * .1, radius * .05, CHROME, "metal",
               m.seg(12, 6))
    for k in range(spokes):
        t = 2 * math.pi * k / spokes + .4
        out = a * math.cos(t) + b * math.sin(t)
        m.rod(center + out * radius * .2, center + out * radius * .96, radius * .055, color, "metal", m.seg(8, 4))
    if not knob:
        return
    grip = center + a * radius * math.cos(.4 + math.pi / spokes) + b * radius * math.sin(.4 + math.pi / spokes)
    m.cylinder(grip + axis.normalized() * radius * .32, axis, radius * .075, radius * .55, BLACK, "plastic",
               m.seg(12, 6), bevel=m.pick(.002, 0.))


def disc_on(m: Model, side: Side, u: float, v: float, depth: float, radius: float, length: float, color: str,
            part: str, segments: int, top: float | None = None) -> None:
    m.cylinder(side.at(u, v, depth - length / 2), side.n, radius, length, color, part, segments, top=top)


def button(m: Model, side: Side, u: float, v: float, depth: float, color: str, part: str = "plastic",
           radius: float = .013) -> None:
    disc_on(m, side, u, v, depth, radius * 1.4, .005, CHROME, "metal", m.seg(16, 8))
    disc_on(m, side, u, v, depth - .005, radius, .007, color, part, m.seg(16, 8))
    if m.hero:
        torus(m, side.at(u, v, depth - .005), side.n, radius * 1.18, .0018, shade(CHROME, .7), "metal", 16, 4)


def estop(m: Model, side: Side, u: float, v: float, depth: float, radius: float = .022) -> None:
    disc_on(m, side, u, v, depth, radius * 1.7, .003, HAZARD_YELLOW, "hazard", m.seg(24, 10))
    disc_on(m, side, u, v, depth - .003, radius * .55, .012, BLACK, "plastic", m.seg(12, 6))
    disc_on(m, side, u, v, depth - .015, radius, .01, RED, "plastic", m.seg(24, 10), top=radius * .82)


def lamp(m: Model, side: Side, u: float, v: float, depth: float, color: str, radius: float = .011) -> None:
    disc_on(m, side, u, v, depth, radius * 1.45, .006, CHROME, "metal", m.seg(16, 8))
    disc_on(m, side, u, v, depth - .006, radius, .006, color, "glow", m.seg(16, 8), top=radius * .8)


def gauge(m: Model, center: Vector, normal: Vector, up: Vector, radius: float) -> None:
    n = normal.normalized()
    m.cylinder(center + n * .008, n, radius, .016, CHROME, "metal", m.seg(24, 10), bevel=m.pick(.002, 0.))
    m.cylinder(center + n * .0162, n, radius * .84, .0008, WHITE, "label", m.seg(24, 10))
    if not m.hero:
        return
    torus(m, center + n * .016, n, radius * .9, radius * .07, CHROME, "metal", 24, 6)
    frame = Matrix.Translation(center + n * .0172) @ basis(up, n)
    for k in range(9):
        t = math.radians(225 - k * 33.75)
        tick = frame @ Matrix.Translation((math.cos(t) * radius * .66, math.sin(t) * radius * .66, 0.))
        m.block((radius * .14, radius * .035, .0006), tick @ Matrix.Rotation(t, 4, "Z"), INK, "label")
    m.block((radius * .3, radius * .12, .0006), frame @ Matrix.Translation((0., -radius * .35, 0.)), RED, "label")
    needle = frame @ Matrix.Rotation(math.radians(140), 4, "Z") @ Matrix.Translation((radius * .3, 0., .0006))
    m.block((radius * .62, radius * .045, .0008), needle, BLACK, "metal")
    m.cylinder(center + n * .018, n, radius * .08, .002, BLACK, "metal", 10)


def label_card(m: Model, side: Side, u0: float, v0: float, u1: float, v1: float, depth: float, words: str) -> None:
    m.plate(side, u0, v0, u1, v1, depth - .0015, depth, ZINC, "metal", m.pick(.0005, 0.))
    m.plate(side, u0 + .003, v0 + .003, u1 - .003, v1 - .003, depth - .002, depth - .0015, WHITE, "label")
    size = min(v1 - v0 - .012, (u1 - u0 - .012) * 7 / max(1, len(words) * 6 - 1))
    centred_text(m, side, (u0 + u1) / 2, (v0 + v1) / 2 - size / 2, words, size, depth - .002, INK)


def d_handle(m: Model, side: Side, u0: float, u1: float, v: float, depth: float, color: str = CHROME,
             reach: float = .024, radius: float = .0055) -> None:
    for u in (u0, u1):
        disc_on(m, side, u, v, depth, radius * 1.15, reach, color, "metal", m.seg(10, 6))
        if m.hero:
            disc_on(m, side, u, v, depth, radius * 2.1, .002, shade(color, .8), "metal", 14)
    m.rod(side.at(u0 - radius, v, depth - reach), side.at(u1 + radius, v, depth - reach), radius, color, "metal",
          m.seg(12, 6))


def screws_around(m: Model, side: Side, u0: float, v0: float, u1: float, v1: float, depth: float,
                  inset: float = .012) -> None:
    for u in (u0 + inset, u1 - inset):
        for v in (v0 + inset, v1 - inset):
            m.screw(side.at(u, v, depth), side.n)


def rivet_line(m: Model, side: Side, u0: float, v0: float, u1: float, v1: float, depth: float, pitch: float) -> None:
    if not m.hero:
        return
    count = max(1, round(math.hypot(u1 - u0, v1 - v0) / pitch))
    for k in range(count + 1):
        t = k / count
        m.rivet(side.at(u0 + (u1 - u0) * t, v0 + (v1 - v0) * t, depth), side.n)


def diamond_sign(m: Model, side: Side, u: float, v: float, size: float, depth: float) -> None:
    half = size / 2
    m.face_prism(side, [(u, v - half), (u + half, v), (u, v + half), (u - half, v)], depth - .0008, depth, RED, "label")
    inner = half * .84
    m.face_prism(side, [(u, v - inner), (u + inner, v), (u, v + inner), (u - inner, v)], depth - .0012, depth - .0008,
                 WHITE, "label")
    s = size * .55
    flame = [(-.2, -.18), (.2, -.18), (.27, .02), (.2, .17), (.22, .36), (.1, .2), (.04, .44), (-.06, .22),
             (-.13, .32), (-.17, .12), (-.27, .0)]
    m.face_prism(side, [(u + x * s, v + y * s) for x, y in flame], depth - .0016, depth - .0012, BLACK, "label")
    m.face_prism(side, [(u - .3 * s, v - .34 * s), (u + .3 * s, v - .34 * s), (u + .3 * s, v - .26 * s),
                        (u - .3 * s, v - .26 * s)], depth - .0016, depth - .0012, BLACK, "label")


def hazard_triangle(m: Model, side: Side, u: float, v: float, size: float, depth: float) -> None:
    tall = size * .87
    m.face_prism(side, [(u - size / 2, v), (u + size / 2, v), (u, v + tall)], depth - .0008, depth, BLACK, "label")
    k = .78
    m.face_prism(side, [(u - size / 2 * k, v + size * .07), (u + size / 2 * k, v + size * .07),
                        (u, v + size * .07 + tall * k)], depth - .0012, depth - .0008, HAZARD_YELLOW, "hazard")


def warning_sign(m: Model, side: Side, u: float, v: float, size: float, depth: float) -> None:
    hazard_triangle(m, side, u, v, size, depth)
    m.plate(side, u - size * .035, v + size * .3, u + size * .035, v + size * .62, depth - .0016, depth - .0012, BLACK,
            "label")
    m.plate(side, u - size * .035, v + size * .17, u + size * .035, v + size * .24, depth - .0016, depth - .0012, BLACK,
            "label")


def levelling_foot(m: Model, x: float, y: float, top: float) -> None:
    m.cylinder((x, y, .006), "Z", .032, .012, RUBBER, "rubber", m.seg(20, 8), bevel=m.pick(.002, 0.))
    m.cylinder((x, y, .0145), "Z", .029, .005, ZINC, "metal", m.seg(20, 8), bevel=m.pick(.001, 0.))
    m.cylinder((x, y, (.017 + top) / 2), "Z", .008, top - .017, ZINC, "metal", m.seg(10, 6))
    m.cylinder((x, y, top - .012), "Z", .015, .01, BOLT, "metal", 6, bevel=m.pick(.001, 0.))
    if m.hero:
        for k in range(int((top - .03) / .004)):
            torus(m, (x, y, .022 + k * .004), Z_AXIS, .008, .0012, shade(ZINC, .85), "metal", 10, 4)


def castor(m: Model, x: float, y: float, top: float, radius: float, brake: bool = False) -> None:
    m.box((x - .042, y - .042, top - .006), (x + .042, y + .042, top), ZINC, "metal", m.pick(.002, 0.))
    m.cylinder((x, y, top - .013), "Z", .03, .008, shade(ZINC, .8), "metal", m.seg(20, 8))
    off = radius * .35
    for side in (-1, 1):
        a, b = sorted((x + side * .019, x + side * .023))
        m.box((a, y - radius * .8, radius), (b, y + off + .012, top - .016), ZINC, "metal", m.pick(.0015, 0.))
    m.cylinder((x, y + off, radius), "X", radius, .03, RUBBER, "rubber", m.seg(24, 10), bevel=m.pick(.004, 0.))
    m.cylinder((x, y + off, radius), "X", radius * .6, .034, "#8d9aa2", "plastic", m.seg(18, 8))
    m.cylinder((x, y + off, radius), "X", .006, .05, CHROME, "metal", m.seg(10, 6))
    if m.hero:
        for side in (-1, 1):
            m.cylinder((x + side * .026, y + off, radius), "X", .009, .005, BOLT, "metal", 6)
        for sx in (-1, 1):
            for sy in (-1, 1):
                m.bolt(Vector((x + sx * .03, y + sy * .03, top - .006)), -Z_AXIS, size=.7)
    if brake:
        m.box((x - .016, y - radius * 1.25, radius * 1.2), (x + .016, y - radius * .8, radius * 1.45), RED, "plastic",
              m.pick(.002, 0.))


def timber_top(m: Model, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, color: str,
               strips: int) -> None:
    tones = (color, shade(color, 1.07), shade(color, .93), shade(color, 1.03))
    pitch = (y1 - y0) / strips
    for k in range(strips):
        m.board((x0, y0 + k * pitch, z0), (x1, y0 + (k + 1) * pitch, z1), tones[k % len(tones)])
    if not m.hero:
        return
    stains = random.Random(int((x1 - x0) * 1000 + strips))
    for _ in range(9):
        r = stains.uniform(.02, .06)
        cx, cy = stains.uniform(x0 + .1, x1 - .1), stains.uniform(y0 + .06, y1 - .06)
        m.cylinder((cx, cy, z1 + .0003), "Z", r, .0006, shade(color, stains.uniform(.55, .75)), "wood", 20)
    for _ in range(14):
        cx, cy = stains.uniform(x0 + .05, x1 - .05), stains.uniform(y0 + .03, y1 - .03)
        t = stains.uniform(0., math.pi)
        m.block((stains.uniform(.03, .12), .0018, .0005), Matrix.Translation((cx, cy, z1 + .0002))
                @ Matrix.Rotation(t, 4, "Z"), shade(color, .5), "wood")


def flammables(m: Model, w: float, d: float, h: float, color: str = HAZARD_YELLOW) -> None:
    hw, hd = w / 2, d / 2
    sides = box_sides(w, d, h)
    base, cap = .09, .035
    m.box((-hw + .03, -hd + .03, .012), (hw - .03, hd - .03, h - cap), CORE, "paint")
    for sx in (-1, 1):
        for sy in (-1, 1):
            m.cylinder((sx * (hw - .06), sy * (hd - .06), .006), "Z", .028, .012, RUBBER, "rubber", m.seg(20, 8))
    m.box((-hw + .025, -hd + .025, .012), (hw - .025, hd - .025, base), "#2a333b", "paint", m.pick(.004, .003))
    m.box((-hw, -hd, h - cap), (hw, hd, h), color, "paint", m.pick(.008, .005))
    if m.hero:
        m.box((-hw + .02, -hd + .02, h - .002), (hw - .02, hd - .02, h), shade(color, .9), "paint")
    for name in ("left", "right", "back"):
        s = sides[name]
        m.side_panel(s, -s.half + .012, base, s.half - .012, h - cap, .012, .022, color, dents=2)
        for v in (h * .38, h * .62):
            m.plate(s, -s.half + .05, v - .012, s.half - .05, v + .012, .009, .012, shade(color, .95), "paint",
                    m.pick(.003, 0.))
        if name != "back":
            for v in (h - .28, .3):
                flame_vent(m, s, 0., v, .012)
            rivet_line(m, s, -s.half + .03, base + .03, -s.half + .03, h - cap - .03, .012, .09)
            rivet_line(m, s, s.half - .03, base + .03, s.half - .03, h - cap - .03, .012, .09)
    right = sides["right"]
    m.bolt(right.at(-.12, .16, .012), right.n)
    m.plate(right, -.15, .19, -.09, .23, .0105, .012, GREEN, "label")
    s = sides["front"]
    v0, v1 = base + .012, h - cap - .012
    for u0, u1 in ((-hw + .012, -hw + .032), (hw - .032, hw - .012)):
        m.plate(s, u0, base, u1, h - cap, .016, .03, color, "paint", m.pick(.003, .002))
    m.plate(s, -hw + .012, base, hw - .012, v0, .016, .03, color, "paint", m.pick(.003, .002))
    m.plate(s, -hw + .012, v1, hw - .012, h - cap, .016, .03, color, "paint", m.pick(.003, .002))
    gap = .003
    doors = ((-hw + .034, -gap), (gap, hw - .034))
    for i, (u0, u1) in enumerate(doors):
        safety_door(m, s, u0, v0, u1, v1, color, i)
    handle_u = doors[1][0] + .05
    m.plate(s, handle_u - .022, v0 + .62, handle_u + .022, v0 + .86, .013, .016, CHROME, "metal", m.pick(.003, .002))
    m.plate(s, handle_u - .012, v0 + .65, handle_u + .012, v0 + .8, .006, .013, BLACK, "plastic", m.pick(.003, .002))
    disc_on(m, s, handle_u, v0 + .83, .013, .009, .006, BRASS, "metal", m.seg(16, 8))
    if not m.hero:
        return
    m.plate(s, handle_u - .0015, v0 + .825, handle_u + .0015, v0 + .835, .0068, .007, BLACK, "metal")
    m.plate(s, -gap, v0 + .9, gap, v0 + 1.1, .0135, .016, shade(color, .8), "paint")
    for u0, u1 in doors:
        m.plate(s, u0 + .012, v0 + .012, u1 - .012, v0 + .075, .0145, .016, CHROME, "metal", .001)
        for u in (u0 + .025, (u0 + u1) / 2, u1 - .025):
            m.screw(s.at(u, v0 + .0435, .0145), s.n)
    document_holder(m, right, .06, .7, .95, .012)
    back = sides["back"]
    for u in (-hw + .15, hw - .15):
        m.plate(back, u - .05, h - .2, u + .05, h - .1, .006, .012, shade(color, .7), "metal", .002)
        for v in (h - .175, h - .125):
            m.bolt(back.at(u, v, .006), back.n, size=.9)


def document_holder(m: Model, s: Side, u: float, v0: float, v1: float, depth: float) -> None:
    half = .1
    m.plate(s, u - half, v0, u + half, v1, depth - .002, depth, ZINC, "metal", .001)
    m.plate(s, u - half + .008, v0 + .008, u + half - .008, v1 - .02, depth - .003, depth - .002, WHITE, "label")
    for k in range(7):
        length = (2 * half - .04) * (.55 + .4 * ((k * 37) % 10) / 10)
        m.plate(s, u - half + .02, v1 - .05 - k * .022, u - half + .02 + length, v1 - .044 - k * .022, depth - .0034,
                depth - .003, INK, "label")
    m.plate(s, u - half + .004, v0 + .004, u + half - .004, v1 - .06, depth - .0045, depth - .0035, "#cfe3ea", "clear")
    centred_text(m, s, u, v1 - .018, "SDS", .012, depth - .002, INK)


def drawer_stack(m: Model, s: Side, u0: float, u1: float, v0: float, v1: float, sizes: tuple[float, ...],
                 color: str, words: tuple[str, ...]) -> None:
    gap = .004
    span = v1 - v0 - gap * (len(sizes) + 1)
    top = v1 - gap
    for k, size in enumerate(sizes):
        tall = span * size / sum(sizes)
        a, b = top - tall, top
        top = a - gap
        m.side_panel(s, u0, a, u1, b, .012, .03, color, dents=1)
        m.plate(s, u0 + .006, b - .02, u1 - .006, b - .004, .0, .012, CHROME, "metal", m.pick(.002, 0.))
        m.plate(s, u0 + .008, b - .024, u1 - .008, b - .02, .009, .012, BLACK, "plastic")
        if tall > .05:
            label_card(m, s, u0 + .03, a + .008, u0 + .15, min(b - .03, a + .034), .012, words[k % len(words)])
        if m.hero:
            for e0, e1 in ((u0 + .004, u0 + .014), (u1 - .014, u1 - .004)):
                m.plate(s, e0, b - .021, e1, b - .003, .0, .013, BLACK, "plastic", .001)


def pressed_border(m: Model, s: Side, u0: float, v0: float, u1: float, v1: float, depth: float, color: str) -> None:
    if not m.hero:
        return
    t = .008
    for a0, b0, a1, b1 in ((u0, v0, u1, v0 + t), (u0, v1 - t, u1, v1), (u0, v0, u0 + t, v1), (u1 - t, v0, u1, v1)):
        m.plate(s, a0, b0, a1, b1, depth - .0015, depth, color, "paint", .0006)


def roller_cabinet(m: Model, w: float, d: float, h: float, body: str = "#2c3e4c", fronts: str = "#e48a33") -> None:
    hw, hd = w / 2, d / 2
    sides = box_sides(w, d, h)
    s = sides["front"]
    skirt, split, lid = .12, .98, .075
    m.box((-hw + .035, -hd + .035, .015), (hw - .035, hd - .035, h - lid), CORE, "paint")
    for sx in (-1, 1):
        for sy in (-1, 1):
            castor(m, sx * (hw - .08), sy * (hd - .1), skirt - .008, .05, brake=sy < 0)
    m.box((-hw + .02, -hd + .02, skirt - .008), (hw - .02, hd - .02, skirt + .004), shade(body, .7), "paint")
    for name in ("front", "back", "left", "right"):
        f = sides[name]
        m.plate(f, -f.half + .015, .015, f.half - .015, skirt, .015, .025, "#20282e", "plastic", m.pick(.004, .003))
        m.plate(f, -f.half + .03, .045, f.half - .03, .075, .008, .015, RUBBER, "rubber", m.pick(.004, .002))
        if m.hero:
            for u in (-f.half + .06, f.half - .06):
                m.screw(f.at(u, .1, .015), f.n)
    chest = split + .012
    for name in ("left", "right"):
        f = sides[name]
        for v0, v1 in ((skirt, split), (chest, h - lid)):
            m.side_panel(f, -f.half + .02, v0, f.half - .02, v1, .03, .04, body, dents=2)
            pressed_border(m, f, -f.half + .05, v0 + .04, f.half - .05, v1 - .04, .03, shade(body, 1.1))
        fold_handle(m, f, chest + .2, .03)
    right = sides["right"]
    for u in (-.15, .15):
        disc_on(m, right, u, .84, .03, .011, .019, CHROME, "metal", m.seg(12, 6))
    m.rod(right.at(-.162, .84, .0115), right.at(.162, .84, .0115), .0105, CHROME, "metal", m.seg(14, 6))
    if m.hero:
        for u in (-.162, .162):
            m.sphere(right.at(u, .84, .0115), .0105, CHROME, "metal", 12)
    left = sides["left"]
    m.plate(left, -.14, .62, .14, .7, .0285, .03, fronts, "label", .001)
    centred_text(m, left, 0., .637, "TOOLS", .045, .0285, WHITE)
    back = sides["back"]
    m.side_panel(back, -hw + .03, skirt, hw - .03, h - lid, .015, .025, body, dents=2)
    rivet_line(m, back, -hw + .05, split, hw - .05, split, .015, .08)
    for v0, v1 in ((skirt, split), (chest, h - lid)):
        for u0, u1 in ((-hw + .03, -hw + .042), (hw - .042, hw - .03)):
            m.plate(s, u0, v0, u1, v1, .015, .03, body, "paint", m.pick(.002, .001))
        m.plate(s, -hw + .03, v1 - .012, hw - .03, v1, .015, .03, body, "paint", m.pick(.002, .001))
    m.box((-hw + .012, -hd + .012, split - .004), (hw - .012, hd - .012, chest), "#1a2026", "rubber", m.pick(.003, .002))
    drawer_stack(m, s, -hw + .045, hw - .045, skirt + .002, split - .012, (.07, .07, .07, .09, .09, .13, .2), fronts,
                 ("SOCKETS", "SPANNERS", "PLIERS", "DRIVERS", "HEX KEYS", "POWER", "BITS"))
    drawer_stack(m, s, -hw + .045, hw - .045, chest + .002, h - lid - .012, (1., 1., 1., 1.4), fronts,
                 ("PICKS", "FILES", "PUNCH", "TAPES"))
    m.box((-hw + .006, -hd + .006, h - lid + .004), (hw - .006, hd - .006, h), body, "paint", m.pick(.012, .006))
    m.plate(s, -hw + .03, h - lid + .004, hw - .03, h - lid + .03, .0, .006, shade(body, .8), "paint",
            m.pick(.003, 0.))
    disc_on(m, s, 0., h - lid + .045, .006, .009, .004, BRASS, "metal", m.seg(16, 8))
    disc_on(m, s, hw - .07, split - .006, .015, .009, .006, BRASS, "metal", m.seg(16, 8))
    if not m.hero:
        return
    m.plate(s, -.0012, h - lid + .039, .0012, h - lid + .051, .0018, .002, BLACK, "metal")
    for sx in (-1, 1):
        for sy in (-1, 1):
            x0, x1 = sorted((sx * hw, sx * (hw - .045)))
            y0, y1 = sorted((sy * hd, sy * (hd - .045)))
            m.box((x0, y0, h - .03), (x1, y1, h), "#161c21", "plastic", .004)
    m.box((-hw + .05, -hd + .05, h - .0015), (hw - .05, hd - .05, h), "#1c2329", "rubber")


def fold_handle(m: Model, s: Side, v: float, depth: float) -> None:
    for u in (-.09, .09):
        m.plate(s, u - .018, v - .012, u + .018, v + .03, depth - .004, depth, ZINC, "metal", m.pick(.002, 0.))
    m.rod(s.at(-.075, v, depth - .009), s.at(.075, v, depth - .009), .0055, CHROME, "metal", m.seg(10, 6))
    for u in (-.075, .075):
        m.rod(s.at(u, v, depth - .009), s.at(u, v + .022, depth - .009), .0055, CHROME, "metal", m.seg(10, 6))
    if m.hero:
        for u in (-.09, .09):
            for dv in (-.004, .022):
                m.rivet(s.at(u, v + dv, depth - .004), s.n)


def tool_cupboard(m: Model, w: float, d: float, h: float, body: str = "#4c6476", door: str = "#5a7488") -> None:
    hw, hd = w / 2, d / 2
    sides = box_sides(w, d, h)
    s = sides["front"]
    base, cap = .08, .03
    m.box((-hw + .03, -hd + .04, 0.), (hw - .03, hd - .03, h - cap), CORE, "paint")
    m.box((-hw + .02, -hd + .02, 0.), (hw - .02, hd - .02, base), "#222b31", "paint", m.pick(.004, .003))
    m.box((-hw, -hd, h - cap), (hw, hd, h), body, "paint", m.pick(.008, .005))
    for name in ("left", "right", "back"):
        f = sides[name]
        m.side_panel(f, -f.half + .016, base, f.half - .016, h - cap, .016, .026, body, dents=2)
        if name == "back":
            continue
        for v0 in (base + .1, h - cap - .26):
            m.louvres(f, -.11, v0, .11, v0 + .16, .01, 6, body, "#2b3a44")
        pressed_border(m, f, -f.half + .05, base + .32, f.half - .05, h - cap - .32, .016, shade(body, 1.08))
    for u0, u1 in ((-hw + .016, -hw + .034), (hw - .034, hw - .016)):
        m.plate(s, u0, base, u1, h - cap, .03, .044, body, "paint", m.pick(.002, .001))
    m.plate(s, -hw + .016, base, hw - .016, base + .02, .03, .044, body, "paint", m.pick(.002, .001))
    m.plate(s, -hw + .016, h - cap - .02, hw - .016, h - cap, .03, .044, body, "paint", m.pick(.002, .001))
    v0, v1 = base + .023, h - cap - .023
    doors = ((-hw + .037, -.002), (.002, hw - .037))
    for i, (u0, u1) in enumerate(doors):
        cu = (u0 + u1) / 2
        m.side_panel(s, u0, v0, u1, v1, .03, .046, door, dents=2)
        for lv in (v0 + .08, v1 - .26):
            m.louvres(s, cu - .14, lv, cu + .14, lv + .16, .024, 6, door, "#2b3a44")
        pressed_border(m, s, u0 + .03, v0 + .3, u1 - .03, v1 - .3, .03, shade(door, 1.08))
        hinge_u = u0 - .001 if i == 0 else u1 + .001
        for hv in (v0 + .12, (v0 + v1) / 2 - .06, v1 - .24):
            m.hinge(s, hinge_u, hv, hv + .12, .028, shade(door, .8), knuckles=3, radius=.006)
    lock_v = (v0 + v1) / 2 + .05
    hasp(m, s, 0., lock_v, .03, ZINC)
    padlock(m, s, .018, lock_v - .012, .014)
    hu = doors[1][0] + .07
    m.plate(s, hu - .02, lock_v - .2, hu + .02, lock_v + .05, .027, .03, CHROME, "metal", m.pick(.003, .002))
    m.plate(s, hu - .011, lock_v - .17, hu + .011, lock_v - .02, .015, .027, BLACK, "plastic", m.pick(.003, .002))
    disc_on(m, s, hu, lock_v + .025, .027, .008, .005, BRASS, "metal", m.seg(16, 8))
    cu = (doors[0][0] + doors[0][1]) / 2
    m.plate(s, cu - .16, v1 - .38, cu + .16, v1 - .3, .0285, .03, WHITE, "label", m.pick(.002, 0.))
    centred_text(m, s, cu, v1 - .365, "TOOLS", .05, .0285, INK)
    m.label_plate(s, cu - .13, lock_v - .26, cu + .13, lock_v - .08, .0285, WHITE, INK, 6, "rivet", 11)
    cu = (doors[1][0] + doors[1][1]) / 2
    m.plate(s, cu - .06, v1 - .38, cu + .06, v1 - .32, .0285, .03, HAZARD_YELLOW, "label", m.pick(.002, 0.))
    centred_text(m, s, cu, v1 - .365, "C-07", .03, .0285, BLACK)
    if m.hero:
        warning_sign(m, s, cu, v0 + .35, .14, .03)


def wire(m: Model, a: Vector, b: Vector, radius: float, color: str) -> None:
    if m.far:
        return
    if m.hero:
        m.rod(a, b, radius, color, "galvanised", 6)
        return
    lo = tuple(min(p, q) - radius for p, q in zip(a, b))
    hi = tuple(max(p, q) + radius for p, q in zip(a, b))
    m.box((lo[0], lo[1], lo[2]), (hi[0], hi[1], hi[2]), color, "galvanised")


def mesh_panel(m: Model, s: Side, u0: float, v0: float, u1: float, v1: float, depth: float, kick: float,
               frame: str) -> None:
    edge = .02
    for a0, b0, a1, b1 in ((u0, v0, u1, v0 + edge), (u0, v1 - edge, u1, v1), (u0, v0, u0 + edge, v1),
                           (u1 - edge, v0, u1, v1)):
        m.plate(s, a0, b0, a1, b1, depth - .008, depth + .008, frame, "paint", m.pick(.0015, 0.))
    vb = v0 + kick
    if kick > 0:
        m.side_panel(s, u0 + edge, v0 + edge, u1 - edge, vb, depth - .002, depth + .002, ZINC, "galvanised", .001, 2)
    pitch = m.pick(.05, .1)
    nu = max(1, round((u1 - u0) / pitch))
    nv = max(1, round((v1 - vb) / pitch))
    for i in range(1, nu):
        u = u0 + (u1 - u0) * i / nu
        wire(m, s.at(u, vb, depth), s.at(u, v1 - edge * .5, depth), .0022, ZINC)
    for j in range(1, nv):
        v = vb + (v1 - vb) * j / nv
        wire(m, s.at(u0 + edge * .5, v, depth + .0044), s.at(u1 - edge * .5, v, depth + .0044), .0022, ZINC)


def tool_cage(m: Model, w: float, d: float, h: float, frame: str = "#2d3a44") -> None:
    hw, hd = w / 2, d / 2
    post = .04
    front_y = -hd + .03
    bev = m.pick(.003, .002)
    xs = (-hw + post / 2, hw - post / 2)
    ys = (front_y + post / 2, hd - post / 2)
    jamb = -.12
    posts = [(x, y) for x in xs for y in ys] + [(jamb, ys[0]), (0., ys[1]), (xs[0], .0), (xs[1], .0)]
    for x, y in posts:
        m.box((x - post / 2, y - post / 2, .008), (x + post / 2, y + post / 2, h), frame, "paint", bev)
        x0, x1 = max(-hw, x - .045), min(hw, x + .045)
        y0, y1 = max(front_y, y - .045), min(hd, y + .045)
        m.box((x0, y0, 0.), (x1, y1, .008), shade(frame, .8), "paint", m.pick(.002, 0.))
        if m.hero:
            m.box((x - .021, y - .021, h - .003), (x + .021, y + .021, h), BLACK, "plastic", .001)
            for dx, dy in ((x0 + .012 - x, y0 + .012 - y), (x1 - .012 - x, y1 - .012 - y)):
                m.bolt(Vector((x + dx, y + dy, .008)), Z_AXIS, size=1.1)
    for z0, z1 in ((.008, .048), (h - .04, h)):
        for y in ys:
            m.box((xs[0] + post / 2, y - post / 2, z0), (xs[1] - post / 2, y + post / 2, z1), frame, "paint", bev)
        for x in xs:
            m.box((x - post / 2, ys[0] + post / 2, z0), (x + post / 2, ys[1] - post / 2, z1), frame, "paint", bev)
    lo, hi = .048, h - .04
    front = facing(front_y)
    mesh_panel(m, front, xs[0] + post / 2, lo, jamb - post / 2, hi, .02, .2, frame)
    cage_door(m, front, jamb + post / 2 + .006, xs[1] - post / 2 - .006, lo + .006, hi - .006, frame)
    back = face((0., hd, 0.), -X_AXIS, Z_AXIS, Y_AXIS)
    for u0, u1 in ((-xs[1] + post / 2, -post / 2), (post / 2, -xs[0] - post / 2)):
        mesh_panel(m, back, u0, lo, u1, hi, .02, .2, frame)
    for sx in (-1, 1):
        side = face((sx * hw, 0., 0.), Y_AXIS * sx, Z_AXIS, X_AXIS * sx)
        for y0, y1 in ((ys[0] + post / 2, -post / 2), (post / 2, ys[1] - post / 2)):
            u0, u1 = sorted((y0 * sx, y1 * sx))
            mesh_panel(m, side, u0, lo, u1, hi, .02, .2, frame)
    roof = upward(h)
    mesh_panel(m, roof, xs[0] + post / 2, ys[0] + post / 2, xs[1] - post / 2, ys[1] - post / 2, .02, 0., frame)
    m.box((-post / 4, ys[0], h - .03), (post / 4, ys[1], h - .01), frame, "paint", bev)
    cage_contents(m, hw, hd)
    m.solid((-hw, front_y - .02, 0.), (hw, hd, h))


def cage_door(m: Model, s: Side, u0: float, u1: float, v0: float, v1: float, frame: str) -> None:
    t = .03
    bev = m.pick(.003, .002)
    for a0, b0, a1, b1 in ((u0, v0, u0 + t, v1), (u1 - t, v0, u1, v1), (u0 + t, v0, u1 - t, v0 + t),
                           (u0 + t, v1 - t, u1 - t, v1), (u0 + t, .99, u1 - t, 1.02)):
        m.plate(s, a0, b0, a1, b1, .005, .035, frame, "paint", bev)
    mesh_panel(m, s, u0 + t, v0 + t, u1 - t, .99, .02, .17, frame)
    mesh_panel(m, s, u0 + t, 1.02, u1 - t, v1 - t, .02, 0., frame)
    for v in (v0 + .15, (v0 + v1) / 2, v1 - .25):
        m.cylinder(s.at(u1 + .003, v, .02), Z_AXIS, .009, .1, shade(frame, 1.2), "metal", m.seg(14, 8))
        if m.hero:
            m.cylinder(s.at(u1 + .003, v + .052, .02), Z_AXIS, .005, .006, BRASS, "metal", 10)
    flipped = face((0., s.origin.y, 0.), -X_AXIS, Z_AXIS, s.n)
    lock_u = -(u0 - .044)
    hasp(m, flipped, lock_u, 1.005, .005, ZINC)
    padlock(m, flipped, lock_u + .018, 1.005 - .012, -.011)
    d_handle(m, s, u0 + .1, u0 + .22, 1.1, .005, CHROME, .028, .007)
    m.plate(s, u0 + .15, 1.25, u0 + .55, 1.37, .0136, .0176, WHITE, "label", m.pick(.002, 0.))
    centred_text(m, s, u0 + .35, 1.3, "TOOL STORE", .036, .0136, INK)
    m.plate(s, u0 + .17, 1.262, u0 + .53, 1.27, .013, .0136, RED, "label")
    lettering(m, s, u0 + .2, 1.275, "AUTHORISED ONLY", .014, .0136, RED)


def cage_contents(m: Model, hw: float, hd: float) -> None:
    x0, x1 = -hw + .08, hw - .08
    y0, y1 = hd - .42, hd - .06
    upright = .03
    for x, y in ((x0, y0), (x0, y1), (x1, y0), (x1, y1), (0., y1)):
        m.box((x - upright / 2, y - upright / 2, 0.), (x + upright / 2, y + upright / 2, 1.85), "#3b4b56", "paint",
              m.pick(.002, 0.))
    for z in (.32, .9, 1.48):
        m.panel((x0 - .015, y0 - .015, z), (x1 + .015, y1 + .015, z + .012), ZINC, "galvanised", .002, 2)
        m.box((x0 - .015, y0 - .02, z - .03), (x1 + .015, y0 - .012, z + .012), shade(ZINC, .85), "galvanised")
    items = random.Random(91)
    for z in (.332, .912, 1.492):
        x = x0 + .03
        while x < x1 - .2:
            kind = items.randrange(3)
            size = items.uniform(.18, .32)
            if kind == 0:
                carton(m, x, y0 + .02, z, size, min(.33, size * 1.2), items.uniform(.14, .3))
            elif kind == 1:
                tool_case(m, x, y0 + .03, z, size, items.choice(("#2f6f8f", "#e48a33", "#3f4a52")))
            else:
                parts_bin(m, x + size / 2, y0, z, size, .3, .14, BIN_COLORS[int(size * 100) % len(BIN_COLORS)],
                          f"B{int(size * 100)}")
            x += size + .025
    if m.hero:
        for k in range(3):
            torus(m, (-.3, -.05, .04 + k * .025), Z_AXIS, .16, .012, "#e48a33", "plastic", 32, 8)
        m.cylinder((.35, -.05, .16), Y_AXIS, .15, .02, "#c49a63", "wood", 28)
        m.cylinder((.35, -.05 + .1, .16), Y_AXIS, .15, .02, "#c49a63", "wood", 28)
        m.cylinder((.35, .0, .16), Y_AXIS, .1, .1, BLACK, "rubber", 28)
        m.cylinder((.35, .0, .16), Y_AXIS, .03, .24, shade("#c49a63", .7), "wood", 14)


def carton(m: Model, x: float, y: float, z: float, w: float, d: float, h: float) -> None:
    tan = "#b98f5c"
    m.box((x, y, z), (x + w, y + d, z + h), tan, "cardboard", m.pick(.006, .003))
    if not m.hero:
        return
    m.box((x + w / 2 - .025, y - .001, z + h - .001), (x + w / 2 + .025, y + d + .001, z + h + .0008), "#c9b48a",
          "cardboard")
    m.box((x + w / 2 - .025, y - .0012, z + h * .55), (x + w / 2 + .025, y + .001, z + h), "#c9b48a", "cardboard")
    m.box((x + .02, y - .0012, z + .03), (x + w * .6, y + .001, z + .03 + min(.07, h * .35)), WHITE, "label")
    for k in range(3):
        m.box((x + .03, y - .0016, z + .045 + k * .012), (x + w * .5 - k * .02, y - .0012, z + .05 + k * .012), INK,
              "label")


def tool_case(m: Model, x: float, y: float, z: float, w: float, color: str) -> None:
    d, h = .3, .11
    m.box((x, y, z), (x + w, y + d, z + h), color, "plastic", m.pick(.012, .005))
    m.box((x - .002, y - .002, z + h * .55), (x + w + .002, y + d + .002, z + h * .6), shade(color, .7), "plastic")
    if not m.hero:
        return
    for k in range(3):
        m.box((x + .02 + k * (w - .04) / 2 - .002, y - .003, z + .01), (x + .02 + k * (w - .04) / 2 + .002, y,
                                                                        z + h - .01), shade(color, .85), "plastic")
    for u in (x + w * .25, x + w * .75):
        m.box((u - .018, y - .008, z + h * .45), (u + .018, y, z + h * .72), BLACK, "plastic", .002)
    m.rod((x + w * .35, y - .02, z + h * .8), (x + w * .65, y - .02, z + h * .8), .008, BLACK, "plastic", 10)
    for u in (x + w * .35, x + w * .65):
        m.box((u - .008, y - .02, z + h * .74), (u + .008, y, z + h * .86), BLACK, "plastic", .002)


def safety_door(m: Model, s: Side, u0: float, v0: float, u1: float, v1: float, color: str, index: int) -> None:
    m.side_panel(s, u0, v0, u1, v1, .016, .034, color, dents=1)
    cu = (u0 + u1) / 2
    hinge_u = u0 + .03 if index == 0 else u1 - .03
    m.hinge(s, hinge_u, v0 + .03, v1 - .03, .0145, shade(color, .85), knuckles=m.seg(16, 6), radius=.0045)
    if m.hero:
        for a0, b0, a1, b1 in ((u0 + .04, v0 + .04, u1 - .04, v0 + .048), (u0 + .04, v1 - .048, u1 - .04, v1 - .04),
                               (u0 + .04, v0 + .04, u0 + .048, v1 - .04), (u1 - .048, v0 + .04, u1 - .04, v1 - .04)):
            m.plate(s, a0, b0, a1, b1, .0148, .016, shade(color, 1.05), "paint", .0006)
    if index == 0:
        size = .062
        centred_text(m, s, cu, v1 - .16, "FLAMMABLE", size, .016, RED)
        m.plate(s, u0 + .05, v1 - .19, u1 - .05, v1 - .182, .0152, .016, RED, "label")
        diamond_sign(m, s, cu, v1 - .45, .24, .016)
    else:
        centred_text(m, s, cu, v1 - .13, "KEEP FIRE", .045, .016, RED)
        centred_text(m, s, cu, v1 - .2, "AWAY", .045, .016, RED)
        warning_sign(m, s, cu, v1 - .55, .22, .016)
    m.label_plate(s, u0 + .07, v0 + .2, u1 - .07, v0 + .42, .0145, WHITE, INK, 5, "rivet", index + 3)
    if m.hero:
        centred_text(m, s, cu, v0 + .1, "NO SMOKING" if index == 0 else "CLOSE DOOR", .028, .016, BLACK)


def flame_vent(m: Model, s: Side, u: float, v: float, depth: float) -> None:
    disc_on(m, s, u, v, depth, .046, .002, shade(HAZARD_YELLOW, .82), "metal", m.seg(28, 10))
    disc_on(m, s, u, v, depth - .002, .034, .004, CORE, "metal", m.seg(24, 8))
    if not m.hero:
        return
    torus(m, s.at(u, v, depth - .006), s.n, .034, .002, ZINC, "metal", 28, 6)
    for k in range(-3, 4):
        m.plate(s, u - .028, v + k * .008 - .0008, u + .028, v + k * .008 + .0008, depth - .0045, depth - .0035,
                ZINC, "metal")
        m.plate(s, u + k * .008 - .0008, v - .028, u + k * .008 + .0008, v + .028, depth - .0055, depth - .0045,
                ZINC, "metal")
    for k in range(4):
        t = math.pi / 4 + k * math.pi / 2
        m.screw(s.at(u + math.cos(t) * .036, v + math.sin(t) * .036, depth - .002), s.n)
    centred_text(m, s, u, v - .062, "VENT", .014, depth, BLACK)


def parts_bin(m: Model, x: float, y0: float, z0: float, width: float, depth: float, height: float, color: str,
              code: str) -> None:
    t = .003
    low = height * .55
    profile = [(y0, z0), (y0 + depth, z0), (y0 + depth, z0 + height), (y0 + depth * .5, z0 + height),
               (y0 + .025, z0 + low + .01), (y0, z0 + low)]
    for x_lo in (x - width / 2, x + width / 2 - t):
        m.prism(profile, x_lo, x_lo + t, color, "plastic", axis="X", bevel=m.pick(.001, 0.))
    m.box((x - width / 2 + t, y0 + depth - t, z0), (x + width / 2 - t, y0 + depth, z0 + height), color, "plastic")
    m.box((x - width / 2 + t, y0, z0), (x + width / 2 - t, y0 + depth - t, z0 + t), shade(color, .85), "plastic")
    m.box((x - width / 2, y0, z0), (x + width / 2, y0 + t, z0 + low), color, "plastic", m.pick(.0012, 0.))
    m.box((x - width / 2, y0 - .006, z0 + low - .006), (x + width / 2, y0 + .004, z0 + low), shade(color, .9),
          "plastic", m.pick(.0015, 0.))
    s = facing(y0)
    label_card(m, s, x - width * .32, z0 + low * .35, x + width * .32, z0 + low * .78, -.0002, code)
    if not m.hero:
        return
    fill = random.Random(len(code) * 31 + int(x * 100))
    for _ in range(14):
        px, py = fill.uniform(x - width / 2 + .02, x + width / 2 - .02), fill.uniform(y0 + .03, y0 + depth - .03)
        kind = fill.randrange(3)
        if kind == 0:
            m.cylinder((px, py, z0 + t + .004), "Z", .009, .008, BOLT, "metal", 6)
        elif kind == 1:
            m.cylinder((px, py, z0 + t + .006), fill.choice((X_AXIS, Y_AXIS)), .004, .035, ZINC, "metal", 8)
        else:
            torus(m, (px, py, z0 + t + .002), Z_AXIS, .007, .0018, BRASS, "metal", 12, 4)


def bench_vice(m: Model, xc: float, y_front: float, z0: float, color: str) -> None:
    yb = y_front + .018
    jaw_steel = "#3d4a52"
    bev = m.pick(.006, .003)
    m.box((xc - .09, yb + .065, z0), (xc + .09, yb + .28, z0 + .012), color, "paint", bev)
    m.cylinder((xc, yb + .17, z0 + .017), "Z", .075, .01, shade(color, .8), "paint", m.seg(32, 10),
               bevel=m.pick(.002, 0.))
    m.box((xc - .065, yb, z0 + .022), (xc + .065, yb + .032, z0 + .085), color, "paint", bev)
    m.box((xc - .075, yb + .032, z0 + .046), (xc + .075, yb + .042, z0 + .088), jaw_steel, "metal", m.pick(.0015, 0.))
    m.box((xc - .075, yb + .062, z0 + .046), (xc + .075, yb + .072, z0 + .088), jaw_steel, "metal", m.pick(.0015, 0.))
    m.box((xc - .065, yb + .072, z0 + .022), (xc + .065, yb + .22, z0 + .085), color, "paint", m.pick(.008, .003))
    m.box((xc - .05, yb + .22, z0 + .03), (xc + .05, yb + .27, z0 + .08), shade(color, .92), "paint", bev)
    m.box((xc - .03, yb + .006, z0 + .022), (xc + .03, yb + .2, z0 + .045), shade(color, .9), "metal",
          m.pick(.002, 0.))
    m.cylinder((xc, yb + .045, z0 + .034), "Y", .011, .09, CHROME, "metal", m.seg(14, 6))
    m.cylinder((xc, yb - .006, z0 + .055), "Y", .018, .012, color, "paint", m.seg(18, 8), bevel=m.pick(.002, 0.))
    m.cylinder((xc, yb - .009, z0 - .03), "Z", .0055, .17, CHROME, "metal", m.seg(10, 6))
    if not m.hero:
        return
    for z in (z0 - .115, z0 + .055):
        m.sphere((xc, yb - .009, z), .0095, CHROME, "metal", 14)
    for k in range(8):
        z = z0 + .05 + k * .0045
        for y in (yb + .0425, yb + .0605):
            m.box((xc - .074, y - .0008, z), (xc + .074, y + .0008, z + .0016), shade(jaw_steel, .75), "metal")
    for sx in (-1, 1):
        for y in (yb + .085, yb + .26):
            m.bolt(Vector((xc + sx * .075, y, z0 + .012)), Z_AXIS, size=1.2)
        m.rod((xc + sx * .072, yb + .15, z0 + .017), (xc + sx * .115, yb + .15, z0 + .017), .005, CHROME, "metal", 8)
        m.sphere((xc + sx * .118, yb + .15, z0 + .017), .008, BLACK, "plastic", 10)
    for y in (yb + .1, yb + .14, yb + .18):
        m.box((xc - .066, y - .003, z0 + .03), (xc + .066, y + .003, z0 + .078), shade(color, .85), "paint", .001)
    for k in range(3):
        m.box((xc - .02 + k * .016, yb + .228, z0 + .08), (xc - .012 + k * .016, yb + .26, z0 + .0806),
              WHITE, "label")


def drawer_unit(m: Model, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float, color: str,
                labels: tuple[str, ...]) -> None:
    t = .012
    bev = m.pick(.003, .002)
    m.box((x0, y0 + .018, z0), (x0 + t, y1, z1), color, "paint", bev)
    m.box((x1 - t, y0 + .018, z0), (x1, y1, z1), color, "paint", bev)
    m.box((x0 + t, y0 + .018, z0), (x1 - t, y1, z0 + t), color, "paint", bev)
    m.box((x0 + t, y1 - t, z0 + t), (x1 - t, y1, z1), color, "paint", bev)
    m.box((x0 + t, y0 + .03, z0 + t), (x1 - t, y1 - t, z1), CORE, "paint")
    s = facing(y0)
    pitch = (z1 - z0) / len(labels)
    for k, words in enumerate(labels):
        a, b = z0 + k * pitch + .003, z0 + (k + 1) * pitch - .003
        m.side_panel(s, x0 + .003, a, x1 - .003, b, 0., .018, shade(color, 1.08), dents=1)
        mid = (x0 + x1) / 2
        d_handle(m, s, mid - .07, mid + .07, (a + b) / 2 - .012, 0.)
        label_card(m, s, mid - .045, b - .042, mid + .045, b - .014, 0., words)
        if m.hero:
            screws_around(m, s, x0 + .003, a, x1 - .003, b, 0.)
    if m.hero:
        disc_on(m, s, x1 - .05, z1 - .03, 0., .009, .006, BRASS, "metal", 16)
        m.plate(s, x1 - .0515, z1 - .036, x1 - .0485, z1 - .024, -.0062, -.006, BLACK, "metal")


def bench_tools(m: Model, z: float, x: float, y: float) -> None:
    if not m.hero:
        return
    handle = Matrix.Translation((x, y, z + .015)) @ Matrix.Rotation(.35, 4, "Z")
    m.cylinder(handle @ Vector((0., 0., 0.)), handle.to_3x3() @ X_AXIS, .013, .3, "#b88a52", "wood", 14,
               bevel=.003)
    m.block((.026, .1, .028), handle @ Matrix.Translation((.16, 0., .0)), "#3a454c", "metal", bevel=.003)
    m.cylinder(handle @ Vector((.16, .055, 0.)), handle.to_3x3() @ Y_AXIS, .014, .02, "#3a454c", "metal", 14)
    m.sphere(handle @ Vector((.16, -.06, 0.)), .013, "#3a454c", "metal", 14)
    rule = Matrix.Translation((x + .3, y - .08, z + .0006)) @ Matrix.Rotation(-.12, 4, "Z")
    m.block((.5, .026, .0012), rule, ZINC, "metal")
    for k in range(50):
        tall = .008 if k % 10 == 0 else .004
        m.block((.0008, tall, .0004), rule @ Matrix.Translation((-.245 + k * .01, .013 - tall / 2, .0007)), INK,
                "label")
    for k in range(5):
        p = Vector((x + .55 + k * .035, y + .05 + (k % 2) * .03, z + .004))
        m.cylinder(p, Z_AXIS, .01, .008, BOLT, "metal", 6, bevel=.001)


def steel_bench(m: Model, w: float, d: float, h: float, frame_color: str = "#2f4a5e",
                top_color: str = "#b98a55") -> None:
    hw, hd = w / 2, d / 2
    top_z, top_t = h - .1, .04
    y_top = -hd + .085
    leg_x = hw - .06
    legs_y = (y_top + .05, hd - .05)
    under = top_z - top_t
    timber_top(m, -hw, hw, y_top, hd, under, top_z, top_color, 8)
    bev = m.pick(.004, .002)
    for x in (-leg_x, leg_x):
        for y in legs_y:
            m.box((x - .025, y - .025, .05), (x + .025, y + .025, under), frame_color, "paint", bev)
            m.box((x - .038, y - .038, .045), (x + .038, y + .038, .052), shade(frame_color, .85), "paint",
                  m.pick(.002, 0.))
            levelling_foot(m, x, y, .045)
            if m.hero:
                m.box((x - .022, y - .022, under - .002), (x + .022, y + .022, under), BLACK, "plastic")
                for sx in (-1, 1):
                    for sy in (-1, 1):
                        m.bolt(Vector((x + sx * .028, y + sy * .028, .052)), Z_AXIS, size=.6)
    for z_lo, z_hi in ((under - .06, under), (.14, .18)):
        for y in legs_y:
            m.box((-leg_x + .025, y - .02, z_lo), (leg_x - .025, y + .02, z_hi), frame_color, "paint", bev)
        for x in (-leg_x, leg_x):
            m.box((x - .02, legs_y[0] + .025, z_lo), (x + .02, legs_y[1] - .025, z_hi), frame_color, "paint", bev)
    if m.hero:
        for x in (-leg_x, leg_x):
            for y in legs_y:
                for z in (under - .03, .16):
                    for nx, ny in ((0., -1. if y < 0 else 1.), (-1. if x < 0 else 1., 0.)):
                        m.bolt(Vector((x + nx * .025, y + ny * .025, z)), Vector((nx, ny, 0.)), size=.8)
    m.panel((-leg_x + .02, legs_y[0] - .02, .18), (leg_x - .02, legs_y[1] + .02, .19), ZINC, "galvanised", .002, 3)
    count = 8
    bin_w = .19
    for k in range(count):
        x = -(count - 1) / 2 * (bin_w + .012) + k * (bin_w + .012)
        parts_bin(m, x, legs_y[0] - .012, .19, bin_w, .3, .14, BIN_COLORS[k], f"M{k + 4}")
    if m.hero:
        toolbox(m, -.45, legs_y[1] - .14, .19)
        toolbox(m, .3, legs_y[1] - .14, .19, "#c0392b")
    drawer_unit(m, .36, leg_x - .03, y_top + .01, hd - .06, under - .32, under - .06, shade(frame_color, 1.15),
                ("BITS", "TAPS", "FILES"))
    bench_vice(m, -.62, -hd, top_z, "#2e5f8a")
    bench_tools(m, top_z, .05, .05)
    m.solid((-hw, y_top, under - .06), (hw, hd, top_z))
    m.solid((-.71, -hd + .004, top_z - .12), (-.53, y_top + .2, top_z + .09))
    for x in (-leg_x, leg_x):
        for y in legs_y:
            m.solid((x - .04, y - .04, 0.), (x + .04, y + .04, under))
    m.solid((-leg_x, legs_y[0] - .035, .14), (leg_x, legs_y[1] + .025, .33))
    m.solid((.36, y_top + .006, under - .32), (leg_x - .03, hd - .06, under))


def toolbox(m: Model, x: float, y: float, z0: float, color: str = "#2f6f8f") -> None:
    w, d, h = .42, .2, .16
    m.box((x - w / 2, y - d / 2, z0), (x + w / 2, y + d / 2, z0 + h), color, "paint", .006)
    m.box((x - w / 2 - .002, y - d / 2 - .002, z0 + h - .045), (x + w / 2 + .002, y + d / 2 + .002, z0 + h - .04),
          shade(color, .8), "paint")
    for sx in (-1, 1):
        m.rod((x + sx * .08, y, z0 + h), (x + sx * .08, y, z0 + h + .03), .005, BLACK, "plastic", 8)
    m.rod((x - .085, y, z0 + h + .03), (x + .085, y, z0 + h + .03), .009, BLACK, "plastic", 12)
    for sx in (-1, 1):
        m.box((x + sx * .16 - .012, y - d / 2 - .006, z0 + h - .07), (x + sx * .16 + .012, y - d / 2, z0 + h - .02),
              ZINC, "metal", .002)


def frame_panel(m: Model, s: Side, u0: float, v0: float, u1: float, v1: float, depth: float, color: str,
                stile: float = .06) -> None:
    for a, b in ((u0, u0 + stile), (u1 - stile, u1)):
        m.side_board(s, a, v0, b, v1, depth, depth + .02, color)
    for a, b in ((v0, v0 + stile), (v1 - stile, v1)):
        m.side_board(s, u0 + stile, a, u1 - stile, b, depth, depth + .02, shade(color, 1.05))
    m.side_board(s, u0 + stile, v0 + stile, u1 - stile, v1 - stile, depth + .01, depth + .018, shade(color, .92))
    if m.hero:
        for a0, b0, a1, b1 in ((u0 + stile, v0 + stile, u1 - stile, v0 + stile + .006),
                               (u0 + stile, v1 - stile - .006, u1 - stile, v1 - stile)):
            m.plate(s, a0, b0, a1, b1, depth + .006, depth + .01, shade(color, .8), "wood")


def knob(m: Model, s: Side, u: float, v: float, depth: float, color: str) -> None:
    disc_on(m, s, u, v, depth, .008, .01, color, "wood", m.seg(12, 6))
    disc_on(m, s, u, v, depth - .01, .016, .012, color, "wood", m.seg(18, 8), top=.012)


def joiner_top(m: Model, hw: float, hd: float, front: float, under: float, top_z: float, wood: str,
               vice0: float, vice1: float) -> None:
    dog = .02
    hole0, hole1, strip1 = front + .04, front + .06, front + .1
    well0 = hd - .17
    m.box((-hw + .02, hole0, under), (hw - .02, hole1, top_z - .03), CORE, "wood")
    for a, b in ((-hw, vice0), (vice1, hw)):
        m.board((a, front, under), (b, hole0, top_z), wood)
    holes = [vice1 + .16 + k * .13 for k in range(int((hw - .12 - (vice1 + .16)) / .13) + 1)]
    edges = [-hw] + [x for c in holes for x in (c - dog / 2, c + dog / 2)] + [hw]
    for a, b in zip(edges[0::2], edges[1::2]):
        m.board((a, hole0, under), (b, hole1, top_z), shade(wood, 1.04))
    m.board((-hw, hole1, under), (hw, strip1, top_z), shade(wood, .96))
    timber_top(m, -hw, hw, strip1, well0, under, top_z, wood, 5)
    m.board((-hw + .05, well0, under), (hw - .05, hd - .02, top_z - .035), shade(wood, .85))
    m.board((-hw, hd - .02, under), (hw, hd, top_z), wood)
    for a, b in ((-hw, -hw + .05), (hw - .05, hw)):
        m.board((a, well0, under), (b, hd - .02, top_z), shade(wood, 1.06))
    for c in (holes[0], holes[3]):
        m.box((c - .0095, hole0 + .0005, top_z - .03), (c + .0095, hole1 - .0005, top_z + .015), "#b08d4a", "metal",
              m.pick(.0015, 0.))
    if not m.hero:
        return
    for k in range(3):
        y = well0 + .03 + k * .04
        x = -hw + .3 + k * .22
        m.cylinder((x, y, top_z - .023), X_AXIS, .012, .12, shade(wood, .7), "wood", 14, bevel=.002)
        m.cylinder((x + .065, y, top_z - .023), X_AXIS, .011, .012, BRASS, "metal", 14)
        m.box((x + .07, y - .007, top_z - .027), (x + .17 + k * .02, y + .007, top_z - .022), "#7b878e", "metal",
              .001)
    m.box((.3, well0 + .02, top_z - .035), (.42, well0 + .085, top_z - .005), shade(wood, 1.1), "wood", .006)
    m.cylinder((.53, well0 + .052, top_z - .02), X_AXIS, .011, .22, shade(wood, .8), "wood", 14, bevel=.002)
    m.cylinder((.8, well0 + .11, top_z - .03), X_AXIS, .0045, .17, "#e3b52b", "plastic", 6)
    square = Matrix.Translation((.15, -.05, top_z)) @ Matrix.Rotation(.3, 4, "Z")
    m.block((.3, .028, .002), square @ Matrix.Translation((.0, .0, .001)), CHROME, "metal")
    m.block((.03, .16, .016), square @ Matrix.Translation((-.165, .066, .008)), "#6b4a2b", "wood", .002)
    for k in range(3):
        m.block((.0035, .03, .0006), square @ Matrix.Translation((-.14, .1 - k * .03, .0163)), BRASS, "metal")
    for k in range(29):
        tall = .01 if k % 5 == 0 else .005
        m.block((.0008, tall, .0004), square @ Matrix.Translation((-.13 + k * .01, -.014 + tall / 2, .0021)), INK,
                "label")
    for k in range(8):
        t = k * .7
        torus(m, (-.55 + k * .05, -.12 + (k % 3) * .04, top_z + .003), Vector((math.cos(t), math.sin(t), .3)),
              .012, .0025, shade(wood, 1.15), "wood", 12, 4)


def joiner_vice(m: Model, x0: float, x1: float, front: float, low: float, top_z: float, wood: str) -> None:
    m.board((x0, front, low), (x1, front + .035, top_z - .004), wood)
    xc = (x0 + x1) / 2
    zc = (low + top_z) / 2 - .01
    s = facing(front)
    disc_on(m, s, xc, zc, 0., .024, .012, "#3b454c", "metal", m.seg(18, 8))
    m.cylinder((xc, front - .011, zc - .04), Z_AXIS, .0055, .16, CHROME, "metal", m.seg(10, 6))
    if not m.hero:
        return
    for z in (zc - .12, zc + .04):
        m.sphere((xc, front - .011, z), .009, CHROME, "metal", 14)
    for u in (x0 + .05, x1 - .05):
        m.bolt(s.at(u, zc + .03, 0.), s.n)
        m.cylinder((u, front + .0375, low + .04), Y_AXIS, .009, .005, CHROME, "metal", 12)
    torus(m, s.at(xc, zc, -.012), s.n, .018, .002, shade("#3b454c", .7), "metal", 18, 4)


def joiner_front(m: Model, s: Side, hw: float, top: float, case: str, wood: str) -> None:
    x0, x1 = -hw + .03, hw - .03
    stile = .04
    bay = (x1 - x0 - 5 * stile) / 4
    rail_lo, rail_hi = .13, top - .04
    m.side_board(s, x0, .09, x1, rail_lo, .025, .045, case)
    m.side_board(s, x0, rail_hi, x1, top, .025, .045, case)
    for k in range(5):
        u = x0 + k * (bay + stile)
        m.side_board(s, u, rail_lo, u + stile, rail_hi, .025, .045, shade(case, 1.04))
    for k in range(4):
        u0 = x0 + stile + k * (bay + stile)
        u1 = u0 + bay
        if k == 1:
            joiner_drawers(m, s, u0, rail_lo, u1, rail_hi, wood)
            continue
        frame_panel(m, s, u0 + .003, rail_lo + .003, u1 - .003, rail_hi - .003, .025, case)
        hinge_left = k != 3
        hinge_u = u0 + .001 if hinge_left else u1 - .001
        for v in (rail_lo + .08, rail_hi - .16):
            m.hinge(s, hinge_u, v, v + .08, .023, BRASS, knuckles=5, radius=.005)
        knob(m, s, u1 - .04 if hinge_left else u0 + .04, (rail_lo + rail_hi) / 2 + .1, .025, shade(wood, .8))


def joiner_drawers(m: Model, s: Side, u0: float, v0: float, u1: float, v1: float, wood: str) -> None:
    words = ("PLANES", "CHISELS", "SAWS")
    pitch = (v1 - v0) / len(words)
    for k, label in enumerate(words):
        a, b = v1 - (k + 1) * pitch + .003, v1 - k * pitch - .003
        m.side_board(s, u0 + .003, a, u1 - .003, b, .025, .045, wood)
        mid = (u0 + u1) / 2
        d_handle(m, s, mid - .06, mid + .06, (a + b) / 2 - .02, .025, BRASS, .016, .005)
        label_card(m, s, mid - .05, b - .055, mid + .05, b - .025, .025, label)


def joiner_bench(m: Model, w: float, d: float, h: float, wood: str = "#c49a63", case: str = "#8f6b44") -> None:
    hw, hd = w / 2, d / 2
    top_z = h - .02
    under = top_z - .07
    apron = under - .07
    front = -hd + .022
    vice0, vice1 = -hw + .15, -hw + .6
    sides = box_sides(w, d, h)
    s = sides["front"]
    m.box((-hw + .045, -hd + .045, .09), (hw - .045, hd - .045, under), CORE, "wood")
    m.box((-hw + .03, -hd + .035, 0.), (hw - .03, hd - .03, .09), shade(case, .6), "wood", m.pick(.004, .003))
    joiner_top(m, hw, hd, front, under, top_z, wood, vice0, vice1)
    joiner_vice(m, vice0, vice1, front, apron, top_z, shade(wood, .9))
    m.side_board(s, -hw + .03, apron, vice0, under, .025, .045, case)
    m.side_board(s, vice1, apron, hw - .03, under, .025, .045, case)
    m.board((vice0, front + .04, apron), (vice1, front + .06, under), case)
    joiner_front(m, s, hw, apron, case, wood)
    for name in ("left", "right"):
        f = sides[name]
        frame_panel(m, f, -f.half + .03, .09, f.half - .03, apron, .02, case)
        m.side_board(f, -f.half + .03, apron, f.half - .03, under, .02, .04, case)
    back = sides["back"]
    m.side_board(back, -hw + .03, .09, hw - .03, under, .02, .032, shade(case, .9))
    for v in (.3, .55):
        m.side_board(back, -hw + .06, v, hw - .06, v + .06, .012, .02, case)
        if m.hero:
            for k in range(9):
                m.screw(back.at(-hw + .1 + k * (w - .2) / 8, v + .03, .012), back.n)
    if m.hero:
        for name in ("left", "right"):
            f = sides[name]
            for u in (-f.half + .06, f.half - .06):
                for v in (.15, apron - .06):
                    m.bolt(f.at(u, v, .02), f.n, size=.9)


def welding_bench(m: Model, w: float, d: float, h: float, frame: str = "#33424d", steel: str = "#59646b") -> None:
    hw, hd = w / 2, d / 2
    top_z = h - .05
    under = top_z - .02
    frame_z = under - .06
    y0, y1 = -hd + .03, hd - .03
    slots, gap = 4, .02
    pw = (y1 - y0 - (slots - 1) * gap) / slots
    for k in range(slots):
        a = y0 + k * (pw + gap)
        m.slab((-hw + .02, a, under), (hw - .02, a + pw, top_z), steel, "metal", .003, dents=4, dent_depth=.0012,
               step=.05, chips=8)
    bev = m.pick(.004, .002)
    tube = shade(frame, .9)
    for ya, yb in ((y0, y0 + .06), (y1 - .06, y1)):
        m.box((-hw + .06, ya, frame_z), (hw - .06, yb, under), tube, "paint", bev)
    for x in (-hw + .1, -.3, .3, hw - .16):
        m.box((x, y0 + .06, frame_z), (x + .06, y1 - .06, under), tube, "paint", bev)
    lx, ly = hw - .12, hd - .1
    castor_top = .115
    for x in (-lx, lx):
        for y in (-ly, ly):
            m.box((x - .035, y - .035, castor_top), (x + .035, y + .035, frame_z), frame, "paint", bev)
            m.box((x - .05, y - .05, castor_top - .006), (x + .05, y + .05, castor_top + .006), shade(frame, .8),
                  "paint", m.pick(.002, 0.))
            castor(m, x, y, castor_top - .006, .045, brake=x < 0)
    for z in (.2,):
        for y in (-ly, ly):
            m.box((-lx + .035, y - .02, z), (lx - .035, y + .02, z + .04), frame, "paint", bev)
        for x in (-lx, lx):
            m.box((x - .02, -ly + .035, z), (x + .02, ly - .035, z + .04), frame, "paint", bev)
    for k in range(9):
        y = -ly + .04 + k * (2 * ly - .08) / 8
        m.box((-lx + .02, y - .015, .24), (lx - .02, y + .015, .25), shade(frame, 1.15), "paint", m.pick(.0015, 0.))
    welder(m, -.3, .1, .25)
    for x in (-.5, .35):
        f_clamp(m, x, y0, top_z, frame_z, "#2b4d6e")
    c_clamp(m, hw - .02, .15, top_z, under, "#e48a33")
    m.box((-.68, y0, top_z), (.52, y0 + .18, top_z + .012), "#6f7a80", "metal", m.pick(.002, 0.))
    workpiece(m, top_z)
    if m.hero:
        slag(m, hw, y0, y1, top_z)
        ground_clamp(m, .7, y0, top_z, under)
    m.solid((-hw + .02, y0, frame_z), (hw - .02, y1, top_z + .012))
    for x in (-.5, .35):
        m.solid((x - .03, -hd + .005, frame_z - .14), (x + .03, y0 + .14, top_z + .045))
    m.solid((hw - .085, .12, under - .1), (hw, .18, top_z + .035))
    m.solid((-.36, -.2, top_z), (.3, .2, top_z + .045))
    for x in (-lx, lx):
        for y in (-ly, ly):
            m.solid((x - .05, y - .06, 0.), (x + .05, y + .06, frame_z))
    m.solid((-lx - .02, -ly - .02, .2), (lx + .02, ly + .02, .25))
    m.solid((-.46, -.4, .25), (-.14, .37, .72))


def f_clamp(m: Model, x: float, edge: float, top: float, low: float, color: str) -> None:
    bar = edge - .012
    bev = m.pick(.002, 0.)
    m.box((x - .012, bar - .004, low - .07), (x + .012, bar + .004, top + .045), ZINC, "metal", bev)
    m.box((x - .016, bar - .007, top + .025), (x + .016, edge + .125, top + .045), color, "paint", m.pick(.004, .002))
    m.cylinder((x, edge + .105, top + .018), Z_AXIS, .014, .012, CHROME, "metal", m.seg(14, 6))
    m.box((x - .016, bar - .007, low - .04), (x + .016, edge + .07, low - .02), color, "paint", m.pick(.004, .002))
    m.cylinder((x, edge + .05, low - .01), Z_AXIS, .006, .04, CHROME, "metal", m.seg(10, 6))
    m.cylinder((x, edge + .05, low - .085), Z_AXIS, .015, .09, "#cb741b", "plastic", m.seg(14, 6),
               bevel=m.pick(.003, 0.))
    if not m.hero:
        return
    m.cylinder((x, edge + .05, low - .0035), Z_AXIS, .013, .006, CHROME, "metal", 14)
    for k in range(8):
        torus(m, (x, edge + .05, low - .125 + k * .011), Z_AXIS, .0152, .0018, shade("#cb741b", .8), "plastic", 14, 4)
    for k in range(10):
        m.box((x - .0125, bar - .0045, low - .06 + k * .02), (x + .0125, bar + .0045, low - .058 + k * .02),
              shade(ZINC, .8), "metal")


def c_clamp(m: Model, x_out: float, y: float, top: float, under: float, color: str) -> None:
    z_top, z_bot = top + .035, under - .07
    spine = .016
    outline = [(x_out, z_bot), (x_out - .07, z_bot), (x_out - .07, z_bot + .018), (x_out - spine, z_bot + .018),
               (x_out - spine, z_top - .018), (x_out - .06, z_top - .018), (x_out - .06, z_top), (x_out, z_top)]
    m.prism(outline, y - .01, y + .01, color, "paint", axis="Y", bevel=m.pick(.002, 0.))
    m.box((x_out - .06, y - .02, top), (x_out - .02, y + .02, top + .017), "#6f7a80", "metal", m.pick(.002, 0.))
    m.cylinder((x_out - .045, y, (z_bot - .05 + under) / 2), Z_AXIS, .007, under - z_bot + .05, CHROME, "metal",
               m.seg(10, 6))
    m.cylinder((x_out - .045, y, under - .003), Z_AXIS, .014, .006, CHROME, "metal", m.seg(14, 6))
    m.cylinder((x_out - .045, y, z_bot - .045), X_AXIS, .005, .07, CHROME, "metal", m.seg(10, 6))
    if m.hero:
        for sx in (-1, 1):
            m.sphere((x_out - .045 + sx * .035, y, z_bot - .045), .007, CHROME, "metal", 10)


def workpiece(m: Model, top: float) -> None:
    t = .04
    tube = "#4f5a60"
    bev = m.pick(.003, .0)
    m.box((-.35, -.2, top), (.25, -.2 + t, top + t), tube, "metal", bev)
    m.box((-.35, .2 - t, top), (.25, .2, top + t), tube, "metal", bev)
    m.box((-.35, -.2 + t, top), (-.35 + t, .2 - t, top + t), tube, "metal", bev)
    m.box((.25 - t, -.2 + t, top), (.25, .2 - t, top + t), tube, "metal", bev)
    if not m.hero:
        return
    for cx, cy, sx, sy in ((-.35 + t, -.2 + t, 1, 1), (.25 - t, -.2 + t, -1, 1), (-.35 + t, .2 - t, 1, -1),
                           (.25 - t, .2 - t, -1, -1)):
        for k in range(7):
            m.sphere((cx + sx * .002, cy + sy * (k * .005), top + t * .5), .0035, "#3e3a36", "metal", 8)
            m.sphere((cx + sx * (k * .005), cy + sy * .002, top + t * .5), .0035, "#3e3a36", "metal", 8)
        m.cylinder((cx + sx * .03, cy + sy * .03, top + .0002), Z_AXIS, .04, .0004, "#4c5c6e", "metal", 24)
    tri = [(0., 0.), (.16, 0.), (0., .16)]
    corner = Vector((.25 - t - .005, .2 - t - .005, top))
    m.face_prism(upward(top + .045), [(corner.x - a, corner.y - b) for a, b in tri], .0, .045, "#c0392b", "paint")
    for k in range(3):
        m.cylinder((corner.x - .03 - k * .03, corner.y - .03, top + .0455), Z_AXIS, .008, .001, BLACK, "paint", 12)


def slag(m: Model, hw: float, y0: float, y1: float, top: float) -> None:
    rng = random.Random(77)
    for _ in range(170):
        x, y = rng.uniform(-hw + .05, hw - .05), rng.uniform(y0 + .01, y1 - .01)
        m.sphere((x, y, top + .0006), rng.uniform(.0018, .0038), rng.choice(("#3e3a36", "#2c2a28", "#5a544c")),
                 "metal", 6, squash=.4)
    for k in range(12):
        x, y = rng.uniform(-.6, .5), rng.uniform(y0 + .05, y1 - .05)
        size = rng.uniform(.01, .025)
        m.lumpy((x - size, y - size * .6, top), (x + size, y + size * .6, top + size * .5), "#34302c", "metal", 2,
                .002, 900 + k)
    for _ in range(9):
        x, y = rng.uniform(-hw + .15, hw - .15), rng.uniform(y0 + .05, y1 - .05)
        m.cylinder((x, y, top + .0002), Z_AXIS, rng.uniform(.03, .08), .0004,
                   rng.choice(("#4c5c6e", "#6a5844", "#3d4650")), "metal", 24)
    for _ in range(16):
        x, y = rng.uniform(-hw + .1, hw - .1), rng.uniform(y0 + .02, y1 - .02)
        m.block((rng.uniform(.04, .14), .0015, .0004), Matrix.Translation((x, y, top + .0002))
                @ Matrix.Rotation(rng.uniform(0., math.pi), 4, "Z"), "#8a959b", "metal")


def ground_clamp(m: Model, x: float, edge: float, top: float, under: float) -> None:
    m.box((x - .02, edge - .012, top - .006), (x + .02, edge + .04, top + .012), "#2d2f31", "metal", .002)
    low = under - .06
    m.box((x - .02, edge - .012, low - .024), (x + .02, edge + .04, low - .004), "#2d2f31", "metal", .002)
    m.box((x - .016, edge - .03, low - .02), (x + .016, edge - .012, top + .006), "#b5862f", "metal", .002)
    torus(m, (x, edge - .02, under + .005), X_AXIS, .012, .0025, CHROME, "metal", 16, 6)
    m.tube([(x, edge - .03, low - .01), (x - .02, edge - .06, low - .1), (x - .2, -.36, .5), (-.2, -.24, .4),
            (-.23, -.18, .35)], .008, BLACK, "rubber", 10)


def welder(m: Model, x: float, y: float, z0: float) -> None:
    w, d, h = .3, .52, .4
    body = "#2b6c7a"
    for sx in (-1, 1):
        for sy in (-1, 1):
            m.cylinder((x + sx * .11, y + sy * .21, z0 + .01), Z_AXIS, .018, .02, RUBBER, "rubber", m.seg(14, 6))
    m.box((x - w / 2, y - d / 2, z0 + .02), (x + w / 2, y + d / 2, z0 + h), body, "paint", m.pick(.012, .006))
    s = facing(y - d / 2)
    m.plate(s, x - w / 2 + .015, z0 + .04, x + w / 2 - .015, z0 + h - .03, -.006, .0, "#1e252b", "plastic",
            m.pick(.004, .002))
    m.plate(s, x - .07, z0 + .3, x + .07, z0 + .345, -.008, -.006, BLACK, "plastic")
    m.plate(s, x - .06, z0 + .31, x + .06, z0 + .335, -.009, -.008, AMBER, "glow")
    for u in (x - .07, x + .07):
        disc_on(m, s, u, z0 + .23, -.006, .022, .02, BLACK, "plastic", m.seg(18, 8), top=.019)
        disc_on(m, s, u, z0 + .23, -.026, .004, .002, WHITE, "label", 8)
    disc_on(m, s, x - .07, z0 + .1, -.006, .022, .015, BRASS, "metal", m.seg(18, 8))
    disc_on(m, s, x + .07, z0 + .1, -.006, .015, .018, BLACK, "plastic", m.seg(14, 6))
    m.rod((x - .08, y, z0 + h), (x - .08, y, z0 + h + .04), .006, BLACK, "plastic", m.seg(8, 4))
    m.rod((x + .08, y, z0 + h), (x + .08, y, z0 + h + .04), .006, BLACK, "plastic", m.seg(8, 4))
    m.rod((x - .09, y, z0 + h + .04), (x + .09, y, z0 + h + .04), .012, BLACK, "plastic", m.seg(12, 6))
    if not m.hero:
        return
    for u in (x - .07, x + .07):
        for k in range(11):
            t = math.radians(225 - k * 27)
            m.plate(s, u + math.cos(t) * .03 - .001, z0 + .23 + math.sin(t) * .03 - .001, u + math.cos(t) * .03 + .001,
                    z0 + .23 + math.sin(t) * .03 + .001, -.0068, -.006, WHITE, "label")
    lettering(m, s, x - .06, z0 + .045, "MIG 250", .016, -.006, WHITE)
    side = face((x + w / 2, y, z0), Y_AXIS, Z_AXIS, X_AXIS)
    m.louvres(side, -.2, .08, .2, .2, -.006, 7, body, "#1e252b")
    door = face((x - w / 2, y, z0), -Y_AXIS, Z_AXIS, -X_AXIS)
    m.plate(door, -.22, .06, .2, .36, -.003, .0, shade(body, 1.1), "paint", .002)
    m.plate(door, -.1, .14, .08, .3, -.004, -.003, "#2b3e47", "glass")
    m.hinge(door, .19, .1, .32, -.003, ZINC, 4, .004)
    torus(m, (x + .02, y - d / 2 - .1, z0 + .02), Z_AXIS, .1, .011, BLACK, "rubber", 28, 6)
    torus(m, (x + .02, y - d / 2 - .1, z0 + .042), Z_AXIS, .095, .011, BLACK, "rubber", 28, 6)
    m.tube([(x - .07, y - d / 2 - .02, z0 + .1), (x - .06, y - d / 2 - .06, z0 + .03),
            (x - .03, y - d / 2 - .1, z0 + .03)], .011, BLACK, "rubber", 10)
    torch = Matrix.Translation((x + .14, y - d / 2 - .12, z0 + .03)) @ Matrix.Rotation(.6, 4, "Z")
    m.cylinder(torch @ Vector((0., 0., 0.)), torch.to_3x3() @ X_AXIS, .016, .14, "#262626", "plastic", 14)
    m.cylinder(torch @ Vector((.1, 0., -.005)), torch.to_3x3() @ Vector((1., 0., -.25)), .009, .07, "#3d3d3d",
               "metal", 12)
    m.cylinder(torch @ Vector((.15, 0., -.017)), torch.to_3x3() @ Vector((1., 0., -.25)), .011, .03, BRASS, "metal",
               14, top=.008)


def pedestal(m: Model, x0: float, x1: float, y0: float, y1: float, top: float, color: str, kind: str) -> None:
    m.box((x0 + .015, y0 + .015, 0.), (x1 - .015, y1 - .015, .06), shade(color, .6), "paint", m.pick(.004, .002))
    m.box((x0, y0, .06), (x1, y1, top), color, "paint", m.pick(.008, .004))
    s = facing(y0)
    xc = (x0 + x1) / 2
    door_top = top - .05 if kind == "door" else top - .25
    m.side_panel(s, x0 + .03, .1, x1 - .03, door_top, -.012, 0., shade(color, 1.12), dents=2)
    bar_handle(m, s, x1 - .065, .32, .5, -.012, CHROME, .022, .008)
    if kind == "door":
        m.louvres(s, xc - .12, top - .26, xc + .12, top - .1, -.0185, 6, shade(color, 1.12), "#1e2a33")
        warning_sign(m, s, xc - .05, .16, .1, -.012)
    else:
        m.side_panel(s, x0 + .03, top - .23, x1 - .03, top - .05, -.012, 0., shade(color, 1.12), dents=1)
        d_handle(m, s, xc - .07, xc + .07, top - .1, -.012)
        label_card(m, s, xc - .05, top - .2, xc + .05, top - .17, -.012, "TOOLS")
    if not m.hero:
        return
    for v in (.16, door_top - .14):
        m.hinge(s, x0 + .034, v, v + .1, -.014, shade(color, .8), 4, .005)
    for u in (x0 + .04, x1 - .04):
        m.bolt(s.at(u, .035, .015), s.n)
    screws_around(m, s, x0 + .03, .1, x1 - .03, door_top, -.012, .015)


def chip_tray(m: Model, x0: float, x1: float, y0: float, y1: float, z0: float, z1: float) -> None:
    tray = "#7d8a92"
    bev = m.pick(.003, .0)
    m.box((x0, y0, z0), (x1, y1, z0 + .012), tray, "galvanised", bev)
    m.box((x0, y0, z0), (x1, y0 + .012, z1), tray, "galvanised", bev)
    m.box((x0, y1 - .012, z0), (x1, y1, z1 - .02), tray, "galvanised", bev)
    for a, b in ((x0, x0 + .012), (x1 - .012, x1)):
        m.box((a, y0, z0), (b, y1, z1), tray, "galvanised", bev)
    if not m.hero:
        return
    m.cylinder(((x0 + x1) / 2, y0 + .006, z1), X_AXIS, .007, x1 - x0, shade(tray, 1.1), "galvanised", 10)
    chips = random.Random(13)
    for _ in range(60):
        p = (chips.uniform(x0 + .05, x1 - .05), chips.uniform(y0 + .03, y0 + .1), z0 + .016)
        t = chips.uniform(0., math.pi)
        torus(m, p, Vector((math.cos(t), math.sin(t), .6)), chips.uniform(.006, .014), .0014, "#b8c1c6", "metal",
              10, 3)


def lathe_bed(m: Model, body: str) -> None:
    ways = "#a9b4ba"
    m.box((-.96, -.16, .812), (.93, .15, 1.06), body, "paint", m.pick(.01, .005))
    for yc in (-.12, .1):
        m.prism([(yc - .022, 1.06), (yc + .022, 1.06), (yc, 1.082)], -.56, .93, ways, "metal", axis="X")
    for a, b in ((-.07, -.03), (.03, .07)):
        m.box((-.56, a, 1.06), (.93, b, 1.068), ways, "metal")
    m.box((-.56, -.172, 1.02), (.9, -.16, 1.045), "#6d787e", "metal")
    m.cylinder((.18, -.205, .955), X_AXIS, .012, 1.48, CHROME, "metal", m.seg(16, 8))
    m.cylinder((.18, -.205, .918), X_AXIS, .01, 1.48, CHROME, "metal", m.seg(16, 8))
    m.box((.92, -.235, .885), (.96, -.16, 1.0), body, "paint", m.pick(.006, .003))
    m.box((-.94, -.27, .87), (-.56, -.16, 1.058), body, "paint", m.pick(.008, .004))
    g = facing(-.27)
    m.label_plate(g, -.92, .9, -.74, 1.04, -.0015, WHITE, INK, 6, "rivet", 5)
    for k, u in enumerate((-.7, -.65, -.6)):
        disc_on(m, g, u, 1.0 - k * .03, .0, .014, .01, body, "paint", m.seg(14, 6))
        m.rod(g.at(u, 1.0 - k * .03, -.01), g.at(u, .96 - k * .03, -.06), .005, CHROME, "metal", m.seg(8, 4))
        m.sphere(g.at(u, .96 - k * .03, -.06), .012, BLACK, "plastic", m.seg(12, 6))
    if not m.hero:
        return
    for k in range(182):
        x = -.555 + k * .008
        m.box((x, -.176, 1.02), (x + .0035, -.172, 1.045), "#5b656c", "metal")
    for k in range(92):
        torus(m, (-.55 + k * .016, -.205, .955), X_AXIS, .012, .0018, shade(CHROME, .8), "metal", 10, 3)
    m.box((-.56, -.2152, .9148), (.92, -.2148, .9212), BLACK, "metal")
    for z in (.9, .98):
        m.bolt(Vector((.96, -.2, z)), X_AXIS)


def headstock(m: Model, body: str) -> None:
    bev = m.pick(.012, .006)
    m.box((-.98, -.24, 1.06), (-.56, .2, 1.34), body, "paint", bev)
    m.box((-.965, -.225, 1.34), (-.575, .185, 1.358), shade(body, 1.08), "paint", m.pick(.006, .003))
    s = facing(-.24)
    m.plate(s, -.96, 1.12, -.78, 1.32, -.006, 0., "#1f2a31", "paint", m.pick(.004, .002))
    estop(m, s, -.925, 1.27, -.006)
    button(m, s, -.865, 1.29, -.006, GREEN)
    button(m, s, -.865, 1.23, -.006, BLACK)
    lamp(m, s, -.81, 1.29, -.006, AMBER)
    lamp(m, s, -.81, 1.23, -.006, "#fff1c9")
    disc_on(m, s, -.9, 1.16, -.006, .02, .018, BLACK, "plastic", m.seg(16, 8), top=.017)
    m.label_plate(s, -.76, 1.13, -.66, 1.31, -.0015, WHITE, INK, 7, "rivet", 2)
    for v in (1.25, 1.13):
        disc_on(m, s, -.62, v, 0., .018, .01, body, "paint", m.seg(14, 6))
        m.rod(s.at(-.62, v, -.01), s.at(-.6, v - .02, -.07), .006, CHROME, "metal", m.seg(8, 4))
        m.sphere(s.at(-.6, v - .02, -.07), .014, BLACK, "plastic", m.seg(12, 6))
    chuck = "#8f9ba3"
    m.cylinder((-.545, -.02, 1.2), X_AXIS, .075, .03, body, "paint", m.seg(32, 12))
    m.cylinder((-.52, -.02, 1.2), X_AXIS, .1, .02, shade(chuck, .7), "metal", m.seg(36, 14))
    m.cylinder((-.47, -.02, 1.2), X_AXIS, .105, .08, chuck, "metal", m.seg(36, 14), bevel=m.pick(.004, 0.))
    for k in range(3):
        a = math.pi / 2 + k * 2 * math.pi / 3
        radial = Vector((0., math.cos(a), math.sin(a)))
        frame = Matrix.Translation(Vector((-.415, -.02, 1.2)) + radial * .055) @ basis(X_AXIS, radial)
        m.block((.03, .024, .06), frame, "#5b656c", "metal", m.pick(.002, 0.))
        if m.hero:
            for j in range(4):
                m.block((.004, .026, .008), frame @ Matrix.Translation((.017, 0., -.024 + j * .014)), "#4a535a",
                        "metal")
            key = Vector((-.47, -.02, 1.2)) + Vector((0., math.cos(a + math.pi / 3), math.sin(a + math.pi / 3))) * .104
            m.cylinder(key, Vector((0., math.cos(a + math.pi / 3), math.sin(a + math.pi / 3))), .009, .002, BLACK,
                       "metal", 8)
    arc = sector(.13, .136, .12, math.pi - .12, m.seg(20, 8))
    m.prism([(-.02 + y, 1.2 + z) for y, z in arc], -.54, -.37, HAZARD_YELLOW, "paint", axis="X")
    m.cylinder((-.455, .1, 1.24), X_AXIS, .008, .17, CHROME, "metal", m.seg(10, 6))
    if not m.hero:
        return
    for u, v, text in ((-.865, 1.305, "ON"), (-.865, 1.245, "OFF"), (-.81, 1.305, "PWR"), (-.925, 1.215, "STOP")):
        centred_text(m, s, u, v, text, .008, -.006, WHITE)
    for x in (-.94, -.6):
        for y in (-.2, .16):
            m.bolt(Vector((x, y, 1.358)), Z_AXIS)
    for k in range(6):
        m.cylinder((-.43, -.02 + .085 * math.cos(k * math.pi / 3 + .5), 1.2 + .085 * math.sin(k * math.pi / 3 + .5)),
                   X_AXIS, .006, .004, BOLT, "metal", 6)
    warning_sign(m, s, -.9, 1.08, .06, 0.)


def carriage(m: Model, xc: float, body: str) -> None:
    bev = m.pick(.006, .003)
    m.box((xc - .14, -.18, 1.07), (xc + .14, .17, 1.11), body, "paint", bev)
    m.box((xc - .16, -.27, .9), (xc + .16, -.18, 1.11), body, "paint", bev)
    m.cylinder((xc - .07, -.28, 1.0), Y_AXIS, .012, .03, CHROME, "metal", m.seg(10, 6))
    handwheel(m, Vector((xc - .07, -.3, 1.0)), -Y_AXIS, .075, CHROME)
    m.rod((xc + .1, -.27, 1.03), (xc + .13, -.31, 1.0), .005, CHROME, "metal", m.seg(8, 4))
    m.sphere((xc + .13, -.31, 1.0), .011, BLACK, "plastic", m.seg(12, 6))
    m.box((xc - .07, -.25, 1.11), (xc + .07, .1, 1.145), body, "paint", bev)
    m.cylinder((xc, -.265, 1.128), Y_AXIS, .01, .03, CHROME, "metal", m.seg(10, 6))
    handwheel(m, Vector((xc, -.29, 1.128)), -Y_AXIS, .045, CHROME)
    m.cylinder((xc, -.06, 1.152), Z_AXIS, .065, .014, shade(body, .9), "paint", m.seg(28, 10))
    slide = Matrix.Translation((xc, -.07, 1.174)) @ Matrix.Rotation(-.5, 4, "Z")
    m.block((.07, .2, .03), slide, body, "paint", bev)
    handwheel(m, slide @ Vector((0., -.12, 0.)), slide.to_3x3() @ -Y_AXIS, .03, CHROME, 3, False)
    m.box((xc - .03, -.12, 1.19), (xc + .03, -.06, 1.25), "#3d4a52", "metal", m.pick(.003, .002))
    m.box((xc - .006, -.06, 1.205), (xc + .006, -.04, 1.215), "#c8a25a", "metal")
    m.rod((xc, -.09, 1.25), (xc + .09, -.14, 1.265), .006, CHROME, "metal", m.seg(8, 4))
    m.sphere((xc + .09, -.14, 1.265), .012, BLACK, "plastic", m.seg(12, 6))
    if not m.hero:
        return
    for dx in (-.015, .015):
        for dy in (-.105, -.075):
            m.cylinder((xc + dx, dy, 1.255), Z_AXIS, .006, .01, BOLT, "metal", 6)
    m.cylinder((xc + .168, -.235, 1.06), X_AXIS, .022, .016, "#3d4a52", "metal", 20)
    m.cylinder((xc + .177, -.235, 1.06), X_AXIS, .018, .002, WHITE, "label", 20)
    for k in range(8):
        t = k * math.pi / 4
        m.box((xc + .178, -.235 + math.cos(t) * .013 - .001, 1.06 + math.sin(t) * .013 - .001),
              (xc + .1785, -.235 + math.cos(t) * .013 + .001, 1.06 + math.sin(t) * .013 + .001), INK, "label")
    for dx in (-.12, .12):
        for z in (.93, 1.08):
            m.screw(Vector((xc + dx, -.27, z)), -Y_AXIS)
    for k in range(5):
        torus(m, (xc - .01 + k * .006, -.042, 1.21 + .004 * k), Vector((1., .2, .3)), .008 + k * .002, .0012,
              "#c6a46a", "metal", 12, 3)


def tailstock(m: Model, body: str) -> None:
    bev = m.pick(.008, .004)
    m.box((.58, -.13, 1.07), (.84, .13, 1.11), body, "paint", bev)
    m.box((.6, -.1, 1.11), (.82, .08, 1.26), body, "paint", m.pick(.012, .005))
    m.cylinder((.55, -.02, 1.2), X_AXIS, .028, .1, CHROME, "metal", m.seg(20, 8))
    m.cylinder((.485, -.02, 1.2), -X_AXIS, .014, .03, CHROME, "metal", m.seg(16, 8), top=.002)
    m.cylinder((.84, -.02, 1.2), X_AXIS, .012, .04, CHROME, "metal", m.seg(10, 6))
    handwheel(m, Vector((.87, -.02, 1.2)), X_AXIS, .07, CHROME)
    m.rod((.62, -.02, 1.26), (.64, -.08, 1.29), .005, CHROME, "metal", m.seg(8, 4))
    m.sphere((.64, -.08, 1.29), .011, BLACK, "plastic", m.seg(12, 6))
    m.rod((.72, .08, 1.09), (.75, .16, 1.08), .006, CHROME, "metal", m.seg(8, 4))
    m.sphere((.75, .16, 1.08), .012, BLACK, "plastic", m.seg(12, 6))
    if m.hero:
        for x in (.6, .82):
            for y in (-.115, .115):
                m.bolt(Vector((x, y, 1.11)), Z_AXIS)
        for k in range(12):
            m.box((.52 + k * .006, -.0485, 1.19), (.5212 + k * .006, -.0478, 1.21), INK, "label")


def bead_hose(m: Model, points: list[Point], radius: float, color: str) -> None:
    m.tube(points, radius * .7, color, "plastic", m.seg(10, 6))
    if not m.hero:
        return
    for a, b in zip(points, points[1:]):
        va, vb = Vector(a), Vector(b)
        count = max(1, int((vb - va).length / (radius * 1.5)))
        for k in range(count):
            m.sphere(va.lerp(vb, (k + .5) / count), radius, color, "plastic", 8)
    end = Vector(points[-1])
    direction = (end - Vector(points[-2])).normalized()
    m.cylinder(end + direction * .012, direction, radius * .9, .024, "#e48a33", "plastic", 10, top=radius * .3)


def lathe(m: Model, w: float, d: float, h: float, body: str = "#56707c", stand: str = "#33434e") -> None:
    pedestal(m, -.96, -.44, -.26, .24, .8, stand, "door")
    pedestal(m, .5, .96, -.26, .24, .8, stand, "drawer")
    chip_tray(m, -.99, .99, -.33, .3, .8, .9)
    lathe_bed(m, body)
    headstock(m, body)
    carriage(m, .14, body)
    tailstock(m, body)
    bar = "#c3ccd2"
    m.cylinder((-.25, -.02, 1.2), X_AXIS, .025, .3, bar, "metal", m.seg(24, 10))
    m.cylinder((.1, -.02, 1.2), X_AXIS, .019, .4, bar, "metal", m.seg(24, 10))
    m.cylinder((.385, -.02, 1.2), X_AXIS, .025, .17, bar, "metal", m.seg(24, 10))
    guard = shade(body, 1.08)
    m.panel((-.56, .265, .88), (.98, .28, 1.32), guard, "paint", .003, 3)
    m.box((-.56, .25, 1.32), (.98, .28, 1.335), guard, "paint", m.pick(.004, .002))
    m.panel((.965, .0, .88), (.98, .265, 1.25), guard, "paint", .003, 1)
    warning_sign(m, facing(.265), .55, 1.16, .1, 0.)
    m.box((.6, .25, 1.335), (.64, .28, 1.35), BLACK, "plastic", m.pick(.003, .0))
    m.tube([(.62, .265, 1.35), (.62, .22, 1.375), (.58, .13, 1.385), (.52, .06, 1.375)], .008, BLACK, "plastic",
           m.seg(10, 6))
    m.cylinder((.5, .04, 1.36), Z_AXIS, .035, .045, "#262f36", "paint", m.seg(20, 10))
    m.cylinder((.5, .04, 1.336), Z_AXIS, .028, .004, "#fff1c9", "glow", m.seg(20, 10))
    bead_hose(m, [(-.1, .265, 1.27), (-.06, .15, 1.31), (.05, .02, 1.3), (.12, -.04, 1.26)], .009, "#2f7fa0")
    m.rod((-.44, -.31, .12), (.5, -.31, .12), .012, HAZARD_YELLOW, "paint", m.seg(12, 6))
    for x in (-.45, .51):
        m.box((x - .015, -.32, .08), (x + .015, -.26, .16), stand, "paint", m.pick(.003, .0))
    m.box((-.06, -.34, .1), (.06, -.29, .135), RUBBER, "rubber", m.pick(.004, .0))
    if m.hero:
        for k in range(6):
            m.box((-.055 + k * .02, -.342, .133), (-.047 + k * .02, -.29, .137), BLACK, "rubber")
        for x in range(-4, 9):
            m.screw(Vector((x * .1, .265, 1.3)), -Y_AXIS)
    m.solid((-.96, -.275, 0.), (-.44, .24, .8))
    m.solid((.5, -.275, 0.), (.96, .24, .8))
    m.solid((-.99, -.33, .8), (.99, .3, .9))
    m.solid((-.96, -.27, .81), (.96, .16, 1.09))
    m.solid((-.98, -.31, 1.06), (-.37, .2, 1.36))
    m.solid((-.1, -.35, .88), (.25, .17, 1.27))
    m.solid((.47, -.13, 1.07), (.94, .16, 1.29))
    m.solid((-.4, -.045, 1.175), (.47, .005, 1.225))
    m.solid((-.56, .25, .88), (.98, .28, 1.335))
    m.solid((.47, .0, 1.3), (.66, .28, 1.39))
    m.solid((-.45, -.34, .08), (.51, -.26, .16))
    m.solid((-.1, -.05, 1.24), (.13, .27, 1.32))


def cnc_door(m: Model, s: Side, u0: float, u1: float, v0: float, v1: float, depth: float, color: str,
             handle_u: float) -> None:
    w0, w1 = u0 + .08, u1 - .08
    h0, h1 = v0 + .38, v1 - .12
    t = .02
    side_sheet(m, s, u0, v0, u1, h0, depth, depth + t, color, dents=1)
    side_sheet(m, s, u0, h1, u1, v1, depth, depth + t, color, dents=0)
    for a, b in ((u0, w0), (w1, u1)):
        m.plate(s, a, h0, b, h1, depth, depth + t, color, "paint", m.pick(.004, .002))
    for a0, b0, a1, b1 in ((w0, h0, w1, h0 + .014), (w0, h1 - .014, w1, h1), (w0, h0, w0 + .014, h1),
                           (w1 - .014, h0, w1, h1)):
        m.plate(s, a0, b0, a1, b1, depth - .003, depth + .006, RUBBER, "rubber", m.pick(.003, 0.))
    glass = "clear" if m.hero else "glass"
    m.plate(s, w0 + .01, h0 + .01, w1 - .01, h1 - .01, depth + .007, depth + .012, "#a9c4cf", glass)
    bar_handle(m, s, handle_u, h0 + .06, h0 + .5, depth, CHROME, .03, .012)
    warning_sign(m, s, (u0 + u1) / 2 - .14, v0 + .1, .14, depth)
    if not m.hero:
        return
    centred_text(m, s, (u0 + u1) / 2 + .08, v0 + .22, "DANGER", .03, depth, RED)
    centred_text(m, s, (u0 + u1) / 2 + .08, v0 + .17, "KEEP DOOR", .02, depth, INK)
    centred_text(m, s, (u0 + u1) / 2 + .08, v0 + .14, "CLOSED", .02, depth, INK)
    for k in range(9):
        v = h0 + .03 + k * (h1 - h0 - .06) / 8
        for u in (w0 - .03, w1 + .03):
            m.screw(s.at(u, v, depth), s.n)


def pendant(m: Model, x0: float, x1: float, face_y: float, z0: float, z1: float, arm_y: float) -> None:
    color = "#2a3640"
    m.box((x0, face_y, z0), (x1, face_y + .09, z1), color, "paint", m.pick(.015, .008))
    m.cylinder((x1 - .07, (face_y + .09 + arm_y) / 2, z1 - .06), Y_AXIS, .03, arm_y - face_y - .09, "#46555f", "paint",
               m.seg(18, 8))
    s = facing(face_y)
    m.plate(s, x0 + .04, z1 - .33, x1 - .04, z1 - .04, -.003, .0, BLACK, "plastic", m.pick(.003, .0))
    m.plate(s, x0 + .055, z1 - .315, x1 - .055, z1 - .055, -.004, -.003, "#163241", "glass")
    m.plate(s, x0 + .04, z1 - .64, x1 - .04, z1 - .36, -.002, .0, "#1b242b", "plastic", m.pick(.003, .0))
    estop(m, s, x0 + .07, z0 + .085, 0.)
    button(m, s, x0 + .15, z0 + .085, 0., GREEN)
    button(m, s, x0 + .2, z0 + .085, 0., AMBER)
    handwheel(m, s.at(x1 - .09, z0 + .095, -.01), -Y_AXIS, .04, "#3d4a52")
    for u in (x0 + .27, x0 + .32):
        disc_on(m, s, u, z0 + .17, 0., .017, .018, BLACK, "plastic", m.seg(16, 8), top=.015)
    if not m.hero:
        return
    for k, line in enumerate(("X  125.400", "Y  -32.150", "Z   10.000", "S 8000 F1200")):
        lettering(m, s, x0 + .07, z1 - .1 - k * .045, line, .022, -.004, TEAL)
    m.plate(s, x0 + .07, z1 - .3, x1 - .07, z1 - .296, -.0042, -.004, TEAL, "label")
    keys = ("#46555f", "#46555f", "#46555f", "#46555f", "#46555f", "#e48a33")
    for row in range(6):
        for col in range(7):
            u = x0 + .07 + col * (x1 - x0 - .14) / 6
            v = z1 - .62 + row * .045
            color_key = keys[(row + col) % len(keys)] if row < 5 else "#2f6f8f"
            m.plate(s, u - .016, v - .013, u + .016, v + .013, -.007, -.002, color_key, "plastic", .002)
            m.plate(s, u - .008, v - .002, u + .008, v + .002, -.0075, -.007, WHITE, "label")
    for k in range(5):
        lamp(m, s, x0 + .07 + k * .03, z0 + .23, 0., (GLOW_GREEN, AMBER, GLOW_GREEN, "#fff1c9", GLOW_GREEN)[k], .005)
    screws_around(m, s, x0, z0, x1, z1, 0., .02)
    for u in (x0 + .27, x0 + .32):
        m.plate(s, u - .001, z0 + .17, u + .001, z0 + .184, -.0185, -.018, WHITE, "label")


GLOW_GREEN = "#5ef08f"


def coolant_tank(m: Model, x0: float, x1: float, y0: float, y1: float, top: float) -> None:
    color = "#3c5464"
    m.box((x0, y0, 0.), (x1, y1, top), color, "paint", m.pick(.008, .004))
    m.box((x0 + .01, y0 + .01, top), (x1 - .01, y1 - .01, top + .02), shade(color, 1.1), "paint", m.pick(.004, .002))
    m.cylinder((x0 + .2, y1 - .15, top + .03), Z_AXIS, .05, .02, BLACK, "plastic", m.seg(20, 8))
    m.cylinder((x1 - .25, y0 + .2, top + .14), Z_AXIS, .07, .2, "#26333c", "paint", m.seg(24, 10))
    m.box((x1 - .3, y0 + .26, top + .1), (x1 - .2, y0 + .32, top + .17), "#26333c", "paint", m.pick(.004, .002))
    m.tube([(x1 - .25, y0 + .2, top + .24), (x1 - .25, y0 + .2, top + .4), (x1 - .25, y0 - .01, top + .4)], .015,
           ZINC, "metal", m.seg(12, 6))
    back = face((0., y1, 0.), -X_AXIS, Z_AXIS, Y_AXIS)
    um = -(x0 + x1) / 2
    lettering(m, back, um - text_width("COOLANT", .05) / 2, top - .12, "COOLANT", .05, 0., WHITE)
    m.plate(back, -x0 - .2, .08, -x0 - .14, top - .06, -.006, 0., ZINC, "metal", m.pick(.002, 0.))
    m.plate(back, -x0 - .19, .1, -x0 - .15, top - .08, -.009, -.006, "#a9c4cf", "clear" if m.hero else "glass")
    m.plate(back, -x0 - .193, .22, -x0 - .147, .24, -.01, -.009, RED, "plastic")
    disc_on(m, back, um, .05, 0., .015, .015, BRASS, "metal", m.seg(12, 6))
    m.plate(back, um - .04, .045, um + .04, .055, -.016, -.012, RED, "plastic")
    if not m.hero:
        return
    for k in range(10):
        m.cylinder((x1 - .25, y0 + .2, top + .06 + k * .016), Z_AXIS, .076, .004, "#2d3b45", "metal", 24)
    for v, word in ((top - .1, "MAX"), (.13, "MIN")):
        m.plate(back, -x0 - .215, v, -x0 - .2, v + .003, -.0008, 0., WHITE, "label")
        lettering(m, back, -x0 - .26, v - .004, word, .01, 0., WHITE)


def e_cabinet(m: Model, x0: float, x1: float, y0: float, y1: float, top: float, color: str) -> None:
    m.box((x0, y0, 0.), (x1, y1 - .01, top), color, "paint", m.pick(.008, .005))
    back = face((0., y1, 0.), -X_AXIS, Z_AXIS, Y_AXIS)
    u0, u1 = -x1 + .03, -x0 - .03
    uc = (u0 + u1) / 2
    m.side_panel(back, u0, .1, u1, top - .05, 0., .01, shade(color, 1.1), dents=2)
    for v in (top - .45, .25):
        m.louvres(back, uc - .15, v, uc + .15, v + .2, -.0065, 8, shade(color, 1.1), "#1e2a33")
    m.plate(back, u0 + .04, top * .5 - .12, u0 + .08, top * .5 + .12, -.004, 0., CHROME, "metal", m.pick(.003, .0))
    m.plate(back, u0 + .05, top * .5 - .1, u0 + .07, top * .5 + .04, -.016, -.004, BLACK, "plastic",
            m.pick(.003, .0))
    m.tube([(x0 + .1, y0 + .1, top), (x0 + .1, y0 + .1, top + .05), (x0 + .1, y0 - .02, top + .05)], .025, BLACK,
           "plastic", m.seg(12, 6))
    if not m.hero:
        return
    zap = [(0., .5), (.18, .5), (.05, .1), (.2, .1), (-.12, -.5), (-.02, -.05), (-.17, -.05)]
    hazard_triangle(m, back, uc, top * .5 + .08, .2, 0.)
    m.face_prism(back, [(uc + x * .07, top * .5 + .145 + y * .07) for x, y in zap], -.0016, -.0012, BLACK, "label")
    m.plate(back, uc - .12, top * .5 - .2, uc + .12, top * .5 - .06, -.0015, 0., WHITE, "label", .001)
    centred_text(m, back, uc, top * .5 - .11, "400V", .03, -.0015, RED)
    centred_text(m, back, uc, top * .5 - .17, "3 PH 50 HZ", .022, -.0015, INK)
    for v in (.2, top - .25):
        m.hinge(back, u1 + .002, v, v + .15, -.002, ZINC, 4, .006)


def frl_unit(m: Model, x: float, y: float, z: float) -> None:
    m.box((x - .1, y, z - .02), (x + .1, y + .006, z + .02), ZINC, "metal", m.pick(.002, 0.))
    for dx in (-.05, .05):
        m.box((x + dx - .025, y + .006, z - .03), (x + dx + .025, y + .06, z + .03), "#3d4a52", "metal",
              m.pick(.004, .002))
        m.cylinder((x + dx, y + .033, z - .08), Z_AXIS, .02, .1, "#cfe3ea", "clear" if m.hero else "glass",
                   m.seg(16, 8))
        m.cylinder((x + dx, y + .033, z + .05), Z_AXIS, .014, .04, BLACK, "plastic", m.seg(14, 6))
    gauge(m, Vector((x, y + .06, z)), Y_AXIS, Z_AXIS, .025)
    m.tube([(x - .1, y + .033, z), (x - .18, y + .033, z), (x - .2, y + .1, z - .2), (x - .2, y + .1, z - .68)], .008,
           "#2f7fa0", "plastic", m.seg(10, 6))


def cnc_interior(m: Model, fy: float, back_y: float, sill: float, roof: float) -> None:
    grey = "#8c9aa3"
    m.box((-1.07, fy, sill), (1.07, back_y, sill + .01), "#6f7d86", "paint")
    for sx in (-1, 1):
        m.prism([(sx * 1.07, sill + .01), (sx * .85, sill + .01), (sx * 1.07, sill + .22)], fy, back_y, grey,
                "paint", axis="Y")
    m.box((-.25, .1, sill), (.25, back_y, roof - .1), shade(grey, 1.05), "paint", .01)
    m.box((-.3, -.5, sill), (.3, .05, .85), "#46555f", "paint", .006)
    m.box((-.55, -.48, .85), (.45, .02, .93), "#7b878e", "metal", .004)
    for k in range(4):
        y = -.42 + k * .12
        m.box((-.55, y - .009, .9295), (.45, y + .009, .9305), "#2b3238", "metal")
    for x0, x1 in ((-1.06, -.55), (.45, 1.06)):
        count = int((x1 - x0) / .03)
        for k in range(count):
            a = x0 + k * (x1 - x0) / count
            m.box((a, -.47, .83 + .01 * (k % 2)), (a + (x1 - x0) / count * .6, .01, .9), shade(grey, .7), "metal")
    m.box((-.2, -.3, .93), (.1, -.14, .97), "#3d4a52", "metal", .004)
    m.box((-.2, -.3, .97), (-.17, -.14, 1.02), "#5b656c", "metal", .002)
    m.box((.04, -.3, .97), (.07, -.14, 1.02), "#5b656c", "metal", .002)
    m.box((-.17, -.29, .97), (.04, -.15, 1.05), "#c9d1d6", "metal", .003)
    m.box((-.12, -.26, 1.0495), (-.01, -.18, 1.0505), "#7c878d", "metal")
    m.cylinder((.13, -.22, .99), X_AXIS, .007, .12, CHROME, "metal", 10)
    m.box((-.18, -.25, 1.35), (.18, .12, 1.8), shade(grey, 1.05), "paint", .01)
    m.cylinder((0., -.12, 1.3), Z_AXIS, .065, .1, "#5b656c", "metal", 28)
    m.cylinder((0., -.12, 1.22), Z_AXIS, .045, .06, "#9aa7af", "metal", 24, top=.03)
    m.cylinder((0., -.12, 1.17), Z_AXIS, .022, .04, "#9aa7af", "metal", 18)
    m.cylinder((0., -.12, 1.11), Z_AXIS, .01, .08, "#c8a25a", "metal", 12)
    for sx in (-1, 1):
        bead_hose(m, [(sx * .12, -.24, 1.36), (sx * .1, -.22, 1.28), (sx * .04, -.16, 1.18)], .007, "#2f7fa0")
    m.cylinder((-.78, -.15, 1.72), Z_AXIS, .21, .03, "#46555f", "metal", 40)
    m.cylinder((-.78, -.15, 1.8), Z_AXIS, .05, .13, "#46555f", "metal", 20)
    for k in range(12):
        a = k * math.pi / 6
        px, py = -.78 + math.cos(a) * .17, -.15 + math.sin(a) * .17
        m.cylinder((px, py, 1.68), Z_AXIS, .026, .05, "#9aa7af", "metal", 14, top=.016)
        m.cylinder((px, py, 1.62), Z_AXIS, .008 + .002 * (k % 3), .07, "#c8a25a", "metal", 10)
    for x in (-.8, .7):
        m.cylinder((x, fy + .1, roof - .006), Z_AXIS, .04, .012, "#fff1c9", "glow", 20)
    chips = random.Random(5)
    for _ in range(30):
        torus(m, (chips.uniform(-.5, .4), chips.uniform(-.45, 0.), .935), Vector((chips.random(), chips.random(), .5)),
              chips.uniform(.005, .012), .0013, "#c9d1d6", "metal", 10, 3)


def cnc_centre(m: Model, w: float, d: float, h: float, body: str = "#b8c2c7", dark: str = "#344655") -> None:
    hw, hd = w / 2, d / 2
    sill, roof = .62, 2.08
    face_depth = .16
    fy = -hd + face_depth
    back_y = .4
    sides = box_sides(w, d, h)
    s = sides["front"]
    m.box((-hw + .04, -hd + .04, .015), (hw - .04, back_y, sill), CORE, "paint")
    for sx in (-1, 1):
        for sy in (-1, 1):
            m.cylinder((sx * (hw - .09), sy * (hd - .09), .0075), Z_AXIS, .045, .015, RUBBER, "rubber", m.seg(18, 8))
    m.box((-hw + .03, -hd + .03, .015), (hw - .03, hd - .03, .08), "#20292f", "paint", m.pick(.004, .003))
    side_sheet(m, s, -hw + .01, .08, hw - .01, sill - .02, .025, .035, dark, dents=2)
    m.box((-hw + .01, -hd + .02, sill - .02), (hw - .01, fy + .01, sill), dark, "paint", m.pick(.004, .003))
    m.hazard_band(s, -hw + .04, sill - .06, hw - .04, sill - .03, .025, 24)
    m.side_panel(s, -.55, .14, .25, .48, .02, .025, shade(dark, 1.2), dents=1)
    d_handle(m, s, -.25, -.05, .43, .02, CHROME, .012, .004)
    warning_sign(m, s, .6, .2, .14, .025)
    for sx in (-1, 1):
        x0, x1 = sorted((sx * (hw - .016), sx * (hw - .006)))
        sheet(m, (x0, -hd + .02, .08), (x1, hd - .03, sill), dark)
        sheet(m, (x0, fy, sill), (x1, back_y + .012, roof), body)
    side_sheet(m, s, -hw + .012, sill, -.74, roof - .1, face_depth, face_depth + .012, body)
    side_sheet(m, s, .64, sill, hw - .012, roof - .1, face_depth, face_depth + .012, body)
    side_sheet(m, s, -hw + .005, roof - .1, hw - .005, roof, face_depth - .04, face_depth - .028, dark, dents=0)
    sheet(m, (-hw + .005, fy - .04, roof), (hw - .005, back_y + .012, roof + .02), body)
    sheet(m, (-hw + .012, back_y, sill), (hw - .012, back_y + .012, roof), body)
    m.box((-.32, -.25, roof + .02), (.28, .3, roof + .16), body, "paint", m.pick(.02, .01))
    m.plate(s, -.76, roof - .125, .64, roof - .095, face_depth - .07, face_depth, ZINC, "metal", m.pick(.003, .0))
    m.plate(s, -.76, sill, .64, sill + .02, face_depth - .065, face_depth, ZINC, "metal", m.pick(.003, .0))
    cnc_door(m, s, -.74, -.06, sill + .022, roof - .127, .1, body, -.11)
    cnc_door(m, s, -.06, .62, sill + .022, roof - .127, .1, body, -.01)
    pendant(m, .62, 1.04, -hd + .04, 1.05, 1.85, fy)
    stack = (.8, fy + .08)
    m.cylinder((*stack, roof + .045), Z_AXIS, .012, .05, BLACK, "plastic", m.seg(12, 6))
    for k, (color, part) in enumerate(((GLOW_GREEN, "glow"), (AMBER, "plastic"), (RED, "plastic"))):
        m.cylinder((*stack, roof + .0925 + k * .046), Z_AXIS, .03, .044, color, part, m.seg(20, 10))
    m.cylinder((*stack, roof + .2075), Z_AXIS, .03, .006, BLACK, "plastic", m.seg(20, 10))
    coolant_tank(m, -hw + .012, .2, back_y + .03, hd - .025, .48)
    m.box((.2, hd - .04, 0.), (.22, hd - .025, sill), dark, "paint")
    e_cabinet(m, .22, hw - .012, back_y + .012, hd - .03, 2.0, dark)
    frl_unit(m, -.6, back_y + .012, 1.2)
    lettering(m, s, -.95, roof - .075, "VMC 850", .05, face_depth - .04, WHITE)
    m.plate(s, .2, roof - .07, hw - .05, roof - .055, face_depth - .041, face_depth - .04, TEAL, "label")
    if not m.hero:
        return
    cnc_interior(m, fy, back_y, sill, roof)
    m.label_plate(s, -1.0, 1.45, -.84, 1.6, face_depth - .0015, WHITE, INK, 5, "rivet", 31)
    for x in (-hw + .1, hw - .1):
        for y in (fy + .05, back_y - .05):
            torus(m, (x, y, roof + .045), Y_AXIS, .02, .006, ZINC, "metal", 16, 6)
            m.cylinder((x, y, roof + .025), Z_AXIS, .02, .01, ZINC, "metal", 12)
    rows = ((.2, -hd + .06, hd - .06), (sill + .1, fy + .05, back_y - .05), (roof - .1, fy + .05, back_y - .05))
    for sx in (-1, 1):
        side = face((sx * hw, 0., 0.), Y_AXIS * sx, Z_AXIS, X_AXIS * sx)
        for v, ya, yb in rows:
            for k in range(8):
                m.bolt(side.at((ya + k * (yb - ya) / 7) * sx, v, .006), side.n, size=.8)
    hump = face((0., -.25, roof), X_AXIS, Z_AXIS, -Y_AXIS)
    m.louvres(hump, -.24, .03, .2, .12, -.0065, 5, body, "#1e2a33")


def compressor(m: Model, w: float, d: float, h: float, tank: str = "#b23b2e", guard: str = ORANGE) -> None:
    r, length = .23, 1.16
    cz = .075 + r
    top = cz + r + .005
    m.cylinder((0., 0., cz), X_AXIS, r, length, tank, "paint", m.seg(56, 20))
    for sx in (-1, 1):
        ellipsoid(m, (sx * length / 2, 0., cz), (.085, r, r), tank, "paint", m.seg(48, 16))
    for x in (-.42, .42):
        m.box((x - .04, -.16, 0.), (x + .04, .16, .012), STEEL_DARK, "metal", m.pick(.002, 0.))
        for y in (-.12, .12):
            m.box((x - .03, y - .006, .012), (x + .03, y + .006, cz - math.sqrt(r * r - y * y) + .015), STEEL_DARK,
                  "metal", m.pick(.002, 0.))
            m.cylinder((x, y, .006), Z_AXIS, .022, .012, RUBBER, "rubber", m.seg(14, 6))
    m.cylinder((0., 0., .06), Z_AXIS, .01, .03, BRASS, "metal", m.seg(10, 6))
    m.box((-.02, -.003, .045), (.02, .003, .05), RED, "plastic")
    m.box((-.56, -.17, top - .02), (.56, .22, top), STEEL_DARK, "metal", m.pick(.004, .002))
    for x in (-.4, .4):
        m.box((x - .03, -.15, cz + r - .05), (x + .03, .2, top - .02), STEEL_DARK, "metal", m.pick(.002, 0.))
    pump(m, -.27, .02, top)
    motor(m, .3, .04, top)
    belt_guard(m, -.27, .3, top, guard)
    manifold(m, .52, top, cz, r)
    copper = "#b87333"
    m.tube([(-.4, .08, .86), (-.14, .08, .86)], .009, copper, "metal", m.seg(10, 6))
    m.tube([(-.42, .08, .86), (-.5, .1, .8), (-.53, .1, .62), (-.53, .1, top + .01)], .009, copper, "metal",
           m.seg(10, 6))
    m.cylinder((-.53, .1, top + .02), Z_AXIS, .018, .03, BRASS, "metal", 6)
    m.tube([(.45, .03, top + .1), (.42, .12, top + .25), (.33, .1, top + .27)], .006, BLACK, "rubber", m.seg(8, 4))
    if m.hero:
        for sx in (-1, 1):
            torus(m, (sx * (length / 2 - .006), 0., cz), X_AXIS, r + .001, .0035, shade(tank, .85), "paint", 56, 4)
        for k in range(14):
            m.cylinder((-.53, .1, .64 + k * .011), Z_AXIS, .016, .002, copper, "metal", 12)
        pad = Vector((.15, -r - .006, cz + .02))
        m.box((pad.x - .12, pad.y - .002, pad.z - .05), (pad.x + .12, pad.y + .03, pad.z + .05), tank, "paint", .003)
        plate = face((0., pad.y - .002, 0.), X_AXIS, Z_AXIS, -Y_AXIS)
        m.label_plate(plate, pad.x - .11, pad.z - .045, pad.x + .11, pad.z + .045, -.0015, "#d9d4c4", INK, 5, "rivet",
                      41)
    m.solid((-.67, -.23, .075), (.67, .23, .535))
    m.solid((-.46, -.16, 0.), (.46, .16, .14))
    m.solid((-.56, -.17, .52), (.56, .22, .945))
    m.solid((-.45, -.28, .45), (.38, -.17, .83))
    m.solid((.42, -.24, .53), (.64, .1, .8))


STEEL_DARK = "#3a454c"


def pump(m: Model, xc: float, yc: float, z0: float) -> None:
    case = "#2c3a44"
    m.box((xc - .13, yc - .12, z0), (xc + .13, yc + .1, z0 + .15), case, "paint", m.pick(.012, .006))
    for side in (-1, 1):
        a = side * .5
        axis = Vector((math.sin(a), 0., math.cos(a)))
        base = Vector((xc + side * .045, yc - .01, z0 + .15))
        if m.hero:
            m.cylinder(base + axis * .08, axis, .05, .16, "#38454e", "metal", 24)
            for k in range(9):
                m.cylinder(base + axis * (.012 + k * .017), axis, .072, .005, "#3f4c55", "metal", 24)
        else:
            m.cylinder(base + axis * .075, axis, .065, .15, "#38454e", "metal", m.seg(24, 10))
        head = Matrix.Translation(base + axis * .182) @ basis(Y_AXIS, axis)
        m.block((.13, .15, .045), head, "#46555f", "metal", m.pick(.006, .003))
        m.cylinder(base + axis * .23, axis, .05, .05, BLACK, "plastic", m.seg(20, 8), bevel=m.pick(.004, 0.))
        m.cylinder(base + axis * .258, axis, .053, .008, "#26292b", "plastic", m.seg(20, 8))
        if m.hero:
            for k in range(5):
                m.block((.13, .006, .012), head @ Matrix.Translation((0., -.06 + k * .03, .028)), "#46555f", "metal")
            for dx in (-.05, .05):
                for dy in (-.06, .06):
                    m.bolt(head @ Vector((dx, dy, .0225)), axis, size=.8)
    m.cylinder((xc, yc + .04, z0 + .17), Z_AXIS, .02, .04, BLACK, "plastic", m.seg(14, 6))
    if m.hero:
        disc_on(m, face((xc + .13, 0., 0.), Y_AXIS, Z_AXIS, X_AXIS), yc, z0 + .05, .0, .016, .006, BRASS, "metal", 16)
        disc_on(m, face((xc + .13, 0., 0.), Y_AXIS, Z_AXIS, X_AXIS), yc, z0 + .05, -.006, .011, .002, AMBER,
                "glass", 16)


def motor(m: Model, xc: float, yc: float, z0: float) -> None:
    r = .1
    cz = z0 + .02 + r
    color = "#26333c"
    m.box((xc - .09, yc - .12, z0), (xc + .09, yc + .12, z0 + .03), color, "paint", m.pick(.004, .002))
    m.cylinder((xc, yc, cz), Y_AXIS, r, .3, color, "paint", m.seg(32, 12))
    for sy in (-1, 1):
        m.cylinder((xc, yc + sy * .165, cz), Y_AXIS, r * .92, .03, shade(color, 1.15), "paint", m.seg(32, 12),
                   bevel=m.pick(.004, 0.))
    m.box((xc - .05, yc - .05, cz + r - .01), (xc + .05, yc + .07, cz + r + .06), color, "paint", m.pick(.006, .003))
    if not m.hero:
        return
    for k in range(14):
        a = math.radians(30 + k * 300 / 13)
        radial = Vector((math.cos(a), 0., math.sin(a)))
        frame = Matrix.Translation(Vector((xc, yc, cz)) + radial * (r + .007)) @ basis(Y_AXIS, radial)
        m.block((.26, .007, .016), frame, color, "paint", .002)
    for k in range(9):
        torus(m, (xc, yc + .182, cz), Y_AXIS, .015 + k * .009, .0018, shade(color, .7), "metal", 72, 8)
    for k in range(8):
        a = math.pi * k / 4
        m.rod((xc, yc + .185, cz), (xc + .088 * math.cos(a), yc + .185, cz + .088 * math.sin(a)),
              .002, ZINC, "metal", 12)
    pad = face((xc + r + .001, 0., 0.), Y_AXIS, Z_AXIS, X_AXIS)
    m.label_plate(pad, yc - .06, cz - .02, yc + .06, cz + .03, -.012, "#c9d1d5", INK, 3, "rivet", 51)
    m.cylinder((xc, yc + .07, cz + r + .03), Y_AXIS, .012, .02, BLACK, "plastic", 12)
    for sx in (-1, 1):
        for sy in (-1, 1):
            m.bolt(Vector((xc + sx * .075, yc + sy * .1, z0 + .03)), Z_AXIS, size=.8)


def belt_guard(m: Model, x_pump: float, x_motor: float, z0: float, color: str) -> None:
    pts = hull2d(circle(x_pump, z0 + .1, .17, m.seg(40, 16)) + circle(x_motor, z0 + .12, .07, m.seg(24, 10)))
    m.prism(pts, -.28, -.18, color, "paint", axis="Y", bevel=m.pick(.006, .003))
    if not m.hero:
        return
    s = facing(-.28)
    for row in range(5):
        for col in range(7):
            u = x_pump - .1 + col * .03
            v = z0 + .02 + row * .04
            m.plate(s, u - .009, v - .012, u + .009, v + .012, -.0006, .0, "#1e252b", "paint")
    for x, z in pts[::3]:
        inward = Vector((x_pump - x, 0., z0 + .1 - z)).normalized() * .015
        m.bolt(Vector((x + inward.x, -.28, z + inward.z)), -Y_AXIS, size=.8)
    warning_sign(m, s, (x_pump + x_motor) / 2 + .08, z0 + .05, .09, 0.)
    lettering(m, s, (x_pump + x_motor) / 2 + .02, z0 + .15, "CAUTION", .018, 0., BLACK)


def manifold(m: Model, x: float, z0: float, cz: float, r: float) -> None:
    m.box((x - .05, -.06, z0), (x + .07, .07, z0 + .13), "#46555f", "plastic", m.pick(.008, .004))
    m.cylinder((x + .01, .0, z0 + .14), Z_AXIS, .024, .02, RED, "plastic", m.seg(16, 8))
    m.box((x + .0, -.004, z0 + .15), (x + .05, .004, z0 + .165), RED, "plastic", m.pick(.002, 0.))
    m.box((x - .03, -.2, z0 + .02), (x + .03, -.06, z0 + .06), BRASS, "metal", m.pick(.003, 0.))
    for dx in (-.045, .055):
        m.cylinder((x + dx, -.18, z0 + .08), Z_AXIS, .006, .06, BRASS, "metal", m.seg(8, 4))
        gauge(m, Vector((x + dx, -.2, z0 + .12)), -Y_AXIS, Z_AXIS, .035)
    m.cylinder((x, -.21, z0 + .04), -Y_AXIS, .012, .03, BRASS, "metal", m.seg(12, 6))
    m.cylinder((x + .03, -.2, z0 + .04), X_AXIS, .02, .02, BLACK, "plastic", m.seg(14, 6))
    m.box((x - .012, -.235, z0 + .035), (x + .012, -.225, z0 + .05), RED, "plastic", m.pick(.002, 0.))
    m.cylinder((x + .09, .1, cz + r + .02), Z_AXIS, .012, .05, BRASS, "metal", m.seg(12, 6))
    if m.hero:
        torus(m, (x + .09, .1, cz + r + .055), X_AXIS, .01, .0018, BRASS, "metal", 12, 4)
        for dz in (.0, .03):
            m.cylinder((x, -.2, z0 + .025 + dz), -Y_AXIS, .009, .02, shade(BRASS, .85), "metal", 6)


def pillar_drill(m: Model, w: float, d: float, h: float, body: str = "#6b7780", cover: str = ORANGE) -> None:
    bev = m.pick(.012, .006)
    m.box((-.24, -.34, 0.), (.24, .3, .07), body, "paint", bev)
    m.cylinder((0., .2, .085), Z_AXIS, .075, .03, body, "paint", m.seg(28, 12), bevel=m.pick(.004, 0.))
    m.cylinder((0., .2, .835), Z_AXIS, .045, 1.53, "#b8c3c9", "metal", m.seg(28, 12))
    m.cylinder((0., .2, 1.605), Z_AXIS, .048, .012, BLACK, "plastic", m.seg(28, 12))
    m.box((-.012, .143, .45), (.012, .155, 1.15), "#5b656c", "metal")
    m.cylinder((0., .2, .76), Z_AXIS, .07, .12, body, "paint", m.seg(28, 12), bevel=m.pick(.004, 0.))
    m.box((-.05, -.05, .72), (.05, .14, .79), body, "paint", bev)
    m.cylinder((0., -.06, .8), Z_AXIS, .16, .03, body, "paint", m.seg(48, 16), bevel=m.pick(.004, 0.))
    m.cylinder((.1, .2, .76), X_AXIS, .01, .06, CHROME, "metal", m.seg(10, 6))
    m.box((.13, .19, .7), (.142, .21, .77), CHROME, "metal", m.pick(.002, 0.))
    m.cylinder((.16, .2, .705), X_AXIS, .012, .045, BLACK, "plastic", m.seg(12, 6))
    m.rod((-.07, .2, .76), (-.15, .14, .76), .006, CHROME, "metal", m.seg(8, 4))
    m.sphere((-.15, .14, .76), .014, BLACK, "plastic", m.seg(12, 6))
    m.box((-.12, -.13, 1.3), (.12, .27, 1.55), body, "paint", m.pick(.015, .008))
    corners = [p for cx in (-.08, .08) for cy in (-.08, .3) for p in circle(cx, cy, .06, m.seg(12, 6))]
    m.prism(hull2d(corners), 1.55, 1.63, cover, "paint", bevel=m.pick(.006, .003))
    m.cylinder((0., .3, 1.38), Z_AXIS, .08, .24, "#2b363e", "paint", m.seg(28, 12))
    m.cylinder((0., -.06, 1.25), Z_AXIS, .032, .1, CHROME, "metal", m.seg(20, 8))
    m.cylinder((0., -.06, 1.16), Z_AXIS, .03, .08, "#9aa7af", "metal", m.seg(20, 8), top=.036)
    m.cylinder((0., -.06, 1.06), Z_AXIS, .005, .12, "#5b656c", "metal", m.seg(10, 6))
    hub = Vector((.135, -.0, 1.38))
    m.cylinder(hub, X_AXIS, .035, .04, CHROME, "metal", m.seg(20, 8))
    for k in range(3):
        t = math.pi / 2 + k * 2 * math.pi / 3 + .3
        tip = hub + Vector((.01, math.cos(t) * .2, math.sin(t) * .2))
        m.rod(hub, tip, .008, CHROME, "metal", m.seg(10, 6))
        m.sphere(tip, .018, BLACK, "plastic", m.seg(14, 8))
    sw = facing(-.155)
    m.box((-.07, -.155, 1.42), (.03, -.13, 1.52), "#262f36", "plastic", m.pick(.004, .002))
    button(m, sw, -.045, 1.49, 0., GREEN, radius=.011)
    estop(m, sw, .0, 1.475, 0., .016)
    lamp(m, sw, -.045, 1.445, 0., AMBER, .007)
    m.tube([(-.12, .05, 1.45), (-.17, .04, 1.55), (-.2, -.04, 1.57), (-.2, -.09, 1.54)], .007, BLACK, "plastic",
           m.seg(10, 6))
    m.cylinder((-.2, -.1, 1.52), Z_AXIS, .03, .04, "#262f36", "paint", m.seg(18, 8))
    m.cylinder((-.2, -.1, 1.498), Z_AXIS, .024, .004, "#fff1c9", "glow", m.seg(18, 8))
    if m.hero:
        drill_detail(m, body, cover)
    m.solid((-.24, -.34, 0.), (.24, .3, .1))
    m.solid((-.05, .15, .07), (.05, .25, 1.61))
    m.solid((-.17, -.22, .7), (.18, .27, .82))
    m.solid((-.14, -.16, 1.25), (.14, .35, 1.64))
    m.solid((-.07, -.13, 1.0), (.07, .01, 1.3))
    m.solid((.1, -.21, 1.17), (.17, .21, 1.6))
    m.solid((-.24, -.14, 1.44), (-.11, .07, 1.6))


def drill_detail(m: Model, body: str, cover: str) -> None:
    # Concentric table machining marks, feed column collars and chuck knurling.
    for k in range(13):
        torus(m, (0., -.06, .815), Z_AXIS, .025 + .01*k, .00065, CHROME, "metal", 96, 8)
    for z in (.10, .70, .82, 1.29):
        torus(m, (0., .2, z), Z_AXIS, .046, .002, CHROME, "metal", 64, 8)
    for k in range(36):
        angle = k * math.pi / 18
        x, y = .033 * math.cos(angle), -.06 + .033 * math.sin(angle)
        m.cylinder((x, y, 1.17), Z_AXIS, .0016, .04, STEEL_DARK, "metal", 10)
    for x in (-.08, .08):
        m.box((x - .012, -.33, .0695), (x + .012, .28, .0705), "#20282e", "metal")
    for k in range(4):
        a = math.pi / 4 + k * math.pi / 2
        m.bolt(Vector((math.cos(a) * .055, .2 + math.sin(a) * .055, .1)), Z_AXIS)
    for k in range(87):
        m.box((-.013, .139, .455 + k * .008), (.013, .143, .4585 + k * .008), "#4a535a", "metal")
    for k in range(3):
        m.box((-.15 + k * .1, -.065, .8146), (-.13 + k * .1, -.055, .8154), "#20282e", "metal")
        m.box((-.01, -.2 + k * .1, .8146), (.01, -.12 + k * .1, .8154), "#20282e", "metal")
    arc = sector(.07, .074, math.pi + .2, 2 * math.pi - .2, 18)
    m.prism([(x, -.06 + y) for x, y in arc], 1.08, 1.22, "#dfe9ee", "clear")
    m.box((-.004, -.14, 1.22), (.004, -.12, 1.3), CHROME, "metal", .001)
    for k in range(10):
        t = k * .55
        m.block((.012, .002, .009), Matrix.Translation((0., -.06, 1.01 + k * .009)) @ Matrix.Rotation(t, 4, "Z"),
                "#4a535a", "metal")
    m.cylinder((-.1, -.13, 1.25), Z_AXIS, .006, .1, CHROME, "metal", 10)
    for z in (1.22, 1.27):
        m.cylinder((-.1, -.13, z), Z_AXIS, .012, .008, BOLT, "metal", 6)
    for k in range(10):
        m.box((-.087, -.137, 1.21 + k * .01), (-.08, -.136, 1.2115 + k * .01), INK, "label")
    lid = face((.14, 0., 0.), Y_AXIS, Z_AXIS, X_AXIS)
    m.label_plate(lid, -.05, 1.565, .25, 1.615, -.0016, WHITE, INK, 3, "rivet", 61)
    m.cylinder((0., -.135, 1.63), Z_AXIS, .014, .012, BLACK, "plastic", 14)
    for k in range(10):
        m.cylinder((0., .3, 1.27 + k * .021), Z_AXIS, .085, .004, "#323e46", "paint", 28)
    warning_sign(m, facing(-.13), .07, 1.33, .07, 0.)
    lettering(m, facing(-.13), -.1, 1.36, "EYE", .016, 0., WHITE)


FIXED = ((1., 1., 1.), (1., 1., 1.))
SPECS = (
    Spec("bench_steel", "structure", "workshop", (2.0, .8, 1.0), steel_bench, "bench", "workbench", "steel_timber_top",
         stretch=((.9, 1., 1.), (1.1, 1., 1.))),
    Spec("bench_joiner", "obstacle", "workshop", (2.2, .75, .92), joiner_bench, "bench", "workbench",
         "joiner_cupboard", stretch=((.9, .92, .95), (1.1, 1.1, 1.08))),
    Spec("bench_welding", "structure", "workshop", (1.8, .9, .95), welding_bench, "bench", "workbench",
         "welding_steel_top", stretch=FIXED),
    Spec("machine_lathe", "structure", "workshop", (2.0, .8, 1.4), lathe, "machine", "machine_tool", "centre_lathe",
         stretch=FIXED),
    Spec("machine_cnc", "obstacle", "workshop", (2.2, 1.8, 2.3), cnc_centre, "machine", "machine_tool",
         "cnc_machining_centre", stretch=((.9, .9, .95), (1.1, 1.1, 1.05))),
    Spec("machine_compressor", "structure", "workshop", (1.5, .6, 1.1), compressor, "machine", "air_compressor",
         "receiver_tank", stretch=FIXED),
    Spec("machine_drill", "structure", "workshop", (.55, .8, 1.7), pillar_drill, "machine", "machine_tool",
         "pillar_drill", stretch=FIXED),
    Spec("cabinet_roller", "obstacle", "workshop", (.95, .5, 1.45), roller_cabinet, "cabinet", "tool_cabinet",
         "roller_top_chest"),
    Spec("cabinet_cupboard", "obstacle", "workshop", (1.0, .5, 1.95), tool_cupboard, "cabinet", "tool_cabinet",
         "two_door_steel"),
    Spec("cabinet_cage", "structure", "workshop", (1.6, 1.0, 2.1), tool_cage, "cabinet", "tool_cage", "mesh_cage",
         stretch=FIXED),
    Spec("cabinet_flammables", "obstacle", "workshop", (1.1, .46, 1.65), flammables, "cabinet", "safety_cabinet",
         "flammables_yellow", stretch=((.9, .9, .9), (1.12, 1.12, 1.1))),
)
